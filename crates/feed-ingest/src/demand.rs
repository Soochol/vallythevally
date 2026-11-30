use std::collections::{BTreeMap, BTreeSet, HashMap};

use contract::ingest::{DemandKey, HubId};
use tokio::time::{Duration, Instant};

pub const DEMAND_LINGER: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
pub struct DemandBook {
    hubs: HashMap<HubId, BTreeSet<DemandKey>>,
    always: BTreeSet<DemandKey>,
    lingering: BTreeMap<DemandKey, Instant>,
    linger: Duration,
}

impl DemandBook {
    pub fn new(always: BTreeSet<DemandKey>, linger: Duration) -> DemandBook {
        DemandBook { hubs: HashMap::new(), always, lingering: BTreeMap::new(), linger }
    }

    fn demanded(&self, key: &DemandKey) -> bool {
        self.always.contains(key) || self.hubs.values().any(|keys| keys.contains(key))
    }

    fn replace(&mut self, hub: HubId, keys: Option<BTreeSet<DemandKey>>, now: Instant) {
        let before = match keys {
            Some(keys) => {
                for key in &keys {
                    self.lingering.remove(key);
                }
                self.hubs.insert(hub, keys)
            }
            None => self.hubs.remove(&hub),
        };
        for key in before.into_iter().flatten() {
            if !self.demanded(&key) {
                self.lingering.entry(key).or_insert(now + self.linger);
            }
        }
    }

    pub fn set_hub(&mut self, hub: HubId, keys: BTreeSet<DemandKey>, now: Instant) {
        self.replace(hub, Some(keys), now);
    }

    pub fn drop_hub(&mut self, hub: HubId, now: Instant) {
        self.replace(hub, None, now);
    }

    pub fn expire(&mut self, now: Instant) -> bool {
        let before = self.lingering.len();
        self.lingering.retain(|_, until| *until > now);
        self.lingering.len() != before
    }

    pub fn next_expiry(&self) -> Option<Instant> {
        self.lingering.values().min().copied()
    }

    pub fn desired(&self) -> BTreeSet<DemandKey> {
        self.always.iter().chain(self.hubs.values().flatten()).chain(self.lingering.keys()).cloned().collect()
    }
}
