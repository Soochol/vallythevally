use std::collections::HashMap;
use std::path::Path;
use std::process::ExitCode;

use contract::ingest::HubDemand;
use feed_hub::node::{ENV_PREFIX, NodeSettings, parse_env_file};
use feed_hub::{HubConfig, SystemNow, router, spawn_hub};
use feed_ingest::expected::NxtListing;
use feed_ingest::live::KiwoomFactory;
use feed_ingest::{IngestCommand, IngestConfig};
use tokio::sync::mpsc;

const CHANNEL: usize = 4096;

fn read_values() -> Result<HashMap<String, String>, String> {
    use std::os::unix::fs::PermissionsExt;
    let mut values = HashMap::new();
    if let Some(path) = std::env::var_os("TIKK_FEED_ENV_FILE") {
        let path = Path::new(&path);
        let mode = std::fs::metadata(path).map_err(|error| format!("env 파일을 읽지 못했다: {error}"))?.permissions().mode();
        if mode & 0o077 != 0 {
            return Err("env 파일 권한이 다른 사용자에게 열려 있다(600으로 줄여야 한다)".into());
        }
        values.extend(parse_env_file(&std::fs::read_to_string(path).map_err(|error| format!("env 파일을 읽지 못했다: {error}"))?));
    }
    values.extend(std::env::vars().filter(|(name, _)| name.starts_with(ENV_PREFIX)));
    Ok(values)
}

async fn run() -> Result<(), String> {
    let settings = NodeSettings::from_values(&read_values()?).map_err(|error| error.to_string())?;
    let clock = server::clock::Clock::system();
    let mut rests = HashMap::new();
    for key in &settings.keys {
        rests.insert(key.spec.name.clone(), server::shared_reads::operator_kiwoom(key.app_key.expose().to_owned(), key.app_secret.expose().to_owned(), clock.clone())?);
    }
    let factory = KiwoomFactory::new(server::config::KIWOOM_WS_URL.to_owned(), clock, rests, NxtListing::default());
    let (ingest_events, ingest_rx) = mpsc::channel(CHANNEL);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(CHANNEL);
    let specs = settings.keys.iter().map(|key| key.spec.clone()).collect();
    let (commands, _ingest) = feed_ingest::spawn(IngestConfig::default(), specs, factory, ingest_events);
    let (hub, _hub_task) = spawn_hub(settings.hub, HubConfig::default(), ingest_rx, demand_tx);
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
    tracing::info!(bind = %settings.bind, hub = settings.hub.0, keys = settings.keys.len(), "시세 노드를 열었다");
    let hub_number = settings.hub.0;
    let keys = settings.keys.len();
    let health = axum::Router::new().route("/internal/v1/health", axum::routing::get(move || async move { axum::Json(serde_json::json!({ "hub": hub_number, "keys": keys })) }));
    axum::serve(listener, router(hub, settings.ticket_key, SystemNow).merge(health)).await.map_err(|error| format!("시세 노드가 멈췄다: {error}"))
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
