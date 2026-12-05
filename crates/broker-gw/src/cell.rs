use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken, KeyBundle, TokenReturn};
use contract::gateway::{BrokerRefusal, ConnectReply, GatewayCall, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, GatewayResponse, LeaseUntil};
use contract::ticket::{AccountId, CellId};

use crate::actor::{Actor, KeySlot, Presence};
use crate::adapter::{AnyAdapter, BrokerAdapter};
use crate::broker::{BrokerFailure, BrokerPort};
use crate::lease::{LeaseKey, LeaseTable};
use crate::outage::{ISSUE_RETRY_MS, Probe, UpstreamGate};
use crate::proof::{GatewaySecret, KeyDigest};
use crate::settings::{BrokerModes, GatewayMode};
use crate::tenant::TenantCtx;

mod owner;
#[cfg(test)]
pub(crate) mod testing;

pub(crate) use owner::{flush_releases, keep_beats};

pub const DEFAULT_CAPACITY: usize = 250;
pub const DEFAULT_GRACE_MS: i64 = 120_000;
pub const TOKEN_REUSE_MARGIN_SECS: i64 = 60;

const KST_OFFSET_MS: i64 = 9 * 3_600_000;
const DAY_MS: i64 = 86_400_000;
const MARKET_CLOSE_KST_MS: i64 = 15 * 3_600_000 + 30 * 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CellConfig {
    pub id: CellId,
    pub capacity: usize,
    pub grace_ms: i64,
}

impl CellConfig {
    pub const fn new(id: CellId) -> CellConfig {
        CellConfig { id, capacity: DEFAULT_CAPACITY, grace_ms: DEFAULT_GRACE_MS }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectError {
    WrongCell,
    InvalidKeys,
    Busy,
    CellFull,
    KeyInUse,
    Revoked,
    Broker { code: GatewayErrorCode, refusal: Option<BrokerRefusal> },
}

#[derive(Debug)]
pub struct Connected {
    pub reply: ConnectReply,
    pub token_return: TokenReturn,
    pub issued: usize,
}

enum Reservation {
    Reattached(ConnectReply),
    Fresh(u64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Owner {
    account: AccountId,
    id: u64,
}

#[derive(Debug)]
struct Pending {
    id: u64,
    fresh: Vec<LeaseKey>,
}

pub fn market_close_on(at_ms: i64) -> i64 {
    (at_ms + KST_OFFSET_MS).div_euclid(DAY_MS) * DAY_MS - KST_OFFSET_MS + MARKET_CLOSE_KST_MS
}

fn reply_of(actor: &Actor) -> ConnectReply {
    ConnectReply { brokers: actor.brokers(), order_switch: actor.order_switch(), lease: actor.lease() }
}

fn failure(id: contract::gateway::RequestId, code: GatewayErrorCode) -> GatewayResponse {
    GatewayResponse { id, outcome: GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } } }
}

pub struct Cell<L: LeaseTable> {
    config: CellConfig,
    leases: L,
    secret: Arc<GatewaySecret>,
    actors: HashMap<AccountId, Actor>,
    pending: HashMap<AccountId, Pending>,
    owners: HashMap<LeaseKey, Owner>,
    events: HashMap<AccountId, tokio::sync::broadcast::Sender<contract::gateway::GatewayEvent>>,
    books: HashMap<AccountId, crate::book::OrderBook>,
    kiwoom_gate: UpstreamGate,
    issue_blocked: HashMap<LeaseKey, i64>,
    seats: owner::Seats,
    modes: BrokerModes,
    bars: bool,
    next_id: u64,
}

impl<L: LeaseTable> std::fmt::Debug for Cell<L> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Cell").field("config", &self.config).field("actors", &self.actors).field("pending", &self.pending.len()).finish()
    }
}

impl<L: LeaseTable> Cell<L> {
    pub fn new(config: CellConfig, leases: L, secret: GatewaySecret) -> Cell<L> {
        Cell { config, leases, secret: Arc::new(secret), actors: HashMap::new(), pending: HashMap::new(), owners: HashMap::new(), events: HashMap::new(), books: HashMap::new(), kiwoom_gate: UpstreamGate::default(), issue_blocked: HashMap::new(), seats: owner::Seats::default(), modes: BrokerModes::default(), bars: true, next_id: 1 }
    }

    pub fn with_modes(mut self, modes: BrokerModes) -> Cell<L> {
        self.modes = modes;
        self
    }

