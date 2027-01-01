use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Weak};

use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::link::LinkState;
use super::route::FeatureRoute;
use super::status::status_of;
use super::switch::{MarketSourceState, SourceSwitch, SwitchParts};
use crate::api::{Broker, MarketSourceStatus};
use crate::config::KiwoomCredentials;
use crate::kiwoom::key_file::{KeyId, MIGRATED_KEY_ALIAS};
use crate::kiwoom::keys::{Connection, KeyError, KeyRing, KisAccountSettings};
use crate::kiwoom::link::Link;

#[derive(Clone, Copy, PartialEq, Eq)]
enum CloseAction {
    Stop,
    Resubscribe,
}

type Wait = Pin<Box<dyn Future<Output = bool> + Send>>;

fn watch_changed<T: Send + Sync + 'static>(mut rx: watch::Receiver<T>, on_close: CloseAction) -> Wait {
    Box::pin(async move { rx.changed().await.is_ok() || on_close == CloseAction::Resubscribe })
}

struct FollowWatches {
    key_changes: watch::Receiver<u64>,
    source_changes: watch::Receiver<MarketSourceState>,
    kiwoom_link: watch::Receiver<LinkState>,
    key_links: HashMap<KeyId, watch::Receiver<LinkState>>,
}

impl FollowWatches {
    fn new(control: &MarketControl) -> Self {
        let mut watches = Self {
            key_changes: control.keys.subscribe_changes(),
            source_changes: control.switch.subscribe(),
            kiwoom_link: control.kiwoom_link.subscribe(),
            key_links: HashMap::new(),
        };
        let _ = watches.sync_subscriptions(&control.keys);
        watches
    }

    fn sync_subscriptions(&mut self, keys: &KeyRing) -> bool {
        let listing = keys.listing();
        let active: HashSet<KeyId> = listing.iter().map(|key| key.id.clone()).collect();
        let mut changed = false;
        self.key_links.retain(|id, _| {
            let keep = active.contains(id);
            changed |= !keep;
            keep
        });
        for key in listing {
            let fresh = match &key.connection {
                Connection::Kiwoom { lane, .. } => lane.link.subscribe(),
                Connection::Kis(lane) => lane.link.subscribe(),
            };
            let same = self.key_links.get(&key.id).is_some_and(|existing| existing.same_channel(&fresh));
            if !same {
                self.key_links.insert(key.id, fresh);
                changed = true;
            }
        }
        changed
    }

    fn take_pending_changes(&mut self) -> bool {
        let mut changed = false;
        for flag in [
            self.key_changes.has_changed(),
            self.source_changes.has_changed(),
            self.kiwoom_link.has_changed(),
        ] {
            if flag.unwrap_or(false) {
                changed = true;
            }
        }
        self.key_changes.borrow_and_update();
        self.source_changes.borrow_and_update();
        self.kiwoom_link.borrow_and_update();
        for rx in self.key_links.values_mut() {
            if rx.has_changed().unwrap_or(true) {
                changed = true;
            }
            rx.borrow_and_update();
        }
        changed
    }

    async fn wait_for_change(&self) -> bool {
        let mut waits = vec![
            watch_changed(self.key_changes.clone(), CloseAction::Stop),
            watch_changed(self.source_changes.clone(), CloseAction::Stop),
            watch_changed(self.kiwoom_link.clone(), CloseAction::Stop),
        ];
        for rx in self.key_links.values() {
            waits.push(watch_changed(rx.clone(), CloseAction::Resubscribe));
        }
        let (keep_running, _, _) = futures::future::select_all(waits).await;
        keep_running
    }
}

pub struct MarketControl {
    keys: Arc<KeyRing>,
    route: Arc<FeatureRoute>,
    switch: Arc<SourceSwitch>,
    kiwoom_link: Link,
    status: watch::Sender<MarketSourceStatus>,
    #[cfg(test)]
    sync_delay_after_reconcile: std::sync::Mutex<Option<std::time::Duration>>,
    #[cfg(test)]
    wait_probe: watch::Sender<(usize, Vec<(KeyId, LinkState)>)>,
}

