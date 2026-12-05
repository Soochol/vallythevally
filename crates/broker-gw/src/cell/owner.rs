use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

use contract::Broker;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::GatewayErrorCode;
use contract::key_owner::{GatewayKeyOwnerBeat, GatewayKeyOwnerClaim, KEY_OWNER_STALE_AFTER_MS, KeyOwnerClaimed, KeyOwnerConflict, KeyOwnerErrorCode, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use contract::secret::SecretText;
use futures_util::StreamExt;
use futures_util::future::BoxFuture;
use ring::rand::{SecureRandom, SystemRandom};

use super::{Cell, ConnectError, Owner};
use crate::lease::{LeaseKey, LeaseTable};

const SELF_RELEASE_MS: i64 = KEY_OWNER_STALE_AFTER_MS - 5_000;
const BEAT_RETRY_MS: i64 = 10_000;
const MIN_BEAT_EVERY_MS: i64 = 1_000;
const BEAT_PARALLEL: usize = 32;
const HOLDER_BYTES: usize = 16;
const API_TIMEOUT_SECS: u64 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimOutcome {
    Owned(KeyOwnerClaimed),
    InUse,
    Unreachable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BeatOutcome {
    Kept,
    Lost(KeyOwnerErrorCode),
    Unreachable,
}

pub trait KeyOwnerApi: Send + Sync + 'static {
    fn claim(&self, claim: GatewayKeyOwnerClaim) -> BoxFuture<'_, ClaimOutcome>;
    fn beat(&self, beat: GatewayKeyOwnerBeat) -> BoxFuture<'_, BeatOutcome>;
    fn release(&self, release: GatewayKeyOwnerBeat) -> BoxFuture<'_, bool>;
}

pub struct HttpKeyOwners {
    client: reqwest::Client,
    claim_url: String,
    beat_url: String,
    release_url: String,
    token: SecretText,
}

impl std::fmt::Debug for HttpKeyOwners {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpKeyOwners").field("claim_url", &self.claim_url).finish_non_exhaustive()
    }
}

impl HttpKeyOwners {
    pub fn new(api_base: &str, token: SecretText) -> Result<HttpKeyOwners, reqwest::Error> {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(API_TIMEOUT_SECS)).build()?;
        let base = api_base.trim_end_matches('/');
        Ok(HttpKeyOwners { client, claim_url: format!("{base}/internal/v1/key-owners/claim"), beat_url: format!("{base}/internal/v1/key-owners/beat"), release_url: format!("{base}/internal/v1/key-owners/release"), token })
    }

    async fn post<T: serde::Serialize>(&self, url: &str, body: &T) -> Option<(u16, String)> {
        let body = serde_json::to_string(body).ok()?;
        let response = self.client.post(url).header("authorization", format!("Bearer {}", self.token.expose())).header("content-type", "application/json").body(body).send().await.ok()?;
        let status = response.status().as_u16();
        Some((status, response.text().await.unwrap_or_default()))
    }
}

impl KeyOwnerApi for HttpKeyOwners {
    fn claim(&self, claim: GatewayKeyOwnerClaim) -> BoxFuture<'_, ClaimOutcome> {
        Box::pin(async move {
            match self.post(&self.claim_url, &claim).await {
                Some((200, text)) => serde_json::from_str::<KeyOwnerClaimed>(&text).map_or(ClaimOutcome::Unreachable, ClaimOutcome::Owned),
                Some((409, _)) => ClaimOutcome::InUse,
                _ => ClaimOutcome::Unreachable,
            }
        })
    }

    fn beat(&self, beat: GatewayKeyOwnerBeat) -> BoxFuture<'_, BeatOutcome> {
        Box::pin(async move {
            match self.post(&self.beat_url, &beat).await {
                Some((200..=299, _)) => BeatOutcome::Kept,
                Some((409, text)) => BeatOutcome::Lost(match serde_json::from_str::<KeyOwnerConflict>(&text).map(|conflict| conflict.code) {
                    Ok(KeyOwnerErrorCode::TakenOver) => KeyOwnerErrorCode::TakenOver,
                    _ => KeyOwnerErrorCode::NotOwner,
                }),
                _ => BeatOutcome::Unreachable,
            }
        })
    }

    fn release(&self, release: GatewayKeyOwnerBeat) -> BoxFuture<'_, bool> {
        Box::pin(async move { matches!(self.post(&self.release_url, &release).await, Some((200..=299, _))) })
    }
}

