use std::collections::{BTreeMap, VecDeque};

use broker_core::seats::KeyId;
use contract::Broker;
use contract::SymbolCode;
use contract::gateway::{BrokerAccountRef, GatewayErrorCode, GatewayOutcome, GatewayReply, Holding, IdempotencyKey, OrderNo, OrderPrice, OrderVenue};
use contract::order_diagnostic::OrderUnknownCause;
use kis_core::account::{KisBalancePage, kis_account_parts, kis_holdings};
use kis_core::api_id::KisTradingApiId;
use kis_core::order::credit_sell_request as kis_credit_sell_request;
use kiwoom_core::account::{KIWOOM_BALANCE_BODY, KiwoomBalancePage, kiwoom_holdings};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::order::{CreditSellDeal, credit_sell_request};

use crate::call::Output;
use crate::event::EngineEvent;

use super::Engine;
use super::lifecycle::Rejection;
use super::orders::{Outbound, OutboundApi};
use super::reads::{KisReadKind, Purpose, Read, pages};
use super::view::failed;

const KIWOOM_COMBINED_MAX_CREDIT_ROWS: usize = 5;
const MISSING_LOAN_DATE_TEXT: &str = "신용 대출일을 확인할 수 없습니다";
const INSUFFICIENT_QUANTITY_TEXT: &str = "신용 매도 가능 수량이 부족합니다";

#[derive(Clone)]
pub(super) struct CreditSellSpec {
    pub(super) target: BrokerAccountRef,
    pub(super) symbol: SymbolCode,
    pub(super) venue: OrderVenue,
    pub(super) price: OrderPrice,
    pub(super) quantity: u32,
}

pub(super) struct CreditSellRequest {
    pub(super) idempotency: IdempotencyKey,
    pub(super) spec: CreditSellSpec,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CreditSellLeg {
    pub(super) loan_date: String,
    pub(super) quantity: u32,
}

pub(super) struct SplitState {
    pub(super) spec: CreditSellSpec,
    pub(super) remaining: VecDeque<CreditSellLeg>,
    pub(super) current_qty: u32,
    pub(super) accepted_qty: u32,
    pub(super) rejected_qty: u32,
    pub(super) first_order_no: Option<OrderNo>,
    pub(super) last_refusal: Option<String>,
    pub(super) any_sent: bool,
}

impl SplitState {
    fn remaining_qty(&self) -> u32 {
        self.remaining.iter().fold(0u32, |sum, leg| sum.saturating_add(leg.quantity))
    }

