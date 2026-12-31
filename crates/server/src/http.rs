//! 브라우저 REST와 정적 파일(backend.md §8.2, §8.5).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{any, get};
use domain::{BarSession, Feed, KstTime, Period, SeriesKey, Symbol, Venue};
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::{CompressionLayer, CompressionLevel};

use crate::api;
use crate::bars::{BarError, BarService, DEFAULT_LIMIT, MAX_LIMIT};
use crate::clock::Clock;
use crate::db::AppDb;
use crate::kiwoom::link::Link;
use crate::kiwoom::rest::KiwoomRest;
use crate::market::hub::{HubHandle, HubSnapshot};
use crate::market_source::route::FeatureRoute;
use crate::market_source::{MarketSource, SourceFailure};
use crate::screener::Screener;
use crate::symbols::{NotReady, SearchFilter, SymbolDirectory};

pub struct AppState {
    pub symbols: Arc<SymbolDirectory>,
    pub bars: Arc<BarService>,
    pub rest: KiwoomRest,
    pub source: Arc<dyn MarketSource>,
    pub route: Arc<FeatureRoute>,
    pub db: AppDb,
    pub clock: Clock,
    pub static_dir: PathBuf,
    pub hub: HubHandle,
    pub screener: Arc<Screener>,
    pub index_members: Arc<crate::index_members::IndexMembersBook>,
    pub backtest: Arc<crate::backtest_run::BacktestService>,
    pub pattern: Arc<crate::pattern_run::PatternService>,
    pub assist: Arc<crate::script_assist::AssistSlot>,
    pub link: Link,
    pub keys: Arc<crate::kiwoom::keys::KeyRing>,
    pub system: crate::system_routes::SystemState,
    pub registered: tokio::sync::watch::Receiver<crate::market_source::stream::DesiredFeeds>,
    pub seat_rules: Arc<dyn crate::market_source::stream::SeatRules>,
    pub rankings: crate::rankings::RankingCache,
    pub market_overview: crate::market_overview::MarketOverview,
    pub etf: crate::etf::EtfBook,
    pub kiwoom_catalog: crate::kiwoom_themes::CatalogStore,
    pub generation: crate::market_source::SourceGeneration,
    pub market_control: Arc<crate::market_source::control::MarketControl>,
    pub shared_data: Arc<crate::shared_data::SharedData>,
    pub saved_only: crate::saved_bars::SavedOnly,
    pub collector_paths: Arc<crate::shared_data::CollectorPathsSlot>,
    pub book_replay: Arc<crate::book_replay::BookReplay>,
    pub collected: Arc<crate::collected::Collected>,
    pub micro_events: Arc<crate::micro_events::MicroEventService>,
    pub move_reasons: Arc<crate::move_reasons::MoveReasonCache>,
    pub fresh_walls: Arc<crate::fresh_walls::FreshWallService>,
    pub premarket: Arc<crate::premarket::PreMarketService>,
    pub heatmap_quotes: Arc<crate::heatmap_board::QuoteCache>,
    pub heatmap_flow: Arc<crate::heatmap_flow::FlowCache>,
    pub quote_minutes: Arc<crate::quote_minutes::QuoteCache>,
    pub program_trades: Arc<crate::intraday_feed::ProgramTradeCache>,
    pub daily_program: Arc<crate::micro_series::DailyProgramCache>,
    pub investor_days: Arc<crate::investor_days::InvestorDayCache>,
    pub(crate) shutdown: Shutdown,
}

pub(crate) struct Shutdown {
    signal: tokio::sync::watch::Sender<bool>,
    active_ws: tokio::sync::watch::Sender<usize>,
    ws_seams: crate::ws::WsSeams,
    tasks: std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

impl Shutdown {
    pub(crate) fn with_ws(ws_seams: crate::ws::WsSeams) -> Self {
        let (signal, _) = tokio::sync::watch::channel(false);
        let (active_ws, _) = tokio::sync::watch::channel(0);
        Self {
            signal,
            active_ws,
            ws_seams,
            tasks: std::sync::Mutex::new(Vec::new()),
        }
    }
}

pub(crate) struct WsConnectionGuard {
    active_ws: tokio::sync::watch::Sender<usize>,
}

impl Drop for WsConnectionGuard {
    fn drop(&mut self) {
        self.active_ws.send_modify(|count| *count = count.saturating_sub(1));
    }
}

impl AppState {
    pub fn subscribe_shutdown(&self) -> tokio::sync::watch::Receiver<bool> {
        self.shutdown.signal.subscribe()
    }

    pub fn begin_shutdown(&self) {
        self.shutdown.signal.send_replace(true);
        self.screener.begin_shutdown();
    }

    pub(crate) fn ws_peer_close_timeout(&self) -> Duration {
        self.shutdown.ws_seams.peer_close_timeout
    }

    pub(crate) fn ws_write_hook(&self) -> Option<crate::ws::testing::WsWriteHook> {
        self.shutdown.ws_seams.write_hook.clone()
    }

    pub(crate) fn track_ws(&self) -> WsConnectionGuard {
        self.shutdown.active_ws.send_modify(|count| *count = count.saturating_add(1));
        WsConnectionGuard { active_ws: self.shutdown.active_ws.clone() }
    }

    pub async fn wait_for_ws_drain(&self, timeout: Duration) {
        let mut active = self.shutdown.active_ws.subscribe();
        let _ = tokio::time::timeout(timeout, active.wait_for(|count| *count == 0)).await;
    }

    pub fn register_shutdown_task(&self, task: tokio::task::JoinHandle<()>) {
        self.shutdown.tasks.lock().expect("shutdown tasks 잠금").push(task);
    }

    pub async fn wait_for_shutdown_tasks(&self, timeout: Duration) {
        let tasks = std::mem::take(&mut *self.shutdown.tasks.lock().expect("shutdown tasks 잠금"));
        let _ = tokio::time::timeout(timeout, async move {
            for task in tasks {
                let _ = task.await;
            }
        })
        .await;
    }
}

pub(crate) fn base_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/server-mode", get(server_mode))
        .route("/api/symbols", get(search))
        .route("/api/symbols/{code}", get(symbol))
        .route("/api/symbols/{code}/fundamentals", get(fundamentals))
        .route("/api/symbols/{code}/day-summary", get(day_summary))
        .route("/api/symbols/{code}/krx-close", get(krx_close))
        .route("/api/bars", get(bars))
        .route("/api/bars/jump", get(jump_bars))
        .route("/api/quotes", get(quotes))
        .route("/api/ws", get(crate::ws::upgrade))
        .merge(crate::user_routes::routes())
        .merge(crate::drawings::routes())
        .merge(crate::strategies::routes())
        .merge(crate::similar_patterns::routes())
        .merge(crate::custom_indicators::routes())
        .merge(crate::setup_bundle::routes(state.clone()))
        .merge(crate::screener::routes())
        .merge(crate::backtest_run::routes())
        .merge(crate::pattern_run::routes())
        .merge(crate::script_assist::routes())
        .merge(crate::investors::routes())
        .merge(crate::investor_sides::routes())
        .merge(crate::intraday_feed::routes())
        .merge(crate::book_replay::routes())
        .merge(crate::brokers::routes())
        .merge(crate::after_hours::routes())
        .merge(crate::move_reasons::routes())
        .merge(crate::leading_sectors::routes())
        .merge(crate::stock_stories::routes())
        .merge(crate::market_briefs::routes())
        .merge(crate::micro_events::routes())
        .merge(crate::fresh_walls::routes())
        .merge(crate::micro_series::routes())
        .merge(crate::premarket::routes())
        .merge(crate::expected_history::routes())
        .merge(crate::rankings::routes())
        .merge(crate::market_overview::routes::<AppState>())
        .merge(crate::etf::routes())
        .merge(crate::symbol_logos::routes())
        .merge(crate::index_members::routes(state.index_members.clone()))
        .merge(crate::heatmap_board::routes(state.heatmap_quotes.clone()))
        .merge(crate::kiwoom_themes::routes())
        .merge(crate::news::routes())
        .merge(crate::heatmap_flow::routes(state.heatmap_flow.clone()))
        .merge(crate::watch_day::routes())
        .merge(crate::whale_flow::routes())
        .merge(crate::quote_minutes::routes(state.quote_minutes.clone()))
        .merge(crate::system_routes::routes(state.clone()))
        .merge(crate::kiwoom::operations::routes())
        .merge(crate::collector::routes())
        .route("/api", any(api_not_found))
        .route("/api/{*rest}", any(api_not_found))
        .method_not_allowed_fallback(method_not_allowed)
        .fallback(static_file)
        .layer(compression())
        .with_state(state)
}

const COMPRESSION_QUALITY: i32 = 4;

async fn server_mode(State(st): State<Arc<AppState>>) -> Json<api::ServerMode> {
    let calendar = crate::calendar::CalendarSnapshot::load_async(st.collector_paths.snapshot(), st.clock.now().kst_date()).await;
    Json(calendar.server_mode(api::ServerModeKind::Local))
}

fn compression() -> CompressionLayer<impl Predicate> {
    CompressionLayer::new()
        .quality(CompressionLevel::Precise(COMPRESSION_QUALITY))
        .compress_when(DefaultPredicate::new().and(NotForContentType::const_new("font/woff2")).and(NotForContentType::const_new("font/woff")).and(NotForContentType::const_new("application/zip")).and(NotForContentType::const_new(crate::backtest_sweep::NDJSON)))
}

pub fn router(state: Arc<AppState>) -> Router {
    base_router(state).layer(axum::middleware::from_fn_with_state(crate::http_log::HttpLogConfig::default(), crate::http_log::observe))
}

/// 오류 응답. 코드마다 HTTP 상태가 하나다.
#[derive(Debug)]
pub struct ApiFailure {
    code: api::ApiErrorCode,
    message: String,
    reason: Option<api::ApiErrorReason>,
    retry_at: Option<KstTime>,
    manual_action_required: bool,
    link_closure: api::LinkClosure,
}

impl ApiFailure {
    pub(crate) fn kiwoom_absent(&self) -> bool {
        self.code == api::ApiErrorCode::NotPrepared || self.reason.is_some_and(|reason| reason.kiwoom_unusable(self.link_closure))
    }

    pub(crate) fn new(code: api::ApiErrorCode, message: impl Into<String>) -> Self {
        ApiFailure { code, message: message.into(), reason: None, retry_at: None, manual_action_required: false, link_closure: api::LinkClosure::NotClosed }
    }

    fn source(failure: &SourceFailure) -> Self {
        let message = failure.reason.upstream_message(None, failure.retry_at).unwrap_or_else(|| failure.message.clone());
        ApiFailure { code: failure.code, message, reason: Some(failure.reason), retry_at: failure.retry_at, manual_action_required: failure.manual_action_required, link_closure: failure.link_closure }
    }

    pub(crate) fn kiwoom_protocol(message: impl Into<String>) -> Self {
        let message = message.into();
        tracing::error!(reason = %message, "키움 응답이 약속과 다릅니다");
        let reason = api::ApiErrorReason::Protocol;
        ApiFailure { reason: Some(reason), ..ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, reason.upstream_text().unwrap_or_default()) }
    }

    fn list_not_ready(now: KstTime) -> Self {
        ApiFailure {
            reason: Some(api::ApiErrorReason::SymbolListLoading),
            retry_at: Some(now),
            ..ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "종목 목록을 아직 받지 못했습니다. 잠시 뒤 다시 시도하세요")
        }
    }

    pub(crate) fn busy(message: impl Into<String>, retry_at: KstTime) -> Self {
        ApiFailure { reason: Some(api::ApiErrorReason::RateLimited), retry_at: Some(retry_at), ..ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, message) }
    }

    pub(crate) fn rate_limited(message: impl Into<String>) -> Self {
        ApiFailure { reason: Some(api::ApiErrorReason::RateLimited), ..ApiFailure::new(api::ApiErrorCode::RateLimited, message) }
    }

    pub(crate) fn reason(&self) -> Option<api::ApiErrorReason> {
        self.reason
    }

    pub(crate) fn retry_at(&self) -> Option<KstTime> {
        self.retry_at
    }

    #[cfg(test)]
    pub(crate) fn message(&self) -> &str {
        &self.message
    }

    #[cfg(test)]
    pub(crate) fn with_reason(self, reason: api::ApiErrorReason, retry_at: Option<KstTime>) -> Self {
        ApiFailure { reason: Some(reason), retry_at, ..self }
    }

    pub(crate) fn bad_request(message: impl Into<String>) -> Self {
        ApiFailure::new(api::ApiErrorCode::BadRequest, message)
    }

    pub(crate) fn screener_not_ready(reason: api::ApiErrorReason, message: impl Into<String>) -> Self {
        ApiFailure { reason: Some(reason), ..ApiFailure::new(api::ApiErrorCode::ScreenerNotReady, message) }
    }

    pub(crate) fn screener_not_ready_with(reason: api::ApiErrorReason, message: impl Into<String>, retry_at: Option<KstTime>, manual_action_required: bool) -> Self {
        ApiFailure { reason: Some(reason), retry_at, manual_action_required, ..ApiFailure::new(api::ApiErrorCode::ScreenerNotReady, message) }
    }
}

