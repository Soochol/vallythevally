use api::clock::SystemClock;
use api::settings::{Settings, StoreSetting};
use api::store::Store;
use contract::ticket::TicketSigner;
use std::process::ExitCode;
use std::sync::Arc;

async fn run() -> Result<(), String> {
    let settings = Settings::from_values(&service_env::load_values("TIKK_API_ENV_FILE", "TIKK_API_")?).map_err(|error| error.to_string())?;
    let StoreSetting::Sqlite { path, group_commit } = &settings.store;
    let store = Store::sqlite(path, *group_commit).await.map_err(|error| format!("{}를 열지 못했다: {error}", path.display()))?;
    settings.check_stored_signup(&store).await.map_err(|error| error.to_string())?;
    let signer = TicketSigner::from_seed(&settings.ticket_seed).map_err(|_| "입장권 서명 키를 만들지 못했다".to_owned())?;
    let reads = match settings.shared_reads.as_ref() {
        None => None,
        Some(config) => {
            let clock = market_time::Clock::system();
            let market = settings.operator_kiwoom.as_ref().map(|key| server::shared_reads::operator_kiwoom(key.app_key.expose().to_owned(), key.app_secret.expose().to_owned(), clock.clone()).map(server::shared_reads::OperatorMarket::Kiwoom)).transpose()?;
            let reads = shared_reads::Reads::with_market(config, clock, market).map_err(|error| error.to_string())?;
            reads.reload_etf().await;
            reads.start(config);
            tracing::info!(dir = %config.shared_dir.display(), financials = config.financial_db.is_some(), screener = config.screener_db.is_some(), etf = config.etf.is_some(), bars = settings.operator_kiwoom.is_some(), "공용 자료 읽기를 켰다");
            Some(reads)
        }
    };
    let connector: Option<Arc<dyn api::connector::ConnectorVerifier>> = match settings.account_server.as_ref() {
        Some(url) => Some(Arc::new(api::connector::AccountServerVerifier::new(url).map_err(|error| format!("계정 서버 확인기를 만들지 못했다: {error}"))?)),
        None => None,
    };
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let assist = api::script_assist::Assist::new(settings.assist.clone(), Arc::new(SystemClock));
    tracing::info!(enabled = settings.assist.settings.key.is_some(), model = %settings.assist.settings.model, "AI 스크립트 보조");
    let mail = match settings.mail.as_ref() {
        None => None,
        Some(mail) => {
            let mailer = api::mail::SmtpMailer::new(&mail.smtp).map_err(|failure| failure.reason.to_owned())?;
            Some(api::mail::EmailDelivery { mailer: Arc::new(mailer), daily_limit: mail.daily_limit })
        }
    };
    tracing::info!(enabled = mail.is_some(), "이메일 로그인");
    if settings.visitor_realtime_without_charts {
        tracing::warn!("TIKK_API_VISITOR_CHARTS=1이 없어 TIKK_API_VISITOR_REALTIME은 쓰지 않습니다");
    }
    let visitor_access = store.visitor_access().unwrap_or(settings.config.visitor_access);
    if visitor_access == browser_contract::VisitorAccess::Realtime && settings.guard.client_ip_header.is_none() {
        tracing::warn!("TIKK_API_CLIENT_IP_HEADER가 없어 방문자를 모두 한 주소로 셉니다");
    }
    tracing::info!(access = ?visitor_access, "방문자 공개");
    let app = api::router_with_guard(settings.config.clone(), store, signer, Arc::new(SystemClock), api::Extras { reads, shutdown, assist, connector, mail }, settings.guard);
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