impl MarketControl {
    pub fn start(parts: SwitchParts, route: Arc<FeatureRoute>) -> Arc<Self> {
        Self::start_with_follow(parts, route).0
    }

    fn start_with_follow(parts: SwitchParts, route: Arc<FeatureRoute>) -> (Arc<Self>, JoinHandle<()>) {
        let keys = parts.keys.clone();
        let kiwoom_link = parts.kiwoom_link.clone();
        let switch = Arc::new(SourceSwitch::new(parts));
        let first = status_of(switch.state(), route.current());
        let control = Arc::new(Self {
            keys,
            route,
            switch,
            kiwoom_link,
            status: watch::channel(first).0,
            #[cfg(test)]
            sync_delay_after_reconcile: std::sync::Mutex::new(None),
            #[cfg(test)]
            wait_probe: watch::channel((0, Vec::new())).0,
        });
        let follow = control.follow();
        (control, follow)
    }

    pub fn snapshot(&self) -> MarketSourceStatus {
        status_of(self.switch.state(), self.route.current())
    }

    pub fn subscribe(&self) -> watch::Receiver<MarketSourceStatus> {
        self.status.subscribe()
    }

    pub fn source_connected(&self) -> bool {
        self.switch.source_connected()
    }

    pub fn restart_realtime(&self) {
        tracing::info!("실시간 다시 연결을 요청받았습니다");
        self.switch.restart_realtime();
    }

    pub async fn sync(&self) {
        self.keys.reconcile_async().await;
        #[cfg(test)]
        {
            let delay = *self.sync_delay_after_reconcile.lock().expect("시험 지연 잠금");
            if let Some(delay) = delay {
                tokio::time::sleep(delay).await;
            }
        }
        self.switch.sync().await;
        self.publish();
    }

    #[cfg(test)]
    fn delay_sync_after_reconcile(&self, delay: std::time::Duration) {
        *self.sync_delay_after_reconcile.lock().expect("시험 지연 잠금") = Some(delay);
    }

    pub async fn save_market_credentials(&self, credentials: KiwoomCredentials) -> Result<(), KeyError> {
        match self.keys.market() {
            None => self.keys.add_async(MIGRATED_KEY_ALIAS.to_owned(), credentials).await.map(drop),
            Some(market) => self.keys.replace_credentials_async(market.id, credentials).await,
        }?;
        self.sync().await;
        Ok(())
    }

    pub async fn remove_market_key(&self) -> Result<(), KeyError> {
        match self.keys.market() {
            None => self.keys.reset_file_async().await?,
            Some(market) => self.keys.remove_async(market.id).await?,
        }
        self.sync().await;
        Ok(())
    }

    pub async fn add_key(&self, broker: Broker, alias: &str, credentials: KiwoomCredentials, account: KisAccountSettings) -> Result<KeyId, KeyError> {
        let id = self.keys.add_for_async(broker, alias.to_owned(), credentials, account).await?;
        self.sync().await;
        Ok(id)
    }

    pub async fn rename_key(&self, id: &KeyId, alias: &str) -> Result<(), KeyError> {
        self.keys.rename_async(id.clone(), alias.to_owned()).await?;
        self.publish();
        Ok(())
    }

    pub async fn replace_key(&self, id: &KeyId, credentials: KiwoomCredentials, account: Option<KisAccountSettings>) -> Result<(), KeyError> {
        if let Some(account) = &account {
            self.keys.check_kis_account(id, account)?;
        }
        self.keys.replace_credentials_async(id.clone(), credentials).await?;
        if let Some(account) = account {
            self.keys.set_kis_account_async(id.clone(), account).await?;
        }
        self.sync().await;
        Ok(())
    }