    pub fn with_bars(mut self, bars: bool) -> Cell<L> {
        self.bars = bars;
        self
    }

    pub(crate) fn modes(&self) -> BrokerModes {
        self.modes
    }

    pub(crate) fn bars(&self) -> bool {
        self.bars
    }

    pub fn config(&self) -> CellConfig {
        self.config
    }

    pub fn len(&self) -> usize {
        self.actors.len()
    }

    pub fn is_empty(&self) -> bool {
        self.actors.is_empty()
    }

    pub(crate) fn kiwoom_permit(&mut self, now_ms: i64) -> Result<Option<Probe>, i64> {
        self.kiwoom_gate.permit(now_ms)
    }

    pub(crate) fn kiwoom_abandon(&mut self, probe: Probe) {
        self.kiwoom_gate.abandon(probe);
    }

    pub(crate) fn kiwoom_closed_until(&self, now_ms: i64) -> Option<i64> {
        self.kiwoom_gate.closed_until(now_ms)
    }

    pub(crate) fn kiwoom_down(&mut self, now_ms: i64, probe: Option<Probe>) -> i64 {
        self.kiwoom_gate.down(now_ms, probe)
    }

    pub(crate) fn kiwoom_up(&mut self, now_ms: i64, probe: Option<Probe>) {
        self.kiwoom_gate.up(now_ms, probe);
    }

    fn issue_blocked_until(&self, lease: LeaseKey, now_ms: i64) -> Option<i64> {
        self.issue_blocked.get(&lease).copied().filter(|until| now_ms < *until)
    }

    fn block_issue(&mut self, lease: LeaseKey, now_ms: i64) {
        self.issue_blocked.retain(|_, until| now_ms < *until);
        self.issue_blocked.insert(lease, now_ms + ISSUE_RETRY_MS);
    }

    pub fn actor(&self, ctx: &TenantCtx) -> Option<&Actor> {
        if ctx.cell() != self.config.id {
            return None;
        }
        self.actors.get(&ctx.account())
    }

    pub fn actor_mut(&mut self, ctx: &TenantCtx) -> Option<&mut Actor> {
        if ctx.cell() != self.config.id {
            return None;
        }
        self.actors.get_mut(&ctx.account())
    }

    fn reserve(&mut self, ctx: &TenantCtx, fingerprints: &[BrokerKeyFingerprint], digests: &[KeyDigest]) -> Result<Reservation, ConnectError> {
        if ctx.cell() != self.config.id {
            return Err(ConnectError::WrongCell);
        }
        let account = ctx.account();
        if self.pending.contains_key(&account) {
            return Err(ConnectError::Busy);
        }
        match self.actors.get_mut(&account) {
            Some(actor) if actor.same_keys(digests) => return Ok(Reservation::Reattached(reply_of(actor))),
            Some(_) => {}
            None => {
                if self.actors.len() + self.pending.len() >= self.config.capacity {
                    return Err(ConnectError::CellFull);
                }
            }
        }
        let id = self.next_id;
        self.next_id += 1;
        let owner = Owner { account, id };
        let mut fresh = Vec::new();
        for fingerprint in fingerprints {
            let lease = LeaseKey::of(fingerprint);
            let free = match self.owners.get(&lease) {
                Some(held) if held.account == account => continue,
                Some(_) => false,
                None => self.leases.acquire(lease, self.config.id),
            };
            if !free {
                self.release_owned(owner, &fresh);
                return Err(ConnectError::KeyInUse);
            }
            self.owners.insert(lease, owner);
            fresh.push(lease);
        }
        self.pending.insert(account, Pending { id, fresh });
        Ok(Reservation::Fresh(id))
    }

    fn release_owned(&mut self, owner: Owner, leases: &[LeaseKey]) {
        self.seats.release_owner(owner);
        for lease in leases {
            if self.owners.get(lease) == Some(&owner) {
                self.owners.remove(lease);
                self.leases.release(*lease, self.config.id);
            }
        }
    }

    fn cancel(&mut self, account: AccountId, id: u64) {
        if self.pending.get(&account).is_some_and(|pending| pending.id == id)
            && let Some(pending) = self.pending.remove(&account)
        {
            self.release_owned(Owner { account, id }, &pending.fresh);
        }
    }

