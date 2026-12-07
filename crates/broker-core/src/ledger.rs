use std::collections::{HashMap, HashSet, VecDeque};

use contract::audit::UNRESOLVED_ORDER_WINDOW_MS;
use contract::gateway::{BrokerAccountRef, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo};

pub fn same_account(left: &BrokerAccountRef, right: &BrokerAccountRef) -> bool {
    left.broker == right.broker
        && left.broker_account.as_str().bytes().filter(|&b| b != b'-').eq(right.broker_account.as_str().bytes().filter(|&b| b != b'-'))
}

pub const MAX_ORDER_RECORDS: usize = 10_000;
pub const ORDER_BOOK_IDLE_MS: i64 = 24 * 3_600_000;

pub enum OrderState<W> {
    InFlight(W),
    Done(GatewayOutcome),
}

pub struct OrderRecord<W> {
    pub command: OrderCommand,
    pub state: OrderState<W>,
}

impl<W> std::fmt::Debug for OrderRecord<W> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.state {
            OrderState::InFlight(_) => "OrderRecord(in flight)",
            OrderState::Done(_) => "OrderRecord(done)",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Revival {
    Idle,
    Busy,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Probing,
    Manual,
}

#[derive(Debug, Clone)]
pub struct Unresolved<C> {
    pub ctx: C,
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub sent_at_ms: i64,
    pub phase: Phase,
    pub failures: u8,
    pub absent: u8,
    pub due_ms: i64,
    pub noticed: Option<OrderNo>,
}

impl<C> Unresolved<C> {
    pub fn new(ctx: C, key: IdempotencyKey, command: OrderCommand, sent_at_ms: i64, due_ms: i64) -> Unresolved<C> {
        Unresolved { ctx, key, command, sent_at_ms, phase: Phase::Probing, failures: 0, absent: 0, due_ms, noticed: None }
    }
}

#[derive(Debug)]
pub struct OrderBook<C, W> {
    records: HashMap<IdempotencyKey, OrderRecord<W>>,
    keys: VecDeque<IdempotencyKey>,
    switch_signed_at: i64,
    used_ms: i64,
    unresolved: Vec<Unresolved<C>>,
    claimed: HashSet<OrderNo>,
    revival: Revival,
    revival_after_ms: i64,
}

impl<C: Clone, W> OrderBook<C, W> {
    pub fn new(now_ms: i64) -> OrderBook<C, W> {
        OrderBook { records: HashMap::new(), keys: VecDeque::new(), switch_signed_at: i64::MIN, used_ms: now_ms, unresolved: Vec::new(), claimed: HashSet::new(), revival: Revival::Idle, revival_after_ms: i64::MIN }
    }

    pub fn touch(&mut self, now_ms: i64) {
        self.used_ms = self.used_ms.max(now_ms);
    }

    pub fn idle_since(&self) -> i64 {
        self.used_ms
    }

    pub fn switch_is_newer(&self, signed_at_ms: i64) -> bool {
        signed_at_ms > self.switch_signed_at
    }

    pub fn mark_switch(&mut self, signed_at_ms: i64) -> bool {
        if !self.switch_is_newer(signed_at_ms) {
            return false;
        }
        self.switch_signed_at = signed_at_ms;
        true
    }

    pub fn record(&self, key: &IdempotencyKey) -> Option<&OrderRecord<W>> {
        self.records.get(key)
    }

    pub fn begin(&mut self, key: IdempotencyKey, command: OrderCommand, waiting: W) {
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
    }

    pub fn finish(&mut self, key: &IdempotencyKey, outcome: GatewayOutcome) {
        if let Some(record) = self.records.get_mut(key) {
            record.state = OrderState::Done(outcome);
        }
    }

    pub fn in_flight(&self, key: &IdempotencyKey) -> bool {
        matches!(self.records.get(key).map(|record| &record.state), Some(OrderState::InFlight(_)))
    }

    pub fn forget(&mut self, key: &IdempotencyKey) {
        self.records.remove(key);
        self.keys.retain(|kept| kept != key);
    }

    pub fn revival(&self) -> Revival {
        self.revival
    }

    pub fn set_revival(&mut self, revival: Revival) {
        self.revival = revival;
    }

    pub fn revival_after(&self) -> i64 {
        self.revival_after_ms
    }

    pub fn retry_revival_at(&mut self, at_ms: i64) {
        self.revival_after_ms = at_ms;
    }

    pub fn hold(&mut self, entry: Unresolved<C>) {
        if !self.unresolved.iter().any(|held| held.key == entry.key) {
            self.unresolved.push(entry);
        }
    }

