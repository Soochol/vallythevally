use broker_core::capability::reject_unsupported;
use broker_core::ledger::{OrderState, Unresolved};
use broker_core::limit::Priority;
use broker_core::reconcile::should_hold_unknown;
use broker_core::seats::{BlockReason, KeyId, PoolStatus};
use contract::Broker;
use contract::gateway::{AccountUpdate, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderPrice};
use contract::secret::SecretText;
use kiwoom_core::account::{KIWOOM_OPEN_ORDERS_BODY, KiwoomOrderAck};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, CodeKey, judge};
use kiwoom_core::order::place_request;

use crate::call::{FailStage, HttpCall, HttpResult, Output};
use crate::event::EngineEvent;

use super::reads::{Purpose, Read};
use super::view::{as_duplicate, failed, unknown_outcome};
use super::{Engine, MAX_UNSENT_MEMORY, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) struct Outbound {
    pub(super) idempotency: IdempotencyKey,
    pub(super) key: KeyId,
    pub(super) api: TradingApiId,
    pub(super) body: String,
    pub(super) sent_at_ms: i64,
    pub(super) resends: u8,
    pub(super) place: bool,
    pub(super) revoked: bool,
}

enum Plan {
    Direct(TradingApiId, String),
    Lookup,
}

impl Engine {
    pub(super) fn place_order(&mut self, now_ms: i64, key: IdempotencyKey, command: OrderCommand, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, code| out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: failed(code) }));
        let target = command.target().clone();
        if target.broker != Broker::Kiwoom {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
        }
        if let Err(code) = reject_unsupported(&target.broker.profile().trading, &command) {
            return self.refuse_unsent(&key, failed(code), out);
        }
        let plan = match &command {
            OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
                let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
                Plan::Direct(api, body.to_string())
            }
            OrderCommand::Amend { price: OrderPrice::Limit { .. }, .. } | OrderCommand::Cancel { .. } => Plan::Lookup,
            OrderCommand::Amend { .. } => return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out),
        };
        let quantity = match &command {
            OrderCommand::Place { quantity, .. } | OrderCommand::Amend { quantity, .. } => Some(*quantity),
            OrderCommand::Cancel { quantity, .. } => *quantity,
        };
        match self.book.record(&key) {
            Some(record) if record.command != command => return refuse(out, GatewayErrorCode::IdempotencyConflict),
            Some(record) => match &record.state {
                OrderState::InFlight(()) => {
                    *self.waiters.entry(key).or_default() += 1;
                    return;
                }
                OrderState::Done(outcome) => {
                    let outcome = as_duplicate(outcome);
                    return out.push(Output::Event(EngineEvent::OrderResult { key, outcome }));
                }
            },
            None => {}
        }
        if !self.switch_on {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::OrderSwitchOff), out);
        }
        if matches!(command, OrderCommand::Place { .. })
            && let Some(manual) = self.book.fence(&target)
        {
            return self.refuse_unsent(&key, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: manual } }, out);
        }
        if quantity == Some(0) {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::BusinessRejected), out);
        }
        if self.pool.status() != PoolStatus::Running {
            return self.refuse_unsent(&key, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::AuthBlocked, retry_at_ms: None, manual_action_required: true } }, out);
        }
        let Some(owner) = self.owner_for(&target) else {
            let known = self.keys.values().any(|entry| entry.key.account_no.as_ref() == Some(&target.broker_account));
            return self.refuse_unsent(&key, failed(if known { GatewayErrorCode::NotConnected } else { GatewayErrorCode::UnknownBrokerAccount }), out);
        };
        self.unsent.retain(|held| *held != key);
        self.book.begin(key.clone(), command.clone(), ());
        match plan {
            Plan::Direct(api, body) => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false }, out),
            Plan::Lookup => self.send_read(now_ms, Read::new(owner, TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned(), Purpose::Origin { idempotency: key, command }), out),
        }
    }

    pub(super) fn send_order(&mut self, now_ms: i64, sent: Outbound, out: &mut Vec<Output>) {
        let Some(token) = self.authed_token(sent.key).filter(|_| !sent.revoked) else {
            return self.unsent(sent.idempotency, GatewayErrorCode::NotConnected, out);
        };
        if let Err(at_ms) = self.windows.try_send(sent.api.as_str(), Priority::Order, now_ms) {
            self.queued.push((at_ms, sent));
            return;
        }
        let call_id = self.fresh_id();
        out.push(Output::Http(HttpCall { id: call_id, path: sent.api.path().to_owned(), api_id: sent.api.as_str().to_owned(), token: Some(token), body: SecretText::new(sent.body.clone()), continue_key: None, order_key: sent.place.then(|| sent.idempotency.clone()) }));
        self.pending.insert(call_id, Pending::Order(sent));
    }

    pub(super) fn order_reply(&mut self, now_ms: i64, mut sent: Outbound, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body) = match result {
            HttpResult::Failed { stage: FailStage::Connect, .. } => return self.unsent(sent.idempotency, GatewayErrorCode::BrokerUnavailable, out),
            HttpResult::Failed { .. } => return self.unknown(now_ms, sent, out),
            HttpResult::Answered { status, body, .. } => (status, body),
        };
        match judge(sent.api, status, &body) {
            Ok(_) => match serde_json::from_str::<KiwoomOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                Some(order_no) => self.settle(&sent.idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out),
                None => self.unknown(now_ms, sent, out),
            },
            Err(failure) => match failure.category() {
                Category::RateLimit if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                    self.windows.rate_limited(sent.api.as_str(), now_ms);
                    if let Some(allowance) = failure.rate_allowance() {
                        self.windows.set_limit(sent.api.as_str(), allowance);
                    }
                    sent.resends += 1;
                    self.send_order(now_ms, sent, out);
                }
                Category::UpstreamDown | Category::Transient | Category::Protocol => self.unknown(now_ms, sent, out),
                Category::AuthBlocked => {
                    if !sent.revoked {
                        if failure.detail() == Some(CodeKey::Rest(8050)) {
                            self.reject_ip(now_ms, sent.key, out);
                        } else {
                            self.block(now_ms, sent.key, BlockReason::TokenRejected, out);
                        }
                    }
                    self.settle(&sent.idempotency, failed(GatewayErrorCode::AuthBlocked), out);
                }
                Category::TokenInvalid => {
                    if !sent.revoked {
                        self.block(now_ms, sent.key, BlockReason::TokenLost, out);
                    }
                    self.settle(&sent.idempotency, failed(GatewayErrorCode::TokenInvalid), out);
                }
                category => {
                    if let Some(text) = failure.neutral_text() {
                        out.push(Output::Event(EngineEvent::OrderRefusal { key: sent.idempotency.clone(), text: text.to_owned() }));
                    }
                    self.settle(&sent.idempotency, failed(kiwoom_code(category)), out)
                }
            },
        }
    }

    pub(super) fn settle(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome, out: &mut Vec<Output>) {
        self.book.finish(key, outcome.clone());
        self.announce(key, outcome, out);
    }

    pub(super) fn unsent(&mut self, key: IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        self.book.forget(&key);
        self.remember_unsent(&key);
        self.announce(&key, failed(code), out);
    }

    fn refuse_unsent(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome, out: &mut Vec<Output>) {
        if self.book.record(key).is_none() {
            self.remember_unsent(key);
        }
        out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome }));
    }

    fn remember_unsent(&mut self, key: &IdempotencyKey) {
        if self.unsent.contains(key) {
            return;
        }
        if self.unsent.len() >= MAX_UNSENT_MEMORY {
            self.unsent.pop_front();
        }
        self.unsent.push_back(key.clone());
    }

    fn unknown(&mut self, now_ms: i64, sent: Outbound, out: &mut Vec<Output>) {
        let command = self.book.record(&sent.idempotency).map(|record| record.command.clone());
        match command {
            Some(command) if should_hold_unknown(&command) => {
                self.book.hold(Unresolved::new((), sent.idempotency.clone(), command, sent.sent_at_ms, now_ms));
                out.push(Output::Event(EngineEvent::OrderUnresolved { key: sent.idempotency.clone() }));
                self.settle(&sent.idempotency, unknown_outcome(), out);
            }
            Some(command) => {
                let target = command.target().clone();
                let order_no = match &command {
                    OrderCommand::Amend { original_order_no, .. } | OrderCommand::Cancel { original_order_no, .. } => Some(original_order_no.clone()),
                    OrderCommand::Place { .. } => None,
                };
                self.settle(&sent.idempotency, failed(GatewayErrorCode::Unknown), out);
                out.push(Output::Event(EngineEvent::Account { target, update: AccountUpdate::OrderChanged { order_no, filled_quantity: None } }));
            }
            None => self.settle(&sent.idempotency, failed(GatewayErrorCode::Unknown), out),
        }
    }

    fn announce(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome, out: &mut Vec<Output>) {
        for _ in 0..self.waiters.remove(key).unwrap_or(0) {
            out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: as_duplicate(&outcome) }));
        }
        out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome }));
    }
}
