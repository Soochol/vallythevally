use contract::Broker;
use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditResult};
use contract::device::{DevicePublicKey, DeviceSignature, check_signed_at};
use contract::gateway::{BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderSwitch};
use serde_json::json;
use server::trading::{KisTradingApiId, TradingApiId};

use crate::account::{self, KisOpenOrdersPage, KisOrderAck, KiwoomOpenOrdersPage, KiwoomOrderAck, OrderOrigin, Unreadable, kis_account_parts};
use crate::actor::{CallCredential, Route};
use crate::book::OrderState;
use crate::audit::AuditSink;
use crate::broker::AccountPort;
use crate::desk::{Call, KIS_OPEN_ORDERS_QUERY, error, kis_pages, kiwoom_pages, kiwoom_serves, unreadable};
use crate::lease::LeaseTable;
use crate::limit::{KIS_WINDOW, Priority};
use crate::live::{CallFailure, KisCredentials, Page};

pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
const KIWOOM_LIMIT: &str = "0";
const KIWOOM_MARKET: &str = "3";
const KIWOOM_BEST_LIMIT: &str = "6";
const KIS_LIMIT: &str = "00";
const KIS_MARKET: &str = "01";
const KIS_BEST_LIMIT: &str = "03";
const KIS_REVISE: &str = "01";
const KIS_CANCEL: &str = "02";

enum Sent {
    Accepted(OrderNo),
    Refused(GatewayError),
    Unknown,
}

fn verify_device(call_ctx: &crate::tenant::TenantCtx, key: &DevicePublicKey, message: &str, signature: &DeviceSignature, signed_at_ms: i64, now_ms: i64) -> Result<(), GatewayError> {
    if key.fingerprint() != call_ctx.device_key() {
        return Err(error(GatewayErrorCode::BadSignature));
    }
    if check_signed_at(signed_at_ms, now_ms).is_err() {
        return Err(error(GatewayErrorCode::StaleSignature));
    }
    if !key.verify(message.as_bytes(), signature) {
        return Err(error(GatewayErrorCode::BadSignature));
    }
    Ok(())
}

async fn audit_event<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, event: AuditEvent) -> bool {
    audit.record(GatewayAuditRecord { account: call.ctx.account(), device_key: Some(call.ctx.device_key()), at_ms: (call.now)(), event }).await
}

pub(crate) async fn switch<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, switch: &SignedOrderSwitch) -> Result<GatewayReply, GatewayError> {
    verify_device(call.ctx, &switch.device_key, &SignedOrderSwitch::signing_input(switch.enabled, switch.signed_at_ms), &switch.signature, switch.signed_at_ms, (call.now)())?;
    {
        let now = (call.now)();
        let mut cell = call.cell.lock().expect("셀 잠금");
        if cell.actor(call.ctx).is_none() {
            return Err(error(GatewayErrorCode::NotConnected));
        }
        if !cell.book(call.ctx, now).is_some_and(|book| book.switch_is_newer(switch.signed_at_ms)) {
            return Err(error(GatewayErrorCode::StaleSignature));
        }
    }
    let recorded = audit_event(call, audit, AuditEvent::OrderSwitch { enabled: switch.enabled }).await;
    if switch.enabled && !recorded {
        tracing::warn!("주문 스위치를 켜는 감사 기록을 남기지 못해 켜지 않았다");
        return Err(error(GatewayErrorCode::BrokerUnavailable));
    }
    let now = (call.now)();
    let mut cell = call.cell.lock().expect("셀 잠금");
    if !cell.book(call.ctx, now).is_some_and(|book| book.mark_switch(switch.signed_at_ms)) {
        return Err(error(GatewayErrorCode::StaleSignature));
    }
    let actor = cell.actor_mut(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    actor.set_order_switch(switch.enabled);
    Ok(GatewayReply::OrderSwitch { enabled: switch.enabled })
}

fn unknown_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, retry_at_ms: None, manual_action_required: true } }
}

