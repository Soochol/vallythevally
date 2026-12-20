use std::collections::HashSet;

use broker_core::judge::{PROBE_RETRY_MS, resolved_outcome};
use broker_core::ledger::{OrderState, Phase, Unresolved};
use broker_core::limit::Priority;
use broker_core::reconcile::{day_changed, record_probe_failure, should_hold_unknown};
use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::audit::{OrderResolvedBy, UNRESOLVED_ORDER_WINDOW_MS};
use contract::broker_profile::ClientOrderId;
use contract::gateway::{GatewayError, GatewayErrorCode, GatewayOutcome, IdempotencyKey, OrderCommand, OrderFunding, OrderNo, OrderPrice};
use contract::secret::SecretText;
use kis_core::account::kis_account_parts;
use kiwoom_core::account::KIWOOM_OPEN_ORDERS_BODY;
use kiwoom_core::api_id::TradingApiId;
use toss_core::error::{TossErrorCategory, classify_http_error as toss_classify_http_error};
use toss_core::order::{client_order_id_for as toss_client_order_id_for, parse_order_ack as toss_parse_order_ack, place_request_body as toss_place_request_body};
use toss_core::wire::TOSS_ORDERS_PATH;

use crate::call::{HttpCall, HttpResult, Output};
use crate::command::RevivedOrder;
use crate::event::EngineEvent;

use super::lifecycle::TOSS_WINDOW;
use super::orders::{TOSS_PLACE_API_ID, toss_json_headers};
use super::reads::{Purpose, Read, TossReadKind};
use super::view::unknown_outcome;
use super::{Engine, Pending};

const HIGH_VALUE_THRESHOLD_WON: u64 = 100_000_000;

pub(super) struct IdempotentRetry {
    pub(super) key: IdempotencyKey,
    pub(super) owner: KeyId,
    pub(super) sent_at_ms: i64,
    pub(super) ttl_ms: i64,
    pub(super) revoked: bool,
}

fn look_alike(one: &OrderCommand, other: &OrderCommand) -> bool {
    match (one, other) {
        (
            OrderCommand::Place { target, symbol, side, quantity, .. },
            OrderCommand::Place { target: other_target, symbol: other_symbol, side: other_side, quantity: other_quantity, .. },
        ) => target == other_target && symbol == other_symbol && side == other_side && quantity == other_quantity,
        _ => false,
    }
}

impl Engine {
    fn confirm_high_value_for(&self, key: &IdempotencyKey, command: &OrderCommand) -> bool {
        if let Some(&confirmed) = self.confirm_high_values.get(key) {
            return confirmed;
        }
        matches!(
            command,
            OrderCommand::Place { price: OrderPrice::Limit { price }, quantity, .. }
                if u64::from(*price).saturating_mul(u64::from(*quantity)) >= HIGH_VALUE_THRESHOLD_WON
        )
    }

