use std::sync::{Arc, Mutex};
use std::time::Duration;

use contract::Broker;
use contract::broker_profile::BROKER_PROFILES;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::{BrokerAccountRef, GatewayCall, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, GatewayResponse};

use crate::account::Unreadable;
use crate::adapter::{AnyAdapter, BarRequest, BrokerAdapter, Query};
use crate::audit::AuditSink;
use crate::broker::AccountPort;
use crate::cell::Cell;
use crate::lease::LeaseTable;
use crate::limit::Priority;
use crate::live::{CallFailure, Page};
use crate::outage::Probe;
use crate::settings::{BrokerModes, GatewayMode};
use crate::tenant::TenantCtx;
use crate::watch::AccountSocket;

pub const MAX_WINDOW_WAIT_MS: i64 = 3_000;
pub const MAX_RATE_LIMITED: u8 = 3;
pub const MAX_PAGES: usize = 20;

async fn bars<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, symbol: &contract::SymbolCode, venue: contract::gateway::BarVenue, period: &str, cursor: Option<&str>) -> Result<GatewayReply, GatewayError> {
    let code = domain::StockCode::parse(symbol.as_str()).map_err(|_| error(GatewayErrorCode::Unsupported))?;
    let period = domain::Period::parse(period).map_err(|_| error(GatewayErrorCode::Unsupported))?;
    let venue = match venue {
        contract::gateway::BarVenue::Combined => domain::Venue::Combined,
        contract::gateway::BarVenue::Krx => domain::Venue::Krx,
        contract::gateway::BarVenue::Nxt => domain::Venue::Nxt,
    };
    let today = domain::KstTime::from_unix((call.now)().div_euclid(1000)).kst_date();
    let source = BROKER_PROFILES.iter().map(|profile| AnyAdapter::of(profile.broker)).find(BrokerAdapter::supplies_bars).ok_or_else(|| error(GatewayErrorCode::Unsupported))?;
    source.bars(call, port, BarRequest { code, venue, period, today, cursor }).await
}

async fn buying_power<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef, symbol: &contract::SymbolCode, price: u32) -> Result<contract::gateway::BuyingPower, GatewayError> {
    match account_query(call, port, target, Query::BuyingPower { symbol: symbol.clone(), price }).await? {
        GatewayReply::BuyingPower { power } => Ok(power),
        _ => Err(error(GatewayErrorCode::Unknown)),
    }
}

fn amend_extra_won(original: &contract::gateway::OpenOrder, price: u32, quantity: u32) -> u64 {
    let reserved = match original.price {
        contract::gateway::OrderPrice::Limit { price } => u64::from(price) * u64::from(original.remaining_quantity),
        _ => 0,
    };
    (u64::from(price) * u64::from(quantity)).saturating_sub(reserved)
}

pub(crate) async fn within_cash<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, command: &contract::gateway::OrderCommand) -> Result<(), GatewayError> {
    use contract::gateway::{OrderCommand, OrderPrice, OrderSide};
    let over = || error(GatewayErrorCode::OverCashLimit);
    match command {
        OrderCommand::Place { target, symbol, side: OrderSide::Buy, price, quantity, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(over()) };
            let power = buying_power(call, port, target, symbol, *price).await?;
            if u64::from(*quantity) <= power.cash_quantity { Ok(()) } else { Err(over()) }
        }
        OrderCommand::Amend { target, symbol, original_order_no, price, quantity } => {
            let GatewayReply::OpenOrders { items } = account_query(call, port, target, Query::OpenOrders).await? else { return Err(error(GatewayErrorCode::Unknown)) };
            let Some(original) = items.iter().find(|open| open.order_no == *original_order_no) else { return Err(error(GatewayErrorCode::BusinessRejected)) };
            if original.side != OrderSide::Buy {
                return Ok(());
            }
            let OrderPrice::Limit { price } = price else { return Err(over()) };
            let extra = amend_extra_won(original, *price, *quantity);
            if extra == 0 {
                return Ok(());
            }
            let power = buying_power(call, port, target, symbol, *price).await?;
            if extra <= power.cash_won { Ok(()) } else { Err(over()) }
        }
        _ => Ok(()),
    }
}