struct InFlightGuard<'a, L: LeaseTable> {
    cell: &'a std::sync::Mutex<crate::cell::Cell<L>>,
    ctx: crate::tenant::TenantCtx,
    now: &'a (dyn Fn() -> i64 + Send + Sync),
    key: contract::gateway::IdempotencyKey,
    done: Option<tokio::sync::watch::Sender<Option<GatewayOutcome>>>,
    sending: bool,
}

impl<L: LeaseTable> InFlightGuard<'_, L> {
    fn settle(&mut self, outcome: GatewayOutcome) {
        let now = (self.now)();
        if let Some(book) = self.cell.lock().expect("셀 잠금").book(&self.ctx, now) {
            book.finish(&self.key, outcome.clone());
        }
        if let Some(done) = self.done.take() {
            let _ = done.send(Some(outcome));
        }
    }

    fn release(&mut self, outcome: GatewayOutcome) {
        let now = (self.now)();
        if let Some(book) = self.cell.lock().expect("셀 잠금").book(&self.ctx, now) {
            book.forget(&self.key);
        }
        if let Some(done) = self.done.take() {
            let _ = done.send(Some(outcome));
        }
    }
}

impl<L: LeaseTable> Drop for InFlightGuard<'_, L> {
    fn drop(&mut self) {
        if self.done.is_none() {
            return;
        }
        if self.sending {
            tracing::warn!("주문을 보내는 도중 연결이 끊겨 결과를 알 수 없음으로 남겼다");
            self.settle(unknown_outcome());
            return;
        }
        let now = (self.now)();
        if let Some(book) = self.cell.lock().expect("셀 잠금").book(&self.ctx, now)
            && book.in_flight(&self.key)
        {
            book.forget(&self.key);
        }
        self.done = None;
    }
}

fn reply_of(outcome: &GatewayOutcome, duplicate: bool) -> Result<GatewayReply, GatewayError> {
    match outcome {
        GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, .. } } => Ok(GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate }),
        GatewayOutcome::Ok { reply } => Ok(reply.clone()),
        GatewayOutcome::Err { error } => Err(error.clone()),
    }
}

enum Start {
    Fresh(tokio::sync::watch::Sender<Option<GatewayOutcome>>),
    Wait(tokio::sync::watch::Receiver<Option<GatewayOutcome>>),
    Done(GatewayOutcome),
}

