use crate::clock::SystemClock;
use crate::settings::{ScheduledRuns, Settings, StoreSetting};
use crate::store::Store;
use contract::serving::ServingPorts;
use contract::ticket::TicketSigner;
use std::future::Future;
use std::sync::Arc;

pub async fn run(settings: Settings, ports: ServingPorts, shutdown_requested: impl Future<Output = ()> + Send + 'static) -> Result<(), String> {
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
    let gateway = crate::accumulate::gateway_from_settings(&settings).map_err(|error| format!("게이트웨이 HTTP 클라이언트를 만들지 못했다: {error}"))?;
    if gateway.is_none() && settings.gateway_internal_url.is_some() {
        tracing::warn!("TIKK_API_GATEWAY_INTERNAL_URL이 남아 있지만 게이트웨이 클라이언트는 만들지 않았다. api.env에서 이 줄을 지운다");
    }
    match settings.scheduled_runs {
        ScheduledRuns::On => {
            if let (Some(gateway), Some(reads)) = (gateway.clone(), reads.clone()) {
                let scheduler = crate::accumulate::AccumulateScheduler::new(store.clone(), Arc::new(crate::accumulate::ReadsMarket(reads)), gateway, Arc::new(SystemClock), settings.config.cells);
                crate::accumulate::spawn(Arc::new(scheduler));
                tracing::info!("모으기 예약 실행을 켰다");
            }
        }
        ScheduledRuns::Off => {
            let revoked = crate::accumulate::revoke_remaining_leases(&store, gateway.as_deref(), &SystemClock).await.map_err(|error| format!("남은 모으기 임대를 끝내지 못했다: {error}"))?;
            tracing::info!(revoked, "모으기 예약 실행은 꺼져 있다(TIKK_API_ACCUMULATE=on으로 켠다)");
        }
    }
    let connector: Option<Arc<dyn crate::connector::ConnectorVerifier>> = match settings.account_server.as_ref() {
        Some(url) => Some(Arc::new(crate::connector::AccountServerVerifier::new(url).map_err(|error| format!("계정 서버 확인기를 만들지 못했다: {error}"))?)),
        None => None,
    };
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let assist = crate::script_assist::Assist::new(settings.assist.clone(), Arc::new(SystemClock));
    tracing::info!(enabled = settings.assist.settings.key.is_some(), model = %settings.assist.settings.model, "AI 스크립트 보조");
    let app = crate::router_with_ports(settings.config.clone(), store, signer, Arc::new(SystemClock), crate::Extras { reads, gateway, shutdown, assist, connector }, settings.guard, ports);
    let listener = tokio::net::TcpListener::bind(settings.bind).await.map_err(|error| format!("{}에 묶지 못했다: {error}", settings.bind))?;
    tracing::info!(bind = %settings.bind, "api 시작");
    axum::serve(listener, app).with_graceful_shutdown(async move {
        shutdown_requested.await;
        let _ = stop.send(true);
    }).await.map_err(|error| error.to_string())
}