    fn claim(&mut self, owner: Owner, leases: &[LeaseKey]) -> bool {
        for lease in leases {
            let ok = match self.owners.get(lease) {
                Some(held) => held.account == owner.account,
                None => {
                    let got = self.leases.acquire(*lease, self.config.id);
                    if got {
                        self.owners.insert(*lease, owner);
                    }
                    got
                }
            };
            if !ok {
                self.release_owned(owner, leases);
                return false;
            }
        }
        for lease in leases {
            self.owners.insert(*lease, owner);
        }
        true
    }

    fn install(&mut self, account: AccountId, id: u64, slots: Vec<KeySlot>, now_ms: i64) -> Result<ConnectReply, ConnectError> {
        if self.pending.get(&account).is_none_or(|pending| pending.id != id) {
            return Err(ConnectError::Revoked);
        }
        self.pending.remove(&account);
        let owner = Owner { account, id };
        let leases: Vec<LeaseKey> = slots.iter().map(|slot| slot.lease).collect();
        if !self.claim(owner, &leases) {
            return Err(ConnectError::KeyInUse);
        }
        self.seats.reown(owner, &leases);
        let mut actor = Actor::new(account, id, slots, now_ms);
        if let Some(old) = self.actors.remove(&account) {
            actor.inherit(&old);
            let old_leases: Vec<LeaseKey> = old.lease_keys().collect();
            self.release_owned(Owner { account, id: old.owner() }, &old_leases);
        }
        let reply = reply_of(&actor);
        self.actors.insert(account, actor);
        tracing::info!(cell = self.config.id.0, actors = self.actors.len(), "테넌트 Actor가 생겼다");
        Ok(reply)
    }

    pub fn subscribe(&mut self, ctx: &TenantCtx) -> Option<tokio::sync::broadcast::Receiver<contract::gateway::GatewayEvent>> {
        self.actor(ctx)?;
        Some(self.events_of(ctx.account()).subscribe())
    }

    pub(crate) fn events_of(&mut self, account: AccountId) -> tokio::sync::broadcast::Sender<contract::gateway::GatewayEvent> {
        self.events.entry(account).or_insert_with(|| tokio::sync::broadcast::channel(crate::watch::EVENT_BUFFER).0).clone()
    }

    fn remove(&mut self, account: AccountId) -> bool {
        self.events.remove(&account);
        let Some(actor) = self.actors.remove(&account) else { return false };
        let leases: Vec<LeaseKey> = actor.lease_keys().collect();
        self.release_owned(Owner { account, id: actor.owner() }, &leases);
        drop(actor);
        tracing::info!(cell = self.config.id.0, actors = self.actors.len(), "테넌트 Actor가 사라졌다");
        true
    }

    pub fn attach(&mut self, ctx: &TenantCtx) -> Option<ConnectReply> {
        let actor = self.actor_mut(ctx)?;
        actor.attach();
        Some(reply_of(actor))
    }

    pub fn detach(&mut self, ctx: &TenantCtx, now_ms: i64) {
        if let Some(actor) = self.actor_mut(ctx) {
            actor.detach(now_ms);
        }
    }

    pub fn revoke(&mut self, account: AccountId) -> bool {
        let pending = self.pending.remove(&account);
        if let Some(pending) = &pending {
            self.release_owned(Owner { account, id: pending.id }, &pending.fresh);
        }
        self.remove(account) || pending.is_some()
    }

    pub fn expires_at(&self, actor: &Actor) -> Option<i64> {
        let Presence::Detached { since_ms } = actor.presence() else { return None };
        let grace = since_ms + self.config.grace_ms;
        Some(match actor.lease() {
            LeaseUntil::GracePeriod => grace,
            LeaseUntil::MarketClose => grace.max(market_close_on(since_ms)),
        })
    }

    pub(crate) fn book(&mut self, ctx: &TenantCtx, now_ms: i64) -> Option<&mut crate::book::OrderBook> {
        if ctx.cell() != self.config.id {
            return None;
        }
        let book = self.books.entry(ctx.account()).or_insert_with(|| crate::book::OrderBook::new(now_ms));
        book.touch(now_ms);
        Some(book)
    }

    pub fn order_book(&self, ctx: &TenantCtx) -> Option<&crate::book::OrderBook> {
        if ctx.cell() != self.config.id {
            return None;
        }
        self.books.get(&ctx.account())
    }