pub(crate) async fn place<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, audit: &dyn AuditSink, order: &SignedOrder, cash_only: bool) -> Result<GatewayReply, GatewayError> {
    verify_device(call.ctx, &order.device_key, &order.signing_input(), &order.signature, order.signed_at_ms, (call.now)())?;
    place_command(call, port, audit, order.idempotency_key.clone(), &order.command, OrderAuthority::Switch, cash_only).await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OrderAuthority {
    Switch,
    Lease { order_allowed: bool },
}

pub(crate) async fn place_command<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, audit: &dyn AuditSink, key: contract::gateway::IdempotencyKey, command: &OrderCommand, authority: OrderAuthority, cash_only: bool) -> Result<GatewayReply, GatewayError> {
    let start = {
        let now = (call.now)();
        let mut cell = call.cell.lock().expect("셀 잠금");
        let actor_switch = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?.order_switch();
        let switch_on = match authority {
            OrderAuthority::Switch => actor_switch,
            OrderAuthority::Lease { order_allowed } => order_allowed,
        };
        let book = cell.book(call.ctx, now).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
        match book.record(&key) {
            Some(record) if record.command != *command => return Err(error(GatewayErrorCode::IdempotencyConflict)),
            Some(record) => match &record.state {
                OrderState::InFlight(waiting) => Start::Wait(waiting.clone()),
                OrderState::Done(outcome) => Start::Done(outcome.clone()),
            },
            None if !switch_on => return Err(error(GatewayErrorCode::OrderSwitchOff)),
            None => Start::Fresh(book.begin(key.clone(), command.clone())),
        }
    };
    let done = match start {
        Start::Done(outcome) => return duplicated(call, audit, &key, &outcome).await,
        Start::Wait(mut waiting) => {
            let outcome = waiting.wait_for(Option::is_some).await.ok().and_then(|seen| seen.clone()).unwrap_or_else(unknown_outcome);
            return duplicated(call, audit, &key, &outcome).await;
        }
        Start::Fresh(done) => done,
    };
    let mut guard = InFlightGuard { cell: call.cell, ctx: *call.ctx, now: call.now, key: key.clone(), done: Some(done), sending: false };
    if command.target().broker == Broker::Kiwoom
        && let Some(unavailable) = call.upstream_blocked()
    {
        return Err(unavailable);
    }
    if cash_only {
        crate::desk::within_cash(call, port, command).await?;
    }
    if !audit_event(call, audit, AuditEvent::OrderIntent { idempotency_key: key.clone(), command: command.clone() }).await {
        tracing::warn!("주문 의도 감사 기록을 남기지 못해 주문을 보내지 않았다");
        return Err(error(GatewayErrorCode::BrokerUnavailable));
    }
    guard.sending = true;
    let sent = execute(call, port, command).await;
    let (outcome, result) = match sent {
        Sent::Accepted(order_no) => (GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: false } }, OrderAuditResult::Accepted { order_no }),
        Sent::Refused(failure) => {
            let code = failure.code;
            (GatewayOutcome::Err { error: failure }, OrderAuditResult::Refused { code })
        }
        Sent::Unknown => (unknown_outcome(), OrderAuditResult::Unknown),
    };
    if matches!(&outcome, GatewayOutcome::Err { error } if error.retry_at_ms.is_some()) {
        guard.release(outcome.clone());
    } else {
        guard.settle(outcome.clone());
    }
    if !audit_event(call, audit, AuditEvent::OrderResult { idempotency_key: key, result }).await {
        tracing::warn!("주문 결과 감사 기록을 남기지 못했다");
    }
    reply_of(&outcome, false)
}

async fn duplicated<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, key: &contract::gateway::IdempotencyKey, outcome: &GatewayOutcome) -> Result<GatewayReply, GatewayError> {
    let _ = audit_event(call, audit, AuditEvent::OrderResult { idempotency_key: key.clone(), result: OrderAuditResult::Duplicate }).await;
    reply_of(outcome, true)
}

fn venue_code(venue: OrderVenue) -> &'static str {
    match venue {
        OrderVenue::Krx => "KRX",
        OrderVenue::Nxt => "NXT",
        OrderVenue::Sor => "SOR",
    }
}

fn refused(code: GatewayErrorCode) -> Sent {
    Sent::Refused(error(code))
}

async fn write<L: LeaseTable, F, Fut>(call: &Call<'_, L>, route: &Route, window: &str, mut send: F) -> Result<Page, Sent>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<Page, CallFailure>>,
{
    let mut limited = 0u8;
    loop {
        call.admit(&route.fingerprint, window, Priority::Order).await.map_err(Sent::Refused)?;
        match send().await {
            Ok(page) => {
                if matches!(route.credential, CallCredential::Kiwoom { .. }) {
                    call.upstream_up();
                }
                return Ok(page);
            }
            Err(CallFailure::UpstreamDown) => {
                call.upstream_down();
                return Err(Sent::Unknown);
            }
            Err(CallFailure::RateLimited { allowance }) if limited < ORDER_RATE_LIMIT_RESENDS => {
                limited += 1;
                tracing::warn!(limited, "주문이 한도 초과로 거절되어 창이 비면 다시 보낸다");
                call.held(&route.fingerprint, window, allowance);
            }
            Err(CallFailure::RateLimited { .. }) => return Err(refused(GatewayErrorCode::RateLimited)),
            Err(CallFailure::Refused(code)) => return Err(refused(code)),
            Err(CallFailure::Lost) => return Err(Sent::Unknown),
        }
    }
}

async fn route_for<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef) -> Result<Route, Sent> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| refused(GatewayErrorCode::NotConnected))?;
    let single = routes.len() == 1;
    let mut unreachable = None;
    for route in routes {
        match target.broker {
            Broker::Kiwoom => match kiwoom_serves(call, port, &route, target).await {
                Ok(true) => return Ok(route),
                Ok(false) => continue,
                Err(failure) => {
                    unreachable.get_or_insert(failure);
                    continue;
                }
            },
            Broker::Kis if route.verified.is_some() || single => return Ok(route),
            Broker::Kis => continue,
        }
    }
    Err(match unreachable {
        Some(failure) => Sent::Refused(failure),
        None => refused(GatewayErrorCode::UnknownBrokerAccount),
    })
}

