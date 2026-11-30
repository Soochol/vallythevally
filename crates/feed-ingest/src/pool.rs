use std::collections::{BTreeMap, BTreeSet};

use contract::Broker;
use contract::ingest::DemandKey;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct KeyName(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyRole {
    Live,
    Spare,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeySpec {
    pub name: KeyName,
    pub broker: Broker,
    pub role: KeyRole,
    pub capacity: usize,
}

pub type Serves<'a> = &'a dyn Fn(&KeySpec, &DemandKey) -> bool;

#[derive(Debug)]
struct KeySlot {
    spec: KeySpec,
    usable: bool,
    held: BTreeSet<DemandKey>,
}

impl KeySlot {
    fn free(&self) -> usize {
        self.spec.capacity.saturating_sub(self.held.len())
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    pub sessions: BTreeMap<KeyName, BTreeSet<DemandKey>>,
    pub interrupted: BTreeSet<DemandKey>,
}

#[derive(Debug)]
pub struct KeyPool {
    slots: Vec<KeySlot>,
    owner: BTreeMap<DemandKey, usize>,
    stranded: BTreeSet<DemandKey>,
}

impl KeyPool {
    pub fn new(keys: Vec<KeySpec>) -> KeyPool {
        KeyPool { slots: keys.into_iter().map(|spec| KeySlot { spec, usable: true, held: BTreeSet::new() }).collect(), owner: BTreeMap::new(), stranded: BTreeSet::new() }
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

    pub fn stranded(&self) -> &BTreeSet<DemandKey> {
        &self.stranded
    }

    fn index_of(&self, name: &KeyName) -> Option<usize> {
        self.slots.iter().position(|slot| &slot.spec.name == name)
    }

    fn pick(&self, key: &DemandKey, prefer: KeyRole, serves: Serves<'_>) -> Option<usize> {
        let fits = |slot: &KeySlot| slot.usable && slot.free() > 0 && serves(&slot.spec, key);
        if let Some(index) = self.slots.iter().position(|slot| fits(slot) && slot.held.iter().any(|held| held.symbol == key.symbol)) {
            return Some(index);
        }
        let usable = |role: KeyRole| self.slots.iter().enumerate().filter(move |(_, slot)| fits(slot) && slot.spec.role == role);
        let other = match prefer {
            KeyRole::Live => KeyRole::Spare,
            KeyRole::Spare => KeyRole::Live,
        };
        let best = |role| usable(role).max_by_key(|(index, slot)| (slot.free(), std::cmp::Reverse(*index))).map(|(index, _)| index);
        best(prefer).or_else(|| best(other))
    }

    fn place(&mut self, key: DemandKey, prefer: KeyRole, serves: Serves<'_>, touched: &mut BTreeSet<usize>) -> bool {
        match self.pick(&key, prefer, serves) {
            Some(index) => {
                self.slots[index].held.insert(key.clone());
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

    fn plan_for(&self, touched: BTreeSet<usize>, interrupted: BTreeSet<DemandKey>) -> Plan {
        let sessions = touched.into_iter().map(|index| (self.slots[index].spec.name.clone(), self.slots[index].held.clone())).collect();
        Plan { sessions, interrupted }
    }

    pub fn apply_desired(&mut self, desired: &BTreeSet<DemandKey>, serves: Serves<'_>) -> Plan {
        let mut touched = BTreeSet::new();
        let gone: Vec<DemandKey> = self.owner.keys().filter(|key| !desired.contains(*key)).cloned().collect();
        for key in gone {
            if let Some(index) = self.owner.remove(&key) {
                self.slots[index].held.remove(&key);
                touched.insert(index);
            }
        }
        self.stranded.retain(|key| desired.contains(key));
        let waiting: Vec<DemandKey> = desired.iter().filter(|key| !self.owner.contains_key(*key)).cloned().collect();
        for key in waiting {
            self.stranded.remove(&key);
            self.place(key, KeyRole::Live, serves, &mut touched);
        }
        self.plan_for(touched, BTreeSet::new())
    }

    pub fn key_failed(&mut self, name: &KeyName, serves: Serves<'_>) -> Plan {
        let Some(failed) = self.index_of(name) else { return Plan::default() };
        if !self.slots[failed].usable {
            return Plan::default();
        }
        self.slots[failed].usable = false;
        let moved = std::mem::take(&mut self.slots[failed].held);
        let mut touched = BTreeSet::from([failed]);
        for key in &moved {
            self.owner.remove(key);
            self.place(key.clone(), KeyRole::Spare, serves, &mut touched);
        }
        self.plan_for(touched, moved)
    }

    pub fn key_recovered(&mut self, name: &KeyName, serves: Serves<'_>) -> Plan {
        let Some(index) = self.index_of(name) else { return Plan::default() };
        if self.slots[index].usable {
            return Plan::default();
        }
        self.slots[index].usable = true;
        let mut touched = BTreeSet::new();
        for key in std::mem::take(&mut self.stranded) {
            self.place(key, KeyRole::Live, serves, &mut touched);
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
}