fn fill_range(from: &str, to: &str, now_ms: i64) -> Option<(domain::KstDate, domain::KstDate)> {
    let (from, to) = (domain::KstDate::parse_yyyymmdd(from)?, domain::KstDate::parse_yyyymmdd(to)?);
    let today = domain::KstTime::from_unix(now_ms.div_euclid(1000)).kst_date();
    let span = to.days_since_epoch() - from.days_since_epoch() + 1;
    (from <= to && to <= today && span <= contract::gateway::MAX_FILL_RANGE_DAYS).then_some((from, to))
}

pub(crate) fn error(code: GatewayErrorCode) -> GatewayError {
    GatewayError { code, retry_at_ms: None, manual_action_required: matches!(code, GatewayErrorCode::TokenInvalid | GatewayErrorCode::AuthBlocked) }
}

pub(crate) fn upstream_unavailable(retry_at_ms: i64) -> GatewayError {
    GatewayError { code: GatewayErrorCode::BrokerUnavailable, retry_at_ms: Some(retry_at_ms), manual_action_required: false }
}

pub(crate) fn unreadable(reason: Unreadable) -> GatewayError {
    tracing::warn!(reason = reason.0, "증권사 응답을 읽지 못했다");
    error(GatewayErrorCode::BrokerUnavailable)
}

pub(crate) struct Call<'a, L: LeaseTable> {
    pub cell: &'a Mutex<Cell<L>>,
    pub ctx: &'a TenantCtx,
    pub now: &'a (dyn Fn() -> i64 + Send + Sync),
}

impl<L: LeaseTable> Call<'_, L> {
    pub(crate) async fn admit(&self, fingerprint: &BrokerKeyFingerprint, window: &str, priority: Priority) -> Result<(), GatewayError> {
        loop {
            let now = (self.now)();
            let ready = {
                let mut cell = self.cell.lock().expect("셀 잠금");
                let limits = cell.actor_mut(self.ctx).and_then(|actor| actor.limits_mut(fingerprint)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
                limits.try_send(window, priority, now)
            };
            match ready {
                Ok(()) => return Ok(()),
                Err(at) if at - now > MAX_WINDOW_WAIT_MS => return Err(GatewayError { code: GatewayErrorCode::RateLimited, retry_at_ms: Some(at), manual_action_required: false }),
                Err(at) => tokio::time::sleep(Duration::from_millis(u64::try_from(at - now).unwrap_or(0))).await,
            }
        }
    }

    pub(crate) fn held(&self, fingerprint: &BrokerKeyFingerprint, window: &str, allowance: Option<u32>) {
        let now = (self.now)();
        let mut cell = self.cell.lock().expect("셀 잠금");
        if let Some(limits) = cell.actor_mut(self.ctx).and_then(|actor| actor.limits_mut(fingerprint)) {
            limits.rate_limited(window, now);
            if let Some(allowance) = allowance {
                limits.set_limit(window, allowance);
            }
        }
    }

    pub(crate) fn upstream_up(&self, probe: Option<Probe>) {
        self.cell.lock().expect("셀 잠금").kiwoom_up((self.now)(), probe);
    }

    pub(crate) fn upstream_down(&self, probe: Option<Probe>) -> GatewayError {
        upstream_unavailable(self.cell.lock().expect("셀 잠금").kiwoom_down((self.now)(), probe))
    }

    pub(crate) fn upstream_blocked(&self) -> Option<GatewayError> {
        self.cell.lock().expect("셀 잠금").kiwoom_closed_until((self.now)()).map(upstream_unavailable)
    }

    fn permit_upstream(&self) -> Result<ProbeSlot<'_, L>, GatewayError> {
        let probe = self.cell.lock().expect("셀 잠금").kiwoom_permit((self.now)()).map_err(upstream_unavailable)?;
        Ok(ProbeSlot { cell: self.cell, probe })
    }

    pub(crate) async fn send<F, Fut>(&self, broker: Broker, fingerprint: &BrokerKeyFingerprint, window: &str, send: F) -> Result<Page, GatewayError>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<Page, CallFailure>>,
    {
        self.send_at(broker, fingerprint, window, Priority::Screen, send).await
    }

    pub(crate) async fn send_at<F, Fut>(&self, broker: Broker, fingerprint: &BrokerKeyFingerprint, window: &str, priority: Priority, mut send: F) -> Result<Page, GatewayError>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<Page, CallFailure>>,
    {
        let guards_upstream = AnyAdapter::of(broker).guards_upstream();
        let mut slot = if guards_upstream { Some(self.permit_upstream()?) } else { None };
        let mut limited = 0u8;
        loop {
            self.admit(fingerprint, window, priority).await?;
            match send().await {
                Ok(page) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    return Ok(page);
                }
                Err(CallFailure::UpstreamDown) => {
                    let probe = slot.take().and_then(ProbeSlot::settled);
                    return Err(self.upstream_down(probe));
                }
                Err(CallFailure::RateLimited { allowance }) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    limited += 1;
                    tracing::warn!(window, limited, "증권사가 한도 초과로 답했다");
                    self.held(fingerprint, window, allowance);
                    if limited >= MAX_RATE_LIMITED {
                        return Err(error(GatewayErrorCode::RateLimited));
                    }
                }
                Err(CallFailure::Refused(code)) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    return Err(error(code));
                }
                Err(CallFailure::Lost) => return Err(error(GatewayErrorCode::BrokerUnavailable)),
            }
        }
    }
}

