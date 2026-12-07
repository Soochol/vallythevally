//! 서버를 켜는 순서와 하루 타이머(backend.md §4.1, §6.2, §6.6).
//!
//! 순서: 설정 → 잠금 파일 → 사용자 자료 DB → 포트 열기 → 토큰 파일 읽기(키움 요청 없음) → 요청 받기.
//! 잠금은 키움 요청보다 먼저다. 두 번째 서버는 키움에 아무것도 보내지 않고 끝난다.

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use domain::{KstTime, TimeOfDay};
use tokio::net::{TcpListener, TcpSocket};
use tracing::{Level, Metadata};
use tracing_subscriber::{Layer, Registry};
use tracing_subscriber::filter::{FilterExt, filter_fn};
use tracing_subscriber::layer::{Filter, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;

use crate::account::{AccountState, AccountStateFile};
use crate::bars::BarService;
use crate::clock::{Clock, next_daily};
use crate::config::{Config, ScreenerMode};
use crate::db::AppDb;
use crate::http::{AppState, Shutdown, base_router};
use crate::instance::InstanceLock;
use crate::market::hub::MarketHub;
use crate::kis::feed::{KisConnect, KisFeedParts};
use crate::market_overview::MarketOverview;
use crate::market_source::active::{ActiveSource, ActiveStream};
use crate::market_source::control::MarketControl;
use crate::market_source::switch::SwitchParts;
use crate::market_source::route::FeatureRoute;
use crate::market_source::{KiwoomHandle, MarketSource};
use crate::rankings::RankingCache;
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::link::Link;
use crate::kiwoom::rest::{KiwoomRest, Priority};
use crate::kiwoom::stream::KiwoomStream;
use crate::market_source::stream::{MarketStream, StreamEvent};
use crate::kiwoom::token_file::TokenFile;
use crate::kiwoom::transport::{ReqwestTransport, Transport};
use crate::screener::Screener;
use crate::screener::store::Store;
use crate::symbols::SymbolDirectory;
use crate::system_routes::{SystemStartup, SystemState};
use crate::kiwoom::key_file::{FileBases, KeyFile, KeyPaths, KisStartup, kiwoom_lane_key, startup_keys_with_kis};
use crate::kiwoom::keys::{KeyRing, KeySetup, KisFactory, Lane, LaneFactory};

pub(crate) const DAILY_RESET_AT: TimeOfDay = match TimeOfDay::hms(7, 45, 0) {
    Some(t) => t,
    None => unreachable!(),
};
const DAILY_LIST_RETRY: Duration = Duration::from_secs(5 * 60);
const LISTEN_BACKLOG: u32 = 1024;

pub(crate) fn bind_listener(addr: std::net::SocketAddr) -> std::io::Result<TcpListener> {
    let socket = match addr {
        std::net::SocketAddr::V4(_) => TcpSocket::new_v4()?,
        std::net::SocketAddr::V6(_) => TcpSocket::new_v6()?,
    };
    #[cfg(unix)]
    socket.set_reuseaddr(true)?;
    socket.bind(addr)?;
    socket.listen(LISTEN_BACKLOG)
}

pub fn main() -> ExitCode {
    let (config, warnings) = match Config::from_env() {
        Ok(x) => x,
        Err(e) => {
            eprintln!("설정 오류: {e}");
            return ExitCode::from(1);
        }
    };
    init_logging(&config.log_filter);
    for w in warnings {
        tracing::warn!("{w}");
    }
    let lock = match InstanceLock::acquire(&config.lock_path) {
        Ok(lock) => lock,
        Err(e) => {
            tracing::error!("{e}");
            return ExitCode::from(1);
        }
    };
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            tracing::error!(error = %e, "tokio 런타임을 만들 수 없습니다");
            return ExitCode::from(1);
        }
    };
    let code = runtime.block_on(serve(config, &lock));
    drop(lock);
    code
}

fn init_logging(filter: &str) {
    tracing_subscriber::registry().with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr).with_ansi(false).with_filter(log_filter(filter))).init();
}

/// tungstenite는 trace에서 보내는 프레임 내용을 그대로 찍는다. LOGIN 프레임에는 토큰이 있다.
/// EnvFilter 안의 지시문은 더 구체적인 target이 이기므로, 사용자 지시문과 따로 거른다.
const WS_LIBRARIES: [&str; 2] = ["tungstenite", "tokio_tungstenite"];

fn below_ws_library_trace(meta: &Metadata<'_>) -> bool {
    let target = meta.target();
    let from_ws_library = WS_LIBRARIES.iter().any(|lib| target.strip_prefix(lib).is_some_and(|rest| rest.is_empty() || rest.starts_with("::")));
    let from_http_library = target == "reqwest" || target.starts_with("reqwest::");
    (!from_ws_library || *meta.level() <= Level::DEBUG) && (!from_http_library || *meta.level() <= Level::INFO)
}

fn log_filter(spec: &str) -> impl Filter<Registry> + Send + Sync + 'static {
    let user = tracing_subscriber::EnvFilter::try_new(spec).unwrap_or_else(|e| {
        eprintln!("VALLY_LOG를 읽을 수 없어 info로 둡니다: {e}");
        tracing_subscriber::EnvFilter::new("info")
    });
    user.and(filter_fn(below_ws_library_trace))
}

pub struct ApplicationInputs {
    pub rest: KiwoomRest,
    pub clock: Clock,
    pub symbols: Arc<SymbolDirectory>,
    pub db: AppDb,
    pub screener_store: Store,
    pub stream: (KiwoomStream, tokio::sync::mpsc::Receiver<StreamEvent>),
    pub static_dir: std::path::PathBuf,
    pub screener_update_on_connect: bool,
}