    pub(super) fn has_progress(&self) -> bool {
        self.any_sent || self.accepted_qty > 0
    }
}

pub(super) struct BrokerRejection {
    pub(super) code: GatewayErrorCode,
    pub(super) reason: Option<String>,
    pub(super) clear_business: bool,
}

pub(super) enum CreditSellMode {
    Single,
    KiwoomCombined { spec: CreditSellSpec, fallback_legs: Vec<CreditSellLeg> },
    Split(SplitState),
}

#[derive(Debug, PartialEq, Eq)]
enum CreditSellPlan {
    Single(CreditSellLeg),
    KiwoomCombined { fallback_legs: Vec<CreditSellLeg> },
    Split(Vec<CreditSellLeg>),
}

#[derive(Debug, PartialEq, Eq)]
enum LotError {
    MissingLoanDate,
    InsufficientQuantity,
}

fn plan_credit_sell(holdings: &[Holding], symbol: &SymbolCode, quantity: u32, broker: Broker) -> Result<CreditSellPlan, LotError> {
    let total_credit_rows = holdings.iter().filter(|holding| holding.credit).count();
    let mut by_date: BTreeMap<String, u64> = BTreeMap::new();
    for holding in holdings.iter().filter(|holding| holding.credit && holding.symbol == *symbol && holding.sellable_quantity > 0) {
        let Some(loan_date) = holding.loan_date.as_ref() else {
            return Err(LotError::MissingLoanDate);
        };
        let entry = by_date.entry(loan_date.clone()).or_default();
        *entry = entry.saturating_add(holding.sellable_quantity);
    }
    let total_sellable = by_date.values().copied().fold(0u64, u64::saturating_add);
    if total_sellable < u64::from(quantity) {
        return Err(LotError::InsufficientQuantity);
    }
    let mut need = u64::from(quantity);
    let mut legs = Vec::new();
    for (loan_date, available) in by_date {
        if need == 0 {
            break;
        }
        let take = available.min(need);
        legs.push(CreditSellLeg { loan_date, quantity: take as u32 });
        need -= take;
    }
    match legs.len() {
        0 => Err(LotError::InsufficientQuantity),
        1 => Ok(CreditSellPlan::Single(legs.remove(0))),
        _ if broker == Broker::Kiwoom && total_credit_rows <= KIWOOM_COMBINED_MAX_CREDIT_ROWS => Ok(CreditSellPlan::KiwoomCombined { fallback_legs: legs }),
        _ => Ok(CreditSellPlan::Split(legs)),
    }
}

fn single_leg_call(spec: &CreditSellSpec, leg: &CreditSellLeg) -> Result<(OutboundApi, String), GatewayErrorCode> {
    match spec.target.broker {
        Broker::Kiwoom => {
            let (api, body) = credit_sell_request(&spec.symbol, spec.venue, spec.price, leg.quantity, CreditSellDeal::Single { loan_date: &leg.loan_date });
            Ok((OutboundApi::Kiwoom(api), body.to_string()))
        }
        Broker::Kis => {
            let parts = kis_account_parts(&spec.target.broker_account).map_err(|_| GatewayErrorCode::UnknownBrokerAccount)?;
            let (api, body) = kis_credit_sell_request(&parts, &spec.symbol, spec.venue, spec.price, leg.quantity, &leg.loan_date);
            Ok((OutboundApi::Kis(api), body.to_string()))
        }
    }
}

fn partial_refusal_text(accepted_qty: u32, rejected_qty: u32, last_refusal: Option<&str>) -> String {
    match last_refusal {
        Some(reason) => format!("신용 매도 일부 거절 · 접수 {accepted_qty}주, 거절 {rejected_qty}주 ({reason})"),
        None => format!("신용 매도 일부 거절 · 접수 {accepted_qty}주, 거절 {rejected_qty}주"),
    }
}

impl Engine {
    pub(super) fn start_credit_sell(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, spec: CreditSellSpec, out: &mut Vec<Output>) {
        let read = match spec.target.broker {
            Broker::Kiwoom => Read::kiwoom(owner, TradingApiId::Kt00018, KIWOOM_BALANCE_BODY.to_owned(), Purpose::CreditLots(CreditSellRequest { idempotency, spec })),
            Broker::Kis => match kis_account_parts(&spec.target.broker_account) {
                Ok(parts) => Read::kis(owner, KisTradingApiId::Balance, parts, KisReadKind::Balance, Purpose::CreditLots(CreditSellRequest { idempotency, spec })),
                Err(_) => return self.unsent(idempotency, GatewayErrorCode::UnknownBrokerAccount, out),
            },
        };
        self.send_read(now_ms, read, out);
    }