struct ProbeSlot<'a, L: LeaseTable> {
    cell: &'a Mutex<Cell<L>>,
    probe: Option<Probe>,
}

impl<L: LeaseTable> ProbeSlot<'_, L> {
    fn answered(mut self, call: &Call<'_, L>) {
        call.upstream_up(self.probe.take());
    }

    fn settled(mut self) -> Option<Probe> {
        self.probe.take()
    }
}

impl<L: LeaseTable> Drop for ProbeSlot<'_, L> {
    fn drop(&mut self) {
        if let Some(probe) = self.probe.take() {
            self.cell.lock().expect("셀 잠금").kiwoom_abandon(probe);
        }
    }
}

pub(crate) async fn account_query<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef, query: Query) -> Result<GatewayReply, GatewayError> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    let adapter = AnyAdapter::of(target.broker);
    let mut last = None;
    for route in &routes {
        match adapter.read(call, port, route, target, query.clone()).await {
            Ok(Some(reply)) => return Ok(reply),
            Ok(None) => {}
            Err(failure) if route.verified.is_none() => last = Some(failure),
            Err(failure) => return Err(failure),
        }
    }
    Err(last.unwrap_or_else(|| error(GatewayErrorCode::UnknownBrokerAccount)))
}

async fn watch<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
    AnyAdapter::of(target.broker).watch(call, port, socket, target).await
}

async fn accounts<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P) -> Result<GatewayReply, GatewayError> {
    let (keys, order_switch) = {
        let cell = call.cell.lock().expect("셀 잠금");
        let actor = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
        (actor.key_routes(), actor.order_switch())
    };
    let mut items = Vec::new();
    let mut failure = None;
    for (broker, label, route, claimed) in keys {
        let adapter = AnyAdapter::of(broker);
        let account = match &route.verified {
            Some(account) => Some(account.clone()),
            None => match adapter.account_of(call, port, &route, claimed).await {
                Ok(account) => account,
                Err(error) => {
                    tracing::warn!(code = ?error.code, broker = broker.label(), "키 하나의 계좌번호를 알지 못해 목록에서 뺐다");
                    failure = Some(error);
                    None
                }
            },
        };
        if let Some(account) = account {
            items.push(contract::gateway::GatewayAccount { target: BrokerAccountRef { broker, broker_account: account }, label, capabilities: port.trading_capabilities(broker) });
        }
    }
    if let (true, Some(error)) = (items.is_empty(), failure) {
        return Err(error);
    }
    Ok(GatewayReply::Accounts { items, order_switch })
}

