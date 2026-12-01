use std::collections::{HashMap, VecDeque};

use contract::gateway::{GatewayOutcome, IdempotencyKey, OrderCommand};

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

#[derive(Debug)]
pub struct OrderBook {
    records: HashMap<IdempotencyKey, OrderRecord>,
    keys: VecDeque<IdempotencyKey>,
    switch_signed_at: i64,
    used_ms: i64,
}

impl OrderBook {
    pub(crate) fn new(now_ms: i64) -> OrderBook {
        OrderBook { records: HashMap::new(), keys: VecDeque::new(), switch_signed_at: i64::MIN, used_ms: now_ms }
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
