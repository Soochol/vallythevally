use std::collections::HashMap;
use std::process::ExitCode;

use contract::ingest::HubDemand;
use feed_hub::collected::{COLLECTED_POLL, spawn_collected_watcher};
use feed_hub::node::{ENV_PREFIX, FeedSource, NodeSettings};
use feed_hub::{HubConfig, SystemNow, router, spawn_hub};
use feed_ingest::expected::NxtListing;
use feed_ingest::live::KiwoomFactory;
use feed_ingest::{IngestCommand, IngestConfig, TapConfig, WHALE_LINK_STALE_TIMEOUT, WHALE_POLL_INTERVAL, spawn_tap, spawn_whale_producer};
use tokio::sync::mpsc;

const CHANNEL: usize = 4096;

async fn run() -> Result<(), String> {
    let settings = NodeSettings::from_values(&service_env::load_values("TIKK_FEED_ENV_FILE", ENV_PREFIX)?).map_err(|error| error.to_string())?;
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
    let collected = match settings.collector_plan_dir.clone() {
        Some(dir) => Some(spawn_collected_watcher(dir, move || today.now().kst_date().yyyymmdd().parse().unwrap_or(0), hub.clone(), COLLECTED_POLL).await),
        None => None,
    };
    let commands = match (settings.source, settings.tap_dir.clone(), collected.as_ref()) {
        (FeedSource::Tap, Some(dir), Some(collected)) => spawn_tap(TapConfig::new(dir), clock, collected.plan.clone(), ingest_events).0,
        _ => {
            let mut rests = HashMap::new();
            for key in &settings.keys {
                rests.insert(key.spec.name.clone(), server::shared_reads::operator_kiwoom(key.app_key.expose().to_owned(), key.app_secret.expose().to_owned(), clock.clone())?);
            }
            let factory = KiwoomFactory::new(server::config::KIWOOM_WS_URL.to_owned(), clock, rests, NxtListing::default());
            let specs = settings.keys.iter().map(|key| key.spec.clone()).collect();
            feed_ingest::spawn(IngestConfig::default(), specs, factory, ingest_events).0
        }
    };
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
    tracing::info!(bind = %settings.bind, hub = settings.hub.0, source = ?settings.source, keys = settings.keys.len(), max_connections_per_account = settings.max_connections_per_account, account_symbols = settings.account_symbols, collected = settings.collector_plan_dir.is_some(), whales = settings.shared_dir.is_some(), "시세 노드를 열었다");
    let hub_number = settings.hub.0;
    let keys = settings.keys.len();
    let health = axum::Router::new().route("/internal/v1/health", axum::routing::get(move || async move { axum::Json(serde_json::json!({ "hub": hub_number, "keys": keys })) }));
    axum::serve(listener, router(hub, settings.ticket_key, SystemNow, settings.max_connections_per_account).merge(health)).with_graceful_shutdown(service_env::shutdown_signal()).await.map_err(|error| format!("시세 노드가 멈췄다: {error}"))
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
