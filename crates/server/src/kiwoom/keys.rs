use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::auth::{Halt, KiwoomAuth, PendingClearCredentials, PreparedRebind};
use super::error::{CodeKey, Failure};
use super::key_file::{FileBases, KEY_LIMIT, derived_paths, KeyFile, KeyId, KeyList, KeyOrigin, KeyPaths, StartupKey, StoredKey, checked_alias, kiwoom_lane_key, kis_token_path, paths_for_key, registered_ip_file};
use crate::key_owner_client::{KeyOwnerClient, KeyOwnerEvent, broker_key_fingerprint, contract_broker};
use crate::kis::auth::KisAuth;
use crate::kis::link::{KisLane, KisLink};
use crate::kis::rest::KisRest;
use crate::kis::transport::Transport as KisTransport;
use super::link::Link;
use super::private_file::FileError;
use super::rest::KiwoomRest;
use super::stream::{AccountFeed, KiwoomStream};
use super::token_file::{Saved, TokenFile};
use super::transport::Transport;
use crate::api::{Broker, KiwoomEnvironment, RegisteredIp};
use crate::clock::Clock;
use crate::config::{KisCredentials, KiwoomCredentials, Secret};
use crate::trading::KisAccountSettings;

static NEXT_SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub(super) fn next_serial() -> u64 {
    NEXT_SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

struct LaneTasks {
    _stream: KiwoomStream,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for LaneTasks {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

#[derive(Clone)]
pub struct Lane {
    pub rest: KiwoomRest,
    pub link: Link,
    pub account: AccountFeed,
    _owned: Option<Arc<LaneTasks>>,
}

impl Lane {
    pub fn market(rest: KiwoomRest, link: Link, account: AccountFeed) -> Lane {
        Lane { rest, link, account, _owned: None }
    }
}

pub struct LaneFactory {
    pub transport: Arc<dyn Transport>,
    pub clock: Clock,
    pub environment: KiwoomEnvironment,
    pub spacing: Option<Duration>,
    pub ws_url: Option<String>,
    pub bases: FileBases,
}

impl LaneFactory {
    pub fn token_file(&self, paths: &KeyPaths) -> TokenFile {
        TokenFile::held(paths.token.clone(), self.bases.held).with_environment(self.environment)
    }

    pub(super) fn paths_for(&self, credentials: &KiwoomCredentials, base_taken: bool, listed: &[KiwoomCredentials]) -> KeyPaths {
        paths_for_key(&self.bases, self.environment, credentials, base_taken, listed)
    }

    pub(super) fn account_lane(&self, paths: &KeyPaths, credentials: &KiwoomCredentials) -> Lane {
        let auth = KiwoomAuth::new(credentials.app_key.clone(), credentials.app_secret.clone(), Some(self.token_file(paths)));
        let rest = match self.spacing {
            None => KiwoomRest::for_environment(self.transport.clone(), auth, self.clock.clone(), self.environment),
            Some(spacing) => KiwoomRest::build(self.transport.clone(), auth, self.clock.clone(), spacing, self.environment),
        };
        rest.set_access(super::rest::Access::Closed);
        let link = Link::account_only(rest.clone(), self.clock.clone());
        let mut tasks = Vec::new();
        let stream = match &self.ws_url {
            Some(url) => {
                let (stream, mut events) = KiwoomStream::spawn(url.clone(), rest.clone(), self.clock.clone());
                tasks.push(tokio::spawn(async move { while events.recv().await.is_some() {} }));
                stream
            }
            None => KiwoomStream::detached().0,
        };
        Lane { rest, link, account: stream.account_feed(), _owned: Some(Arc::new(LaneTasks { _stream: stream, tasks })) }
    }
}

#[derive(Clone)]
pub struct KisFactory {
    pub transport: Arc<dyn KisTransport>,
    pub clock: Clock,
    pub token_base: PathBuf,
    pub feed: Option<crate::kis::feed::KisFeedParts>,
}

impl KisFactory {
    pub(super) fn lane(&self, token_path: PathBuf, credentials: &KiwoomCredentials) -> KisLane {
        let kis_credentials = KisCredentials { app_key: credentials.app_key.clone(), app_secret: credentials.app_secret.clone() };
        let auth = KisAuth::new(kis_credentials, token_path, self.transport.clone(), self.clock.clone());
        KisLink::lane_with_notices(KisRest::new(self.transport.clone(), auth), self.clock.clone(), self.feed.as_ref().map(|feed| feed.connect.clone()))
    }
}

pub struct KeySetup {
    pub store: KeyFile,
    pub keys: Vec<StartupKey>,
    pub factory: LaneFactory,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyBlock {
    TokenRejected,
    IpNotRegistered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyUnusable {
    Disabled,
    Blocked(KeyBlock),
    IpHalt,
}

#[derive(Debug)]
pub enum KeyError {
    Limit,
    DuplicateAppKey,
    DuplicateAccount,
    AccountRequired,
    NotKis,
    Alias(&'static str),
    Unknown,
    EnvReadOnly,
    NoStore,
    File(FileError),
}

impl fmt::Display for KeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeyError::Limit => write!(f, "키는 {KEY_LIMIT}개까지 등록할 수 있습니다"),
            KeyError::DuplicateAppKey => f.write_str("이미 등록한 앱키입니다"),
            KeyError::DuplicateAccount => f.write_str("같은 계좌번호의 한투 키가 이미 있습니다"),
            KeyError::AccountRequired => f.write_str("한투 키는 계좌번호를 넣어야 더할 수 있습니다"),
            KeyError::NotKis => f.write_str("계좌번호와 HTS ID는 한투 키에만 넣습니다"),
            KeyError::Alias(reason) => f.write_str(reason),
            KeyError::Unknown => f.write_str("그 키가 없습니다"),
            KeyError::EnvReadOnly => f.write_str(".env에서 읽은 키라 화면에서 바꿀 수 없습니다"),
            KeyError::NoStore => f.write_str("키 파일 위치가 정해지지 않았습니다"),
            KeyError::File(e) => write!(f, "키 파일에 쓰지 못했습니다: {e}"),
        }
    }
}

#[derive(Clone)]
pub(super) enum EntryLane {
    Kiwoom(Lane),
    Kis(KisLane),
}

impl EntryLane {
    pub(super) fn disconnect(&self) {
        match self {
            EntryLane::Kiwoom(lane) => lane.link.disconnect(),
            EntryLane::Kis(lane) => lane.link.disconnect(),
        }
    }

    pub(super) fn connect_at_start(&self) {
        match self {
            EntryLane::Kiwoom(lane) => lane.link.connect_at_start(),
            EntryLane::Kis(lane) => lane.link.connect_at_start(),
        }
    }
}

pub(super) struct Entry {
    pub(super) serial: u64,
    pub(super) id: KeyId,
    pub(super) alias: String,
    pub(super) origin: KeyOrigin,
    pub(super) broker: Broker,
    pub(super) credentials: KiwoomCredentials,
    pub(super) paths: KeyPaths,
    pub(super) lane: EntryLane,
    pub(super) registered_ip: Option<RegisteredIp>,
    pub(super) account: KisAccountSettings,
    pub(super) disabled: bool,
}

impl Entry {
    pub(super) fn stored(&self) -> StoredKey {
        StoredKey { id: self.id.clone(), alias: self.alias.clone(), broker: self.broker, credentials: self.credentials.clone(), account: self.account.clone(), disabled: self.disabled }
    }

    pub(super) fn halt(&self) -> Option<Halt> {
        self.kiwoom_lane().and_then(|lane| lane.rest.auth().halted())
    }

    pub(super) fn block(&self) -> Option<KeyBlock> {
        let halt = self.halt()?;
        if halt.is_8050() {
            Some(KeyBlock::IpNotRegistered)
        } else {
            halt.is_token_rejected().then_some(KeyBlock::TokenRejected)
        }
    }

    pub(super) fn usable(&self) -> bool {
        !self.disabled && self.halt().is_none()
    }

    pub(super) fn kiwoom_lane(&self) -> Option<&Lane> {
        match &self.lane {
            EntryLane::Kiwoom(lane) => Some(lane),
            EntryLane::Kis(_) => None,
        }
    }
}

pub(super) struct Inner {
    pub(super) entries: Vec<Entry>,
    pub(super) market: Option<KeyId>,
    pub(super) market_lane_holder: Option<KeyId>,
    pub(super) idle_registered_ip: Option<RegisteredIp>,
    pub(super) ip_halt: Option<i64>,
    pub(super) ip_spread: Vec<KeyId>,
}

pub(super) struct Desired {
    pub(super) market: Option<KeyId>,
    pub(super) holder: Option<usize>,
}

impl Inner {
    pub(super) fn file_list(&self) -> KeyList {
        KeyList {
            keys: self.entries.iter().filter(|entry| entry.origin == KeyOrigin::File).map(Entry::stored).collect(),
            disabled_env: self.entries.iter().filter(|entry| entry.origin == KeyOrigin::Env && entry.disabled).map(|entry| entry.id.clone()).collect(),
        }
    }

    pub(super) fn desired(&self, removing: Option<&KeyId>) -> Desired {
        let alive = |entry: &Entry| Some(&entry.id) != removing;
        let usable_kiwoom = self.entries.iter().position(|entry| alive(entry) && entry.broker == Broker::Kiwoom && entry.usable());
        let current_holder = self.market_lane_holder.as_ref().and_then(|holder| self.entries.iter().position(|entry| entry.id == *holder)).filter(|&at| alive(&self.entries[at]) && !self.entries[at].disabled);
        let enabled_kiwoom = || self.entries.iter().position(|entry| alive(entry) && entry.broker == Broker::Kiwoom && !entry.disabled);
        let holder = usable_kiwoom.or(current_holder).or_else(enabled_kiwoom);
        let usable_kis = || self.entries.iter().find(|entry| alive(entry) && entry.broker == Broker::Kis && entry.usable());
        let market = usable_kiwoom
            .map(|at| self.entries[at].id.clone())
            .or_else(|| usable_kis().map(|entry| entry.id.clone()))
            .or_else(|| holder.map(|at| self.entries[at].id.clone()));
        Desired { market, holder }
    }

    pub(super) fn position(&self, id: &KeyId) -> Result<usize, KeyError> {
        self.entries.iter().position(|entry| entry.id == *id).ok_or(KeyError::Unknown)
    }

    pub(super) fn file_position(&self, id: &KeyId) -> Result<usize, KeyError> {
        let at = self.position(id)?;
        if self.entries[at].origin == KeyOrigin::Env { Err(KeyError::EnvReadOnly) } else { Ok(at) }
    }

    pub(super) fn has_app_key(&self, broker: Broker, app_key: &str, except: Option<&KeyId>) -> bool {
        self.entries.iter().any(|entry| entry.broker == broker && Some(&entry.id) != except && entry.credentials.app_key.expose() == app_key)
    }

    pub(super) fn has_account(&self, account: &KisAccountSettings, except: Option<&KeyId>) -> bool {
        let Some(number) = account.number.as_ref() else { return false };
        self.entries.iter().any(|entry| entry.broker == Broker::Kis && Some(&entry.id) != except && entry.account.number.as_ref() == Some(number))
    }

    pub(super) fn count(&self, broker: Broker) -> usize {
        self.entries.iter().filter(|entry| entry.broker == broker).count()
    }

    pub(super) fn source_is_kiwoom(&self) -> bool {
        self.market.as_ref().and_then(|market| self.entries.iter().find(|entry| entry.id == *market)).is_none_or(|entry| entry.broker == Broker::Kiwoom)
    }
}

#[derive(Clone)]
pub struct KeyView {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub broker: Broker,
    pub market: bool,
    pub app_key_tail: Option<String>,
    pub lane: Lane,
    pub registered_ip: Option<RegisteredIp>,
}

#[derive(Clone)]
pub enum Connection {
    Kiwoom { lane: Lane, registered_ip: Option<RegisteredIp> },
    Kis(KisLane),
}

#[derive(Clone)]
pub struct ListedKey {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub broker: Broker,
    pub market: bool,
    pub disabled: bool,
    pub block: Option<KeyBlock>,
    pub app_key_tail: Option<String>,
    pub connection: Connection,
    pub account: KisAccountSettings,
}

#[derive(Clone)]
pub struct KisAccountView {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub lane: KisLane,
    pub account: KisAccountSettings,
}

pub struct ConnectedLanes {
    pub kiwoom: Option<KiwoomRest>,
    pub kis: Option<KisLane>,
}

pub struct KeyRing {
    inner: Mutex<Inner>,
    mutation_lock: Mutex<()>,
    changes: watch::Sender<u64>,
    store: Option<KeyFile>,
    factory: Option<LaneFactory>,
    kis: Option<KisFactory>,
    market_lane: Lane,
    key_owner: Arc<OnceLock<Arc<KeyOwnerClient>>>,
}

fn app_key_tail(app_key: &str) -> Option<String> {
    (app_key.chars().count() >= 8).then(|| app_key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect())
}

pub(super) fn identity_parts(factory: &LaneFactory, credentials: &KiwoomCredentials, paths: &KeyPaths) -> Option<(Secret<String>, Secret<String>, Option<TokenFile>)> {
    Some((credentials.app_key.clone(), credentials.app_secret.clone(), Some(factory.token_file(paths))))
}

pub(super) enum PreparedHandover {
    None,
    Swap { from: usize, to: usize, for_from_lane: Box<PreparedRebind>, for_to_lane: Box<PreparedRebind> },
    Take { to: usize, prepared: Box<PreparedRebind> },
    Clear { keep_files: bool },
}

impl KeyRing {
    pub fn unconfigured(market_lane: Lane) -> KeyRing {
        KeyRing { inner: Mutex::new(Inner { entries: Vec::new(), market: None, market_lane_holder: None, idle_registered_ip: None, ip_halt: None, ip_spread: Vec::new() }), mutation_lock: Mutex::new(()), changes: watch::channel(0).0, store: None, factory: None, kis: None, market_lane, key_owner: Arc::default() }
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
        let ring = KeyRing { inner: Mutex::new(Inner { entries, market: None, market_lane_holder: kiwoom_holder, idle_registered_ip, ip_halt: None, ip_spread: Vec::new() }), mutation_lock: Mutex::new(()), changes: watch::channel(0).0, store: Some(store), factory: Some(factory), kis, market_lane, key_owner: Arc::default() };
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

    fn kiwoom_view(inner: &Inner, entry: &Entry) -> Option<KeyView> {
        if entry.disabled {
            return None;
        }
        Some(KeyView {
            serial: entry.serial,
            id: entry.id.clone(),
            alias: entry.alias.clone(),
            origin: entry.origin,
            broker: entry.broker,
            market: inner.market_lane_holder.as_ref() == Some(&entry.id),
            app_key_tail: app_key_tail(entry.credentials.app_key.expose()),
            lane: entry.kiwoom_lane()?.clone(),
            registered_ip: entry.registered_ip.clone(),
        })
    }

    fn listed(inner: &Inner, entry: &Entry) -> ListedKey {
        let connection = match &entry.lane {
            EntryLane::Kiwoom(lane) => Connection::Kiwoom { lane: lane.clone(), registered_ip: entry.registered_ip.clone() },
            EntryLane::Kis(lane) => Connection::Kis(lane.clone()),
        };
        ListedKey {
            serial: entry.serial,
            id: entry.id.clone(),
            alias: entry.alias.clone(),
            origin: entry.origin,
            broker: entry.broker,
            market: inner.market.as_ref() == Some(&entry.id),
            disabled: entry.disabled,
            block: entry.block(),
            app_key_tail: app_key_tail(entry.credentials.app_key.expose()),
            connection,
            account: entry.account.clone(),
        }
    }

    fn kis_view(entry: &Entry) -> Option<KisAccountView> {
        if entry.disabled {
            return None;
        }
        let EntryLane::Kis(lane) = &entry.lane else { return None };
        Some(KisAccountView { serial: entry.serial, id: entry.id.clone(), alias: entry.alias.clone(), origin: entry.origin, lane: lane.clone(), account: entry.account.clone() })
    }

    pub fn key_ids(&self) -> Vec<KeyId> {
        self.lock().entries.iter().map(|entry| entry.id.clone()).collect()
    }

    pub fn kis_views(&self) -> Vec<KisAccountView> {
        self.lock().entries.iter().filter_map(Self::kis_view).collect()
    }

    pub fn kis_view_of(&self, id: &KeyId) -> Option<KisAccountView> {
        self.lock().entries.iter().find(|entry| entry.id == *id).and_then(Self::kis_view)
    }

    pub fn views(&self) -> Vec<KeyView> {
        let inner = self.lock();
        inner.entries.iter().filter_map(|entry| Self::kiwoom_view(&inner, entry)).collect()
    }

    pub fn view_of(&self, id: &KeyId) -> Option<KeyView> {
        let inner = self.lock();
        inner.entries.iter().find(|entry| entry.id == *id).and_then(|entry| Self::kiwoom_view(&inner, entry))
    }

    pub fn market(&self) -> Option<KeyView> {
        let inner = self.lock();
        let holder = inner.market_lane_holder.as_ref()?;
        inner.entries.iter().find(|entry| entry.id == *holder).and_then(|entry| Self::kiwoom_view(&inner, entry))
    }

    pub fn market_origin(&self) -> Option<KeyOrigin> {
        self.market().map(|view| view.origin)
    }

    pub fn listing(&self) -> Vec<ListedKey> {
        let inner = self.lock();
        inner.entries.iter().map(|entry| Self::listed(&inner, entry)).collect()
    }

    pub fn connected_lanes(&self) -> ConnectedLanes {
        let inner = self.lock();
        let mut connected = ConnectedLanes { kiwoom: None, kis: None };
        for entry in inner.entries.iter().filter(|entry| !entry.disabled) {
            match &entry.lane {
                EntryLane::Kiwoom(lane) if connected.kiwoom.is_none() && lane.rest.access() == super::rest::Access::Open => connected.kiwoom = Some(lane.rest.clone()),
                EntryLane::Kis(lane) if connected.kis.is_none() && lane.link.is_connected() => connected.kis = Some(lane.clone()),
                _ => {}
            }
        }
        connected
    }

    pub fn listed_key(&self, id: &KeyId) -> Option<ListedKey> {
        let inner = self.lock();
        inner.entries.iter().find(|entry| entry.id == *id).map(|entry| Self::listed(&inner, entry))
    }

    pub fn source_key(&self) -> Option<ListedKey> {
        let inner = self.lock();
        let source = inner.market.as_ref()?;
        inner.entries.iter().find(|entry| entry.id == *source).map(|entry| Self::listed(&inner, entry))
    }

    pub fn registered_ip(&self) -> Option<RegisteredIp> {
        let inner = self.lock();
        match inner.market_lane_holder.as_ref() {
            Some(holder) => inner.entries.iter().find(|entry| entry.id == *holder).and_then(|entry| entry.registered_ip.clone()),
            None => inner.idle_registered_ip.clone(),
        }
    }

    pub fn record_registered_ip(&self, registered: RegisteredIp) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        let path = {
            let inner = self.lock();
            inner.market_lane_holder.as_ref().and_then(|holder| inner.entries.iter().find(|entry| entry.id == *holder)).map_or_else(|| factory.bases.registered_ip.clone(), |entry| entry.paths.registered_ip.clone())
        };
        registered_ip_file(path).save(&registered).map_err(KeyError::File)?;
        let mut inner = self.lock();
        match inner.market_lane_holder.clone() {
            Some(holder) => {
                if let Some(entry) = inner.entries.iter_mut().find(|entry| entry.id == holder) {
                    entry.registered_ip = Some(registered);
                }
            }
            None => inner.idle_registered_ip = Some(registered),
        }
        Ok(())
    }

    pub async fn record_registered_ip_async(self: &Arc<Self>, registered: RegisteredIp) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.record_registered_ip(registered)).await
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

    fn persist_list(&self, list: &KeyList) -> Result<(), KeyError> {
        let store = self.store.as_ref().ok_or(KeyError::NoStore)?;
        let written = if list.is_empty() { store.remove() } else { store.save(list) };
        written.map_err(KeyError::File)
    }

    pub fn add(&self, alias: &str, credentials: KiwoomCredentials) -> Result<KeyId, KeyError> {
        self.add_for(Broker::Kiwoom, alias, credentials, KisAccountSettings::default())
    }

    pub async fn add_async(self: &Arc<Self>, alias: String, credentials: KiwoomCredentials) -> Result<KeyId, KeyError> {
        self.run_mutation(move |ring| ring.add(&alias, credentials)).await
    }

    pub fn add_for(&self, broker: Broker, alias: &str, credentials: KiwoomCredentials, account: KisAccountSettings) -> Result<KeyId, KeyError> {
        let alias = checked_alias(alias).map_err(KeyError::Alias)?;
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        match broker {
            Broker::Kiwoom if account != KisAccountSettings::default() => return Err(KeyError::NotKis),
            Broker::Kis if account.number.is_none() => return Err(KeyError::AccountRequired),
            _ => {}
        }
        let kis = match broker {
            Broker::Kiwoom => None,
            Broker::Kis => Some(self.kis.as_ref().ok_or(KeyError::NoStore)?),
        };
        let _mutate = self.lock_mutation();
        let (id, proposed, kiwoom_plan) = {
            let inner = self.lock();
            if inner.has_app_key(broker, credentials.app_key.expose(), None) {
                return Err(KeyError::DuplicateAppKey);
            }
            if inner.has_account(&account, None) {
                return Err(KeyError::DuplicateAccount);
            }
            if inner.count(broker) >= KEY_LIMIT {
                return Err(KeyError::Limit);
            }
            let mut proposed = inner.file_list();
            let id = proposed.next_id();
            proposed.keys.push(StoredKey { id: id.clone(), alias: alias.clone(), broker, credentials: credentials.clone(), account: account.clone(), disabled: false });
            let kiwoom_plan = if broker == Broker::Kiwoom {
                let listed: Vec<KiwoomCredentials> = inner.entries.iter().filter(|entry| entry.broker == Broker::Kiwoom).map(|entry| entry.credentials.clone()).chain([credentials.clone()]).collect();
                let base_taken = inner.entries.iter().any(|entry| entry.broker == Broker::Kiwoom && entry.paths.token == factory.bases.token);
                let paths = factory.paths_for(&credentials, base_taken, &listed);
                Some((paths, inner.market_lane_holder.is_none()))
            } else {
                None
            };
            (id, proposed, kiwoom_plan)
        };
        self.persist_list(&proposed)?;
        let (entry, prepared_rebind) = match (kis, kiwoom_plan) {
            (Some(kis), _) => {
                let paths = KeyPaths { token: kis_token_path(&kis.token_base, &credentials), registered_ip: derived_paths(&factory.bases, &credentials).registered_ip };
                let lane = kis.lane(paths.token.clone(), &credentials);
                (Entry { serial: next_serial(), id: id.clone(), alias, origin: KeyOrigin::File, broker, credentials, paths, lane: EntryLane::Kis(lane), registered_ip: None, account, disabled: false }, None)
            }
            (None, Some((paths, takes_market_lane))) => {
                let registered_ip = registered_ip_file(paths.registered_ip.clone()).load().ok().flatten();
                let (lane, prepared_rebind) = if takes_market_lane {
                    let prepared = KiwoomAuth::prepare_rebind(identity_parts(factory, &credentials, &paths));
                    (self.market_lane.clone(), Some(prepared))
                } else {
                    (factory.account_lane(&paths, &credentials), None)
                };
                (Entry { serial: next_serial(), id: id.clone(), alias, origin: KeyOrigin::File, broker, credentials, paths, lane: EntryLane::Kiwoom(lane), registered_ip, account, disabled: false }, prepared_rebind)
            }
            (None, None) => unreachable!("broker가 Kiwoom이면 kiwoom_plan이 항상 Some이다"),
        };
        let lane_to_connect = entry.lane.clone();
        {
            let mut inner = self.lock();
            if let Some(prepared) = prepared_rebind {
                inner.market_lane_holder = Some(id.clone());
                inner.idle_registered_ip = None;
                self.market_lane.link.apply_rebind(prepared, false);
            }
            inner.entries.push(entry);
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        match &lane_to_connect {
            EntryLane::Kiwoom(lane) => lane.link.connect_in_background(),
            EntryLane::Kis(lane) => lane.link.connect_in_background(),
        }
        self.announce_change();
        Ok(id)
    }

    pub async fn add_for_async(self: &Arc<Self>, broker: Broker, alias: String, credentials: KiwoomCredentials, account: KisAccountSettings) -> Result<KeyId, KeyError> {
        self.run_mutation(move |ring| ring.add_for(broker, &alias, credentials, account)).await
    }

    pub fn rename(&self, id: &KeyId, alias: &str) -> Result<(), KeyError> {
        let alias = checked_alias(alias).map_err(KeyError::Alias)?;
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.alias.clone_from(&alias);
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].alias = alias;
        Ok(())
    }

    pub async fn rename_async(self: &Arc<Self>, id: KeyId, alias: String) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.rename(&id, &alias)).await
    }

    fn kis_account_problem(inner: &Inner, id: &KeyId, account: &KisAccountSettings) -> Result<usize, KeyError> {
        let at = inner.file_position(id)?;
        if inner.entries[at].broker != Broker::Kis {
            return Err(KeyError::NotKis);
        }
        if account.number.is_none() {
            return Err(KeyError::AccountRequired);
        }
        if inner.has_account(account, Some(id)) {
            return Err(KeyError::DuplicateAccount);
        }
        Ok(at)
    }

    pub fn check_kis_account(&self, id: &KeyId, account: &KisAccountSettings) -> Result<(), KeyError> {
        Self::kis_account_problem(&self.lock(), id, account).map(drop)
    }

    pub fn set_kis_account(&self, id: &KeyId, account: KisAccountSettings) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = Self::kis_account_problem(&inner, id, &account)?;
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.account = account.clone();
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].account = account;
        self.announce_change();
        Ok(())
    }

    pub async fn set_kis_account_async(self: &Arc<Self>, id: KeyId, account: KisAccountSettings) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.set_kis_account(&id, account)).await
    }

    pub fn replace_credentials(&self, id: &KeyId, credentials: KiwoomCredentials) -> Result<(), KeyError> {
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        let _mutate = self.lock_mutation();
        let (at, kis, old_paths, proposed, disabled) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let broker = inner.entries[at].broker;
            if inner.has_app_key(broker, credentials.app_key.expose(), Some(id)) {
                return Err(KeyError::DuplicateAppKey);
            }
            let kis = match broker {
                Broker::Kiwoom => None,
                Broker::Kis => Some(self.kis.as_ref().ok_or(KeyError::NoStore)?),
            };
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.credentials = credentials.clone();
            }
            (at, kis, inner.entries[at].paths.clone(), proposed, inner.entries[at].disabled)
        };
        self.persist_list(&proposed)?;
        if let Some(kis) = kis {
            let new_token = kis_token_path(&kis.token_base, &credentials);
            let lane = kis.lane(new_token.clone(), &credentials);
            let old_lane = {
                let mut inner = self.lock();
                let entry = &mut inner.entries[at];
                entry.paths.token = new_token.clone();
                entry.credentials = credentials;
                std::mem::replace(&mut entry.lane, EntryLane::Kis(lane.clone()))
            };
            old_lane.disconnect();
            if !disabled {
                lane.link.connect_in_background();
            }
            if old_paths.token != new_token {
                drop(std::fs::remove_file(old_paths.token));
            }
            self.announce_change();
            return Ok(());
        }
        let owns_base = old_paths.token == factory.bases.token;
        let new_paths = if owns_base { old_paths.clone() } else { derived_paths(&factory.bases, &credentials) };
        if let Some(lane) = self.lock().entries[at].kiwoom_lane().cloned() {
            lane.link.disconnect();
            lane.rest.auth().flush_records_blocking();
        }
        if old_paths.token != new_paths.token && old_paths.token.exists() {
            Self::move_token_file(factory, &old_paths, &new_paths);
        }
        if old_paths.registered_ip != new_paths.registered_ip && old_paths.registered_ip.exists() && !new_paths.registered_ip.exists() && let Err(e) = std::fs::rename(&old_paths.registered_ip, &new_paths.registered_ip) {
            tracing::warn!(error = %e, "키를 바꾸면서 등록 IP 기록을 새 이름으로 옮기지 못했습니다");
        }
        let prepared = KiwoomAuth::prepare_rebind(identity_parts(factory, &credentials, &new_paths));
        let kiwoom_lane = {
            let mut inner = self.lock();
            let entry = &mut inner.entries[at];
            entry.credentials = credentials;
            entry.paths = new_paths;
            let lane = entry.kiwoom_lane().cloned();
            if let Some(lane) = &lane {
                let _ = lane.link.apply_rebind(prepared, true);
            }
            lane
        };
        if let Some(lane) = kiwoom_lane {
            lane.link.record_key_in_token_file();
            if !disabled {
                lane.link.connect_in_background();
            }
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        self.announce_change();
        Ok(())
    }

    pub async fn replace_credentials_async(self: &Arc<Self>, id: KeyId, credentials: KiwoomCredentials) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.replace_credentials(&id, credentials)).await
    }

    fn move_token_file(factory: &LaneFactory, from: &KeyPaths, to: &KeyPaths) {
        let (source, target) = (factory.token_file(from), factory.token_file(to));
        let merged = match (source.load(), target.load()) {
            (Ok(Some(source)), Ok(Some(target))) => Saved {
                credential: target.credential,
                token: target.token,
                last_request_at: source.last_request_at.max(target.last_request_at),
                disconnected: None,
                auth_block: source.auth_block.or(target.auth_block),
            },
            (Ok(Some(source)), Ok(None)) => source,
            (Ok(None), _) => return,
            (Err(e), _) | (_, Err(e)) => {
                tracing::warn!(error = %e, "키를 바꾸면서 토큰 파일을 새 이름으로 옮기지 못했습니다");
                return;
            }
        };
        match target.save(&merged) {
            Ok(()) => drop(std::fs::remove_file(&from.token)),
            Err(e) => tracing::warn!(error = %e, "키를 바꾸면서 토큰 파일을 새 이름으로 옮기지 못했습니다"),
        }
    }

    pub fn remove(&self, id: &KeyId) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, was_lane_holder, next, handover_plan, proposed) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let was_lane_holder = inner.market_lane_holder.as_ref() == Some(id);
            let mut proposed = inner.file_list();
            proposed.keys.retain(|key| key.id != *id);
            let next = inner.desired(Some(id));
            let handover_plan = self.plan_handover(&inner, next.holder, Some(id));
            (at, was_lane_holder, next, handover_plan, proposed)
        };
        self.persist_list(&proposed)?;
        let prepared = self.prepare_handover(handover_plan);
        let next_holder_is_none = next.holder.is_none();
        let (moved, removed, pending_clear) = {
            let mut inner = self.lock();
            inner.market = next.market;
            let (moved, pending_clear) = self.apply_handover(&mut inner, prepared);
            let removed = inner.entries.remove(at);
            self.apply_market_duty(&inner);
            (moved, removed, pending_clear)
        };
        if let Some(pending) = pending_clear {
            self.market_lane.link.finish_clear_key(pending);
        }
        if !(was_lane_holder && next_holder_is_none) {
            removed.lane.disconnect();
        }
        self.release_owner_if_installed(removed.broker, removed.credentials.app_key.expose());
        if moved {
            self.market_lane.link.connect_at_start();
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        self.announce_change();
        Ok(())
    }

    pub async fn remove_async(self: &Arc<Self>, id: KeyId) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.remove(&id)).await
    }

    pub fn reset_file(&self) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        self.store.as_ref().ok_or(KeyError::NoStore)?.remove().map_err(KeyError::File)
    }

    pub async fn reset_file_async(self: &Arc<Self>) -> Result<(), KeyError> {
        self.run_mutation(Self::reset_file).await
    }

    pub fn set_disabled(&self, id: &KeyId, disabled: bool) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = inner.position(id)?;
            if inner.entries[at].disabled == disabled {
                return Ok(());
            }
            let mut proposed = inner.file_list();
            match inner.entries[at].origin {
                KeyOrigin::File => {
                    if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                        key.disabled = disabled;
                    }
                }
                KeyOrigin::Env => {
                    proposed.disabled_env.retain(|env| env != id);
                    if disabled {
                        proposed.disabled_env.push(id.clone());
                    }
                }
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].disabled = disabled;
        self.apply_ip_halt();
        self.settle_market_lane(true);
        let (lane, broker, app_key) = {
            let inner = self.lock();
            let entry = &inner.entries[at];
            (entry.lane.clone(), entry.broker, entry.credentials.app_key.expose().clone())
        };
        if disabled {
            lane.disconnect();
            self.release_owner_if_installed(broker, &app_key);
        } else {
            lane.connect_at_start();
        }
        self.announce_change();
        Ok(())
    }

    pub async fn set_disabled_async(self: &Arc<Self>, id: KeyId, disabled: bool) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.set_disabled(&id, disabled)).await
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

    pub fn install_key_owner(self: &Arc<Self>, owner: Arc<KeyOwnerClient>) {
        if self.key_owner.set(owner.clone()).is_err() {
            return;
        }
        let ring = Arc::downgrade(self);
        let mut events = owner.subscribe();
        tokio::spawn(async move {
            loop {
                match events.recv().await {
                    Ok(KeyOwnerEvent::Lost { broker, fingerprint }) => {
                        let Some(ring) = ring.upgrade() else { return };
                        ring.halt_key_in_use(broker, fingerprint, Arc::clone(&owner));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    pub fn is_key_owner(&self, id: &KeyId) -> bool {
        let Some(owner) = self.key_owner.get() else { return true };
        let found = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .find(|entry| entry.id == *id)
                .filter(|entry| entry.broker == Broker::Kiwoom)
                .map(|entry| (contract_broker(entry.broker), broker_key_fingerprint(contract_broker(entry.broker), entry.credentials.app_key.expose())))
        };
        match found {
            Some((broker, fp)) => owner.is_owner_for_order(broker, fp),
            None => true,
        }
    }

    pub async fn claim_active_keys(&self) {
        let Some(owner) = self.key_owner.get().cloned() else { return };
        let targets: Vec<(contract::Broker, contract::envelope::BrokerKeyFingerprint)> = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .filter(|entry| !entry.disabled && entry.broker == Broker::Kiwoom && entry.halt().is_none())
                .map(|entry| (contract_broker(entry.broker), broker_key_fingerprint(contract_broker(entry.broker), entry.credentials.app_key.expose())))
                .collect()
        };
        for (broker, fp) in targets {
            let _ = owner.claim_before_issue(broker, fp).await;
        }
    }

    pub async fn release_key_owners(&self) {
        if let Some(owner) = self.key_owner.get() {
            owner.release_all().await;
        }
    }

    pub(super) fn release_owner_if_installed(&self, broker: Broker, app_key: &str) {
        if broker != Broker::Kiwoom {
            return;
        }
        let Some(owner) = self.key_owner.get().cloned() else { return };
        let cb = contract_broker(broker);
        let fp = broker_key_fingerprint(cb, app_key);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move { owner.release(cb, fp).await });
        }
    }

    fn halt_key_in_use(self: &Arc<Self>, broker: contract::Broker, fingerprint: contract::envelope::BrokerKeyFingerprint, owner: Arc<KeyOwnerClient>) {
        let lane = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .find(|entry| contract_broker(entry.broker) == broker && broker_key_fingerprint(broker, entry.credentials.app_key.expose()) == fingerprint)
                .and_then(|entry| entry.kiwoom_lane().cloned())
        };
        let Some(lane) = lane else { return };
        lane.rest.auth().restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8005))));
        lane.link.disconnect();
        let mut halted = lane.rest.auth().watch_halted();
        tokio::spawn(async move {
            while halted.changed().await.is_ok() {
                if halted.borrow().is_none() {
                    owner.arm_takeover(broker, fingerprint);
                    return;
                }
            }
        });
        let ring = Arc::clone(self);
        tokio::spawn(async move { ring.reconcile_async().await });
    }

    pub async fn reconnect_all_kiwoom(self: &Arc<Self>, acknowledged: bool) {
        let (lanes, targets): (Vec<Lane>, Vec<(contract::Broker, contract::envelope::BrokerKeyFingerprint)>) = {
            let inner = self.lock();
            let mut lanes = Vec::new();
            let mut targets = Vec::new();
            for entry in inner.entries.iter().filter(|entry| !entry.disabled) {
                if let Some(lane) = entry.kiwoom_lane() {
                    lanes.push(lane.clone());
                    let cb = contract_broker(entry.broker);
                    targets.push((cb, broker_key_fingerprint(cb, entry.credentials.app_key.expose())));
                }
            }
            (lanes, targets)
        };
        if acknowledged && let Some(owner) = self.key_owner.get() {
            for (broker, fp) in targets {
                owner.arm_takeover(broker, fp);
            }
        }
        futures::future::join_all(lanes.iter().map(|lane| lane.link.connect_until_waiting(acknowledged))).await;
        self.reconcile_async().await;
    }

    fn apply_ip_halt(&self) -> bool {
        let now = self.factory.as_ref().map_or(0, |factory| factory.clock.now().unix());
        let (spread, released, mut changed) = {
            let mut inner = self.lock();
            let still_spread: Vec<KeyId> = inner.ip_spread.iter().filter(|id| inner.entries.iter().any(|entry| entry.id == **id && entry.halt().is_some_and(|halt| halt.is_8050()))).cloned().collect();
            inner.ip_spread = still_spread;
            let source = inner.entries.iter().filter(|entry| !entry.disabled && !inner.ip_spread.contains(&entry.id)).find_map(|entry| entry.halt().filter(Halt::is_8050));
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
                    let targets: Vec<(KeyId, Lane)> = inner.entries.iter().filter(|entry| !entry.disabled && entry.halt().is_none()).filter_map(|entry| entry.kiwoom_lane().map(|lane| (entry.id.clone(), lane.clone()))).collect();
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

    pub(super) fn settle_market_lane(&self, connect: bool) -> bool {
        let (desired, plan) = {
            let inner = self.lock();
            let desired = inner.desired(None);
            let plan = self.plan_handover(&inner, desired.holder, None);
            (desired, plan)
        };
        let prepared = self.prepare_handover(plan);
        let (market_changed, moved, pending_clear, lanes) = {
            let mut inner = self.lock();
            let previous_holder = inner.market_lane_holder.clone();
            let market_changed = inner.market != desired.market;
            inner.market = desired.market;
            let (moved, pending_clear) = self.apply_handover(&mut inner, prepared);
            self.apply_market_duty(&inner);
            let holders = [previous_holder, inner.market_lane_holder.clone()];
            let lanes: Vec<EntryLane> = if moved {
                inner.entries.iter().filter(|entry| !entry.disabled && holders.contains(&Some(entry.id.clone()))).map(|entry| entry.lane.clone()).collect()
            } else {
                Vec::new()
            };
            (market_changed, moved, pending_clear, lanes)
        };
        let cleared = pending_clear.is_some();
        if let Some(pending) = pending_clear {
            self.market_lane.link.finish_clear_key(pending);
        }
        if connect {
            for lane in lanes {
                lane.connect_at_start();
            }
        }
        let changed = market_changed || moved || cleared;
        if changed {
            self.announce_change();
        }
        changed
    }

    pub(super) fn plan_handover(&self, inner: &Inner, to: Option<usize>, removing: Option<&KeyId>) -> HandoverPlan {
        if self.factory.is_none() {
            return HandoverPlan::None;
        }
        let from = inner.market_lane_holder.as_ref().and_then(|holder| inner.entries.iter().position(|entry| entry.id == *holder));
        match (from, to) {
            (Some(from), Some(to)) if from != to => {
                let (Some(from_lane), Some(to_lane)) = (inner.entries[from].kiwoom_lane().cloned(), inner.entries[to].kiwoom_lane().cloned()) else {
                    return HandoverPlan::None;
                };
                HandoverPlan::Swap(Box::new(SwapPlan {
                    from,
                    to,
                    from_lane,
                    to_lane,
                    from_credentials: inner.entries[from].credentials.clone(),
                    from_paths: inner.entries[from].paths.clone(),
                    to_credentials: inner.entries[to].credentials.clone(),
                    to_paths: inner.entries[to].paths.clone(),
                }))
            }
            (None, Some(to)) => HandoverPlan::Take(Box::new(TakePlan {
                to,
                to_lane: inner.entries[to].kiwoom_lane().cloned(),
                to_credentials: inner.entries[to].credentials.clone(),
                to_paths: inner.entries[to].paths.clone(),
            })),
            (Some(_), None) => HandoverPlan::Clear { keep_files: removing != inner.market_lane_holder.as_ref() },
            _ => HandoverPlan::None,
        }
    }

    pub(super) fn prepare_handover(&self, plan: HandoverPlan) -> PreparedHandover {
        let Some(factory) = self.factory.as_ref() else { return PreparedHandover::None };
        match plan {
            HandoverPlan::None => PreparedHandover::None,
            HandoverPlan::Swap(swap) => {
                let SwapPlan { from, to, from_lane, to_lane, from_credentials, from_paths, to_credentials, to_paths } = *swap;
                from_lane.link.disconnect();
                to_lane.link.disconnect();
                from_lane.rest.auth().flush_records_blocking();
                to_lane.rest.auth().flush_records_blocking();
                PreparedHandover::Swap {
                    from,
                    to,
                    for_from_lane: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &to_credentials, &to_paths))),
                    for_to_lane: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &from_credentials, &from_paths))),
                }
            }
            HandoverPlan::Take(take) => {
                let TakePlan { to, to_lane, to_credentials, to_paths } = *take;
                if let Some(lane) = to_lane {
                    lane.link.disconnect();
                    lane.rest.auth().flush_records_blocking();
                }
                PreparedHandover::Take {
                    to,
                    prepared: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &to_credentials, &to_paths))),
                }
            }
            HandoverPlan::Clear { keep_files } => {
                self.market_lane.link.disconnect();
                self.market_lane.rest.auth().flush_records_blocking();
                PreparedHandover::Clear { keep_files }
            }
        }
    }

    pub(super) fn apply_handover(&self, inner: &mut Inner, prepared: PreparedHandover) -> (bool, Option<PendingClearCredentials>) {
        match prepared {
            PreparedHandover::None => (false, None),
            PreparedHandover::Swap { from, to, for_from_lane, mut for_to_lane } => {
                let (EntryLane::Kiwoom(from_lane), EntryLane::Kiwoom(to_lane)) = (inner.entries[from].lane.clone(), inner.entries[to].lane.clone()) else { return (false, None) };
                from_lane.link.disconnect();
                to_lane.link.disconnect();
                let displaced_from = from_lane.link.apply_rebind(*for_from_lane, false);
                for_to_lane.merge_displaced(&displaced_from);
                let displaced_to = to_lane.link.apply_rebind(*for_to_lane, false);
                from_lane.rest.auth().merge_displaced(&displaced_to);
                inner.entries[from].lane = EntryLane::Kiwoom(to_lane);
                inner.entries[to].lane = EntryLane::Kiwoom(from_lane);
                inner.market_lane_holder = Some(inner.entries[to].id.clone());
                (true, None)
            }
            PreparedHandover::Take { to, prepared } => {
                let _ = self.market_lane.link.apply_rebind(*prepared, false);
                inner.entries[to].lane = EntryLane::Kiwoom(self.market_lane.clone());
                inner.market_lane_holder = Some(inner.entries[to].id.clone());
                inner.idle_registered_ip = None;
                (true, None)
            }
            PreparedHandover::Clear { keep_files: true } => {
                self.market_lane.link.release_key();
                inner.market_lane_holder = None;
                (true, None)
            }
            PreparedHandover::Clear { keep_files: false } => {
                let pending = self.market_lane.link.take_clear_key();
                inner.market_lane_holder = None;
                (false, Some(pending))
            }
        }
    }
}

pub(super) struct SwapPlan {
    from: usize,
    to: usize,
    from_lane: Lane,
    to_lane: Lane,
    from_credentials: KiwoomCredentials,
    from_paths: KeyPaths,
    to_credentials: KiwoomCredentials,
    to_paths: KeyPaths,
}

pub(super) struct TakePlan {
    to: usize,
    to_lane: Option<Lane>,
    to_credentials: KiwoomCredentials,
    to_paths: KeyPaths,
}

pub(super) enum HandoverPlan {
    None,
    Swap(Box<SwapPlan>),
    Take(Box<TakePlan>),
    Clear { keep_files: bool },
}