pub(crate) fn refused_by_mode(modes: BrokerModes, command: &contract::gateway::OrderCommand) -> Option<GatewayErrorCode> {
    use contract::gateway::OrderCommand;
    match (modes.of(command.target().broker), command) {
        (GatewayMode::On, _) | (GatewayMode::Drain, OrderCommand::Cancel { .. }) => None,
        (GatewayMode::Drain, OrderCommand::Place { .. } | OrderCommand::Amend { .. }) | (GatewayMode::Off, _) => Some(GatewayErrorCode::Unsupported),
    }
}

fn refused_call(modes: BrokerModes, bars: bool, call: &GatewayCall) -> Option<GatewayErrorCode> {
    let target = match call {
        GatewayCall::Order { order, .. } => return refused_by_mode(modes, &order.command),
        GatewayCall::Bars { .. } => return (!bars).then_some(GatewayErrorCode::Unsupported),
        GatewayCall::Balance { target }
        | GatewayCall::Holdings { target }
        | GatewayCall::OpenOrders { target }
        | GatewayCall::WatchAccount { target }
        | GatewayCall::UnwatchAccount { target }
        | GatewayCall::BuyingPower { target, .. }
        | GatewayCall::Fills { target }
        | GatewayCall::FillsRange { target, .. } => target,
        GatewayCall::OrderSwitch { .. } | GatewayCall::Lease { .. } | GatewayCall::Accounts | GatewayCall::ResolveOrder { .. } | GatewayCall::Detach => return None,
    };
    (modes.of(target.broker) == GatewayMode::Off).then_some(GatewayErrorCode::Unsupported)
}

pub async fn handle<L: LeaseTable, P: AccountPort>(cell: &Mutex<Cell<L>>, port: &P, socket: &Arc<dyn AccountSocket>, audit: &dyn AuditSink, ctx: &TenantCtx, request: GatewayRequest, now: &(dyn Fn() -> i64 + Send + Sync)) -> GatewayResponse {
    let id = request.id;
    let (modes, bars_on) = {
        let cell = cell.lock().expect("셀 잠금");
        (cell.modes(), cell.bars())
    };
    if let Some(code) = refused_call(modes, bars_on, &request.call) {
        return GatewayResponse { id, outcome: GatewayOutcome::Err { error: error(code) } };
    }
    let call = Call { cell, ctx, now };
    let outcome = |result: Result<GatewayReply, GatewayError>| match result {
        Ok(reply) => GatewayOutcome::Ok { reply },
        Err(error) => GatewayOutcome::Err { error },
    };
    let revived = crate::reconcile::revive(&call, audit).await;
    match &request.call {
        GatewayCall::Order { .. } | GatewayCall::ResolveOrder { .. } if !revived => return GatewayResponse { id, outcome: outcome(Err(error(GatewayErrorCode::BrokerUnavailable))) },
        GatewayCall::ResolveOrder { resolution } => {
            let result = match crate::order::verify_resolution(ctx, resolution, now()) {
                Ok(()) => crate::reconcile::resolve_by_user(&call, audit, &resolution.idempotency_key, resolution.order_no.clone()).await,
                Err(rejected) => Err(rejected),
            };
            return GatewayResponse { id, outcome: outcome(result) };
        }
        GatewayCall::Order { order, cash_only } => return GatewayResponse { id, outcome: outcome(crate::order::place(&call, port, audit, order, *cash_only).await) },
        GatewayCall::Accounts => return GatewayResponse { id, outcome: outcome(accounts(&call, port).await) },
        GatewayCall::Bars { symbol, venue, period, cursor } => return GatewayResponse { id, outcome: outcome(bars(&call, port, symbol, *venue, period, cursor.as_deref()).await) },
        GatewayCall::OrderSwitch { switch } => return GatewayResponse { id, outcome: outcome(crate::order::switch(&call, audit, switch).await) },
        GatewayCall::WatchAccount { target } => {
            let outcome = match watch(&call, port, socket, target).await {
                Ok(reply) => GatewayOutcome::Ok { reply },
                Err(error) => GatewayOutcome::Err { error },
            };
            return GatewayResponse { id, outcome };
        }
        GatewayCall::UnwatchAccount { target } => {
            let removed = cell.lock().expect("셀 잠금").actor_mut(ctx).map(|actor| actor.remove_watch(target));
            let outcome = match removed {
                Some(_) => GatewayOutcome::Ok { reply: GatewayReply::Done },
                None => GatewayOutcome::Err { error: error(GatewayErrorCode::NotConnected) },
            };
            return GatewayResponse { id, outcome };
        }
        _ => {}
    }
    let query = match &request.call {
        GatewayCall::Balance { target } => Some((target.clone(), Query::Balance)),
        GatewayCall::Holdings { target } => Some((target.clone(), Query::Holdings)),
        GatewayCall::OpenOrders { target } => Some((target.clone(), Query::OpenOrders)),
        GatewayCall::BuyingPower { target, symbol, price } => Some((target.clone(), Query::BuyingPower { symbol: symbol.clone(), price: *price })),
        GatewayCall::Fills { target } => Some((target.clone(), Query::Fills)),
        GatewayCall::FillsRange { target, from, to } => match fill_range(from, to, now()) {
            Some((from, to)) => Some((target.clone(), Query::FillsRange { from, to })),
            None => return GatewayResponse { id, outcome: GatewayOutcome::Err { error: error(GatewayErrorCode::Unsupported) } },
        },
        _ => None,
    };
    let Some((target, query)) = query else { return cell.lock().expect("셀 잠금").handle(ctx, request) };
    let outcome = match account_query(&call, port, &target, query).await {
        Ok(reply) => GatewayOutcome::Ok { reply },
        Err(error) => GatewayOutcome::Err { error },
    };
    GatewayResponse { id, outcome }
}

