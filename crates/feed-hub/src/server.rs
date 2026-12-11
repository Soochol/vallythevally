use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use contract::SymbolCode;
use contract::feed::{FeedClientMessage, FeedCloseReason};
use contract::ingest::{HubDemand, HubId, IngestEvent};
use contract::serving::{AccountRevoker, FEED_CONNECTION_CAP};
use contract::ticket::{AccountId, TicketPublicKey, TicketTarget};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant, MissedTickBehavior, interval, interval_at};

use crate::hub::{ConnId, Hub, HubConfig};
use crate::outbox::{Outbound, Outbox};
use crate::stats::HubStats;

pub const BATCH_INTERVAL: Duration = Duration::from_millis(100);
pub const CLIENT_MESSAGE_BYTES: usize = 4096;
pub const SEND_TIMEOUT: Duration = Duration::from_secs(10);
pub const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(30);
pub const DEFAULT_MAX_CONNECTIONS: NonZeroUsize = FEED_CONNECTION_CAP;
pub const DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT: NonZeroUsize = NonZeroUsize::new(5).unwrap();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectionLimits {
    pub max_connections: NonZeroUsize,
    pub max_connections_per_account: NonZeroUsize,
}

impl Default for ConnectionLimits {
    fn default() -> ConnectionLimits {
        ConnectionLimits { max_connections: DEFAULT_MAX_CONNECTIONS, max_connections_per_account: DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT }
    }
}

pub enum HubCommand {
    Connect(ConnId, AccountId, Outbox),
    Disconnect(ConnId),
    Message(ConnId, FeedClientMessage),
    Collected(Arc<HashSet<SymbolCode>>),
    Revoke(AccountId),
    CloseAll(FeedCloseReason),
}

#[derive(Clone)]
pub struct HubHandle {
    id: HubId,
    commands: mpsc::Sender<HubCommand>,
    next: Arc<AtomicU64>,
    stats: Arc<HubStats>,
}

impl HubHandle {
    pub fn id(&self) -> HubId {
        self.id
    }

    fn next_id(&self) -> ConnId {
        ConnId(self.next.fetch_add(1, Ordering::Relaxed))
    }

    pub fn stats(&self) -> Arc<HubStats> {
        self.stats.clone()
    }

    pub async fn close_all(&self, reason: FeedCloseReason) -> bool {
        self.commands.send(HubCommand::CloseAll(reason)).await.is_ok()
    }

    pub async fn send_collected(&self, collected: Arc<HashSet<SymbolCode>>) -> bool {
        self.commands.send(HubCommand::Collected(collected)).await.is_ok()
    }
}

impl AccountRevoker for HubHandle {
    fn revoke(&self, account: AccountId) {
        if let Err(mpsc::error::TrySendError::Full(command)) = self.commands.try_send(HubCommand::Revoke(account)) {
            let commands = self.commands.clone();
            tokio::spawn(async move {
                let _ = commands.send(command).await;
            });
        }
    }
}

fn epoch_seed() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |elapsed| u64::try_from(elapsed.as_nanos()).unwrap_or(u64::MAX))
}

pub fn spawn_hub(id: HubId, mut config: HubConfig, mut ingest: mpsc::Receiver<IngestEvent>, demand: mpsc::Sender<HubDemand>) -> (HubHandle, JoinHandle<()>) {
    if config.epoch_seed == 0 {
        config.epoch_seed = epoch_seed() ^ (u64::from(id.0) << 48);
    }
    let (commands, mut command_rx) = mpsc::channel(4096);
    let mut hub = Hub::new(config);
    let stats = hub.stats();
    let task = tokio::spawn(async move {
        let mut tick = interval(BATCH_INTERVAL);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                command = command_rx.recv() => match command {
                    Some(HubCommand::Connect(conn, account, outbox)) => hub.connect(conn, account, outbox),
                    Some(HubCommand::Disconnect(conn)) => hub.disconnect(conn),
                    Some(HubCommand::Message(conn, message)) => hub.client_message(conn, message),
                    Some(HubCommand::Collected(collected)) => hub.set_collected(collected),
                    Some(HubCommand::Revoke(account)) => hub.close_account(account, FeedCloseReason::AccountRevoked),
                    Some(HubCommand::CloseAll(reason)) => hub.close_all(reason),
                    None => return,
                },
                Some(event) = ingest.recv() => hub.ingest(event),
                _ = tick.tick() => {
                    hub.flush();
                    if let Some(keys) = hub.pending_demand()
                        && demand.try_send(HubDemand { hub: id, keys: keys.iter().cloned().collect() }).is_ok()
                    {
                        hub.demand_delivered(keys);
                    }
                }
            }
        }
    });
    (HubHandle { id, commands, next: Arc::new(AtomicU64::new(1)), stats }, task)
}

