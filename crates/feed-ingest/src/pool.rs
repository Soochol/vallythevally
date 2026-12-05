use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use contract::Broker;
use contract::feed::FeedChannel;
use contract::ingest::DemandKey;
use server::kis::market_stream::KisSeats;
use server::kiwoom::stream::KiwoomSeats;
use domain::Symbol;
use server::market_source::stream::{DesiredFeeds, SeatRules, StreamKind};

use crate::broker::feed_of;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct KeyName(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyRole {
    Live,
    Spare,
    Standby,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeySpec {
    pub name: KeyName,
    pub broker: Broker,
    pub role: KeyRole,
    pub capacity: usize,
}

pub type Serves<'a> = &'a dyn Fn(&KeySpec, &DemandKey) -> bool;

fn seat_rules(broker: Broker) -> Arc<dyn SeatRules> {
    match broker {
        Broker::Kiwoom => Arc::new(KiwoomSeats),
        Broker::Kis => Arc::new(KisSeats::new(0)),
    }
}

struct KeySlot {
    spec: KeySpec,
    rules: Arc<dyn SeatRules>,
    usable: bool,
    broker_down: bool,
    held: BTreeSet<DemandKey>,
    kinds: BTreeMap<Symbol, BTreeMap<StreamKind, usize>>,
    seats: usize,
    canary: Option<DemandKey>,
    canary_seats: usize,
}

impl std::fmt::Debug for KeySlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KeySlot").field("spec", &self.spec).field("usable", &self.usable).field("broker_down", &self.broker_down).field("held", &self.held).field("seats", &self.seats).finish()
    }
}

impl KeySlot {
    fn new(spec: KeySpec) -> KeySlot {
        KeySlot { rules: seat_rules(spec.broker), spec, usable: true, broker_down: false, held: BTreeSet::new(), kinds: BTreeMap::new(), seats: 0, canary: None, canary_seats: 0 }
    }

    fn open(&self) -> bool {
        self.usable && !self.broker_down
    }

    fn symbol_seats(&self, symbol: Symbol, extra: Option<StreamKind>) -> usize {
        let mut kinds: BTreeSet<StreamKind> = self.kinds.get(&symbol).map(|held| held.keys().copied().collect()).unwrap_or_default();
        kinds.extend(extra);
        if kinds.is_empty() { 0 } else { self.rules.seats(&DesiredFeeds::from([(symbol, kinds)])) }
    }

    fn spare_seats(&self) -> usize {
        self.spec.capacity.saturating_sub(self.held.len()).min(self.rules.limit().saturating_sub(self.seats + self.canary_seats))
    }

    fn session_set(&self) -> BTreeSet<DemandKey> {
        self.held.iter().chain(&self.canary).cloned().collect()
    }

    fn reserve_canary(&mut self, key: DemandKey) {
        self.canary_seats = feed_of(&key).map_or(0, |(symbol, kind)| self.rules.seats(&DesiredFeeds::from([(symbol, BTreeSet::from([kind]))])));
        self.canary = Some(key);
    }

    fn admits(&self, key: &DemandKey) -> bool {
        if self.held.contains(key) {
            return true;
        }
        if self.held.len() >= self.spec.capacity {
            return false;
        }
        match feed_of(key) {
            Some((symbol, kind)) => self.seats - self.symbol_seats(symbol, None) + self.symbol_seats(symbol, Some(kind)) <= self.rules.limit().saturating_sub(self.canary_seats),
            None => true,
        }
    }

    fn hold(&mut self, key: &DemandKey) {
        if !self.held.insert(key.clone()) {
            return;
        }
        if let Some((symbol, kind)) = feed_of(key) {
            let before = self.symbol_seats(symbol, None);
            *self.kinds.entry(symbol).or_default().entry(kind).or_default() += 1;
            self.seats = self.seats - before + self.symbol_seats(symbol, None);
        }
    }

    fn release(&mut self, key: &DemandKey) {
        if !self.held.remove(key) {
            return;
        }
        if let Some((symbol, kind)) = feed_of(key) {
            let before = self.symbol_seats(symbol, None);
            if let Some(kinds) = self.kinds.get_mut(&symbol) {
                if let Some(count) = kinds.get_mut(&kind) {
                    *count -= 1;
                    if *count == 0 {
                        kinds.remove(&kind);
                    }
                }
                if kinds.is_empty() {
                    self.kinds.remove(&symbol);
                }
            }
            self.seats = self.seats - before + self.symbol_seats(symbol, None);
        }
    }