pub(crate) fn owner_fingerprint(print: &BrokerKeyFingerprint) -> KeyOwnerFingerprint {
    let mut hex = String::with_capacity(64);
    for byte in print.as_bytes() {
        let _ = write!(hex, "{byte:02x}");
    }
    KeyOwnerFingerprint::parse(&hex).expect("32바이트 지문은 늘 소문자 hex 64자다")
}

fn new_holder() -> Option<KeyOwnerHolder> {
    let mut bytes = [0u8; HOLDER_BYTES];
    SystemRandom::new().fill(&mut bytes).ok()?;
    let mut hex = String::with_capacity(HOLDER_BYTES * 2);
    for byte in bytes {
        let _ = write!(hex, "{byte:02x}");
    }
    KeyOwnerHolder::parse(&hex).ok()
}

#[derive(Debug)]
struct Seat {
    owner: Owner,
    broker: Broker,
    fingerprint: KeyOwnerFingerprint,
    holder: KeyOwnerHolder,
    beat_every_ms: i64,
    next_beat_ms: i64,
    kept_at_ms: i64,
}

impl Seat {
    fn beat_body(&self) -> GatewayKeyOwnerBeat {
        GatewayKeyOwnerBeat { account: self.owner.account, broker: self.broker, key_fingerprint: self.fingerprint.clone(), holder: self.holder.clone() }
    }
}

#[derive(Default)]
pub(super) struct Seats {
    api: Option<Arc<dyn KeyOwnerApi>>,
    held: HashMap<LeaseKey, Seat>,
    releases: Vec<GatewayKeyOwnerBeat>,
}

impl Seats {
    pub(super) fn release_owner(&mut self, owner: Owner) {
        let leases: Vec<LeaseKey> = self.held.iter().filter(|(_, seat)| seat.owner == owner).map(|(lease, _)| *lease).collect();
        for lease in leases {
            if let Some(seat) = self.held.remove(&lease) {
                self.releases.push(seat.beat_body());
            }
        }
    }

    pub(super) fn reown(&mut self, owner: Owner, leases: &[LeaseKey]) {
        for lease in leases {
            if let Some(seat) = self.held.get_mut(lease)
                && seat.owner.account == owner.account
            {
                seat.owner = owner;
            }
        }
    }

    fn forget(&mut self, lease: LeaseKey, owner: Owner) {
        if self.held.get(&lease).is_some_and(|seat| seat.owner == owner) {
            self.held.remove(&lease);
        }
    }

    fn keep(&mut self, lease: LeaseKey, owner: Owner, beat_every_ms: i64, now_ms: i64) {
        if let Some(seat) = self.held.get_mut(&lease)
            && seat.owner == owner
        {
            seat.beat_every_ms = beat_every_ms.max(MIN_BEAT_EVERY_MS);
            seat.kept_at_ms = now_ms;
            seat.next_beat_ms = now_ms + seat.beat_every_ms;
        }
    }
}

type SeatClaims = (Arc<dyn KeyOwnerApi>, Vec<(LeaseKey, GatewayKeyOwnerClaim)>);

struct DueBeat {
    lease: LeaseKey,
    owner: Owner,
    beat: GatewayKeyOwnerBeat,
}

impl<L: LeaseTable> Cell<L> {
    pub fn with_key_owners(mut self, api: Arc<dyn KeyOwnerApi>) -> Cell<L> {
        self.seats.api = Some(api);
        self
    }

    pub fn with_http_key_owners(self, api_base: &str, token: SecretText) -> Result<Cell<L>, reqwest::Error> {
        Ok(self.with_key_owners(Arc::new(HttpKeyOwners::new(api_base, token)?)))
    }