    pub(crate) fn due_unresolved(&mut self, now_ms: i64) -> Vec<crate::book::Unresolved> {
        let mut due = Vec::new();
        for book in self.books.values_mut() {
            book.expire_unresolved(now_ms);
            book.wake_on_notices(now_ms);
            due.extend(book.due(now_ms));
        }
        due
    }

    pub fn tick(&mut self, now_ms: i64) -> Vec<AccountId> {
        let actors = &self.actors;
        self.books.retain(|account, book| actors.contains_key(account) || now_ms - book.idle_since() < crate::book::ORDER_BOOK_IDLE_MS);
        let expired: Vec<AccountId> = self.actors.values().filter(|actor| self.expires_at(actor).is_some_and(|at| now_ms >= at)).map(Actor::account).collect();
        for account in &expired {
            self.remove(*account);
        }
        expired
    }

    pub fn handle(&mut self, ctx: &TenantCtx, request: GatewayRequest) -> GatewayResponse {
        let id = request.id;
        let Some(actor) = self.actor_mut(ctx) else { return failure(id, GatewayErrorCode::NotConnected) };
        let reply = match request.call {
            GatewayCall::Lease { until } => {
                actor.set_lease(until);
                GatewayReply::Lease { until }
            }
            GatewayCall::ResolveOrder { .. } | GatewayCall::Accounts | GatewayCall::BuyingPower { .. } | GatewayCall::Fills { .. } | GatewayCall::FillsRange { .. } | GatewayCall::Bars { .. } => return failure(id, GatewayErrorCode::Unsupported),
            GatewayCall::Detach => {
                self.remove(ctx.account());
                GatewayReply::Done
            }
            GatewayCall::Balance { .. }
            | GatewayCall::Holdings { .. }
            | GatewayCall::OpenOrders { .. }
            | GatewayCall::WatchAccount { .. }
            | GatewayCall::UnwatchAccount { .. }
            | GatewayCall::Order { .. }
            | GatewayCall::OrderSwitch { .. } => return failure(id, GatewayErrorCode::Unsupported),
        };
        GatewayResponse { id, outcome: GatewayOutcome::Ok { reply } }
    }
}

fn reusable_token(secret: &GatewaySecret, account: AccountId, tokens: &mut Vec<BrokerToken>, broker: Broker, fingerprint: &BrokerKeyFingerprint, now_secs: i64) -> Option<BrokerToken> {
    let at = tokens.iter().position(|token| token.broker == broker && token.key_fingerprint == *fingerprint && token.expires_at > now_secs + TOKEN_REUSE_MARGIN_SECS && secret.verify(account, token))?;
    Some(tokens.swap_remove(at))
}

fn slot(key: BrokerKey, fingerprint: BrokerKeyFingerprint, digest: KeyDigest, token: BrokerToken) -> KeySlot {
    AnyAdapter::of(key.broker).open(key, fingerprint, digest, token)
}

struct PendingGuard<'a, L: LeaseTable> {
    cell: &'a Mutex<Cell<L>>,
    account: AccountId,
    id: u64,
    armed: bool,
}

impl<L: LeaseTable> Drop for PendingGuard<'_, L> {
    fn drop(&mut self) {
        if self.armed {
            self.cell.lock().expect("셀 잠금").cancel(self.account, self.id);
        }
    }
}

fn elapsed_since(now_ms: i64, started: tokio::time::Instant) -> i64 {
    now_ms.saturating_add(i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX))
}

async fn issue_unless_blocked<L: LeaseTable, B: BrokerPort>(cell: &Mutex<Cell<L>>, broker: &B, key: &BrokerKey, lease: LeaseKey, now_ms: i64) -> Result<crate::broker::IssuedToken, BrokerFailure> {
    let guards_upstream = AnyAdapter::of(key.broker).guards_upstream();
    if guards_upstream && cell.lock().expect("셀 잠금").issue_blocked_until(lease, now_ms).is_some() {
        return Err(BrokerFailure::UpstreamDown);
    }
    let asked_at = tokio::time::Instant::now();
    let result = broker.issue_token(key).await;
    if guards_upstream {
        let now_ms = elapsed_since(now_ms, asked_at);
        let mut guard = cell.lock().expect("셀 잠금");
        match &result {
            Ok(_) => guard.kiwoom_up(now_ms, None),
            Err(BrokerFailure::UpstreamDown) => {
                guard.block_issue(lease, now_ms);
                guard.kiwoom_down(now_ms, None);
            }
            Err(_) => {}
        }
    }
    result
}