    fn release_all(&mut self) -> BTreeSet<DemandKey> {
        self.kinds.clear();
        self.seats = 0;
        std::mem::take(&mut self.held)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handover {
    pub key: DemandKey,
    pub from: KeyName,
    pub to: KeyName,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    pub sessions: BTreeMap<KeyName, BTreeSet<DemandKey>>,
    pub interrupted: BTreeSet<DemandKey>,
    pub handovers: Vec<Handover>,
}

#[derive(Debug, Clone, Copy)]
struct PendingMove {
    from: usize,
    to: usize,
}

#[derive(Debug, Clone, Copy)]
enum Scope {
    Anywhere,
    Within(Broker),
}

fn channel_rank(channel: FeedChannel) -> u8 {
    match channel {
        FeedChannel::Trades | FeedChannel::Bars => 0,
        FeedChannel::Book => 1,
        _ => 2,
    }
}

#[derive(Debug)]
pub struct KeyPool {
    slots: Vec<KeySlot>,
    owner: BTreeMap<DemandKey, usize>,
    stranded: BTreeSet<DemandKey>,
    pending: BTreeMap<DemandKey, PendingMove>,
    viewers: BTreeMap<DemandKey, u32>,
    outage: Vec<Broker>,
}

impl KeyPool {
    pub fn new(keys: Vec<KeySpec>) -> KeyPool {
        KeyPool { slots: keys.into_iter().map(KeySlot::new).collect(), owner: BTreeMap::new(), stranded: BTreeSet::new(), pending: BTreeMap::new(), viewers: BTreeMap::new(), outage: Vec::new() }
    }

    pub fn keys(&self) -> impl Iterator<Item = &KeySpec> {
        self.slots.iter().map(|slot| &slot.spec)
    }

    pub fn owner_of(&self, key: &DemandKey) -> Option<&KeyName> {
        self.owner.get(key).map(|index| &self.slots[*index].spec.name)
    }

    pub fn held_by(&self, name: &KeyName) -> BTreeSet<DemandKey> {
        self.index_of(name).map(|index| self.slots[index].held.clone()).unwrap_or_default()
    }

    pub fn role_of(&self, name: &KeyName) -> Option<KeyRole> {
        self.index_of(name).map(|index| self.slots[index].spec.role)
    }

    pub fn broker_of(&self, name: &KeyName) -> Option<Broker> {
        self.index_of(name).map(|index| self.slots[index].spec.broker)
    }

    pub fn is_canary(&self, name: &KeyName, key: &DemandKey) -> bool {
        self.index_of(name).is_some_and(|index| self.slots[index].canary.as_ref() == Some(key))
    }

    pub fn set_canary(&mut self, name: &KeyName, key: DemandKey) -> Plan {
        let Some(index) = self.index_of(name) else { return Plan::default() };
        self.slots[index].reserve_canary(key);
        self.plan_for(BTreeSet::from([index]), BTreeSet::new())
    }

    pub fn seats_used(&self, name: &KeyName) -> usize {
        self.index_of(name).map_or(0, |index| self.slots[index].seats)
    }

    pub fn stranded(&self) -> &BTreeSet<DemandKey> {
        &self.stranded
    }

    pub fn pending_target(&self, key: &DemandKey) -> Option<&KeyName> {
        self.pending.get(key).map(|pending| &self.slots[pending.to].spec.name)
    }

    pub fn pending_handovers(&self) -> usize {
        self.pending.len()
    }

    pub fn set_viewers(&mut self, viewers: BTreeMap<DemandKey, u32>) {
        self.viewers = viewers;
    }

    fn index_of(&self, name: &KeyName) -> Option<usize> {
        self.slots.iter().position(|slot| &slot.spec.name == name)
    }

    fn standby_eligible(&self, slot: &KeySlot) -> bool {
        !self.outage.contains(&slot.spec.broker) && self.outage.iter().any(|down| *down != slot.spec.broker)
    }

    fn pick(&self, key: &DemandKey, prefer: KeyRole, home: Option<Broker>, scope: Scope, serves: Serves<'_>) -> Option<usize> {
        let in_scope = |slot: &KeySlot| match scope {
            Scope::Anywhere => slot.spec.role != KeyRole::Standby || self.standby_eligible(slot),
            Scope::Within(broker) => slot.spec.broker == broker && slot.spec.role != KeyRole::Standby,
        };
        let fits = |slot: &KeySlot| slot.open() && in_scope(slot) && serves(&slot.spec, key) && slot.admits(key);
        if let Some(index) = self.slots.iter().position(|slot| fits(slot) && slot.held.iter().any(|held| held.symbol == key.symbol)) {
            return Some(index);
        }
        self.slots
            .iter()
            .enumerate()
            .filter(|(_, slot)| fits(slot))
            .min_by_key(|(index, slot)| (slot.spec.role == KeyRole::Standby, home.is_some_and(|broker| slot.spec.broker != broker), slot.spec.role != prefer, Reverse(slot.spare_seats()), *index))
            .map(|(index, _)| index)
    }

    fn placement_order(&self, keys: impl IntoIterator<Item = DemandKey>) -> Vec<DemandKey> {
        let keys: Vec<DemandKey> = keys.into_iter().collect();
        let mut symbol_viewers: BTreeMap<&contract::SymbolCode, u32> = BTreeMap::new();
        for key in &keys {
            let viewers = self.viewers.get(key).copied().unwrap_or(0);
            let top = symbol_viewers.entry(&key.symbol).or_default();
            *top = (*top).max(viewers);
        }
        let mut ranked: Vec<(Reverse<u32>, u8, DemandKey)> = keys.iter().map(|key| (Reverse(symbol_viewers[&key.symbol]), channel_rank(key.channel), key.clone())).collect();
        ranked.sort();
        ranked.into_iter().map(|(_, _, key)| key).collect()
    }

    fn place(&mut self, key: DemandKey, prefer: KeyRole, home: Option<Broker>, serves: Serves<'_>, touched: &mut BTreeSet<usize>) -> bool {
        match self.pick(&key, prefer, home, Scope::Anywhere, serves) {
            Some(index) => {
                self.slots[index].hold(&key);
                self.owner.insert(key, index);
                touched.insert(index);
                true
            }
            None => {
                self.stranded.insert(key);
                false
            }
        }
    }

    fn place_all(&mut self, keys: impl IntoIterator<Item = DemandKey>, prefer: KeyRole, home: Option<Broker>, serves: Serves<'_>, touched: &mut BTreeSet<usize>) {
        for key in self.placement_order(keys) {
            self.place(key, prefer, home, serves, touched);
        }
    }

    fn plan_for(&self, touched: BTreeSet<usize>, interrupted: BTreeSet<DemandKey>) -> Plan {
        let sessions = touched.into_iter().map(|index| (self.slots[index].spec.name.clone(), self.slots[index].session_set())).collect();
        Plan { sessions, interrupted, handovers: Vec::new() }
    }

    pub fn apply_desired(&mut self, desired: &BTreeSet<DemandKey>, serves: Serves<'_>) -> Plan {
        let mut touched = BTreeSet::new();
        let gone: Vec<DemandKey> = self.owner.keys().filter(|key| !desired.contains(*key)).cloned().collect();
        for key in gone {
            if let Some(index) = self.owner.remove(&key) {
                self.slots[index].release(&key);
                touched.insert(index);
            }
            if let Some(pending) = self.pending.remove(&key) {
                self.slots[pending.to].release(&key);
                touched.insert(pending.to);
            }
        }
        self.stranded.retain(|key| desired.contains(key));
        let waiting: Vec<DemandKey> = desired.iter().filter(|key| !self.owner.contains_key(*key)).cloned().collect();
        for key in &waiting {
            self.stranded.remove(key);
        }
        self.place_all(waiting, KeyRole::Live, None, serves, &mut touched);
        self.plan_for(touched, BTreeSet::new())
    }

    pub fn key_failed(&mut self, name: &KeyName, serves: Serves<'_>) -> Plan {
        let Some(failed) = self.index_of(name) else { return Plan::default() };
        if !self.slots[failed].usable {
            return Plan::default();
        }
        self.slots[failed].usable = false;
        let home = self.slots[failed].spec.broker;
        let held = self.slots[failed].release_all();
        let mut touched = BTreeSet::from([failed]);
        let mut interrupted = BTreeSet::new();
        let mut moving = Vec::new();
        for key in held {
            match self.pending.get(&key).copied() {
                Some(pending) if pending.to == failed => {
                    self.pending.remove(&key);
                }
                Some(pending) => {
                    self.pending.remove(&key);
                    self.owner.insert(key.clone(), pending.to);
                    touched.insert(pending.to);
                    interrupted.insert(key);
                }
                None => {
                    self.owner.remove(&key);
                    interrupted.insert(key.clone());
                    moving.push(key);
                }
            }
        }
        self.place_all(moving, KeyRole::Spare, Some(home), serves, &mut touched);
        self.plan_for(touched, interrupted)
    }

    pub fn key_recovered(&mut self, name: &KeyName, serves: Serves<'_>) -> Plan {
        let Some(index) = self.index_of(name) else { return Plan::default() };
        if self.slots[index].usable {
            return Plan::default();
        }
        self.slots[index].usable = true;
        let mut touched = BTreeSet::from([index]);
        let stranded = std::mem::take(&mut self.stranded);
        self.place_all(stranded, KeyRole::Live, None, serves, &mut touched);
        self.plan_for(touched, BTreeSet::new())
    }

    pub fn broker_down(&mut self, broker: Broker, serves: Serves<'_>) -> Plan {
        if self.outage.contains(&broker) {
            return Plan::default();
        }
        self.outage.push(broker);
        let mut touched = BTreeSet::new();
        let mut interrupted = BTreeSet::new();
        let mut moving: Vec<DemandKey> = std::mem::take(&mut self.stranded).into_iter().collect();
        for index in 0..self.slots.len() {
            if self.slots[index].spec.broker != broker || self.slots[index].spec.role == KeyRole::Standby {
                continue;
            }
            self.slots[index].broker_down = true;
            touched.insert(index);
            for key in self.slots[index].release_all() {
                if self.pending.get(&key).is_some_and(|pending| pending.to == index) {
                    self.pending.remove(&key);
                    continue;
                }
                self.owner.remove(&key);
                interrupted.insert(key.clone());
                moving.push(key);
            }
        }
        self.place_all(moving, KeyRole::Live, None, serves, &mut touched);
        self.plan_for(touched, interrupted)
    }

    pub fn begin_failback(&mut self, broker: Broker, serves: Serves<'_>) -> Plan {
        self.outage.retain(|down| *down != broker);
        for slot in self.slots.iter_mut().filter(|slot| slot.spec.broker == broker) {
            slot.broker_down = false;
        }
        let mut touched = BTreeSet::new();
        let mut interrupted = BTreeSet::new();
        let stranded = std::mem::take(&mut self.stranded);
        self.place_all(stranded, KeyRole::Live, None, serves, &mut touched);
        let on_standby: Vec<DemandKey> = self.owner.iter().filter(|(key, index)| self.slots[**index].spec.role == KeyRole::Standby && !self.pending.contains_key(*key)).map(|(key, _)| key.clone()).collect();
        let mut handovers = Vec::new();
        for key in self.placement_order(on_standby) {
            let from = self.owner[&key];
            match self.pick(&key, KeyRole::Live, None, Scope::Within(broker), serves) {
                Some(to) => {
                    self.slots[to].hold(&key);
                    self.pending.insert(key.clone(), PendingMove { from, to });
                    touched.insert(to);
                    handovers.push(Handover { key, from: self.slots[from].spec.name.clone(), to: self.slots[to].spec.name.clone() });
                }
                None => {
                    self.owner.remove(&key);
                    self.slots[from].release(&key);
                    self.stranded.insert(key.clone());
                    interrupted.insert(key);
                    touched.insert(from);
                }
            }
        }
        let mut plan = self.plan_for(touched, interrupted);
        plan.handovers = handovers;
        plan
    }

    pub fn handover_done(&mut self, key: &DemandKey, to: &KeyName) -> Plan {
        let Some(target) = self.index_of(to) else { return Plan::default() };
        match self.pending.get(key) {
            Some(pending) if pending.to == target => {}
            _ => return Plan::default(),
        }
        let Some(pending) = self.pending.remove(key) else { return Plan::default() };
        self.owner.insert(key.clone(), pending.to);
        self.slots[pending.from].release(key);
        self.plan_for(BTreeSet::from([pending.from]), BTreeSet::new())
    }

    pub fn cancel_handovers(&mut self) -> Plan {
        let mut touched = BTreeSet::new();
        for (key, pending) in std::mem::take(&mut self.pending) {
            self.slots[pending.to].release(&key);
            touched.insert(pending.to);
        }
        self.plan_for(touched, BTreeSet::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contract::SymbolCode;
    use contract::feed::{FeedChannel, FeedVenue};

    fn key(code: &str) -> DemandKey {
        DemandKey { symbol: SymbolCode::parse(code).unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Combined }
    }

    fn spec(name: &str, role: KeyRole, capacity: usize) -> KeySpec {
        KeySpec { name: KeyName(name.into()), broker: Broker::Kiwoom, role, capacity }
    }

    fn any(_: &KeySpec, _: &DemandKey) -> bool {
        true
    }

    fn name(text: &str) -> KeyName {
        KeyName(text.into())
    }

    fn set(codes: &[&str]) -> BTreeSet<DemandKey> {
        codes.iter().map(|code| key(code)).collect()
    }

    #[test]
    fn live_keys_take_demand_and_spares_stay_empty_until_needed() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 2), spec("b", KeyRole::Live, 2), spec("s", KeyRole::Spare, 4)]);
        let plan = pool.apply_desired(&set(&["000001", "000002", "000003"]), &any);
        assert!(!plan.sessions.contains_key(&name("s")));
        assert_eq!(plan.sessions.values().map(BTreeSet::len).sum::<usize>(), 3);
        assert!(pool.held_by(&name("s")).is_empty());
        let plan = pool.apply_desired(&set(&["000001", "000002", "000003", "000004", "000005"]), &any);
        assert_eq!(pool.held_by(&name("s")).len(), 1);
        assert!(plan.sessions.contains_key(&name("s")));
    }

