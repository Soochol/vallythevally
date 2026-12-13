mod factory;
mod handover;
mod kis_account;
mod mutations;
mod state;
mod views;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

use super::auth::Halt;
use super::key_file::{KeyFile, KeyId, kiwoom_lane_key, registered_ip_file};
use super::private_file::FileError;
use crate::api::Broker;

pub use factory::{KeySetup, KisFactory, Lane, LaneFactory};
pub use kis_account::{HtsId, KisAccountNumber, KisAccountSettings};
pub use state::{KeyBlock, KeyError, KeyUnusable};
pub use views::{ConnectedLanes, Connection, KeyView, KisAccountView, ListedKey};

use state::{Entry, EntryLane, Inner, next_serial};

pub struct KeyRing {
    inner: Mutex<Inner>,
    mutation_lock: Mutex<()>,
    changes: watch::Sender<u64>,
    store: Option<KeyFile>,
    factory: Option<LaneFactory>,
    kis: Option<KisFactory>,
    market_lane: Lane,
}

impl KeyRing {
    pub fn unconfigured(market_lane: Lane) -> KeyRing {
        KeyRing { inner: Mutex::new(Inner { entries: Vec::new(), market: None, market_lane_holder: None, idle_registered_ip: None, ip_halt: None, ip_spread: Vec::new(), reconnecting_ip_halt: 0 }), mutation_lock: Mutex::new(()), changes: watch::channel(0).0, store: None, factory: None, kis: None, market_lane }
    }

    pub fn new(setup: KeySetup, market_lane: Lane) -> KeyRing {
        KeyRing::with_kis(setup, None, market_lane)
    }

    pub fn with_kis(setup: KeySetup, kis: Option<KisFactory>, market_lane: Lane) -> KeyRing {
        let KeySetup { store, keys, factory } = setup;
        let load_ip = |path: &PathBuf| {
            registered_ip_file(path.clone()).load().unwrap_or_else(|e| {
                tracing::warn!(error = %e, "등록한 IP 기록을 읽지 못했습니다. 없는 것으로 봅니다");
                None
            })
        };
        let kiwoom_holder = kiwoom_lane_key(&keys).map(|key| key.id.clone());
        let entries: Vec<Entry> = keys
            .into_iter()
            .filter_map(|key| {
                let (lane, registered_ip) = match key.broker {
                    Broker::Kiwoom => {
                        let lane = if Some(&key.id) == kiwoom_holder.as_ref() { market_lane.clone() } else { factory.account_lane(&key.paths, &key.credentials) };
                        (EntryLane::Kiwoom(lane), load_ip(&key.paths.registered_ip))
                    }
                    Broker::Kis => {
                        let Some(kis) = kis.as_ref() else {
                            tracing::warn!("한투 키가 있지만 한투 연결 설정이 없어 쓰지 않습니다");
                            return None;
                        };
                        (EntryLane::Kis(kis.lane(key.paths.token.clone(), &key.credentials)), None)
                    }
                };
                Some(Entry { serial: next_serial(), id: key.id, alias: key.alias, origin: key.origin, broker: key.broker, credentials: key.credentials, paths: key.paths, lane, registered_ip, account: key.account, disabled: key.disabled })
            })
            .collect();
        let idle_registered_ip = if kiwoom_holder.is_none() { load_ip(&factory.bases.registered_ip) } else { None };
        let ring = KeyRing { inner: Mutex::new(Inner { entries, market: None, market_lane_holder: kiwoom_holder, idle_registered_ip, ip_halt: None, ip_spread: Vec::new(), reconnecting_ip_halt: 0 }), mutation_lock: Mutex::new(()), changes: watch::channel(0).0, store: Some(store), factory: Some(factory), kis, market_lane };
        ring.apply_ip_halt();
        ring.settle_market_lane(false);
        ring
    }

    pub fn subscribe_changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    fn announce_change(&self) {
        self.changes.send_modify(|count| *count += 1);
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().expect("키 목록 잠금")
    }

