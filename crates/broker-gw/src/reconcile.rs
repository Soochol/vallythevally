use std::sync::Mutex;

use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{Fill, GatewayError, GatewayErrorCode, GatewayEvent, GatewayOutcome, GatewayReply, IdempotencyKey, OpenOrder, OrderCommand, OrderNo};

use crate::audit::AuditSink;
use crate::book::{Phase, Revival, Unresolved};
use crate::broker::AccountPort;
use crate::cell::Cell;
use crate::desk::{Call, account_query, error};
use crate::adapter::Query;
use crate::lease::LeaseTable;
use crate::tenant::TenantCtx;

pub use broker_core::judge::{ABSENT_RECHECK_MS, MAX_PROBE_FAILURES, PROBE_RETRY_MS, PROBE_WINDOW_MS};
use broker_core::judge::{REVIVAL_RETRY_MS, Verdict, judge, resolved_outcome};

pub const RECONCILE_TICK_MS: u64 = 500;


async fn settle<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, entry: Unresolved, order_no: Option<OrderNo>, by: OrderResolvedBy) {
    let now = (call.now)();
    {
        let mut cell = call.cell.lock().expect("셀 잠금");
        let events = cell.events_of(entry.ctx.account());
        if let Some(book) = cell.book(&entry.ctx, now) {
            book.release(&entry.key);
            book.finish(&entry.key, resolved_outcome(order_no.as_ref()));
        }
        let _ = events.send(GatewayEvent::OrderResolved { target: entry.command.target().clone(), idempotency_key: entry.key.clone(), order_no: order_no.clone(), by });
    }
    let record = GatewayAuditRecord { account: entry.ctx.account(), device_key: Some(entry.ctx.device_key()), at_ms: now, event: AuditEvent::OrderResult { idempotency_key: entry.key, result: OrderAuditResult::Resolved { order_no, by } } };
    if !audit.record(record).await {
        tracing::warn!("불확정 주문 확정 감사 기록을 남기지 못했다");
    }
}

fn update<L: LeaseTable>(call: &Call<'_, L>, entry: &Unresolved, change: impl FnOnce(&mut Unresolved)) {
    let now = (call.now)();
    if let Some(book) = call.cell.lock().expect("셀 잠금").book(&entry.ctx, now)
        && let Some(held) = book.unresolved_mut(&entry.key)
    {
        change(held);
    }
}

async fn fetch<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &contract::gateway::BrokerAccountRef) -> Result<(Vec<OpenOrder>, Vec<Fill>), GatewayError> {
    let GatewayReply::OpenOrders { items: open } = account_query(call, port, target, Query::OpenOrders).await? else { return Err(error(GatewayErrorCode::Unknown)) };
    let GatewayReply::Fills { items: fills } = account_query(call, port, target, Query::Fills).await? else { return Err(error(GatewayErrorCode::Unknown)) };
    Ok((open, fills))
}

fn kst_day(at_ms: i64) -> domain::KstDate {
    domain::KstTime::from_unix(at_ms.div_euclid(1000)).kst_date()
}

async fn probe_one<L: LeaseTable, P: AccountPort>(cell: &Mutex<Cell<L>>, port: &P, audit: &dyn AuditSink, now: &(dyn Fn() -> i64 + Send + Sync), entry: Unresolved) -> bool {
    let ctx = entry.ctx;
    let call = Call { cell, ctx: &ctx, now };
    if kst_day(entry.sent_at_ms) != kst_day(now()) {
        tracing::warn!("불확정 주문을 보낸 날이 지나 당일 목록으로는 확정할 수 없어 사람이 맞추도록 남긴다");
        update(&call, &entry, |held| held.phase = Phase::Manual);
        return false;
    }
    let target = entry.command.target().clone();
    let (open, fills) = match fetch(&call, port, &target).await {
        Ok(seen) => seen,
        Err(failure) => return postpone(&call, &entry, &failure),
    };
    let known = {
        let mut cell = call.cell.lock().expect("셀 잠금");
        cell.book(&entry.ctx, now()).map(|book| book.known_order_nos()).unwrap_or_default()
    };
    match judge(&entry.command, entry.sent_at_ms, &known, &open, &fills) {
        Verdict::Found(order_no) => {
            let by = if entry.noticed.as_ref() == Some(&order_no) { OrderResolvedBy::FillNotice } else { OrderResolvedBy::Probe };
            settle(&call, audit, entry, Some(order_no), by).await;
            true
        }
        Verdict::Absent if entry.absent >= 1 => {
            settle(&call, audit, entry, None, OrderResolvedBy::Probe).await;
            true
        }
        Verdict::Absent => {
            let due = now() + ABSENT_RECHECK_MS;
            update(&call, &entry, |held| {
                held.absent += 1;
                held.failures = 0;
                held.due_ms = due;
            });
            false
        }
        Verdict::Ambiguous => {
            tracing::warn!("불확정 주문 후보가 둘 이상이라 사람이 맞추도록 남긴다");
            update(&call, &entry, |held| held.phase = Phase::Manual);
            false
        }
    }
}