    pub async fn set_kis_account(&self, id: &KeyId, account: KisAccountSettings) -> Result<(), KeyError> {
        self.keys.set_kis_account_async(id.clone(), account).await?;
        self.publish();
        Ok(())
    }

    pub async fn remove_key(&self, id: &KeyId) -> Result<(), KeyError> {
        self.keys.remove_async(id.clone()).await?;
        self.sync().await;
        Ok(())
    }

    pub async fn set_key_disabled(&self, id: &KeyId, disabled: bool) -> Result<(), KeyError> {
        self.keys.set_disabled_async(id.clone(), disabled).await?;
        self.sync().await;
        Ok(())
    }

    pub async fn reconnect_all_kiwoom(&self, acknowledged: bool) {
        self.keys.reconnect_all_kiwoom(acknowledged).await;
        self.sync().await;
    }

    fn publish(&self) {
        self.status.send_if_modified(|status| {
            let next = self.snapshot();
            if *status == next {
                return false;
            }
            *status = next;
            true
        });
    }

    fn follow(self: &Arc<Self>) -> JoinHandle<()> {
        let control = Arc::downgrade(self);
        tokio::spawn(async move {
            Self::run_follow(control).await;
        })
    }

    async fn run_follow(control: Weak<Self>) {
        let mut watches = {
            let Some(strong) = control.upgrade() else { return };
            let watches = FollowWatches::new(&strong);
            strong.publish();
            watches
        };
        loop {
            let needs_sync = {
                let Some(strong) = control.upgrade() else { return };
                let subscriptions_changed = watches.sync_subscriptions(&strong.keys);
                let pending = watches.take_pending_changes();
                strong.publish();
                subscriptions_changed || pending
            };
            if !needs_sync {
                #[cfg(test)]
                {
                    let snapshot: Vec<(KeyId, LinkState)> = watches.key_links.iter().map(|(id, rx)| (id.clone(), rx.borrow().clone())).collect();
                    if let Some(strong) = control.upgrade() {
                        strong.wait_probe.send_modify(|(seq, keys)| {
                            *seq += 1;
                            *keys = snapshot;
                        });
                    }
                }
                if !watches.wait_for_change().await {
                    return;
                }
                let _ = watches.take_pending_changes();
            }
            let Some(strong) = control.upgrade() else { return };
            strong.sync().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use crate::api::{Broker, KiwoomEnvironment};
    use crate::bars::BarService;
    use crate::clock::Clock;
    use crate::config::{KiwoomCredentials, Secret};
    use crate::instance::InstanceLock;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::key_file::{FileBases, KeyFile, startup_keys};
    use crate::kiwoom::keys::{KeyRing, KeySetup, Lane, LaneFactory};
    use crate::kiwoom::link::Link;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::{FakeTransport, ok};
    use crate::kiwoom::stream::KiwoomStream;
    use crate::market::hub::MarketHub;
    use crate::market_source::active::{ActiveSource, ActiveStream};
    use crate::market_source::route::FeatureRoute;
    use crate::market_source::switch::SwitchParts;
    use crate::market_source::{KiwoomHandle, MarketSource};
    use crate::screener::Screener;
    use crate::screener::store::Store;
    use crate::symbols::SymbolDirectory;

    use super::*;

    fn credentials(key: &str) -> KiwoomCredentials {
        KiwoomCredentials { app_key: Secret::new(key.to_owned()), app_secret: Secret::new("secret".to_owned()) }
    }

    struct ControlRig {
        _dir: tempfile::TempDir,
        _lock: InstanceLock,
        control: Arc<MarketControl>,
        keys: Arc<KeyRing>,
        link: Link,
    }

    fn control_rig(
        reply: impl Fn(&crate::kiwoom::rest::testing::Sent) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> + Send + Sync + 'static,
    ) -> ControlRig {
        control_rig_with_follow(reply).0
    }

    fn control_rig_with_follow(
        reply: impl Fn(&crate::kiwoom::rest::testing::Sent) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> + Send + Sync + 'static,
    ) -> (ControlRig, JoinHandle<()>) {
        let dir = tempfile::tempdir().unwrap();
        let lock = InstanceLock::acquire(&dir.path().join("vally.lock")).unwrap();
        let clock = Clock::system();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, reply));
        let rest = KiwoomRest::build(Arc::new(fake.clone()), KiwoomAuth::keyless(None), clock.clone(), Duration::ZERO, KiwoomEnvironment::Real);
        let symbols = Arc::new(SymbolDirectory::default());
        let route = Arc::new(FeatureRoute::new(rest.clone(), clock.clone()));
        let source: Arc<dyn MarketSource> = rest.clone().into();
        let active_source = Arc::new(ActiveSource::new(source.clone()));
        let shared_source: Arc<dyn MarketSource> = active_source.clone();
        let bars = Arc::new(BarService::new(shared_source, symbols.clone(), clock.clone()));
        let screener_store = Store::pending_read_only(std::path::PathBuf::new(), 1);
        let screener = Arc::new(Screener::new(screener_store, KiwoomHandle::routed(route.clone()), bars.clone(), symbols.clone(), clock.clone()));
        let (stream, _desired) = KiwoomStream::detached();
        let account_feed = stream.account_feed();
        let (_tx, events) = tokio::sync::mpsc::channel(4);
        let (active_stream, merged_events, kiwoom_stream) = ActiveStream::new(Arc::new(stream), events, clock.clone());
        let active_stream = Arc::new(active_stream);
        let hub = MarketHub::spawn(bars.clone(), active_stream.clone(), merged_events, clock.clone());
        let link = Link::new(rest.clone(), symbols.clone(), screener, clock.clone(), false);
        let market_lane = Lane::market(rest, link.clone(), account_feed);
        let bases = FileBases { token: dir.path().join("state").join("kiwoom-token.json"), registered_ip: dir.path().join("keys").join("kiwoom-ip.json"), held: lock.held() };
        let key_file = KeyFile::new(dir.path().join("keys").join("kiwoom-key.json"), &lock);
        let startup = startup_keys(None, &key_file, KiwoomEnvironment::Real, &bases);
        let factory = LaneFactory {
            transport: Arc::new(fake),
            clock: clock.clone(),
            environment: KiwoomEnvironment::Real,
            spacing: Some(Duration::ZERO),
            ws_url: None,
            bases,
        };
        let keys = Arc::new(KeyRing::with_kis(KeySetup { store: key_file, keys: startup.keys, factory }, None, market_lane));
        route.bind(&keys);
        let generation = symbols.generation();
        let (control, follow) = MarketControl::start_with_follow(
            SwitchParts {
                keys: keys.clone(),
                kiwoom_source: source,
                kiwoom_stream,
                kiwoom_link: link.clone(),
                kis_feed: None,
                clock,
                active_source,
                active_stream,
                bars,
                hub,
                symbols,
                generation,
            },
            route,
        );
        (ControlRig { _dir: dir, _lock: lock, control, keys, link }, follow)
    }