pub async fn connect<L: LeaseTable, B: BrokerPort>(cell: &Mutex<Cell<L>>, broker: &B, ctx: &TenantCtx, bundle: KeyBundle, now_ms: i64) -> Result<Connected, ConnectError> {
    bundle.validate().map_err(|_| ConnectError::InvalidKeys)?;
    let KeyBundle { keys, tokens, .. } = bundle;
    connect_keys(cell, broker, ctx, keys, tokens, now_ms).await
}

pub async fn connect_keys<L: LeaseTable, B: BrokerPort>(cell: &Mutex<Cell<L>>, broker: &B, ctx: &TenantCtx, keys: Vec<BrokerKey>, tokens: Vec<BrokerToken>, now_ms: i64) -> Result<Connected, ConnectError> {
    let connected = connect_enabled_keys(cell, broker, ctx, keys, tokens, now_ms).await;
    flush_releases(cell).await;
    connected
}

async fn connect_enabled_keys<L: LeaseTable, B: BrokerPort>(cell: &Mutex<Cell<L>>, broker: &B, ctx: &TenantCtx, mut keys: Vec<BrokerKey>, mut tokens: Vec<BrokerToken>, now_ms: i64) -> Result<Connected, ConnectError> {
    let account = ctx.account();
    let modes = cell.lock().expect("셀 잠금").modes();
    let offered = keys.len();
    keys.retain(|key| modes.of(key.broker) != GatewayMode::Off);
    if offered > 0 && keys.is_empty() {
        return Err(ConnectError::Broker { code: GatewayErrorCode::Unsupported, refusal: None });
    }
    let fingerprints: Vec<BrokerKeyFingerprint> = keys.iter().map(BrokerKey::fingerprint).collect();
    let (secret, reservation) = {
        let mut guard = cell.lock().expect("셀 잠금");
        let secret = guard.secret.clone();
        let digests: Vec<KeyDigest> = keys.iter().map(|key| secret.key_digest(key)).collect();
        (secret, guard.reserve(ctx, &fingerprints, &digests)?)
    };
    let mut guard = match reservation {
        Reservation::Reattached(reply) => return Ok(Connected { reply, token_return: TokenReturn { tokens: Vec::new() }, issued: 0 }),
        Reservation::Fresh(id) => PendingGuard { cell, account, id, armed: true },
    };
    let now_secs = now_ms.div_euclid(1000);
    let connect_started = tokio::time::Instant::now();
    let wanted: Vec<(Broker, BrokerKeyFingerprint)> = keys.iter().zip(&fingerprints).map(|(key, print)| (key.broker, *print)).collect();
    owner::claim_seats(cell, Owner { account, id: guard.id }, &wanted, &|| elapsed_since(now_ms, connect_started)).await?;
    let mut slots = Vec::with_capacity(keys.len());
    let mut returned = Vec::new();
    for (key, fingerprint) in keys.into_iter().zip(fingerprints) {
        let digest = secret.key_digest(&key);
        let token = match reusable_token(&secret, account, &mut tokens, key.broker, &fingerprint, now_secs) {
            Some(token) => token,
            None => match issue_unless_blocked(cell, broker, &key, LeaseKey::of(&fingerprint), elapsed_since(now_ms, connect_started)).await {
                Ok(issued) => {
                    let proof = secret.prove(account, key.broker, &fingerprint, &issued.access_token, issued.approval_key.as_ref(), issued.expires_at);
                    let token = BrokerToken { broker: key.broker, key_fingerprint: fingerprint, access_token: issued.access_token, approval_key: issued.approval_key, expires_at: issued.expires_at, proof };
                    returned.push(token.clone());
                    token
                }
                Err(failure) => {
                    drop(guard);
                    tracing::warn!(broker = ?key.broker, code = ?failure.code(), refusal = ?failure.refusal(), "토큰을 발급받지 못했다");
                    return Err(ConnectError::Broker { code: failure.code(), refusal: failure.refusal() });
                }
            },
        };
        slots.push(slot(key, fingerprint, digest, token));
    }
    let issued = returned.len();
    guard.armed = false;
    let installed = cell.lock().expect("셀 잠금").install(account, guard.id, slots, now_ms);
    let reply = installed?;
    Ok(Connected { reply, token_return: TokenReturn { tokens: returned }, issued })
}
