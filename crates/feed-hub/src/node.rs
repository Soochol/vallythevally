use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::sync::Arc;

use contract::feed::FeedCloseReason;
use contract::ingest::{HubDemand, HubId};
use contract::serving::ServingPorts;
use contract::ticket::TicketPublicKey;
use feed_ingest::{IngestCommand, TapConfig, WHALE_LINK_STALE_TIMEOUT, WHALE_POLL_INTERVAL, spawn_tap, spawn_whale_producer};
use tokio::sync::{mpsc, watch};

use crate::collected::{COLLECTED_POLL, spawn_collected_watcher};
use crate::quota::DEFAULT_ACCOUNT_SYMBOLS;
use crate::server::{ConnectionLimits, DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT, SystemNow, routes, spawn_hub};
use crate::HubConfig;

pub const DEFAULT_BIND: &str = "127.0.0.1:8792";
pub const MAX_KEY_CAPACITY: usize = 1000;
pub const ENV_PREFIX: &str = "TIKK_FEED_";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeError(pub String);

impl std::fmt::Display for NodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NodeError {}

const CHANNEL: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HealthRoute {
    SharedWithFeed,
    Separate(SocketAddr),
    Off,
}

pub struct NodeSettings {
    pub tap_dir: PathBuf,
    pub bind: SocketAddr,
    pub hub: HubId,
    pub ticket_key: TicketPublicKey,
    pub max_connections: NonZeroUsize,
    pub max_connections_per_account: NonZeroUsize,
    pub shared_dir: Option<PathBuf>,
    pub account_symbols: usize,
    pub collector_plan_dir: PathBuf,
    pub health: HealthRoute,
}

fn fail<T>(message: impl Into<String>) -> Result<T, NodeError> {
    Err(NodeError(message.into()))
}

fn positive(value: Option<&str>, name: &str, default: NonZeroUsize) -> Result<NonZeroUsize, NodeError> {
    match value {
        None => Ok(default),
        Some(text) => text.parse::<NonZeroUsize>().map_err(|_| NodeError(format!("{name}는 1 이상 정수여야 합니다"))),
    }
}

pub const REMOVED_SETTINGS: [&str; 2] = ["TIKK_FEED_KEYS", "TIKK_FEED_SOURCE"];

impl NodeSettings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<NodeSettings, NodeError> {
        if let Some(name) = REMOVED_SETTINGS.iter().find(|name| values.contains_key(**name)) {
            return fail(format!("relay-3에서 없앤 설정입니다: {name}. 배포 절차서(docs/multiuser-deploy.md)대로 지우세요"));
        }
        let get = |name: &str| values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let required = |name: &str| get(name).ok_or_else(|| NodeError(format!("{name}가 필요합니다")));
        let max_connections = positive(get("TIKK_FEED_MAX_CONNECTIONS"), "TIKK_FEED_MAX_CONNECTIONS", DEFAULT_MAX_CONNECTIONS)?;
        let max_connections_per_account = positive(get("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT"), "TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT", DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT)?;
        let absolute_dir = |name: &str| match get(name) {
            None => Ok(None),
            Some(text) => {
                let path = PathBuf::from(text);
                if path.is_absolute() { Ok(Some(path)) } else { fail(format!("{name}는 절대 경로여야 합니다")) }
            }
        };
        let required_dir = |name: &str| absolute_dir(name)?.ok_or_else(|| NodeError(format!("{name}가 필요합니다")));
        let shared_dir = absolute_dir("TIKK_FEED_SHARED_DIR")?;
        let collector_plan_dir = required_dir("TIKK_FEED_COLLECTOR_PLAN_DIR")?;
        let tap_dir = required_dir("TIKK_FEED_TAP_DIR")?;
        let account_symbols = positive(get("TIKK_FEED_ACCOUNT_SYMBOLS"), "TIKK_FEED_ACCOUNT_SYMBOLS", NonZeroUsize::new(DEFAULT_ACCOUNT_SYMBOLS).expect("기본 종목 수는 0이 아니다"))?.get();
        let health = match get("TIKK_FEED_HEALTH_BIND") {
            None => HealthRoute::SharedWithFeed,
            Some("off") => HealthRoute::Off,
            Some(text) => HealthRoute::Separate(text.parse().map_err(|_| NodeError("TIKK_FEED_HEALTH_BIND는 소켓 주소나 off여야 합니다".into()))?),
        };
        Ok(NodeSettings {
            bind: get("TIKK_FEED_BIND").unwrap_or(DEFAULT_BIND).parse().map_err(|_| NodeError("TIKK_FEED_BIND를 읽을 수 없습니다".into()))?,
            hub: HubId(required("TIKK_FEED_HUB")?.parse().map_err(|_| NodeError("TIKK_FEED_HUB는 0 이상 정수여야 합니다".into()))?),
            ticket_key: TicketPublicKey::from_base64url(required("TIKK_FEED_TICKET_PUBLIC_KEY")?).map_err(|_| NodeError("TIKK_FEED_TICKET_PUBLIC_KEY는 32바이트 base64url이어야 합니다".into()))?,
            tap_dir,
            max_connections,
            max_connections_per_account,
            shared_dir,
            account_symbols,
            collector_plan_dir,
            health,
        })
    }
}