    fn reschedule_idempotent_retry(&mut self, now_ms: i64, key: &IdempotencyKey, sent_at_ms: i64, ttl_ms: i64, delay_ms: i64) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        let ttl_end = sent_at_ms.saturating_add(ttl_ms);
        held.due_ms = if now_ms < ttl_end {
            now_ms.saturating_add(delay_ms).min(ttl_end)
        } else {
            now_ms.saturating_add(PROBE_RETRY_MS)
        };
    }

    pub(super) fn start_probe(&mut self, now_ms: i64, entry: Unresolved<()>, out: &mut Vec<Output>) {
        if day_changed(entry.sent_at_ms, now_ms) {
            return self.hand_to_user(&entry.key, out);
        }
        let Some(owner) = self.owner_for(entry.command.target()) else {
            return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out);
        };
        if let (OrderCommand::Place { symbol, side, price, quantity, .. }, ClientOrderId::Native { ttl_secs, .. }) =
            (&entry.command, entry.command.target().broker.profile().client_order_id)
        {
            let ttl_ms = i64::from(ttl_secs) * 1_000;
            if now_ms.saturating_sub(entry.sent_at_ms) < ttl_ms {
                let Some(token) = self.authed_token(owner) else {
                    return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out);
                };
                let Some(account_seq) = self.keys.get(&owner).and_then(|item| item.toss_account_seq) else {
                    return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out);
                };
                let limit_result = self.keys.get_mut(&owner).map(|item| item.windows.try_send(TOSS_WINDOW, Priority::Order, now_ms));
                if let Some(Err(at_ms)) = limit_result {
                    if let Some(held) = self.book.unresolved_mut(&entry.key) {
                        held.due_ms = at_ms.min(entry.sent_at_ms.saturating_add(ttl_ms));
                    }
                    return;
                }
                let client_order_id = toss_client_order_id_for(&entry.key);
                let confirm = self.confirm_high_value_for(&entry.key, &entry.command);
                let Some(body) = toss_place_request_body(symbol, *side, *price, *quantity, &client_order_id, confirm) else {
                    return self.hand_to_user(&entry.key, out);
                };
                if let Some(held) = self.book.unresolved_mut(&entry.key) {
                    held.due_ms = i64::MAX;
                }
                let call_id = self.fresh_id();
                let headers = toss_json_headers(token.expose(), Some(account_seq));
                let call = HttpCall::toss_post(call_id, TOSS_ORDERS_PATH.to_owned(), TOSS_PLACE_API_ID.to_owned(), Some(token), headers, SecretText::new(body), Some(entry.key.clone()));
                self.pending.insert(call_id, Pending::IdempotentRetry(IdempotentRetry { key: entry.key, owner, sent_at_ms: entry.sent_at_ms, ttl_ms, revoked: false }));
                out.push(Output::Http(call));
                return;
            }
        }
        if let Some(held) = self.book.unresolved_mut(&entry.key) {
            held.due_ms = i64::MAX;
        }
        let read = match entry.command.target().broker {
            Broker::Kiwoom => Read::kiwoom(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), Purpose::Open { entry: entry.key }),
            Broker::Kis => match kis_account_parts(&entry.command.target().broker_account) {
                Ok(parts) => Read::kis_open_orders(owner, parts, Purpose::Open { entry: entry.key }),
                Err(_) => return self.hand_to_user(&entry.key, out),
            },
            Broker::Toss => match self.keys.get(&owner).and_then(|item| item.toss_account_seq) {
                Some(account_seq) => Read::toss(owner, Some(account_seq), TossReadKind::OpenOrders, Purpose::Open { entry: entry.key }),
                None => return self.postpone_probe(now_ms, &entry.key, GatewayErrorCode::NotConnected, out),
            },
        };
        self.send_read(now_ms, read, out);
    }

    pub(super) fn idempotent_retry_reply(&mut self, now_ms: i64, retry: IdempotentRetry, result: HttpResult, out: &mut Vec<Output>) {
        let IdempotentRetry { key, owner, sent_at_ms, ttl_ms, revoked } = retry;
        if self.book.unresolved_mut(&key).is_none() {
            return;
        }
        let (status, body) = match result {
            HttpResult::Failed { .. } => {
                self.reschedule_idempotent_retry(now_ms, &key, sent_at_ms, ttl_ms, PROBE_RETRY_MS);
                return;
            }
            HttpResult::Answered { status, body, .. } => (status, body),
        };
        if (200..300).contains(&status) {
            match toss_parse_order_ack(&body) {
                Ok(order_no) => {
                    if !revoked
                        && let Some(entry) = self.keys.get_mut(&owner)
                    {
                        entry.invalidate_buying_power();
                    }
                    self.resolve(&key, Some(order_no), OrderResolvedBy::Probe, out);
                }
                Err(_) => self.reschedule_idempotent_retry(now_ms, &key, sent_at_ms, ttl_ms, PROBE_RETRY_MS),
            }
            return;
        }
        let err = toss_classify_http_error(status, &body);
        match err.category {
            TossErrorCategory::AuthRevoked => {
                if !revoked {
                    self.block(now_ms, owner, BlockReason::TokenLost, out);
                }
                self.postpone_probe(now_ms, &key, GatewayErrorCode::AuthBlocked, out);
            }
            TossErrorCategory::TokenExpired => {
                if !revoked {
                    self.reissue_expired_token(now_ms, owner, out);
                }
                self.reschedule_idempotent_retry(now_ms, &key, sent_at_ms, ttl_ms, PROBE_RETRY_MS);
            }
            TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked => {
                if !revoked {
                    self.block(now_ms, owner, BlockReason::TokenRejected, out);
                }
                self.postpone_probe(now_ms, &key, GatewayErrorCode::AuthBlocked, out);
            }
            TossErrorCategory::RateLimited => {
                if !revoked
                    && let Some(entry) = self.keys.get_mut(&owner)
                {
                    entry.windows.rate_limited(TOSS_WINDOW, now_ms);
                }
                let delay = err.retry_after_ms.filter(|&ms| ms > 0).unwrap_or(PROBE_RETRY_MS);
                self.reschedule_idempotent_retry(now_ms, &key, sent_at_ms, ttl_ms, delay);
            }
            TossErrorCategory::RequestInProgress | TossErrorCategory::Transient | TossErrorCategory::Unknown => {
                self.reschedule_idempotent_retry(now_ms, &key, sent_at_ms, ttl_ms, PROBE_RETRY_MS);
            }
            TossErrorCategory::OppositePendingOrder | TossErrorCategory::BusinessRejected => {
                self.resolve(&key, None, OrderResolvedBy::Probe, out);
            }
        }
    }

    pub(super) fn postpone_probe(&mut self, now_ms: i64, key: &IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        let decision = record_probe_failure(held, code, now_ms);
        self.after_probe_failure(now_ms, key, code, decision, out);
    }

    pub(super) fn wait_for_look_alike(&mut self, now_ms: i64, key: &IdempotencyKey) -> bool {
        let Some(command) = self.book.unresolved_mut(key).map(|held| held.command.clone()) else { return false };
        if !self.look_alike_on_its_way(&command) {
            return false;
        }
        if let Some(held) = self.book.unresolved_mut(key) {
            held.due_ms = now_ms.saturating_add(PROBE_RETRY_MS);
        }
        true
    }

    fn look_alike_on_its_way(&self, command: &OrderCommand) -> bool {
        let sent = self.pending.values().filter_map(|pending| match pending {
            Pending::Order(sent) => Some(sent),
            _ => None,
        });
        sent.chain(self.queued.iter().map(|(_, sent)| sent))
            .filter_map(|sent| self.book.record(&sent.idempotency))
            .any(|record| look_alike(&record.command, command))
    }

    pub(super) fn hand_to_user(&mut self, key: &IdempotencyKey, out: &mut Vec<Output>) {
        let Some(held) = self.book.unresolved_mut(key) else { return };
        if held.phase == Phase::Manual {
            return;
        }
        held.phase = Phase::Manual;
        out.push(Output::Event(EngineEvent::OrderManual { key: key.clone() }));
    }

    pub(super) fn resolve(&mut self, key: &IdempotencyKey, order_no: Option<OrderNo>, by: OrderResolvedBy, out: &mut Vec<Output>) {
        self.book.release(key);
        self.unmarked.remove(key);
        self.confirm_high_values.remove(key);
        self.book.finish(key, resolved_outcome(order_no.as_ref()));
        if let Some(order_no) = &order_no
            && let Some(owner) = self.kis_credit_owner(key)
        {
            self.tag_kis_credit_order(owner, order_no);
        }
        out.push(Output::Event(EngineEvent::OrderResolved { key: key.clone(), order_no, by }));
    }

    fn kis_credit_owner(&self, key: &IdempotencyKey) -> Option<KeyId> {
        match &self.book.record(key)?.command {
            OrderCommand::Place { target, funding: OrderFunding::Credit, .. } if target.broker == Broker::Kis => self.owner_for(target),
            _ => None,
        }
    }

    pub(super) fn resolve_by_user(&mut self, key: IdempotencyKey, order_no: Option<OrderNo>, out: &mut Vec<Output>) {
        if self.book.unresolved_mut(&key).is_none() {
            return out.push(Output::Event(EngineEvent::OrderOutsideEngine { key }));
        }
        self.resolve(&key, order_no, OrderResolvedBy::User, out);
    }

    fn start_probing(&mut self, now_ms: i64, key: &IdempotencyKey, at_ms: i64, out: &mut Vec<Output>) {
        if let Some(held) = self.book.unresolved_mut(key) {
            held.phase = Phase::Probing;
            held.due_ms = now_ms;
        }
        out.push(Output::Event(EngineEvent::OrderUnresolved { key: key.clone() }));
        if day_changed(at_ms, now_ms) {
            self.hand_to_user(key, out);
        }
    }

    pub(super) fn sync_orders(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, announce: bool, out: &mut Vec<Output>) {
        let open: HashSet<&IdempotencyKey> = orders.iter().map(|order| &order.key).collect();
        let closed: Vec<IdempotencyKey> = self.book.unresolved_keys().filter(|key| !open.contains(key)).cloned().collect();
        for key in &closed {
            self.book.release(key);
            self.unmarked.remove(key);
            self.confirm_high_values.remove(key);
        }
        self.revive_orders(now_ms, orders, claimed, announce, out);
    }

    pub(super) fn revive(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, out: &mut Vec<Output>) {
        self.revive_orders(now_ms, orders, claimed, false, out);
    }

    fn revive_orders(&mut self, now_ms: i64, orders: Vec<RevivedOrder>, claimed: Vec<OrderNo>, announce: bool, out: &mut Vec<Output>) {
        self.book.claim(claimed);
        for order in orders {
            if !should_hold_unknown(&order.command) {
                self.ignored_non_place_revivals += 1;
                continue;
            }
            if let Some(phase) = self.book.unresolved_mut(&order.key).map(|held| held.phase) {
                if order.send_started && self.unmarked.remove(&order.key) {
                    self.start_probing(now_ms, &order.key, order.at_ms, out);
                    continue;
                }
                if announce {
                    let key = order.key;
                    out.push(Output::Event(if phase == Phase::Manual { EngineEvent::OrderManual { key } } else { EngineEvent::OrderUnresolved { key } }));
                }
                continue;
            }
            if now_ms.saturating_sub(order.at_ms) > UNRESOLVED_ORDER_WINDOW_MS || self.unsent.contains(&order.key) {
                continue;
            }
            match self.book.record(&order.key).map(|record| &record.state) {
                Some(OrderState::Done(GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, .. } })) | None => {}
                Some(_) => continue,
            }
            self.book.begin(order.key.clone(), order.command.clone(), ());
            self.book.finish(&order.key, unknown_outcome());
            if !order.send_started {
                let mut entry = Unresolved::new((), order.key.clone(), order.command, order.at_ms, now_ms);
                entry.phase = Phase::Manual;
                self.book.hold(entry);
                out.push(Output::Event(EngineEvent::OrderManual { key: order.key.clone() }));
                self.unmarked.insert(order.key);
                continue;
            }
            out.push(Output::Event(EngineEvent::OrderUnresolved { key: order.key.clone() }));
            let stale = day_changed(order.at_ms, now_ms);
            let key = order.key.clone();
            self.book.hold(Unresolved::new((), order.key, order.command, order.at_ms, now_ms));
            if stale {
                self.hand_to_user(&key, out);
            }
        }
    }
}
