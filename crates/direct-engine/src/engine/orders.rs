use broker_core::account::kst_day_text;
use broker_core::capability::reject_unsupported;
use broker_core::ledger::{OrderState, Unresolved};
use broker_core::limit::{KIS_WINDOW, Priority};
use broker_core::reconcile::should_hold_unknown;
use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::SymbolCode;
use contract::gateway::{AccountUpdate, BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderFunding, OrderNo, OrderPrice, OrderSide};
use contract::order_diagnostic::{OrderAnswerStage, OrderBrokerFault, OrderUnknownCause};
use contract::secret::SecretText;
use kis_core::account::{KisBuyingPage, KisOrderAck, kis_account_parts, kis_buying_power};
use kis_core::api_id::KisTradingApiId;
use kis_core::auth::rest_headers;
use kis_core::classify::kis_code;
use kis_core::error::{Category as KisCategory, judge_market as kis_judge_market};
use kis_core::order::{credit_buy_request as kis_credit_buy_request, place_request as kis_place_request};
use kiwoom_core::account::{KiwoomBuyingPage, KiwoomOrderAck, kiwoom_buying_power, kiwoom_buying_power_body};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{Category, judge};
use kiwoom_core::order::{credit_buy_request, place_request};
use toss_core::account::parse_buying_power as toss_parse_buying_power;
use toss_core::error::{TossErrorCategory, classify_http_error as toss_classify_http_error};
use toss_core::order::{cancel_request_body as toss_cancel_request_body, client_order_id_for as toss_client_order_id_for, modify_request_body as toss_modify_request_body, parse_order_ack as toss_parse_order_ack, place_request_body as toss_place_request_body};
use toss_core::wire::{TOSS_ORDERS_PATH, cancel_order_path as toss_cancel_order_path, modify_order_path as toss_modify_order_path, rest_headers as toss_rest_headers};

use crate::call::{FailStage, HttpCall, HttpHeader, HttpResult, Output};
use crate::event::EngineEvent;

use super::credit_sell::{BrokerRejection, CreditSellMode, CreditSellSpec};
use super::key::{BuyingPowerState, Entry};
use super::lifecycle::{Rejection, TOSS_WINDOW};
use super::origin::Change;
use super::reads::{KisReadKind, Purpose, Read, TossReadKind, pages};
use super::view::{as_duplicate, failed, unknown_outcome};
use super::{Engine, MAX_UNSENT_MEMORY, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) const CREDIT_INELIGIBLE_TEXT: &str = "이 종목은 신용으로 살 수 없습니다";
pub(super) const TOSS_PLACE_API_ID: &str = "toss_place_order";
const TOSS_MODIFY_API_ID: &str = "toss_modify_order";
const TOSS_CANCEL_API_ID: &str = "toss_cancel_order";
const TOSS_OPPOSITE_PENDING_FALLBACK: &str = "반대 방향 미체결 주문이 있습니다";

pub(super) fn toss_get_headers(token: &str, account_seq: Option<i64>) -> Vec<HttpHeader> {
    let seq_text = account_seq.map(|seq| seq.to_string());
    toss_rest_headers(token, seq_text.as_deref()).into_iter().map(|(name, value)| HttpHeader::new(name, value)).collect()
}

pub(super) fn toss_json_headers(token: &str, account_seq: Option<i64>) -> Vec<HttpHeader> {
    let mut headers = toss_get_headers(token, account_seq);
    headers.push(HttpHeader::new("Content-Type", "application/json"));
    headers
}