    #[tokio::test]
    async fn save_market_credentials_syncs_and_publishes_market_source_status() {
        let rig = control_rig(|_| ok(serde_json::json!({"return_code": 0, "return_msg": "정상"}), None));
        let updates = rig.control.subscribe();
        assert_eq!(rig.control.snapshot().key_id, None);
        rig.control.save_market_credentials(credentials("APPKEY-1111")).await.unwrap();
        let status = rig.control.snapshot();
        assert_eq!(status.broker, Broker::Kiwoom);
        assert!(status.key_id.is_some());
        assert_eq!(status.alias.as_deref(), Some(MIGRATED_KEY_ALIAS));
        assert!(updates.has_changed().unwrap_or(false));
    }

    fn until_asleep(thread: &std::path::Path) {
        let limit = std::time::Instant::now() + Duration::from_secs(30);
        while !std::fs::read_to_string(thread.join("status")).unwrap().contains("State:\tS") {
            assert!(std::time::Instant::now() < limit, "앞선 publish가 잠금을 기다리지 않았다");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[tokio::test]
    async fn a_slower_publish_does_not_overwrite_a_newer_market_source_status() {
        let (rig, follow) = control_rig_with_follow(|_| ok(serde_json::json!({"return_code": 0, "return_msg": "정상"}), None));
        follow.abort();
        let _ = follow.await;
        let status = rig.control.subscribe();
        let held = status.borrow();
        let (started, thread_path) = std::sync::mpsc::channel();
        let older = std::thread::spawn({
            let control = rig.control.clone();
            move || {
                started.send(std::fs::read_link("/proc/thread-self").unwrap()).unwrap();
                control.publish();
            }
        });
        until_asleep(&std::path::Path::new("/proc").join(thread_path.recv().unwrap()));
        rig.keys.add_async(MIGRATED_KEY_ALIAS.to_owned(), credentials("APPKEY-1111")).await.unwrap();
        rig.control.switch.sync().await;
        drop(held);
        older.join().unwrap();

        assert!(rig.control.snapshot().key_id.is_some());
        assert_eq!(*status.borrow(), rig.control.snapshot());
    }

    #[tokio::test]
    async fn add_key_failing_with_8050_during_sync_still_spreads_ip_halt() {
        let rig = control_rig(|req| {
            if req.api_id.as_str() == "au10001" && req.body.contains("APPKEY-2") {
                return ok(serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}), None);
            }
            if req.api_id.as_str() == "au10001" {
                return ok(serde_json::json!({"return_code": 0, "token": "FAKE-TOKEN-1", "expires_dt": "20991231235959", "return_msg": "정상"}), None);
            }
            ok(serde_json::json!({"return_code": 0, "list": [], "return_msg": "정상"}), None)
        });

        rig.control.save_market_credentials(credentials("APPKEY-1")).await.unwrap();
        rig.link.connect(false).await;
        assert!(rig.link.is_connected());

        rig.control.delay_sync_after_reconcile(Duration::from_millis(100));
        let k2 = rig.control.add_key(Broker::Kiwoom, "둘째", credentials("APPKEY-2"), KisAccountSettings::default()).await.unwrap();
        let k2_link = match rig.keys.listed_key(&k2).unwrap().connection {
            Connection::Kiwoom { lane, .. } => lane.link,
            Connection::Kis(_) => unreachable!(),
        };
        assert!(matches!(k2_link.settled().await, LinkState::Failed(_)));

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if rig.keys.ip_halt_since().is_some() && matches!(rig.link.state(), LinkState::Failed(_)) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("k2 8050 transition during sync must still spread ip_halt to k1");
    }

