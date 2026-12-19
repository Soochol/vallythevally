use broker_core::account::kst_day_text;
use broker_core::capability::reject_unsupported;
use broker_core::ledger::{OrderState, Unresolved};
use broker_core::limit::{KIS_WINDOW, Priority};
use broker_core::reconcile::should_hold_unknown;
use broker_core::seats::KeyId;
use contract::Broker;
use contract::gateway::{AccountUpdate, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderFunding, OrderNo, OrderPrice, OrderSide};
use contract::order_diagnostic::{OrderAnswerStage, OrderBrokerFault, OrderUnknownCause};
use contract::secret::SecretText;
use kis_core::account::{KisOrderAck, kis_account_parts};
use kis_core::api_id::KisTradingApiId;
use kis_core::auth::rest_headers;
use kis_core::classify::kis_code;
use kis_core::error::{Category as KisCategory, judge_market as kis_judge_market};
use kis_core::order::{credit_buy_request as kis_credit_buy_request, place_request as kis_place_request};
use kiwoom_core::account::KiwoomOrderAck;
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, judge};
use kiwoom_core::order::{credit_buy_request, place_request};

use crate::call::{FailStage, HttpCall, HttpHeader, HttpResult, Output};
use crate::event::EngineEvent;

use super::credit_sell::{BrokerRejection, CreditSellMode, CreditSellSpec};
use super::key::Entry;
use super::lifecycle::Rejection;
use super::origin::Change;
use super::view::{as_duplicate, failed, unknown_outcome};
use super::{Engine, MAX_UNSENT_MEMORY, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) const CREDIT_INELIGIBLE_TEXT: &str = "이 종목은 신용으로 살 수 없습니다";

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
    pub(super) credit_sell: Option<Box<CreditSellMode>>,
}

impl Outbound {
    fn can_withdraw(&self) -> bool {
        self.resends == 0 && !matches!(self.credit_sell.as_deref(), Some(CreditSellMode::Split(split)) if split.has_progress())
    }
}

enum Plan {
    Direct(OutboundApi, String),
    CreditSell(CreditSellSpec),
    Lookup,
}

