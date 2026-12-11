use broker_core::capability::reject_unsupported;
use broker_core::health::{Evidence, Witness};
use broker_core::ledger::{OrderState, Unresolved};
use broker_core::limit::{KIS_WINDOW, Priority};
use broker_core::reconcile::should_hold_unknown;
use broker_core::seats::KeyId;
use contract::Broker;
use contract::gateway::{AccountUpdate, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice};
use contract::order_diagnostic::{OrderAnswerStage, OrderBrokerFault, OrderUnknownCause};
use contract::secret::SecretText;
use kis_core::account::{KisOrderAck, kis_account_parts};
use kis_core::api_id::KisTradingApiId;
use kis_core::auth::rest_headers;
use kis_core::classify::{kis_code, kis_fault_evidence, kis_served};
use kis_core::error::{Category as KisCategory, judge_market as kis_judge_market};
use kis_core::order::place_request as kis_place_request;
use kiwoom_core::account::KiwoomOrderAck;
use kiwoom_core::api_id::{Endpoint, TradingApiId};
use kiwoom_core::classify::{kiwoom_code, kiwoom_fault_evidence, kiwoom_served, kiwoom_witness};
use kiwoom_core::error::{Category, judge};
use kiwoom_core::order::place_request;

use crate::call::{FailStage, HttpCall, HttpHeader, HttpResult, Output};
use crate::event::EngineEvent;

use super::health::{kis_witness, mono_at};
use super::lifecycle::Rejection;
use super::origin::Change;
use super::view::{as_duplicate, failed, unknown_outcome};
use super::{Engine, MAX_UNSENT_MEMORY, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) enum OutboundApi {
    Kiwoom(TradingApiId),
    Kis(KisTradingApiId),
}

impl OutboundApi {
    fn window_key(&self) -> &'static str {
        match self {
            OutboundApi::Kiwoom(api) => api.as_str(),
            OutboundApi::Kis(_) => KIS_WINDOW,
        }
    }

    fn witness(&self) -> Witness {
        match self {
            OutboundApi::Kiwoom(api) => kiwoom_witness(Endpoint::from(*api)),
            OutboundApi::Kis(api) => kis_witness(api.tr_id()),
        }
    }
}

pub(super) struct Outbound {
    pub(super) idempotency: IdempotencyKey,
    pub(super) key: KeyId,
    pub(super) api: OutboundApi,
    pub(super) body: String,
    pub(super) sent_at_ms: i64,
    pub(super) resends: u8,
    pub(super) place: bool,
    pub(super) revoked: bool,
    pub(super) original: Option<OrderNo>,
}

enum Plan {
    Direct(OutboundApi, String),
    Lookup,
}

