use std::collections::{HashMap, VecDeque};

use std::collections::HashSet;

use contract::gateway::{AccountUpdate, BrokerAccountRef, GatewayEvent, GatewayOutcome, IdempotencyKey, OrderCommand, OrderNo};

use crate::tenant::TenantCtx;

pub const MAX_ORDER_RECORDS: usize = 10_000;

pub(crate) enum OrderState {
    InFlight(tokio::sync::watch::Receiver<Option<GatewayOutcome>>),
    Done(GatewayOutcome),
}

pub(crate) struct OrderRecord {
    pub command: OrderCommand,
    pub state: OrderState,
}

impl std::fmt::Debug for OrderRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.state {
            OrderState::InFlight(_) => "OrderRecord(in flight)",
            OrderState::Done(_) => "OrderRecord(done)",
        })
    }
}


pub const ORDER_BOOK_IDLE_MS: i64 = 24 * 3_600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Revival {
    Idle,
    Busy,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Probing,
    Manual,
}

#[derive(Debug, Clone)]
pub(crate) struct Unresolved {
    pub ctx: TenantCtx,
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub sent_at_ms: i64,
    pub phase: Phase,
    pub failures: u8,
    pub absent: u8,
    pub due_ms: i64,
    pub noticed: Option<OrderNo>,
}

impl Unresolved {
    pub(crate) fn new(ctx: TenantCtx, key: IdempotencyKey, command: OrderCommand, sent_at_ms: i64, due_ms: i64) -> Unresolved {
        Unresolved { ctx, key, command, sent_at_ms, phase: Phase::Probing, failures: 0, absent: 0, due_ms, noticed: None }
    }
}

#[derive(Debug)]
pub struct OrderBook {
    records: HashMap<IdempotencyKey, OrderRecord>,
    keys: VecDeque<IdempotencyKey>,
    switch_signed_at: i64,
    used_ms: i64,
    unresolved: Vec<Unresolved>,
    claimed: HashSet<OrderNo>,
    revival: Revival,
    revival_after_ms: i64,
    notices: Option<tokio::sync::broadcast::Receiver<GatewayEvent>>,
}

impl OrderBook {
    pub(crate) fn new(now_ms: i64) -> OrderBook {
        OrderBook { records: HashMap::new(), keys: VecDeque::new(), switch_signed_at: i64::MIN, used_ms: now_ms, unresolved: Vec::new(), claimed: HashSet::new(), revival: Revival::Idle, revival_after_ms: i64::MIN, notices: None }
    }

    pub(crate) fn touch(&mut self, now_ms: i64) {
        self.used_ms = self.used_ms.max(now_ms);
    }

    pub(crate) fn idle_since(&self) -> i64 {
        self.used_ms
    }

    pub(crate) fn switch_is_newer(&self, signed_at_ms: i64) -> bool {
        signed_at_ms > self.switch_signed_at
    }

    pub(crate) fn mark_switch(&mut self, signed_at_ms: i64) -> bool {
        if !self.switch_is_newer(signed_at_ms) {
            return false;
        }
        self.switch_signed_at = signed_at_ms;
        true
    }

    pub(crate) fn record(&self, key: &IdempotencyKey) -> Option<&OrderRecord> {
        self.records.get(key)
    }

    pub(crate) fn begin(&mut self, key: IdempotencyKey, command: OrderCommand) -> tokio::sync::watch::Sender<Option<GatewayOutcome>> {
        let (done, waiting) = tokio::sync::watch::channel(None);
        while self.keys.len() >= MAX_ORDER_RECORDS {
            let Some(oldest) = self.keys.pop_front() else { break };
            if matches!(self.records.get(&oldest).map(|record| &record.state), Some(OrderState::InFlight(_))) {
                self.keys.push_back(oldest);
                break;
            }
            self.records.remove(&oldest);
        }
        self.keys.push_back(key.clone());
        self.records.insert(key, OrderRecord { command, state: OrderState::InFlight(waiting) });
        done
    }

    pub(crate) fn finish(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome) {
        if let Some(record) = self.records.get_mut(key) {
            record.state = OrderState::Done(outcome);
        }
    }