pub(super) enum OutboundApi {
    Kiwoom(TradingApiId),
    Kis(KisTradingApiId),
    Toss { path: String, api_id: &'static str },
}

impl OutboundApi {
    fn window_key(&self) -> &'static str {
        match self {
            OutboundApi::Kiwoom(api) => api.as_str(),
            OutboundApi::Kis(_) => KIS_WINDOW,
            OutboundApi::Toss { .. } => TOSS_WINDOW,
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

pub(super) struct CashLimitCheckSpec {
    target: BrokerAccountRef,
    symbol: SymbolCode,
    price: u32,
    order_won: u64,
    api: OutboundApi,
    body: String,
}

pub(super) struct CashLimitCheckRequest {
    pub(super) idempotency: IdempotencyKey,
    spec: CashLimitCheckSpec,
}

enum Plan {
    Direct(OutboundApi, String),
    DirectChange { api: OutboundApi, body: String, original: OrderNo },
    CashLimitCheck(CashLimitCheckSpec),
    CreditSell(CreditSellSpec),
    Lookup,
}

enum BuyingPowerCheck {
    Allow,
    Refuse(GatewayErrorCode, Option<String>),
    RefreshCashLimit { symbol: SymbolCode, price: u32, order_won: u64 },
}

fn check_cached_buying_power(entry: &Entry, command: &OrderCommand, in_flight: u64) -> BuyingPowerCheck {
    let OrderCommand::Place { symbol, side: OrderSide::Buy, price, quantity, funding, .. } = command else {
        return BuyingPowerCheck::Allow;
    };
    match funding {
        OrderFunding::Cash => {
            if let OrderPrice::Limit { price } = price {
                let order_won = u64::from(*price) * u64::from(*quantity);
                match entry.buying_powers.get(symbol) {
                    Some(BuyingPowerState::Fresh(power)) => {
                        if order_won > power.cash_won.saturating_sub(in_flight) {
                            return BuyingPowerCheck::Refuse(GatewayErrorCode::OverCashLimit, None);
                        }
                    }
                    Some(BuyingPowerState::Deducted { cash_won }) => {
                        if order_won > cash_won.saturating_sub(in_flight) {
                            return BuyingPowerCheck::Refuse(GatewayErrorCode::OverCashLimit, None);
                        }
                    }
                    Some(BuyingPowerState::NeedsRefresh) => {
                        return BuyingPowerCheck::RefreshCashLimit { symbol: symbol.clone(), price: *price, order_won };
                    }
                    None => {}
                }
            }
        }
        OrderFunding::CashMargin => {
            if let OrderPrice::Limit { price } = price
                && let Some(BuyingPowerState::Fresh(power)) = entry.buying_powers.get(symbol)
                && u64::from(*price) * u64::from(*quantity) > power.cash_margin_limit_won()
            {
                return BuyingPowerCheck::Refuse(GatewayErrorCode::OverCashLimit, None);
            }
        }
        OrderFunding::Credit => {
            if let Some(credit) = entry.credit_buying_powers.get(symbol) {
                if !credit.eligible {
                    let text = credit.reason.clone().unwrap_or_else(|| CREDIT_INELIGIBLE_TEXT.to_owned());
                    return BuyingPowerCheck::Refuse(GatewayErrorCode::BusinessRejected, Some(text));
                }
                if let OrderPrice::Limit { price } = price
                    && u64::from(*price) * u64::from(*quantity) > credit.amount_won
                {
                    return BuyingPowerCheck::Refuse(GatewayErrorCode::OverCashLimit, None);
                }
            }
        }
    }
    BuyingPowerCheck::Allow
}

impl Engine {
    pub(super) fn place_order(&mut self, now_ms: i64, key: IdempotencyKey, command: OrderCommand, confirm_high_value: bool, out: &mut Vec<Output>) {
        let refuse = |out: &mut Vec<Output>, code| out.push(Output::Event(EngineEvent::OrderResult { key: key.clone(), outcome: failed(code) }));
        let target = command.target().clone();
        if !self.states.supports(target.broker) {
            return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
        }
        if let Err(code) = reject_unsupported(&target.broker.profile().trading, &command) {
            return self.refuse_unsent(&key, failed(code), out);
        }
        let kis_parts = match target.broker {
            Broker::Kiwoom | Broker::Toss => None,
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
        let in_flight = self.in_flight_cash_buy(owner, None);
        let refresh_cash_limit = match self.keys.get(&owner).map(|entry| check_cached_buying_power(entry, &command, in_flight)) {
            Some(BuyingPowerCheck::Refuse(code, refusal)) => {
                if let Some(text) = refusal {
                    out.push(Output::Event(EngineEvent::OrderRefusal { key: key.clone(), text }));
                }
                return self.refuse_unsent(&key, failed(code), out);
            }
            Some(BuyingPowerCheck::RefreshCashLimit { symbol, price, order_won }) => Some((symbol, price, order_won)),
            Some(BuyingPowerCheck::Allow) | None => None,
        };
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
                        let Some((api, body)) = kis_credit_buy_request(kis_parts.as_ref().expect("한투 계좌"), symbol, *venue, *price, *quantity, &kst_day_text(now_ms)) else {
                            return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
                        };
                        Plan::Direct(OutboundApi::Kis(api), body.to_string())
                    }
                    Broker::Toss => return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out),
                },
                (OrderFunding::Cash | OrderFunding::CashMargin, _) => {
                    let (api, body) = match target.broker {
                        Broker::Kiwoom => {
                            let (api, body) = place_request(symbol, *side, *venue, *price, *quantity);
                            (OutboundApi::Kiwoom(api), body.to_string())
                        }
                        Broker::Kis => {
                            let Some((api, body)) = kis_place_request(kis_parts.as_ref().expect("한투 계좌"), symbol, *side, *venue, *price, *quantity) else {
                                return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
                            };
                            (OutboundApi::Kis(api), body.to_string())
                        }
                        Broker::Toss => {
                            let client_order_id = toss_client_order_id_for(&key);
                            let Some(body) = toss_place_request_body(symbol, *side, *price, *quantity, &client_order_id, confirm_high_value) else {
                                return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
                            };
                            (OutboundApi::Toss { path: TOSS_ORDERS_PATH.to_owned(), api_id: TOSS_PLACE_API_ID }, body)
                        }
                    };
                    match refresh_cash_limit {
                        Some((check_symbol, check_price, order_won)) => Plan::CashLimitCheck(CashLimitCheckSpec {
                            target: target.clone(),
                            symbol: check_symbol,
                            price: check_price,
                            order_won,
                            api,
                            body,
                        }),
                        None => Plan::Direct(api, body),
                    }
                }
            },
            OrderCommand::Amend { original_order_no, price, quantity, .. } if target.broker == Broker::Toss => {
                let Some(body) = toss_modify_request_body(*price, *quantity, confirm_high_value) else {
                    return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
                };
                Plan::DirectChange {
                    api: OutboundApi::Toss { path: toss_modify_order_path(original_order_no.as_str()), api_id: TOSS_MODIFY_API_ID },
                    body,
                    original: original_order_no.clone(),
                }
            }
            OrderCommand::Cancel { original_order_no, quantity: None, .. } if target.broker == Broker::Toss => Plan::DirectChange {
                api: OutboundApi::Toss { path: toss_cancel_order_path(original_order_no.as_str()), api_id: TOSS_CANCEL_API_ID },
                body: toss_cancel_request_body().to_owned(),
                original: original_order_no.clone(),
            },
            OrderCommand::Cancel { quantity: Some(_), .. } if target.broker == Broker::Toss => {
                return self.refuse_unsent(&key, failed(GatewayErrorCode::Unsupported), out);
            }
            OrderCommand::Amend { .. } | OrderCommand::Cancel { .. } => Plan::Lookup,
        };
        self.unsent.retain(|held| *held != key);
        self.book.begin(key.clone(), command.clone(), ());
        self.confirm_high_values.insert(key.clone(), confirm_high_value);
        match plan {
            Plan::Direct(api, body) => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false, original: None, credit_sell: None }, out),
            Plan::DirectChange { api, body, original } => self.send_order(now_ms, Outbound { idempotency: key, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: false, revoked: false, original: Some(original), credit_sell: None }, out),
            Plan::CashLimitCheck(spec) => self.start_cash_limit_check(now_ms, owner, key, spec, out),
            Plan::CreditSell(spec) => self.start_credit_sell(now_ms, owner, key, spec, out),
            Plan::Lookup => self.change_order(now_ms, owner, Change { idempotency: key, command }, out),
        }
    }

    pub(super) fn in_flight_cash_buy(&self, owner: KeyId, exclude: Option<&IdempotencyKey>) -> u64 {
        let sent = self.pending.values().filter_map(|pending| match pending {
            Pending::Order(sent) => Some(sent),
            _ => None,
        });
        let waiting = self.queued.iter().map(|(_, sent)| sent);
        sent.chain(waiting)
            .filter(|sent| sent.key == owner && !sent.revoked && exclude != Some(&sent.idempotency))
            .filter_map(|sent| self.book.record(&sent.idempotency))
            .filter_map(|record| match &record.command {
                OrderCommand::Place {
                    side: OrderSide::Buy,
                    price: OrderPrice::Limit { price },
                    quantity,
                    funding: OrderFunding::Cash | OrderFunding::CashMargin,
                    ..
                } => Some(u64::from(*price) * u64::from(*quantity)),
                _ => None,
            })
            .fold(0u64, u64::saturating_add)
    }

    fn start_cash_limit_check(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, spec: CashLimitCheckSpec, out: &mut Vec<Output>) {
        let read = match spec.target.broker {
            Broker::Kiwoom => {
                let body = kiwoom_buying_power_body(&spec.symbol, spec.price);
                Read::kiwoom(owner, TradingApiId::Kt00011, body, Purpose::CashLimitCheck(CashLimitCheckRequest { idempotency, spec }))
            }
            Broker::Kis => match kis_account_parts(&spec.target.broker_account) {
                Ok(parts) => {
                    let kind = KisReadKind::BuyingPower { symbol: spec.symbol.clone(), price: spec.price };
                    Read::kis(owner, KisTradingApiId::Buyable, parts, kind, Purpose::CashLimitCheck(CashLimitCheckRequest { idempotency, spec }))
                }
                Err(_) => return self.unsent(idempotency, GatewayErrorCode::UnknownBrokerAccount, out),
            },
            Broker::Toss => {
                let Some(account_seq) = self.keys.get(&owner).and_then(|entry| entry.toss_account_seq) else {
                    return self.unsent(idempotency, GatewayErrorCode::NotConnected, out);
                };
                let kind = TossReadKind::BuyingPower;
                Read::toss(owner, Some(account_seq), kind, Purpose::CashLimitCheck(CashLimitCheckRequest { idempotency, spec }))
            }
        };
        self.send_read(now_ms, read, out);
    }

    pub(super) fn cash_limit_checked(&mut self, now_ms: i64, owner: KeyId, sent_seq: u64, request: CashLimitCheckRequest, bodies: &[String], out: &mut Vec<Output>) {
        let CashLimitCheckRequest { idempotency, spec } = request;
        let power = match spec.target.broker {
            Broker::Kiwoom => pages::<KiwoomBuyingPage>(bodies).and_then(|pages| pages.first().and_then(|page| kiwoom_buying_power(page).ok())),
            Broker::Kis => pages::<KisBuyingPage>(bodies).and_then(|pages| pages.first().and_then(|page| kis_buying_power(page).ok())),
            Broker::Toss => bodies.first().and_then(|body| toss_parse_buying_power(body, spec.price).ok()),
        };
        let Some(power) = power else {
            return self.unsent(idempotency, GatewayErrorCode::Unknown, out);
        };
        let in_flight = self.in_flight_cash_buy(owner, Some(&idempotency));
        let seq_matches = self.keys.get(&owner).is_some_and(|entry| entry.order_accept_seq == sent_seq);
        let cash_limit = if seq_matches {
            if let Some(entry) = self.keys.get_mut(&owner) {
                entry.buying_powers.insert(spec.symbol.clone(), BuyingPowerState::Fresh(power));
            }
            Some(power.cash_won)
        } else {
            match self.keys.get(&owner).and_then(|entry| entry.buying_powers.get(&spec.symbol).copied()) {
                Some(BuyingPowerState::Fresh(current)) => Some(current.cash_won),
                Some(BuyingPowerState::Deducted { cash_won }) => Some(cash_won),
                Some(BuyingPowerState::NeedsRefresh) => return self.start_cash_limit_check(now_ms, owner, idempotency, spec, out),
                None => None,
            }
        };
        if let Some(cash_won) = cash_limit
            && spec.order_won > cash_won.saturating_sub(in_flight)
        {
            return self.unsent(idempotency, GatewayErrorCode::OverCashLimit, out);
        }
        self.send_order(
            now_ms,
            Outbound { idempotency, key: owner, api: spec.api, body: spec.body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false, original: None, credit_sell: None },
            out,
        );
    }

    pub(super) fn withdraw_order(&mut self, key: IdempotencyKey, out: &mut Vec<Output>) {
        if let Some(at) = self.queued.iter().position(|(_, held)| held.idempotency == key && held.can_withdraw()) {
            self.queued.remove(at);
            self.unsent(key, GatewayErrorCode::NotSent, out);
            return;
        }
        if let Some(at) = self.queued_reads.iter().position(|(_, read)| matches!(&read.purpose, Purpose::CashLimitCheck(request) if request.idempotency == key)) {
            self.queued_reads.remove(at);
            self.unsent(key, GatewayErrorCode::NotSent, out);
        }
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
        let call = match &sent.api {
            OutboundApi::Kiwoom(api) => HttpCall::kiwoom(call_id, api.path().to_owned(), api.as_str().to_owned(), Some(token), SecretText::new(sent.body.clone()), None, order_key),
            OutboundApi::Kis(api) => {
                let headers = rest_headers(app_key.expose(), app_secret.expose(), token.expose(), api.tr_id(), false)
                    .into_iter()
                    .map(|(name, value)| HttpHeader::new(name, value))
                    .collect();
                HttpCall::kis_post(call_id, api.path().to_owned(), api.tr_id().to_owned(), Some(token), headers, SecretText::new(sent.body.clone()), order_key)
            }
            OutboundApi::Toss { path, api_id } => {
                let Some(account_seq) = self.keys.get(&sent.key).and_then(|entry| entry.toss_account_seq) else {
                    return self.drop_queued_order(sent, GatewayErrorCode::NotConnected, out);
                };
                let headers = toss_json_headers(token.expose(), Some(account_seq));
                HttpCall::toss_post(call_id, path.clone(), (*api_id).to_owned(), Some(token), headers, SecretText::new(sent.body.clone()), order_key)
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
            OutboundApi::Toss { .. } => {
                if (200..300).contains(&status) {
                    match toss_parse_order_ack(&body) {
                        Ok(order_no) => self.on_order_accepted(now_ms, sent, order_no, out),
                        Err(_) => self.credit_sell_unknown(now_ms, sent, unreadable, out),
                    }
                } else {
                    let err = toss_classify_http_error(status, &body);
                    match err.category {
                        TossErrorCategory::RateLimited if sent.resends < ORDER_RATE_LIMIT_RESENDS => {
                            if let Some(entry) = self.keys.get_mut(&sent.key) {
                                entry.windows.rate_limited(TOSS_WINDOW, now_ms);
                            }
                            sent.resends += 1;
                            if let Some(retry_after_ms) = err.retry_after_ms.filter(|&ms| ms > 0) {
                                self.queued.push((now_ms + retry_after_ms, sent));
                            } else {
                                self.send_order(now_ms, sent, out);
                            }
                        }
                        TossErrorCategory::RateLimited => self.settle(&sent.idempotency, failed(GatewayErrorCode::RateLimited), out),
                        TossErrorCategory::AuthRevoked => {
                            if !sent.revoked {
                                self.block(now_ms, sent.key, BlockReason::TokenLost, out);
                            }
                            self.settle(&sent.idempotency, failed(GatewayErrorCode::AuthBlocked), out);
                        }
                        TossErrorCategory::TokenExpired => {
                            if !sent.revoked {
                                self.reissue_expired_token(now_ms, sent.key, out);
                            }
                            self.settle(&sent.idempotency, failed(GatewayErrorCode::TokenInvalid), out);
                        }
                        TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked => {
                            if !sent.revoked {
                                self.block(now_ms, sent.key, BlockReason::TokenRejected, out);
                            }
                            self.settle(&sent.idempotency, failed(GatewayErrorCode::AuthBlocked), out);
                        }
                        TossErrorCategory::RequestInProgress | TossErrorCategory::Transient => {
                            self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Transient), out);
                        }
                        TossErrorCategory::Unknown => {
                            self.credit_sell_unknown(now_ms, sent, faulted(OrderBrokerFault::Unclassified), out);
                        }
                        TossErrorCategory::OppositePendingOrder => {
                            let reason = err.refusal_text().unwrap_or(TOSS_OPPOSITE_PENDING_FALLBACK).to_owned();
                            self.settle_rejected(&sent.idempotency, GatewayErrorCode::BusinessRejected, Some(reason), out);
                        }
                        TossErrorCategory::BusinessRejected => {
                            self.settle_rejected(&sent.idempotency, GatewayErrorCode::BusinessRejected, err.refusal_text().map(str::to_owned), out);
                        }
                    }
                }
            }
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
        if !sent.revoked
            && let Some(command) = self.book.record(&sent.idempotency).map(|record| &record.command)
            && let Some(entry) = self.keys.get_mut(&sent.key)
        {
            match command {
                OrderCommand::Place {
                    symbol,
                    side: OrderSide::Buy,
                    price: OrderPrice::Limit { price },
                    quantity,
                    funding: OrderFunding::Cash | OrderFunding::CashMargin,
                    ..
                } => entry.deduct_buying_power(u64::from(*price) * u64::from(*quantity), symbol),
                OrderCommand::Place { .. } | OrderCommand::Amend { .. } | OrderCommand::Cancel { .. } => entry.invalidate_buying_power(),
            }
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
        if !matches!(outcome, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, .. } }) {
            self.confirm_high_values.remove(key);
        }
        self.book.finish(key, outcome.clone());
        self.announce(key, outcome, out);
    }

    pub(super) fn unsent(&mut self, key: IdempotencyKey, code: GatewayErrorCode, out: &mut Vec<Output>) {
        self.confirm_high_values.remove(&key);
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
