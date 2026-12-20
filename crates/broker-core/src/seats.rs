use std::collections::{BTreeMap, BTreeSet};

use contract::SymbolCode;
use contract::envelope::BrokerKeyFingerprint;

pub use crate::toss_seats::{
    TOSS_BOOK_TOPIC_COST, TOSS_PERSONAL_ORDER_TOPICS, TOSS_STOCK_TOPIC_BUDGET, TOSS_TOTAL_TOPICS, TOSS_TRADE_TOPIC_COST, TossSeatAllocation, TossSeatDelta, TossSeatPool, allocate_toss_seats,
};

pub const SEATS_PER_KEY: usize = 198;

pub type KeyId = BrokerKeyFingerprint;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockReason {
    TokenRejected,
    TokenLost,
    InUseElsewhere,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PoolStatus {
    Running,
    IpRegistrationNeeded { since_ms: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyState {
    Active,
    Disabled,
    Blocked { reason: BlockReason, since_ms: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeatPlan {
    pub subscribe: Vec<(SymbolCode, KeyId)>,
    pub release: Vec<(SymbolCode, KeyId)>,
    pub overflow: Vec<SymbolCode>,
    pub status: PoolStatus,
}

impl SeatPlan {
    pub fn is_quiet(&self) -> bool {
        self.subscribe.is_empty() && self.release.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Blocked {
    reason: BlockReason,
    since_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct SeatPool {
    keys: BTreeMap<KeyId, Option<Blocked>>,
    disabled: BTreeSet<KeyId>,
    wanted: Vec<SymbolCode>,
    held: Vec<SymbolCode>,
    refused: BTreeMap<SymbolCode, i64>,
    memory: BTreeMap<SymbolCode, KeyId>,
    served: BTreeMap<SymbolCode, KeyId>,
    overflow: Vec<SymbolCode>,
    halted_since_ms: Option<i64>,
}

impl SeatPool {
    pub fn new() -> SeatPool {
        SeatPool::default()
    }

    pub fn add_key(&mut self, key: KeyId) -> SeatPlan {
        self.keys.entry(key).or_insert(None);
        self.settle()
    }

    pub fn remove_key(&mut self, key: KeyId) -> SeatPlan {
        self.keys.remove(&key);
        self.disabled.remove(&key);
        self.settle()
    }

    pub fn set_disabled(&mut self, key: KeyId, disabled: bool) -> SeatPlan {
        if disabled {
            self.disabled.insert(key);
        } else {
            self.disabled.remove(&key);
        }
        self.settle()
    }

    pub fn block_key(&mut self, key: KeyId, reason: BlockReason, now_ms: i64) -> SeatPlan {
        if let Some(state) = self.keys.get_mut(&key) {
            state.get_or_insert(Blocked { reason, since_ms: now_ms });
        }
        self.settle()
    }

    pub fn unblock_key(&mut self, key: KeyId) -> SeatPlan {
        if let Some(state) = self.keys.get_mut(&key) {
            *state = None;
        }
        self.settle()
    }

    pub fn ip_rejected(&mut self, key: KeyId, now_ms: i64) -> SeatPlan {
        if self.keys.contains_key(&key) {
            self.halted_since_ms.get_or_insert(now_ms);
        }
        self.settle()
    }

    pub fn reconnect(&mut self) -> SeatPlan {
        self.halted_since_ms = None;
        self.settle()
    }

    pub fn want(&mut self, symbols: impl IntoIterator<Item = SymbolCode>, held: impl IntoIterator<Item = SymbolCode>) -> SeatPlan {
        let mut seen = BTreeSet::new();
        self.wanted = symbols.into_iter().filter(|symbol| seen.insert(symbol.clone())).collect();
        self.held = held.into_iter().filter(|symbol| seen.insert(symbol.clone())).collect();
        self.settle()
    }

    pub fn refuse(&mut self, symbols: impl IntoIterator<Item = SymbolCode>, until_ms: i64) -> SeatPlan {
        self.refused.extend(symbols.into_iter().map(|symbol| (symbol, until_ms)));
        self.settle()
    }

    pub fn readmit(&mut self, now_ms: i64) -> Option<SeatPlan> {
        let before = self.refused.len();
        self.refused.retain(|_, until_ms| *until_ms > now_ms);
        (self.refused.len() != before).then(|| self.settle())
    }

    pub fn next_readmit_ms(&self) -> Option<i64> {
        self.refused.values().min().copied()
    }

    pub fn symbols_of(&self, key: &KeyId) -> impl Iterator<Item = &SymbolCode> {
        self.served.iter().filter(move |(_, owner)| *owner == key).map(|(symbol, _)| symbol)
    }

    pub fn status(&self) -> PoolStatus {
        match self.halted_since_ms {
            Some(since_ms) => PoolStatus::IpRegistrationNeeded { since_ms },
            None => PoolStatus::Running,
        }
    }

    pub fn key_state(&self, key: &KeyId) -> Option<KeyState> {
        let blocked = self.keys.get(key)?;
        Some(match (self.disabled.contains(key), blocked) {
            (true, _) => KeyState::Disabled,
            (false, Some(blocked)) => KeyState::Blocked { reason: blocked.reason, since_ms: blocked.since_ms },
            (false, None) => KeyState::Active,
        })
    }

    pub fn usable_keys(&self) -> usize {
        self.usable().len()
    }

    pub fn capacity(&self) -> usize {
        self.usable_keys() * SEATS_PER_KEY
    }

    pub fn served_by(&self, symbol: &SymbolCode) -> Option<KeyId> {
        self.served.get(symbol).copied()
    }

    pub fn seats_used(&self, key: &KeyId) -> usize {
        self.served.values().filter(|owner| *owner == key).count()
    }

    pub fn overflow(&self) -> &[SymbolCode] {
        &self.overflow
    }

    fn usable(&self) -> Vec<KeyId> {
        self.keys.iter().filter(|(key, blocked)| blocked.is_none() && !self.disabled.contains(*key)).map(|(key, _)| *key).collect()
    }

    fn target(&self) -> (BTreeMap<SymbolCode, KeyId>, Vec<SymbolCode>) {
        let usable = self.usable();
        let capacity = usable.len() * SEATS_PER_KEY;
        let chosen: Vec<&SymbolCode> = self.wanted.iter().chain(&self.held).filter(|symbol| !self.refused.contains_key(*symbol)).take(capacity).collect();
        let mut load: BTreeMap<KeyId, usize> = usable.iter().map(|key| (*key, 0)).collect();
        let mut target = BTreeMap::new();
        for &symbol in &chosen {
            let Some(key) = self.memory.get(symbol) else { continue };
            if let Some(used) = load.get_mut(key).filter(|used| **used < SEATS_PER_KEY) {
                *used += 1;
                target.insert(symbol.clone(), *key);
            }
        }
        let unplaced: Vec<&SymbolCode> = chosen.into_iter().filter(|symbol| !target.contains_key(*symbol)).collect();
        for symbol in unplaced {
            let Some((key, used)) = load.iter_mut().min_by_key(|(key, used)| (**used, **key)) else { break };
            *used += 1;
            target.insert(symbol.clone(), *key);
        }
        let overflow = self.wanted.iter().filter(|symbol| !target.contains_key(*symbol)).cloned().collect();
        (target, overflow)
    }

    fn settle(&mut self) -> SeatPlan {
        let (target, overflow) = self.target();
        let effective = if self.halted_since_ms.is_some() { BTreeMap::new() } else { target.clone() };
        let release = self.served.iter().filter(|(symbol, key)| effective.get(*symbol) != Some(*key)).map(|(symbol, key)| (symbol.clone(), *key)).collect();
        let subscribe = effective.iter().filter(|(symbol, key)| self.served.get(*symbol) != Some(*key)).map(|(symbol, key)| (symbol.clone(), *key)).collect();
        self.memory = target;
        self.served = effective;
        self.overflow = overflow;
        SeatPlan { subscribe, release, overflow: self.overflow.clone(), status: self.status() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> KeyId {
        KeyId::from_bytes([n; 32])
    }

    fn symbol(n: usize) -> SymbolCode {
        SymbolCode::parse(&format!("{n:06}")).unwrap()
    }

    fn symbols(range: std::ops::Range<usize>) -> Vec<SymbolCode> {
        range.map(symbol).collect()
    }

    fn pool_with(keys: &[u8], wanted: std::ops::Range<usize>) -> SeatPool {
        let mut pool = SeatPool::new();
        for n in keys {
            pool.add_key(key(*n));
        }
        pool.want(symbols(wanted), []);
        pool
    }

    #[test]
    fn a_key_holds_198_symbols_and_the_rest_overflow_in_priority_order() {
        let pool = pool_with(&[1], 0..200);
        assert_eq!(pool.capacity(), SEATS_PER_KEY);
        assert_eq!(pool.seats_used(&key(1)), SEATS_PER_KEY);
        assert_eq!(pool.overflow(), symbols(198..200));
        assert_eq!(pool.served_by(&symbol(197)), Some(key(1)));
        assert_eq!(pool.served_by(&symbol(198)), None);
    }

    #[test]
    fn a_held_symbol_keeps_its_seat_until_a_wanted_one_needs_it_and_never_overflows() {
        let mut pool = pool_with(&[1], 0..198);
        assert!(pool.want(symbols(0..100), symbols(100..198)).is_quiet());
        let plan = pool.want(symbols(0..100).into_iter().chain([symbol(500)]), symbols(100..198));
        assert_eq!(plan.release, [(symbol(197), key(1))]);
        assert_eq!(plan.subscribe, [(symbol(500), key(1))]);
        assert!(plan.overflow.is_empty());
    }

    #[test]
    fn a_refused_symbol_gives_its_seat_up_and_gets_it_back_after_the_pause() {
        let mut pool = pool_with(&[1], 0..3);
        let refused = pool.refuse([symbol(1)], 60_000);
        assert_eq!(refused.release, [(symbol(1), key(1))]);
        assert_eq!(refused.overflow, [symbol(1)]);
        assert_eq!(pool.next_readmit_ms(), Some(60_000));
        assert!(pool.readmit(59_999).is_none());
        assert_eq!(pool.readmit(60_000).unwrap().subscribe, [(symbol(1), key(1))]);
        assert_eq!(pool.next_readmit_ms(), None);
    }

    #[test]
    fn seats_are_spread_over_the_keys_and_capacity_grows_with_each_key() {
        let pool = pool_with(&[1, 2, 3], 0..300);
        assert_eq!(pool.capacity(), 3 * SEATS_PER_KEY);
        let used: Vec<usize> = [1, 2, 3].map(|n| pool.seats_used(&key(n))).to_vec();
        assert_eq!(used.iter().sum::<usize>(), 300);
        assert!(used.iter().all(|n| *n == 100));
        assert!(pool.overflow().is_empty());
    }

    #[test]
    fn a_wanted_symbol_keeps_its_key_when_the_list_is_reordered_or_grows() {
        let mut pool = pool_with(&[1, 2], 0..100);
        let before: Vec<Option<KeyId>> = symbols(0..100).iter().map(|s| pool.served_by(s)).collect();
        let mut reordered = symbols(0..100);
        reordered.reverse();
        reordered.extend(symbols(100..120));
        let plan = pool.want(reordered, []);
        assert!(plan.release.is_empty());
        assert_eq!(plan.subscribe.len(), 20);
        let after: Vec<Option<KeyId>> = symbols(0..100).iter().map(|s| pool.served_by(s)).collect();
        assert_eq!(before, after);
    }

    #[test]
    fn adding_a_key_moves_nothing_and_only_new_symbols_use_it() {
        let mut pool = pool_with(&[1], 0..150);
        let plan = pool.add_key(key(2));
        assert!(plan.is_quiet());
        let plan = pool.want(symbols(0..210), []);
        assert!(plan.release.is_empty());
        assert_eq!(plan.subscribe.len(), 60);
        assert_eq!((pool.seats_used(&key(1)), pool.seats_used(&key(2))), (150, 60));
        assert!(pool.overflow().is_empty());
    }

    #[test]
    fn a_blocked_key_hands_only_its_own_symbols_to_the_other_keys() {
        let mut pool = pool_with(&[1, 2], 0..100);
        let mine: Vec<SymbolCode> = symbols(0..100).into_iter().filter(|s| pool.served_by(s) == Some(key(1))).collect();
        let theirs: Vec<(SymbolCode, Option<KeyId>)> = symbols(0..100).into_iter().filter(|s| pool.served_by(s) == Some(key(2))).map(|s| (s.clone(), pool.served_by(&s))).collect();
        let plan = pool.block_key(key(1), BlockReason::TokenRejected, 1_000);
        assert_eq!(plan.release.len(), mine.len());
        assert!(plan.release.iter().all(|(_, from)| *from == key(1)));
        assert_eq!(plan.subscribe.len(), mine.len());
        assert!(plan.subscribe.iter().all(|(_, to)| *to == key(2)));
        for (symbol, owner) in theirs {
            assert_eq!(pool.served_by(&symbol), owner);
        }
        assert_eq!(pool.key_state(&key(1)), Some(KeyState::Blocked { reason: BlockReason::TokenRejected, since_ms: 1_000 }));
        assert_eq!(pool.status(), PoolStatus::Running);
    }

    #[test]
    fn symbols_that_no_longer_fit_after_a_block_overflow_lowest_priority_first() {
        let mut pool = pool_with(&[1, 2], 0..300);
        assert!(pool.overflow().is_empty());
        let plan = pool.block_key(key(2), BlockReason::InUseElsewhere, 5);
        assert_eq!(pool.seats_used(&key(1)), SEATS_PER_KEY);
        assert_eq!(plan.overflow, symbols(198..300));
        assert_eq!(pool.overflow(), symbols(198..300));
        assert!((0..198).all(|n| pool.served_by(&symbol(n)) == Some(key(1))));
    }

    #[test]
    fn an_unblocked_key_takes_back_overflowed_symbols_without_moving_the_served_ones() {
        let mut pool = pool_with(&[1, 2], 0..300);
        pool.block_key(key(2), BlockReason::TokenLost, 5);
        let plan = pool.unblock_key(key(2));
        assert!(plan.release.is_empty());
        assert_eq!(plan.subscribe.len(), 102);
        assert!(plan.subscribe.iter().all(|(_, to)| *to == key(2)));
        assert!(pool.overflow().is_empty());
    }

    #[test]
    fn a_higher_priority_symbol_takes_a_seat_from_a_lower_one_when_full() {
        let mut pool = pool_with(&[1], 0..198);
        let mut wanted = vec![symbol(500)];
        wanted.extend(symbols(0..198));
        let plan = pool.want(wanted, []);
        assert_eq!(plan.subscribe, vec![(symbol(500), key(1))]);
        assert_eq!(plan.release, vec![(symbol(197), key(1))]);
        assert_eq!(pool.overflow(), vec![symbol(197)]);
    }

    #[test]
    fn a_disabled_key_gets_no_symbols_and_is_remembered_even_before_it_arrives() {
        let mut pool = SeatPool::new();
        pool.set_disabled(key(2), true);
        pool.add_key(key(1));
        pool.add_key(key(2));
        pool.want(symbols(0..250), []);
        assert_eq!(pool.key_state(&key(2)), Some(KeyState::Disabled));
        assert_eq!(pool.usable_keys(), 1);
        assert_eq!(pool.seats_used(&key(2)), 0);
        assert_eq!(pool.overflow().len(), 52);
        let plan = pool.set_disabled(key(2), false);
        assert_eq!(plan.subscribe.len(), 52);
        assert!(plan.release.is_empty());
    }

    #[test]
    fn a_key_removed_while_disabled_comes_back_enabled_when_added_again() {
        let mut pool = SeatPool::new();
        pool.add_key(key(1));
        pool.set_disabled(key(1), true);
        pool.remove_key(key(1));
        pool.add_key(key(1));
        assert_eq!(pool.key_state(&key(1)), Some(KeyState::Active));
    }

    #[test]
    fn a_removed_key_releases_its_symbols_to_the_remaining_keys() {
        let mut pool = pool_with(&[1, 2], 0..60);
        let plan = pool.remove_key(key(2));
        assert_eq!(plan.release.len(), 30);
        assert_eq!(plan.subscribe.len(), 30);
        assert_eq!(pool.seats_used(&key(1)), 60);
        assert_eq!(pool.key_state(&key(2)), None);
    }

    #[test]
    fn an_ip_rejection_stops_the_whole_pool_and_moves_no_share_to_another_key() {
        let mut pool = pool_with(&[1, 2], 0..100);
        let plan = pool.ip_rejected(key(1), 9_000);
        assert_eq!(plan.status, PoolStatus::IpRegistrationNeeded { since_ms: 9_000 });
        assert_eq!(plan.release.len(), 100);
        assert!(plan.subscribe.is_empty());
        assert!(symbols(0..100).iter().all(|s| pool.served_by(s).is_none()));
        assert_eq!((pool.seats_used(&key(1)), pool.seats_used(&key(2))), (0, 0));
        assert_eq!(pool.key_state(&key(1)), Some(KeyState::Active));
    }

    #[test]
    fn a_second_ip_rejection_keeps_the_first_time_and_changes_nothing() {
        let mut pool = pool_with(&[1, 2], 0..10);
        pool.ip_rejected(key(1), 9_000);
        let plan = pool.ip_rejected(key(2), 9_500);
        assert!(plan.is_quiet());
        assert_eq!(pool.status(), PoolStatus::IpRegistrationNeeded { since_ms: 9_000 });
    }

    #[test]
    fn nothing_resumes_until_the_user_reconnects_and_then_every_symbol_returns_to_its_key() {
        let mut pool = pool_with(&[1, 2], 0..100);
        let before: Vec<Option<KeyId>> = symbols(0..100).iter().map(|s| pool.served_by(s)).collect();
        pool.ip_rejected(key(1), 9_000);
        assert!(pool.unblock_key(key(1)).is_quiet());
        assert!(pool.add_key(key(3)).is_quiet());
        let plan = pool.want(symbols(0..100), []);
        assert!(plan.is_quiet());
        assert_eq!(pool.status(), PoolStatus::IpRegistrationNeeded { since_ms: 9_000 });
        let plan = pool.reconnect();
        assert_eq!(plan.status, PoolStatus::Running);
        assert!(plan.release.is_empty());
        assert_eq!(plan.subscribe.len(), 100);
        let after: Vec<Option<KeyId>> = symbols(0..100).iter().map(|s| pool.served_by(s)).collect();
        assert_eq!(before, after);
    }

    #[test]
    fn an_ip_rejection_from_an_unknown_key_is_ignored_and_reconnect_without_a_halt_is_quiet() {
        let mut pool = pool_with(&[1], 0..10);
        assert!(pool.ip_rejected(key(9), 1).is_quiet());
        assert_eq!(pool.status(), PoolStatus::Running);
        assert!(pool.reconnect().is_quiet());
    }

    #[test]
    fn blocking_the_same_key_twice_keeps_the_first_reason_and_unknown_keys_are_ignored() {
        let mut pool = pool_with(&[1, 2], 0..10);
        pool.block_key(key(1), BlockReason::TokenRejected, 10);
        pool.block_key(key(1), BlockReason::InUseElsewhere, 20);
        assert_eq!(pool.key_state(&key(1)), Some(KeyState::Blocked { reason: BlockReason::TokenRejected, since_ms: 10 }));
        assert!(pool.block_key(key(7), BlockReason::TokenLost, 30).is_quiet());
        assert_eq!(pool.key_state(&key(7)), None);
    }

    #[test]
    fn duplicate_wanted_symbols_take_one_seat() {
        let mut pool = pool_with(&[1], 0..0);
        let plan = pool.want(vec![symbol(1), symbol(1), symbol(2)], []);
        assert_eq!(plan.subscribe.len(), 2);
        assert_eq!(pool.seats_used(&key(1)), 2);
    }

    #[test]
    fn with_no_usable_key_every_wanted_symbol_overflows() {
        let mut pool = pool_with(&[1], 0..5);
        pool.block_key(key(1), BlockReason::TokenLost, 1);
        assert_eq!(pool.capacity(), 0);
        assert_eq!(pool.overflow(), symbols(0..5));
    }
}