    pub fn release(&mut self, key: &IdempotencyKey) -> Option<Unresolved<C>> {
        let at = self.unresolved.iter().position(|held| held.key == *key)?;
        Some(self.unresolved.remove(at))
    }

    pub fn unresolved_mut(&mut self, key: &IdempotencyKey) -> Option<&mut Unresolved<C>> {
        self.unresolved.iter_mut().find(|held| held.key == *key)
    }

    pub fn unresolved_keys(&self) -> impl Iterator<Item = &IdempotencyKey> {
        self.unresolved.iter().map(|held| &held.key)
    }

    pub fn fence(&self, target: &BrokerAccountRef) -> Option<bool> {
        let mut held = self.unresolved.iter().filter(|entry| same_account(entry.command.target(), target)).peekable();
        held.peek()?;
        Some(held.all(|entry| entry.phase == Phase::Manual))
    }

    pub fn expire_unresolved(&mut self, now_ms: i64) {
        self.unresolved.retain(|entry| now_ms.saturating_sub(entry.sent_at_ms) <= UNRESOLVED_ORDER_WINDOW_MS);
    }

    pub fn due(&self, now_ms: i64) -> Vec<Unresolved<C>> {
        self.unresolved.iter().filter(|entry| entry.phase == Phase::Probing && entry.due_ms <= now_ms).cloned().collect()
    }

    pub fn next_due_ms(&self) -> Option<i64> {
        self.unresolved.iter().filter(|entry| entry.phase == Phase::Probing && entry.due_ms != i64::MAX).map(|entry| entry.due_ms).min()
    }

    pub fn wake_account(&mut self, target: &BrokerAccountRef, order_no: Option<&OrderNo>, now_ms: i64) {
        for entry in self.unresolved.iter_mut().filter(|entry| entry.phase == Phase::Probing && same_account(entry.command.target(), target)) {
            if entry.due_ms != i64::MAX {
                entry.due_ms = entry.due_ms.min(now_ms);
            }
            entry.noticed = order_no.cloned().or(entry.noticed.take());
        }
    }

    pub fn wake_all(&mut self, now_ms: i64) {
        for entry in self.unresolved.iter_mut().filter(|entry| entry.phase == Phase::Probing && entry.due_ms != i64::MAX) {
            entry.due_ms = entry.due_ms.min(now_ms);
        }
    }

    pub fn claim(&mut self, order_nos: impl IntoIterator<Item = OrderNo>) {
        self.claimed.extend(order_nos);
    }