fn origin_of(origins: Vec<OrderOrigin>, original: &OrderNo) -> Result<OrderOrigin, Sent> {
    origins.into_iter().find(|origin| origin.order_no == *original).ok_or_else(|| refused(GatewayErrorCode::BusinessRejected))
}

fn ack_of<T: serde::de::DeserializeOwned>(page: &Page, read: impl Fn(&T) -> Result<OrderNo, Unreadable>) -> Sent {
    match serde_json::from_str::<T>(&page.body).map_err(|_| Unreadable("주문 응답 형식")).and_then(|ack| read(&ack)) {
        Ok(order_no) => Sent::Accepted(order_no),
        Err(reason) => {
            tracing::warn!(reason = reason.0, "주문 응답에서 주문번호를 읽지 못했다");
            Sent::Unknown
        }
    }
}

async fn kiwoom_execute<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
    let CallCredential::Kiwoom { access_token } = &route.credential else { return Err(refused(GatewayErrorCode::Unknown)) };
    let (tr, body) = match command {
        OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
            let (trade_type, unit_price) = match price {
                OrderPrice::Limit { price } => (KIWOOM_LIMIT, price.to_string()),
                OrderPrice::Market => (KIWOOM_MARKET, String::new()),
                OrderPrice::BestLimit => (KIWOOM_BEST_LIMIT, String::new()),
            };
            let tr = if *side == OrderSide::Buy { TradingApiId::Kt10000 } else { TradingApiId::Kt10001 };
            (tr, json!({ "dmst_stex_tp": venue_code(*venue), "stk_cd": symbol.as_str(), "ord_qty": quantity.to_string(), "ord_uv": unit_price, "trde_tp": trade_type }))
        }
        OrderCommand::Amend { symbol, original_order_no, price, quantity, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(refused(GatewayErrorCode::Unsupported)) };
            let pages: Vec<KiwoomOpenOrdersPage> = kiwoom_pages(call, port, route, TradingApiId::Ka10075, account::KIWOOM_OPEN_ORDERS_BODY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kiwoom_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            (TradingApiId::Kt10002, json!({ "dmst_stex_tp": origin.route, "orig_ord_no": origin.order_no.as_str(), "stk_cd": symbol.as_str(), "mdfy_qty": quantity.to_string(), "mdfy_uv": price.to_string() }))
        }
        OrderCommand::Cancel { symbol, original_order_no, quantity, .. } => {
            let pages: Vec<KiwoomOpenOrdersPage> = kiwoom_pages(call, port, route, TradingApiId::Ka10075, account::KIWOOM_OPEN_ORDERS_BODY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kiwoom_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            (TradingApiId::Kt10003, json!({ "dmst_stex_tp": origin.route, "orig_ord_no": origin.order_no.as_str(), "stk_cd": symbol.as_str(), "cncl_qty": quantity.unwrap_or(origin.remaining).to_string() }))
        }
    };
    let body = body.to_string();
    let page = write(call, route, tr.as_str(), || port.kiwoom_call(tr, access_token, &body, None)).await?;
    Ok(ack_of::<KiwoomOrderAck>(&page, KiwoomOrderAck::order_no))
}