    pub(super) fn credit_lots_read(&mut self, now_ms: i64, owner: KeyId, revoked: bool, request: CreditSellRequest, bodies: &[String], out: &mut Vec<Output>) {
        let CreditSellRequest { idempotency, spec } = request;
        if revoked {
            return self.unsent(idempotency, GatewayErrorCode::NotConnected, out);
        }
        let holdings = match spec.target.broker {
            Broker::Kiwoom => pages::<KiwoomBalancePage>(bodies).and_then(|pages| kiwoom_holdings(&pages).ok()),
            Broker::Kis => pages::<KisBalancePage>(bodies).and_then(|pages| kis_holdings(&pages).ok()),
        };
        let Some(holdings) = holdings else {
            return self.unsent(idempotency, GatewayErrorCode::Unknown, out);
        };
        let plan = match plan_credit_sell(&holdings, &spec.symbol, spec.quantity, spec.target.broker) {
            Ok(plan) => plan,
            Err(LotError::MissingLoanDate) => {
                out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text: MISSING_LOAN_DATE_TEXT.to_owned() }));
                return self.unsent(idempotency, GatewayErrorCode::BusinessRejected, out);
            }
            Err(LotError::InsufficientQuantity) => {
                out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text: INSUFFICIENT_QUANTITY_TEXT.to_owned() }));
                return self.unsent(idempotency, GatewayErrorCode::BusinessRejected, out);
            }
        };
        match plan {
            CreditSellPlan::Single(leg) => match single_leg_call(&spec, &leg) {
                Ok((api, body)) => self.send_order(now_ms, Outbound { idempotency, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place: true, revoked: false, original: None, credit_sell: Some(Box::new(CreditSellMode::Single)) }, out),
                Err(code) => self.unsent(idempotency, code, out),
            },
            CreditSellPlan::KiwoomCombined { fallback_legs } => {
                let (api, body) = credit_sell_request(&spec.symbol, spec.venue, spec.price, spec.quantity, CreditSellDeal::Combined);
                self.send_order(
                    now_ms,
                    Outbound {
                        idempotency,
                        key: owner,
                        api: OutboundApi::Kiwoom(api),
                        body: body.to_string(),
                        sent_at_ms: now_ms,
                        resends: 0,
                        place: true,
                        revoked: false,
                        original: None,
                        credit_sell: Some(Box::new(CreditSellMode::KiwoomCombined { spec, fallback_legs })),
                    },
                    out,
                );
            }
            CreditSellPlan::Split(legs) => self.start_split(now_ms, owner, CreditSellRequest { idempotency, spec }, legs, false, out),
        }
    }

    fn start_split(&mut self, now_ms: i64, owner: KeyId, request: CreditSellRequest, legs: Vec<CreditSellLeg>, any_sent: bool, out: &mut Vec<Output>) {
        let CreditSellRequest { idempotency, spec } = request;
        let mut remaining: VecDeque<CreditSellLeg> = legs.into();
        let Some(first) = remaining.pop_front() else {
            return self.unsent(idempotency, GatewayErrorCode::BusinessRejected, out);
        };
        let split = SplitState { spec, remaining, current_qty: first.quantity, accepted_qty: 0, rejected_qty: 0, first_order_no: None, last_refusal: None, any_sent };
        self.dispatch_split_leg(now_ms, owner, idempotency, first, split, out);
    }

    fn send_next_split_leg(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, mut split: SplitState, out: &mut Vec<Output>) {
        let Some(next) = split.remaining.pop_front() else {
            return self.finish_split(idempotency, split, out);
        };
        split.current_qty = next.quantity;
        self.dispatch_split_leg(now_ms, owner, idempotency, next, split, out);
    }

    fn dispatch_split_leg(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, leg: CreditSellLeg, mut split: SplitState, out: &mut Vec<Output>) {
        let place = !split.any_sent;
        match single_leg_call(&split.spec, &leg) {
            Ok((api, body)) => self.send_order(
                now_ms,
                Outbound { idempotency, key: owner, api, body, sent_at_ms: now_ms, resends: 0, place, revoked: false, original: None, credit_sell: Some(Box::new(CreditSellMode::Split(split))) },
                out,
            ),
            Err(code) => {
                if split.accepted_qty > 0 {
                    split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
                    self.finish_split(idempotency, split, out);
                } else {
                    self.unsent(idempotency, code, out);
                }
            }
        }
    }

    pub(super) fn credit_sell_accepted(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, order_no: OrderNo, mode: CreditSellMode, out: &mut Vec<Output>) {
        match mode {
            CreditSellMode::Single | CreditSellMode::KiwoomCombined { .. } => {
                self.settle(&idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out);
            }
            CreditSellMode::Split(mut split) => {
                self.book.claim(std::iter::once(order_no.clone()));
                split.any_sent = true;
                split.accepted_qty = split.accepted_qty.saturating_add(split.current_qty);
                if split.first_order_no.is_none() {
                    split.first_order_no = Some(order_no);
                }
                if split.remaining.is_empty() {
                    self.finish_split(idempotency, split, out);
                } else {
                    self.send_next_split_leg(now_ms, owner, idempotency, split, out);
                }
            }
        }
    }

    pub(super) fn credit_sell_rejected(&mut self, now_ms: i64, owner: KeyId, idempotency: IdempotencyKey, rejection: BrokerRejection, mode: CreditSellMode, out: &mut Vec<Output>) {
        let BrokerRejection { code, reason, clear_business } = rejection;
        match mode {
            CreditSellMode::Single => {
                if let Some(text) = reason {
                    out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text }));
                }
                self.settle(&idempotency, failed(code), out);
            }
            CreditSellMode::KiwoomCombined { spec, fallback_legs } => {
                if clear_business {
                    self.start_split(now_ms, owner, CreditSellRequest { idempotency, spec }, fallback_legs, true, out);
                } else {
                    if let Some(text) = reason {
                        out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text }));
                    }
                    self.settle(&idempotency, failed(code), out);
                }
            }
            CreditSellMode::Split(mut split) => {
                split.any_sent = true;
                if clear_business {
                    split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty);
                    if reason.is_some() {
                        split.last_refusal = reason;
                    }
                    if split.remaining.is_empty() {
                        self.finish_split(idempotency, split, out);
                    } else {
                        self.send_next_split_leg(now_ms, owner, idempotency, split, out);
                    }
                } else if split.accepted_qty > 0 {
                    split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
                    if reason.is_some() {
                        split.last_refusal = reason;
                    }
                    self.finish_split(idempotency, split, out);
                } else {
                    if let Some(text) = reason {
                        out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text }));
                    }
                    self.settle(&idempotency, failed(code), out);
                }
            }
        }
    }

    pub(super) fn credit_sell_connect_failed(&mut self, idempotency: IdempotencyKey, mode: CreditSellMode, out: &mut Vec<Output>) {
        match mode {
            CreditSellMode::Single | CreditSellMode::KiwoomCombined { .. } => {
                self.unsent(idempotency, GatewayErrorCode::BrokerUnavailable, out);
            }
            CreditSellMode::Split(mut split) => {
                if !split.has_progress() {
                    self.unsent(idempotency, GatewayErrorCode::BrokerUnavailable, out);
                } else if split.accepted_qty > 0 {
                    split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
                    split.last_refusal = Some("연결 실패".to_owned());
                    self.finish_split(idempotency, split, out);
                } else if split.rejected_qty > 0 {
                    split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
                    if split.last_refusal.is_none() {
                        split.last_refusal = Some("연결 실패".to_owned());
                    }
                    self.finish_split(idempotency, split, out);
                } else {
                    self.settle(&idempotency, failed(GatewayErrorCode::BrokerUnavailable), out);
                }
            }
        }
    }

    pub(super) fn credit_sell_unknown(&mut self, now_ms: i64, mut sent: Outbound, cause: OrderUnknownCause, out: &mut Vec<Output>) {
        if let Some(mode) = sent.credit_sell.take()
            && let CreditSellMode::Split(split) = *mode
            && split.accepted_qty > 0
        {
            let remaining_qty = split.current_qty.saturating_add(split.remaining_qty());
            out.push(Output::Event(EngineEvent::OrderRefusal {
                key: sent.idempotency.clone(),
                text: format!("신용 매도 결과 미확인 · 접수 {}주, 미확인 {remaining_qty}주", split.accepted_qty),
            }));
        }
        self.unknown(now_ms, sent, cause, out);
    }

    pub(super) fn credit_sell_auth_rejected(&mut self, now_ms: i64, mut sent: Outbound, rejection: Rejection, out: &mut Vec<Output>) {
        if !sent.revoked {
            self.reject(now_ms, sent.key, rejection, out);
        }
        if let Some(mode) = sent.credit_sell.take()
            && let CreditSellMode::Split(mut split) = *mode
            && split.accepted_qty > 0
        {
            split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
            return self.finish_split(sent.idempotency, split, out);
        }
        self.settle(&sent.idempotency, failed(rejection.error_code()), out);
    }

    pub(super) fn credit_sell_disconnected(&mut self, idempotency: IdempotencyKey, code: GatewayErrorCode, mode: CreditSellMode, out: &mut Vec<Output>) {
        match mode {
            CreditSellMode::Split(mut split) if split.accepted_qty > 0 => {
                split.rejected_qty = split.rejected_qty.saturating_add(split.current_qty).saturating_add(split.remaining_qty());
                split.last_refusal = Some("연결 실패".to_owned());
                self.finish_split(idempotency, split, out);
            }
            _ => self.unsent(idempotency, code, out),
        }
    }

    fn finish_split(&mut self, idempotency: IdempotencyKey, split: SplitState, out: &mut Vec<Output>) {
        if split.rejected_qty == 0 {
            if let Some(order_no) = split.first_order_no {
                self.settle(&idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out);
            } else {
                self.settle(&idempotency, failed(GatewayErrorCode::BusinessRejected), out);
            }
        } else if split.accepted_qty == 0 {
            if let Some(text) = split.last_refusal {
                out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text }));
            }
            self.settle(&idempotency, failed(GatewayErrorCode::BusinessRejected), out);
        } else if let Some(order_no) = split.first_order_no {
            let text = partial_refusal_text(split.accepted_qty, split.rejected_qty, split.last_refusal.as_deref());
            out.push(Output::Event(EngineEvent::OrderRefusal { key: idempotency.clone(), text }));
            self.settle(&idempotency, GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: false } }, out);
        } else {
            self.settle(&idempotency, failed(GatewayErrorCode::BusinessRejected), out);
        }
    }
}