    #[tokio::test]
    async fn follow_watches_keeps_running_when_key_link_closes_and_stops_when_control_channel_closes() {
        let (_key_tx, key_changes) = watch::channel(0_u64);
        let (source_tx, source_changes) = watch::channel(MarketSourceState {
            broker: Broker::Kiwoom,
            key_id: None,
            alias: None,
            link_state: LinkState::Disconnected,
            features: crate::market_source::MarketFeatures::NONE,
            switches: 0,
        });
        let (_kiwoom_tx, kiwoom_link) = watch::channel(LinkState::Disconnected);
        let (k2_tx, k2_rx) = watch::channel(LinkState::Disconnected);
        let mut key_links = HashMap::new();
        let k2 = KeyId::numbered(2);
        key_links.insert(k2.clone(), k2_rx);
        let mut watches = FollowWatches { key_changes, source_changes, kiwoom_link, key_links };

        drop(k2_tx);
        assert!(tokio::time::timeout(Duration::from_secs(1), watches.wait_for_change()).await.unwrap());

        watches.key_links.remove(&k2);
        drop(source_tx);
        assert!(!tokio::time::timeout(Duration::from_secs(1), watches.wait_for_change()).await.unwrap());
    }

    #[tokio::test]
    async fn run_follow_keeps_running_after_key_link_channel_closes_and_recreates() {
        let (rig, mut follow_handle) = control_rig_with_follow(move |req| {
            if req.api_id.as_str() == "au10001" && req.body.contains("APPKEY-3") {
                return ok(serde_json::json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}), None);
            }
            if req.api_id.as_str() == "au10001" {
                return ok(serde_json::json!({"return_code": 0, "token": "FAKE-TOKEN-1", "expires_dt": "20991231235959", "return_msg": "정상"}), None);
            }
            ok(serde_json::json!({"return_code": 0, "list": [], "return_msg": "정상"}), None)
        });

        rig.control.save_market_credentials(credentials("APPKEY-1")).await.unwrap();
        assert_eq!(rig.link.connect(false).await, LinkState::Connected);

        let k2 = rig.control.add_key(Broker::Kiwoom, "둘째", credentials("APPKEY-2"), KisAccountSettings::default()).await.unwrap();
        let k2_old = match rig.keys.listed_key(&k2).unwrap().connection {
            Connection::Kiwoom { lane, .. } => lane.link,
            Connection::Kis(_) => unreachable!(),
        };
        assert_eq!(k2_old.connect(false).await, LinkState::Connected);
        let mut closed_probe = k2_old.subscribe();
        closed_probe.borrow_and_update();
        drop(k2_old);

        let mut wait_probe = rig.control.wait_probe.subscribe();
        tokio::time::timeout(
            Duration::from_secs(2),
            wait_probe.wait_for(|(_, entries)| entries.iter().any(|(id, state)| id == &k2 && *state == LinkState::Connected)),
        )
        .await
        .expect("run_follow must enter wait_for_change with k2 connected")
        .unwrap();
        let seq_before = wait_probe.borrow().0;

        let k2_new = rig.keys.replace_account_lane_for_test(&k2).unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(1), closed_probe.changed()).await.unwrap().is_err());

        tokio::select! {
            result = &mut follow_handle => panic!("run_follow exited when a key_links channel closed: {result:?}"),
            waited = tokio::time::timeout(Duration::from_secs(2), wait_probe.wait_for(|(seq, entries)| *seq > seq_before && entries.iter().any(|(id, _)| id == &k2))) => {
                waited.expect("run_follow must resubscribe and continue waiting after key_links closes").unwrap();
            }
        }

        let seq_after_resubscribe = wait_probe.borrow().0;
        assert_eq!(k2_new.connect(false).await, LinkState::Connected);
        tokio::time::timeout(
            Duration::from_secs(2),
            wait_probe.wait_for(|(seq, entries)| *seq > seq_after_resubscribe && entries.iter().any(|(id, state)| id == &k2 && *state == LinkState::Connected)),
        )
        .await
        .expect("run_follow must observe state changes on recreated key_links channel")
        .unwrap();

        let k3 = rig.control.add_key(Broker::Kiwoom, "셋째", credentials("APPKEY-3"), KisAccountSettings::default()).await.unwrap();
        let k3_link = match rig.keys.listed_key(&k3).unwrap().connection {
            Connection::Kiwoom { lane, .. } => lane.link,
            Connection::Kis(_) => unreachable!(),
        };
        assert!(matches!(k3_link.settled().await, LinkState::Failed(_)));

        let spread = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if rig.keys.ip_halt_since().is_some() && matches!(rig.link.state(), LinkState::Failed(_)) {
                    return;
                }
                if follow_handle.is_finished() {
                    panic!("run_follow exited unexpectedly while handling new key_links channel");
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });
        spread.await.expect("run_follow must remain alive and spread 8050 from newly created key_links channel");
        assert!(!follow_handle.is_finished());
        follow_handle.abort();
    }
}