pub fn status_of(code: api::ApiErrorCode) -> StatusCode {
    use api::ApiErrorCode::*;
    match code {
        BadRequest => StatusCode::BAD_REQUEST,
        NotFound | UnknownSymbol | NotPrepared => StatusCode::NOT_FOUND,
        KiwoomUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        // 키움이 우리 인증을 거절했다. 다시 시도해도 낫지 않으므로 503이 아니라 502로 둔다.
        KiwoomAuthFailed => StatusCode::BAD_GATEWAY,
        Forbidden => StatusCode::FORBIDDEN,
        SignedOut => StatusCode::UNAUTHORIZED,
        CollectorUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        Conflict | StaleRevision | StaleClient | ScreenerNotReady => StatusCode::CONFLICT,
        PayloadTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
        RateLimited => StatusCode::TOO_MANY_REQUESTS,
        Internal => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

pub const SHARED_SOURCE_FAILURE: &str = "시세를 지금 받지 못합니다. 잠시 뒤 다시 시도하세요";
pub const SHARED_RETRY_SECS: i64 = 5;
pub const SHARED_RETRY_MIN_SECS: i64 = 1;
pub const SHARED_OUTAGE_SPREAD_SECS: u32 = 20;

fn shared_outage_spread() -> i64 {
    i64::from(getrandom::u32().map_or(0, |random| random % (SHARED_OUTAGE_SPREAD_SECS + 1)))
}

impl ApiFailure {
    pub fn for_shared_users(self, now: KstTime) -> SharedFailure {
        if !status_of(self.code).is_server_error() {
            return SharedFailure(ApiFailure { manual_action_required: false, ..self });
        }
        let (earliest, latest) = (now.plus_secs(SHARED_RETRY_MIN_SECS), now.plus_secs(SHARED_RETRY_SECS));
        if self.reason == Some(api::ApiErrorReason::UpstreamMaintenance) {
            let opens = self.retry_at.map_or(earliest, |at| at.max(earliest));
            return SharedFailure(ApiFailure {
                code: api::ApiErrorCode::KiwoomUnavailable,
                message: SHARED_SOURCE_FAILURE.to_owned(),
                reason: self.reason,
                retry_at: Some(opens.plus_secs(shared_outage_spread())),
                manual_action_required: false,
                link_closure: api::LinkClosure::NotClosed,
            });
        }
        SharedFailure(ApiFailure {
            code: api::ApiErrorCode::KiwoomUnavailable,
            message: SHARED_SOURCE_FAILURE.to_owned(),
            reason: self.reason.filter(|reason| matches!(reason, api::ApiErrorReason::SymbolListLoading | api::ApiErrorReason::RateLimited)),
            retry_at: Some(self.retry_at.map_or(latest, |at| at.min(latest).max(earliest))),
            manual_action_required: false,
            link_closure: api::LinkClosure::NotClosed,
        })
    }

    pub fn into_status_and_body(self) -> (StatusCode, api::ApiErrorBody) {
        (status_of(self.code), self.into_body())
    }

    pub(crate) fn into_body(self) -> api::ApiErrorBody {
        api::ApiErrorBody {
            code: self.code,
            message: self.message,
            reason: self.reason,
            retry_at: self.retry_at.map(|t| api::UnixSeconds(t.unix())),
            manual_action_required: self.manual_action_required,
            link_closure: self.link_closure,
        }
    }
}

impl IntoResponse for ApiFailure {
    fn into_response(self) -> Response {
        let status = status_of(self.code);
        (status, Json(api::ApiError { error: self.into_body() })).into_response()
    }
}

pub(crate) fn sanitize_shared_error(error: api::ApiErrorBody, now: KstTime) -> api::ApiErrorBody {
    ApiFailure {
        code: error.code,
        message: error.message,
        reason: error.reason,
        retry_at: error.retry_at.map(|t| KstTime::from_unix(t.0)),
        manual_action_required: error.manual_action_required,
        link_closure: error.link_closure,
    }
    .for_shared_users(now)
    .0
    .into_body()
}

pub struct SharedFailure(ApiFailure);

impl IntoResponse for SharedFailure {
    fn into_response(self) -> Response {
        self.0.into_response()
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Lookup {
    Symbols,
    Bars,
    Quotes,
    Fundamentals,
    ForeignHoldings,
    InvestorNetShares,
    OrderBook,
    Trades,
    ProgramTrades,
    ProgramDaily,
    ScreenerUpdate,
    ScreenerRun,
    Rankings,
    MarketOverview,
    KiwoomThemes,
    News,
}

impl Lookup {
    fn label(self) -> &'static str {
        match self {
            Lookup::Symbols => "종목",
            Lookup::Bars => "봉",
            Lookup::Quotes => "현재가",
            Lookup::Fundamentals => "종목 기본 정보",
            Lookup::ForeignHoldings => "외국인 보유",
            Lookup::InvestorNetShares => "투자자별 순매수",
            Lookup::OrderBook => "호가",
            Lookup::Trades => "당일 체결",
            Lookup::ProgramTrades => "당일 프로그램매매",
            Lookup::ProgramDaily => "일별 프로그램매매",
            Lookup::ScreenerUpdate => "조건검색 업데이트",
            Lookup::ScreenerRun => "조건검색 실행",
            Lookup::Rankings => "순위",
            Lookup::MarketOverview => "시장 종합",
            Lookup::KiwoomThemes => "키움 테마",
            Lookup::News => "뉴스",
        }
    }

    pub(crate) fn failure(self, e: BarError, now: KstTime) -> ApiFailure {
        use api::ApiErrorCode::*;
        let what = self.label();
        match e {
            BarError::BadRequest(m) => ApiFailure::new(BadRequest, m),
            BarError::UnknownSymbol => ApiFailure::new(UnknownSymbol, "없는 종목입니다"),
            BarError::ListNotReady => ApiFailure::list_not_ready(now),
            BarError::IncompleteHistory => ApiFailure::new(KiwoomUnavailable, BarError::IncompleteHistory.to_string()),
            BarError::Unsupported(feature) => ApiFailure { reason: Some(api::ApiErrorReason::UnsupportedBySource), ..ApiFailure::new(BadRequest, BarError::Unsupported(feature).to_string()) },
            BarError::Source(e) => {
                let failure = ApiFailure::source(&e);
                if failure.code == Internal {
                    tracing::error!(reason = %e.message, "{what} 요청에 답하지 못했습니다");
                } else {
                    tracing::warn!(reason = %e.message, "{what} 요청에 답하지 못했습니다");
                }
                failure
            }
            BarError::Internal(m) => {
                tracing::error!(reason = %m, "{what} 요청 처리 중 내부 오류");
                ApiFailure::new(Internal, "서버 내부 오류입니다")
            }
        }
    }
}

pub(crate) async fn symbol_list(st: &AppState) -> Result<Arc<crate::symbols::Directory>, ApiFailure> {
    SourceReads::of(st).directory().await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirectoryRule {
    WaitForSource,
    CollectedListingOnly,
}

pub struct SourceReads<'a> {
    pub source: &'a dyn MarketSource,
    pub symbols: &'a SymbolDirectory,
    pub clock: &'a Clock,
    pub directory_rule: DirectoryRule,
}

impl<'a> SourceReads<'a> {
    pub(crate) fn of(st: &'a AppState) -> SourceReads<'a> {
        SourceReads { source: st.source.as_ref(), symbols: &st.symbols, clock: &st.clock, directory_rule: DirectoryRule::WaitForSource }
    }

    fn collected_directory(&self) -> Result<Arc<crate::symbols::Directory>, ApiFailure> {
        self.symbols.updates().borrow().clone().ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotPrepared, "종목 사전이 아직 준비되지 않았습니다"))
    }

    pub(crate) async fn ready_directory(&self, failure: impl Fn(BarError) -> ApiFailure) -> Result<Arc<crate::symbols::Directory>, ApiFailure> {
        match self.directory_rule {
            DirectoryRule::CollectedListingOnly => self.collected_directory(),
            DirectoryRule::WaitForSource => self.symbols.ready(self.source).await.map_err(|e| failure(e.into())),
        }
    }

    pub(crate) async fn directory(&self) -> Result<Arc<crate::symbols::Directory>, ApiFailure> {
        match self.directory_rule {
            DirectoryRule::CollectedListingOnly => self.collected_directory(),
            DirectoryRule::WaitForSource => self.symbols.ready(self.source).await.map_err(|e| match e {
                NotReady::Source(e) => Lookup::Symbols.failure(e.into(), self.clock.now()),
                NotReady::Timeout => ApiFailure::list_not_ready(self.clock.now()),
            }),
        }
    }

    pub(crate) fn listing(&self) -> Result<Option<Arc<crate::symbols::Directory>>, ApiFailure> {
        match self.directory_rule {
            DirectoryRule::CollectedListingOnly => self.collected_directory().map(Some),
            DirectoryRule::WaitForSource => Ok(None),
        }
    }
}

pub(crate) async fn feature_symbol_list(st: &AppState) -> Result<Arc<crate::symbols::Directory>, ApiFailure> {
    let loaded = st.symbols.updates().borrow().clone();
    match loaded {
        Some(loaded) => Ok(loaded),
        None => symbol_list(st).await,
    }
}

pub fn search_filter(q: &HashMap<String, String>) -> Result<SearchFilter, ApiFailure> {
    Ok(SearchFilter {
        market: match q.get("market").map(String::as_str) {
            None => None,
            Some("kospi") => Some(domain::Market::Kospi),
            Some("kosdaq") => Some(domain::Market::Kosdaq),
            Some(_) => return Err(ApiFailure::bad_request("market은 kospi 또는 kosdaq이어야 합니다")),
        },
        kind: match q.get("kind").map(String::as_str) {
            None => None,
            Some("index") => Some(domain::SymbolKind::Index),
            Some("common") => Some(domain::SymbolKind::Common),
            Some("preferred") => Some(domain::SymbolKind::Preferred),
            Some("etf") => Some(domain::SymbolKind::Etf),
            Some("reit") => Some(domain::SymbolKind::Reit),
            Some("etn") => Some(domain::SymbolKind::Etn),
            Some("infrastructure") => Some(domain::SymbolKind::Infrastructure),
            Some("mutualFund") => Some(domain::SymbolKind::MutualFund),
            Some(_) => return Err(ApiFailure::bad_request("kind는 index, common, preferred, etf, reit, etn, infrastructure 또는 mutualFund여야 합니다")),
        },
    })
}

pub fn search_in(dir: &crate::symbols::Directory, query: &str, filter: SearchFilter) -> Vec<api::SymbolInfo> {
    dir.search(query, filter).iter().map(|info| listed_info(dir, info)).collect()
}

fn listed_info(dir: &crate::symbols::Directory, info: &domain::SymbolInfo) -> api::SymbolInfo {
    api::SymbolInfo { margin_rate: dir.margin_rate(info.symbol), ..api::SymbolInfo::from(info) }
}

pub fn parse_symbol(code: &str) -> Result<Symbol, ApiFailure> {
    Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))
}

pub fn symbol_in(dir: &crate::symbols::Directory, symbol: Symbol, code: &str) -> Result<api::SymbolInfo, ApiFailure> {
    let mut info = dir.get(symbol).map(|info| listed_info(dir, info)).ok_or_else(|| ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")))?;
    if let Symbol::Stock(stock) = symbol
        && dir.screener_listing().iter().any(|item| item.code == stock && item.excludable_as.contains(&api::ExcludeKind::TradingHalted))
    {
        info.trading_halted = Some(true);
    }
    Ok(info)
}

pub(crate) async fn search(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Vec<api::SymbolInfo>>, ApiFailure> {
    let filter = search_filter(&q)?;
    let query = q.get("q").map_or("", String::as_str);
    if crate::symbols::normalize(query).is_empty() {
        return Ok(Json(Vec::new()));
    }
    let dir = symbol_list(&st).await?;
    Ok(Json(search_in(&dir, query, filter)))
}

pub(crate) async fn symbol(State(st): State<Arc<AppState>>, Path(code): Path<String>) -> Result<Json<api::SymbolInfo>, ApiFailure> {
    let symbol = parse_symbol(&code)?;
    let dir = symbol_list(&st).await?;
    symbol_in(&dir, symbol, &code).map(Json)
}

async fn fundamentals(State(st): State<Arc<AppState>>, Path(code): Path<String>) -> Result<Json<api::Fundamentals>, ApiFailure> {
    let fundamentals = fundamentals_from(&SourceReads::of(&st), &code).await?;
    Ok(Json(fundamentals))
}

pub(crate) async fn fundamentals_from(reads: &SourceReads<'_>, code: &str) -> Result<api::Fundamentals, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 종목 기본 정보가 없습니다"));
    };
    if reads.directory().await?.get(Symbol::Stock(stock)).is_none() {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    crate::fundamentals::fundamentals(reads.source, stock).await.map_err(|e| Lookup::Fundamentals.failure(e, reads.clock.now()))
}

async fn day_summary(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::SymbolDaySummary>, ApiFailure> {
    day_summary_from(&SourceReads::of(&st), &code, &q).await.map(Json)
}

pub(crate) async fn day_summary_from(reads: &SourceReads<'_>, code: &str, q: &HashMap<String, String>) -> Result<api::SymbolDaySummary, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 종목 당일 요약이 없습니다"));
    };
    let venue = venue_param(q)?.unwrap_or(Venue::Combined);
    let failure = |e: BarError| Lookup::Quotes.failure(e, reads.clock.now());
    let listing = reads.listing()?;
    if listing.as_ref().is_some_and(|listed| listed.get(Symbol::Stock(stock)).is_none()) {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    let nxt_enabled = match (venue, listing) {
        (Venue::Nxt, Some(listed)) => listed.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled),
        (Venue::Nxt, None) => reads.ready_directory(failure).await?.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled),
        _ => false,
    };
    crate::quotes::day_summary(reads.source, stock, venue, nxt_enabled).await.map_err(failure)
}

async fn krx_close(State(st): State<Arc<AppState>>, Path(code): Path<String>) -> Result<Json<api::SymbolKrxClose>, ApiFailure> {
    krx_close_from(&SourceReads::of(&st), &code).await.map(Json)
}

pub(crate) async fn krx_close_from(reads: &SourceReads<'_>, code: &str) -> Result<api::SymbolKrxClose, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 KRX 종가가 없습니다"));
    };
    let failure = |e: BarError| Lookup::Quotes.failure(e, reads.clock.now());
    if reads.listing()?.is_some_and(|listed| listed.get(Symbol::Stock(stock)).is_none()) {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    crate::quotes::krx_close(reads.source, stock, reads.clock.now().kst_date()).await.map_err(failure)
}

pub(crate) struct BarsQuery {
    pub(crate) key: SeriesKey,
    pub(crate) before: Option<KstTime>,
    pub(crate) limit: usize,
}

pub(crate) fn parse_bars_query(q: &HashMap<String, String>) -> Result<BarsQuery, ApiFailure> {
    let required = |k: &str| q.get(k).ok_or_else(|| ApiFailure::bad_request(format!("{k}{} 없습니다", josa::particle(k, "이", "가"))));
    let symbol = Symbol::parse(required("symbol")?).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let period = Period::parse(required("period")?).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let venue = venue_param(q)?;
    let feed = Feed::new(symbol, venue).ok_or_else(|| ApiFailure::bad_request("지수에는 거래소가 없습니다"))?;
    let limit = match q.get("limit") {
        None => DEFAULT_LIMIT,
        Some(s) => s
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=MAX_LIMIT).contains(n))
            .ok_or_else(|| ApiFailure::bad_request(format!("limit은 1부터 {MAX_LIMIT}까지입니다: {s}")))?,
    };
    let before = match q.get("before") {
        None => None,
        Some(s) => Some(KstTime::from_unix(
            s.parse().map_err(|_| ApiFailure::bad_request(format!("before는 Unix 초여야 합니다: {s}")))?,
        )),
    };
    let regular = match q.get("regular").map(String::as_str) {
        None | Some("0" | "false") => false,
        Some("1" | "true") => true,
        Some(s) => return Err(ApiFailure::bad_request(format!("regular는 0, 1, true, false 중 하나여야 합니다: {s}"))),
    };
    Ok(BarsQuery { key: SeriesKey { feed, period, session: BarSession::for_feed(feed, regular) }, before, limit })
}