pub fn application(inputs: ApplicationInputs) -> Arc<AppState> {
    application_with_system(inputs, SystemState::unconfigured())
}

pub fn application_with_system(inputs: ApplicationInputs, system: impl Into<SystemStartup>) -> Arc<AppState> {
    let source: Arc<dyn MarketSource> = inputs.rest.clone().into();
    application_with_source(inputs, system, source)
}

pub fn application_with_source(inputs: ApplicationInputs, startup: impl Into<SystemStartup>, source: Arc<dyn MarketSource>) -> Arc<AppState> {
    let SystemStartup { state: system, key_setup, kis_factory, order_switch, duckdb_threads, ws_peer_close_timeout, ws_write_hook } = startup.into();
    let ApplicationInputs { rest, clock, symbols, db, screener_store, stream: (stream, events), static_dir, screener_update_on_connect } = inputs;
    let generation = symbols.generation();
    let route = Arc::new(FeatureRoute::new(rest.clone(), clock.clone()));
    let active_source = Arc::new(ActiveSource::new(source.clone()));
    let shared_source: Arc<dyn MarketSource> = active_source.clone();
    let bars = Arc::new(BarService::new(shared_source.clone(), symbols.clone(), clock.clone()));
    let screener = Arc::new(Screener::new(screener_store, KiwoomHandle::routed(route.clone()), bars.clone(), symbols.clone(), clock.clone()));
    let account_feed = stream.account_feed();
    let (active_stream, merged_events, kiwoom_stream) = ActiveStream::new(Arc::new(stream), events, clock.clone());
    let active_stream = Arc::new(active_stream);
    let registered = active_stream.watch_desired();
    let seat_rules = active_stream.live_seat_rules();
    let hub = MarketHub::spawn(bars.clone(), active_stream.clone(), merged_events, clock.clone());
    let link = Link::new(rest.clone(), symbols.clone(), screener.clone(), clock.clone(), screener_update_on_connect);
    let market_lane = Lane::market(rest.clone(), link.clone(), account_feed.clone());
    let kis_feed = kis_factory.as_ref().and_then(|factory| factory.feed.clone());
    let keys = Arc::new(match key_setup {
        Some(setup) => KeyRing::with_kis(setup, kis_factory, market_lane),
        None => KeyRing::unconfigured(market_lane),
    });
    route.bind(&keys);
    let market_control = MarketControl::start(
        SwitchParts {
            keys: keys.clone(),
            kiwoom_source: source,
            kiwoom_stream,
            kiwoom_link: link.clone(),
            kis_feed,
            clock: clock.clone(),
            active_source,
            active_stream,
            bars: bars.clone(),
            hub: hub.clone(),
            symbols: symbols.clone(),
            generation: generation.clone(),
        },
        route.clone(),
    );
    let accounts = crate::trading::Accounts::new(keys.clone(), rest.clone(), account_feed, clock.clone(), order_switch.unwrap_or_else(crate::trading::SwitchStore::memory), db.clone(), symbols.clone());
    let collector_paths = Arc::new(crate::shared_data::CollectorPathsSlot::new());
    let calendar_paths = collector_paths.clone();
    hub.install_trading_calendar(Arc::new(move |day| crate::calendar::is_trading_day(&calendar_paths.snapshot(), day)));
    let accumulate_env = Arc::new(crate::accumulate::LiveAccumulateEnv::new(
        collector_paths.clone(),
        accounts.clone(),
        symbols.clone(),
        hub.clone(),
        shared_source.clone(),
    ));
    let accumulate = crate::accumulate::AccumulateService::new(crate::accumulate::AccumulateStore::new(db.clone()), clock.clone(), accumulate_env, None);
    let auto_orders = crate::trading::AutoOrderEngine::new(db.clone(), clock.clone());
    let auto_orders_boot = auto_orders.clone();
    tokio::spawn(async move {
        if let Err(error) = auto_orders_boot.load_from_db().await {
            tracing::warn!(error, "자동감시 규칙 초기 로드 실패");
        }
    });
    let collected_store = crate::collected_store::CollectedStore::with_threads(duckdb_threads);
    let collected = crate::collected::Collected::new(collected_store.clone());
    let premarket = crate::premarket::PreMarketService::new(collected.clone());
    let shutdown = Shutdown::with_ws(ws_peer_close_timeout, ws_write_hook);
    Arc::new(AppState {
        symbols,
        bars,
        rest,
        source: shared_source,
        route,
        db,
        clock: clock.clone(),
        static_dir,
        hub,
        screener,
        backtest: Arc::new(crate::backtest_run::BacktestService::default()),
        pattern: Arc::new(crate::pattern_run::PatternService::default()),
        assist: Default::default(),
        link,
        keys,
        system,
        registered,
        seat_rules,
        accounts,
        accumulate,
        auto_orders,
        rankings: RankingCache::with_generation(generation.clone()),
        market_overview: MarketOverview::with_generation(generation.clone()),
        etf: Default::default(),
        kiwoom_catalog: Default::default(),
        market_control,
        public_usage: Default::default(),
        shared_data: crate::shared_data::SharedData::with_clock(clock),
        saved_only: Default::default(),
        collector_paths,
        book_replay: crate::book_replay::BookReplay::new(collected_store.clone()),
        collected,
        quote_minutes: Arc::new(crate::quote_minutes::QuoteCache::with_store(collected_store.clone())),
        fresh_walls: crate::fresh_walls::FreshWallService::new(collected_store.clone()),
        micro_events: crate::micro_events::MicroEventService::new(collected_store),
        premarket,
        heatmap_quotes: Arc::new(crate::heatmap_board::QuoteCache::with_generation(generation.clone())),
        heatmap_flow: Arc::new(crate::heatmap_flow::FlowCache::with_generation(generation.clone())),
        program_trades: Arc::new(crate::intraday_feed::ProgramTradeCache::with_generation(generation.clone())),
        daily_program: Arc::new(crate::micro_series::DailyProgramCache::with_generation(generation.clone())),
        investor_days: Arc::new(crate::investor_days::InvestorDayCache::with_generation(generation.clone())),
        generation,
        shutdown,
    })
}