    #[test]
    fn assignments_are_sticky_and_removals_only_touch_their_key() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 10), spec("b", KeyRole::Live, 10)]);
        pool.apply_desired(&set(&["000001", "000002"]), &any);
        let first = pool.owner_of(&key("000001")).cloned().unwrap();
        let plan = pool.apply_desired(&set(&["000001", "000002", "000003"]), &any);
        assert_eq!(pool.owner_of(&key("000001")), Some(&first));
        assert_eq!(plan.sessions.len(), 1);
        let holder = pool.owner_of(&key("000002")).cloned().unwrap();
        let plan = pool.apply_desired(&set(&["000001", "000003"]), &any);
        assert_eq!(plan.sessions.keys().collect::<Vec<_>>(), vec![&holder]);
    }

    #[test]
    fn a_failed_key_moves_its_symbols_to_the_spare_first() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 3), spec("b", KeyRole::Live, 3), spec("s", KeyRole::Spare, 3)]);
        pool.apply_desired(&set(&["000001", "000002", "000003", "000004"]), &any);
        let on_a = pool.held_by(&name("a"));
        assert!(!on_a.is_empty());
        let plan = pool.key_failed(&name("a"), &any);
        assert_eq!(plan.interrupted, on_a);
        assert_eq!(pool.held_by(&name("s")), on_a);
        assert_eq!(plan.sessions.get(&name("a")), Some(&BTreeSet::new()));
        assert_eq!(plan.sessions.get(&name("s")), Some(&on_a));
        assert_eq!(pool.key_failed(&name("a"), &any), Plan::default());
        let plan = pool.apply_desired(&set(&["000001", "000002", "000003", "000004", "000009"]), &any);
        assert_ne!(pool.owner_of(&key("000009")), Some(&name("a")));
        assert!(!plan.sessions.contains_key(&name("a")));
    }

    #[test]
    fn symbols_with_nowhere_to_go_wait_for_a_recovered_key() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 2), spec("s", KeyRole::Spare, 1)]);
        pool.apply_desired(&set(&["000001", "000002"]), &any);
        let plan = pool.key_failed(&name("a"), &any);
        assert_eq!(plan.interrupted.len(), 2);
        assert_eq!(pool.held_by(&name("s")).len(), 1);
        assert_eq!(pool.stranded().len(), 1);
        let waiting = pool.stranded().clone();
        let plan = pool.key_recovered(&name("a"), &any);
        assert_eq!(plan.sessions.get(&name("a")), Some(&waiting));
        assert!(pool.stranded().is_empty());
        pool.apply_desired(&set(&["000001"]), &any);
        assert!(pool.stranded().is_empty());
    }

    #[test]
    fn one_symbol_stays_on_one_key_across_channels_and_venues() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 10), spec("b", KeyRole::Live, 10)]);
        let venues = [FeedVenue::Combined, FeedVenue::Krx, FeedVenue::Nxt];
        let keys: BTreeSet<DemandKey> = venues.into_iter().flat_map(|venue| [FeedChannel::Trades, FeedChannel::Book].map(|channel| DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel, venue })).collect();
        pool.apply_desired(&keys, &any);
        let owners: BTreeSet<&KeyName> = keys.iter().filter_map(|key| pool.owner_of(key)).collect();
        assert_eq!(owners.len(), 1);
    }

    #[test]
    fn demand_no_key_can_serve_is_stranded_not_placed() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 10), spec("s", KeyRole::Spare, 10)]);
        let quote = DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue: FeedVenue::Combined };
        let no_quotes = |_: &KeySpec, key: &DemandKey| key.channel != FeedChannel::Quote;
        pool.apply_desired(&BTreeSet::from([quote.clone(), key("000001")]), &no_quotes);
        assert_eq!(pool.owner_of(&quote), None);
        assert_eq!(pool.stranded(), &BTreeSet::from([quote]));
        assert_eq!(pool.held_by(&name("a")), set(&["000001"]));
    }

    fn standby(name: &str, capacity: usize) -> KeySpec {
        KeySpec { name: KeyName(name.into()), broker: Broker::Kis, role: KeyRole::Standby, capacity }
    }

    fn view(pairs: &[(&str, u32)]) -> BTreeMap<DemandKey, u32> {
        pairs.iter().map(|(code, viewers)| (key(code), *viewers)).collect()
    }

    fn with_standby(live_capacity: usize, standby_capacity: usize) -> KeyPool {
        KeyPool::new(vec![spec("a", KeyRole::Live, live_capacity), spec("s", KeyRole::Spare, 1), standby("k", standby_capacity)])
    }

    fn canary() -> DemandKey {
        DemandKey { symbol: contract::SymbolCode::parse("IDX:001").unwrap(), channel: FeedChannel::Index, venue: contract::feed::FeedVenue::Combined }
    }

    #[test]
    fn the_canary_takes_one_standby_seat_and_stays_out_of_ownership() {
        let mut pool = with_standby(100, 100);
        let plan = pool.set_canary(&name("k"), canary());
        assert_eq!(plan.sessions[&name("k")], BTreeSet::from([canary()]));
        assert!(pool.is_canary(&name("k"), &canary()));
        assert!(!pool.is_canary(&name("a"), &canary()));
        assert_eq!(pool.owner_of(&canary()), None);
        let codes: Vec<String> = (1..=60).map(|n| format!("{n:06}")).collect();
        let refs: Vec<&str> = codes.iter().map(String::as_str).collect();
        pool.apply_desired(&set(&refs), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        assert_eq!(pool.held_by(&name("k")).len(), 39);
        assert_eq!(pool.stranded().len(), 21);
    }

    #[test]
    fn the_canary_survives_a_failed_key_and_is_sent_again_on_recovery() {
        let mut pool = with_standby(100, 100);
        pool.set_canary(&name("k"), canary());
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        let failed = pool.key_failed(&name("k"), &any);
        assert_eq!(failed.sessions[&name("k")], BTreeSet::from([canary()]));
        assert!(pool.held_by(&name("k")).is_empty());
        let recovered = pool.key_recovered(&name("k"), &any);
        assert!(recovered.sessions[&name("k")].contains(&canary()));
    }

    #[test]
    fn standby_stays_empty_while_every_broker_is_up() {
        let mut pool = with_standby(2, 10);
        pool.apply_desired(&set(&["000001", "000002", "000003", "000004"]), &any);
        assert!(pool.held_by(&name("k")).is_empty());
        assert_eq!(pool.stranded().len(), 1);
        let plan = pool.key_failed(&name("a"), &any);
        assert!(pool.held_by(&name("k")).is_empty());
        assert!(!plan.sessions.contains_key(&name("k")));
        assert_eq!(pool.stranded().len(), 3);
    }

    #[test]
    fn a_broker_outage_hands_demand_to_standby_in_viewer_order() {
        let mut pool = with_standby(10, 2);
        pool.set_viewers(view(&[("000003", 9), ("000001", 5), ("000002", 5)]));
        let all = set(&["000001", "000002", "000003", "000004"]);
        pool.apply_desired(&all, &any);
        let plan = pool.broker_down(Broker::Kiwoom, &any);
        assert_eq!(plan.interrupted, all);
        assert_eq!(pool.held_by(&name("k")), set(&["000003", "000001"]));
        assert_eq!(plan.sessions.get(&name("a")), Some(&BTreeSet::new()));
        assert_eq!(plan.sessions.get(&name("k")), Some(&set(&["000003", "000001"])));
        assert_eq!(pool.stranded(), &set(&["000002", "000004"]));
        assert!(pool.held_by(&name("s")).is_empty());
        assert_eq!(pool.broker_down(Broker::Kiwoom, &any), Plan::default());
    }

    #[test]
    fn new_demand_goes_to_standby_during_the_outage() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.apply_desired(&set(&["000001", "000002"]), &any);
        assert_eq!(pool.held_by(&name("k")), set(&["000001", "000002"]));
        assert_eq!(pool.owner_of(&key("000002")), Some(&name("k")));
    }

    #[test]
    fn a_recovered_key_stays_closed_until_the_failback_begins() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.key_failed(&name("a"), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        let plan = pool.key_recovered(&name("a"), &any);
        assert_eq!(plan, Plan { sessions: BTreeMap::from([(name("a"), BTreeSet::new())]), interrupted: BTreeSet::new(), handovers: Vec::new() });
        assert!(pool.held_by(&name("a")).is_empty());
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("k")));
    }

    #[test]
    fn failback_registers_on_the_primary_first_and_standby_keeps_the_owner() {
        let mut pool = with_standby(10, 5);
        let all = set(&["000001", "000002"]);
        pool.apply_desired(&all, &any);
        pool.broker_down(Broker::Kiwoom, &any);
        let plan = pool.begin_failback(Broker::Kiwoom, &any);
        assert_eq!(plan.handovers.len(), 2);
        assert!(plan.handovers.iter().all(|handover| handover.from == name("k") && handover.to == name("a")));
        assert_eq!(plan.sessions.get(&name("a")), Some(&all));
        assert!(plan.interrupted.is_empty());
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("k")));
        assert_eq!(pool.held_by(&name("k")), all);
        assert_eq!(pool.pending_target(&key("000001")), Some(&name("a")));
        assert_eq!(pool.pending_handovers(), 2);

        assert_eq!(pool.handover_done(&key("000001"), &name("s")), Plan::default());
        let plan = pool.handover_done(&key("000001"), &name("a"));
        assert_eq!(plan.sessions, BTreeMap::from([(name("k"), set(&["000002"]))]));
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("a")));
        assert_eq!(pool.pending_target(&key("000001")), None);
        pool.handover_done(&key("000002"), &name("a"));
        assert!(pool.held_by(&name("k")).is_empty());
        assert_eq!(pool.pending_handovers(), 0);
        assert_eq!(pool.handover_done(&key("000002"), &name("a")), Plan::default());
    }

    #[test]
    fn failback_places_what_the_standby_could_not_hold() {
        let mut pool = with_standby(10, 1);
        pool.apply_desired(&set(&["000001", "000002", "000003"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        assert_eq!(pool.stranded().len(), 2);
        let plan = pool.begin_failback(Broker::Kiwoom, &any);
        assert!(pool.stranded().is_empty());
        assert_eq!(plan.handovers.len(), 1);
        assert_eq!(pool.held_by(&name("a")).len(), 3);
    }

    #[test]
    fn a_second_outage_cancels_pending_handovers_and_keeps_standby_owner() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001", "000002"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.begin_failback(Broker::Kiwoom, &any);
        pool.handover_done(&key("000001"), &name("a"));
        let plan = pool.broker_down(Broker::Kiwoom, &any);
        assert_eq!(pool.pending_handovers(), 0);
        assert!(pool.held_by(&name("a")).is_empty());
        assert_eq!(pool.held_by(&name("k")), set(&["000001", "000002"]));
        assert_eq!(plan.interrupted, set(&["000001"]));
    }

    #[test]
    fn cancelling_handovers_leaves_the_standby_owner_and_frees_the_primary() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.begin_failback(Broker::Kiwoom, &any);
        let plan = pool.cancel_handovers();
        assert_eq!(plan.sessions, BTreeMap::from([(name("a"), BTreeSet::new())]));
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("k")));
        assert_eq!(pool.pending_handovers(), 0);
    }

    #[test]
    fn demand_that_leaves_during_a_handover_releases_both_keys() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001", "000002"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.begin_failback(Broker::Kiwoom, &any);
        let plan = pool.apply_desired(&set(&["000002"]), &any);
        assert_eq!(pool.pending_handovers(), 1);
        assert_eq!(plan.sessions.get(&name("a")), Some(&set(&["000002"])));
        assert_eq!(plan.sessions.get(&name("k")), Some(&set(&["000002"])));
    }

    #[test]
    fn a_failing_standby_hands_pending_keys_to_the_primary_target() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.begin_failback(Broker::Kiwoom, &any);
        let plan = pool.key_failed(&name("k"), &any);
        assert_eq!(plan.interrupted, set(&["000001"]));
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("a")));
        assert_eq!(pool.pending_handovers(), 0);
    }

    #[test]
    fn a_failing_primary_target_drops_its_pending_handover_without_interrupting() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kiwoom, &any);
        pool.begin_failback(Broker::Kiwoom, &any);
        let plan = pool.key_failed(&name("a"), &any);
        assert!(plan.interrupted.is_empty());
        assert_eq!(pool.owner_of(&key("000001")), Some(&name("k")));
        assert_eq!(pool.pending_handovers(), 0);
    }

    #[test]
    fn standby_does_not_take_demand_while_its_own_broker_is_down_too() {
        let mut pool = with_standby(10, 5);
        pool.apply_desired(&set(&["000001"]), &any);
        pool.broker_down(Broker::Kis, &any);
        pool.broker_down(Broker::Kiwoom, &any);
        assert!(pool.held_by(&name("k")).is_empty());
        assert_eq!(pool.stranded(), &set(&["000001"]));
    }

    #[test]
    fn symbols_of_one_stock_share_a_standby_key_and_trades_with_bars_cost_one_seat() {
        let mut pool = KeyPool::new(vec![spec("a", KeyRole::Live, 10), standby("k", 40), standby("k2", 40)]);
        pool.broker_down(Broker::Kiwoom, &any);
        let samsung = |channel, venue| DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel, venue };
        pool.apply_desired(&BTreeSet::from([samsung(FeedChannel::Trades, FeedVenue::Combined), samsung(FeedChannel::Bars, FeedVenue::Combined)]), &any);
        let holder = pool.owner_of(&samsung(FeedChannel::Trades, FeedVenue::Combined)).cloned().unwrap();
        assert_eq!(pool.seats_used(&holder), 1);
        pool.apply_desired(&BTreeSet::from([samsung(FeedChannel::Trades, FeedVenue::Combined), samsung(FeedChannel::Bars, FeedVenue::Combined), samsung(FeedChannel::Book, FeedVenue::Krx)]), &any);
        assert_eq!(pool.seats_used(&holder), 2);
        pool.apply_desired(&BTreeSet::from([samsung(FeedChannel::Trades, FeedVenue::Combined), samsung(FeedChannel::Book, FeedVenue::Krx), samsung(FeedChannel::Book, FeedVenue::Nxt)]), &any);
        assert_eq!(pool.seats_used(&holder), 3);
        assert_eq!(pool.held_by(&name("k2")).len() + pool.held_by(&name("k")).len(), 3);
    }
}
