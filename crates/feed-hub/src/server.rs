use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fmt;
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
use contract::ticket::{TicketPublicKey, TicketTarget};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant, MissedTickBehavior, interval, interval_at};

use crate::hub::{ConnId, Hub, HubConfig};
use crate::outbox::{Outbound, Outbox};
use crate::quota::Subscriber;
use crate::stats::HubStats;

pub const UPKEEP_INTERVAL: Duration = Duration::from_millis(100);
pub const INGEST_DRAIN: usize = 256;
pub const WRITES_PER_FLUSH: usize = 64;
pub const CLIENT_MESSAGE_BYTES: usize = 4096;
pub const SEND_TIMEOUT: Duration = Duration::from_secs(10);
pub const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(30);
pub const DEFAULT_MAX_CONNECTIONS: NonZeroUsize = NonZeroUsize::new(300).unwrap();
pub const DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT: NonZeroUsize = NonZeroUsize::new(5).unwrap();
pub const DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS: NonZeroUsize = NonZeroUsize::new(10).unwrap();
pub const DEFAULT_MAX_VISITOR_CONNECTIONS: usize = 150;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectionLimits {
    pub max_connections: NonZeroUsize,
    pub max_connections_per_account: NonZeroUsize,
    pub max_visitor_connections_per_address: NonZeroUsize,
    pub max_visitor_connections: Option<NonZeroUsize>,
}

impl ConnectionLimits {
    pub fn visitor_capacity(&self) -> usize {
        let total = self.max_connections.get();
        match self.max_visitor_connections {
            Some(visitors) => visitors.get().min(total - 1),
            None => DEFAULT_MAX_VISITOR_CONNECTIONS.min(total / 2),
        }
    }
}

impl Default for ConnectionLimits {
    fn default() -> ConnectionLimits {
        ConnectionLimits {
            max_connections: DEFAULT_MAX_CONNECTIONS,
            max_connections_per_account: DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT,
            max_visitor_connections_per_address: DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS,
            max_visitor_connections: None,
        }
    }
}

pub enum HubCommand {
    Connect(ConnId, Subscriber, Outbox),
    Disconnect(ConnId),
    Message(ConnId, FeedClientMessage),
    Collected(Arc<HashSet<SymbolCode>>),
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

    pub async fn send_collected(&self, collected: Arc<HashSet<SymbolCode>>) -> bool {
        self.commands.send(HubCommand::Collected(collected)).await.is_ok()
    }
}

fn unix_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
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
        let mut tick = interval(UPKEEP_INTERVAL);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                command = command_rx.recv() => match command {
                    Some(HubCommand::Connect(conn, subscriber, outbox)) => hub.connect(conn, subscriber, outbox),
                    Some(HubCommand::Disconnect(conn)) => hub.disconnect(conn),
                    Some(HubCommand::Message(conn, message)) => hub.client_message(conn, message),
                    Some(HubCommand::Collected(collected)) => hub.set_collected(collected),
                    None => return,
                },
                Some(event) = ingest.recv() => {
                    hub.ingest(event);
                    for _ in 1..INGEST_DRAIN {
                        let Ok(event) = ingest.try_recv() else { break };
                        hub.ingest(event);
                    }
                }
                _ = tick.tick() => {
                    hub.flush();
                    if let Some(keys) = hub.pending_demand()
                        && demand.try_send(HubDemand { hub: id, keys: keys.iter().cloned().collect() }).is_ok()
                    {
                        hub.demand_delivered(keys);
                    }
                }
            }
            hub.flush_ready();
            hub.count_queued_frames(unix_ms());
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
    limits: ConnectionLimits,
    inner: Arc<Mutex<SlotCounts>>,
}

#[derive(Default)]
struct SlotCounts {
    total: usize,
    visitors: usize,
    counts: HashMap<Subscriber, usize>,
    rejected_global: u64,
    rejected_visitors: u64,
}