async fn kis_execute<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
    let CallCredential::Kis { app_key, app_secret, access_token, .. } = &route.credential else { return Err(refused(GatewayErrorCode::Unknown)) };
    let parts = kis_account_parts(&command.target().broker_account).map_err(|_| refused(GatewayErrorCode::UnknownBrokerAccount))?;
    let credentials = KisCredentials { app_key, app_secret, access_token };
    let revise = |origin: &OrderOrigin, kind: &str, quantity: u32, price: u32| {
        let whole = if quantity >= origin.remaining { "Y" } else { "N" };
        json!({ "CANO": parts.cano, "ACNT_PRDT_CD": parts.product, "KRX_FWDG_ORD_ORGNO": origin.branch.clone().unwrap_or_default(), "ORGN_ODNO": origin.order_no.as_str(), "ORD_DVSN": KIS_LIMIT, "RVSE_CNCL_DVSN_CD": kind, "ORD_QTY": quantity.to_string(), "ORD_UNPR": price.to_string(), "QTY_ALL_ORD_YN": whole, "EXCG_ID_DVSN_CD": origin.route })
    };
    let (api, body) = match command {
        OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
            let (division, unit_price) = match price {
                OrderPrice::Limit { price } => (KIS_LIMIT, price.to_string()),
                OrderPrice::Market => (KIS_MARKET, "0".to_owned()),
                OrderPrice::BestLimit => (KIS_BEST_LIMIT, "0".to_owned()),
            };
            let api = if *side == OrderSide::Buy { KisTradingApiId::CashBuy } else { KisTradingApiId::CashSell };
            (api, json!({ "CANO": parts.cano, "ACNT_PRDT_CD": parts.product, "PDNO": symbol.as_str(), "ORD_DVSN": division, "ORD_QTY": quantity.to_string(), "ORD_UNPR": unit_price, "EXCG_ID_DVSN_CD": venue_code(*venue), "SLL_TYPE": if *side == OrderSide::Sell { "01" } else { "" }, "CNDT_PRIC": "" }))
        }
        OrderCommand::Amend { original_order_no, price, quantity, target, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(refused(GatewayErrorCode::Unsupported)) };
            let pages: Vec<KisOpenOrdersPage> = kis_pages(call, port, route, KisTradingApiId::Revisable, target, &KIS_OPEN_ORDERS_QUERY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kis_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            (KisTradingApiId::ReviseCancel, revise(&origin, KIS_REVISE, *quantity, *price))
        }
        OrderCommand::Cancel { original_order_no, quantity, target, .. } => {
            let pages: Vec<KisOpenOrdersPage> = kis_pages(call, port, route, KisTradingApiId::Revisable, target, &KIS_OPEN_ORDERS_QUERY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kis_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            let quantity = quantity.unwrap_or(origin.remaining);
            (KisTradingApiId::ReviseCancel, revise(&origin, KIS_CANCEL, quantity, 0))
        }
    };
    let body = body.to_string();
    let page = write(call, route, KIS_WINDOW, || port.kis_write(api, credentials, body.clone())).await?;
    Ok(ack_of::<KisOrderAck>(&page, KisOrderAck::order_no))
}

async fn execute<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, command: &OrderCommand) -> Sent {
    let quantity = match command {
        OrderCommand::Place { quantity, .. } | OrderCommand::Amend { quantity, .. } => Some(*quantity),
        OrderCommand::Cancel { quantity, .. } => *quantity,
    };
    if quantity == Some(0) {
        return refused(GatewayErrorCode::BusinessRejected);
    }
    let target = command.target();
    let route = match route_for(call, port, target).await {
        Ok(route) => route,
        Err(sent) => return sent,
    };
    let result = match target.broker {
        Broker::Kiwoom => kiwoom_execute(call, port, &route, command).await,
        Broker::Kis => kis_execute(call, port, &route, command).await,
    };
    result.unwrap_or_else(|sent| sent)
}
