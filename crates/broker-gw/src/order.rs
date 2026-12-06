use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditResult};
use contract::device::{DevicePublicKey, DeviceSignature, check_signed_at};
use contract::gateway::{BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, OrderCommand, SignedOrder, SignedOrderResolution, SignedOrderSwitch};

use crate::actor::Route;
use crate::adapter::{AnyAdapter, BrokerAdapter, Sent, refused};
use crate::audit::AuditSink;
use crate::book::OrderState;
use crate::broker::AccountPort;
use crate::desk::{Call, error};
use crate::lease::LeaseTable;

pub const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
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

pub(crate) fn verify_resolution(call_ctx: &crate::tenant::TenantCtx, resolution: &SignedOrderResolution, now_ms: i64) -> Result<(), GatewayError> {
    verify_device(call_ctx, &resolution.device_key, &resolution.signing_input(), &resolution.signature, resolution.signed_at_ms, now_ms)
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
    sent: Option<(OrderCommand, i64)>,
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

    fn settle_unknown(&mut self) {
        if let Some((command, sent_at_ms)) = self.sent.take() {
            crate::reconcile::hold_unknown(self.cell, &self.ctx, &self.key, &command, sent_at_ms, (self.now)());
        }
        self.settle(unknown_outcome());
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
            self.settle_unknown();
            return;
        }
        self.release(GatewayOutcome::Err { error: error(GatewayErrorCode::BrokerUnavailable) });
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
    Fenced(bool),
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

fn capability_gate<P: AccountPort>(port: &P, command: &OrderCommand) -> Result<(), GatewayError> {
    broker_core::capability::reject_unsupported(&port.trading_capabilities(command.target().broker), command).map_err(error)
}

pub(crate) async fn place_command<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, audit: &dyn AuditSink, key: contract::gateway::IdempotencyKey, command: &OrderCommand, authority: OrderAuthority, cash_only: bool) -> Result<GatewayReply, GatewayError> {
    capability_gate(port, command)?;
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
            None if matches!(command, OrderCommand::Place { .. }) && book.fence(command.target()).is_some() => Start::Fenced(book.fence(command.target()).unwrap_or(false)),
            None => Start::Fresh(book.begin(key.clone(), command.clone())),
        }
    };
    let done = match start {
        Start::Done(outcome) => return duplicated(call, audit, &key, &outcome).await,
        Start::Wait(mut waiting) => {
            let outcome = waiting.wait_for(Option::is_some).await.ok().and_then(|seen| seen.clone()).unwrap_or_else(unknown_outcome);
            if !still_recorded(call, &key) {
                return reply_of(&outcome, false);
            }
            return duplicated(call, audit, &key, &outcome).await;
        }
        Start::Fenced(manual) => {
            if AnyAdapter::of(command.target().broker).guards_upstream()
                && let Some(unavailable) = call.upstream_blocked()
            {
                return Err(unavailable);
            }
            return Err(GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: manual });
        }
        Start::Fresh(done) => done,
    };
    let mut guard = InFlightGuard { cell: call.cell, ctx: *call.ctx, now: call.now, key: key.clone(), done: Some(done), sending: false, sent: None };
    if let Err(refusal) = before_sending(call, port, audit, &key, command, cash_only).await {
        guard.release(GatewayOutcome::Err { error: refusal.clone() });
        return Err(refusal);
    }
    guard.sending = true;
    guard.sent = Some((command.clone(), (call.now)()));
    let sent = execute(call, port, command).await;
    let never_reached_broker = matches!(sent, Sent::Unsent(_));
    let (outcome, result) = match sent {
        Sent::Accepted(order_no) => (GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: false } }, OrderAuditResult::Accepted { order_no }),
        Sent::Unsent(failure) | Sent::Refused(failure) => {
            let code = failure.code;
            (GatewayOutcome::Err { error: failure }, OrderAuditResult::Refused { code })
        }
        Sent::Unknown => (unknown_outcome(), OrderAuditResult::Unknown),
    };
    if matches!(result, OrderAuditResult::Unknown) {
        guard.settle_unknown();
    } else if never_reached_broker {
        guard.release(outcome.clone());
    } else {
        guard.settle(outcome.clone());
    }
    if !audit_event(call, audit, AuditEvent::OrderResult { idempotency_key: key, result }).await {
        tracing::warn!("주문 결과 감사 기록을 남기지 못했다");
    }
    reply_of(&outcome, false)
}

async fn before_sending<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, audit: &dyn AuditSink, key: &contract::gateway::IdempotencyKey, command: &OrderCommand, cash_only: bool) -> Result<(), GatewayError> {
    if AnyAdapter::of(command.target().broker).guards_upstream()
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
    Ok(())
}

fn still_recorded<L: LeaseTable>(call: &Call<'_, L>, key: &contract::gateway::IdempotencyKey) -> bool {
    let now = (call.now)();
    call.cell.lock().expect("셀 잠금").book(call.ctx, now).is_some_and(|book| book.record(key).is_some())
}

async fn duplicated<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, key: &contract::gateway::IdempotencyKey, outcome: &GatewayOutcome) -> Result<GatewayReply, GatewayError> {
    let _ = audit_event(call, audit, AuditEvent::OrderResult { idempotency_key: key.clone(), result: OrderAuditResult::Duplicate }).await;
    reply_of(outcome, true)
}

async fn route_for<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef) -> Result<Route, Sent> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| refused(GatewayErrorCode::NotConnected))?;
    let adapter = AnyAdapter::of(target.broker);
    let sole = routes.len() == 1;
    let mut unreachable = None;
    for route in routes {
        match adapter.route_check(call, port, &route, target, sole).await {
            Ok(true) => return Ok(route),
            Ok(false) => continue,
            Err(failure) => {
                unreachable.get_or_insert(failure);
                continue;
            }
        }
    }
    Err(match unreachable {
        Some(failure) => Sent::Unsent(failure),
        None => refused(GatewayErrorCode::UnknownBrokerAccount),
    })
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
    AnyAdapter::of(target.broker).execute(call, port, &route, command).await.unwrap_or_else(|sent| sent)
}