enum AcquireError {
    PerAccount,
    Global { active: usize, max_connections: usize, rejected: u64 },
    PerVisitorAddress,
    VisitorCapacity { active: usize, visitors: usize, rejected: u64 },
}

struct HealthSnapshot {
    connections: usize,
    max_connections: usize,
    rejected_connections: u64,
    visitor_connections: usize,
    max_visitor_connections: usize,
    max_visitor_connections_per_address: usize,
    rejected_visitor_connections: u64,
}

struct ConnectionSlot {
    subscriber: Subscriber,
    inner: Arc<Mutex<SlotCounts>>,
}

impl ConnectionSlots {
    fn new(limits: ConnectionLimits) -> ConnectionSlots {
        ConnectionSlots { limits, inner: Arc::new(Mutex::new(SlotCounts::default())) }
    }

    fn acquire(&self, subscriber: Subscriber) -> Result<ConnectionSlot, AcquireError> {
        let mut state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = state.counts.get(&subscriber).copied().unwrap_or(0);
        let full = state.total >= self.limits.max_connections.get();
        match subscriber {
            Subscriber::Account(_) => {
                if current >= self.limits.max_connections_per_account.get() {
                    return Err(AcquireError::PerAccount);
                }
                if full {
                    state.rejected_global += 1;
                    return Err(AcquireError::Global { active: state.total, max_connections: self.limits.max_connections.get(), rejected: state.rejected_global });
                }
            }
            Subscriber::Visitor(_) => {
                if current >= self.limits.max_visitor_connections_per_address.get() {
                    state.rejected_visitors += 1;
                    return Err(AcquireError::PerVisitorAddress);
                }
                if full || state.visitors >= self.limits.visitor_capacity() {
                    state.rejected_visitors += 1;
                    return Err(AcquireError::VisitorCapacity { active: state.total, visitors: state.visitors, rejected: state.rejected_visitors });
                }
                state.visitors += 1;
            }
        }
        state.total += 1;
        state.counts.insert(subscriber, current + 1);
        Ok(ConnectionSlot { subscriber, inner: Arc::clone(&self.inner) })
    }