impl Engine {
    pub(super) fn place_order(&mut self, now_ms: i64, key: IdempotencyKey, command: OrderCommand, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, code| out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: failed(code) }));
        let target = command.target().clone();
        if !self.states.supports(target.broker) {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
        }
        if let Err(code) = reject_unsupported(&target.broker.profile().trading, &command) {
            return self.refuse_unsent(&key, failed(code), out);
        }
        let kis_parts = match target.broker {
            Broker::Kiwoom => None,
            Broker::Kis => match kis_account_parts(&target.broker_account) {
                Ok(parts) => Some(parts),
                Err(_) => return self.refuse_unsent(&key, failed(GatewayErrorCode::UnknownBrokerAccount), out),
            },
        };
        let plan = match &command {
            OrderCommand::Place { symbol, side, venue, price, quantity, .. } => match target.broker {
                Broker::Kiwoom => {
                    let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
                    Plan::Direct(OutboundApi::Kiwoom(api), body.to_string())
                }
                Broker::Kis => {
                    let (api, body) = kis_place_request(kis_parts.as_ref().expect("한투 계좌"), symbol, *side, *venue, *price, *quantity);
                    Plan::Direct(OutboundApi::Kis(api), body.to_string())
                }
            },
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
        if matches!(command, OrderCommand::Place { .. })
            && let Some(manual) = self.book.fence(&target)
        {
            return self.refuse_unsent(&key, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: manual } }, out);
        }
        if quantity == Some(0) {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::BusinessRejected), out);
        }
        if self.states.awaits_ip_registration(target.broker) {
            return self.refuse_unsent(&key, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::AuthBlocked, retry_at_ms: None, manual_action_required: true } }, out);
        }
        let Some(owner) = self.owner_for(&target) else {
            return self.refuse_unsent(&key, failed(if self.account_known(&target) { GatewayErrorCode::NotConnected } else { GatewayErrorCode::UnknownBrokerAccount }), out);
        };
        self.unsent.retain(|held| *held != key);
        self.book.begin(key.clone(), command.clone(), ());
        match plan {
            Plan::Direct(api, body) => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false, original: None }, out),
            Plan::Lookup => self.change_order(now_ms, owner, Change { idempotency: key, command }, out),
        }
    }

    pub(super) fn withdraw_order(&mut self, key: IdempotencyKey, out: &mut Vec<Output>) {
        let Some(at) = self.queued.iter().position(|(_, held)| held.idempotency == key && held.resends == 0) else { return };
        self.queued.remove(at);
        self.unsent(key, GatewayErrorCode::NotSent, out);
    }

    pub(super) fn unanswered_originals(&self, owner: KeyId) -> impl Iterator<Item = &OrderNo> {
        let sent = self.pending.values().filter_map(|pending| match pending {
            Pending::Order(sent) => Some(sent),
            _ => None,
        });
        let waiting = self.queued.iter().map(|(_, sent)| sent);
        sent.chain(waiting).filter(move |sent| sent.key == owner).filter_map(|sent| sent.original.as_ref())
    }

    pub(super) fn send_order(&mut self, now_ms: i64, sent: Outbound, out: &mut Vec<Output>) {
        let Some((app_key, app_secret, token)) = self.authed_credentials(sent.key).filter(|_| !sent.revoked) else {
            return self.unsent(sent.idempotency, GatewayErrorCode::NotConnected, out);
        };
        let limit_result = self.keys.get_mut(&sent.key).map(|entry| entry.windows.try_send(sent.api.window_key(), Priority::Order, now_ms));
        if let Some(Err(at_ms)) = limit_result {
            self.queued.push((at_ms, sent));
            return;
        }
        let call_id = self.fresh_id();
        let order_key = sent.place.then(|| sent.idempotency.clone());
        let call = match sent.api {
            OutboundApi::Kiwoom(api) => HttpCall::kiwoom(call_id, api.path().to_owned(), api.as_str().to_owned(), Some(token), SecretText::new(sent.body.clone()), None, order_key),
            OutboundApi::Kis(api) => {
                let headers = rest_headers(app_key.expose(), app_secret.expose(), token.expose(), api.tr_id(), false)
                    .into_iter()
                    .map(|(name, value)| HttpHeader::new(name, value))
                    .collect();
                HttpCall::kis_post(call_id, api.path().to_owned(), api.tr_id().to_owned(), Some(token), headers, SecretText::new(sent.body.clone()), order_key)
            }
        };
        out.push(Output::Http(call));
        self.pending.insert(call_id, Pending::Order(sent));
    }

    fn note_trade_evidence(&mut self, now_ms: i64, sent: &Outbound, result: &HttpResult) {
        let at = mono_at(now_ms);
        let witness = sent.api.witness();
        let evidence = match result {
            HttpResult::Failed { .. } => Some(Evidence::weak_fault(witness, at)),
            HttpResult::Answered { status, body, .. } => match &sent.api {
                OutboundApi::Kiwoom(api) => match judge(*api, *status, body) {
                    Ok(_) => Some(kiwoom_served(Endpoint::from(*api), at)),
                    Err(failure) => kiwoom_fault_evidence(&failure, at),
                },
                OutboundApi::Kis(_) => match kis_judge_market(*status, body) {
                    None => Some(kis_served(witness, at)),
                    Some(failure) => kis_fault_evidence(&failure, witness, at),
                },
            },
        };
        if let Some(evidence) = evidence {
            self.health.observe_trade(sent.key, evidence);
        }
    }

    pub(super) fn order_reply(&mut self, now_ms: i64, mut sent: Outbound, result: HttpResult, out: &mut Vec<Output>) {
        self.note_trade_evidence(now_ms, &sent, &result);
        let (status, body) = match result {
            HttpResult::Failed { stage: FailStage::Connect, .. } => return self.unsent(sent.idempotency, GatewayErrorCode::BrokerUnavailable, out),
            HttpResult::Failed { stage, timed_out } => {
                let stage = if stage == FailStage::ReadBody { OrderAnswerStage::ReadBody } else { OrderAnswerStage::AwaitResponse };
                let cause = OrderUnknownCause::NoResponse { stage, timed_out, resends: sent.resends };
                return self.unknown(now_ms, sent, cause, out);
            }
            HttpResult::Answered { status, body, .. } => (status, body),
        };
        let unreadable = OrderUnknownCause::UnreadableAck { status, resends: sent.resends };
        let resends = sent.resends;
        let faulted = |fault| OrderUnknownCause::BrokerFault { fault, status, resends };
        match sent.api {
            OutboundApi::Kiwoom(api) => match judge(api, status, &body) {
                Ok(_) => match serde_json::from_str::<KiwoomOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                    Some(order_no) => self.settle(&sent.idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out),
                    None => self.unknown(now_ms, sent, unreadable, out),
                },
                Err(failure) => match failure.category() {
                    Category::RateLimit if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                        if let Some(entry) = self.keys.get_mut(&sent.key) {
                            entry.windows.rate_limited(api.as_str(), now_ms);
                            if let Some(allowance) = failure.rate_allowance() {
                                entry.windows.set_limit(api.as_str(), allowance);
                            }
                        }
                        sent.resends += 1;
                        self.send_order(now_ms, sent, out);
                    }
                    Category::UpstreamDown => self.unknown(now_ms, sent, faulted(OrderBrokerFault::UpstreamDown), out),
                    Category::Transient => self.unknown(now_ms, sent, faulted(OrderBrokerFault::Transient), out),
                    Category::Protocol => self.unknown(now_ms, sent, faulted(OrderBrokerFault::Protocol), out),
                    category => match Rejection::kiwoom_call(&failure) {
                        Some(rejection) => self.order_rejected(now_ms, sent, rejection, out),
                        None => {
                            if let Some(text) = failure.neutral_text() {
                                out.push(Output::Event(EngineEvent::OrderRefusal { key: sent.idempotency.clone(), text: text.to_owned() }));
                            }
                            self.settle(&sent.idempotency, failed(kiwoom_code(category)), out)
                        }
                    },
                },
            },
            OutboundApi::Kis(_) => match kis_judge_market(status, &body) {
                None => match serde_json::from_str::<KisOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                    Some(order_no) => self.settle(&sent.idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out),
                    None => self.unknown(now_ms, sent, unreadable, out),
                },
                Some(failure) => match failure.category() {
                    KisCategory::RateLimited if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                        if let Some(entry) = self.keys.get_mut(&sent.key) {
                            entry.windows.rate_limited(KIS_WINDOW, now_ms);
                        }
                        sent.resends += 1;
                        self.send_order(now_ms, sent, out);
                    }
                    KisCategory::Transient => self.unknown(now_ms, sent, faulted(OrderBrokerFault::Transient), out),
                    KisCategory::Unknown => self.unknown(now_ms, sent, faulted(OrderBrokerFault::Unclassified), out),
                    category => match Rejection::kis_call(category) {
                        Some(rejection) => self.order_rejected(now_ms, sent, rejection, out),
                        None => self.settle(&sent.idempotency, failed(kis_code(category)), out),
                    },
                },
            },
        }
    }

    fn order_rejected(&mut self, now_ms: i64, sent: Outbound, rejection: Rejection, out: &mut Vec<Output>) {
        if !sent.revoked {
            self.reject(now_ms, sent.key, rejection, out);
        }
        self.settle(&sent.idempotency, failed(rejection.error_code()), out);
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

    fn unknown(&mut self, now_ms: i64, sent: Outbound, cause: OrderUnknownCause, out: &mut Vec<Output>) {
        self.diagnose(now_ms, &sent.idempotency, sent.sent_at_ms, cause, out);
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
                out.push(Output::Event(EngineEvent::Account { target, update: AccountUpdate::OrderChanged { order_no, filled_quantity: None, order: None } }));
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