pub async fn daily_maintenance(state: Arc<AppState>) {
    daily_reset(state).await;
}

pub enum StreamSource {
    Connect,
    Detached(tokio::sync::mpsc::Receiver<StreamEvent>),
}

pub struct Adapters {
    pub kiwoom: Arc<dyn Transport>,
    pub kis: Option<Arc<dyn crate::kis::transport::Transport>>,
    pub kis_feed: Option<KisFeedParts>,
    pub stream: StreamSource,
    pub kiwoom_spacing: Option<Duration>,
}

impl Adapters {
    pub fn production(config: &Config) -> Result<Adapters, StartFailure> {
        let kis: Option<Arc<dyn crate::kis::transport::Transport>> = match crate::kis::transport::ReqwestTransport::new(config.kis_base_url.clone()) {
            Ok(transport) => Some(Arc::new(transport)),
            Err(e) => {
                tracing::error!(error = %e, "한투용 HTTP 클라이언트를 만들 수 없습니다");
                return Err(StartFailure);
            }
        };
        let master = match crate::kis::master::HttpMasterDownload::new(config.kis_master_base_url.clone()) {
            Ok(master) => Arc::new(master),
            Err(e) => {
                tracing::error!(error = %e, "한투 종목 마스터용 HTTP 클라이언트를 만들 수 없습니다");
                return Err(StartFailure);
            }
        };
        let ws_url = config.kis_ws_url.clone();
        let connect: KisConnect = Arc::new(move || Box::new(crate::kis::stream::WebSocketConnector::new(ws_url.clone())));
        let kis_feed = Some(KisFeedParts { connect, master });
        match ReqwestTransport::new(config.kiwoom_base_url.clone()) {
            Ok(transport) => Ok(Adapters { kiwoom: Arc::new(transport), kis, kis_feed, stream: StreamSource::Connect, kiwoom_spacing: None }),
            Err(e) => {
                tracing::error!(error = %e, "HTTP 클라이언트를 만들 수 없습니다");
                Err(StartFailure)
            }
        }
    }
}

#[derive(Debug)]
pub struct StartFailure;

pub struct Started {
    pub state: Arc<AppState>,
    pub router: axum::Router,
    pub listener: TcpListener,
    pub public: Option<crate::public::PublicListener>,
}

