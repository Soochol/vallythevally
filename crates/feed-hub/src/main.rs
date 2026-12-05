use std::collections::HashMap;
use std::process::ExitCode;
use std::sync::Arc;

use contract::Broker;
use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedVenue};
use contract::ingest::{DemandKey, HubDemand};
use feed_hub::node::{ENV_PREFIX, NodeSettings};
use feed_hub::{HubConfig, SystemNow, router, spawn_hub};
use feed_ingest::expected::NxtListing;
use feed_ingest::kis_live::KisFactory;
use feed_ingest::live::{Factories, KiwoomFactory};
use feed_ingest::health_wire::{self, WireConfig, in_session_hours, trading_days};
use feed_ingest::{IngestCommand, IngestConfig, WHALE_LINK_STALE_TIMEOUT, WHALE_POLL_INTERVAL, spawn_whale_producer};
use tokio::sync::mpsc;

const CHANNEL: usize = 4096;
const SIGNAL_BUFFER: usize = 1024;

fn canary_key() -> DemandKey {
    DemandKey { symbol: SymbolCode::parse("IDX:001").expect("IDX:001은 유효한 기호다"), channel: FeedChannel::Index, venue: FeedVenue::Combined }
}

async fn run() -> Result<(), String> {
    let settings = NodeSettings::from_values(&service_env::load_values("TIKK_FEED_ENV_FILE", ENV_PREFIX)?).map_err(|error| error.to_string())?;
    let clock = server::clock::Clock::system();
    let mut rests = HashMap::new();
    let mut kis_auths = HashMap::new();
    let kis_transport: Option<Arc<dyn server::kis::transport::Transport>> = match settings.kis_token_dir {
        Some(_) => Some(Arc::new(server::kis::transport::ReqwestTransport::new(server::config::KIS_BASE_URL.to_owned()).map_err(|error| format!("한투 HTTP 클라이언트를 만들지 못했다: {error}"))?)),
        None => None,
    };
    for key in &settings.keys {
        match (key.spec.broker, &settings.kis_token_dir, &kis_transport) {
            (Broker::Kiwoom, _, _) => {
                rests.insert(key.spec.name.clone(), server::shared_reads::operator_kiwoom(key.app_key.expose().to_owned(), key.app_secret.expose().to_owned(), clock.clone())?);
            }
            (Broker::Kis, Some(dir), Some(transport)) => {
                let credentials = server::config::KisCredentials { app_key: server::config::Secret::new(key.app_key.expose().to_owned()), app_secret: server::config::Secret::new(key.app_secret.expose().to_owned()) };
                kis_auths.insert(key.spec.name.clone(), server::kis::auth::KisAuth::new(credentials, key.kis_token_path(dir), transport.clone(), clock.clone()));
            }
            (Broker::Kis, _, _) => return Err("한투 키를 쓰려면 TIKK_FEED_KIS_TOKEN_DIR가 필요합니다".to_owned()),
        }
    }
    let kiwoom = KiwoomFactory::new(server::config::KIWOOM_WS_URL.to_owned(), clock.clone(), rests, NxtListing::default());
    let kis = KisFactory::new(clock.clone(), kis_auths, Box::new(|| Box::new(server::kis::stream::WebSocketConnector::new(server::config::KIS_WS_URL.to_owned()))));
    let factory = Factories::new(kiwoom, kis);
    let (ingest_events, ingest_rx) = mpsc::channel(CHANNEL);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(CHANNEL);
    let specs = settings.keys.iter().map(|key| key.spec.clone()).collect();
    let _whale_producer = settings
        .shared_dir
        .clone()
        .map(|dir| spawn_whale_producer(dir, clock.clone(), ingest_events.clone(), WHALE_POLL_INTERVAL, WHALE_LINK_STALE_TIMEOUT));
    let day = trading_days(settings.shared_dir.clone());
    let (signals_tx, signals_rx) = mpsc::channel(SIGNAL_BUFFER);
    let (outcomes_tx, outcomes_rx) = mpsc::channel(SIGNAL_BUFFER);
    let ingest_config = IngestConfig {
        handover_outcomes: Some(outcomes_tx),
        signals: Some(signals_tx),
        secondary_notice: settings.secondary_notice,
        canary: Some(canary_key()),
        standby_open: in_session_hours(clock.now(), &*day),
        ..IngestConfig::default()
    };
    let (commands, _ingest) = feed_ingest::spawn(ingest_config, specs, factory, ingest_events);
    let (wire_report, _wire) = health_wire::spawn(WireConfig::new(clock.clone(), day), signals_rx, outcomes_rx, commands.clone());
    let hub_config = HubConfig { whales_enabled: settings.shared_dir.is_some(), ..HubConfig::default() };
    let (hub, _hub_task) = spawn_hub(settings.hub, hub_config, ingest_rx, demand_tx);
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
    tracing::info!(bind = %settings.bind, hub = settings.hub.0, keys = settings.keys.len(), max_connections_per_account = settings.max_connections_per_account, whales = settings.shared_dir.is_some(), "시세 노드를 열었다");
    let hub_number = settings.hub.0;
    let keys = settings.keys.len();
    let health = axum::Router::new().route(
        "/internal/v1/health",
        axum::routing::get(move || {
            let report = wire_report.borrow().clone();
            async move { axum::Json(serde_json::json!({ "hub": hub_number, "keys": keys, "sources": report })) }
        }),
    );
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