pub use service_env::parse_env_file;

pub async fn run(settings: NodeSettings, ports: ServingPorts, shutdown_requested: impl Future<Output = ()> + Send + 'static) -> Result<(), String> {
    let clock = server::clock::Clock::system();
    let today = clock.clone();
    let (ingest_events, ingest_rx) = mpsc::channel(CHANNEL);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(CHANNEL);
    let _whale_producer = settings
        .shared_dir
        .clone()
        .map(|dir| spawn_whale_producer(dir, clock.clone(), ingest_events.clone(), WHALE_POLL_INTERVAL, WHALE_LINK_STALE_TIMEOUT));
    let hub_config = HubConfig { whales_enabled: settings.shared_dir.is_some(), account_symbols: settings.account_symbols, ..HubConfig::default() };
    let (hub, _hub_task) = spawn_hub(settings.hub, hub_config, ingest_rx, demand_tx);
    ports.feed_stats.connect(hub.stats());
    ports.account_gate.connect(Arc::new(hub.clone()));
    let collected = spawn_collected_watcher(settings.collector_plan_dir.clone(), move || today.now().kst_date().yyyymmdd().parse().unwrap_or(0), hub.clone(), COLLECTED_POLL).await;
    let commands = spawn_tap(TapConfig::new(settings.tap_dir.clone()), clock, collected.plan.clone(), ingest_events).0;
    let hub_id = settings.hub;
    tokio::spawn(async move {
        while let Some(demand) = demand_rx.recv().await {
            if commands.send(IngestCommand::Demand(demand)).await.is_err() {
                return;
            }
        }
        let _ = commands.send(IngestCommand::HubGone(hub_id)).await;
    });
    let listener = tokio::net::TcpListener::bind(settings.bind).await.map_err(|error| format!("{}에 묶지 못했다: {error}", settings.bind))?;
    tracing::info!(bind = %settings.bind, hub = settings.hub.0, tap_dir = %settings.tap_dir.display(), max_connections = settings.max_connections.get(), max_connections_per_account = settings.max_connections_per_account.get(), account_symbols = settings.account_symbols, whales = settings.shared_dir.is_some(), health = ?settings.health, "시세 노드를 열었다");
    let limits = ConnectionLimits { max_connections: settings.max_connections, max_connections_per_account: settings.max_connections_per_account };
    let routes = routes(hub.clone(), settings.ticket_key, SystemNow, limits);
    let (stop, stopped) = watch::channel(false);
    let closing_stopped = stopped.clone();
    let closer = hub.clone();
    tokio::spawn(async move {
        stopped_signal(closing_stopped).await;
        closer.close_all(FeedCloseReason::ServerShutdown).await;
    });
    tokio::spawn(async move {
        shutdown_requested.await;
        let _ = stop.send(true);
    });
    let (public, health_listener) = match settings.health {
        HealthRoute::SharedWithFeed => (routes.public.merge(routes.health), None),
        HealthRoute::Off => (routes.public, None),
        HealthRoute::Separate(bind) => {
            let health_listener = tokio::net::TcpListener::bind(bind).await.map_err(|error| format!("{bind}에 묶지 못했다: {error}"))?;
            (routes.public, Some((health_listener, routes.health)))
        }
    };
    if let Some((health_listener, health)) = health_listener {
        let health_stopped = stopped.clone();
        tokio::spawn(async move {
            let _ = axum::serve(health_listener, health).with_graceful_shutdown(stopped_signal(health_stopped)).await;
        });
    }
    let served = axum::serve(listener, public).with_graceful_shutdown(stopped_signal(stopped)).await.map_err(|error| format!("시세 노드가 멈췄다: {error}"));
    ports.feed_stats.disconnect();
    ports.account_gate.disconnect();
    served
}

async fn stopped_signal(mut stopped: watch::Receiver<bool>) {
    let _ = stopped.wait_for(|stop| *stop).await;
}