    fn open_seats(&mut self, owner: Owner, keys: &[(Broker, BrokerKeyFingerprint)], now_ms: i64) -> Result<Option<SeatClaims>, ConnectError> {
        let Some(api) = self.seats.api.clone() else { return Ok(None) };
        let mut orders = Vec::new();
        for (broker, print) in keys {
            let lease = LeaseKey::of(print);
            if self.seats.held.get(&lease).is_some_and(|seat| seat.owner.account == owner.account) {
                continue;
            }
            let Some(holder) = new_holder() else { return Err(ConnectError::Broker { code: GatewayErrorCode::BrokerUnavailable, refusal: None }) };
            let key_fingerprint = owner_fingerprint(print);
            let claim = GatewayKeyOwnerClaim { account: owner.account, broker: *broker, key_fingerprint: key_fingerprint.clone(), place: KeyOwnerPlace::Gateway, holder: holder.clone(), takeover: false };
            self.seats.held.insert(lease, Seat { owner, broker: *broker, fingerprint: key_fingerprint, holder, beat_every_ms: MIN_BEAT_EVERY_MS, next_beat_ms: i64::MAX, kept_at_ms: now_ms });
            orders.push((lease, claim));
        }
        Ok(Some((api, orders)))
    }

    fn installed(&self, owner: Owner) -> bool {
        self.actors.get(&owner.account).is_some_and(|actor| actor.owner() == owner.id)
    }

    fn due_beats(&mut self, now_ms: i64) -> Option<(Arc<dyn KeyOwnerApi>, Vec<DueBeat>)> {
        let api = self.seats.api.clone()?;
        let silent: HashSet<_> = self.seats.held.values().filter(|seat| self.installed(seat.owner) && now_ms - seat.kept_at_ms >= SELF_RELEASE_MS).map(|seat| seat.owner.account).collect();
        for account in silent {
            tracing::warn!("키 주인 확인이 오래 끊겨 테넌트 Actor를 스스로 끝냈다");
            self.remove(account);
        }
        let due = self.seats.held.iter().filter(|(_, seat)| self.installed(seat.owner) && seat.next_beat_ms <= now_ms).map(|(lease, seat)| DueBeat { lease: *lease, owner: seat.owner, beat: seat.beat_body() }).collect();
        Some((api, due))
    }

    fn settle_beat(&mut self, due: &DueBeat, outcome: BeatOutcome, now_ms: i64) {
        let Some(seat) = self.seats.held.get_mut(&due.lease).filter(|seat| seat.owner == due.owner) else { return };
        match outcome {
            BeatOutcome::Kept => {
                seat.kept_at_ms = now_ms;
                seat.next_beat_ms = now_ms + seat.beat_every_ms;
            }
            BeatOutcome::Unreachable => seat.next_beat_ms = now_ms + BEAT_RETRY_MS,
            BeatOutcome::Lost(code) => {
                tracing::warn!(?code, broker = seat.broker.label(), "키 주인 자리를 잃어 테넌트 Actor를 끝냈다");
                self.seats.held.remove(&due.lease);
                if self.installed(due.owner) {
                    self.remove(due.owner.account);
                }
            }
        }
    }
}

pub(super) async fn claim_seats<L: LeaseTable>(cell: &Mutex<Cell<L>>, owner: Owner, keys: &[(Broker, BrokerKeyFingerprint)], now: &(dyn Fn() -> i64 + Send + Sync)) -> Result<(), ConnectError> {
    let opened = cell.lock().expect("셀 잠금").open_seats(owner, keys, now())?;
    let Some((api, orders)) = opened else { return Ok(()) };
    for (lease, claim) in orders {
        let broker = claim.broker;
        match api.claim(claim).await {
            ClaimOutcome::Owned(owned) => cell.lock().expect("셀 잠금").seats.keep(lease, owner, owned.beat_every_ms, now()),
            ClaimOutcome::InUse => {
                cell.lock().expect("셀 잠금").seats.forget(lease, owner);
                tracing::info!(broker = broker.label(), "다른 자리가 쥔 키라 연결하지 않았다");
                return Err(ConnectError::KeyInUse);
            }
            ClaimOutcome::Unreachable => {
                tracing::warn!(broker = broker.label(), "키 주인 표에 닿지 못해 연결하지 않았다");
                return Err(ConnectError::Broker { code: GatewayErrorCode::BrokerUnavailable, refusal: None });
            }
        }
    }
    Ok(())
}

