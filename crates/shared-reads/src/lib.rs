use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::Extension;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use contract::ticket::AccountId;
use browser_contract::{Broker, HeatmapThemes, RankingRequest, Revision, Screen, ScreenerFunnelRequest, ScreenerHistoryRequest, ScreenerLinesRequest, ScreenerLiveRequest};
use market_time::Clock;
use server::financials::Financials;
use shared_data::{CollectorPaths, DEFAULT_PAGES, Loaded, SharedData, SharedDataSettings, SymbolsBody};
use server::screener::{IndicatorSources, Screener, custom_indicator_ids};
use server::shared_reads::{self as reads, BacktestService, CatalogStore, CollectedReads, EtfBook, EtfHost, MarketOverview, MarketReads, MemorySnapshots, OperatorMarket, OverviewHost, ReadFailure, ScreenerStore, SnapshotStore};
use broker_io::market_source::Directory;
use server::symbols::SymbolDirectory;

pub const RANKING_BODY_LIMIT: usize = 4 * 1024;
pub const SCREEN_BODY_LIMIT: usize = 64 * 1024;
pub const ETF_RELOAD: Duration = Duration::from_secs(30 * 60);
pub use server::screener::follow::COPY_WATCH;

mod operator_reads;
mod query;

pub use operator_reads::{reaches_operator_key, serves};
use operator_reads::{PROGRAM_SERIES, QUERY_POOL_READS};
pub use query::{AnsweredWithoutSource, QuerySettings, SourceAdmission};
use query::{ProgramSplit, QueryForward, RANKINGS_PATH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadsConfig {
    pub shared_dir: PathBuf,
    pub poll: Duration,
    pub financial_db: Option<PathBuf>,
    pub screener_db: Option<PathBuf>,
    pub snapshot_stale_limit: Duration,
    pub etf: Option<EtfFolders>,
    pub hoga_dir: Option<PathBuf>,
    pub archive_dir: Option<PathBuf>,
    pub query: Option<QuerySettings>,
    pub latest_reuse: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EtfFolders {
    pub pdf_dir: PathBuf,
    pub shares_dir: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReadAccount(pub AccountId);

pub type DocumentFuture<'a> = Pin<Box<dyn Future<Output = Result<Option<serde_json::Value>, String>> + Send + 'a>>;

pub trait AccountDocuments: Send + Sync + 'static {
    fn heatmap_themes(&self, account: AccountId) -> DocumentFuture<'_>;
    fn custom_indicator<'a>(&'a self, account: AccountId, id: &'a str) -> DocumentFuture<'a>;
}

pub struct EtfReads {
    etf: EtfBook,
    screener: Arc<Screener>,
    symbols: Arc<SymbolDirectory>,
    folders: EtfFolders,
}

impl EtfHost for EtfReads {
    fn etf(&self) -> &EtfBook {
        &self.etf
    }

    fn etf_screener(&self) -> &Arc<Screener> {
        &self.screener
    }

    fn etf_symbols(&self) -> &SymbolDirectory {
        &self.symbols
    }
}

pub struct Reads {
    shared: Arc<SharedData>,
    symbols: Arc<SymbolDirectory>,
    loaded_symbols: Mutex<Option<Arc<Loaded<SymbolsBody>>>>,
    financials: Option<Arc<Financials>>,
    catalog: CatalogStore,
    screener: Option<Arc<Screener>>,
    screener_db: Option<PathBuf>,
    pattern: Arc<server::pattern_run::PatternService>,
    etf: Option<Arc<EtfReads>>,
    market: Option<Arc<MarketReads>>,
    quotes: Arc<MarketReads>,
    index_members: Arc<server::index_members::IndexMembersBook>,
    collected: Arc<CollectedReads>,
    collector_paths: CollectorPaths,
    shared_dir: PathBuf,
    quote_minutes: server::quote_minutes::QuoteCache,
    clock: Clock,
    overview: MarketOverview,
    overview_snapshots: MemorySnapshots,
    query: Option<Arc<QueryForward>>,
    backtest: Arc<BacktestService>,
}

impl OverviewHost for Reads {
    fn overview_clock(&self) -> &Clock {
        &self.clock
    }

    fn overview_shared(&self) -> &SharedData {
        &self.shared
    }

    fn overview_symbols(&self) -> &SymbolDirectory {
        &self.symbols
    }

    fn overview_screener(&self) -> Option<&Screener> {
        self.screener.as_deref()
    }

    fn overview_book(&self) -> &MarketOverview {
        &self.overview
    }

    fn overview_catalog(&self) -> &CatalogStore {
        &self.catalog
    }

    fn overview_snapshots(&self) -> &dyn SnapshotStore {
        &self.overview_snapshots
    }

    fn overview_broker(&self) -> Broker {
        Broker::Kiwoom
    }

    fn overview_calendar_paths(&self) -> CollectorPaths {
        self.collector_paths.clone()
    }
}

#[derive(Debug)]
pub struct ReadsError(pub String);

impl std::fmt::Display for ReadsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl Reads {
    pub fn new(config: &ReadsConfig, clock: Clock) -> Result<Arc<Reads>, ReadsError> {
        Reads::with_market(config, clock, None)
    }

    pub fn with_market(config: &ReadsConfig, clock: Clock, market: Option<OperatorMarket>) -> Result<Arc<Reads>, ReadsError> {
        let backtest = Arc::new(BacktestService::default().with_clock(clock.clone()));
        Reads::with_backtest(config, clock, market, backtest)
    }

    pub fn with_backtest(config: &ReadsConfig, clock: Clock, market: Option<OperatorMarket>, backtest: Arc<BacktestService>) -> Result<Arc<Reads>, ReadsError> {
        let shared = SharedData::with_clock(clock.clone());
        shared.enable(config.shared_dir.clone());
        shared.limit_snapshot_age(config.snapshot_stale_limit);
        let symbols = Arc::new(SymbolDirectory::default());
        let financials = config.financial_db.as_deref().map(|path| Financials::read_only(path, clock.clone()));
        let catalog = CatalogStore::default();
        catalog.read_shared(shared.clone());
        if config.etf.is_some() && config.screener_db.is_none() {
            return Err(ReadsError("ETF 읽기는 조건검색 저장소 사본이 있어야 합니다".into()));
        }
        let screener = match &config.screener_db {
            None => None,
            Some(path) => match ScreenerStore::open_read_only(path) {
                Ok(store) => {
                    let screener = reads::shared_screener(store, symbols.clone(), clock.clone());
                    screener.read_shared_snapshots(shared.clone(), config.snapshot_stale_limit);
                    screener.read_daily_micro(config.shared_dir.clone());
                    Some(screener)
                }
                Err(error) => {
                    tracing::error!(%error, "조건검색 저장소 사본을 열지 못해 조건검색과 ETF 읽기를 끈다. 사본을 만든 뒤 다시 시작한다");
                    None
                }
            },
        };
        let etf = match (&config.etf, &screener) {
            (Some(folders), Some(screener)) => Some(Arc::new(EtfReads { etf: EtfBook::following(symbols.updates()), screener: screener.clone(), symbols: symbols.clone(), folders: folders.clone() })),
            _ => None,
        };
        let market = market.map(|market| Arc::new(MarketReads::new(market, shared.clone(), symbols.clone(), clock.clone(), config.latest_reuse).answering_saved_bars(screener.clone())));
        let query = config.query.clone().map(|settings| Arc::new(QueryForward::new(settings, clock.clone()).answering_saved_bars(server::saved_bars::SavedBars::new(screener.clone(), shared.clone(), clock.clone()))));
        let quotes = market.clone().unwrap_or_else(|| Arc::new(MarketReads::new(OperatorMarket::SnapshotOnly, shared.clone(), symbols.clone(), clock.clone(), config.latest_reuse)));
        let paths = CollectorPaths::new(config.hoga_dir.clone(), Some(config.shared_dir.clone())).with_archive(config.archive_dir.clone());
        let collected = Arc::new(CollectedReads::new(paths.clone(), market.as_deref(), shared.clone(), symbols.clone(), screener.clone(), clock.clone()));
        let quote_minutes = collected.new_quote_cache();
        let overview = MarketOverview::default();
        overview.set_financial_db_path(config.financial_db.clone());
        let index_members = server::index_members::IndexMembersBook::from_env(clock.clone());
        Ok(Arc::new(Reads { shared, symbols, index_members, loaded_symbols: Mutex::new(None), financials, catalog, screener, screener_db: config.screener_db.clone(), pattern: Arc::new(server::pattern_run::PatternService::default()), etf, market, quotes, collected, collector_paths: paths, shared_dir: config.shared_dir.clone(), quote_minutes, clock, overview, overview_snapshots: MemorySnapshots::default(), query, backtest }))
    }

    pub fn start(self: &Arc<Self>, config: &ReadsConfig) -> Vec<tokio::task::JoinHandle<()>> {
        let mut tasks = Vec::new();
        let settings = SharedDataSettings { dir: config.shared_dir.clone(), poll: config.poll };
        let reads = self.clone();
        if let (Some(screener), Some(path)) = (self.screener.clone(), config.screener_db.clone()) {
            tasks.push(server::screener::follow::spawn_copy_watcher(screener, path, COPY_WATCH));
        }
        if let Some(market) = &self.market {
            tasks.push(tokio::spawn(reads::keep_bars_fresh(market.bars(), self.clock.clone())));
        }
        if let Some(etf) = self.etf.clone() {
            tasks.push(tokio::spawn(async move {
                let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + ETF_RELOAD, ETF_RELOAD);
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    tick.tick().await;
                    etf.etf.read_folders(Some(&etf.folders.pdf_dir), Some(&etf.folders.shares_dir)).await;
                }
            }));
        }
        tasks.push(tokio::spawn(async move {
            let mut tick = tokio::time::interval(settings.poll);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                reads.refresh(&settings.dir).await;
            }
        }));
        tasks
    }

    pub async fn refresh(&self, dir: &std::path::Path) {
        self.shared.poll_once(dir).await;
        self.sync_symbols();
    }

    pub fn is_trading_day(&self, day: domain::KstDate) -> bool {
        server::calendar::is_trading_day(&self.collector_paths, day)
    }

    pub fn trading_hours(&self, day: domain::KstDate) -> Option<server::calendar::TradingHours> {
        self.is_trading_day(day).then(|| server::calendar::trading_hours_for(&self.collector_paths, day))
    }

    pub async fn calendar_snapshot_async(&self, day: domain::KstDate) -> server::calendar::CalendarSnapshot {
        server::calendar::CalendarSnapshot::load_async(self.collector_paths.clone(), day).await
    }

    pub fn clock_now(&self) -> domain::KstTime {
        self.clock.now()
    }

    pub async fn reload_etf(&self) {
        if let Some(etf) = &self.etf {
            etf.etf.read_folders(Some(&etf.folders.pdf_dir), Some(&etf.folders.shares_dir)).await;
        }
    }

    fn sync_symbols(&self) {
        let Some(current) = self.shared.symbols.current() else { return };
        let mut loaded = self.loaded_symbols.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if loaded.as_ref().is_some_and(|previous| Arc::ptr_eq(previous, &current)) {
            return;
        }
        let directory = server::symbols::directory_of_body(&current.body);
        tracing::info!(count = directory.len(), date = %current.header.observation_date, "공용 자료의 종목 사전을 바꿨습니다");
        self.symbols.replace(directory);
        *loaded = Some(current);
    }

    pub fn shared(&self) -> &SharedData {
        &self.shared
    }

    pub fn screener_copy(&self) -> Option<(&Screener, &std::path::Path)> {
        self.screener.as_deref().zip(self.screener_db.as_deref())
    }

    pub fn backtest_service(&self) -> &BacktestService {
        &self.backtest
    }

    pub fn query_settings(&self) -> Option<&QuerySettings> {
        self.query.as_deref().map(QueryForward::settings)
    }

    pub fn source_phase(&self) -> Option<(broker_io::market_source::health::HealthPhase, i64)> {
        self.query.as_ref()?.source_phase()
    }

    fn quote_sources(&self) -> server::quote_minutes::QuoteSources<'_> {
        server::quote_minutes::QuoteSources { symbols: &self.symbols, shared_dir: Some(&self.shared_dir), archive_dir: self.collector_paths.archive_dir(), clock: &self.clock }
    }

    pub fn directory(&self) -> Result<Arc<Directory>, ReadFailure> {
        self.symbols.updates().borrow().clone().ok_or_else(|| reads::not_prepared("종목 사전이 아직 준비되지 않았습니다"))
    }

    async fn unprepared_ranking(&self, request: &RankingRequest, body: axum::body::Bytes, admission: Option<SourceAdmission>) -> Response {
        if u8::from(request.pages) > DEFAULT_PAGES {
            return reads::unprepared_ranking().into_response();
        }
        if let Some(refused) = admission.and_then(|admission| admission.refusal()) {
            return refused;
        }
        match (&self.query, &self.market) {
            (Some(query), _) => query.answer_ranking(body).await,
            (None, Some(market)) => market.shown(|reads| reads.unprepared_ranking(request)).await.into_response(),
            (None, None) => reads::unprepared_ranking().into_response(),
        }
    }

    pub fn router(self: &Arc<Self>, documents: Option<Arc<dyn AccountDocuments>>) -> Router {
        let mut router = Router::new()
            .route("/api/symbols", get(search))
            .route("/api/symbols/{code}", get(symbol))
            .route("/api/symbol-logos", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::shown_logos(Some(r.shared_dir.clone()), &q).await }))
            .route(RANKINGS_PATH, post(rankings).layer(DefaultBodyLimit::disable()))
            .route("/api/symbols/{code}/quote-totals", get(|State(r): State<Arc<Reads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { server::quote_minutes::totals_from(&r.quote_sources(), &r.quote_minutes, &code, &q).await.map(Json) }))
            .route("/api/symbols/{code}/quote-depth", get(|State(r): State<Arc<Reads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { server::quote_minutes::depth_from(&r.quote_sources(), &r.quote_minutes, &code, &q).await.map(Json) }))
            .merge(server::index_members::routes(self.index_members.clone()))
            .merge(reads::overview_routes::<Reads>())
            .with_state(self.clone());
        match &self.query {
            Some(query) => {
                let beside = self.collected.routes_beside_the_query_pool();
                let forwarded = QUERY_POOL_READS.iter().fold(Router::new(), |routes, path| routes.route(path, get(forward_query)));
                let program = Arc::new(ProgramSplit { query: query.clone(), local: beside.program_series.with_state(self.collected.clone()) });
                router = router
                    .merge(beside.others.with_state(self.collected.clone()))
                    .merge(forwarded.with_state(query.clone()))
                    .merge(Router::new().route(PROGRAM_SERIES, get(program_series_split)).with_state(program));
            }
            None => {
                router = router
                    .merge(self.collected.routes().with_state(self.collected.clone()))
                    .merge(Router::new().route("/api/quotes", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.quotes(&q)).await })).with_state(self.quotes.clone()));
            }
        }
        if let Some(screener) = &self.screener {
            router = router.merge(
                Router::new()
                    .route("/api/screener/status", get(|State(screener): State<Arc<Screener>>| async move { screener.shared_status().await.map(Json) }))
                    .with_state(screener.clone()),
            );
            router = router.merge(
                Router::new()
                    .route("/api/screener/run", post(run_screen).layer(DefaultBodyLimit::disable()))
                    .route("/api/screener/live", post(live_screen).layer(DefaultBodyLimit::disable()))
                    .route("/api/screener/history", post(history_screen).layer(DefaultBodyLimit::disable()))
                    .route("/api/screener/funnel", post(screen_funnel).layer(DefaultBodyLimit::disable()))
                    .route("/api/screener/lines", post(screen_lines).layer(DefaultBodyLimit::disable()))
                    .route("/api/screener/condition-code", post(reads::screener_condition_code).layer(DefaultBodyLimit::disable()))
                    .with_state(ScreenState { screener: screener.clone(), documents: documents.clone() }),
            );
            router = router.merge(
                Router::new()
                    .route("/api/patterns/similar", post(similar_patterns).layer(DefaultBodyLimit::disable()))
                    .with_state(PatternState { screener: screener.clone(), service: self.pattern.clone() }),
            );
        }
        let backtest_vi = Router::new().route("/api/backtest/vi", get(backtest_vi)).with_state(self.collected.clone());
        router = router.merge(backtest_vi);
        router = router.merge(Router::new().route("/api/watch/day", get(watch_day)).with_state(self.clone()));
        router = router.merge(Router::new().route("/api/symbols/{code}/investor-sides", get(investor_sides)).layer(Extension(Arc::new(reads::InvestorSidesBook::default()))).with_state(self.clone()));
        router = router.merge(Router::new().route("/api/rankings/flow", post(ranking_flow)).layer(Extension(Arc::new(reads::RankingFlowBook::default()))).with_state(self.clone()));
        router = router.merge(
            Router::new()
                .route("/api/whales/flow", get(whale_flow))
                .route("/api/whales/lines", get(whale_lines))
                .layer(Extension(Arc::new(reads::WhaleFlowBook::default())))
                .with_state(self.clone()),
        );
        if let Some(screener) = &self.screener {
            let state = BacktestState { screener: screener.clone(), service: self.backtest.clone() };
            router = router.merge(
                Router::new()
                    .route("/api/backtest/run", post(backtest_run))
                    .route("/api/backtest/verdict", post(backtest_verdict))
                    .route("/api/backtest/candidates", post(backtest_candidates))
                    .route("/api/backtest/timing", post(backtest_timing))
                    .route("/api/backtest/trace", post(backtest_trace))
                    .route("/api/backtest/sweep", post(backtest_sweep))
                    .layer(DefaultBodyLimit::disable())
                    .with_state(state),
            );
            router = router.merge(
                Router::new()
                    .route("/api/backtest/from-screen", post(backtest_from_screen).layer(DefaultBodyLimit::disable()))
                    .with_state(ScreenState { screener: screener.clone(), documents: documents.clone() }),
            );
        }
        if let Some(market) = self.market.as_ref().filter(|_| self.query.is_none()) {
            router = router.merge(
                Router::new()
                    .route("/api/bars", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.bars_page(&q)).await }))
                    .route("/api/bars/jump", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.jump_bars_page(&q)).await }))
                    .route("/api/symbols/{code}/day-summary", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.day_summary(&code, &q)).await }))
                    .route("/api/symbols/{code}/krx-close", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>| async move { m.shown(|reads| reads.krx_close(&code)).await }))
                    .route("/api/symbols/{code}/fundamentals", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>| async move { m.shown(|reads| reads.fundamentals(&code)).await }))
                    .route("/api/symbols/{code}/order-book", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.order_book(&code, &q)).await }))
                    .route("/api/symbols/{code}/trades", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.trades(&code, &q)).await }))
                    .route("/api/kiwoom-themes", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.theme_list(&q)).await }))
                    .route("/api/kiwoom-themes/{code}", get(|State(m): State<Arc<MarketReads>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.theme_members(&code, &q)).await }))
                    .route("/api/news", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.news_list(&q)).await }))
                    .route("/api/news/article", get(|State(m): State<Arc<MarketReads>>, Query(q): Query<HashMap<String, String>>| async move { m.shown(|reads| reads.news_article(&q)).await }))
                    .with_state(market.clone()),
            );
        }
        if let Some(etf) = &self.etf {
            router = router.merge(reads::etf_routes::<EtfReads>().with_state(etf.clone()));
        }
        if let Some(documents) = documents {
            router = router.merge(
                Router::new()
                    .route("/api/heatmap/board", get(heatmap_board))
                    .route("/api/heatmap/flow", get(heatmap_flow))
                    .with_state(HeatmapState { reads: self.clone(), documents }),
            );
        }
        if let Some(financials) = &self.financials {
            router = router.merge(server::financials::routes_with(financials.clone(), self.symbols.clone(), || reads::not_prepared("종목 사전이 아직 준비되지 않았습니다")));
        }
        router
    }
}