async fn bars(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::BarsPage>, ApiFailure> {
    let q = parse_bars_query(&q)?;
    let daily = st.screener.is_configured().then(|| st.screener.clone());
    let saved = crate::saved_bars::SavedBars::new(daily, st.shared_data.clone(), st.clock.clone());
    if st.saved_only.active_at(st.clock.now())
        && let Some(page) = saved.page(q.key, q.before, q.limit).await
    {
        return Ok(Json(page.body(q.key)));
    }
    let snapshot_before_page = match q.before {
        None => st.hub.snapshot(q.key).await,
        Some(_) => None,
    };
    match st.bars.page(q.key, q.before, q.limit).await.map_err(|e| Lookup::Bars.failure(e, st.clock.now())) {
        Ok(page) => Ok(Json(bars_body(q.key, page, snapshot_before_page))),
        Err(failure) => crate::saved_bars::or_saved(Some(&saved), q.key, q.before, q.limit, failure).await.map(Json),
    }
}

pub(crate) fn bars_body(key: SeriesKey, page: crate::bars::BarPage, snapshot: Option<HubSnapshot>) -> api::BarsPage {
    let growth = domain::TradedGrowth::of(key.feed);
    let snapshot = snapshot.map(|held| with_traded_from_page(held, page.current, growth));
    let (bars, current, seq) = with_snapshot(page.bars, page.current, snapshot);
    api::BarsPage {
        symbol: api::SymbolCode(key.feed.symbol().as_wire()),
        venue: key.feed.venue().map(api::Venue::from),
        period: key.period.into(),
        bars: bars.iter().map(api::Bar::from).collect(),
        current,
        next_before: page.next_before.map(|t| api::UnixSeconds(t.unix())),
        seq,
        provenance: api::BarsProvenance::default(),
    }
}

async fn jump_bars(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::JumpBarsPage>, ApiFailure> {
    jump_bars_from(&st.bars, &st.clock, &q).await
}

pub(crate) async fn jump_bars_from(bars: &BarService, clock: &Clock, q: &HashMap<String, String>) -> Result<Json<api::JumpBarsPage>, ApiFailure> {
    let query = parse_bars_query(q)?;
    let date: api::KstDate = q.get("date").ok_or_else(|| ApiFailure::bad_request("date가 없습니다"))?.parse().map_err(ApiFailure::bad_request)?;
    let page = bars.jump_page(query.key, date.0, query.before, query.limit).await.map_err(|e| Lookup::Bars.failure(e, clock.now()))?;
    Ok(Json(api::JumpBarsPage {
        symbol: api::SymbolCode(query.key.feed.symbol().as_wire()),
        venue: query.key.feed.venue().map(api::Venue::from),
        period: query.key.period.into(),
        date,
        bars: page.bars.iter().map(api::Bar::from).collect(),
        next_before: page.next_before.map(|t| api::UnixSeconds(t.unix())),
        unadjusted_days: page.unadjusted_days.into_iter().map(api::KstDate).collect(),
    }))
}

fn with_traded_from_page(held: HubSnapshot, page_current: Option<crate::market_source::PeriodBar>, growth: domain::TradedGrowth) -> HubSnapshot {
    let current = held.current.map(|bar| match page_current {
        Some(official) if official.bucket == bar.bucket() && bar.ohlcv().traded().is_none() => bar.with_traded_from(&official.ohlcv, growth),
        _ => bar,
    });
    HubSnapshot { current, ..held }
}

fn with_snapshot(
    mut bars: Vec<domain::ConfirmedBar>,
    kiwoom_current: Option<crate::market_source::PeriodBar>,
    snapshot: Option<HubSnapshot>,
) -> (Vec<domain::ConfirmedBar>, Option<api::Bar>, Option<u64>) {
    let Some(snap) = snapshot else {
        return (bars, kiwoom_current.map(|c| api::Bar::new(c.bucket, &c.ohlcv)), None);
    };
    for b in snap.recent_confirmed {
        if bars.last().is_none_or(|last| last.bucket.start() < b.bucket.start()) {
            bars.push(b);
        }
    }
    let after_confirmed = |b: domain::Bucket| bars.last().is_none_or(|last| last.bucket < b);
    let current = match snap.current.filter(|c| after_confirmed(c.bucket())) {
        Some(c) => Some(api::Bar::new(c.bucket(), c.ohlcv())),
        None => kiwoom_current.filter(|c| after_confirmed(c.bucket)).map(|c| api::Bar::new(c.bucket, &c.ohlcv)),
    };
    (bars, current, Some(snap.seq))
}

/// 한 번에 묻는 종목 수 상한. ka10095 두 번(100개씩)이다.
pub const MAX_QUOTE_SYMBOLS: usize = 200;

pub(crate) fn venue_param(q: &HashMap<String, String>) -> Result<Option<Venue>, ApiFailure> {
    q.get("venue").map(|s| Venue::parse(s).ok_or_else(|| ApiFailure::bad_request(format!("거래소는 combined, krx, nxt 중 하나입니다: {s}")))).transpose()
}

async fn quotes(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Vec<api::Quote>>, ApiFailure> {
    let book = crate::quotes::QuoteBook { shared: &st.shared_data, bars: &st.bars, cache: &st.heatmap_quotes, partial: crate::quotes::PartialQuotes::WhenSourceAbsent };
    quotes_from(&SourceReads::of(&st), &book, &q).await.map(Json)
}

pub(crate) async fn quotes_from(reads: &SourceReads<'_>, book: &crate::quotes::QuoteBook<'_>, q: &HashMap<String, String>) -> Result<Vec<api::Quote>, ApiFailure> {
    let venue = venue_param(q)?.unwrap_or(Venue::Combined);
    let raw = q.get("symbols").map_or("", String::as_str);
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if raw.split(',').count() > MAX_QUOTE_SYMBOLS {
        return Err(ApiFailure::bad_request(format!("종목은 한 번에 {MAX_QUOTE_SYMBOLS}개까지입니다")));
    }
    let mut symbols: Vec<Symbol> = Vec::new();
    for code in raw.split(',') {
        let s = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(format!("{e}: {code}")))?;
        if !symbols.contains(&s) {
            symbols.push(s);
        }
    }
    let failure = |e: BarError| Lookup::Quotes.failure(e, reads.clock.now());
    if let Some(listed) = reads.listing()? {
        symbols.retain(|symbol| matches!(symbol, Symbol::Index(_)) || listed.get(*symbol).is_some());
        return crate::quotes::quotes_preferring_shared(reads, book, Some(&listed), &symbols, venue).await;
    }
    let directory = match venue {
        Venue::Nxt if symbols.iter().any(|s| matches!(s, Symbol::Stock(_))) => {
            let loaded = reads.symbols.updates().borrow().clone();
            match loaded {
                Some(directory) => Some(directory),
                None => Some(reads.ready_directory(failure).await?),
            }
        }
        _ => None,
    };
    crate::quotes::quotes_preferring_shared(reads, book, directory.as_deref(), &symbols, venue).await
}

async fn method_not_allowed(method: Method, uri: Uri) -> ApiFailure {
    ApiFailure::new(api::ApiErrorCode::MethodNotAllowed, format!("{}에는 {method}를 쓸 수 없습니다", uri.path()))
}

async fn api_not_found(uri: Uri) -> ApiFailure {
    ApiFailure::new(api::ApiErrorCode::NotFound, format!("없는 API 경로입니다: {}", uri.path()))
}

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const NO_CACHE: &str = "no-cache";

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// §8.5 표. `/assets/*`와 확장자가 있는 경로는 파일이거나 404, 그 밖은 SPA 경로라 index.html이다.
async fn static_file(State(st): State<Arc<AppState>>, uri: Uri) -> Response {
    let rel = uri.path().trim_start_matches('/');
    if rel.split('/').any(|seg| seg == ".." || seg.contains('\\')) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let is_asset = rel.starts_with("assets/");
    let has_ext = rel.rsplit('/').next().is_some_and(|last| last.contains('.'));
    if is_asset || has_ext {
        let cache = if is_asset {
            Some(IMMUTABLE)
        } else if rel == "index.html" {
            Some(NO_CACHE)
        } else {
            None
        };
        return match tokio::fs::read(st.static_dir.join(rel)).await {
            Ok(bytes) => file_response(bytes, mime(rel), cache),
            Err(_) => StatusCode::NOT_FOUND.into_response(),
        };
    }
    match tokio::fs::read(st.static_dir.join("index.html")).await {
        Ok(bytes) => file_response(bytes, mime("index.html"), Some(NO_CACHE)),
        Err(_) => (StatusCode::NOT_FOUND, format!("{}에 index.html이 없습니다. web을 먼저 빌드하세요", st.static_dir.display())).into_response(),
    }
}

fn file_response(bytes: Vec<u8>, content_type: &'static str, cache: Option<&'static str>) -> Response {
    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    if let Some(c) = cache {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(c));
    }
    resp
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_link_interrupted_by_the_upstream_counts_as_the_broker_being_absent() {
        use crate::kiwoom::rest::KiwoomError;
        let from_kiwoom = |e: &KiwoomError| {
            let shown = e.shown();
            ApiFailure::source(
                &SourceFailure::new(shown.code, shown.reason, e.user_message())
                    .retrying_at(shown.retry_at)
                    .requiring_manual_action_if(shown.manual_action_required)
                    .closed_as(e.link_closure()),
            )
        };
        assert!(from_kiwoom(&KiwoomError::NotConnected).kiwoom_absent());
        assert!(from_kiwoom(&KiwoomError::Interrupted { retry_at: None }).kiwoom_absent());
    }

    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::*;
    use crate::app::{ApplicationInputs, application};
    use crate::clock::{Clock, kst};
    use setup::LAYOUT_LIMIT;
    use crate::config::Secret;
    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::{FakeTransport, ok, status, token};
    use crate::kiwoom::stream::KiwoomStream;
    use crate::market_source::stream::StreamEvent;
    use crate::symbols::Directory;
    use domain::{KstDate, Market, SymbolInfo, SymbolKind};

    struct Fixture {
        app: Router,
        fake: Arc<FakeTransport>,
        hub: HubHandle,
        clock: Clock,
        events: tokio::sync::mpsc::Sender<StreamEvent>,
        _dir: tempfile::TempDir,
    }

    /// `start_paused` 테스트용. 멈춘 시계는 sqlx 연결 대기 시간을 곧바로 넘겨 버리므로 DB는 시계를 잠깐 풀고 연다.
    async fn fixture(kiwoom_down: bool, loaded: bool) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        tokio::time::resume();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        tokio::time::pause();
        build(kiwoom_down, loaded, dir, db)
    }

    async fn live_fixture(loaded: bool) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        build(false, loaded, dir, db)
    }

    fn build(kiwoom_down: bool, loaded: bool, dir: tempfile::TempDir, db: AppDb) -> Fixture {
        std::fs::create_dir_all(dir.path().join("assets")).unwrap();
        std::fs::write(dir.path().join("index.html"), "<!doctype html><title>vally</title>").unwrap();
        std::fs::write(dir.path().join("assets/app-1234.js"), "console.log('x');".repeat(100)).unwrap();
        std::fs::write(dir.path().join("assets/ind_bg.wasm"), b"\0asm\x01\0\0\0").unwrap();
        std::fs::write(dir.path().join("favicon.ico"), b"ico").unwrap();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            if kiwoom_down {
                return status(503, json!({}));
            }
            if s.api_id == ApiId::Ka10095 && (s.body.contains("_NX") || !s.body.contains("_AL")) {
                let body: Value = serde_json::from_str(&s.body).unwrap();
                let rows: Vec<Value> = body["stk_cd"].as_str().unwrap().split('|').map(|stk_cd| {
                    let (price, volume, traded) = match stk_cd.split_once('_') {
                        Some((_, "NX")) => ("49900", "234567", "11705"),
                        Some(_) => ("50000", "1234567", "61728"),
                        None => ("50100", "1000000", "50100"),
                    };
                    json!({"stk_cd": stk_cd, "cur_prc": price, "base_pric": "51000", "pred_pre_sig": "5", "trde_qty": volume,
                           "trde_prica": traded, "open_pric": "+51200", "high_pric": "+51500", "low_pric": "-49800",
                           "cntr_tm": "195959", "dt": "20261106"})
                }).collect();
                return ok(json!({"atn_stk_infr": rows, "return_code": 0}), None);
            }
            if s.api_id == ApiId::Ka10095 {
                let path = format!("{}/tests/fixtures/kiwoom/ka10095_synthetic.json", env!("CARGO_MANIFEST_DIR"));
                return ok(serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap(), None);
            }
            if s.api_id == ApiId::Ka10001 {
                let name = if s.body.contains("005935") { "ka10001_999999_AL" } else { "ka10001_005930_AL" };
                let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
                return ok(serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap(), None);
            }
            if s.api_id == ApiId::Ka20006 && s.body.contains("\"101\"") {
                return ok(json!({"inds_dt_pole_qry": [
                    {"dt": "20261109", "open_pric": "90000", "high_pric": "90500", "low_pric": "89000", "cur_prc": "-89900", "trde_qty": "77"},
                    {"dt": "20261106", "open_pric": "90100", "high_pric": "91000", "low_pric": "89500", "cur_prc": "90000", "trde_qty": "66"}
                ], "return_code": 0}), None);
            }
            if s.api_id == ApiId::Ka20006 && s.body.contains("\"201\"") {
                return ok(json!({"inds_dt_pole_qry": [
                    {"dt": "20261109", "open_pric": "30000", "high_pric": "30000", "low_pric": "30000", "cur_prc": "30000", "trde_qty": "100", "trde_prica": "9"},
                    {"dt": "20261106", "open_pric": "30000", "high_pric": "30000", "low_pric": "30000", "cur_prc": "30000", "trde_qty": "200", "trde_prica": "15"}
                ], "return_code": 0}), None);
            }
            if s.api_id == ApiId::Ka20006 {
                return ok(json!({"inds_dt_pole_qry": [
                    {"dt": "20261106", "open_pric": "250100", "high_pric": "251000", "low_pric": "249000", "cur_prc": "-250050", "trde_qty": "4321"},
                    {"dt": "20261105", "open_pric": "249000", "high_pric": "250500", "low_pric": "248000", "cur_prc": "250000", "trde_qty": "1234"}
                ], "return_code": 0}), None);
            }
            if s.api_id == ApiId::Ka10080 {
                return ok(json!({"stk_min_pole_chart_qry": [
                    {"cntr_tm": "20261106195500", "open_pric": "-193700", "high_pric": "-193700", "low_pric": "-193400", "cur_prc": "-193400", "trde_qty": "79320"},
                    {"cntr_tm": "20261106195000", "open_pric": "-193600", "high_pric": "+193800", "low_pric": "-193500", "cur_prc": "-193700", "trde_qty": "1000"}
                ], "return_code": 0}), None);
            }
            if s.api_id == ApiId::Ka11081 {
                if s.body.contains("005935") {
                    return ok(json!({"result_list": [], "return_code": 0}), None);
                }
                return ok(json!({"result_list": [
                    {"dt": "20261109", "cur_prc": "-171700"},
                    {"dt": "20261106", "cur_prc": "+170000"}
                ], "return_code": 0}), None);
            }
            ok(json!({"stk_dt_pole_chart_qry": [
                {"dt": "20261106", "open_pric": "185000", "high_pric": "196500", "low_pric": "175300", "cur_prc": "193400", "trde_qty": "56147847"},
                {"dt": "20261105", "open_pric": "211500", "high_pric": "214000", "low_pric": "199800", "cur_prc": "201500", "trde_qty": "38560685"}
            ], "return_code": 0}), None)
        }));
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 0, 34, 0));
        let fixture_clock = clock.clone();
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        if loaded {
            let stock = |code: &str, name: &str, kind, nxt_enabled| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: name.into(), kind, market: Market::Kospi, nxt_enabled };
            symbols.replace(Directory::build(vec![
                stock("005930", "삼성전자", SymbolKind::Common, true),
                stock("005935", "삼성전자우", SymbolKind::Preferred, false),
            ]));
        }
        let (stream, _desired) = KiwoomStream::detached();
        let (events, receiver) = tokio::sync::mpsc::channel(64);
        let screener_store = crate::screener::store::Store::pending_read_only(std::path::PathBuf::new(), 1);
        let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols, db, screener_store, stream: (stream, receiver), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(crate::kiwoom::rest::Access::Open);
        let hub = state.hub.clone();
        let app = router(state);
        Fixture { app, fake, hub, clock: fixture_clock, events, _dir: dir }
    }

    async fn get(app: &Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        get_with(app, uri, None).await
    }

    async fn get_with(app: &Router, uri: &str, accept_encoding: Option<&str>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let mut req = Request::get(uri);
        if let Some(enc) = accept_encoding {
            req = req.header("accept-encoding", enc);
        }
        let resp = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        let (parts, body) = resp.into_parts();
        (parts.status, parts.headers, body.collect().await.unwrap().to_bytes().to_vec())
    }

    async fn json(app: &Router, uri: &str) -> (StatusCode, Value) {
        let (s, _, b) = get(app, uri).await;
        (s, serde_json::from_slice(&b).unwrap_or_else(|_| panic!("{uri}: JSON이 아님: {}", String::from_utf8_lossy(&b))))
    }

    fn header<'a>(h: &'a axum::http::HeaderMap, k: &str) -> &'a str {
        h.get(k).map_or("", |v| v.to_str().unwrap())
    }

    async fn send(app: &Router, method: &str, uri: &str, body: impl Into<Body>) -> (StatusCode, Value) {
        let req = Request::builder().method(method).uri(uri).header("content-type", "application/json").body(body.into()).unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("{uri}: JSON이 아님: {}", String::from_utf8_lossy(&bytes))) })
    }

    async fn put(app: &Router, uri: &str, body: &Value) -> (StatusCode, Value) {
        send(app, "PUT", uri, body.to_string()).await
    }

    fn code(v: &Value) -> &str {
        v["error"]["code"].as_str().unwrap_or("")
    }

    const DEFAULT_ID: &str = "01900000-0000-7000-8000-000000000001";

    fn two_charts(nxt_symbol: &str) -> Value {
        json!({"id": "L2", "name": "둘", "sync": {"crosshair": false}, "revision": 1, "placement": {"v": 1, "dock": null, "future": [1]}, "windows": [
            {"id": "right", "link": "a", "kind": "chart", "symbol": nxt_symbol, "venue": "nxt", "period": "5m", "chartSettings": {"v": 1, "x": [1]}},
            {"id": "watchlist", "link": "b", "kind": "watchlist"},
            {"id": "left", "link": null, "kind": "chart", "symbol": "IDX:101", "venue": null, "period": "D", "chartSettings": {}},
            {"id": "screener", "link": null, "kind": "screener"},
            {"id": "themes", "link": null, "kind": "themes"}
        ]})
    }

    fn chart_window(id: &str) -> Value {
        json!({"id": id, "link": null, "kind": "chart", "symbol": "IDX:001", "venue": null, "period": "D", "chartSettings": {}})
    }

    #[test]
    fn shared_users_keep_the_upstream_reason_and_retry_after_the_gate_opens_within_twenty_seconds() {
        let now = KstTime::from_unix(1_800_000_000);
        let gated = |opens: i64| ApiFailure { reason: Some(api::ApiErrorReason::UpstreamMaintenance), retry_at: Some(now.plus_secs(opens)), ..ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "x") };
        for (opens, earliest) in [(120, 120), (0, SHARED_RETRY_MIN_SECS), (-30, SHARED_RETRY_MIN_SECS)] {
            for _ in 0..50 {
                let shared = gated(opens).for_shared_users(now).0;
                assert_eq!(shared.reason, Some(api::ApiErrorReason::UpstreamMaintenance));
                let wait = shared.retry_at.unwrap().unix() - now.unix();
                assert!((earliest..=earliest + i64::from(SHARED_OUTAGE_SPREAD_SECS)).contains(&wait), "{opens}: {wait}");
            }
        }
    }

    #[test]
    fn a_source_failure_reaches_the_browser_with_a_neutral_sentence_not_the_broker_text() {
        let now = KstTime::from_unix(1_800_000_000);
        let failure = |reason, message: &str| crate::market_source::SourceFailure::new(api::ApiErrorCode::KiwoomUnavailable, reason, message).retrying_at(Some(now));
        let kis = crate::kis::market_rest::failure_of(&crate::kis::rest::KisError::BadTokenResponse);
        let crate::market_source::SourceError::Failed(kis) = kis else { panic!("한투 실패는 Failed로 온다") };
        for source in [
            failure(api::ApiErrorReason::UpstreamMaintenance, "키움이 점검 중이거나 응답하지 못하는 것으로 보입니다(ka10080 HTTP 503) MARKER"),
            failure(api::ApiErrorReason::UpstreamMaintenance, "한투 시스템 점검 <html>MARKER</html>"),
            failure(api::ApiErrorReason::BusinessRejected, "키움이 거절했습니다 MARKER-ECHO"),
            failure(api::ApiErrorReason::KiwoomError, "장애 MARKER"),
            kis,
        ] {
            let shown = ApiFailure::source(&source);
            for banned in ["키움", "한투", "점검", "장애", "MARKER", "<", "ka1", "HTTP", "503"] {
                assert!(!shown.message.contains(banned), "{banned} in {:?}", shown.message);
            }
            assert_eq!((shown.reason, shown.code), (Some(source.reason), source.code));
        }
        assert!(ApiFailure::source(&failure(api::ApiErrorReason::UpstreamMaintenance, "x")).message.ends_with(&format!("{now}에 다시 시도합니다")));
        assert_eq!(ApiFailure::source(&failure(api::ApiErrorReason::MissingDay, "그날 봉이 없습니다")).message, "그날 봉이 없습니다");
    }

    #[test]
    fn bar_failures_reach_the_browser_without_a_broker_name_or_a_broker_code() {
        use crate::kiwoom::api::{ApiId, Endpoint};
        use crate::kiwoom::error;
        use crate::kiwoom::rest::KiwoomError;
        let now = KstTime::from_unix(1_800_000_000);
        let rejected = KiwoomError::Failed(error::judge(ApiId::Ka10081, 200, r#"{"return_code": 20, "return_msg": "[2000](571489:합성)"}"#).unwrap_err());
        let auth = KiwoomError::Stopped(error::judge(Endpoint::ISSUE, 200, r#"{"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}"#).unwrap_err());
        let errors = [
            BarError::BadRequest("기간 형식이 맞지 않습니다".to_owned()),
            BarError::UnknownSymbol,
            BarError::ListNotReady,
            BarError::IncompleteHistory,
            BarError::Unsupported(crate::market_source::MarketFeature::MinuteBars),
            BarError::Source((&rejected).into()),
            BarError::Source((&auth).into()),
        ];
        for error in errors {
            let shown = Lookup::Bars.failure(error.clone(), now);
            for banned in ["키움", "한투", "점검", "장애", "ka1", "au1", "HTTP", "["] {
                assert!(!shown.message().contains(banned), "{banned} in {:?} ({error:?})", shown.message());
            }
            assert!(!shown.message().chars().any(|c| c.is_ascii_digit()), "증권사 번호가 문구에 남았습니다: {:?} ({error:?})", shown.message());
        }
    }

    #[test]
    fn every_upstream_reason_has_a_neutral_sentence() {
        use api::ApiErrorReason as R;
        let upstream = [
            R::RateLimited, R::KiwoomUnreachable, R::KiwoomTimeout, R::KiwoomError, R::TokenInvalid, R::AuthBlocked, R::AuthIndeterminate, R::IssueInterval,
            R::TokenFile, R::SymbolMismatch, R::InvalidRequest, R::BusinessRejected, R::Unsupported, R::UnknownFailure, R::Protocol, R::UpstreamMaintenance, R::NotConnected,
        ];
        for reason in upstream {
            let text = reason.upstream_text().unwrap_or_else(|| panic!("{reason:?}"));
            for banned in ["키움", "한투", "점검", "장애", "ka1", "HTTP"] {
                assert!(!text.contains(banned), "{reason:?}: {text}");
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn operators_read_source_health_and_path_gates_and_clear_stopped_paths() {
        let f = fixture(false, true).await;
        let (status, report) = json(&f.app, "/api/system/kiwoom/health").await;
        assert_eq!(status, StatusCode::OK, "{report}");
        let health = &report["health"];
        assert_eq!((health["broker"].clone(), health["phase"].clone(), health["witnessesDown"].clone()), (json!("kiwoom"), json!("up"), json!(0)));
        assert_eq!(report["gates"], json!({"shared": null, "upstreamDownSince": null, "paths": []}));
        let (status, cleared) = send(&f.app, "POST", "/api/system/kiwoom/paths/reset", Body::empty()).await;
        assert_eq!((status, cleared["gates"]["paths"].clone()), (StatusCode::OK, json!([])));
    }

    #[test]
    fn shared_users_retry_no_sooner_than_a_second_and_no_later_than_five_seconds() {
        let now = KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), domain::TimeOfDay::hms(10, 0, 0).unwrap());
        let retry_of = |failure: ApiFailure| failure.for_shared_users(now).0.retry_at;
        assert_eq!(retry_of(ApiFailure::list_not_ready(now)), Some(now.plus_secs(SHARED_RETRY_MIN_SECS)));
        assert_eq!(retry_of(ApiFailure { retry_at: Some(now.plus_secs(-30)), ..ApiFailure::kiwoom_protocol("x") }), Some(now.plus_secs(SHARED_RETRY_MIN_SECS)));
        assert_eq!(retry_of(ApiFailure { retry_at: Some(now.plus_secs(3)), ..ApiFailure::kiwoom_protocol("x") }), Some(now.plus_secs(3)));
        assert_eq!(retry_of(ApiFailure { retry_at: Some(now.plus_secs(600)), ..ApiFailure::kiwoom_protocol("x") }), Some(now.plus_secs(SHARED_RETRY_SECS)));
        assert_eq!(retry_of(ApiFailure::kiwoom_protocol("x")), Some(now.plus_secs(SHARED_RETRY_SECS)));
    }

    #[tokio::test(start_paused = true)]
    async fn quotes_follow_request_order_and_omit_what_has_no_value() {
        let f = fixture(false, true).await;
        let (s, mut v) = json(&f.app, "/api/quotes?symbols=IDX:001,000660,005930,IDX:999,005935,005930,IDX:101").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        let rates: Vec<f64> = v.as_array_mut().unwrap().iter_mut().map(|q| q.as_object_mut().unwrap().remove("changeRate").unwrap().as_f64().unwrap()).collect();
        for (got, want) in rates.iter().zip([0.5 / 2500.0 * 100.0, 500.0 / 120_000.0 * 100.0, -1_000.0 / 51_000.0 * 100.0, -1.0 / 900.0 * 100.0]) {
            assert!((got - want).abs() < 1e-9, "{rates:?}");
        }
        assert_eq!(
            v,
            json!([
                {"symbol": "IDX:001", "price": 2500.5, "change": 0.5, "volume": 4321, "t": 1_793_890_800, "source": "polled", "venue": null, "open": 2501.0, "high": 2510.0, "low": 2490.0},
                {"symbol": "000660", "price": 120_500.0, "change": 500.0, "volume": 765_432, "t": 1_793_890_800 + 15 * 3600 + 30 * 60, "source": "polled", "venue": "combined", "tradedMillionWon": 92_234, "open": 119_000.0, "high": 121_000.0, "low": 118_500.0},
                {"symbol": "005930", "price": 50_000.0, "change": -1_000.0, "volume": 1_234_567, "t": 1_793_890_800 + 71_999, "source": "polled", "venue": "combined", "tradedMillionWon": 61_728, "open": 51_200.0, "high": 51_500.0, "low": 49_800.0},
                {"symbol": "IDX:101", "price": 899.0, "change": -1.0, "volume": 77, "t": 1_794_150_000, "source": "polled", "venue": null, "open": 900.0, "high": 905.0, "low": 890.0},
            ]),
            "요청 순서. 없는 지수, 빈 행, 중복은 빠진다. IDX:101은 진행 중인 오늘 봉과 그 앞 확정 봉"
        );
        let bodies: Vec<String> = f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10095).map(|s| s.body).collect();
        assert_eq!(bodies, [r#"{"stk_cd":"000660_AL|005930_AL|005935_AL"}"#]);

        assert_eq!(json(&f.app, "/api/quotes?symbols=").await, (StatusCode::OK, json!([])));
        assert_eq!(json(&f.app, "/api/quotes").await, (StatusCode::OK, json!([])));
        let many: Vec<String> = (1..=150).map(|i| format!("{i:06}")).collect();
        assert_eq!(json(&f.app, &format!("/api/quotes?symbols={}", many.join(","))).await.0, StatusCode::OK);
        let sizes: Vec<usize> = f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10095).skip(1).map(|s| s.body.matches("_AL").count()).collect();
        assert_eq!(sizes, [100, 50], "ka10095는 100개씩 나눠 보낸다");
        let too_many: Vec<String> = (1..=201).map(|i| format!("{i:06}")).collect();
        for uri in ["/api/quotes?symbols=bad".to_owned(), "/api/quotes?symbols=005930,,000660".to_owned(), format!("/api/quotes?symbols={}", too_many.join(","))] {
            let (s, v) = json(&f.app, &uri).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{v}");
        }
        let f = fixture(true, true).await;
        let (s, v) = json(&f.app, "/api/quotes?symbols=005930").await;
        assert_eq!((s, code(&v)), (StatusCode::SERVICE_UNAVAILABLE, "kiwoom_unavailable"));
    }

    #[tokio::test(start_paused = true)]
    async fn day_summary_reads_one_ka10095_row_for_the_shown_venue_and_rejects_indexes() {
        let f = fixture(false, true).await;
        let asked = |f: &Fixture| f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10095).map(|s| s.body).next_back().unwrap();
        let (s, v) = json(&f.app, "/api/symbols/005930/day-summary").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(asked(&f), r#"{"stk_cd":"005930_AL"}"#);
        assert_eq!(
            v,
            json!({"symbol": "005930", "venue": "combined", "price": 50_000.0, "previousClose": 51_000.0, "open": 51_200.0, "high": 51_500.0, "low": 49_800.0, "volume": 1_234_567,
                   "tradeValueWon": 61_728_000_000u64, "t": 1_793_890_800 + 71_999})
        );
        let (_, v) = json(&f.app, "/api/symbols/005930/day-summary?venue=krx").await;
        assert_eq!((asked(&f), v["venue"].as_str(), v["price"].as_f64(), v["tradeValueWon"].as_u64()), (r#"{"stk_cd":"005930"}"#.to_owned(), Some("krx"), Some(50_100.0), Some(50_100_000_000)));
        let (_, v) = json(&f.app, "/api/symbols/005930/day-summary?venue=nxt").await;
        assert_eq!((asked(&f), v["venue"].as_str(), v["price"].as_f64(), v["volume"].as_u64()), (r#"{"stk_cd":"005930_NX"}"#.to_owned(), Some("nxt"), Some(49_900.0), Some(234_567)));
        let (_, v) = json(&f.app, "/api/symbols/005935/day-summary?venue=nxt").await;
        assert_eq!((asked(&f), v["venue"].as_str()), (r#"{"stk_cd":"005935_AL"}"#.to_owned(), Some("combined")), "NXT에서 거래되지 않는 종목은 통합으로 묻는다");
        let (s, v) = json(&f.app, "/api/symbols/005935/day-summary").await;
        assert_eq!(
            (s, v),
            (StatusCode::OK, json!({"symbol": "005935", "venue": "combined", "price": null, "previousClose": null, "open": null, "high": null, "low": null, "volume": null, "tradeValueWon": null, "t": null})),
            "행이 없으면 모든 항목이 null이다"
        );
        let before = f.fake.market_sent().len();
        for uri in ["/api/symbols/IDX:001/day-summary", "/api/symbols/bad/day-summary", "/api/symbols/005930/day-summary?venue=tokyo"] {
            let (s, v) = json(&f.app, uri).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{uri}: {v}");
        }
        assert_eq!(f.fake.market_sent().len(), before, "거절한 요청은 키움에 묻지 않는다");
        let f = fixture(true, true).await;
        let (s, v) = json(&f.app, "/api/symbols/005930/day-summary").await;
        assert_eq!((s, code(&v)), (StatusCode::SERVICE_UNAVAILABLE, "kiwoom_unavailable"));
    }

    #[tokio::test(start_paused = true)]
    async fn krx_close_reads_ka11081_regular_daily_chart_and_rejects_indexes() {
        let f = fixture(false, true).await;
        let (s, v) = json(&f.app, "/api/symbols/005930/krx-close").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v, json!({"symbol": "005930", "date": "2026-11-09", "price": 171_700.0}));
        let bodies: Vec<String> = f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka11081).map(|s| s.body).collect();
        assert_eq!(bodies, [r#"{"stk_cd":"005930","base_dt":"20261109","upd_stkpc_tp":"1"}"#]);
        assert!(f.fake.market_sent().into_iter().all(|s| s.api_id != ApiId::Ka10080));

        let (s, v) = json(&f.app, "/api/symbols/005935/krx-close").await;
        assert_eq!((s, v), (StatusCode::OK, json!({"symbol": "005935", "date": null, "price": null})));

        let before = f.fake.market_sent().len();
        for uri in ["/api/symbols/IDX:001/krx-close", "/api/symbols/bad/krx-close"] {
            let (s, v) = json(&f.app, uri).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{uri}: {v}");
        }
        assert_eq!(f.fake.market_sent().len(), before);

        let f = fixture(true, true).await;
        let (s, v) = json(&f.app, "/api/symbols/005930/krx-close").await;
        assert_eq!((s, code(&v)), (StatusCode::SERVICE_UNAVAILABLE, "kiwoom_unavailable"));
    }

    #[tokio::test(start_paused = true)]
    async fn quotes_ask_kiwoom_for_the_requested_venue_and_fall_back_to_combined_for_symbols_not_on_nxt() {
        let f = fixture(false, true).await;
        let asked = |f: &Fixture| f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10095).map(|s| s.body).next_back().unwrap();
        let summary = |v: &Value| -> Vec<(String, Option<String>, f64, u64)> {
            v.as_array().unwrap().iter().map(|q| (q["symbol"].as_str().unwrap().to_owned(), q["venue"].as_str().map(str::to_owned), q["price"].as_f64().unwrap(), q["volume"].as_u64().unwrap())).collect()
        };
        let (s, v) = json(&f.app, "/api/quotes?symbols=005930,IDX:001,005935&venue=krx").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(asked(&f), r#"{"stk_cd":"005930|005935"}"#);
        assert_eq!(
            summary(&v),
            [("005930".into(), Some("krx".into()), 50_100.0, 1_000_000), ("IDX:001".into(), None, 2_500.5, 4_321), ("005935".into(), Some("krx".into()), 50_100.0, 1_000_000)]
        );
        let (s, v) = json(&f.app, "/api/quotes?symbols=005935,005930&venue=nxt").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(asked(&f), r#"{"stk_cd":"005935_AL|005930_NX"}"#, "NXT에서 거래되지 않는 종목은 통합으로 묻는다");
        assert_eq!(summary(&v), [("005935".into(), Some("combined".into()), 50_000.0, 1_234_567), ("005930".into(), Some("nxt".into()), 49_900.0, 234_567)]);
        assert_eq!(v[1]["change"], -1_100.0, "등락은 그 가격과 기준가의 차이다");
        let (_, v) = json(&f.app, "/api/quotes?symbols=005930&venue=combined").await;
        assert_eq!(asked(&f), r#"{"stk_cd":"005930_AL"}"#);
        assert_eq!(v[0]["venue"], "combined");
        let (s, v) = json(&f.app, "/api/quotes?symbols=IDX:001&venue=nxt").await;
        assert_eq!((s, v), (StatusCode::OK, json!([{"symbol": "IDX:001", "price": 2500.5, "change": 0.5, "changeRate": 0.5 / 2500.0 * 100.0, "volume": 4321, "t": 1_793_890_800, "source": "polled", "venue": null, "open": 2501.0, "high": 2510.0, "low": 2490.0}])), "지수에는 거래소가 없다");
        for uri in ["/api/quotes?symbols=005930&venue=tokyo", "/api/quotes?symbols=&venue=tokyo", "/api/quotes?symbols=005930&venue=KRX"] {
            let (s, v) = json(&f.app, uri).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{uri}: {v}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn fundamentals_come_from_one_combined_basic_info_request() {
        let f = fixture(false, true).await;
        let (s, v) = json(&f.app, "/api/symbols/005930/fundamentals").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(
            v,
            json!({"symbol": "005930", "marketCap": 1_093_838_700_000_000u64, "listedShares": 5_846_279_000u64, "floatingShares": 4_383_314_000u64, "floatingRate": 75.0, "per": 28.51, "pbr": 2.92, "roe": 10.9,
                   "eps": 6564, "bps": 63997, "foreignExhaustionRate": 45.93, "creditRate": 0.32, "high52w": 380_000, "low52w": 93_500, "upperLimit": 245_000, "lowerLimit": 132_100})
        );
        let bodies: Vec<String> = f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10001).map(|s| s.body).collect();
        assert_eq!(bodies, [r#"{"stk_cd":"005930_AL"}"#]);

        for (uri, want) in [
            ("/api/symbols/IDX:001/fundamentals", (StatusCode::BAD_REQUEST, "bad_request")),
            ("/api/symbols/bad/fundamentals", (StatusCode::BAD_REQUEST, "bad_request")),
            ("/api/symbols/000660/fundamentals", (StatusCode::NOT_FOUND, "unknown_symbol")),
            ("/api/symbols/005935/fundamentals", (StatusCode::NOT_FOUND, "unknown_symbol")),
        ] {
            let (s, v) = json(&f.app, uri).await;
            assert_eq!((s, code(&v)), want, "{uri}: {v}");
        }
        let asked: Vec<String> = f.fake.market_sent().into_iter().filter(|s| s.api_id == ApiId::Ka10001).map(|s| s.body).collect();
        assert_eq!(asked.len(), 2, "지수와 목록에 없는 종목은 키움에 묻지 않는다: {asked:?}");

        let f = fixture(true, true).await;
        let (s, v) = json(&f.app, "/api/symbols/005930/fundamentals").await;
        assert_eq!((s, code(&v)), (StatusCode::SERVICE_UNAVAILABLE, "kiwoom_unavailable"));
    }

    #[tokio::test]
    async fn watchlists_round_trip_and_rejections() {
        let f = live_fixture(true).await;
        let first = "01900000-0000-7000-8000-000000000002";
        assert_eq!(
            json(&f.app, "/api/watchlists").await,
            (StatusCode::OK, json!({"lists": [{"id": first, "name": "기본", "symbols": [], "groups": []}], "revision": 0}))
        );
        let all = json!({"lists": [
            {"id": first, "name": "기본", "symbols": ["005930", "IDX:001", "999990"]},
            {"id": "B", "name": "반도체", "symbols": ["000660", "005930"]},
            {"id": "C", "name": "빈 목록", "symbols": []},
        ], "revision": 1});
        let mut stored = all.clone();
        for list in stored["lists"].as_array_mut().unwrap() {
            list["groups"] = json!([]);
        }
        assert_eq!(put(&f.app, "/api/watchlists", &all).await, (StatusCode::OK, stored.clone()), "그룹 키가 없는 옛 본문, 목록에 없는 코드, 목록 사이 같은 종목도 받는다");
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, stored));
        let one = |name: &str, symbols: Value| json!({"id": "X", "name": name, "symbols": symbols});
        let body = |lists: Value, revision: i64| json!({"lists": lists, "revision": revision}).to_string();
        let many: Vec<Value> = (0..21).map(|i| json!({"id": format!("L{i}"), "name": format!("목록 {i}"), "symbols": []})).collect();
        for (body, status, want) in [
            (body(json!([one("가", json!(["005930", "005930"]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("가", json!(["abc"]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!(many), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("가", json!([])), {"id": "Y", "name": "가", "symbols": []}]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("가", json!([])), {"id": "X", "name": "나", "symbols": []}]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one(" ", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one(" 가", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one(&"가".repeat(21), json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"lists": [one("가", json!([]))]}).to_string(), StatusCode::BAD_REQUEST, "bad_request"),
            ("{\"lists\": [".to_owned(), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"lists": [one("가", json!([]))], "revision": 2, "pad": "x".repeat(setup::WATCHLISTS_LIMIT)}).to_string(), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            (body(json!([one("가", json!([]))]), 1), StatusCode::CONFLICT, "stale_revision"),
        ] {
            let (s, v) = send(&f.app, "PUT", "/api/watchlists", body).await;
            assert_eq!((s, code(&v)), (status, want), "{v}");
            assert!(!v["error"]["message"].as_str().unwrap().is_empty());
        }
        assert_eq!(json(&f.app, "/api/watchlists").await.1["lists"].as_array().unwrap().len(), 3, "거절한 PUT은 목록을 바꾸지 않는다");
        let twenty: Vec<Value> = many[..20].to_vec();
        assert_eq!(put(&f.app, "/api/watchlists", &json!({"lists": twenty, "revision": 3})).await.0, StatusCode::OK, "20개까지 받는다");
    }

    #[tokio::test]
    async fn heatmap_themes_round_trip_and_rejections() {
        let f = live_fixture(true).await;
        assert_eq!(json(&f.app, "/api/heatmap/themes").await, (StatusCode::OK, json!({"themes": [], "revision": 0})));
        let all = json!({"themes": [
            {"id": "T1", "name": "반도체 소부장", "symbols": ["042700", "403870", "0158S0", "999990"]},
            {"id": "T2", "name": "AI 반도체", "symbols": ["005930", "042700"]},
            {"id": "T3", "name": "빈 테마", "symbols": []},
        ], "revision": 1});
        assert_eq!(put(&f.app, "/api/heatmap/themes", &all).await, (StatusCode::OK, all.clone()), "목록에 없는 코드, 테마 사이 같은 종목, 빈 테마도 받는다");
        assert_eq!(json(&f.app, "/api/heatmap/themes").await, (StatusCode::OK, all), "테마 순서와 테마 안 순서를 그대로 돌려준다");
        let one = |id: &str, name: &str, symbols: Value| json!({"id": id, "name": name, "symbols": symbols});
        let body = |themes: Value, revision: i64| json!({"themes": themes, "revision": revision}).to_string();
        let many: Vec<Value> = (0..=setup::MAX_HEATMAP_THEMES).map(|i| one(&format!("T{i}"), &format!("테마 {i}"), json!([]))).collect();
        let crowded: Vec<String> = (0..=setup::MAX_HEATMAP_THEME_SYMBOLS).map(|i| format!("{:06}", 100_000 + i)).collect();
        for (body, status, want) in [
            (body(json!([one("A", "가", json!(["005930", "005930"]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "가", json!(["IDX:001"]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "가", json!(["abc"]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "가", json!(crowded))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!(many), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "가", json!([])), one("B", "가", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "가", json!([])), one("A", "나", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("", "가", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", " 가", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", "", json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (body(json!([one("A", &"가".repeat(setup::MAX_HEATMAP_THEME_NAME_CHARS + 1), json!([]))]), 2), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"themes": []}).to_string(), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"themes": [], "revision": 2, "pad": "x".repeat(setup::HEATMAP_THEMES_LIMIT)}).to_string(), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            (body(json!([]), 1), StatusCode::CONFLICT, "stale_revision"),
        ] {
            let (s, v) = send(&f.app, "PUT", "/api/heatmap/themes", body).await;
            assert_eq!((s, code(&v)), (status, want), "{v}");
            assert!(!v["error"]["message"].as_str().unwrap().is_empty());
        }
        assert_eq!(json(&f.app, "/api/heatmap/themes").await.1["themes"].as_array().unwrap().len(), 3, "거절한 PUT은 테마를 바꾸지 않는다");
        let most: Vec<Value> = many[..setup::MAX_HEATMAP_THEMES].to_vec();
        assert_eq!(put(&f.app, "/api/heatmap/themes", &json!({"themes": most, "revision": 3})).await.0, StatusCode::OK, "상한까지 받는다");
        let full: Vec<String> = crowded[..setup::MAX_HEATMAP_THEME_SYMBOLS].to_vec();
        assert_eq!(put(&f.app, "/api/heatmap/themes", &json!({"themes": [one("A", "가", json!(full))], "revision": 4})).await.0, StatusCode::OK, "테마당 종목 상한까지 받는다");
        assert_eq!(setup::MAX_HEATMAP_THEME_SYMBOLS, crate::heatmap_flow::MAX_SYMBOLS, "테마 하나는 흐름 비교 한 번에 모두 든다");
    }

    #[tokio::test]
    async fn watch_groups_round_trip_and_invariant_rejections() {
        let f = live_fixture(true).await;
        let group = |id: &str, name: &str, symbols: Value| json!({"id": id, "name": name, "symbols": symbols});
        let grouped = json!({"lists": [
            {"id": "A", "name": "기본", "symbols": ["005930", "000660", "IDX:001", "035420"], "groups": [
                group("G2", "관찰", json!(["035420", "005930"])),
                group("G1", "반도체", json!(["000660", "005930"])),
                group("G3", "", json!([])),
                {"id": "G5", "name": "관찰", "icon": "building-2", "color": "#215FC4", "opacity": 45, "effect": "fade", "iconTint": true, "symbols": ["000660"]},
            ]},
            {"id": "B", "name": "둘", "symbols": ["005930"], "groups": [group("G4", "관찰", json!(["005930"]))]},
        ], "revision": 1});
        assert_eq!(put(&f.app, "/api/watchlists", &grouped).await, (StatusCode::OK, grouped.clone()));
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, grouped.clone()), "그룹 순서와 그룹 안 순서를 그대로 돌려준다");

        let body = |groups: Value| json!({"lists": [{"id": "A", "name": "기본", "symbols": ["005930", "000660"], "groups": groups}], "revision": 2}).to_string();
        let many: Vec<Value> = (0..=setup::MAX_STORED_WATCH_GROUPS).map(|i| group(&format!("G{i}"), &format!("그룹 {i}"), json!([]))).collect();
        for groups in [
            json!([group("G1", "가", json!(["035420"]))]),
            json!([group("G1", "가", json!(["005930", "005930"]))]),
            json!([group("G1", "가", json!([])), group("G1", "나", json!([]))]),
            json!([group("", "가", json!([]))]),
            json!([group(&"g".repeat(65), "가", json!([]))]),
            json!([group("G1", " 가", json!([]))]),
            json!([group("G1", " ", json!([]))]),
            json!([group("G1", &"가".repeat(41), json!([]))]),
            json!([{"id": "G1", "name": "", "icon": "", "symbols": []}]),
            json!([{"id": "G1", "name": "", "icon": "<svg>", "symbols": []}]),
            json!([{"id": "G1", "name": "", "icon": "chip", "symbols": []}]),
            json!([{"id": "G1", "name": "", "icon": "bolt", "symbols": []}]),
            json!([{"id": "G1", "name": "", "icon": "a".repeat(21), "symbols": []}]),
            json!([{"id": "G1", "name": "", "color": "", "symbols": []}]),
            json!([{"id": "G1", "name": "", "color": "purple", "symbols": []}]),
            json!([{"id": "G1", "name": "", "color": "red", "symbols": []}]),
            json!([{"id": "G1", "name": "", "color": "#fff", "symbols": []}]),
            json!([{"id": "G1", "name": "", "color": "#GGGGGG", "symbols": []}]),
            json!([{"id": "G1", "name": "", "opacity": 0, "symbols": []}]),
            json!([{"id": "G1", "name": "", "opacity": 9, "symbols": []}]),
            json!([{"id": "G1", "name": "", "opacity": 101, "symbols": []}]),
            json!([{"id": "G1", "name": "", "effect": "glow", "symbols": []}]),
            json!(many),
        ] {
            let (s, v) = send(&f.app, "PUT", "/api/watchlists", body(groups.clone())).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{groups}: {v}");
            assert!(!v["error"]["message"].as_str().unwrap().is_empty());
        }
        let across = json!({"lists": [
            {"id": "A", "name": "가", "symbols": [], "groups": [group("G1", "가", json!([]))]},
            {"id": "B", "name": "나", "symbols": [], "groups": [group("G1", "가", json!([]))]},
        ], "revision": 2});
        let (s, v) = put(&f.app, "/api/watchlists", &across).await;
        assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "그룹 id는 목록 사이에서도 겹치지 않는다");
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, grouped), "거절한 PUT은 그룹을 바꾸지 않는다");
        let most: Vec<Value> = many[..setup::MAX_STORED_WATCH_GROUPS].to_vec();
        assert_eq!(put(&f.app, "/api/watchlists", &json!({"lists": [{"id": "A", "name": "기본", "symbols": [], "groups": most}], "revision": 3, "version": 3})).await.0, StatusCode::OK, "여러 목록을 하나로 합친 그룹 수까지 받는다");
        let groups: Vec<Value> = (0..48).map(|i| group(&format!("G{i}"), &format!("그룹 {i}"), json!(["0158S0", "005930"]))).collect();
        let overlap = json!({"lists": [{"id": "A", "name": "히트맵", "symbols": ["0158S0", "005930"], "groups": groups}], "revision": 4});
        assert_eq!(put(&f.app, "/api/watchlists", &overlap).await, (StatusCode::OK, overlap.clone()));
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, overlap));
        let response = f.app.clone().oneshot(Request::builder().uri("/api/watchlists").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.headers()["x-vally-watchlists-version"], "2");
    }

    #[tokio::test]
    async fn legacy_web_cannot_merge_multiple_watchlists_into_one() {
        let f = live_fixture(true).await;
        let two = json!({"lists": [
            {"id": "A", "name": "기본", "symbols": ["005930"], "groups": []},
            {"id": "B", "name": "반도체", "symbols": ["000660"], "groups": []},
        ], "revision": 1, "version": 3});
        assert_eq!(put(&f.app, "/api/watchlists", &two).await, (StatusCode::OK, two.clone()));

        let legacy_one = json!({"lists": [
            {"id": "A", "name": "기본", "symbols": ["005930", "000660"], "groups": []},
        ], "revision": 2});
        let (status, err) = put(&f.app, "/api/watchlists", &legacy_one).await;
        assert_eq!((status, code(&err)), (StatusCode::CONFLICT, "stale_client"), "{err}");
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, two));

        let next_one = json!({"lists": [
            {"id": "A", "name": "기본", "symbols": ["005930"], "groups": []},
        ], "revision": 2, "version": 3});
        assert_eq!(put(&f.app, "/api/watchlists", &next_one).await, (StatusCode::OK, next_one.clone()));
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, next_one));
    }

    #[tokio::test]
    async fn watchlists_take_every_list_the_old_single_list_limit_took() {
        let f = live_fixture(true).await;
        let legacy_body = |codes: &[String]| json!({"symbols": codes, "revision": i64::MAX}).to_string();
        let empty_len = legacy_body(&[]).len();
        let mut count = (setup::JSON_LIMIT - empty_len + 1) / 9;
        let mut codes: Vec<String> = (0..count).map(|i| format!("{:06}", 100_000 + i)).collect();
        while legacy_body(&codes).len() <= setup::JSON_LIMIT {
            codes.push(format!("{:06}", 100_000 + count));
            count += 1;
        }
        assert!(legacy_body(&codes).len() > setup::JSON_LIMIT);
        codes.pop();
        assert!(legacy_body(&codes).len() <= setup::JSON_LIMIT);
        assert!(codes.len() >= 7_274, "리뷰 반례(7,274종목)보다 크다: {}", codes.len());

        let lists: Vec<Value> = (0..20)
            .map(|i| {
                let groups: Vec<Value> = (0..20)
                    .map(|j| json!({"id": format!("{i:0>32}{j:0>32}"), "name": format!("{j:𝄞>20}"), "symbols": if i == 0 && j == 0 { codes.clone() } else { vec![] }}))
                    .collect();
                json!({"id": format!("{i:0>64}"), "name": format!("{i:𝄞>20}"), "symbols": if i == 0 { codes.clone() } else { vec![] }, "groups": groups})
            })
            .collect();
        let all = json!({"lists": lists, "revision": i64::MAX});
        let (s, v) = put(&f.app, "/api/watchlists", &all).await;
        assert_eq!(s, StatusCode::OK, "옛 한도에 들던 목록을 한 그룹에 모두 넣고 가장 긴 감싸개 20개와 그룹 400개로 감싸도 받는다: {}", v["error"]);
        assert_eq!(json(&f.app, "/api/watchlists").await, (StatusCode::OK, all));
    }

    #[tokio::test]
    async fn watchlists_body_limit_is_exact() {
        let f = live_fixture(true).await;
        let padded = |bytes: usize, revision: i64| {
            let bare = json!({"lists": [{"id": "X", "name": "가", "symbols": []}], "revision": revision, "pad": ""}).to_string();
            json!({"lists": [{"id": "X", "name": "가", "symbols": []}], "revision": revision, "pad": "x".repeat(bytes - bare.len())}).to_string()
        };
        let limit = setup::WATCHLISTS_LIMIT;
        assert_eq!(send(&f.app, "PUT", "/api/watchlists", padded(limit, 10)).await.0, StatusCode::OK);
        let (s, v) = send(&f.app, "PUT", "/api/watchlists", padded(limit + 1, 11)).await;
        assert_eq!((s, code(&v)), (StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"));
    }

    #[tokio::test]
    async fn layouts_round_trip_and_rejections() {
        let f = live_fixture(true).await;
        let (s, v) = json(&f.app, "/api/layouts").await;
        assert_eq!((s, v), (StatusCode::OK, json!([{"id": DEFAULT_ID, "name": "기본", "updatedAt": 0}])));
        let (s, v) = json(&f.app, &format!("/api/layouts/{DEFAULT_ID}")).await;
        assert_eq!((s, v["windows"][0]["symbol"].as_str(), v["sync"].clone()), (StatusCode::OK, Some("IDX:001"), json!({"crosshair": true, "scroll": true, "crosshairScope": "all"})));
        let ids: Vec<&str> = v["windows"].as_array().unwrap().iter().map(|w| w["id"].as_str().unwrap()).collect();
        assert_eq!((ids, v["placement"].clone()), (vec!["cell-0", "watchlist", "screener"], json!({})));

        let before = f.clock.now().unix();
        let (s, saved) = put(&f.app, "/api/layouts/L2", &two_charts("005930")).await;
        let after = f.clock.now().unix();
        assert_eq!(s, StatusCode::OK, "{saved}");
        let updated = saved["updatedAt"].as_i64().unwrap();
        assert!(before >= 1_794_152_040 && (before..=after).contains(&updated), "서버 시계(2026-11-09 00:34 KST부터): {before}..={after}에 {updated}");
        assert_eq!(saved["sync"], json!({"crosshair": false, "scroll": true, "crosshairScope": "all"}), "빠진 키는 true, 범위는 모든 차트");
        assert_eq!((&saved["windows"], &saved["placement"]), (&two_charts("005930")["windows"], &two_charts("005930")["placement"]), "보낸 순서와 모양 그대로");
        assert_eq!(json(&f.app, "/api/layouts/L2").await, (StatusCode::OK, saved));
        assert_eq!(put(&f.app, "/api/layouts/L3", &json!({"id": "L3", "name": "폐지", "sync": {}, "revision": 1, "placement": {}, "windows": [
            {"id": "c", "link": null, "kind": "chart", "symbol": "999990", "venue": "nxt", "period": "D", "chartSettings": {}}]})).await.0, StatusCode::OK, "목록에 없는 종목은 막지 않는다");

        let with = |f: &dyn Fn(&mut Value)| {
            let mut v = two_charts("005930");
            v["revision"] = json!(2);
            f(&mut v);
            v
        };
        for (uri, body, status, want) in [
            ("/api/layouts/OTHER", two_charts("005930"), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"] = json!([])), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"] = json!((0..13).map(|i| chart_window(&format!("c{i}"))).collect::<Vec<_>>())), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["id"] = json!("right")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["id"] = json!("왼쪽")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["id"] = json!("a.b")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["id"] = json!("")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["id"] = json!("x".repeat(65))), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"] = json!([{"id": "watchlist", "link": null, "kind": "watchlist"}])), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"] = json!((0..9).map(|i| chart_window(&format!("c{i}"))).collect::<Vec<_>>())), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| { let mut w = vec![chart_window("c0")]; w.extend((0..50).map(|i| json!({"id": format!("trades{i}"), "link": null, "kind": "trades"}))); v["windows"] = json!(w); }), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][1]["kind"] = json!("orders")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][1]["link"] = json!("k")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][2]["venue"] = json!("krx")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][0]["venue"] = json!(null)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][0]["symbol"] = json!("bad")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["name"] = json!(" ")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["windows"][0]["period"] = json!("2m")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["placement"] = json!([1])), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["placement"] = json!(null)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["placement"] = json!("{}")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", two_charts("005935"), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["name"] = json!("기본")), StatusCode::CONFLICT, "conflict"),
            ("/api/layouts/L2", with(&|v| v["windows"][0]["chartSettings"] = json!({"pad": "x".repeat(65_536)})), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            ("/api/layouts/L2", with(&|v| v["placement"] = json!({"pad": "x".repeat(65_536)})), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            ("/api/layouts/L2", with(&|v| v["pad"] = json!("x".repeat(LAYOUT_LIMIT))), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            ("/api/layouts/L2", with(&|v| v["revision"] = json!(null)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/layouts/L2", with(&|v| v["revision"] = json!(1)), StatusCode::CONFLICT, "stale_revision"),
            ("/api/layouts/L2", with(&|v| v["revision"] = json!(0)), StatusCode::CONFLICT, "stale_revision"),
        ] {
            let (s, v) = put(&f.app, uri, &body).await;
            assert_eq!((s, code(&v)), (status, want), "{uri} {v}");
        }
        let (_, v) = put(&f.app, "/api/layouts/L2", &two_charts("005935")).await;
        assert!(v["error"]["message"].as_str().unwrap().contains("NXT에서 거래되지 않는 종목입니다"), "{v}");
        assert_eq!(json(&f.app, "/api/layouts/L2").await.1["revision"], 1, "거절한 PUT은 저장하지 않는다");
        let mut biggest = json!({"id": "L4", "name": "가득", "sync": {}, "revision": 1, "placement": {"pad": "x".repeat(65_000)}, "windows": []});
        for i in 0..8 {
            let mut w = chart_window(&format!("c{i}"));
            w["chartSettings"] = json!({"pad": "x".repeat(65_000)});
            biggest["windows"].as_array_mut().unwrap().push(w);
        }
        for kind in ["watchlist", "screener", "trades", "themes"] {
            biggest["windows"].as_array_mut().unwrap().push(json!({"id": kind, "link": "c", "kind": kind}));
        }
        assert_eq!(put(&f.app, "/api/layouts/L4", &biggest).await.0, StatusCode::OK, "창 12개, 차트 창 8개와 배치가 저마다 64KB 아래면 받는다");

        let fifty = json!({"id": "L5", "name": "오십", "sync": {}, "revision": 1, "placement": {}, "windows": std::iter::once(chart_window("c0")).chain((0..49).map(|i| json!({"id": format!("trades{i}"), "link": null, "kind": "trades"}))).collect::<Vec<_>>()});
        assert_eq!(put(&f.app, "/api/layouts/L5", &fifty).await.0, StatusCode::OK, "창 50개는 받는다");

        let (s, v) = json(&f.app, "/api/layouts/nope").await;
        assert_eq!((s, code(&v)), (StatusCode::NOT_FOUND, "not_found"));
        assert_eq!(send(&f.app, "DELETE", "/api/layouts/nope", Body::empty()).await.0, StatusCode::NOT_FOUND);
        for id in ["L2", "L3", "L4", "L5"] {
            assert_eq!(send(&f.app, "DELETE", &format!("/api/layouts/{id}"), Body::empty()).await, (StatusCode::NO_CONTENT, Value::Null));
        }
        let (s, v) = send(&f.app, "DELETE", &format!("/api/layouts/{DEFAULT_ID}"), Body::empty()).await;
        assert_eq!((s, code(&v)), (StatusCode::CONFLICT, "conflict"), "마지막 레이아웃");
    }

    #[tokio::test]
    async fn layout_without_nxt_saves_before_the_symbol_list_arrives() {
        let f = live_fixture(false).await;
        let mut body = two_charts("005930");
        body["windows"][0]["venue"] = json!("combined");
        assert_eq!(put(&f.app, "/api/layouts/L2", &body).await.0, StatusCode::OK);
    }

    #[tokio::test(start_paused = true)]
    async fn layout_with_nxt_waits_for_the_symbol_list() {
        let f = fixture(false, false).await;
        let (s, v) = put(&f.app, "/api/layouts/L2", &two_charts("005930")).await;
        assert_eq!((s, code(&v)), (StatusCode::SERVICE_UNAVAILABLE, "kiwoom_unavailable"));
    }

    #[tokio::test]
    async fn ui_state_round_trips_unknown_keys_and_rejects_non_objects() {
        let f = live_fixture(true).await;
        assert_eq!(json(&f.app, "/api/ui-state").await, (StatusCode::OK, json!({"lastLayoutId": DEFAULT_ID, "theme": "dark", "revision": 0})));
        let state = json!({"lastLayoutId": null, "theme": "light", "watchCollapsed": true, "nested": {"a": [1, 2]}, "revision": 5});
        assert_eq!(put(&f.app, "/api/ui-state", &state).await, (StatusCode::OK, state.clone()));
        assert_eq!(json(&f.app, "/api/ui-state").await, (StatusCode::OK, state));
        for (body, status, want) in [
            (json!([1, 2]), StatusCode::BAD_REQUEST, "bad_request"),
            (json!("x"), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"theme": "dark", "pad": "x".repeat(65_536)}), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            (json!({"theme": "dark"}), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"theme": "dark", "revision": "6"}), StatusCode::BAD_REQUEST, "bad_request"),
            (json!({"theme": "dark", "revision": 5}), StatusCode::CONFLICT, "stale_revision"),
        ] {
            let (s, v) = put(&f.app, "/api/ui-state", &body).await;
            assert_eq!((s, code(&v)), (status, want), "{v}");
        }
        let (s, v) = send(&f.app, "PUT", "/api/ui-state", "{not json").await;
        assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"));
    }

    #[tokio::test(start_paused = true)]
    async fn symbols_endpoints() {
        let f = fixture(false, true).await;
        let (s, v) = json(&f.app, "/api/symbols?q=%EC%82%BC%EC%84%B1").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v, json!([
            {"code": "005930", "name": "삼성전자", "kind": "common", "market": "kospi", "nxtEnabled": true},
            {"code": "005935", "name": "삼성전자우", "kind": "preferred", "market": "kospi", "nxtEnabled": false},
        ]));
        assert_eq!(json(&f.app, "/api/symbols?q=").await, (StatusCode::OK, json!([])));
        assert_eq!(json(&f.app, "/api/symbols").await, (StatusCode::OK, json!([])));
        assert_eq!(json(&f.app, "/api/symbols/IDX:101").await.1["name"], "코스닥");
        let (s, v) = json(&f.app, "/api/symbols/000660").await;
        assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_symbol")));
        assert_eq!(json(&f.app, "/api/symbols/bad").await.0, StatusCode::BAD_REQUEST);
    }

    #[tokio::test(start_paused = true)]
    async fn a_malformed_code_is_refused_before_waiting_for_the_symbol_list() {
        let f = fixture(false, false).await;
        let started = tokio::time::Instant::now();
        assert_eq!(json(&f.app, "/api/symbols/bad").await.0, StatusCode::BAD_REQUEST);
        assert!(started.elapsed() < std::time::Duration::from_secs(1), "{:?}", started.elapsed());
    }

    #[tokio::test(start_paused = true)]
    async fn symbol_search_conditions_and_bad_values() {
        let f = fixture(false, true).await;
        for (query, expected) in [
            ("q=00593", vec!["005930", "005935"]),
            ("q=00593&market=kospi", vec!["005930", "005935"]),
            ("q=00593&market=kosdaq", vec![]),
            ("q=00593&kind=common", vec!["005930"]),
            ("q=00593&kind=preferred", vec!["005935"]),
            ("q=00593&market=kospi&kind=preferred", vec!["005935"]),
            ("q=00593&market=kosdaq&kind=preferred", vec![]),
            ("q=IDX:&kind=index", vec!["IDX:101", "IDX:001", "IDX:201"]),
            ("q=IDX:&market=kosdaq&kind=index", vec!["IDX:101"]),
            ("q=00593&kind=etf", vec![]),
            ("q=00593&kind=reit", vec![]),
            ("q=&market=kospi&kind=common", vec![]),
        ] {
            let (status, rows) = json(&f.app, &format!("/api/symbols?{query}")).await;
            assert_eq!(status, StatusCode::OK, "{query}: {rows}");
            let codes: Vec<_> = rows.as_array().unwrap().iter().map(|r| r["code"].as_str().unwrap()).collect();
            assert_eq!(codes, expected, "{query}");
        }
        let f = fixture(true, false).await;
        for condition in ["market=etf", "market=KOSPI", "market=", "kind=stock", "kind=ETF", "kind="] {
            for query in ["q=00593&", "q=&", ""] {
                let (status, error) = json(&f.app, &format!("/api/symbols?{query}{condition}")).await;
                assert_eq!((status, code(&error)), (StatusCode::BAD_REQUEST, "bad_request"), "{query}{condition}: {error}");
                assert!(!error["error"]["message"].as_str().unwrap().is_empty());
            }
        }
        assert!(f.fake.market_sent().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn bars_endpoint_shape_and_errors() {
        let f = fixture(false, true).await;
        let (s, v) = json(&f.app, "/api/bars?symbol=005930&period=D").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v["symbol"], "005930");
        assert_eq!(v["period"], "D");
        assert_eq!(v["seq"], Value::Null);
        assert_eq!(v["current"], Value::Null);
        assert_eq!(v["nextBefore"], Value::Null);
        assert_eq!(v["bars"][1], json!({"t": 1_793_890_800, "o": 185000.0, "h": 196500.0, "l": 175300.0, "c": 193400.0, "v": 56147847}));
        assert_eq!(v["venue"], "combined", "거래소를 주지 않으면 통합");
        let (s, v) = json(&f.app, "/api/bars?symbol=005930&period=5m&venue=nxt").await;
        assert_eq!((s, v["period"].as_str(), v["venue"].as_str()), (StatusCode::OK, Some("5m"), Some("nxt")), "{v}");
        let ts: Vec<_> = v["bars"].as_array().unwrap().iter().map(|b| (b["t"].as_i64().unwrap(), b["c"].as_f64().unwrap())).collect();
        assert_eq!(ts, [(1_793_962_200, 193_700.0), (1_793_962_500, 193_400.0)], "2026-11-06 19:50·19:55 봉, 오름차순");
        let (s, v) = json(&f.app, "/api/bars?symbol=005930&period=D&venue=krx").await;
        assert_eq!((s, v["venue"].as_str()), (StatusCode::OK, Some("krx")));
        let (s, v) = json(&f.app, "/api/bars?symbol=005935&period=D&venue=nxt").await;
        assert!(v["error"]["message"].as_str().unwrap().contains("NXT에서 거래되지 않는 종목입니다"), "{s} {v}");
        for (uri, code, status) in [
            ("/api/bars?symbol=005930", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005930&period=X", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005930&period=D&limit=0", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005930&period=D&limit=1001", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005930&period=D&before=abc", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005930&period=D&venue=tokyo", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=IDX:001&period=D&venue=krx", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=005935&period=D&venue=nxt", "bad_request", StatusCode::BAD_REQUEST),
            ("/api/bars?symbol=000660&period=D", "unknown_symbol", StatusCode::NOT_FOUND),
        ] {
            let (s, v) = json(&f.app, uri).await;
            assert_eq!((s, v["error"]["code"].as_str().unwrap()), (status, code), "{uri}");
            assert!(!v["error"]["message"].as_str().unwrap().is_empty());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn kiwoom_down_and_list_missing_are_503() {
        let f = fixture(true, true).await;
        let (s, v) = json(&f.app, "/api/bars?symbol=005930&period=D").await;
        assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::SERVICE_UNAVAILABLE, Some("kiwoom_unavailable")));
        let f = fixture(false, false).await;
        let (s, v) = json(&f.app, "/api/symbols?q=x").await;
        assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::SERVICE_UNAVAILABLE, Some("kiwoom_unavailable")));
    }

    #[tokio::test]
    async fn wrong_method_is_405_with_api_error() {
        let f = live_fixture(true).await;
        for (method, uri) in [("POST", "/api/ui-state"), ("DELETE", "/api/watchlists"), ("POST", "/api/layouts/x"), ("PUT", "/api/bars"), ("POST", "/api/symbols")] {
            let (s, v) = send(&f.app, method, uri, "{}").await;
            assert_eq!((s, code(&v)), (StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed"), "{method} {uri}: {v}");
            assert!(v["error"]["message"].as_str().unwrap().contains(method), "{v}");
        }
    }

    #[test]
    fn every_error_code_has_one_status() {
        use api::ApiErrorCode::*;
        let table = [
            (BadRequest, 400),
            (NotFound, 404),
            (UnknownSymbol, 404),
            (NotPrepared, 404),
            (KiwoomUnavailable, 503),
            (KiwoomAuthFailed, 502),
            (Conflict, 409),
            (StaleRevision, 409),
            (StaleClient, 409),
            (ScreenerNotReady, 409),
            (PayloadTooLarge, 413),
            (MethodNotAllowed, 405),
            (Internal, 500),
        ];
        for (code, want) in table {
            assert_eq!(status_of(code).as_u16(), want, "{code:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn static_files_follow_the_table() {
        let f = fixture(false, true).await;
        let (s, v) = json(&f.app, "/api/nope").await;
        assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));
        assert_eq!(json(&f.app, "/api").await.0, StatusCode::NOT_FOUND);
        assert_eq!(json(&f.app, "/api/symbols/005930/extra").await.1["error"]["code"], "not_found");

        let (s, h, b) = get(&f.app, "/").await;
        assert_eq!((s, header(&h, "cache-control")), (StatusCode::OK, "no-cache"));
        assert!(String::from_utf8(b).unwrap().contains("<title>vally"));
        let (s, h, _) = get(&f.app, "/index.html").await;
        assert_eq!((s, header(&h, "cache-control")), (StatusCode::OK, "no-cache"));
        let (s, h, b) = get(&f.app, "/layout/0193abc").await;
        assert_eq!((s, header(&h, "cache-control"), header(&h, "content-type")), (StatusCode::OK, "no-cache", "text/html; charset=utf-8"));
        assert!(!b.is_empty());

        let (s, h, _) = get(&f.app, "/assets/app-1234.js").await;
        assert_eq!((s, header(&h, "cache-control")), (StatusCode::OK, IMMUTABLE));
        assert!(header(&h, "content-type").starts_with("text/javascript"));
        let (s, h, _) = get(&f.app, "/assets/ind_bg.wasm").await;
        assert_eq!((s, header(&h, "content-type"), header(&h, "cache-control")), (StatusCode::OK, "application/wasm", IMMUTABLE));
        let (s, _, b) = get(&f.app, "/assets/missing.js").await;
        assert_eq!((s, b.len()), (StatusCode::NOT_FOUND, 0));
        let (s, _, b) = get(&f.app, "/assets/noext").await;
        assert_eq!((s, b.len()), (StatusCode::NOT_FOUND, 0));
        assert_eq!(get(&f.app, "/favicon.ico").await.0, StatusCode::OK);
        assert_eq!(get(&f.app, "/robots.txt").await.0, StatusCode::NOT_FOUND);
        assert_eq!(get(&f.app, "/assets/../index.html").await.0, StatusCode::NOT_FOUND);
    }

    #[tokio::test(start_paused = true)]
    async fn js_is_compressed() {
        let f = fixture(false, true).await;
        let (_, h, _) = get_with(&f.app, "/assets/app-1234.js", Some("br")).await;
        assert_eq!(header(&h, "content-encoding"), "br");
        let (_, h, _) = get_with(&f.app, "/assets/app-1234.js", Some("gzip")).await;
        assert_eq!(header(&h, "content-encoding"), "gzip");
    }

    fn m1(h: u32, m: u32) -> domain::Bucket {
        Period::M1.bucket(kst(KstDate::new(2026, 11, 9).unwrap(), h, m, 0))
    }

    fn ohlcv(c: u64) -> domain::Ohlcv {
        let p = domain::Price::from_centi(c).unwrap();
        domain::Ohlcv::try_new(p, p, p, p, domain::Volume(1)).unwrap()
    }

    fn realtime(b: domain::Bucket, c: u64) -> domain::ConfirmedBar {
        domain::ConfirmedBar { bucket: b, ohlcv: ohlcv(c), source: domain::BarSource::Realtime, needs_verify: false }
    }

    #[test]
    fn the_latest_page_takes_seq_current_and_unwritten_bars_from_the_hub() {
        let page = vec![domain::ConfirmedBar::from_kiwoom(m1(8, 58), ohlcv(100)), domain::ConfirmedBar::from_kiwoom(m1(8, 59), ohlcv(200))];
        let kiwoom_current = Some(crate::kiwoom::wire::KiwoomBar { bucket: m1(9, 0), ohlcv: ohlcv(300) });
        let t = |b: &[domain::ConfirmedBar]| b.iter().map(|b| (b.bucket.start(), b.source)).collect::<Vec<_>>();

        let (bars, current, seq) = with_snapshot(page.clone(), kiwoom_current, None);
        assert_eq!((bars.len(), current.map(|c| c.c), seq), (2, Some(3.0), None), "허브가 모르는 키는 키움 값");

        let snap = HubSnapshot { seq: 7, current: Some(domain::CurrentBar::seed(m1(9, 1), ohlcv(500))), recent_confirmed: vec![realtime(m1(8, 59), 1), realtime(m1(9, 0), 400)] };
        let (bars, current, seq) = with_snapshot(page.clone(), kiwoom_current, Some(snap));
        assert_eq!(
            t(&bars),
            [(m1(8, 58).start(), domain::BarSource::Kiwoom), (m1(8, 59).start(), domain::BarSource::Kiwoom), (m1(9, 0).start(), domain::BarSource::Realtime)],
            "캐시에 있는 봉은 그대로, 더 새 확정 봉만 잇는다"
        );
        assert_eq!((current.map(|c| (c.t.0, c.c)), seq), (Some((m1(9, 1).start().unix(), 5.0)), Some(7)));

        let seeding = HubSnapshot { seq: 3, current: None, recent_confirmed: vec![] };
        let (_, current, seq) = with_snapshot(page.clone(), kiwoom_current, Some(seeding));
        assert_eq!((current.map(|c| c.c), seq), (Some(3.0), Some(3)), "시드 중이면 키움의 현재 봉");

        let closed = HubSnapshot { seq: 4, current: None, recent_confirmed: vec![realtime(m1(9, 0), 400)] };
        let (bars, current, _) = with_snapshot(page, kiwoom_current, Some(closed));
        assert_eq!((bars.len(), current), (3, None), "허브가 이미 확정한 구간의 키움 현재 봉은 버린다");
    }

    #[test]
    fn a_bar_the_hub_holds_without_a_traded_value_takes_it_from_the_page() {
        let day = Period::Day.bucket(m1(9, 0).start());
        let bar = |volume: u64| {
            let p = domain::Price::from_centi(30_000).unwrap();
            domain::Ohlcv::try_new(p, p, p, p, domain::Volume(volume)).unwrap()
        };
        let answer = |feed: Feed| {
            let page = crate::bars::BarPage { bars: vec![], current: Some(crate::kiwoom::wire::KiwoomBar { bucket: day, ohlcv: bar(100).with_traded(Some(domain::Won(9_000_000))) }), next_before: None };
            let held = HubSnapshot { seq: 2, current: Some(domain::CurrentBar::seed(day, bar(110))), recent_confirmed: vec![] };
            bars_body(SeriesKey::all(feed, Period::Day), page, Some(held)).current.map(|c| (c.v, c.a))
        };
        assert_eq!(answer(Feed::Index(domain::IndexCode::KOSPI)), Some((110, Some(9_900_000))));
        let stock = Feed::new(Symbol::parse("005930").unwrap(), Some(domain::Venue::Combined)).unwrap();
        assert_eq!(answer(stock), Some((110, Some(9_000_000))));
    }

    #[test]
    fn a_page_that_crossed_a_minute_after_the_snapshot_keeps_its_own_current() {
        let page = vec![domain::ConfirmedBar::from_kiwoom(m1(8, 59), ohlcv(200)), domain::ConfirmedBar::from_kiwoom(m1(9, 0), ohlcv(300))];
        let kiwoom_current = Some(crate::kiwoom::wire::KiwoomBar { bucket: m1(9, 1), ohlcv: ohlcv(400) });
        let snap = HubSnapshot { seq: 7, current: Some(domain::CurrentBar::seed(m1(9, 0), ohlcv(250))), recent_confirmed: vec![] };
        let (bars, current, seq) = with_snapshot(page, kiwoom_current, Some(snap));
        let newest = bars.last().unwrap().bucket.start().unix();
        assert!(current.is_some_and(|c| c.t.0 > newest), "현재 봉은 모든 확정 봉보다 늦다: {current:?}");
        assert_eq!((current.map(|c| (c.t.0, c.c)), seq), (Some((m1(9, 1).start().unix(), 4.0)), Some(7)), "페이지의 09:01 현재 봉, seq는 스냅숏의 것");
    }

    #[tokio::test(start_paused = true)]
    async fn only_the_latest_page_of_a_subscribed_key_has_a_seq() {
        let f = fixture(false, true).await;
        let (_, v) = json(&f.app, "/api/bars?symbol=005930&period=D").await;
        assert_eq!(v["seq"], Value::Null, "구독이 없으면 null");
        let out = crate::market::outbox::Outbox::new();
        let conn = f.hub.connect(out.clone());
        let key = SeriesKey::all(Feed::new(Symbol::parse("005930").unwrap(), None).unwrap(), Period::Day);
        f.hub.subscribe(conn, crate::market::SubId("c0".into()), key);
        tokio::time::sleep(Duration::from_secs(1)).await;
        let (_, v) = json(&f.app, "/api/bars?symbol=005930&period=D").await;
        assert_eq!(v["seq"], json!(0));
        let (_, v) = json(&f.app, "/api/bars?symbol=005930&period=D&before=1793890800").await;
        assert_eq!(v["seq"], Value::Null, "과거 페이지는 null");
    }

    #[tokio::test(start_paused = true)]
    async fn the_current_bar_of_an_index_held_by_the_hub_has_the_traded_value() {
        use crate::market_source::stream::RealTick;
        let f = fixture(false, true).await;
        let index = Symbol::parse("IDX:201").unwrap();
        f.clock.jump(10 * 3600);
        let conn = f.hub.connect(crate::market::outbox::Outbox::new());
        f.hub.subscribe(conn, crate::market::SubId("c0".into()), SeriesKey::all(Feed::new(index, None).unwrap(), Period::Day));
        tokio::time::sleep(Duration::from_secs(1)).await;
        let received_at = f.clock.now();
        let tick = RealTick { symbol: index, hhmmss: received_at.kst_time_of_day(), price: domain::Price::from_centi(30_000).unwrap(), qty: domain::Volume(10), exchange: None, day: None, strength_centi: None, same_time_ratio_centi: None, side: None };
        f.events.send(StreamEvent::Tick { tick, received_at }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let (_, v) = json(&f.app, "/api/bars?symbol=IDX:201&period=D").await;
        assert_eq!((v["seq"].clone(), v["current"]["v"].clone(), v["current"]["a"].clone()), (json!(2), json!(110), json!(9_900_000)), "{v}");
    }

    #[tokio::test(start_paused = true)]
    async fn the_current_bar_of_a_stock_opened_before_the_market_has_the_traded_value_of_its_trades() {
        use crate::market_source::stream::{Exchange, RealTick};
        let f = fixture(false, true).await;
        let symbol = Symbol::parse("005930").unwrap();
        let conn = f.hub.connect(crate::market::outbox::Outbox::new());
        f.hub.subscribe(conn, crate::market::SubId("c0".into()), SeriesKey::all(Feed::new(symbol, Some(domain::Venue::Combined)).unwrap(), Period::Day));
        tokio::time::sleep(Duration::from_secs(1)).await;
        f.clock.jump(10 * 3600);
        for (won, qty) in [(70_000, 3), (71_000, 2)] {
            let received_at = f.clock.now();
            let tick = RealTick { symbol, hhmmss: received_at.kst_time_of_day(), price: domain::Price::from_centi(won * 100).unwrap(), qty: domain::Volume(qty), exchange: Some(Exchange::Krx), day: None, strength_centi: None, same_time_ratio_centi: None, side: None };
            f.events.send(StreamEvent::Tick { tick, received_at }).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let (_, v) = json(&f.app, "/api/bars?symbol=005930&period=D").await;
        assert_eq!((v["current"]["v"].clone(), v["current"]["a"].clone()), (json!(5), json!(352_000)), "{v}");
    }

    type Client = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

    async fn recv_json(ws: &mut Client) -> Value {
        use futures::StreamExt;
        loop {
            if let tokio_tungstenite::tungstenite::Message::Text(t) = tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("5초 안에 온다").unwrap().unwrap() {
                return serde_json::from_str(t.as_str()).unwrap();
            }
        }
    }

    #[tokio::test]
    async fn websocket_says_hello_and_answers_subscribe() {
        use futures::SinkExt;
        use tokio_tungstenite::tungstenite::Message;
        let f = live_fixture(true).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(axum::serve(listener, f.app.clone()).into_future());
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/api/ws")).await.unwrap();
        let hello = recv_json(&mut ws).await;
        assert_eq!((hello["type"].as_str(), hello["protocol"].as_i64()), (Some("hello"), Some(1)), "{hello}");
        assert_eq!(recv_json(&mut ws).await, json!({"type": "vi_snapshot", "states": []}), "hello 바로 뒤에 VI 스냅샷이 온다");
        assert_eq!(recv_json(&mut ws).await["type"], "kiwoom_link", "VI 스냅샷 뒤에 키움 연결 상태가 온다");
        assert_eq!(recv_json(&mut ws).await["type"], "market_source", "키움 연결 상태 뒤에 시세 공급원 상태가 온다");
        for text in [
            "not json",
            r#"{"type":"subscribe","sub":"bad","symbol":"IDX:001","venue":"krx","period":"D"}"#,
            r#"{"type":"subscribe","sub":"c0","symbol":"005930","venue":null,"period":"D"}"#,
        ] {
            ws.send(Message::Text(text.into())).await.unwrap();
        }
        assert_eq!(recv_json(&mut ws).await, json!({"type": "sub_error", "sub": "bad", "code": "bad_request"}), "읽을 수 없는 메시지는 버리고, 지수에 거래소는 bad_request");
        assert_eq!(recv_json(&mut ws).await, json!({"type": "subscribed", "sub": "c0", "seq": 0, "current": null}));
    }

    #[tokio::test(start_paused = true)]
    async fn requests_already_waiting_for_the_symbol_list_end_when_kiwoom_rejects_auth() {
        let dir = tempfile::tempdir().unwrap();
        tokio::time::resume();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        tokio::time::pause();
        let fake = Arc::new(FakeTransport::new(Duration::from_millis(300), |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            status(403, json!({"return_code": 3, "return_msg": "지정단말기 인증에 실패했습니다[8050:지정단말기 인증 실패]"}))
        }));
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(64);
        let screener_store = crate::screener::store::Store::pending_read_only(std::path::PathBuf::new(), 1);
        let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols: symbols.clone(), db, screener_store, stream: (stream, events), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(crate::kiwoom::rest::Access::Open);
        let app = router(state);

        let nxt_layout = two_charts("005930");
        let started = tokio::time::Instant::now();
        let (symbol, bar, layout, list) = tokio::join!(
            json(&app, "/api/symbols/005930"),
            json(&app, "/api/bars?symbol=005930&period=D&before=1794182400"),
            put(&app, "/api/layouts/L2", &nxt_layout),
            crate::symbols::refresh_symbols(&symbols, &rest, crate::kiwoom::rest::Priority::Screen),
        );
        let list = list.unwrap_err();
        let failure = list.failure().expect("키움 판정");
        assert_eq!((failure.category(), failure.detail()), (crate::kiwoom::error::Category::AuthBlocked, Some(crate::kiwoom::error::CodeKey::Rest(8050))));
        for (what, (s, v)) in [("종목", symbol), ("봉", bar), ("NXT 레이아웃", layout)] {
            assert_eq!((s, code(&v)), (StatusCode::BAD_GATEWAY, "kiwoom_auth_failed"), "{what}: {v}");
        }
        assert!(started.elapsed() < Duration::from_secs(2), "8050을 받자마자 끝난다: {:?}", started.elapsed());
    }

    #[test]
    fn parse_bars_query_handles_regular_param_and_normalizes_session() {
        let query = |symbol: &str, venue: Option<&str>, regular: Option<&str>| {
            let mut map = HashMap::from([("symbol".into(), symbol.into()), ("period".into(), "D".into())]);
            if let Some(v) = venue {
                map.insert("venue".into(), v.into());
            }
            if let Some(r) = regular {
                map.insert("regular".into(), r.into());
            }
            parse_bars_query(&map)
        };

        for raw in ["1", "true"] {
            assert_eq!(query("005930", Some("combined"), Some(raw)).unwrap().key.session, BarSession::Regular);
            assert_eq!(query("005930", Some("krx"), Some(raw)).unwrap().key.session, BarSession::Regular);
            assert_eq!(query("005930", Some("nxt"), Some(raw)).unwrap().key.session, BarSession::All);
            assert_eq!(query("IDX:001", None, Some(raw)).unwrap().key.session, BarSession::All);
        }
        for raw in [None, Some("0"), Some("false")] {
            assert_eq!(query("005930", Some("combined"), raw).unwrap().key.session, BarSession::All);
        }
        assert!(query("005930", Some("combined"), Some("yes")).is_err());
    }
}