fn check_cached_buying_power(entry: &Entry, command: &OrderCommand) -> Option<(GatewayErrorCode, Option<String>)> {
    let OrderCommand::Place { symbol, side: OrderSide::Buy, price, quantity, funding, .. } = command else {
        return None;
    };
    match funding {
        OrderFunding::Cash | OrderFunding::CashMargin => {
            if let OrderPrice::Limit { price } = price
                && let Some(power) = entry.buying_powers.get(symbol)
            {
                let limit_won = match funding {
                    OrderFunding::CashMargin => power.cash_margin_limit_won(),
                    _ => power.cash_won,
                };
                if u64::from(*price) * u64::from(*quantity) > limit_won {
                    return Some((GatewayErrorCode::OverCashLimit, None));
                }
            }
        }
        OrderFunding::Credit => {
            if let Some(credit) = entry.credit_buying_powers.get(symbol) {
                if !credit.eligible {
                    let text = credit.reason.clone().unwrap_or_else(|| CREDIT_INELIGIBLE_TEXT.to_owned());
                    return Some((GatewayErrorCode::BusinessRejected, Some(text)));
                }
                if let OrderPrice::Limit { price } = price
                    && u64::from(*price) * u64::from(*quantity) > credit.amount_won
                {
                    return Some((GatewayErrorCode::OverCashLimit, None));
                }
            }
        }
    }
    None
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
        if matches!(&command, OrderCommand::Amend { price, .. } if !matches!(price, OrderPrice::Limit { .. })) {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
        }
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
        if let Some(entry) = self.keys.get(&owner)
            && let Some((code, refusal)) = check_cached_buying_power(entry, &command)
        {
            if let Some(text) = refusal {
                out.push(Output::Event(EngineEvent::OrderRefusal { key: key.clone(), text }));
            }
            return self.refuse_unsent(&key, failed(code), out);
        }
        let plan = match &command {
            OrderCommand::Place { symbol, side, venue, price, quantity, funding, .. } => match (funding, side) {
                (OrderFunding::Credit, OrderSide::Sell) => Plan::CreditSell(CreditSellSpec {
                    target: target.clone(),
                    symbol: symbol.clone(),
                    venue: *venue,
                    price: *price,
                    quantity: *quantity,
                }),
                (OrderFunding::Credit, OrderSide::Buy) => match target.broker {
                    Broker::Kiwoom => {
                        let (api, body) = credit_buy_request(symbol, *venue, *price, *quantity);
                        Plan::Direct(OutboundApi::Kiwoom(api), body.to_string())
                    }
                    Broker::Kis => {
                        let (api, body) = kis_credit_buy_request(kis_parts.as_ref().expect("한투 계좌"), symbol, *venue, *price, *quantity, &kst_day_text(now_ms));
                        Plan::Direct(OutboundApi::Kis(api), body.to_string())
                    }
                },
                (OrderFunding::Cash | OrderFunding::CashMargin, _) => match target.broker {
                    Broker::Kiwoom => {
                        let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
                        Plan::Direct(OutboundApi::Kiwoom(api), body.to_string())
                    }
                    Broker::Kis => {
                        let (api, body) = kis_place_request(kis_parts.as_ref().expect("한투 계좌"), symbol, *side, *venue, *price, *quantity);
                        Plan::Direct(OutboundApi::Kis(api), body.to_string())
                    }
                },
            },
            OrderCommand::Amend { .. } | OrderCommand::Cancel { .. } => Plan::Lookup,
        };
        self.unsent.retain(|held| *held != key);
        self.book.begin(key.clone(), command.clone(), ());
        match plan {
            Plan::Direct(api, body) => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false, original: None, credit_sell: None }, out),
            Plan::CreditSell(spec) => self.start_credit_sell(now_ms, owner, key, spec, out),
            Plan::Lookup => self.change_order(now_ms, owner, Change { idempotency: key, command }, out),
        }
    }

    pub(super) fn withdraw_order(&mut self, key: IdempotencyKey, out: &mut Vec<Output>) {
        let Some(at) = self.queued.iter().position(|(_, held)| held.idempotency == key && held.can_withdraw()) else { return };
        self.queued.remove(at);
        self.unsent(key, GatewayErrorCode::NotSent, out);
    }

    pub(super) fn drop_queued_order(&mut self, sent: Outbound, code: GatewayErrorCode, out: &mut Vec<Output>) {
        match sent.credit_sell {
            Some(mode) => self.credit_sell_disconnected(sent.idempotency, code, *mode, out),
            None => self.unsent(sent.idempotency, code, out),
        }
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
            return self.drop_queued_order(sent, GatewayErrorCode::NotConnected, out);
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

    pub(super) fn order_reply(&mut self, now_ms: i64, mut sent: Outbound, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body) = match result {
            HttpResult::Failed { stage: FailStage::Connect, .. } => {
                return match sent.credit_sell {
                    Some(mode) => self.credit_sell_disconnected(sent.idempotency, GatewayErrorCode::BrokerUnavailable, *mode, out),
                    None => self.unsent(sent.idempotency, GatewayErrorCode::BrokerUnavailable, out),
                };
            }
            HttpResult::Failed { stage, timed_out } => {
                let stage = if stage == FailStage::ReadBody { OrderAnswerStage::ReadBody } else { OrderAnswerStage::AwaitResponse };
                let cause = OrderUnknownCause::NoResponse { stage, timed_out, resends: sent.resends };
                return self.credit_sell_unknown(now_ms, sent, cause, out);
            }
            HttpResult::Answered { status, body, .. } => (status, body),
        };
        let unreadable = OrderUnknownCause::UnreadableAck { status, resends: sent.resends };
        let resends = sent.resends;
        let faulted = |fault| OrderUnknownCause::BrokerFault { fault, status, resends };
        match sent.api {
            OutboundApi::Kiwoom(api) => match judge(api, status, &body) {
                Ok(_) => match serde_json::from_str::<KiwoomOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                    Some(order_no) => self.on_order_accepted(now_ms, sent, order_no, out),
                    None => self.credit_sell_unknown(now_ms, sent, unreadable, out),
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
                    Category::UpstreamDown => self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::UpstreamDown), out),
                    Category::Transient => self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Transient), out),
                    Category::Protocol => self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Protocol), out),
                    category => match Rejection::kiwoom_call(&failure) {
                        Some(rejection) => self.credit_sell_auth_rejected(now_ms, sent, rejection, out),
                        None => {
                            let clear_business = matches!(category, Category::BusinessRejected | Category::InvalidRequest | Category::Unsupported | Category::SymbolMismatch);
                            let rejection = BrokerRejection { code: kiwoom_code(category), reason: failure.business_message().map(str::to_owned), clear_business };
                            self.handle_order_rejection(now_ms, sent, rejection, out);
                        }
                    },
                },
            },
            OutboundApi::Kis(_) => match kis_judge_market(status, &body) {
                None => match serde_json::from_str::<KisOrderAck>(&body).ok().and_then(|ack| ack.order_no().ok()) {
                    Some(order_no) => self.on_order_accepted(now_ms, sent, order_no, out),
                    None => self.credit_sell_unknown(now_ms, sent, unreadable, out),
                },
                Some(failure) => match failure.category() {
                    KisCategory::RateLimited if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                        if let Some(entry) = self.keys.get_mut(&sent.key) {
                            entry.windows.rate_limited(KIS_WINDOW, now_ms);
                        }
                        sent.resends += 1;
                        self.send_order(now_ms, sent, out);
                    }
                    KisCategory::Transient => self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Transient), out),
                    KisCategory::Unknown => self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Unclassified), out),
                    category => match Rejection::kis_call(category) {
                        Some(rejection) => self.credit_sell_auth_rejected(now_ms, sent, rejection, out),
                        None => {
                            let rejection = BrokerRejection { code: kis_code(category), reason: failure.message().map(str::to_owned), clear_business: category == KisCategory::BusinessRejected };
                            self.handle_order_rejection(now_ms, sent, rejection, out);
                        }
                    },
                },
            },
        }
    }

    fn accepts_kis_credit(&self, sent: &Outbound) -> bool {
        match sent.api {
            OutboundApi::Kis(KisTradingApiId::CreditBuy | KisTradingApiId::CreditSell) => true,
            OutboundApi::Kis(KisTradingApiId::ReviseCancel) => {
                let amends = self.book.record(&sent.idempotency).is_some_and(|record| matches!(record.command, OrderCommand::Amend { .. }));
                amends
                    && sent.original.as_ref().is_some_and(|original| self.keys.get(&sent.key).is_some_and(|entry| entry.kis_credit_orders.contains(original)))
            }
            _ => false,
        }
    }

    pub(super) fn tag_kis_credit_order(&mut self, owner: KeyId, order_no: &OrderNo) {
        let Some(entry) = self.keys.get_mut(&owner) else { return };
        entry.kis_credit_orders.insert(order_no.clone());
        self.spoil_open_listings(owner, Some(order_no));
    }

    fn on_order_accepted(&mut self, now_ms: i64, sent: Outbound, order_no: OrderNo, out: &mut Vec<Output>) {
        if !sent.revoked && self.accepts_kis_credit(&sent) {
            self.tag_kis_credit_order(sent.key, &order_no);
        }
        let placed_symbol = self.book.record(&sent.idempotency).and_then(|record| match &record.command {
            OrderCommand::Place { symbol, .. } => Some(symbol.clone()),
            _ => None,
        });
        if let Some(symbol) = placed_symbol
            && let Some(entry) = self.keys.get_mut(&sent.key)
        {
            entry.invalidate_buying_power(Some(&symbol));
        }
        match sent.credit_sell {
            Some(mode) => self.credit_sell_accepted(now_ms, sent.key, sent.idempotency, order_no, *mode, out),
            None => self.settle(&sent.idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out),
        }
    }

    fn handle_order_rejection(&mut self, now_ms: i64, sent: Outbound, rejection: BrokerRejection, out: &mut Vec<Output>) {
        match sent.credit_sell {
            Some(mode) => self.credit_sell_rejected(now_ms, sent.key, sent.idempotency, rejection, *mode, out),
            None => self.settle_rejected(&sent.idempotency, rejection.code, rejection.reason, out),
        }
    }

    pub(super) fn settle_rejected(&mut self, key: &IdempotencyKey, code: GatewayErrorCode, reason: Option<String>, out: &mut Vec<Output>) {
        if let Some(text) = reason {
            out.push(Output::Event(EngineEvent::OrderRefusal { key: key.clone(), text }));
        }
        self.settle(key, failed(code), out);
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

    pub(super) fn unknown(&mut self, now_ms: i64, sent: Outbound, cause: OrderUnknownCause, manual: bool, out: &mut Vec<Output>) {
        self.diagnose(now_ms, &sent.idempotency, sent.sent_at_ms, cause, out);
        let command = self.book.record(&sent.idempotency).map(|record| record.command.clone());
        match command {
            Some(command) if should_hold_unknown(&command) => {
                self.book.hold(Unresolved::new((), sent.idempotency.clone(), command, sent.sent_at_ms, now_ms));
                out.push(Output::Event(EngineEvent::OrderUnresolved { key: sent.idempotency.clone() }));
                if manual {
                    self.hand_to_user(&sent.idempotency, out);
                }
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
