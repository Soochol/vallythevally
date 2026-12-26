use std::process::ExitCode;

use axum::serve::ListenerExt;
use contract::ingest::HubDemand;
use contract::ops::MAX_REALTIME_CONNECTIONS;
use feed_hub::collected::{COLLECTED_POLL, spawn_collected_watcher};
use feed_hub::node::{ENV_PREFIX, NodeSettings};
use feed_hub::{ConnectionLimits, HubConfig, SystemNow, router, spawn_hub};
use feed_ingest::{IngestCommand, TapConfig, WHALE_LINK_STALE_TIMEOUT, WHALE_POLL_INTERVAL, spawn_tap, spawn_whale_producer};
use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};
use tokio::sync::mpsc;

const CHANNEL: usize = 4096;
const OPEN_FILES_BESIDES_CONNECTIONS: u64 = 256;

fn raise_open_file_limit() {
    let mut limit = getrlimit(Resource::Nofile);
    if limit.current != limit.maximum {
        match setrlimit(Resource::Nofile, Rlimit { current: limit.maximum, maximum: limit.maximum }) {
            Ok(()) => limit.current = limit.maximum,
            Err(error) => tracing::warn!(%error, "열 수 있는 파일 수를 하드 한도까지 올리지 못했다"),
        }
    }
    if let Some(open_files) = limit.current
        && open_files < u64::from(MAX_REALTIME_CONNECTIONS) + OPEN_FILES_BESIDES_CONNECTIONS
    {
        tracing::warn!(open_files, max_realtime_connections = MAX_REALTIME_CONNECTIONS, "열 수 있는 파일 수가 실시간 연결 상한의 최댓값에 모자란다");
    }
}

async fn run() -> Result<(), String> {
    raise_open_file_limit();
    let settings = NodeSettings::from_values(&service_env::load_values("TIKK_FEED_ENV_FILE", ENV_PREFIX)?).map_err(|error| error.to_string())?;
    let clock = market_time::Clock::system();
    let today = clock.clone();
    let (ingest_events, ingest_rx) = mpsc::channel(CHANNEL);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(CHANNEL);
    let _whale_producer = settings
        .shared_dir
        .clone()
        .map(|dir| spawn_whale_producer(dir, clock.clone(), ingest_events.clone(), WHALE_POLL_INTERVAL, WHALE_LINK_STALE_TIMEOUT));
    let hub_config = HubConfig { whales_enabled: settings.shared_dir.is_some(), account_symbols: settings.account_symbols, visitor_symbols: settings.visitor_symbols, ..HubConfig::default() };
    let (hub, _hub_task) = spawn_hub(settings.hub, hub_config, ingest_rx, demand_tx);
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
    tracing::info!(bind = %settings.bind, hub = settings.hub.0, tap_dir = %settings.tap_dir.display(), max_connections = settings.max_connections.get(), max_connections_per_account = settings.max_connections_per_account.get(), max_visitor_connections_per_address = settings.max_visitor_connections_per_address.get(), account_symbols = settings.account_symbols, visitor_symbols = settings.visitor_symbols, whales = settings.shared_dir.is_some(), "시세 노드를 열었다");
    let limits = ConnectionLimits {
        max_connections: settings.max_connections,
        max_connections_per_account: settings.max_connections_per_account,
        max_visitor_connections_per_address: settings.max_visitor_connections_per_address,
        max_visitor_connections: settings.max_visitor_connections,
    };
    tracing::info!(max_visitor_connections = limits.visitor_capacity(), "방문자 동시 접속 상한");
    let listener = listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            tracing::warn!(%error, "브라우저 연결에 TCP_NODELAY를 켜지 못했다");
        }
    });
    axum::serve(listener, router(hub, settings.ticket_key, SystemNow, limits)).with_graceful_shutdown(service_env::shutdown_signal()).await.map_err(|error| format!("시세 노드가 멈췄다: {error}"))
}

fn main() -> ExitCode {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_FEED_LOG").unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))).init();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("런타임을 만들지 못했다: {error}");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            tracing::error!("{message}");
            ExitCode::FAILURE
        }
    }
}