    fn lock_mutation(&self) -> MutexGuard<'_, ()> {
        self.mutation_lock.lock().expect("키 변경 잠금")
    }

    async fn run_mutation<T: Send + 'static>(self: &Arc<Self>, work: impl FnOnce(&Self) -> Result<T, KeyError> + Send + 'static) -> Result<T, KeyError> {
        let ring = Arc::clone(self);
        tokio::task::spawn_blocking(move || work(&ring))
            .await
            .map_err(|e| KeyError::File(FileError::other(format_args!("키 변경 작업이 멈췄습니다: {e}"))))?
    }

    fn apply_market_duty(&self, inner: &Inner) {
        self.market_lane.link.set_market_duty(inner.source_is_kiwoom());
    }

    pub fn connect_at_start(&self) {
        let (lanes, holder_free): (Vec<EntryLane>, bool) = {
            let inner = self.lock();
            (inner.entries.iter().filter(|entry| !entry.disabled).map(|entry| entry.lane.clone()).collect(), inner.market_lane_holder.is_none())
        };
        if holder_free {
            self.market_lane.link.connect_at_start();
        }
        for lane in lanes {
            lane.connect_at_start();
        }
    }

    pub fn reconcile(&self) {
        let _mutate = self.lock_mutation();
        self.apply_ip_halt();
        self.settle_market_lane(true);
    }

    pub async fn reconcile_async(self: &Arc<Self>) {
        drop(self.run_mutation(|ring| {
            ring.reconcile();
            Ok(())
        })
        .await);
    }

    pub fn ip_halt_since(&self) -> Option<i64> {
        self.lock().ip_halt
    }

    pub fn unusable(&self, id: &KeyId) -> Option<KeyUnusable> {
        let inner = self.lock();
        let entry = inner.entries.iter().find(|entry| entry.id == *id)?;
        if entry.disabled {
            return Some(KeyUnusable::Disabled);
        }
        if entry.broker == Broker::Kiwoom && inner.ip_halt.is_some() {
            return Some(KeyUnusable::IpHalt);
        }
        entry.block().map(KeyUnusable::Blocked)
    }

    fn apply_ip_halt(&self) -> bool {
        self.apply_ip_halt_reading(Entry::halt)
    }

    fn apply_ip_halt_reading(&self, read_halt: impl FnMut(&Entry) -> Option<Halt>) -> bool {
        let now = self.factory.as_ref().map_or(0, |factory| factory.clock.now().unix());
        let (spread, released, mut changed) = {
            let mut inner = self.lock();
            if inner.reconnecting_ip_halt > 0 {
                return false;
            }
            let halts: Vec<Option<Halt>> = inner.entries.iter().map(read_halt).collect();
            let still_spread: Vec<KeyId> = inner.ip_spread.iter().filter(|id| inner.entries.iter().zip(&halts).any(|(entry, halt)| entry.id == **id && halt.as_ref().is_some_and(Halt::is_8050))).cloned().collect();
            inner.ip_spread = still_spread;
            let source = inner.entries.iter().zip(&halts).filter(|(entry, _)| !entry.disabled && !inner.ip_spread.contains(&entry.id)).find_map(|(_, halt)| halt.clone().filter(Halt::is_8050));
            match source {
                None => {
                    let released: Vec<Lane> = inner.entries.iter().filter(|entry| inner.ip_spread.contains(&entry.id)).filter_map(|entry| entry.kiwoom_lane().cloned()).collect();
                    inner.ip_spread.clear();
                    let lifted = inner.ip_halt.take().is_some();
                    (None, released, lifted)
                }
                Some(halt) => {
                    let started = inner.ip_halt.is_none();
                    if started {
                        inner.ip_halt = Some(now);
                    }
                    let targets: Vec<(KeyId, Lane)> = inner.entries.iter().zip(&halts).filter(|(entry, halt)| !entry.disabled && halt.is_none()).filter_map(|(entry, _)| entry.kiwoom_lane().map(|lane| (entry.id.clone(), lane.clone()))).collect();
                    inner.ip_spread.extend(targets.iter().map(|(id, _)| id.clone()));
                    let lanes: Vec<Lane> = targets.into_iter().map(|(_, lane)| lane).collect();
                    (Some((halt, lanes)), Vec::new(), started)
                }
            }
        };
        changed |= !released.is_empty();
        for lane in released {
            lane.rest.auth().release_8050();
            lane.link.connect_at_start();
        }
        if let Some((halt, lanes)) = spread {
            changed |= !lanes.is_empty();
            for lane in lanes {
                lane.rest.auth().restore_halt(halt.clone());
                lane.link.disconnect();
            }
        }
        if changed {
            self.announce_change();
        }
        changed
    }

    pub(super) fn begin_ip_halt_reconnect(&self) -> ReconnectIpHaltGuard<'_> {
        self.lock().reconnecting_ip_halt += 1;
        ReconnectIpHaltGuard(self)
    }

    #[cfg(test)]
    pub(crate) fn replace_account_lane_for_test(&self, id: &KeyId) -> Option<super::link::Link> {
        let factory = self.factory.as_ref()?;
        let mut inner = self.lock();
        let entry = inner.entries.iter_mut().find(|entry| entry.id == *id)?;
        let lane = factory.account_lane(&entry.paths, &entry.credentials);
        let link = lane.link.clone();
        entry.lane = EntryLane::Kiwoom(lane);
        Some(link)
    }

    pub async fn reconnect_all_kiwoom(self: &Arc<Self>, acknowledged: bool) {
        let lanes: Vec<Lane> = {
            let inner = self.lock();
            inner.entries.iter().filter(|entry| !entry.disabled).filter_map(|entry| entry.kiwoom_lane().cloned()).collect()
        };
        {
            let _guard = self.begin_ip_halt_reconnect();
            futures::future::join_all(lanes.iter().map(|lane| lane.link.connect_until_waiting(acknowledged))).await;
        }
        self.reconcile_async().await;
    }
}

pub(super) struct ReconnectIpHaltGuard<'a>(&'a KeyRing);

impl Drop for ReconnectIpHaltGuard<'_> {
    fn drop(&mut self) {
        let mut inner = self.0.lock();
        inner.reconnecting_ip_halt = inner.reconnecting_ip_halt.saturating_sub(1);
    }
}