pub trait Now: Send + Sync + 'static {
    fn unix_secs(&self) -> i64;
}

pub struct SystemNow;

impl Now for SystemNow {
    fn unix_secs(&self) -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX))
    }
}

#[derive(Clone)]
struct ConnectionSlots {
    max_connections: NonZeroUsize,
    max_connections_per_account: NonZeroUsize,
    inner: Arc<Mutex<SlotCounts>>,
}

#[derive(Default)]
struct SlotCounts {
    total: usize,
    counts: HashMap<AccountId, usize>,
    rejected_global: u64,
}

enum AcquireError {
    PerAccount,
    Global { active: usize, max_connections: usize, rejected: u64 },
}

struct HealthSnapshot {
    connections: usize,
    max_connections: usize,
    rejected_connections: u64,
}

struct ConnectionSlot {
    account: AccountId,
    inner: Arc<Mutex<SlotCounts>>,
}

impl ConnectionSlots {
    fn new(limits: ConnectionLimits) -> ConnectionSlots {
        ConnectionSlots { max_connections: limits.max_connections, max_connections_per_account: limits.max_connections_per_account, inner: Arc::new(Mutex::new(SlotCounts::default())) }
    }

    fn acquire(&self, account: AccountId) -> Result<ConnectionSlot, AcquireError> {
        let mut state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = state.counts.get(&account).copied().unwrap_or(0);
        if current >= self.max_connections_per_account.get() {
            return Err(AcquireError::PerAccount);
        }
        if state.total >= self.max_connections.get() {
            state.rejected_global += 1;
            return Err(AcquireError::Global { active: state.total, max_connections: self.max_connections.get(), rejected: state.rejected_global });
        }
        state.total += 1;
        state.counts.insert(account, current + 1);
        Ok(ConnectionSlot { account, inner: Arc::clone(&self.inner) })
    }

    fn health(&self) -> HealthSnapshot {
        let state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        HealthSnapshot { connections: state.total, max_connections: self.max_connections.get(), rejected_connections: state.rejected_global }
    }
}

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        let mut state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.total -= 1;
        if let Some(count) = state.counts.get_mut(&self.account) {
            *count -= 1;
            if *count == 0 {
                state.counts.remove(&self.account);
            }
        }
    }
}

struct ServerState {
    hub: HubHandle,
    ticket_key: TicketPublicKey,
    now: Box<dyn Now>,
    slots: ConnectionSlots,
}

#[derive(Deserialize)]
struct FeedQuery {
    ticket: String,
}

pub struct FeedRoutes {
    pub public: Router,
    pub health: Router,
}

pub fn routes(hub: HubHandle, ticket_key: TicketPublicKey, now: impl Now, limits: ConnectionLimits) -> FeedRoutes {
    let state = Arc::new(ServerState { hub, ticket_key, now: Box::new(now), slots: ConnectionSlots::new(limits) });
    FeedRoutes {
        public: Router::new().route("/v1/feed", get(upgrade)).with_state(state.clone()),
        health: Router::new().route("/internal/v1/health", get(health)).with_state(state),
    }
}

pub fn router(hub: HubHandle, ticket_key: TicketPublicKey, now: impl Now, limits: ConnectionLimits) -> Router {
    routes(hub, ticket_key, now, limits).public
}