async fn serve(config: Config, lock: &InstanceLock) -> ExitCode {
    let Ok(adapters) = Adapters::production(&config) else { return ExitCode::from(1) };
    let Ok(started) = start(&config, lock, adapters).await else { return ExitCode::from(1) };
    let watchdog = match config.watchdog {
        Some(watchdog_config) => match crate::watchdog::spawn(tokio::runtime::Handle::current(), watchdog_config, started.state.hub.clone()) {
            Ok(guard) => Some(guard),
            Err(e) => {
                tracing::error!(error = %e, "워치독 스레드를 시작할 수 없습니다");
                return ExitCode::from(1);
            }
        },
        None => None,
    };
    started.state.keys.connect_at_start();
    tracing::info!(static_dir = %config.static_dir.display(), "요청을 받기 시작합니다");
    let shutdown_state = started.state.clone();
    tokio::spawn(async move {
        shutdown_signal().await;
        shutdown_state.begin_shutdown();
    });
    let wait_for_stop = |mut stopped: tokio::sync::watch::Receiver<bool>| async move {
        let _ = stopped.wait_for(|stop| *stop).await;
    };
    let operator = axum::serve(started.listener, started.router).with_graceful_shutdown(wait_for_stop(started.state.subscribe_shutdown()));
    let public = async {
        match started.public {
            Some(public) => {
                let router = public.router();
                axum::serve(public.listener, router.into_make_service_with_connect_info::<std::net::SocketAddr>())
                    .with_graceful_shutdown(wait_for_stop(started.state.subscribe_shutdown()))
                    .await
            }
            None => Ok(()),
        }
    };
    let (operator, public) = tokio::join!(operator, public);
    started.state.wait_for_ws_drain(crate::ws::WS_DRAIN_TIMEOUT).await;
    started.state.wait_for_shutdown_tasks(crate::ws::WS_DRAIN_TIMEOUT).await;
    started.state.keys.release_key_owners().await;
    if let Some(guard) = watchdog {
        guard.stop();
    }
    if let Err(e) = operator.and(public) {
        tracing::error!(error = %e, "서버가 멈췄습니다");
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}

#[derive(Default)]
pub struct StartOptions {
    pub public_listener: Option<std::net::TcpListener>,
    pub frozen_clock: bool,
}

pub async fn start(config: &Config, lock: &InstanceLock, adapters: Adapters) -> Result<Started, StartFailure> {
    start_with(config, lock, adapters, StartOptions::default()).await
}

pub async fn start_with(config: &Config, lock: &InstanceLock, adapters: Adapters, options: StartOptions) -> Result<Started, StartFailure> {
    let StartOptions { public_listener, frozen_clock } = options;
    let Adapters { kiwoom, kis, kis_feed, stream: stream_source, kiwoom_spacing } = adapters;
    let key_file = KeyFile::new(config.kiwoom_key_path.clone(), lock).with_environment(config.kiwoom_environment);
    let account_file = config.account_state_path.clone().map(|path| AccountStateFile::new(path, lock));
    tracing::info!(environment = config.kiwoom_environment.as_str(), host = %crate::system_routes::kiwoom_target(&config.kiwoom_base_url).host.as_deref().unwrap_or("loopback"), "키움 투자구분으로 켭니다");
    let db = match AppDb::open_in(&config.db_path, config.kiwoom_environment).await {
        Ok(db) => db,
        Err(e) => {
            tracing::error!(path = %config.db_path.display(), error = %e, "사용자 자료 DB를 열 수 없습니다");
            return Err(StartFailure);
        }
    };
    tracing::info!(path = %config.db_path.display(), "사용자 자료 DB를 열었습니다");
    let duckdb_threads = config.duckdb_threads;
    let dispatcher = tracing::dispatcher::get_default(Clone::clone);
    let screener_store = match config.screener_mode {
        ScreenerMode::Writer => {
            if let Some(error) = crate::screener::writer_held_elsewhere(&config.screener_db_path) {
                tracing::warn!(path = %config.screener_db_path.display(), %error, "다른 프로세스가 스크리너 저장소 쓰기 잠금을 쥐고 있어 저장소를 열지 않고 시작합니다");
                Store::pending_writer(config.screener_db_path.clone(), duckdb_threads)
            } else {
                let screener_path = config.screener_db_path.clone();
                let store = match tokio::task::spawn_blocking(move || tracing::dispatcher::with_default(&dispatcher, || Store::open_with_threads(&screener_path, duckdb_threads))).await {
                    Ok(Ok(store)) => store,
                    Ok(Err(e)) => {
                        tracing::error!(path = %config.screener_db_path.display(), error = %e, "스크리너 저장소를 열 수 없습니다");
                        return Err(StartFailure);
                    }
                    Err(e) => {
                        tracing::error!(path = %config.screener_db_path.display(), error = %e, "스크리너 저장소를 여는 작업이 끝나지 못했습니다");
                        return Err(StartFailure);
                    }
                };
                tracing::info!(path = %config.screener_db_path.display(), "스크리너 저장소를 열었습니다");
                store
            }
        }
        ScreenerMode::Copy => match &config.screener_copy_path {
            Some(copy_path) => {
                let open_path = copy_path.clone();
                match tokio::task::spawn_blocking(move || tracing::dispatcher::with_default(&dispatcher, || Store::open_read_only_with_threads(&open_path, duckdb_threads))).await {
                    Ok(Ok(store)) => {
                        tracing::info!(path = %copy_path.display(), "스크리너 저장소 사본을 읽기 전용으로 열었습니다");
                        store
                    }
                    Ok(Err(e)) => {
                        tracing::warn!(path = %copy_path.display(), error = %e, "스크리너 저장소 사본을 열지 못해 사본이 준비될 때까지 스크리너를 끕니다");
                        Store::pending_read_only(copy_path.clone(), duckdb_threads)
                    }
                    Err(e) => {
                        tracing::warn!(path = %copy_path.display(), error = %e, "스크리너 저장소 사본을 여는 작업이 끝나지 못해 스크리너를 끕니다");
                        Store::pending_read_only(copy_path.clone(), duckdb_threads)
                    }
                }
            }
            None => {
                tracing::warn!("VALLY_SCREENER_MODE=copy인데 VALLY_SCREENER_COPY_PATH가 없어 스크리너를 끕니다");
                Store::pending_read_only(std::path::PathBuf::new(), duckdb_threads)
            }
        },
    };
    let listener = match bind_listener(config.bind.socket_addr()) {
        Ok(l) => l,
        Err(e) => {
            tracing::error!(addr = %config.bind.socket_addr(), error = %e, "포트를 열 수 없습니다");
            return Err(StartFailure);
        }
    };
    let bound_addr = match listener.local_addr() {
        Ok(addr) => {
            tracing::info!(%addr, "포트를 열었습니다");
            addr
        }
        Err(e) => {
            tracing::error!(error = %e, "연 주소를 읽지 못했습니다");
            return Err(StartFailure);
        }
    };
    let clock = match config.clock_start {
        None => Clock::system(),
        Some(start) => {
            tracing::warn!(%start, "시험용 시계로 켭니다(VALLY_CLOCK_START)");
            if frozen_clock { Clock::frozen(start) } else { Clock::fake(start) }
        }
    };
    let bases = FileBases { token: config.token_path.clone(), registered_ip: config.kiwoom_key_path.with_file_name(crate::config::REGISTERED_IP_FILE_NAME), held: lock.held() };
    let kis_token_base = config.kis_token_path.clone().unwrap_or_else(|| bases.token.with_file_name(crate::config::KIS_TOKEN_FILE_NAME));
    let kis_startup = KisStartup { env: config.kis_credentials.clone(), env_account: config.kis_account.clone(), token_base: kis_token_base.clone() };
    let startup = startup_keys_with_kis(config.kiwoom_credentials.clone(), kis_startup, &key_file, config.kiwoom_environment, &bases);
    let token_file_for = |paths: &KeyPaths| TokenFile::held(paths.token.clone(), lock.held()).with_environment(config.kiwoom_environment);
    let market_key = kiwoom_lane_key(&startup.keys);
    let auth = match market_key {
        Some(key) => KiwoomAuth::new(key.credentials.app_key.clone(), key.credentials.app_secret.clone(), Some(token_file_for(&key.paths))),
        None => KiwoomAuth::keyless(Some(TokenFile::new(config.token_path.clone(), lock).with_environment(config.kiwoom_environment))),
    };
    let key_owner_slot: crate::key_owner_client::KeyOwnerSlot = Arc::default();
    let (kiwoom, engine_handle): (Arc<dyn Transport>, Option<crate::engine_host::EngineHandle>) = if config.engine_token_host {
        let host = crate::engine_host::EngineHost::spawn(clock.clone(), Arc::new(crate::engine_host::TransportIo::new(kiwoom.clone())), None);
        let handle = host.handle.clone();
        (Arc::new(crate::engine_host::LeaseTransport::new(kiwoom, host.handle)), Some(handle))
    } else {
        (kiwoom, None)
    };
    let kiwoom: Arc<dyn Transport> = Arc::new(crate::key_owner_client::KeyOwnerTransport::new(kiwoom, key_owner_slot.clone()));
    let lane_transport = kiwoom.clone();
    let rest = match kiwoom_spacing {
        None => KiwoomRest::for_environment(kiwoom, auth, clock.clone(), config.kiwoom_environment),
        Some(spacing) => KiwoomRest::build(kiwoom, auth, clock.clone(), spacing, config.kiwoom_environment),
    };
    rest.set_access(crate::kiwoom::rest::Access::Closed);
    let symbols = Arc::new(SymbolDirectory::default());
    let (stream, lane_ws_url) = match stream_source {
        StreamSource::Connect => (KiwoomStream::spawn_market_lane(config.kiwoom_ws_url.clone(), rest.clone(), clock.clone()), Some(config.kiwoom_ws_url.clone())),
        StreamSource::Detached(events) => ((KiwoomStream::detached().0, events), None),
    };
    let public_ip = match crate::public_ip::ReqwestPublicIp::new(config.public_ip_url.clone()) {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(error = %e, "공인 IP 확인용 HTTP 클라이언트를 만들 수 없습니다");
            return Err(StartFailure);
        }
    };
    let account = match (&config.account_server_url, account_file) {
        (Some(url), Some(file)) => match AccountState::linked(url.clone(), file) {
            Ok(account) => account,
            Err(e) => {
                tracing::error!(error = %e, "계정 서버용 HTTP 클라이언트를 만들 수 없습니다");
                return Err(StartFailure);
            }
        },
        _ => AccountState::local_only(),
    };
    let mut collector = crate::collector::CollectorBoard::configured(config.collector_admins.clone(), config.collector_socket.clone(), account.is_linked() || config.public.is_some());
    let default_telegram_path = || std::env::var_os("HOME").filter(|home| !home.is_empty()).map(|home| crate::collector::telegram::default_path(std::path::Path::new(&home)));
    let accumulate_telegram: Option<Arc<crate::collector::telegram::Telegram>> = if let Some(board) = collector.take() {
        let telegram_path = config.collector_telegram.clone().or_else(default_telegram_path);
        let telegram = match telegram_path.map(|path| crate::collector::telegram::Telegram::load(&path)).transpose() {
            Ok(telegram) => telegram.flatten().map(Arc::new),
            Err(e) => {
                tracing::error!(error = %e, "수집 경보 텔레그램 설정 파일을 쓸 수 없습니다");
                return Err(StartFailure);
            }
        };
        let alert_state_dir = config.collector_socket.as_deref().and_then(std::path::Path::parent).map(std::path::Path::to_path_buf);
        collector = Some(board.with_telegram_arc(telegram.clone()).with_alert_state_dir(alert_state_dir));
        telegram
    } else {
        let telegram_path = config.collector_telegram.clone().or_else(|| config.clock_start.is_none().then(default_telegram_path).flatten());
        match telegram_path.map(|path| crate::collector::telegram::Telegram::load(&path)).transpose() {
            Ok(telegram) => telegram.flatten().map(Arc::new),
            Err(e) => {
                tracing::warn!(error = %e, "텔레그램 설정 파일을 쓸 수 없어 주식 모으기 알림을 끕니다");
                None
            }
        }
    };
    let factory = LaneFactory { transport: lane_transport, clock: clock.clone(), environment: config.kiwoom_environment, spacing: kiwoom_spacing, ws_url: lane_ws_url, bases };
    let key_setup = KeySetup { store: key_file, keys: startup.keys, factory };
    let kis_factory = kis.map(|transport| KisFactory { transport, clock: clock.clone(), token_base: kis_token_base, feed: kis_feed });
    let mut system = SystemStartup::new(key_setup, startup.file_problem, crate::api::SystemSettings::from_config(config)).with_duckdb_threads(config.duckdb_threads).with_public_ip(Arc::new(public_ip)).with_account(account).with_collector(collector).with_tailnet_hosts(config.tailnet_hosts.clone());
    if let Some(factory) = kis_factory {
        system = system.with_kis(factory);
    }
    let screener_update_on_connect = config.screener_mode == ScreenerMode::Writer && config.screener_update_on_start;
    let state = application_with_system(ApplicationInputs { rest: rest.clone(), clock: clock.clone(), symbols: symbols.clone(), db, screener_store, stream, static_dir: config.static_dir.clone(), screener_update_on_connect }, system);
    state.assist.install(crate::script_assist::AssistService::new(config.assist.clone()));
    state.system.bound(bound_addr);
    state.market_control.sync().await;
    if state.system.account().is_linked() {
        let installed = match (&config.order_audit_url, &config.account_state_path) {
            (Some(api_url), Some(state_path)) => crate::order_audit::install::install(
                &state,
                api_url,
                state_path.with_file_name("order-audit-device-key"),
                clock.clone(),
                key_owner_slot.clone(),
                engine_handle.clone(),
            ),
            _ => Err("주문 기록 서버 주소가 설정되지 않았습니다".to_owned()),
        };
        match installed {
            Ok(()) => tracing::info!("로그인한 앱의 주문은 서버에 의도를 먼저 기록하고 키 주인 표에 참여합니다"),
            Err(error) => {
                tracing::error!(error = %error, "서버에 주문 기록을 남길 수 없어 주문을 보내지 않습니다");
                state.accounts.order_audit_slot().mark_unavailable();
            }
        }
    }
    tokio::spawn(daily_maintenance(state.clone()));
    tokio::spawn(crate::account::sync::run(state.clone()));
    tokio::spawn(crate::collector::run(state.clone()));
    if let Some(shared) = &config.shared_data {
        state.shared_data.poll_once(&shared.dir).await;
    }
    state.shared_data.start(config.shared_data.as_ref());
    let collector_paths = crate::shared_data::CollectorPaths::from_config(config);
    if let Some(dir) = collector_paths.hoga_dir() {
        tracing::info!(path = %dir.display(), "수집 호가 데이터 폴더를 연결했습니다");
    } else if collector_paths.shared_dir().is_none() {
        tracing::info!("VALLY_HOGA_DATA_DIR과 VALLY_SHARED_DATA_DIR이 없어 분 호가·호가 복기·수집 거래원을 끕니다");
    }
    state.collector_paths.configure(collector_paths);
    if config.shared_data.is_none()
        && let Some(shared_dir) = state.collector_paths.shared_dir()
    {
        state.shared_data.start_passive(shared_dir.to_path_buf(), crate::shared_data::DEFAULT_POLL);
        tracing::info!(path = %shared_dir.display(), "수집 호가 공용 폴더를 보조 읽기로 연결했습니다");
    }
    if let Some(telegram) = accumulate_telegram {
        tokio::spawn(crate::market::realtime_alert::notify_halts(state.hub.watch_realtime(), Arc::new(crate::alert::TelegramSink::from_arc(telegram.clone())), clock.clone()));
        tokio::spawn(crate::kiwoom::upstream::notify(state.rest.upstream_notices(), Arc::new(crate::alert::TelegramSink::from_arc(telegram.clone()))));
        state.accumulate.set_alert_sink(Some(Arc::new(crate::alert::TelegramSink::from_arc(telegram))));
    }
    state.accumulate.spawn_scheduler();
    if let Some(shared_dir) = state.collector_paths.shared_dir() {
        state.screener.read_daily_micro(shared_dir.to_path_buf());
    }
    if let Some(copy) = &config.screener_copy_path {
        match config.screener_mode {
            ScreenerMode::Writer => {
                state.screener.copy_after_updates(copy.clone());
                if state.screener.is_configured() {
                    let screener = state.screener.clone();
                    tokio::spawn(async move { screener.export_copy().await });
                }
            }
            ScreenerMode::Copy => {
                crate::screener::follow::spawn_default_copy_watcher(state.screener.clone(), copy.clone());
            }
        }
    }
    if let Some(shared) = &config.shared_data {
        state.shared_data.limit_snapshot_age(config.screener_snapshot_stale_limit);
        state.screener.read_shared_snapshots(state.shared_data.clone(), config.screener_snapshot_stale_limit);
        state.screener.keep_calendar_fresh().await;
        tracing::info!(path = %shared.dir.display(), "공용 자료 폴더를 연결했습니다");
    }
    crate::market_overview::start(state.clone(), config.market_samples_dir.clone());
    crate::market::whale_source::start(state.clone(), config.whales_dir.clone()).await;
    crate::etf::start_collection(state.clone(), config.etf_pdf_dir.clone(), config.naver_base_url.clone());
    crate::etf::start_shares_collection(
        state.clone(),
        config.etf_shares_dir.clone(),
        config.krx_base_url.clone(),
        config.krx_api_key.clone(),
        config.etf_shares_backfill_days,
    );
    crate::kiwoom_themes::start_collection(state.clone(), config.kiwoom_themes_dir.clone());

    state.market_overview.set_financial_db_path(Some(config.financial_db_path.clone()));
    let financials = crate::financials::Financials::read_only(&config.financial_db_path, clock.clone());
    let financial_routes = crate::financials::routes(financials, symbols.clone());
    let public = crate::public::start(config, state.clone(), financial_routes.clone(), public_listener).await?;
    let router = base_router(state.clone())
        .merge(financial_routes)
        .layer(axum::middleware::from_fn_with_state(state.clone(), crate::public::measure_operator_kiwoom))
        .layer(axum::middleware::from_fn_with_state(state.clone(), crate::write_guard::guard_origin))
        .layer(axum::middleware::from_fn_with_state(config.http_log, crate::http_log::observe));
    Ok(Started { state, router, listener, public })
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
    tracing::info!("끝냅니다");
}