    fn health(&self) -> HealthSnapshot {
        let state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        HealthSnapshot {
            connections: state.total,
            max_connections: self.limits.max_connections.get(),
            rejected_connections: state.rejected_global,
            visitor_connections: state.visitors,
            max_visitor_connections: self.limits.visitor_capacity(),
            max_visitor_connections_per_address: self.limits.max_visitor_connections_per_address.get(),
            rejected_visitor_connections: state.rejected_visitors,
        }
    }
}

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        let mut state = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.total -= 1;
        if matches!(self.subscriber, Subscriber::Visitor(_)) {
            state.visitors -= 1;
        }
        if let Some(count) = state.counts.get_mut(&self.subscriber) {
            *count -= 1;
            if *count == 0 {
                state.counts.remove(&self.subscriber);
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

pub fn router(hub: HubHandle, ticket_key: TicketPublicKey, now: impl Now, limits: ConnectionLimits) -> Router {
    let state = Arc::new(ServerState { hub, ticket_key, now: Box::new(now), slots: ConnectionSlots::new(limits) });
    Router::new().route("/v1/feed", get(upgrade)).route("/internal/v1/health", get(health)).with_state(state)
}

async fn health(State(state): State<Arc<ServerState>>) -> impl IntoResponse {
    let snapshot = state.slots.health();
    axum::Json(serde_json::json!({
        "hub": state.hub.id().0,
        "connections": snapshot.connections,
        "maxConnections": snapshot.max_connections,
        "rejectedConnections": snapshot.rejected_connections,
        "visitorConnections": snapshot.visitor_connections,
        "maxVisitorConnections": snapshot.max_visitor_connections,
        "maxVisitorConnectionsPerAddress": snapshot.max_visitor_connections_per_address,
        "rejectedVisitorConnections": snapshot.rejected_visitor_connections,
        "stats": state.hub.stats().status(),
    }))
}

async fn upgrade(State(state): State<Arc<ServerState>>, query: Result<Query<FeedQuery>, QueryRejection>, ws: WebSocketUpgrade) -> Response {
    let Ok(Query(query)) = query else { return StatusCode::UNAUTHORIZED.into_response() };
    let Ok(claims) = state.ticket_key.verify(&query.ticket, TicketTarget::Rt, state.now.unix_secs()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let slot = match state.slots.acquire(claims.holder().into()) {
        Ok(slot) => slot,
        Err(AcquireError::PerAccount | AcquireError::PerVisitorAddress) => return ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(reject_limit),
        Err(AcquireError::VisitorCapacity { active, visitors, rejected }) => {
            tracing::warn!(active, visitors, rejected, "방문자 동시 접속 상한에 닿아 연결을 거절했다");
            return ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(reject_limit);
        }
        Err(AcquireError::Global { active, max_connections, rejected }) => {
            tracing::warn!(active, max_connections, rejected, "전체 동시 접속 상한에 닿아 연결을 거절했다");
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
    };
    let hub = state.hub.clone();
    ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(move |socket| serve(socket, hub, slot))
}

struct CloseOutcome {
    code: Option<u16>,
    reason: Cow<'static, str>,
}

impl CloseOutcome {
    fn borrowed(code: Option<u16>, reason: &'static str) -> CloseOutcome {
        CloseOutcome { code, reason: Cow::Borrowed(reason) }
    }
}

struct CodeDisplay(Option<u16>);

impl fmt::Display for CodeDisplay {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0 {
            Some(code) => write!(f, "{code}"),
            None => f.write_str("none"),
        }
    }
}

fn log_ws_close(conn: Option<ConnId>, outcome: &CloseOutcome, duration_ms: u64) {
    match conn {
        Some(id) => tracing::info!(conn = id.0, code = %CodeDisplay(outcome.code), reason = ?outcome.reason.as_ref(), duration_ms, "브라우저 WebSocket 연결이 종료됐다"),
        None => tracing::info!(code = %CodeDisplay(outcome.code), reason = ?outcome.reason.as_ref(), duration_ms, "브라우저 WebSocket 연결이 종료됐다"),
    }
}

async fn timed<E>(operation: impl Future<Output = Result<(), E>>, error_reason: &'static str, timeout_reason: &'static str) -> Option<CloseOutcome> {
    match tokio::time::timeout(SEND_TIMEOUT, operation).await {
        Ok(Ok(())) => None,
        Ok(Err(_)) => Some(CloseOutcome::borrowed(None, error_reason)),
        Err(_) => Some(CloseOutcome::borrowed(None, timeout_reason)),
    }
}

async fn reject_limit(mut socket: WebSocket) {
    let (code, reason) = close_code(FeedCloseReason::ConnectionLimit);
    let _ = tokio::time::timeout(SEND_TIMEOUT, socket.send(Message::Close(Some(CloseFrame { code, reason: reason.into() })))).await;
    log_ws_close(None, &CloseOutcome::borrowed(Some(code), reason), 0);
}

pub fn close_code(reason: FeedCloseReason) -> (u16, &'static str) {
    match reason {
        FeedCloseReason::SlowConsumer => (4008, "slow_consumer"),
        FeedCloseReason::TicketExpired => (4001, "ticket_expired"),
        FeedCloseReason::ServerShutdown => (1001, "server_shutdown"),
        FeedCloseReason::ConnectionLimit => (4029, "connection_limit"),
    }
}

fn count_written(stats: &HubStats, queued_at: &mut Vec<std::time::Instant>) {
    for at in queued_at.drain(..) {
        stats.count_queued_to_written(u64::try_from(at.elapsed().as_millis()).unwrap_or(u64::MAX));
    }
}

async fn serve(socket: WebSocket, hub: HubHandle, slot: ConnectionSlot) {
    let id = hub.next_id();
    let outbox = Outbox::default();
    if hub.commands.send(HubCommand::Connect(id, slot.subscriber, outbox.clone())).await.is_err() {
        return;
    }
    let started = Instant::now();
    let (mut sink, mut source) = socket.split();
    let writer_outbox = outbox.clone();
    let writer_stats = hub.stats();
    let writer = tokio::spawn(async move {
        let mut keepalive = interval_at(Instant::now() + KEEPALIVE_INTERVAL, KEEPALIVE_INTERVAL);
        keepalive.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            let mut unflushed = Vec::with_capacity(WRITES_PER_FLUSH);
            while let Some(queued) = writer_outbox.pop_queued() {
                let message = match queued.item {
                    Outbound::Text(text) => Message::Text(text.into()),
                    Outbound::Binary(bytes) => Message::Binary(bytes),
                    Outbound::Close(reason) => {
                        let (code, text) = close_code(reason);
                        let _ = sink.send(Message::Close(Some(CloseFrame { code, reason: text.into() }))).await;
                        return CloseOutcome::borrowed(Some(code), text);
                    }
                };
                if let Some(outcome) = timed(sink.feed(message), "send_error", "send_timeout").await {
                    return outcome;
                }
                unflushed.push(queued.queued_at);
                if unflushed.len() == WRITES_PER_FLUSH {
                    if let Some(outcome) = timed(sink.flush(), "send_error", "send_timeout").await {
                        return outcome;
                    }
                    count_written(&writer_stats, &mut unflushed);
                }
            }
            if !unflushed.is_empty() {
                if let Some(outcome) = timed(sink.flush(), "send_error", "send_timeout").await {
                    return outcome;
                }
                count_written(&writer_stats, &mut unflushed);
            }
            tokio::select! {
                () = writer_outbox.ready() => {}
                _ = keepalive.tick() => {
                    if let Some(outcome) = timed(sink.send(Message::Ping(Default::default())), "ping_error", "ping_timeout").await {
                        return outcome;
                    }
                }
            }
        }
    });
    let commands = hub.commands.clone();
    let reader = async move {
        loop {
            let message = match source.next().await {
                Some(Ok(message)) => message,
                Some(Err(err)) => return CloseOutcome { code: None, reason: Cow::Owned(format!("read_error: {err}")) },
                None => return CloseOutcome::borrowed(None, "eof"),
            };
            let parsed = match message {
                Message::Text(text) => match serde_json::from_str::<FeedClientMessage>(&text) {
                    Ok(parsed) => parsed,
                    Err(_) => return CloseOutcome::borrowed(None, "invalid_message"),
                },
                Message::Ping(_) | Message::Pong(_) => continue,
                Message::Binary(_) => return CloseOutcome::borrowed(None, "unexpected_binary"),
                Message::Close(Some(frame)) => {
                    let reason = if frame.reason.is_empty() { Cow::Borrowed("peer_close") } else { Cow::Owned(frame.reason.to_string()) };
                    return CloseOutcome { code: Some(frame.code), reason };
                }
                Message::Close(None) => return CloseOutcome::borrowed(None, "peer_close_no_frame"),
            };
            if commands.send(HubCommand::Message(id, parsed)).await.is_err() {
                return CloseOutcome::borrowed(None, "hub_stopped");
            }
        }
    };
    let mut writer = writer;
    let outcome = tokio::select! {
        outcome = reader => {
            writer.abort();
            outcome
        }
        result = &mut writer => result.unwrap_or_else(|_| CloseOutcome::borrowed(None, "writer_aborted")),
    };
    let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    log_ws_close(Some(id), &outcome, duration_ms);
    drop(slot);
    let _ = hub.commands.send(HubCommand::Disconnect(id)).await;
}
