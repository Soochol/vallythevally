use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{Fill, GatewayError, GatewayErrorCode, GatewayEvent, GatewayOutcome, GatewayReply, IdempotencyKey, OpenOrder, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};

use crate::audit::AuditSink;
use crate::book::{Phase, Revival, Unresolved};
use crate::broker::AccountPort;
use crate::cell::Cell;
use crate::desk::{Call, account_query, error};
use crate::adapter::Query;
use crate::lease::LeaseTable;
use crate::tenant::TenantCtx;

pub const PROBE_WINDOW_MS: i64 = 5_000;
pub const PLACED_AFTER_SEND_MS: i64 = 60_000;
pub const ABSENT_RECHECK_MS: i64 = 2_000;
pub const PROBE_RETRY_MS: i64 = 3_000;
pub const MAX_PROBE_FAILURES: u8 = 3;
pub const RECONCILE_TICK_MS: u64 = 500;
pub const REVIVAL_RETRY_MS: i64 = 5_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Verdict {
    Found(OrderNo),
    Absent,
    Ambiguous,
}

fn price_agrees(sent: OrderPrice, seen: OrderPrice) -> bool {
    match sent {
        OrderPrice::Limit { .. } => sent == seen,
        OrderPrice::Market | OrderPrice::BestLimit => true,
    }
}

fn fill_price_agrees(sent: OrderPrice, side: OrderSide, price: u32) -> bool {
    match (sent, side) {
        (OrderPrice::Limit { price: limit }, OrderSide::Buy) => price <= limit,
        (OrderPrice::Limit { price: limit }, OrderSide::Sell) => price >= limit,
        _ => true,
    }
}

fn venue_agrees(sent: OrderVenue, seen: OrderVenue) -> bool {
    sent == OrderVenue::Sor || sent == seen
}

pub(crate) fn judge(command: &OrderCommand, sent_at_ms: i64, known: &HashSet<OrderNo>, open: &[OpenOrder], fills: &[Fill]) -> Verdict {
    let OrderCommand::Place { symbol, side, venue, price, quantity, .. } = command else { return Verdict::Ambiguous };
    let since = sent_at_ms.saturating_sub(PROBE_WINDOW_MS);
    let until = sent_at_ms.saturating_add(PLACED_AFTER_SEND_MS);
    let mut candidates: HashSet<OrderNo> = HashSet::new();
    for order in open {
        if order.symbol == *symbol && order.side == *side && order.quantity == *quantity && price_agrees(*price, order.price) && order.placed_at_ms >= since && order.placed_at_ms <= until && !known.contains(&order.order_no) {
            candidates.insert(order.order_no.clone());
        }
    }
    let mut filled: HashMap<&OrderNo, u64> = HashMap::new();
    for fill in fills {
        if fill.symbol == *symbol && fill.side == *side && fill.filled_at_ms >= since && venue_agrees(*venue, fill.venue) && fill_price_agrees(*price, *side, fill.price) && !known.contains(&fill.order_no) {
            *filled.entry(&fill.order_no).or_default() += fill.quantity;
        }
    }
    candidates.extend(filled.into_iter().filter(|(_, total)| *total == u64::from(*quantity)).map(|(order_no, _)| order_no.clone()));
    let mut found = candidates.into_iter();
    match (found.next(), found.next()) {
        (None, _) => Verdict::Absent,
        (Some(order_no), None) => Verdict::Found(order_no),
        (Some(_), Some(_)) => Verdict::Ambiguous,
    }
}

pub(crate) fn not_placed_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::BrokerUnavailable, retry_at_ms: None, manual_action_required: false } }
}

fn resolved_outcome(order_no: Option<&OrderNo>) -> GatewayOutcome {
    match order_no {
        Some(order_no) => GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: false } },
        None => not_placed_outcome(),
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use contract::SymbolCode;
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef};

    fn place(venue: OrderVenue, price: OrderPrice, quantity: u32) -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue, price, quantity }
    }

    fn open(order_no: &str, price: OrderPrice, quantity: u32, placed_at_ms: i64) -> OpenOrder {
        OpenOrder { order_no: OrderNo::parse(order_no).unwrap(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, price, quantity, remaining_quantity: quantity, placed_at_ms }
    }

    fn fill(order_no: &str, quantity: u64, price: u32, venue: OrderVenue, filled_at_ms: i64) -> Fill {
        Fill { order_no: OrderNo::parse(order_no).unwrap(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, quantity, price, filled_at_ms, venue }
    }

    const SENT: i64 = 100_000;
    const LIMIT: OrderPrice = OrderPrice::Limit { price: 70_000 };

    #[test]
    fn a_limit_order_matches_only_an_open_order_with_the_same_price_quantity_and_a_time_near_the_send() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + 200)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[open("1", OrderPrice::Limit { price: 70_100 }, 3, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 4, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT - PROBE_WINDOW_MS - 1)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT - PROBE_WINDOW_MS)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
    }

    #[test]
    fn an_open_order_placed_long_after_the_send_is_not_a_candidate() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + PLACED_AFTER_SEND_MS)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + PLACED_AFTER_SEND_MS + 1)], &[]), Verdict::Absent);
    }

    #[test]
    fn orders_the_ledger_already_accepted_are_never_candidates() {
        let command = place(OrderVenue::Krx, LIMIT, 1);
        let known: HashSet<OrderNo> = [OrderNo::parse("1").unwrap()].into_iter().collect();
        assert_eq!(judge(&command, SENT, &known, &[open("1", LIMIT, 1, SENT)], &[fill("1", 1, 70_000, OrderVenue::Krx, SENT)]), Verdict::Absent);
    }

    #[test]
    fn fills_count_when_their_quantities_add_up_and_the_price_is_no_worse_than_the_limit() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        let parts = [fill("7", 1, 69_900, OrderVenue::Krx, SENT + 10), fill("7", 2, 70_000, OrderVenue::Krx, SENT + 20)];
        assert_eq!(judge(&command, SENT, &none, &[], &parts), Verdict::Found(OrderNo::parse("7").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 2, 70_000, OrderVenue::Krx, SENT)]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 3, 70_100, OrderVenue::Krx, SENT)]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 3, 70_000, OrderVenue::Nxt, SENT)]), Verdict::Absent);
        let smart = place(OrderVenue::Sor, LIMIT, 3);
        assert_eq!(judge(&smart, SENT, &none, &[], &[fill("7", 3, 70_000, OrderVenue::Nxt, SENT)]), Verdict::Found(OrderNo::parse("7").unwrap()));
    }

    #[test]
    fn one_order_seen_as_open_and_filled_counts_once_and_two_different_ones_are_ambiguous() {
        let command = place(OrderVenue::Krx, OrderPrice::Market, 2);
        let none = HashSet::new();
        let same = judge(&command, SENT, &none, &[open("5", OrderPrice::Market, 2, SENT)], &[fill("5", 2, 70_000, OrderVenue::Krx, SENT)]);
        assert_eq!(same, Verdict::Found(OrderNo::parse("5").unwrap()));
        let two = judge(&command, SENT, &none, &[open("5", OrderPrice::Market, 2, SENT), open("6", OrderPrice::Limit { price: 1 }, 2, SENT)], &[]);
        assert_eq!(two, Verdict::Ambiguous);
    }
}