pub(crate) fn next_try(clock: &Clock, retry_at: KstTime, at_least: Duration) -> KstTime {
    retry_at.max(clock.now().plus_secs(at_least.as_secs() as i64))
}

async fn daily_reset(state: Arc<AppState>) {
    loop {
        state.clock.sleep_until(next_daily(state.clock.now(), DAILY_RESET_AT)).await;
        state.bars.clear_all();
        state.program_trades.clear();
        state.daily_program.clear();
        state.investor_days.clear();
        state.hub.daily_reset();
        if !state.market_control.source_connected() {
            continue;
        }
        let deadline = next_daily(state.clock.now(), DAILY_RESET_AT);
        while let Err(e) = state.symbols.refresh(state.source.as_ref(), Priority::Background).await {
            let Some(retry_at) = e.retry_at() else {
                tracing::error!(error = %e, "07:45 종목 목록 갱신에 실패했습니다. 이전 목록을 쓰고 다시 받지 않습니다");
                break;
            };
            let at = next_try(&state.clock, retry_at, DAILY_LIST_RETRY);
            if at >= deadline {
                break;
            }
            tracing::warn!(error = %e, %at, "종목 목록 갱신에 실패했습니다. 이전 목록을 쓰고 그 시각에 다시 받습니다");
            state.clock.sleep_until(at).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    use futures::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::wire::TokenResponse;

    const TOKEN: &str = "ws-log-filter-regression-token";

    use super::*;
    use crate::config::Secret;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::market_source::stream::StreamEvent;

    #[derive(Clone, Default)]
    struct Captured(Arc<Mutex<Vec<u8>>>);

    impl Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    async fn logs_of_one_ws_login(filter: impl Filter<Registry> + Send + Sync + 'static) -> String {
        let out = Captured::default();
        let writer = out.clone();
        let subscriber = tracing_subscriber::registry().with(tracing_subscriber::fmt::layer().with_writer(move || writer.clone()).with_ansi(false).with_filter(filter));
        let _guard = tracing::subscriber::set_default(subscriber);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let peer = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let Message::Text(login) = socket.next().await.unwrap().unwrap() else { panic!("LOGIN frame") };
            assert_eq!(serde_json::from_str::<serde_json::Value>(login.as_str()).unwrap(), serde_json::json!({"trnm":"LOGIN", "token":TOKEN}));
            socket.send(Message::Text(r#"{"trnm":"LOGIN","return_code":0}"#.into())).await.unwrap();
            let _ = socket.next().await;
        });
        let clock = Clock::system();
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("current token needs no HTTP request")));
        let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::new(Secret::new("key".into()), Secret::new("secret".into()), None), clock.clone());
        rest.auth().record_issued(TokenResponse { token: TOKEN.into(), expires_dt: "20991231000000".into() }, clock.now()).unwrap();
        let (stream, mut events) = KiwoomStream::spawn(url, rest, clock);
        let live = tokio::time::timeout(Duration::from_secs(3), events.recv()).await.unwrap();
        assert!(matches!(live, Some(StreamEvent::Live { .. })), "{live:?}");
        drop(stream);
        tokio::time::timeout(Duration::from_secs(3), peer).await.unwrap().unwrap();
        String::from_utf8(out.0.lock().unwrap().clone()).unwrap()
    }

    #[tokio::test]
    async fn trace_logs_never_carry_the_ws_login_token() {
        let _ = tracing_log::LogTracer::init();
        let hex: String = TOKEN.bytes().map(|b| format!("{b:02x}")).collect();
        let leaks = |logs: &str| logs.contains(TOKEN) || logs.contains(&hex);
        let uncapped = logs_of_one_ws_login(tracing_subscriber::EnvFilter::new("trace")).await;
        assert!(leaks(&uncapped), "막지 않으면 tungstenite가 LOGIN 프레임을 찍는다(이 시험이 새는 것을 알아본다)");
        let capped = logs_of_one_ws_login(log_filter("trace")).await;
        assert!(capped.contains("키움 WebSocket 상태"), "로그는 그대로 남는다");
        assert!(!leaks(&capped));
    }

    #[tokio::test]
    async fn a_more_specific_trace_target_still_cannot_log_the_ws_login_token() {
        let _ = tracing_log::LogTracer::init();
        let hex: String = TOKEN.bytes().map(|b| format!("{b:02x}")).collect();
        let logs = logs_of_one_ws_login(log_filter("info,tungstenite::protocol=trace,tokio_tungstenite=trace")).await;
        assert!(logs.contains("키움 WebSocket 상태"), "로그는 그대로 남는다");
        assert!(!logs.contains(TOKEN), "평문 토큰");
        assert!(!logs.contains(&hex), "16진 토큰");
    }

    async fn json_reply(started: &Started, mut req: axum::http::Request<axum::body::Body>) -> (u16, serde_json::Value) {
        use http_body_util::BodyExt;
        use tower::ServiceExt;
        let host = started.listener.local_addr().unwrap().to_string();
        req.headers_mut().insert(axum::http::header::HOST, axum::http::HeaderValue::from_str(&host).unwrap());
        let resp = started.router.clone().oneshot(req).await.unwrap();
        let status = resp.status().as_u16();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    fn test_config(dir: &std::path::Path, extra: &[(&str, String)]) -> Config {
        let mut vars = std::collections::BTreeMap::from([
            ("VALLY_KIWOOM_APP_KEY".to_owned(), "FAKE-KEY".to_owned()),
            ("VALLY_KIWOOM_APP_SECRET".to_owned(), "FAKE-SECRET".to_owned()),
            ("VALLY_KIWOOM_BASE_URL".to_owned(), "http://127.0.0.1:1".to_owned()),
            ("VALLY_KIWOOM_WS_URL".to_owned(), "ws://127.0.0.1:1".to_owned()),
            ("VALLY_BIND".to_owned(), "127.0.0.1:0".to_owned()),
            ("VALLY_DB_PATH".to_owned(), dir.join("user.db").to_string_lossy().into_owned()),
            ("VALLY_SCREENER_DB_PATH".to_owned(), dir.join("screener.duckdb").to_string_lossy().into_owned()),
            ("VALLY_LOCK_PATH".to_owned(), dir.join("server.lock").to_string_lossy().into_owned()),
            ("VALLY_TOKEN_PATH".to_owned(), dir.join("token.json").to_string_lossy().into_owned()),
            ("VALLY_KIWOOM_KEY_PATH".to_owned(), dir.join("kiwoom-key.json").to_string_lossy().into_owned()),
            ("VALLY_CLOCK_START".to_owned(), "20261106203000".to_owned()),
            ("VALLY_SCREENER_UPDATE_ON_START".to_owned(), "off".to_owned()),
        ]);
        for (k, v) in extra {
            vars.insert((*k).to_owned(), v.clone());
        }
        let lock = || Ok(dir.join("server.lock"));
        let token = || Ok(dir.join("token.json"));
        let key = || Ok(dir.join("kiwoom-key.json"));
        let account = || Ok(dir.join("account.json"));
        Config::from_vars(vars, std::collections::BTreeMap::new(), lock, token, key, account).unwrap().0
    }

    fn detached_adapters() -> Adapters {
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("시험은 키움을 부르지 않는다")));
        let (_tx, rx) = tokio::sync::mpsc::channel(1);
        Adapters { kiwoom: Arc::new(transport), kis: None, kis_feed: None, stream: StreamSource::Detached(rx), kiwoom_spacing: Some(Duration::from_millis(1)) }
    }

    #[tokio::test]
    async fn writer_mode_boots_without_opening_store_and_refuses_update_when_writer_lock_is_held() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let external = crate::screener::acquire_writer_lock(&db).unwrap();
        let config = test_config(dir.path(), &[]);
        let lock = InstanceLock::acquire(&config.lock_path).unwrap();
        let started = start(&config, &lock, detached_adapters()).await.unwrap();

        assert!(!db.exists(), "다른 프로세스가 쓰기 잠금을 쥐고 있으면 screener.duckdb를 열거나 만들지 않는다");
        assert!(!started.state.screener.is_configured());
        let (status, body) = json_reply(
            &started,
            axum::http::Request::post("/api/screener/update")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"full":false}"#))
                .unwrap(),
        )
        .await;
        assert_eq!((status, body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (409, Some("screener_not_ready"), Some("writer_elsewhere")), "{body}");

        drop(external);
        let (status, body) = json_reply(
            &started,
            axum::http::Request::post("/api/screener/update")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"full":false}"#))
                .unwrap(),
        )
        .await;
        assert_eq!((status, body["error"]["reason"].as_str()), (409, Some("not_configured")), "{body}");
        assert!(crate::screener::acquire_writer_lock(&db).is_ok(), "저장소를 열지 않은 서버는 쓰기 잠금을 잡아 두지 않는다");
    }

    #[tokio::test]
    async fn copy_mode_never_creates_writer_db_disables_update_and_reports_not_configured_without_copy() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let config = test_config(
            dir.path(),
            &[
                ("VALLY_SCREENER_MODE", "copy".to_owned()),
                ("VALLY_SCREENER_COPY_PATH", copy.to_string_lossy().into_owned()),
            ],
        );
        let lock = InstanceLock::acquire(&config.lock_path).unwrap();
        let started = start(&config, &lock, detached_adapters()).await.unwrap();

        assert!(!db.exists(), "사본 모드는 screener.duckdb를 만들지 않는다");
        assert!(started.state.screener.is_copy_mode());
        assert!(!started.state.screener.is_configured());

        let (status, body) = json_reply(&started, axum::http::Request::get("/api/screener/status").body(axum::body::Body::empty()).unwrap()).await;
        assert_eq!((status, body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (409, Some("screener_not_ready"), Some("not_configured")), "{body}");

        let (status, body) = json_reply(
            &started,
            axum::http::Request::post("/api/screener/update")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"full":false}"#))
                .unwrap(),
        )
        .await;
        assert_eq!((status, body["error"]["reason"].as_str()), (409, Some("writer_elsewhere")), "{body}");

        let (status, body) = json_reply(&started, axum::http::Request::post("/api/screener/update/cancel").body(axum::body::Body::empty()).unwrap()).await;
        assert_eq!((status, body["error"]["reason"].as_str()), (409, Some("writer_elsewhere")), "{body}");

        started.state.screener.fill_lost_listing().await;
        assert!(!db.exists());
    }

    #[tokio::test]
    async fn linked_app_boots_and_closes_orders_when_audit_client_cannot_be_created() {
        let dir = tempfile::tempdir().unwrap();
        let account_path = dir.path().join("state").join("account.json");
        let broken_key = crate::kiwoom::private_file::PrivateFile::new(account_path.with_file_name("order-audit-device-key"));
        broken_key.write(b"corrupted-device-key").unwrap();
        let config = test_config(
            dir.path(),
            &[
                ("VALLY_ACCOUNT_SERVER_URL", "http://127.0.0.1:9".to_owned()),
                ("VALLY_API_URL", "http://127.0.0.1:9".to_owned()),
                ("VALLY_ACCOUNT_STATE_PATH", account_path.to_string_lossy().into_owned()),
            ],
        );
        let lock = InstanceLock::acquire(&config.lock_path).unwrap();
        let started = start(&config, &lock, detached_adapters()).await.expect("감사 클라이언트 실패로 앱 기동을 막지 않는다");
        assert!(matches!(started.state.accounts.order_audit_slot().mode(), Some(crate::order_audit::OrderAuditMode::Unavailable)));
    }
}