    pub fn known_order_nos(&self) -> HashSet<OrderNo> {
        let accepted = self.records.values().filter_map(|record| match &record.state {
            OrderState::Done(GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, .. } }) => Some(order_no.clone()),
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

#[cfg(test)]
mod tests {
    use super::*;
    use contract::Broker;
    use contract::SymbolCode;
    use contract::gateway::{BrokerAccountNo, OrderPrice, OrderSide, OrderVenue};

    type Book = OrderBook<u8, ()>;

    fn target(account: &str) -> BrokerAccountRef {
        BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() }
    }

    fn place(account: &str) -> OrderCommand {
        OrderCommand::Place { target: target(account), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
    }

    fn key(text: &str) -> IdempotencyKey {
        IdempotencyKey::parse(&format!("{text}-padpadpad")).unwrap()
    }

    #[test]
    fn a_begun_order_is_in_flight_until_it_finishes_and_a_forgotten_one_is_gone() {
        let mut book = Book::new(0);
        book.begin(key("order-0001-aaaa"), place("12345678"), ());
        assert!(book.in_flight(&key("order-0001-aaaa")));
        assert_eq!(book.settled(&key("order-0001-aaaa")), Some(false));
        book.finish(&key("order-0001-aaaa"), GatewayOutcome::Ok { reply: GatewayReply::Done });
        assert_eq!((book.in_flight(&key("order-0001-aaaa")), book.settled(&key("order-0001-aaaa"))), (false, Some(true)));
        book.forget(&key("order-0001-aaaa"));
        assert!(book.is_empty());
    }

    #[test]
    fn the_oldest_settled_record_makes_room_but_an_in_flight_one_is_kept() {
        let mut book = Book::new(0);
        for n in 0..MAX_ORDER_RECORDS {
            book.begin(key(&format!("order-{n:08}")), place("12345678"), ());
            book.finish(&key(&format!("order-{n:08}")), GatewayOutcome::Ok { reply: GatewayReply::Done });
        }
        book.begin(key("order-fresh-0001"), place("12345678"), ());
        assert_eq!(book.len(), MAX_ORDER_RECORDS);
        assert!(book.record(&key("order-00000000")).is_none());
        assert!(book.in_flight(&key("order-fresh-0001")));
    }

    #[test]
    fn an_unresolved_order_fences_only_its_own_account_and_the_fence_is_manual_once_all_are_manual() {
        let mut book = Book::new(0);
        book.hold(Unresolved::new(1, key("order-0001-aaaa"), place("12345678"), 100, 100));
        assert_eq!(book.fence(&target("12345678")), Some(false));
        assert_eq!(book.fence(&target("87654321")), None);
        book.unresolved_mut(&key("order-0001-aaaa")).unwrap().phase = Phase::Manual;
        assert_eq!(book.fence(&target("12345678")), Some(true));
        assert!(book.release(&key("order-0001-aaaa")).is_some());
        assert_eq!(book.fence(&target("12345678")), None);
    }

    #[test]
    fn a_notice_for_the_account_makes_its_probing_orders_due_and_remembers_the_order_no() {
        let mut book = Book::new(0);
        book.hold(Unresolved::new(1, key("order-0001-aaaa"), place("12345678"), 100, 9_000));
        book.hold(Unresolved::new(1, key("order-0002-bbbb"), place("87654321"), 100, 9_000));
        let order_no = OrderNo::parse("7").unwrap();
        book.wake_account(&target("12345678"), Some(&order_no), 500);
        let due = book.due(500);
        assert_eq!(due.len(), 1);
        assert_eq!((due[0].key.clone(), due[0].noticed.clone()), (key("order-0001-aaaa"), Some(order_no)));
        book.wake_all(600);
        assert_eq!(book.due(600).len(), 2);
    }

    #[test]
    fn a_notice_never_makes_a_probe_in_flight_due_again_but_still_remembers_the_order_no() {
        let mut book = Book::new(0);
        book.hold(Unresolved::new(1, key("order-0001-aaaa"), place("12345678"), 100, i64::MAX));
        let order_no = OrderNo::parse("7").unwrap();
        book.wake_account(&target("12345678"), Some(&order_no), 500);
        book.wake_all(600);
        assert!(book.due(i64::MAX - 1).is_empty());
        assert_eq!(book.next_due_ms(), None);
        assert_eq!(book.unresolved_mut(&key("order-0001-aaaa")).unwrap().noticed, Some(order_no));
    }

    #[test]
    fn the_next_due_time_ignores_manual_orders_and_probes_in_flight() {
        let mut book = Book::new(0);
        assert_eq!(book.next_due_ms(), None);
        book.hold(Unresolved::new(1, key("order-0001-aaaa"), place("12345678"), 100, 700));
        book.hold(Unresolved::new(1, key("order-0002-bbbb"), place("12345678"), 100, 300));
        book.hold(Unresolved::new(1, key("order-0003-cccc"), place("12345678"), 100, 100));
        book.unresolved_mut(&key("order-0003-cccc")).unwrap().phase = Phase::Manual;
        assert_eq!(book.next_due_ms(), Some(300));
        book.unresolved_mut(&key("order-0002-bbbb")).unwrap().due_ms = i64::MAX;
        assert_eq!(book.next_due_ms(), Some(700));
    }

    #[test]
    fn unresolved_orders_older_than_the_window_expire() {
        let mut book = Book::new(0);
        book.hold(Unresolved::new(1, key("order-0001-aaaa"), place("12345678"), 0, 0));
        book.expire_unresolved(UNRESOLVED_ORDER_WINDOW_MS);
        assert_eq!(book.due(i64::MAX).len(), 1);
        book.expire_unresolved(UNRESOLVED_ORDER_WINDOW_MS + 1);
        assert!(book.due(i64::MAX).is_empty());
    }

    #[test]
    fn a_switch_mark_only_moves_forward() {
        let mut book = Book::new(0);
        assert!(book.mark_switch(10));
        assert!(!book.mark_switch(10) && !book.mark_switch(9));
        assert!(book.switch_is_newer(11));
    }

    #[test]
    fn dashed_and_plain_account_numbers_share_the_same_fence_and_notice_wake_per_broker() {
        let kis_dashed = BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse("50012356-01").unwrap() };
        let kis_plain = BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse("5001235601").unwrap() };
        let kiwoom_same = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("5001235601").unwrap() };
        let cmd = OrderCommand::Place { target: kis_plain.clone(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
        let mut book = Book::new(0);
        book.hold(Unresolved::new(1, key("order-kis-0001"), cmd, 100, 9_000));
        assert_eq!(book.fence(&kis_dashed), Some(false));
        assert_eq!(book.fence(&kiwoom_same), None);
        let order_no = OrderNo::parse("0000117057").unwrap();
        book.wake_account(&kis_dashed, Some(&order_no), 500);
        let due = book.due(500);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].noticed, Some(order_no));
    }
}