    pub(crate) fn in_flight(&self, key: &IdempotencyKey) -> bool {
        matches!(self.records.get(key).map(|record| &record.state), Some(OrderState::InFlight(_)))
    }

    pub(crate) fn forget(&mut self, key: &IdempotencyKey) {
        self.records.remove(key);
        self.keys.retain(|kept| kept != key);
    }

    pub(crate) fn revival(&self) -> Revival {
        self.revival
    }

    pub(crate) fn set_revival(&mut self, revival: Revival) {
        self.revival = revival;
    }

    pub(crate) fn revival_after(&self) -> i64 {
        self.revival_after_ms
    }

    pub(crate) fn retry_revival_at(&mut self, at_ms: i64) {
        self.revival_after_ms = at_ms;
    }

    pub(crate) fn watching_notices(&self) -> bool {
        self.notices.is_some()
    }

    pub(crate) fn watch_notices(&mut self, notices: tokio::sync::broadcast::Receiver<GatewayEvent>) {
        self.notices = Some(notices);
    }

    pub(crate) fn hold(&mut self, entry: Unresolved) {
        if !self.unresolved.iter().any(|held| held.key == entry.key) {
            self.unresolved.push(entry);
        }
    }

    pub(crate) fn release(&mut self, key: &IdempotencyKey) -> Option<Unresolved> {
        let at = self.unresolved.iter().position(|held| held.key == *key)?;
        Some(self.unresolved.remove(at))
    }

    pub(crate) fn unresolved_mut(&mut self, key: &IdempotencyKey) -> Option<&mut Unresolved> {
        self.unresolved.iter_mut().find(|held| held.key == *key)
    }

    pub(crate) fn fence(&self, target: &BrokerAccountRef) -> Option<bool> {
        let mut held = self.unresolved.iter().filter(|entry| entry.command.target() == target).peekable();
        held.peek()?;
        Some(held.all(|entry| entry.phase == Phase::Manual))
    }

    pub(crate) fn expire_unresolved(&mut self, now_ms: i64) {
        self.unresolved.retain(|entry| now_ms.saturating_sub(entry.sent_at_ms) <= contract::audit::UNRESOLVED_ORDER_WINDOW_MS);
    }

    pub(crate) fn due(&self, now_ms: i64) -> Vec<Unresolved> {
        self.unresolved.iter().filter(|entry| entry.phase == Phase::Probing && entry.due_ms <= now_ms).cloned().collect()
    }

    pub(crate) fn wake_on_notices(&mut self, now_ms: i64) {
        let Some(notices) = self.notices.as_mut() else { return };
        loop {
            match notices.try_recv() {
                Ok(GatewayEvent::Account { target, update: AccountUpdate::OrderChanged { order_no, .. } }) => {
                    for entry in self.unresolved.iter_mut().filter(|entry| entry.phase == Phase::Probing && *entry.command.target() == target) {
                        entry.due_ms = entry.due_ms.min(now_ms);
                        entry.noticed = order_no.clone().or(entry.noticed.take());
                    }
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => {
                    for entry in self.unresolved.iter_mut().filter(|entry| entry.phase == Phase::Probing) {
                        entry.due_ms = entry.due_ms.min(now_ms);
                    }
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Closed) => {
                    self.notices = None;
                    return;
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Empty) => return,
            }
        }
    }

    pub(crate) fn claim(&mut self, order_nos: impl IntoIterator<Item = OrderNo>) {
        self.claimed.extend(order_nos);
    }

    pub(crate) fn known_order_nos(&self) -> HashSet<OrderNo> {
        let accepted = self.records.values().filter_map(|record| match &record.state {
            OrderState::Done(GatewayOutcome::Ok { reply: contract::gateway::GatewayReply::OrderAccepted { order_no, .. } }) => Some(order_no.clone()),
            _ => None,
        });
        self.claimed.iter().cloned().chain(accepted).collect()
    }

    pub fn settled(&self, key: &IdempotencyKey) -> Option<bool> {
        self.records.get(key).map(|record| matches!(record.state, OrderState::Done(_)))
    }

    pub fn len(&self) -> usize {
        self.records.len()
    }

    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }
}
