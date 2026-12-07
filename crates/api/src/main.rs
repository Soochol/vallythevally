use api::clock::SystemClock;
use api::settings::{ScheduledRuns, Settings, StoreSetting};
use api::store::Store;
use contract::ticket::TicketSigner;
use std::process::ExitCode;
use std::sync::Arc;

async fn run() -> Result<(), String> {
    let settings = Settings::from_values(&service_env::load_values("TIKK_API_ENV_FILE", "TIKK_API_")?).map_err(|error| error.to_string())?;
    let store = match &settings.store {
        StoreSetting::Postgres(url) => Store::postgres(url.expose()).await.map_err(|error| format!("Postgres에 붙지 못했다: {error}"))?,
        StoreSetting::Sqlite { path, group_commit } => Store::sqlite(path, *group_commit).await.map_err(|error| format!("{}를 열지 못했다: {error}", path.display()))?,
        StoreSetting::Memory => Store::memory(),
    };
    settings.check_stored_signup(&store).await.map_err(|error| error.to_string())?;
    let signer = TicketSigner::from_seed(&settings.ticket_seed).map_err(|_| "입장권 서명 키를 만들지 못했다".to_owned())?;
    let reads = match settings.shared_reads.as_ref() {
        None => None,
        Some(config) => {
            let clock = server::clock::Clock::system();
            let market = settings.operator_kiwoom.as_ref().map(|key| server::shared_reads::operator_kiwoom(key.app_key.expose().to_owned(), key.app_secret.expose().to_owned(), clock.clone()).map(server::shared_reads::OperatorMarket::Kiwoom)).transpose()?;
            let reads = shared_reads::Reads::with_market(config, clock, market).map_err(|error| error.to_string())?;
            reads.reload_etf().await;
            reads.start(config);
            tracing::info!(dir = %config.shared_dir.display(), financials = config.financial_db.is_some(), screener = config.screener_db.is_some(), etf = config.etf.is_some(), bars = settings.operator_kiwoom.is_some(), "공용 자료 읽기를 켰다");
            Some(reads)
        }
    };
    let gateway: Option<Arc<dyn api::accumulate::AccumulateGateway>> = match (settings.gateway_internal_url.clone(), settings.config.internal_token.as_ref()) {
        (Some(url), Some(token)) => Some(Arc::new(api::accumulate::HttpGateway::new(url, token.expose().to_owned()).map_err(|error| format!("게이트웨이 HTTP 클라이언트를 만들지 못했다: {error}"))?)),
        _ => None,
    };
    match settings.scheduled_runs {
        ScheduledRuns::On => {
            if let (Some(gateway), Some(reads)) = (gateway.clone(), reads.clone()) {
                let scheduler = api::accumulate::AccumulateScheduler {
                    store: store.clone(),
                    market: Arc::new(api::accumulate::ReadsMarket(reads)),
                    gateway,
                    clock: Arc::new(SystemClock),
                    cells: settings.config.cells,
                };
                api::accumulate::spawn(Arc::new(scheduler));
                tracing::info!("모으기 예약 실행을 켰다");
            }
        }
        ScheduledRuns::Off => {
            let revoked = api::accumulate::revoke_remaining_leases(&store, gateway.as_deref(), &SystemClock).await.map_err(|error| format!("남은 모으기 임대를 끝내지 못했다: {error}"))?;
            tracing::info!(revoked, "모으기 예약 실행은 꺼져 있다(TIKK_API_ACCUMULATE=on으로 켠다)");
        }
    }
    let connector: Option<Arc<dyn api::connector::ConnectorVerifier>> = match settings.account_server.as_ref() {
        Some(url) => Some(Arc::new(api::connector::AccountServerVerifier::new(url).map_err(|error| format!("계정 서버 확인기를 만들지 못했다: {error}"))?)),
        None => None,
    };
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let assist = api::script_assist::Assist::new(settings.assist.clone(), Arc::new(SystemClock));
    tracing::info!(enabled = settings.assist.settings.key.is_some(), model = %settings.assist.settings.model, "AI 스크립트 보조");
    let app = api::router_with_guard(settings.config.clone(), store, signer, Arc::new(SystemClock), api::Extras { reads, gateway, shutdown, assist, connector }, settings.guard);
    let listener = tokio::net::TcpListener::bind(settings.bind).await.map_err(|error| format!("{}에 묶지 못했다: {error}", settings.bind))?;
    tracing::info!(bind = %settings.bind, "api 시작");
    axum::serve(listener, app).with_graceful_shutdown(async move {
        service_env::shutdown_signal().await;
        let _ = stop.send(true);
    }).await.map_err(|error| error.to_string())
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_API_LOG").unwrap_or_else(|_| "info".into()))
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("tikk-api: {message}");
            ExitCode::FAILURE
        }
    }
}