fn postpone<L: LeaseTable>(call: &Call<'_, L>, entry: &Unresolved, failure: &GatewayError) -> bool {
    let now = (call.now)();
    let never_asked = failure.retry_at_ms.is_some() || matches!(failure.code, GatewayErrorCode::NotConnected | GatewayErrorCode::RateLimited);
    let due = failure.retry_at_ms.map_or(now + PROBE_RETRY_MS, |reopens_at| reopens_at.max(now + PROBE_RETRY_MS));
    update(call, entry, |held| {
        if !never_asked {
            held.failures += 1;
        }
        if held.failures >= MAX_PROBE_FAILURES {
            held.phase = Phase::Manual;
        }
        held.due_ms = due;
    });
    false
}

pub async fn sweep<L: LeaseTable, P: AccountPort>(cell: &Mutex<Cell<L>>, port: &P, audit: &dyn AuditSink, now: &(dyn Fn() -> i64 + Send + Sync)) -> usize {
    let due = cell.lock().expect("셀 잠금").due_unresolved(now());
    let mut settled = 0;
    for entry in due {
        if probe_one(cell, port, audit, now, entry).await {
            settled += 1;
        }
    }
    settled
}

pub(crate) async fn resolve_by_user<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink, key: &IdempotencyKey, order_no: Option<OrderNo>) -> Result<GatewayReply, GatewayError> {
    let entry = {
        let now = (call.now)();
        let mut cell = call.cell.lock().expect("셀 잠금");
        cell.book(call.ctx, now).and_then(|book| book.release(key))
    };
    let Some(entry) = entry else { return Err(error(GatewayErrorCode::BusinessRejected)) };
    settle(call, audit, entry, order_no, OrderResolvedBy::User).await;
    Ok(GatewayReply::Done)
}

pub(crate) async fn revive<L: LeaseTable>(call: &Call<'_, L>, audit: &dyn AuditSink) -> bool {
    let now = (call.now)();
    {
        let mut cell = call.cell.lock().expect("셀 잠금");
        if cell.actor(call.ctx).is_none() {
            return true;
        }
        let Some(book) = cell.book(call.ctx, now) else { return true };
        match book.revival() {
            Revival::Done => return true,
            Revival::Busy => return false,
            Revival::Idle if now < book.revival_after() => return false,
            Revival::Idle => book.set_revival(Revival::Busy),
        }
    }
    let listed = audit.unresolved(call.ctx.account(), now).await;
    let mut cell = call.cell.lock().expect("셀 잠금");
    let events = cell.events_of(call.ctx.account());
    let Some(book) = cell.book(call.ctx, now) else { return false };
    let Some(listed) = listed else {
        book.set_revival(Revival::Idle);
        book.retry_revival_at(now + REVIVAL_RETRY_MS);
        return false;
    };
    if !book.watching_notices() {
        book.watch_notices(events.subscribe());
    }
    book.claim(listed.claimed);
    for order in listed.orders {
        if book.record(&order.idempotency_key).is_some() {
            continue;
        }
        drop(book.begin(order.idempotency_key.clone(), order.command.clone()));
        book.finish(&order.idempotency_key, GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, retry_at_ms: None, manual_action_required: true } });
        if matches!(order.command, OrderCommand::Place { .. }) {
            book.hold(Unresolved::new(*call.ctx, order.idempotency_key, order.command, order.at_ms, now));
        }
    }
    book.set_revival(Revival::Done);
    true
}

pub(crate) fn hold_unknown<L: LeaseTable>(cell: &Mutex<Cell<L>>, ctx: &TenantCtx, key: &IdempotencyKey, command: &OrderCommand, sent_at_ms: i64, now_ms: i64) {
    if !matches!(command, OrderCommand::Place { .. }) {
        return;
    }
    let mut cell = cell.lock().expect("셀 잠금");
    let events = cell.events_of(ctx.account());
    let Some(book) = cell.book(ctx, now_ms) else { return };
    if !book.watching_notices() {
        book.watch_notices(events.subscribe());
    }
    book.hold(Unresolved::new(*ctx, key.clone(), command.clone(), sent_at_ms, now_ms));
}