pub(crate) async fn keep_beats<L: LeaseTable>(cell: &Mutex<Cell<L>>, now: &(dyn Fn() -> i64 + Send + Sync)) {
    let due = cell.lock().expect("셀 잠금").due_beats(now());
    if let Some((api, due)) = due {
        let answered: Vec<(DueBeat, BeatOutcome)> = futures_util::stream::iter(due)
            .map(|due| {
                let api = api.clone();
                async move {
                    let outcome = api.beat(due.beat.clone()).await;
                    (due, outcome)
                }
            })
            .buffer_unordered(BEAT_PARALLEL)
            .collect()
            .await;
        if !answered.is_empty() {
            let mut guard = cell.lock().expect("셀 잠금");
            let at = now();
            for (due, outcome) in &answered {
                guard.settle_beat(due, *outcome, at);
            }
        }
    }
    flush_releases(cell).await;
}

pub(crate) async fn flush_releases<L: LeaseTable>(cell: &Mutex<Cell<L>>) {
    let (api, releases) = {
        let mut guard = cell.lock().expect("셀 잠금");
        let Some(api) = guard.seats.api.clone() else { return };
        (api, std::mem::take(&mut guard.seats.releases))
    };
    let failed = futures_util::stream::iter(releases)
        .map(|release| {
            let api = api.clone();
            async move { api.release(release).await }
        })
        .buffer_unordered(BEAT_PARALLEL)
        .filter(|released| std::future::ready(!released))
        .count()
        .await;
    if failed > 0 {
        tracing::warn!(failed, "키 주인 자리를 놓지 못했다. 낡음으로 정리된다");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use contract::gateway::{GatewayCall, GatewayRequest, RequestId};
    use ring::digest::{SHA256, digest};

    use super::*;
    use crate::cell::testing::{CountingBroker, FakeOwners, START_MS, bare_cell, key, tenant, world_with};
    use crate::cell::{Connected, DEFAULT_GRACE_MS, connect_keys};
    use crate::lease::MemoryLeases;
    use crate::settings::{BrokerModes, GatewayMode};

    type World = Arc<Mutex<Cell<MemoryLeases>>>;

    async fn open(world: &World, broker: &CountingBroker, account: u8, keys: Vec<contract::envelope::BrokerKey>) -> Result<Connected, ConnectError> {
        connect_keys(world, broker, &tenant(account), keys, Vec::new(), START_MS).await
    }

    async fn keep_at(world: &World, after_ms: i64) {
        let now = START_MS + after_ms;
        keep_beats(world, &|| now).await;
    }

    fn detach(world: &World, account: u8) {
        world.lock().unwrap().handle(&tenant(account), GatewayRequest { id: RequestId(1), call: GatewayCall::Detach });
    }

    fn setup() -> (Arc<FakeOwners>, World, CountingBroker) {
        let fake = Arc::new(FakeOwners::default());
        let world = world_with(&fake);
        (fake, world, CountingBroker::default())
    }

    #[test]
    fn the_owner_fingerprint_is_the_envelope_fingerprint_in_lowercase_hex() {
        let key = key(Broker::Kiwoom, "fingerprint");
        let independent = digest(&SHA256, &[b"tikk-broker-key-v1\0".as_slice(), &[Broker::Kiwoom.wire()], key.app_key.expose().as_bytes()].concat());
        let expected: String = independent.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        let from_envelope: String = key.fingerprint().as_bytes().iter().map(|byte| format!("{byte:02x}")).collect();
        let owner = owner_fingerprint(&key.fingerprint());
        assert_eq!(owner.as_str(), expected);
        assert_eq!(owner.as_str(), from_envelope);
        assert_eq!(owner.as_str().len(), 64);
        assert!(owner.as_str().bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
    }

    #[tokio::test(start_paused = true)]
    async fn an_owned_claim_lets_the_token_be_issued_and_the_actor_installed() {
        let (fake, world, broker) = setup();
        let k = key(Broker::Kiwoom, "a");
        let connected = open(&world, &broker, 1, vec![k.clone()]).await.unwrap();
        assert_eq!((connected.issued, broker.issued(), fake.claim_count()), (1, 1, 1));
        let claim = fake.claims.lock().unwrap()[0].clone();
        assert_eq!((claim.place, claim.takeover, claim.broker, claim.account), (KeyOwnerPlace::Gateway, false, Broker::Kiwoom, tenant(1).account()));
        assert_eq!(claim.key_fingerprint, owner_fingerprint(&k.fingerprint()));
        assert_eq!(claim.holder.as_str().len(), 32);
        assert_eq!(world.lock().unwrap().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_key_in_use_ends_the_connect_without_tokens_and_releases_the_first() {
        let (fake, world, broker) = setup();
        fake.script_claims([ClaimOutcome::Owned(KeyOwnerClaimed::owned()), ClaimOutcome::InUse]);
        let first = key(Broker::Kiwoom, "first");
        let failed = open(&world, &broker, 1, vec![first.clone(), key(Broker::Kis, "second")]).await;
        assert_eq!(failed.unwrap_err(), ConnectError::KeyInUse);
        assert_eq!(broker.issued(), 0);
        assert_eq!(fake.release_count(), 1);
        assert_eq!(fake.releases.lock().unwrap()[0].key_fingerprint, owner_fingerprint(&first.fingerprint()));
        assert_eq!(fake.releases.lock().unwrap()[0].holder, fake.claims.lock().unwrap()[0].holder);
        assert_eq!(world.lock().unwrap().len(), 0);
        assert!(world.lock().unwrap().seats.held.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_unreachable_owner_table_closes_the_connect_before_any_token() {
        let (fake, world, broker) = setup();
        fake.script_claims([ClaimOutcome::Unreachable]);
        let failed = open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a")]).await;
        assert_eq!(failed.unwrap_err(), ConnectError::Broker { code: GatewayErrorCode::BrokerUnavailable, refusal: None });
        assert_eq!(broker.issued(), 0);
        assert_eq!(world.lock().unwrap().len(), 0);
        assert!(world.lock().unwrap().seats.held.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn reattaching_with_the_same_keys_does_not_claim_again() {
        let (fake, world, broker) = setup();
        let keys = vec![key(Broker::Kiwoom, "a"), key(Broker::Kis, "b")];
        open(&world, &broker, 1, keys.clone()).await.unwrap();
        let again = open(&world, &broker, 1, keys).await.unwrap();
        assert_eq!((again.issued, broker.issued(), fake.claim_count(), fake.release_count()), (0, 2, 2, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn replacing_the_key_set_keeps_shared_seats_and_releases_dropped_ones() {
        let (fake, world, broker) = setup();
        let (a, b, c) = (key(Broker::Kiwoom, "a"), key(Broker::Kiwoom, "b"), key(Broker::Kis, "c"));
        open(&world, &broker, 1, vec![a.clone(), b.clone()]).await.unwrap();
        open(&world, &broker, 1, vec![b.clone(), c.clone()]).await.unwrap();
        assert_eq!(fake.claim_count(), 3);
        let released: Vec<_> = fake.releases.lock().unwrap().iter().map(|release| release.key_fingerprint.clone()).collect();
        assert_eq!(released, vec![owner_fingerprint(&a.fingerprint())]);
        assert_eq!(world.lock().unwrap().seats.held.len(), 2);
        detach(&world, 1);
        flush_releases(&world).await;
        assert_eq!(fake.release_count(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_live_actor_beats_every_thirty_seconds() {
        let (fake, world, broker) = setup();
        let k = key(Broker::Kiwoom, "a");
        open(&world, &broker, 1, vec![k.clone()]).await.unwrap();
        keep_at(&world, 29_999).await;
        assert_eq!(fake.beat_count(), 0);
        keep_at(&world, 30_000).await;
        assert_eq!(fake.beat_count(), 1);
        keep_at(&world, 59_999).await;
        assert_eq!(fake.beat_count(), 1);
        keep_at(&world, 60_000).await;
        assert_eq!(fake.beat_count(), 2);
        let beat = fake.beats.lock().unwrap()[1].clone();
        assert_eq!((beat.broker, beat.key_fingerprint, beat.holder), (Broker::Kiwoom, owner_fingerprint(&k.fingerprint()), fake.claims.lock().unwrap()[0].holder.clone()));
        assert_eq!(world.lock().unwrap().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_lost_seat_removes_the_actor_without_issuing_again() {
        let (fake, world, broker) = setup();
        open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a")]).await.unwrap();
        fake.answer_beats(BeatOutcome::Lost(KeyOwnerErrorCode::TakenOver));
        keep_at(&world, 30_000).await;
        assert_eq!(world.lock().unwrap().len(), 0);
        assert_eq!((broker.issued(), fake.release_count()), (1, 0));
        assert!(world.lock().unwrap().seats.held.is_empty());
        keep_at(&world, 60_000).await;
        assert_eq!((broker.issued(), fake.beat_count()), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn an_owner_table_that_stays_unreachable_ends_the_actor_at_eighty_five_seconds() {
        let (fake, world, broker) = setup();
        open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a")]).await.unwrap();
        fake.answer_beats(BeatOutcome::Unreachable);
        for second in 1..=84 {
            keep_at(&world, second * 1_000).await;
        }
        assert_eq!(world.lock().unwrap().len(), 1);
        assert_eq!(fake.beat_count(), 6);
        keep_at(&world, 85_000).await;
        assert_eq!(world.lock().unwrap().len(), 0);
        assert_eq!((fake.release_count(), broker.issued()), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn every_way_an_actor_disappears_releases_each_key_once() {
        for way in ["detach", "revoke", "grace"] {
            let (fake, world, broker) = setup();
            open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a"), key(Broker::Kis, "b")]).await.unwrap();
            match way {
                "detach" => detach(&world, 1),
                "revoke" => assert!(world.lock().unwrap().revoke(tenant(1).account())),
                _ => assert_eq!(world.lock().unwrap().tick(START_MS + DEFAULT_GRACE_MS).len(), 1),
            }
            flush_releases(&world).await;
            flush_releases(&world).await;
            let mut released: Vec<_> = fake.releases.lock().unwrap().iter().map(|release| release.key_fingerprint.as_str().to_owned()).collect();
            released.sort();
            released.dedup();
            assert_eq!((fake.release_count(), released.len()), (2, 2), "{way}");
            assert!(world.lock().unwrap().seats.held.is_empty(), "{way}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_cell_lock_is_free_while_the_owner_table_is_called() {
        let (fake, world, broker) = setup();
        open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a")]).await.unwrap();
        let probe = world.clone();
        let free = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let saw_free = free.clone();
        *fake.during_beat.lock().unwrap() = Some(Box::new(move || saw_free.store(probe.try_lock().is_ok(), std::sync::atomic::Ordering::SeqCst)));
        keep_at(&world, 30_000).await;
        assert_eq!(fake.beat_count(), 1);
        assert!(free.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn a_cell_without_an_owner_table_connects_as_before() {
        let world: World = Arc::new(Mutex::new(bare_cell()));
        let broker = CountingBroker::default();
        open(&world, &broker, 1, vec![key(Broker::Kiwoom, "a")]).await.unwrap();
        keep_at(&world, 120_000).await;
        assert_eq!((world.lock().unwrap().len(), broker.issued()), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn off_brokers_are_left_out_of_the_connection_and_drain_ones_stay() {
        let fake = Arc::new(FakeOwners::default());
        let world: World = Arc::new(Mutex::new(bare_cell().with_key_owners(fake.clone()).with_modes(BrokerModes { kiwoom: GatewayMode::Off, kis: GatewayMode::Drain })));
        let broker = CountingBroker::default();
        let connected = open(&world, &broker, 1, vec![key(Broker::Kiwoom, "k"), key(Broker::Kis, "s")]).await.unwrap();
        assert_eq!((connected.issued, broker.issued(), fake.claim_count()), (1, 1, 1));
        assert_eq!(fake.claims.lock().unwrap()[0].broker, Broker::Kis);
        assert_eq!(connected.reply.brokers, vec![Broker::Kis]);

        let only_off = open(&world, &broker, 2, vec![key(Broker::Kiwoom, "k2")]).await;
        assert_eq!(only_off.unwrap_err(), ConnectError::Broker { code: GatewayErrorCode::Unsupported, refusal: None });
        assert_eq!((broker.issued(), fake.claim_count(), world.lock().unwrap().len()), (1, 1, 1));
    }
}