#[cfg(test)]
mod tests {
    use contract::device::{DevicePublicKey, DeviceSignature};
    use contract::gateway::{BrokerAccountNo, GatewayRequest, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, RequestId, SignedOrder};

    use super::*;
    use crate::audit::MemoryAudit;
    use crate::cell::testing::{CountingBroker, START_MS, bare_cell, tenant};
    use crate::watch::NoAccountSocket;

    fn target(broker: Broker) -> BrokerAccountRef {
        BrokerAccountRef { broker, broker_account: BrokerAccountNo::parse("1234567890").unwrap() }
    }

    fn commands(broker: Broker) -> [(&'static str, OrderCommand); 3] {
        let symbol = contract::SymbolCode::parse("005930").unwrap();
        let order_no = OrderNo::parse("0000123").unwrap();
        [
            ("place", OrderCommand::Place { target: target(broker), symbol: symbol.clone(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 71_000 }, quantity: 1 }),
            ("amend", OrderCommand::Amend { target: target(broker), symbol: symbol.clone(), original_order_no: order_no.clone(), price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }),
            ("cancel", OrderCommand::Cancel { target: target(broker), symbol, original_order_no: order_no, quantity: None }),
        ]
    }

    fn only(broker: Broker, mode: GatewayMode) -> BrokerModes {
        match broker {
            Broker::Kiwoom => BrokerModes { kiwoom: mode, kis: GatewayMode::On },
            Broker::Kis => BrokerModes { kiwoom: GatewayMode::On, kis: mode },
        }
    }

    #[test]
    fn the_mode_table_refuses_new_orders_in_drain_and_everything_in_off() {
        let unsupported = Some(GatewayErrorCode::Unsupported);
        for broker in [Broker::Kiwoom, Broker::Kis] {
            let other = if broker == Broker::Kiwoom { Broker::Kis } else { Broker::Kiwoom };
            for (mode, expected) in [(GatewayMode::On, [None, None, None]), (GatewayMode::Drain, [unsupported, unsupported, None]), (GatewayMode::Off, [unsupported, unsupported, unsupported])] {
                for ((name, command), expected) in commands(broker).into_iter().zip(expected) {
                    assert_eq!(refused_by_mode(only(broker, mode), &command), expected, "{broker:?} {mode:?} {name}");
                }
                for (name, command) in commands(other) {
                    assert_eq!(refused_by_mode(only(broker, mode), &command), None, "{other:?} under {broker:?} {mode:?} {name}");
                }
            }
        }
    }

    fn signed(command: OrderCommand) -> GatewayCall {
        let mut point = [0u8; 65];
        point[0] = 4;
        GatewayCall::Order {
            order: SignedOrder { device_key: DevicePublicKey::parse(&point).unwrap(), command, idempotency_key: IdempotencyKey::parse("mode-order-key-0001").unwrap(), signed_at_ms: START_MS, signature: DeviceSignature::from_bytes([0; 64]) },
            cash_only: false,
        }
    }

    async fn call(modes: BrokerModes, bars: bool, call: GatewayCall, audit: &MemoryAudit) -> Option<GatewayErrorCode> {
        let world = Mutex::new(bare_cell().with_modes(modes).with_bars(bars));
        let socket: Arc<dyn AccountSocket> = Arc::new(NoAccountSocket);
        let response = handle(&world, &CountingBroker::default(), &socket, audit, &tenant(1), GatewayRequest { id: RequestId(1), call }, &|| START_MS).await;
        match response.outcome {
            GatewayOutcome::Err { error } => Some(error.code),
            GatewayOutcome::Ok { .. } => None,
        }
    }

    #[tokio::test]
    async fn drain_refuses_a_new_order_before_any_audit_record_but_lets_a_cancel_through() {
        let audit = MemoryAudit::default();
        let modes = only(Broker::Kiwoom, GatewayMode::Drain);
        let [(_, place), (_, amend), (_, cancel)] = commands(Broker::Kiwoom);
        assert_eq!(call(modes, true, signed(place), &audit).await, Some(GatewayErrorCode::Unsupported));
        assert_eq!(call(modes, true, signed(amend), &audit).await, Some(GatewayErrorCode::Unsupported));
        assert!(audit.records().is_empty());
        assert_ne!(call(modes, true, signed(cancel), &audit).await, Some(GatewayErrorCode::Unsupported));
    }

    #[tokio::test]
    async fn off_refuses_reads_and_watches_of_that_brokers_accounts_only() {
        let audit = MemoryAudit::default();
        let modes = only(Broker::Kiwoom, GatewayMode::Off);
        for refused in [GatewayCall::Balance { target: target(Broker::Kiwoom) }, GatewayCall::Holdings { target: target(Broker::Kiwoom) }, GatewayCall::OpenOrders { target: target(Broker::Kiwoom) }, GatewayCall::WatchAccount { target: target(Broker::Kiwoom) }, GatewayCall::Fills { target: target(Broker::Kiwoom) }] {
            assert_eq!(call(modes, true, refused, &audit).await, Some(GatewayErrorCode::Unsupported));
        }
        assert_eq!(call(modes, true, GatewayCall::Balance { target: target(Broker::Kis) }, &audit).await, Some(GatewayErrorCode::NotConnected));
        let drain = only(Broker::Kiwoom, GatewayMode::Drain);
        assert_eq!(call(drain, true, GatewayCall::Balance { target: target(Broker::Kiwoom) }, &audit).await, Some(GatewayErrorCode::NotConnected));
    }

    #[tokio::test]
    async fn bars_are_unsupported_when_the_gateway_bars_switch_is_off() {
        let audit = MemoryAudit::default();
        let bars = || GatewayCall::Bars { symbol: contract::SymbolCode::parse("005930").unwrap(), venue: contract::gateway::BarVenue::Combined, period: "D".to_owned(), cursor: None };
        assert_eq!(call(BrokerModes::default(), false, bars(), &audit).await, Some(GatewayErrorCode::Unsupported));
        assert_ne!(call(BrokerModes::default(), true, bars(), &audit).await, Some(GatewayErrorCode::Unsupported));
    }
}