async fn health(State(state): State<Arc<ServerState>>) -> impl IntoResponse {
    let snapshot = state.slots.health();
    axum::Json(serde_json::json!({
        "hub": state.hub.id().0,
        "connections": snapshot.connections,
        "maxConnections": snapshot.max_connections,
        "rejectedConnections": snapshot.rejected_connections,
        "stats": state.hub.stats().status(),
    }))
}

async fn upgrade(State(state): State<Arc<ServerState>>, query: Result<Query<FeedQuery>, QueryRejection>, ws: WebSocketUpgrade) -> Response {
    let Ok(Query(query)) = query else { return StatusCode::UNAUTHORIZED.into_response() };
    let Ok(claims) = state.ticket_key.verify(&query.ticket, TicketTarget::Rt, state.now.unix_secs()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let slot = match state.slots.acquire(claims.account()) {
        Ok(slot) => slot,
        Err(AcquireError::PerAccount) => return ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(reject_limit),
        Err(AcquireError::Global { active, max_connections, rejected }) => {
            tracing::warn!(active, max_connections, rejected, "전체 동시 접속 상한에 닿아 연결을 거절했다");
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
    };
    let hub = state.hub.clone();
    ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(move |socket| serve(socket, hub, slot))
}

async fn reject_limit(mut socket: WebSocket) {
    let (code, reason) = close_code(FeedCloseReason::ConnectionLimit);
    let _ = tokio::time::timeout(SEND_TIMEOUT, socket.send(Message::Close(Some(CloseFrame { code, reason: reason.into() })))).await;
}

pub fn close_code(reason: FeedCloseReason) -> (u16, &'static str) {
    match reason {
        FeedCloseReason::SlowConsumer => (4008, "slow_consumer"),
        FeedCloseReason::TicketExpired => (4001, "ticket_expired"),
        FeedCloseReason::ServerShutdown => (1001, "server_shutdown"),
        FeedCloseReason::ConnectionLimit => (4029, "connection_limit"),
        FeedCloseReason::AccountRevoked => (4003, "account_revoked"),
    }
}

async fn serve(socket: WebSocket, hub: HubHandle, slot: ConnectionSlot) {
    let id = hub.next_id();
    let outbox = Outbox::default();
    if hub.commands.send(HubCommand::Connect(id, slot.account, outbox.clone())).await.is_err() {
        return;
    }
    let (mut sink, mut source) = socket.split();
    let writer_outbox = outbox.clone();
    let writer = tokio::spawn(async move {
        let mut keepalive = interval_at(Instant::now() + KEEPALIVE_INTERVAL, KEEPALIVE_INTERVAL);
        keepalive.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            while let Some(item) = writer_outbox.pop() {
                let message = match item {
                    Outbound::Text(text) => Message::Text(text.into()),
                    Outbound::Binary(bytes) => Message::Binary(bytes),
                    Outbound::Close(reason) => {
                        let (code, text) = close_code(reason);
                        let _ = sink.send(Message::Close(Some(CloseFrame { code, reason: text.into() }))).await;
                        return;
                    }
                };
                if !matches!(tokio::time::timeout(SEND_TIMEOUT, sink.send(message)).await, Ok(Ok(()))) {
                    return;
                }
            }
            tokio::select! {
                () = writer_outbox.ready() => {}
                _ = keepalive.tick() => {
                    if !matches!(tokio::time::timeout(SEND_TIMEOUT, sink.send(Message::Ping(Default::default()))).await, Ok(Ok(()))) {
                        return;
                    }
                }
            }
        }
    });
    let commands = hub.commands.clone();
    let reader = async move {
        while let Some(Ok(message)) = source.next().await {
            let parsed = match message {
                Message::Text(text) => serde_json::from_str::<FeedClientMessage>(&text).ok(),
                Message::Ping(_) | Message::Pong(_) => continue,
                Message::Binary(_) | Message::Close(_) => return,
            };
            let Some(parsed) = parsed else { return };
            if commands.send(HubCommand::Message(id, parsed)).await.is_err() {
                return;
            }
        }
    };
    let mut writer = writer;
    tokio::select! {
        () = reader => writer.abort(),
        _ = &mut writer => {}
    }
    drop(slot);
    let _ = hub.commands.send(HubCommand::Disconnect(id)).await;
}