async fn forward_query(State(query): State<Arc<QueryForward>>, uri: axum::http::Uri) -> Response {
    query.answer(&uri).await
}

async fn program_series_split(State(split): State<Arc<ProgramSplit>>, Query(q): Query<HashMap<String, String>>, request: axum::extract::Request) -> Response {
    split.answer(&q, request).await
}

async fn search(State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Vec<browser_contract::SymbolInfo>>, ReadFailure> {
    let filter = reads::search_filter(&q)?;
    let query = q.get("q").map_or("", String::as_str);
    if broker_io::market_source::normalize(query).is_empty() {
        return Ok(Json(Vec::new()));
    }
    let directory: Arc<Directory> = r.directory()?;
    Ok(Json(reads::search_in(directory.as_ref(), query, filter)))
}

async fn symbol(State(r): State<Arc<Reads>>, Path(code): Path<String>) -> Result<Json<browser_contract::SymbolInfo>, ReadFailure> {
    let symbol = reads::parse_symbol(&code)?;
    let directory: Arc<Directory> = r.directory()?;
    reads::symbol_in(directory.as_ref(), symbol, &code).map(Json)
}

async fn rankings(State(r): State<Arc<Reads>>, admission: Option<axum::Extension<SourceAdmission>>, body: Body) -> Response {
    let body = match to_bytes(body, RANKING_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(RANKING_BODY_LIMIT).into_response(),
    };
    let request: RankingRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("순위 요청 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let now = r.clock.now();
    let found = match reads::find_ranking(&r.shared, &request, true, now) {
        Ok(Some(found)) => found,
        Ok(None) => return r.unprepared_ranking(&request, body, admission.map(|admission| admission.0)).await,
        Err(failure) => return failure.into_response(),
    };
    match r.directory().and_then(|directory| found.present(&directory, now)) {
        Ok(page) => Json(page).into_response(),
        Err(failure) => failure.into_response(),
    }
}

#[derive(Clone)]
struct BacktestState {
    screener: Arc<Screener>,
    service: Arc<BacktestService>,
}

fn account_owner(account: ReadAccount) -> impl FnOnce(Option<&str>) -> Result<String, ReadFailure> {
    move |_| Ok(format!("account:{}", account.0.to_base64url()))
}

async fn backtest_run(State(s): State<BacktestState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    reads::backtest_run(&s.screener, &s.service, body, account_owner(account)).await.into_response()
}

async fn backtest_verdict(State(s): State<BacktestState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    reads::backtest_verdict(&s.screener, &s.service, body, account_owner(account)).await.into_response()
}

async fn backtest_candidates(State(s): State<BacktestState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    reads::backtest_candidates(&s.screener, &s.service, body, account_owner(account)).await.into_response()
}

async fn backtest_timing(State(s): State<BacktestState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    reads::backtest_timing(&s.screener, &s.service, body, account_owner(account)).await.into_response()
}

async fn backtest_trace(State(s): State<BacktestState>, body: Body) -> Response {
    reads::backtest_trace(&s.screener, &s.service, body).await.into_response()
}

async fn backtest_sweep(State(s): State<BacktestState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    reads::backtest_sweep(&s.screener, &s.service, body, account_owner(account)).await.into_response()
}

async fn backtest_from_screen(State(state): State<ScreenState>, account: Option<Extension<ReadAccount>>, body: Body) -> Response {
    let screen = match reads::backtest_screen_body(body).await {
        Ok(screen) => screen,
        Err(failure) => return failure.into_response(),
    };
    let indicators = match state.indicators(account, &screen).await {
        Ok(indicators) => indicators,
        Err(failure) => return failure.into_response(),
    };
    reads::backtest_from_screen(screen, indicators).await.into_response()
}

async fn backtest_vi(State(collected): State<Arc<CollectedReads>>, Query(q): Query<HashMap<String, String>>) -> Response {
    collected.backtest_vi(&q).await.into_response()
}

#[derive(Clone)]
struct ScreenState {
    screener: Arc<Screener>,
    documents: Option<Arc<dyn AccountDocuments>>,
}

impl ScreenState {
    async fn indicators(&self, account: Option<Extension<ReadAccount>>, screen: &Screen) -> Result<IndicatorSources, ReadFailure> {
        let ids = custom_indicator_ids(screen)?;
        let mut owned = BTreeMap::new();
        if ids.is_empty() {
            return Ok(IndicatorSources::Account(owned));
        }
        let (Some(Extension(account)), Some(documents)) = (account, &self.documents) else {
            return Ok(IndicatorSources::SignedOut);
        };
        for id in ids {
            let found = documents.custom_indicator(account.0, &id).await.map_err(|error| {
                tracing::error!(%error, "계정의 내 지표를 읽지 못했습니다");
                reads::internal("내 지표를 읽지 못했습니다. 잠시 뒤 다시 시도하세요")
            })?;
            if let Some(source) = found.as_ref().and_then(|body| body["source"].as_str()) {
                owned.insert(id, source.to_owned());
            }
        }
        Ok(IndicatorSources::Account(owned))
    }
}

async fn run_screen(State(state): State<ScreenState>, account: Option<Extension<ReadAccount>>, body: Body) -> Response {
    let body = match to_bytes(body, SCREEN_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(SCREEN_BODY_LIMIT).into_response(),
    };
    let screen: Screen = match serde_json::from_slice(&body) {
        Ok(screen) => screen,
        Err(error) => return reads::invalid(format!("조건식 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let indicators = match state.indicators(account, &screen).await {
        Ok(indicators) => indicators,
        Err(failure) => return failure.into_response(),
    };
    match state.screener.run_shared_with(&screen, indicators).await {
        Ok(result) => Json(result).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn live_screen(State(state): State<ScreenState>, account: Option<Extension<ReadAccount>>, body: Body) -> Response {
    let body = match to_bytes(body, SCREEN_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(SCREEN_BODY_LIMIT).into_response(),
    };
    let request: ScreenerLiveRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("자동 갱신 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let indicators = match state.indicators(account, &request.screen).await {
        Ok(indicators) => indicators,
        Err(failure) => return failure.into_response(),
    };
    match state.screener.live_shared_with(&request, indicators).await {
        Ok(reply) => Json(reply).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn history_screen(
    State(state): State<ScreenState>,
    account: Option<Extension<ReadAccount>>,
    body: Body,
) -> Response {
    let body = match to_bytes(body, SCREEN_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(SCREEN_BODY_LIMIT).into_response(),
    };
    let request: ScreenerHistoryRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("과거 실행 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let owner = screen_owner(&account);
    let indicators = match state.indicators(account, &request.screen).await {
        Ok(indicators) => indicators,
        Err(failure) => return failure.into_response(),
    };
    match state.screener.run_history_screen(request, indicators, &owner).await {
        Ok(result) => Json(result).into_response(),
        Err(failure) => failure.into_response(),
    }
}

fn screen_owner(account: &Option<Extension<ReadAccount>>) -> String {
    match account {
        Some(Extension(account)) => format!("account:{}", account.0.to_base64url()),
        None => "operator".to_owned(),
    }
}

async fn screen_funnel(State(state): State<ScreenState>, account: Option<Extension<ReadAccount>>, body: Body) -> Response {
    let body = match to_bytes(body, SCREEN_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(SCREEN_BODY_LIMIT).into_response(),
    };
    let request: ScreenerFunnelRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("조건별 종목 수 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let owner = screen_owner(&account);
    let indicators = match state.indicators(account, &request.screen).await {
        Ok(indicators) => indicators,
        Err(failure) => return failure.into_response(),
    };
    match state.screener.funnel(&request, indicators, &owner, true).await {
        Ok(funnel) => Json(funnel).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn screen_lines(State(state): State<ScreenState>, body: Body) -> Response {
    let body = match to_bytes(body, SCREEN_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(SCREEN_BODY_LIMIT).into_response(),
    };
    let request: ScreenerLinesRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("종가 선 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    match state.screener.day_lines(request).await {
        Ok(lines) => Json(lines).into_response(),
        Err(failure) => failure.into_response(),
    }
}

#[derive(Clone)]
struct PatternState {
    screener: Arc<Screener>,
    service: Arc<server::pattern_run::PatternService>,
}

async fn similar_patterns(State(state): State<PatternState>, Extension(account): Extension<ReadAccount>, body: Body) -> Response {
    match reads::search_similar_patterns(&state.service, &state.screener, &account.0.to_base64url(), body).await {
        Ok(found) => found.into_response(),
        Err(failure) => failure.into_response(),
    }
}

#[derive(Clone)]
struct HeatmapState {
    reads: Arc<Reads>,
    documents: Arc<dyn AccountDocuments>,
}

async fn themes_of(state: &HeatmapState, account: AccountId) -> Result<HeatmapThemes, ReadFailure> {
    let empty = || HeatmapThemes { themes: Vec::new(), revision: Revision(0) };
    match state.documents.heatmap_themes(account).await {
        Ok(None) => Ok(empty()),
        Ok(Some(body)) => {
            let themes: HeatmapThemes = serde_json::from_value(body).map_err(|error| reads::invalid(format!("저장된 히트맵 테마를 읽지 못했습니다: {error}")))?;
            reads::check_heatmap_themes(&themes)?;
            Ok(themes)
        }
        Err(error) => {
            tracing::warn!(%error, "히트맵 테마 문서를 읽지 못했습니다");
            Err(reads::not_prepared("히트맵 테마 문서를 읽지 못했습니다"))
        }
    }
}

async fn heatmap_board(State(state): State<HeatmapState>, account: Option<Extension<ReadAccount>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let themes = match reads::heatmap_source_is_kiwoom(&q) {
        true => HeatmapThemes { themes: Vec::new(), revision: Revision(0) },
        false => match account {
            Some(Extension(account)) => match themes_of(&state, account.0).await {
                Ok(themes) => themes,
                Err(failure) => return failure.into_response(),
            },
            None => return reads::signed_out().into_response(),
        },
    };
    let directory = state.reads.symbols.updates().borrow().clone();
    match reads::heatmap_board(&state.reads.shared, &state.reads.catalog, directory, &q, themes) {
        Ok(board) => Json(board).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn watch_day(State(reads): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let now = reads.clock.now();
    match reads::watch_day(&reads.shared, now, reads.is_trading_day(now.kst_date()), &q) {
        Ok(page) => Json(page).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn investor_sides(State(r): State<Arc<Reads>>, Extension(book): Extension<Arc<reads::InvestorSidesBook>>, Path(code): Path<String>) -> Response {
    match reads::investor_sides(&book, Some(r.shared_dir.clone()), r.clock.now(), &code).await {
        Ok(sides) => Json(sides).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn whale_flow(State(r): State<Arc<Reads>>, Extension(book): Extension<Arc<reads::WhaleFlowBook>>, Query(q): Query<HashMap<String, String>>) -> Response {
    match reads::whale_flow(book, Some(r.shared_dir.clone()), r.clock.now(), &q).await {
        Ok(page) => Json(page).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn whale_lines(State(r): State<Arc<Reads>>, Extension(book): Extension<Arc<reads::WhaleFlowBook>>, Query(q): Query<HashMap<String, String>>) -> Response {
    match reads::whale_lines(book, Some(r.shared_dir.clone()), r.clock.now(), &q).await {
        Ok(page) => Json(page).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn ranking_flow(State(r): State<Arc<Reads>>, Extension(book): Extension<Arc<reads::RankingFlowBook>>, body: Body) -> Response {
    let request = match reads::ranking_flow_request(body).await {
        Ok(request) => request,
        Err(failure) => return failure.into_response(),
    };
    let now = r.clock.now();
    match r.directory() {
        Ok(directory) => Json(reads::ranking_flow(&book, &r.shared, &directory, now, r.is_trading_day(now.kst_date()), &request)).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn heatmap_flow(State(state): State<HeatmapState>, Extension(account): Extension<ReadAccount>, Query(q): Query<HashMap<String, String>>) -> Response {
    let themes = match themes_of(&state, account.0).await {
        Ok(themes) => themes,
        Err(failure) => return failure.into_response(),
    };
    let allowed: HashSet<_> = themes.themes.iter().flat_map(|theme| &theme.symbols).filter_map(|code| reads::parse_symbol(&code.0).ok()).collect();
    let directory = state.reads.symbols.updates().borrow().clone();
    match reads::heatmap_flow(&state.reads.shared, state.reads.clock.now(), directory.as_deref(), &q, &allowed) {
        Ok(series) => Json(series).into_response(),
        Err(failure) => failure.into_response(),
    }
}

