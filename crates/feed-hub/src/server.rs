use std::collections::{HashMap, HashSet};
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
use contract::ticket::{AccountId, TicketPublicKey, TicketTarget};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Duration, MissedTickBehavior, interval};

use crate::hub::{ConnId, Hub, HubConfig};
use crate::outbox::{Outbound, Outbox};
use crate::stats::HubStats;

pub const BATCH_INTERVAL: Duration = Duration::from_millis(100);
pub const CLIENT_MESSAGE_BYTES: usize = 4096;
pub const SEND_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT: usize = 5;

pub enum HubCommand {
    Connect(ConnId, AccountId, Outbox),
    Disconnect(ConnId),
    Message(ConnId, FeedClientMessage),
    Collected(Arc<HashSet<SymbolCode>>),
}

#[derive(Clone)]
pub struct HubHandle {
    commands: mpsc::Sender<HubCommand>,
    next: Arc<AtomicU64>,
    stats: Arc<HubStats>,
}

impl HubHandle {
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
    (HubHandle { commands, next: Arc::new(AtomicU64::new(1)), stats }, task)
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
    limit: usize,
    counts: Arc<Mutex<HashMap<AccountId, usize>>>,
}

struct ConnectionSlot {
    account: AccountId,
    counts: Arc<Mutex<HashMap<AccountId, usize>>>,
}

impl ConnectionSlots {
    fn new(limit: usize) -> ConnectionSlots {
        ConnectionSlots { limit, counts: Arc::new(Mutex::new(HashMap::new())) }
    }

    fn acquire(&self, account: AccountId) -> Option<ConnectionSlot> {
        let mut counts = self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = counts.get(&account).copied().unwrap_or(0);
        if current >= self.limit {
            return None;
        }
        counts.insert(account, current + 1);
        Some(ConnectionSlot { account, counts: Arc::clone(&self.counts) })
    }
}

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        let mut counts = self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = counts.get_mut(&self.account) {
            *count -= 1;
            if *count == 0 {
                counts.remove(&self.account);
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

pub fn router(hub: HubHandle, ticket_key: TicketPublicKey, now: impl Now, max_connections_per_account: usize) -> Router {
    let state = Arc::new(ServerState { hub, ticket_key, now: Box::new(now), slots: ConnectionSlots::new(max_connections_per_account) });
    Router::new().route("/v1/feed", get(upgrade)).with_state(state)
}

async fn upgrade(State(state): State<Arc<ServerState>>, query: Result<Query<FeedQuery>, QueryRejection>, ws: WebSocketUpgrade) -> Response {
    let Ok(Query(query)) = query else { return StatusCode::UNAUTHORIZED.into_response() };
    let Ok(claims) = state.ticket_key.verify(&query.ticket, TicketTarget::Rt, state.now.unix_secs()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(slot) = state.slots.acquire(claims.account()) else {
        return ws.max_message_size(CLIENT_MESSAGE_BYTES).on_upgrade(reject_limit);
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
            writer_outbox.ready().await;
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
