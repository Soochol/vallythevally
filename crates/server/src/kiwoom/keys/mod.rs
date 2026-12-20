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
                    Broker::Toss => {
                        tracing::warn!("토스 키는 로컬 서버 키 링에서 쓰지 않습니다");
                        return None;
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

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::api::KiwoomEnvironment;
    use crate::clock::Clock;
    use crate::config::{KiwoomCredentials, Secret};
    use crate::instance::InstanceLock;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::error::{CodeKey, Failure};
    use crate::kiwoom::key_file::{FileBases, KeyFile};
    use crate::kiwoom::link::Link;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::{FakeTransport, ok};
    use crate::kiwoom::stream::KiwoomStream;

    fn credentials(key: &str) -> KiwoomCredentials {
        KiwoomCredentials { app_key: Secret::new(key.to_owned()), app_secret: Secret::new("secret".to_owned()) }
    }

    struct Rig {
        ring: Arc<KeyRing>,
        _lock: InstanceLock,
        _dir: tempfile::TempDir,
    }

    fn rig() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let lock = InstanceLock::acquire(&dir.path().join("vally.lock")).unwrap();
        let clock = Clock::system();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(serde_json::json!({"return_code": 0, "token": "FAKE-TOKEN", "expires_dt": "20991231235959", "return_msg": "정상"}), None)));
        let rest = KiwoomRest::build(Arc::new(fake.clone()), KiwoomAuth::keyless(None), clock.clone(), Duration::ZERO, KiwoomEnvironment::Real);
        let (stream, _desired) = KiwoomStream::detached();
        let link = Link::account_only(rest.clone(), clock.clone());
        let market_lane = Lane::market(rest, link, stream.account_feed());
        let bases = FileBases { token: dir.path().join("state").join("kiwoom-token.json"), registered_ip: dir.path().join("keys").join("kiwoom-ip.json"), held: lock.held() };
        let key_file = KeyFile::new(dir.path().join("keys").join("kiwoom-key.json"), &lock);
        let factory = LaneFactory { transport: Arc::new(fake), clock, environment: KiwoomEnvironment::Real, spacing: Some(Duration::ZERO), ws_url: None, bases };
        let ring = Arc::new(KeyRing::new(KeySetup { store: key_file, keys: Vec::new(), factory }, market_lane));
        Rig { ring, _lock: lock, _dir: dir }
    }

    #[tokio::test]
    async fn an_8050_halt_acknowledged_while_it_spreads_is_not_put_back_on_its_own_key() {
        let rig = rig();
        rig.ring.add("키", credentials("APPKEY-8050")).unwrap();
        let lane = rig.ring.lock().entries[0].kiwoom_lane().unwrap().clone();
        let auth = lane.rest.auth();
        auth.restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8050))));

        rig.ring.apply_ip_halt_reading(|entry| {
            let seen = entry.halt();
            auth.release_acknowledged();
            seen
        });

        assert!(rig.ring.ip_halt_since().is_some(), "해제 전에 읽은 8050은 IP 정지로 잡힌다");
        assert!(auth.halted().is_none(), "{:?}", auth.halted());
    }

    #[tokio::test]
    async fn apply_ip_halt_does_not_rehalt_a_cleared_sibling_while_reconnect_is_in_flight() {
        let rig = rig();
        let k1 = rig.ring.add("첫째", credentials("APPKEY-1")).unwrap();
        let k2 = rig.ring.add("둘째", credentials("APPKEY-2")).unwrap();
        let lane1 = rig.ring.lock().entries.iter().find(|e| e.id == k1).unwrap().kiwoom_lane().unwrap().clone();
        let lane2 = rig.ring.lock().entries.iter().find(|e| e.id == k2).unwrap().kiwoom_lane().unwrap().clone();
        lane2.rest.auth().restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8050))));
        rig.ring.reconcile();
        assert!(rig.ring.ip_halt_since().is_some());
        assert!(lane1.rest.auth().halted().is_some());

        let guard = rig.ring.begin_ip_halt_reconnect();
        lane1.rest.auth().release_acknowledged();
        assert!(!rig.ring.apply_ip_halt());
        assert!(lane1.rest.auth().halted().is_none(), "재연결 도중에는 푼 키를 다시 막지 않는다");

        lane2.rest.auth().release_acknowledged();
        drop(guard);
        rig.ring.reconcile();
        assert!(rig.ring.ip_halt_since().is_none());
        assert!(lane1.rest.auth().halted().is_none());
    }
}
