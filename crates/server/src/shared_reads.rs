use std::collections::HashMap;

use axum::response::Json;
use domain::KstTime;

use crate::http::ApiFailure;
use crate::market_overview::{
    MarketOverviewCreditCard, MarketOverviewFlowCard, MarketOverviewIndexCard, MarketOverviewSectorsCard, MarketOverviewStreaksCard, MarketOverviewThemesCard, MarketOverviewTurnoverCard, OverviewParams, apply_premarket_index,
    apply_premarket_nxt_turnover, lengthen_flow, lengthen_turnover, live_period_of, phase_at, shared_card, shared_themes,
};
use crate::shared_data::SharedData;
use crate::symbols::Directory;

pub use crate::http::{ApiFailure as ReadFailure, parse_symbol, search_filter, search_in, symbol_in};
pub use crate::rankings::{SharedRanking, find_shared as find_ranking};

pub fn overview_index(shared: &SharedData, directory: Option<&Directory>, query: &HashMap<String, String>, now: KstTime, is_trading_day: bool) -> Result<Json<MarketOverviewIndexCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    let Json(mut card) = shared_card(shared, params.market, "지수 칸", phase_at(now, is_trading_day), |cards| cards.index.as_ref(), |card| &mut card.context)?;
    apply_premarket_index(&mut card, shared, directory, now);
    Ok(Json(card))
}

pub fn overview_sectors(shared: &SharedData, query: &HashMap<String, String>, now: KstTime, is_trading_day: bool) -> Result<Json<MarketOverviewSectorsCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "업종 칸", phase_at(now, is_trading_day), |cards| cards.sectors.as_ref(), |card| &mut card.context)
        .map(|Json(card)| Json(crate::market_overview::filter_sectors_card(card)))
}

pub fn overview_flow(shared: &SharedData, query: &HashMap<String, String>, now: KstTime, is_trading_day: bool) -> Result<Json<MarketOverviewFlowCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    let live_period = live_period_of(params.period);
    let Json(mut card) = shared_card(shared, params.market, "수급 칸", phase_at(now, is_trading_day), |cards| cards.flow.iter().find(|card| card.period == live_period), |card| &mut card.context)?;
    if params.period.reads_ledger() {
        let futures_days = shared.futures_days.current();
        lengthen_flow(&mut card, &shared.flow_days.current().unwrap_or_default(), params.period, futures_days.as_deref().map(Vec::as_slice));
    }
    Ok(Json(card))
}

pub fn overview_turnover(shared: &SharedData, directory: Option<&Directory>, query: &HashMap<String, String>, now: KstTime, is_trading_day: bool) -> Result<Json<MarketOverviewTurnoverCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    let live_period = live_period_of(params.period);
    let Json(mut card) = shared_card(shared, params.market, "거래대금 칸", phase_at(now, is_trading_day), |cards| cards.turnover.iter().find(|card| card.period == live_period), |card| &mut card.context)?;
    if params.period.reads_ledger() {
        lengthen_turnover(&mut card, &shared.flow_days.current().unwrap_or_default(), params.period);
    }
    apply_premarket_nxt_turnover(&mut card, shared, directory, now);
    Ok(Json(card))
}

pub fn overview_credit(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewCreditCard>, ApiFailure> {
    crate::market_overview::shared_credit(shared, query)
}

pub fn overview_streaks(shared: &SharedData, query: &HashMap<String, String>, now: KstTime, is_trading_day: bool) -> Result<Json<MarketOverviewStreaksCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "연속 매매 칸", phase_at(now, is_trading_day), |cards| cards.streaks.as_ref(), |card| &mut card.context)
}

pub fn overview_themes(shared: &SharedData, now: KstTime, is_trading_day: bool, obs_is_trading_day: bool) -> Result<Json<MarketOverviewThemesCard>, ApiFailure> {
    shared_themes(shared, now, is_trading_day, obs_is_trading_day)
}

pub use crate::market_overview::snapshot_store::{MemorySnapshots, SnapshotStore};
pub use crate::market_overview::{MarketOverview, OverviewHost};

pub async fn overview_derived<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<crate::market_overview::MarketOverviewDerivedCard>, ApiFailure> {
    crate::market_overview::derived::derived_card(host, query).await
}

pub async fn overview_pro<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<crate::market_overview::MarketOverviewProCard>, ApiFailure> {
    crate::market_overview::pro::pro_card(host, query).await
}

pub async fn overview_intraday_flow<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<crate::market_overview::MarketOverviewIntradayFlow>, ApiFailure> {
    crate::market_overview::intraday_flow_card(host, query).await
}

pub async fn overview_net_leaders<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<crate::market_overview::MarketNetLeaders>, ApiFailure> {
    crate::market_overview::shared_net_leaders(host, query).await
}

pub async fn overview_featured<H: OverviewHost + ?Sized>(host: &H) -> Result<Json<crate::market_overview::MarketFeatured>, ApiFailure> {
    crate::market_overview::shared_featured(host).await
}

pub fn overview_global_indices(shared: &SharedData) -> Json<crate::market_overview::GlobalIndicesSnapshot> {
    crate::market_overview::shared_global_indices(shared)
}

pub fn overview_us_index_futures(shared: &SharedData) -> Json<crate::market_overview::UsIndexFuturesSnapshot> {
    crate::market_overview::shared_us_index_futures(shared)
}

pub fn not_prepared(message: impl Into<String>) -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::NotPrepared, message)
}

pub fn signed_out() -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::SignedOut, "로그인이 필요합니다")
}

pub fn method_not_allowed() -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::MethodNotAllowed, "지원하지 않는 요청 방식입니다")
}

pub fn too_large(limit: usize) -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::PayloadTooLarge, format!("요청 본문이 {limit}바이트를 넘습니다"))
}

pub fn invalid(message: impl Into<String>) -> ApiFailure {
    ApiFailure::bad_request(message)
}

pub use crate::screener::store::Store as ScreenerStore;
pub use crate::collector::wire::{CollectorCoverage, CollectorDisk};
pub use crate::collector::{AskFailure as CollectorAskFailure, CollectorStatusPage, DaemonJudgment, failure_message as collector_failure_message, read_coverage as read_collector_coverage, read_disk as read_collector_disk, read_status as read_collector_status};

pub async fn search_similar_patterns(pattern: &crate::pattern_run::PatternService, screener: &std::sync::Arc<crate::screener::Screener>, account_key: &str, body: axum::body::Body) -> Result<axum::Json<crate::pattern_run::PatternSimilarResponse>, ApiFailure> {
    let request: crate::pattern_run::PatternSimilarRequest = crate::user_routes::read_json(body, crate::pattern_run::BODY_LIMIT, "유사 패턴 검색 본문").await?;
    let owner = format!("account:{account_key}");
    let generation_source = screener.clone();
    let edition_source = screener.clone();
    let response = pattern
        .search_with(
            request,
            &owner,
            move || generation_source.generation_hint(),
            move || {
                let screener = edition_source.clone();
                async move { screener.current_edition().await }
            },
        )
        .await?;
    Ok(axum::Json(response))
}

pub struct NoBroker;

fn no_broker_failure() -> crate::market_source::SourceError {
    crate::market_source::SourceError::Failed(crate::market_source::SourceFailure::new(crate::api::ApiErrorCode::NotPrepared, crate::api::ApiErrorReason::UnsupportedBySource, "공용 읽기는 증권사를 부르지 않습니다"))
}

fn refused<T: Send + 'static>() -> futures::future::BoxFuture<'static, Result<T, crate::market_source::SourceError>> {
    Box::pin(async { Err(no_broker_failure()) })
}

impl crate::market_source::MarketSource for NoBroker {
    fn features(&self) -> crate::market_source::MarketFeatures {
        crate::market_source::MarketFeatures::NONE
    }

    fn outage(&self) -> Option<crate::market_source::SourceError> {
        Some(no_broker_failure())
    }

    fn list_outage(&self) -> Option<crate::market_source::SourceError> {
        Some(no_broker_failure())
    }

    fn until_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        Box::pin(async { no_broker_failure() })
    }

    fn until_list_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        Box::pin(async { no_broker_failure() })
    }

    fn directory(&self, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Directory, crate::market_source::SourceError>> {
        refused()
    }

    fn fundamentals(&self, _: domain::StockCode, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::StockFundamentals>, crate::market_source::SourceError>> {
        refused()
    }

    fn quotes(&self, _: Vec<(domain::StockCode, domain::Venue)>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<crate::market_source::QuoteRow>, crate::market_source::SourceError>> {
        refused()
    }

    fn day_summary(&self, _: domain::StockCode, _: domain::Venue, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::DaySummary, crate::market_source::SourceError>> {
        refused()
    }

    fn regular_close(&self, _: domain::StockCode, _: domain::KstDate, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::RegularClose>, crate::market_source::SourceError>> {
        refused()
    }

    fn chart_page(&self, _: domain::SeriesKey, _: domain::KstDate, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority, _: crate::market_source::MergeScope) -> futures::future::BoxFuture<'_, Result<crate::market_source::ChartPage, crate::market_source::SourceError>> {
        refused()
    }

    fn order_book(&self, _: domain::StockCode, _: domain::Venue, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::OrderBookSnapshot, crate::market_source::SourceError>> {
        refused()
    }

    fn trades_page(&self, _: domain::StockCode, _: domain::Venue, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::TradePrint>, crate::market_source::SourceError>> {
        refused()
    }

    fn program_trades_page(&self, _: domain::StockCode, _: domain::KstDate, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::ProgramTradePoint>, crate::market_source::SourceError>> {
        refused()
    }
}

pub fn shared_screener(store: ScreenerStore, symbols: std::sync::Arc<crate::symbols::SymbolDirectory>, clock: crate::clock::Clock) -> std::sync::Arc<crate::screener::Screener> {
    let source: std::sync::Arc<dyn crate::market_source::MarketSource> = std::sync::Arc::new(NoBroker);
    let bars = std::sync::Arc::new(crate::bars::BarService::new(source, symbols.clone(), clock.clone()));
    std::sync::Arc::new(crate::screener::Screener::new(store, crate::market_source::KiwoomHandle::absent(), bars, symbols, clock))
}

pub use crate::etf::{EtfBook, EtfHost, routes_for as etf_routes};
pub use crate::symbol_logos::shown_logos;
pub use crate::heatmap_board::board_from as heatmap_board;
pub use crate::heatmap_flow::flow_from as heatmap_flow;
pub use crate::kiwoom_themes::CatalogStore;

pub fn check_strategy_document(id: &str, body: &serde_json::Value) -> Result<(), String> {
    let input: crate::strategies::StrategyInput = serde_json::from_value(body.clone()).map_err(|_| "전략 형식이 맞지 않습니다".to_owned())?;
    crate::strategies::check_strategy(id, &input).map_err(|refusal| refusal.reason())
}

pub fn check_similar_pattern_document(id: &str, body: &serde_json::Value) -> Result<(), String> {
    let input: crate::similar_patterns::SimilarPatternInput = serde_json::from_value(body.clone()).map_err(|_| "유사 패턴 형식이 맞지 않습니다".to_owned())?;
    crate::similar_patterns::check_similar_pattern(id, &input).map_err(|refusal| refusal.reason())
}

pub fn check_heatmap_themes(all: &crate::api::HeatmapThemes) -> Result<(), ApiFailure> {
    Ok(crate::setup_documents::check_heatmap_themes(all)?)
}

pub fn heatmap_source_is_kiwoom(query: &HashMap<String, String>) -> bool {
    query.get("source").map(String::as_str) == Some("kiwoom")
}

pub(crate) const BEFORE_COLLECTED_DAY: &str = "collected-day-before";
const MAX_TODAY_PAGES: usize = 8;
const KRX_OPEN_MINUTE: u16 = 9 * 60;
const NXT_OPEN_MINUTE: u16 = 8 * 60;

pub struct CollectedFirst {
    inner: std::sync::Arc<dyn crate::market_source::MarketSource>,
    shared: std::sync::Arc<SharedData>,
    clock: crate::clock::Clock,
}

impl CollectedFirst {
    pub fn new(inner: std::sync::Arc<dyn crate::market_source::MarketSource>, shared: std::sync::Arc<SharedData>, clock: crate::clock::Clock) -> CollectedFirst {
        CollectedFirst { inner, shared, clock }
    }

    fn snapshot_summary(&self, code: domain::StockCode, venue: domain::Venue) -> Option<crate::market_source::DaySummary> {
        let loaded = self.shared.snapshot(venue).current()?;
        let now = self.clock.now();
        let as_of = loaded.header.as_of;
        let same_day = domain::KstTime::from_unix(as_of).kst_date() == now.kst_date();
        let recent = now.unix().saturating_sub(as_of) <= i64::try_from(self.shared.snapshot_stale_limit().as_secs()).unwrap_or(i64::MAX);
        if !same_day || !(loaded.body.closing || recent) {
            return None;
        }
        let row = loaded.body.stocks.iter().find(|row| row.code == code.as_str())?;
        let positive = |value: u64| (value > 0).then_some(value);
        Some(crate::market_source::DaySummary {
            price_won: positive(row.current_won),
            base_won: positive(row.base_won),
            open_won: positive(row.open_won),
            high_won: positive(row.high_won),
            low_won: positive(row.low_won),
            volume: positive(row.volume),
            trade_value_won: positive(row.traded_million_won).and_then(|million| million.checked_mul(1_000_000)),
            at: row.traded_at.map(domain::KstTime::from_unix),
        })
    }

    fn collected_today(&self, key: domain::SeriesKey, base: domain::KstDate) -> Option<Vec<crate::market_source::PeriodBar>> {
        collected_minutes(&self.shared, self.clock.now(), key, base)
    }

    async fn before_day(&self, key: domain::SeriesKey, base: domain::KstDate, priority: crate::market_source::Priority, scope: crate::market_source::MergeScope) -> Result<crate::market_source::ChartPage, crate::market_source::SourceError> {
        let day_start = domain::KstTime::from_kst_civil(base, domain::TimeOfDay::MIDNIGHT);
        let mut cursor = None;
        for _ in 0..MAX_TODAY_PAGES {
            let mut page = self.inner.chart_page(key, base, cursor, priority, scope).await?;
            page.bars.retain(|bar| bar.bucket.start() < day_start);
            if !page.bars.is_empty() || page.next.is_none() {
                return Ok(page);
            }
            cursor = page.next;
        }
        tracing::warn!(symbol = %key.feed.symbol().as_wire(), period = key.period.as_wire(), "오늘 봉만 담긴 쪽이 이어져 어제 이전 봉에 닿지 못했습니다");
        Ok(crate::market_source::ChartPage { bars: Vec::new(), next: None })
    }
}

pub(crate) fn collected_minutes(shared: &SharedData, now: domain::KstTime, key: domain::SeriesKey, base: domain::KstDate) -> Option<Vec<crate::market_source::PeriodBar>> {
    key.period.minutes()?;
    if base != now.kst_date() {
        return None;
    }
    let (series, open_minute) = match key.feed {
        domain::Feed::Stock(code, venue) => {
            let (minute_venue, open_minute) = match venue {
                domain::Venue::Krx => (crate::shared_data::MinuteVenue::Krx, KRX_OPEN_MINUTE),
                domain::Venue::Nxt => (crate::shared_data::MinuteVenue::Nxt, NXT_OPEN_MINUTE),
                domain::Venue::Combined => (crate::shared_data::MinuteVenue::Combined, KRX_OPEN_MINUTE),
            };
            (crate::shared_data::MinuteSeries { symbol: code.as_str().to_owned(), instrument: crate::shared_data::MinuteInstrument::Stock, venue: Some(minute_venue) }, open_minute)
        }
        domain::Feed::Index(code) => (
            crate::shared_data::MinuteSeries { symbol: code.as_str().to_owned(), instrument: crate::shared_data::MinuteInstrument::Index, venue: None },
            KRX_OPEN_MINUTE,
        ),
    };
    let mut minutes = shared.minutes.bars_unless_busy(base, &series)?;
    let session = domain::BarSession::for_feed(key.feed, key.session.is_regular());
    if session.is_regular() {
        minutes.retain(|bar| session.accepts_minute(bar.minute));
    }
    if minutes.first().is_none_or(|first| first.minute > open_minute) {
        return None;
    }
    let mut rows: Vec<crate::market_source::PeriodBar> = Vec::new();
    for bar in minutes {
        let Some(row) = period_bar_of(&bar, base, key.period) else {
            tracing::warn!(symbol = %bar.symbol, minute = bar.minute, "수집기 분봉 값이 봉 불변식을 어겨 오늘 분봉을 증권사에서 받습니다");
            return None;
        };
        match rows.last_mut().filter(|last| last.bucket == row.bucket) {
            Some(last) => {
                let (a, b) = (last.ohlcv, row.ohlcv);
                last.ohlcv = domain::Ohlcv::try_new(a.open(), a.high().max(b.high()), a.low().min(b.low()), b.close(), domain::Volume(a.volume().0.saturating_add(b.volume().0))).ok()?;
            }
            None => rows.push(row),
        }
    }
    rows.iter().any(|row| row.bucket.is_confirmed_at(now)).then_some(rows)
}

fn period_bar_of(bar: &crate::shared_data::MinuteBar, day: domain::KstDate, period: domain::Period) -> Option<crate::market_source::PeriodBar> {
    let price = |won: f64| (won.is_finite() && won > 0.0).then(|| domain::Price::from_centi((won * 100.0).round() as u64)).flatten();
    let ohlcv = domain::Ohlcv::try_new(price(bar.open)?, price(bar.high)?, price(bar.low)?, price(bar.close)?, domain::Volume(u64::try_from(bar.volume).ok()?)).ok()?;
    let start = domain::TimeOfDay::hms(u32::from(bar.minute / 60), u32::from(bar.minute % 60), 0)?;
    Some(crate::market_source::PeriodBar { bucket: period.trade_bucket(domain::KstTime::from_kst_civil(day, start)), ohlcv })
}

impl crate::market_source::MarketSource for CollectedFirst {
    fn features(&self) -> crate::market_source::MarketFeatures {
        self.inner.features()
    }

    fn outage(&self) -> Option<crate::market_source::SourceError> {
        self.inner.outage()
    }

    fn list_outage(&self) -> Option<crate::market_source::SourceError> {
        self.inner.list_outage()
    }

    fn until_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        self.inner.until_outage()
    }

    fn until_list_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        self.inner.until_list_outage()
    }

    fn directory(&self, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Directory, crate::market_source::SourceError>> {
        self.inner.directory(priority)
    }

    fn fundamentals(&self, code: domain::StockCode, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::StockFundamentals>, crate::market_source::SourceError>> {
        self.inner.fundamentals(code, priority)
    }

    fn quotes(&self, rows: Vec<(domain::StockCode, domain::Venue)>, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<crate::market_source::QuoteRow>, crate::market_source::SourceError>> {
        self.inner.quotes(rows, priority)
    }

    fn day_summary(&self, code: domain::StockCode, venue: domain::Venue, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::DaySummary, crate::market_source::SourceError>> {
        if let Some(summary) = self.snapshot_summary(code, venue) {
            return Box::pin(async move { Ok(summary) });
        }
        self.inner.day_summary(code, venue, priority)
    }

    fn regular_close(&self, code: domain::StockCode, base: domain::KstDate, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::RegularClose>, crate::market_source::SourceError>> {
        self.inner.regular_close(code, base, priority)
    }

    fn chart_page(&self, key: domain::SeriesKey, base: domain::KstDate, cursor: Option<crate::market_source::Cursor>, priority: crate::market_source::Priority, scope: crate::market_source::MergeScope) -> futures::future::BoxFuture<'_, Result<crate::market_source::ChartPage, crate::market_source::SourceError>> {
        match cursor {
            None => match self.collected_today(key, base) {
                Some(bars) => Box::pin(async move { Ok(crate::market_source::ChartPage { bars, next: Some(crate::market_source::Cursor::new(BEFORE_COLLECTED_DAY)) }) }),
                None => self.inner.chart_page(key, base, None, priority, scope),
            },
            Some(cursor) if cursor.as_str() == BEFORE_COLLECTED_DAY => Box::pin(self.before_day(key, base, priority, scope)),
            Some(cursor) => self.inner.chart_page(key, base, Some(cursor), priority, scope),
        }
    }

    fn order_book(&self, code: domain::StockCode, venue: domain::Venue, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::OrderBookSnapshot, crate::market_source::SourceError>> {
        self.inner.order_book(code, venue, priority)
    }

    fn trades_page(&self, code: domain::StockCode, venue: domain::Venue, cursor: Option<crate::market_source::Cursor>, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::TradePrint>, crate::market_source::SourceError>> {
        self.inner.trades_page(code, venue, cursor, priority)
    }

    fn trades_cursor_at(&self, until_sec: u32) -> Option<crate::market_source::Cursor> {
        self.inner.trades_cursor_at(until_sec)
    }

    fn program_trades_page(&self, code: domain::StockCode, today: domain::KstDate, cursor: Option<crate::market_source::Cursor>, priority: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::ProgramTradePoint>, crate::market_source::SourceError>> {
        self.inner.program_trades_page(code, today, cursor, priority)
    }

    fn supports_past_program_trades(&self) -> bool {
        self.inner.supports_past_program_trades()
    }
}

pub use crate::bars::BarService;
pub use crate::backtest_run::{BacktestService, candidates_from as backtest_candidates, from_screen as backtest_from_screen, run_from as backtest_run, trace_from as backtest_trace, verdict_from as backtest_verdict};
pub use crate::backtest_sweep::sweep_from as backtest_sweep;

pub const SHARED_TRADE_PAGES: usize = crate::collected_host::SHARED_SOURCE_PAGES;
pub const SHARED_TRADE_FRESH_SECS: i64 = 5;
pub const MAX_SHARED_TRADE_TAPES: usize = 512;

type TradeTapeKey = (String, crate::intraday_feed::TradesQuery);

pub struct OperatorReads {
    trade_tapes: std::sync::Mutex<HashMap<TradeTapeKey, (domain::KstTime, crate::api::TradeTape)>>,
    source: std::sync::Arc<dyn crate::market_source::MarketSource>,
    themes_from: Option<std::sync::Arc<dyn crate::kiwoom_themes::ThemePages>>,
    news_from: Option<std::sync::Arc<dyn crate::news::NewsPages>>,
    overview: Option<std::sync::Arc<dyn crate::market_source::OverviewSource>>,
    partial_quotes: crate::quotes::PartialQuotes,
    bars: std::sync::Arc<BarService>,
    quotes: crate::heatmap_board::QuoteCache,
    themes: crate::kiwoom_themes::ThemeCache,
    news: crate::news::NewsCache,
    shared: std::sync::Arc<SharedData>,
    symbols: std::sync::Arc<crate::symbols::SymbolDirectory>,
    clock: crate::clock::Clock,
    saved: Option<crate::saved_bars::SavedBars>,
}

use crate::kiwoom::rest::KiwoomRest;

pub struct MarketReads {
    operator: OperatorReads,
}

pub enum OperatorMarket {
    Kiwoom(KiwoomRest),
    Source(std::sync::Arc<dyn crate::market_source::MarketSource>),
    Sources {
        market: std::sync::Arc<dyn crate::market_source::MarketSource>,
        overview: std::sync::Arc<dyn crate::market_source::OverviewSource>,
        themes: Option<std::sync::Arc<dyn crate::kiwoom_themes::ThemePages>>,
        news: Option<std::sync::Arc<dyn crate::news::NewsPages>>,
    },
    SnapshotOnly,
}

impl MarketReads {
    pub fn new(market: OperatorMarket, shared: std::sync::Arc<SharedData>, symbols: std::sync::Arc<crate::symbols::SymbolDirectory>, clock: crate::clock::Clock, latest_reuse: std::time::Duration) -> MarketReads {
        let partial_quotes = match market {
            OperatorMarket::SnapshotOnly => crate::quotes::PartialQuotes::SnapshotOnly,
            _ => crate::quotes::PartialQuotes::WhenAnyFound,
        };
        struct ResolvedMarket {
            source: std::sync::Arc<dyn crate::market_source::MarketSource>,
            themes: Option<std::sync::Arc<dyn crate::kiwoom_themes::ThemePages>>,
            news: Option<std::sync::Arc<dyn crate::news::NewsPages>>,
            overview: Option<std::sync::Arc<dyn crate::market_source::OverviewSource>>,
        }
        let resolved = match market {
            OperatorMarket::Kiwoom(rest) => {
                let overview: std::sync::Arc<dyn crate::market_source::OverviewSource> = std::sync::Arc::new(crate::market_overview::KiwoomOverview::new(crate::market_source::KiwoomHandle::connected(rest.clone())));
                let rest_arc = std::sync::Arc::new(rest.clone());
                ResolvedMarket { source: rest.into(), themes: Some(rest_arc.clone()), news: Some(rest_arc), overview: Some(overview) }
            }
            OperatorMarket::Source(source) => ResolvedMarket { source, themes: None, news: None, overview: None },
            OperatorMarket::Sources { market, overview, themes, news } => ResolvedMarket { source: market, themes, news, overview: Some(overview) },
            OperatorMarket::SnapshotOnly => ResolvedMarket { source: std::sync::Arc::new(NoBroker), themes: None, news: None, overview: None },
        };
        let collected_first: std::sync::Arc<dyn crate::market_source::MarketSource> = std::sync::Arc::new(CollectedFirst::new(resolved.source.clone(), shared.clone(), clock.clone()));
        let bars = std::sync::Arc::new(BarService::new(collected_first, symbols.clone(), clock.clone()).reusing_latest_for(latest_reuse));
        let quotes = crate::heatmap_board::QuoteCache::with_generation(crate::market_source::SourceGeneration::default());
        MarketReads {
            operator: OperatorReads {
                trade_tapes: std::sync::Mutex::new(HashMap::new()),
                source: resolved.source,
                themes_from: resolved.themes,
                news_from: resolved.news,
                overview: resolved.overview,
                partial_quotes,
                bars,
                quotes,
                themes: crate::kiwoom_themes::ThemeCache::default(),
                news: crate::news::NewsCache::default(),
                shared,
                symbols,
                clock,
                saved: None,
            },
        }
    }

    pub fn answering_saved_bars(mut self, screener: Option<std::sync::Arc<crate::screener::Screener>>) -> MarketReads {
        let saved = crate::saved_bars::SavedBars::new(screener, self.operator.shared.clone(), self.operator.clock.clone());
        self.operator.saved = Some(saved);
        self
    }

    pub async fn quotes(&self, query: &HashMap<String, String>) -> Result<Vec<crate::api::Quote>, ApiFailure> {
        self.operator.quotes(query).await
    }

    pub fn bars(&self) -> std::sync::Arc<BarService> {
        self.operator.bars.clone()
    }

    fn operator_source(&self) -> std::sync::Arc<dyn crate::market_source::MarketSource> {
        self.operator.source.clone()
    }

    fn operator_overview(&self) -> Option<std::sync::Arc<dyn crate::market_source::OverviewSource>> {
        self.operator.overview.clone()
    }

    pub async fn shown<'a, T, F>(&'a self, read: impl FnOnce(&'a OperatorReads) -> F) -> Result<Json<T>, crate::http::SharedFailure>
    where
        F: std::future::Future<Output = Result<T, ApiFailure>>,
    {
        read(&self.operator).await.map(Json).map_err(|failure| failure.for_shared_users(self.operator.clock.now()))
    }
}

impl OperatorReads {
    fn reads(&self) -> crate::http::SourceReads<'_> {
        crate::http::SourceReads { source: self.source.as_ref(), symbols: &self.symbols, clock: &self.clock, directory_rule: crate::http::DirectoryRule::CollectedListingOnly }
    }

    pub async fn bars_page(&self, query: &HashMap<String, String>) -> Result<crate::api::BarsPage, ApiFailure> {
        let q = crate::http::parse_bars_query(query)?;
        match self.bars.page(q.key, q.before, q.limit).await.map_err(|e| crate::http::Lookup::Bars.failure(e, self.clock.now())) {
            Ok(page) => Ok(crate::http::bars_body(q.key, page, None)),
            Err(failure) => crate::saved_bars::or_saved(self.saved.as_ref(), q.key, q.before, q.limit, failure).await,
        }
    }

    pub async fn jump_bars_page(&self, query: &HashMap<String, String>) -> Result<crate::api::JumpBarsPage, ApiFailure> {
        crate::http::jump_bars_from(&self.bars, &self.clock, query).await.map(|Json(page)| page)
    }

    pub async fn quotes(&self, query: &HashMap<String, String>) -> Result<Vec<crate::api::Quote>, ApiFailure> {
        let book = crate::quotes::QuoteBook { shared: &self.shared, bars: &self.bars, cache: &self.quotes, partial: self.partial_quotes };
        crate::http::quotes_from(&self.reads(), &book, query).await
    }

    pub async fn day_summary(&self, code: &str, query: &HashMap<String, String>) -> Result<crate::api::SymbolDaySummary, ApiFailure> {
        let collected_first = crate::http::SourceReads { source: self.bars.source().as_ref(), ..self.reads() };
        crate::http::day_summary_from(&collected_first, code, query).await
    }

    pub async fn krx_close(&self, code: &str) -> Result<crate::api::SymbolKrxClose, ApiFailure> {
        crate::http::krx_close_from(&self.reads(), code).await
    }

    pub async fn fundamentals(&self, code: &str) -> Result<crate::api::Fundamentals, ApiFailure> {
        crate::http::fundamentals_from(&self.reads(), code).await
    }

    pub async fn order_book(&self, code: &str, query: &HashMap<String, String>) -> Result<crate::api::OrderBook, ApiFailure> {
        crate::intraday_feed::order_book_from(&self.reads(), code, query).await
    }

    pub async fn trades(&self, code: &str, query: &HashMap<String, String>) -> Result<crate::api::TradeTape, ApiFailure> {
        let mut parsed = crate::intraday_feed::parse_trades_query(query)?;
        parsed.pages = parsed.pages.min(SHARED_TRADE_PAGES);
        let key = (code.to_owned(), parsed);
        let now = self.clock.now();
        let fresh = |at: domain::KstTime| now.unix() - at.unix() < SHARED_TRADE_FRESH_SECS;
        if let Some((_, tape)) = self.trade_tapes.lock().unwrap_or_else(|e| e.into_inner()).get(&key).filter(|(at, _)| fresh(*at)) {
            return Ok(tape.clone());
        }
        let tape = crate::intraday_feed::trades_with(&self.reads(), code, parsed).await?;
        let mut tapes = self.trade_tapes.lock().unwrap_or_else(|e| e.into_inner());
        tapes.retain(|_, (at, _)| fresh(*at));
        if tapes.len() < MAX_SHARED_TRADE_TAPES {
            tapes.insert(key, (now, tape.clone()));
        }
        Ok(tape)
    }

    pub async fn theme_list(&self, query: &HashMap<String, String>) -> Result<crate::kiwoom_themes::KiwoomThemeList, ApiFailure> {
        let pages = self.themes_from.as_ref().ok_or_else(|| not_prepared("키움 테마는 운영자 키움 키가 있어야 받습니다"))?;
        pages.list(&self.themes, self.clock.now(), crate::kiwoom_themes::parse_list_query(query)?).await
    }

    pub async fn theme_members(&self, code: &str, query: &HashMap<String, String>) -> Result<crate::kiwoom_themes::KiwoomThemeMembers, ApiFailure> {
        let members = crate::kiwoom_themes::parse_members_query(code, query)?;
        let pages = self.themes_from.as_ref().ok_or_else(|| not_prepared("키움 테마는 운영자 키움 키가 있어야 받습니다"))?;
        let listed = pages.list(&self.themes, self.clock.now(), members.list()).await?;
        if !listed.themes.iter().any(|theme| theme.code == members.code()) {
            return Err(ApiFailure::new(crate::api::ApiErrorCode::NotFound, format!("지금 테마 목록에 없는 테마입니다: {code}")));
        }
        pages.members(&self.themes, self.clock.now(), &members).await
    }

    pub async fn news_list(&self, query: &HashMap<String, String>) -> Result<crate::api::NewsPage, ApiFailure> {
        let parsed = crate::news::parse_list_query(query)?;
        let pages = self.news_from.as_ref().ok_or_else(|| not_prepared("뉴스는 운영자 키움 키가 있어야 받습니다"))?;
        pages.list(&self.news, &self.clock, parsed).await
    }

    pub async fn news_article(&self, query: &HashMap<String, String>) -> Result<crate::api::NewsArticle, ApiFailure> {
        let parsed = crate::news::parse_article_query(query)?;
        let pages = self.news_from.as_ref().ok_or_else(|| not_prepared("뉴스는 운영자 키움 키가 있어야 받습니다"))?;
        pages.article(&self.news, &self.clock, parsed).await
    }
}

use crate::shared_data::CollectorPaths;

pub struct CollectedReads {
    clock: crate::clock::Clock,
    symbols: std::sync::Arc<crate::symbols::SymbolDirectory>,
    shared: std::sync::Arc<SharedData>,
    paths: CollectorPaths,
    collected: std::sync::Arc<crate::collected::Collected>,
    book_replay: std::sync::Arc<crate::book_replay::BookReplay>,
    fresh_walls: std::sync::Arc<crate::fresh_walls::FreshWallService>,
    micro_events: std::sync::Arc<crate::micro_events::MicroEventService>,
    move_reasons: std::sync::Arc<crate::move_reasons::MoveReasonCache>,
    premarket: std::sync::Arc<crate::premarket::PreMarketService>,
    source: std::sync::Arc<dyn crate::market_source::MarketSource>,
    overview: Option<std::sync::Arc<dyn crate::market_source::OverviewSource>>,
    program_trades: crate::intraday_feed::ProgramTradeCache,
    daily_program: crate::micro_series::DailyProgramCache,
    investor_days: crate::investor_days::InvestorDayCache,
    screener: Option<std::sync::Arc<crate::screener::Screener>>,
}

impl CollectedReads {
    pub fn new(paths: CollectorPaths, market: Option<&MarketReads>, shared: std::sync::Arc<SharedData>, symbols: std::sync::Arc<crate::symbols::SymbolDirectory>, screener: Option<std::sync::Arc<crate::screener::Screener>>, clock: crate::clock::Clock) -> CollectedReads {
        let store = crate::collected_store::CollectedStore::new();
        let collected = crate::collected::Collected::new(store.clone());
        let generation = crate::market_source::SourceGeneration::default();
        CollectedReads {
            premarket: crate::premarket::PreMarketService::new(collected.clone()),
            book_replay: crate::book_replay::BookReplay::new(store.clone()),
            fresh_walls: crate::fresh_walls::FreshWallService::new(store.clone()),
            micro_events: crate::micro_events::MicroEventService::new(store),
            move_reasons: std::sync::Arc::new(crate::move_reasons::MoveReasonCache::default()),
            collected,
            source: market.map_or_else(|| std::sync::Arc::new(NoBroker) as std::sync::Arc<dyn crate::market_source::MarketSource>, MarketReads::operator_source),
            overview: market.and_then(MarketReads::operator_overview),
            program_trades: crate::intraday_feed::ProgramTradeCache::with_generation(generation.clone()),
            daily_program: crate::micro_series::DailyProgramCache::with_generation(generation.clone()),
            investor_days: crate::investor_days::InvestorDayCache::with_generation(generation),
            clock,
            symbols,
            shared,
            paths,
            screener,
        }
    }

    pub fn new_quote_cache(&self) -> crate::quote_minutes::QuoteCache {
        crate::quote_minutes::QuoteCache::with_store(self.collected.store().clone())
    }

    pub fn routes(&self) -> axum::Router<std::sync::Arc<CollectedReads>> {
        let routes = self.file_routes().merge(crate::micro_series::routes_for()).merge(crate::intraday_feed::routes_for());
        match self.overview {
            Some(_) => routes.merge(crate::investors::routes_for()),
            None => routes,
        }
    }

    fn file_routes(&self) -> axum::Router<std::sync::Arc<CollectedReads>> {
        axum::Router::new()
            .merge(crate::brokers::routes_for())
            .merge(crate::after_hours::routes_for())
            .merge(crate::move_reasons::routes_for())
            .merge(crate::book_replay::routes_for())
            .merge(crate::micro_events::routes_for())
            .merge(crate::fresh_walls::routes_for())
            .merge(crate::premarket::routes_for())
            .merge(crate::expected_history::routes_for())
    }

    pub async fn backtest_vi(&self, query: &HashMap<String, String>) -> Result<Json<crate::backtest_vi::BacktestVi>, crate::http::SharedFailure> {
        crate::backtest_vi::vi_from(&self.collected, self.paths.clone(), self.clock.now(), query).await.map_err(|failure| failure.for_shared_users(self.clock.now()))
    }

    pub fn routes_beside_the_query_pool(&self) -> crate::micro_series::SplitRoutes<CollectedReads> {
        let split = crate::micro_series::routes_split_for();
        crate::micro_series::SplitRoutes { others: self.file_routes().merge(split.others), program_series: split.program_series }
    }
}

impl crate::collected_host::CollectedHost for CollectedReads {
    type Failure = crate::http::SharedFailure;

    fn fail(&self, failure: ApiFailure) -> crate::http::SharedFailure {
        failure.for_shared_users(self.clock.now())
    }

    fn clock(&self) -> &crate::clock::Clock {
        &self.clock
    }

    fn collector_paths(&self) -> CollectorPaths {
        self.paths.clone()
    }

    fn services(&self) -> crate::collected_host::CollectedServices<'_> {
        crate::collected_host::CollectedServices {
            collected: &self.collected,
            book_replay: &self.book_replay,
            shared_data: &self.shared,
            fresh_walls: &self.fresh_walls,
            micro_events: &self.micro_events,
            move_reasons: &self.move_reasons,
            premarket: &self.premarket,
            program_trades: &self.program_trades,
            daily_program: &self.daily_program,
            investor_days: &self.investor_days,
        }
    }

    fn listing(&self) -> Option<std::sync::Arc<Directory>> {
        self.symbols.updates().borrow().clone()
    }

    fn source_reads(&self) -> crate::http::SourceReads<'_> {
        crate::http::SourceReads { source: self.source.as_ref(), symbols: &self.symbols, clock: &self.clock, directory_rule: crate::http::DirectoryRule::CollectedListingOnly }
    }

    fn source_budget(&self) -> crate::collected_host::SourceBudget {
        crate::collected_host::SourceBudget::Shared
    }

    fn overview_source(&self) -> Option<crate::market_source::route::Picked<dyn crate::market_source::OverviewSource>> {
        self.overview.clone().map(|source| crate::market_source::route::Picked { broker: crate::api::Broker::Kiwoom, source })
    }

    fn screener(&self) -> Option<&crate::screener::Screener> {
        self.screener.as_deref()
    }
}

pub fn operator_kiwoom(app_key: String, app_secret: String, clock: crate::clock::Clock) -> Result<KiwoomRest, String> {
    let transport = crate::kiwoom::transport::ReqwestTransport::new(crate::config::KIWOOM_BASE_URL.to_owned()).map_err(|error| format!("키움 HTTP 클라이언트를 만들지 못했습니다: {error}"))?;
    let auth = crate::kiwoom::auth::KiwoomAuth::new(crate::config::Secret::new(app_key), crate::config::Secret::new(app_secret), None);
    Ok(KiwoomRest::new(std::sync::Arc::new(transport), auth, clock))
}

pub const DAILY_RESET_AT: domain::TimeOfDay = crate::app::DAILY_RESET_AT;

pub async fn keep_bars_fresh(bars: std::sync::Arc<BarService>, clock: crate::clock::Clock) {
    let mut evict = tokio::time::interval(std::time::Duration::from_secs(60));
    evict.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut reset_at = crate::clock::next_daily(clock.now(), DAILY_RESET_AT);
    loop {
        tokio::select! {
            _ = evict.tick() => bars.evict_idle(&std::collections::HashSet::new()),
            _ = clock.sleep_until(reset_at) => {
                bars.clear_all();
                reset_at = crate::clock::next_daily(clock.now(), DAILY_RESET_AT);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use domain::{Feed, IndexCode, KstDate, Period, SeriesKey};

    use super::*;
    use crate::bars::BarError;
    use crate::kiwoom::api::{IndexDailyChart, IndexMinuteChart};
    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::wire::{ChartRows, IndexDailyChartResponse, IndexMinuteChartResponse, parse_chart};
    use crate::market_source::MarketSource;
    use crate::symbols::SymbolDirectory;

    fn fixture(name: &str) -> String {
        let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
    }

    #[tokio::test]
    async fn kospi200_bar_service_check_accepts_known_and_rejects_unknown() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| unreachable!()));
        let clock = crate::clock::Clock::fake(crate::clock::kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let auth = crate::kiwoom::auth::KiwoomAuth::new(crate::config::Secret::new("k".into()), crate::config::Secret::new("s".into()), None);
        let source: Arc<dyn MarketSource> = KiwoomRest::new(Arc::new(fake), auth, clock.clone()).into();
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(Vec::new()));
        let bars = BarService::new(source, symbols, clock);
        assert_eq!(bars.check(SeriesKey::all(Feed::Index(IndexCode::KOSPI200), Period::M1)).await, Ok(()));
        assert_eq!(bars.check(SeriesKey::all(Feed::Index(IndexCode::KOSPI200), Period::Day)).await, Ok(()));
        let unknown = IndexCode::parse("999").unwrap();
        assert_eq!(bars.check(SeriesKey::all(Feed::Index(unknown), Period::M1)).await, Err(BarError::UnknownSymbol));
        assert_eq!(bars.check(SeriesKey::all(Feed::Index(unknown), Period::Day)).await, Err(BarError::UnknownSymbol));
    }

    #[test]
    fn kospi200_chart_requests_serialize_expected_payloads() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        assert_eq!(
            serde_json::to_value(IndexMinuteChart::new(IndexCode::KOSPI200, Period::M1, day).unwrap()).unwrap(),
            serde_json::json!({"inds_cd": "201", "tic_scope": "1", "base_dt": "20261109"}),
        );
        assert_eq!(
            serde_json::to_value(IndexDailyChart::new(IndexCode::KOSPI200, day)).unwrap(),
            serde_json::json!({"inds_cd": "201", "base_dt": "20261109"}),
        );
    }

    #[test]
    fn kospi200_chart_fixtures_parse_into_ascending_rows() {
        let minute_body: IndexMinuteChartResponse = serde_json::from_str(&fixture("ka20005_201_1")).unwrap();
        let ChartRows::Rows(minute_bars) = parse_chart(minute_body, Period::M1).unwrap() else {
            panic!("ka20005_201_1 parsed as UnknownSymbol");
        };
        assert!(!minute_bars.is_empty());
        assert!(minute_bars.windows(2).all(|w| w[0].bucket.start() < w[1].bucket.start()));

        let daily_body: IndexDailyChartResponse = serde_json::from_str(&fixture("ka20006_201")).unwrap();
        let ChartRows::Rows(daily_bars) = parse_chart(daily_body, Period::Day).unwrap() else {
            panic!("ka20006_201 parsed as UnknownSymbol");
        };
        assert!(!daily_bars.is_empty());
        assert!(daily_bars.windows(2).all(|w| w[0].bucket.start() < w[1].bucket.start()));
    }

    #[test]
    fn collected_minutes_filters_regular_hours_and_requires_open_minute() {
        use crate::shared_data::{DataKind, FeedWriter, Header, MinuteBar, MinuteInstrument, MinuteVenue, minute_path};
        use domain::{BarSession, StockCode, Venue};

        let day = KstDate::new(2026, 11, 9).unwrap();
        let now = crate::clock::kst(day, 16, 5, 0);
        let code = StockCode::parse("005930").unwrap();
        let make_bar = |symbol: &str, minute: u16, close: f64, volume: i64| MinuteBar {
            symbol: symbol.to_owned(),
            instrument: MinuteInstrument::Stock,
            venue: Some(MinuteVenue::Combined),
            minute,
            open: close,
            high: close,
            low: close,
            close,
            volume,
            value: (close as i64) * volume,
            trades: 1,
            first_sec: u32::from(minute) * 60,
            last_sec: u32::from(minute) * 60,
        };

        let dir = tempfile::tempdir().unwrap();
        let header = Header::new(DataKind::Minute, day, 1, 1, Vec::new());
        let mut writer = FeedWriter::open_at(&minute_path(dir.path(), &day.yyyymmdd(), "k1"), header).unwrap();
        let bars = [
            make_bar("005930", 8 * 60 + 30, 69_000.0, 5),
            make_bar("005930", 9 * 60, 70_000.0, 10),
            make_bar("005930", 15 * 60, 71_000.0, 20),
            make_bar("005930", 15 * 60 + 30, 72_000.0, 30),
            make_bar("005930", 15 * 60 + 35, 75_000.0, 40),
            make_bar("000660", 8 * 60 + 30, 200_000.0, 5),
            make_bar("000660", 9 * 60 + 1, 201_000.0, 10),
        ];
        for bar in &bars {
            writer.append(bar).unwrap();
        }
        drop(writer);

        let shared = SharedData::new();
        shared.enable(dir.path().to_owned());
        shared.minutes.poll(dir.path());

        let reg_key = SeriesKey::new(Feed::Stock(code, Venue::Combined), Period::M60, BarSession::Regular);
        let reg_rows = collected_minutes(&shared, now, reg_key, day).unwrap();
        assert_eq!(reg_rows.len(), 2);
        assert_eq!(reg_rows[0].bucket.start(), crate::clock::kst(day, 9, 0, 0));
        assert_eq!(reg_rows[1].bucket.start(), crate::clock::kst(day, 15, 0, 0));
        assert_eq!(reg_rows[1].ohlcv.close().centi(), 7_200_000);
        assert_eq!(reg_rows[1].ohlcv.volume(), domain::Volume(50));

        let all_key = SeriesKey::all(Feed::Stock(code, Venue::Combined), Period::M60);
        let all_rows = collected_minutes(&shared, now, all_key, day).unwrap();
        let last = all_rows.last().unwrap();
        assert_eq!(last.ohlcv.close().centi(), 7_500_000);
        assert_eq!(last.ohlcv.volume(), domain::Volume(90));

        let missing_open = SeriesKey::new(Feed::Stock(StockCode::parse("000660").unwrap(), Venue::Combined), Period::M1, BarSession::Regular);
        assert!(collected_minutes(&shared, now, missing_open, day).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn collected_first_rollup_keeps_today_morning_bar_and_cached_history() {
        use crate::kiwoom::rest::testing::{ApiId, ok, token};
        use crate::shared_data::{DataKind, FeedWriter, Header, MinuteBar, MinuteInstrument, MinuteVenue, minute_path};
        use domain::{BarSession, Market, StockCode, Symbol, SymbolInfo, SymbolKind, Venue};

        let day = KstDate::new(2026, 11, 9).unwrap();
        let prev_day = KstDate::new(2026, 11, 6).unwrap();
        let now = crate::clock::kst(day, 12, 30, 0);
        let code = StockCode::parse("005930").unwrap();
        let make_bar = |venue: MinuteVenue, minute: u16, o: f64, h: f64, l: f64, c: f64, volume: i64| MinuteBar {
            symbol: "005930".to_owned(),
            instrument: MinuteInstrument::Stock,
            venue: Some(venue),
            minute,
            open: o,
            high: h,
            low: l,
            close: c,
            volume,
            value: (c as i64) * volume,
            trades: 1,
            first_sec: u32::from(minute) * 60,
            last_sec: u32::from(minute) * 60,
        };

        let dir = tempfile::tempdir().unwrap();
        let header = Header::new(DataKind::Minute, day, 1, 1, Vec::new());
        let mut writer = FeedWriter::open_at(&minute_path(dir.path(), &day.yyyymmdd(), "k1"), header).unwrap();
        for venue in [MinuteVenue::Krx, MinuteVenue::Combined] {
            for bar in [
                make_bar(venue, 9 * 60, 340.0, 390.0, 320.0, 370.0, 20),
                make_bar(venue, 10 * 60, 380.0, 450.0, 360.0, 420.0, 30),
                make_bar(venue, 11 * 60, 420.0, 480.0, 410.0, 470.0, 40),
                make_bar(venue, 12 * 60, 500.0, 560.0, 490.0, 540.0, 50),
            ] {
                writer.append(&bar).unwrap();
            }
        }
        drop(writer);

        let shared = SharedData::new();
        shared.enable(dir.path().to_owned());
        shared.minutes.poll(dir.path());

        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            let api = s.api_id.market().unwrap();
            let field = match api {
                ApiId::Ka10080 => "stk_min_pole_chart_qry",
                ApiId::Ka11080 => "result_list",
                other => panic!("unexpected api {other:?}"),
            };
            let rows = vec![
                serde_json::json!({"cntr_tm": "20261109120000", "open_pric": "500", "high_pric": "560", "low_pric": "490", "cur_prc": "540", "trde_qty": "50"}),
                serde_json::json!({"cntr_tm": "20261109110000", "open_pric": "420", "high_pric": "480", "low_pric": "410", "cur_prc": "470", "trde_qty": "40"}),
                serde_json::json!({"cntr_tm": "20261109100000", "open_pric": "380", "high_pric": "450", "low_pric": "360", "cur_prc": "420", "trde_qty": "30"}),
                serde_json::json!({"cntr_tm": "20261109090000", "open_pric": "340", "high_pric": "390", "low_pric": "320", "cur_prc": "370", "trde_qty": "20"}),
                serde_json::json!({"cntr_tm": "20261106150000", "open_pric": "260", "high_pric": "280", "low_pric": "240", "cur_prc": "270", "trde_qty": "8"}),
                serde_json::json!({"cntr_tm": "20261106140000", "open_pric": "220", "high_pric": "270", "low_pric": "210", "cur_prc": "250", "trde_qty": "7"}),
            ];
            ok(serde_json::json!({field: rows, "return_code": 0}), None)
        }));
        let clock = crate::clock::Clock::fake(now);
        let rest: Arc<dyn MarketSource> = KiwoomRest::new(
            Arc::new(fake.clone()),
            crate::kiwoom::auth::KiwoomAuth::new(crate::config::Secret::new("k".into()), crate::config::Secret::new("s".into()), None),
            clock.clone(),
        )
        .into();
        let collected: Arc<dyn MarketSource> = Arc::new(CollectedFirst::new(rest, shared, clock.clone()));
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo {
            symbol: Symbol::Stock(code),
            name: "삼성전자".into(),
            kind: SymbolKind::Common,
            market: Market::Kospi,
            nxt_enabled: true,
        }]));
        let bars = BarService::new(collected, symbols, clock);

        for (venue, session) in [(Venue::Krx, BarSession::All), (Venue::Combined, BarSession::Regular)] {
            for (period, expected_starts, expected_morning) in [
                (
                    Period::M120,
                    vec![
                        crate::clock::kst(prev_day, 14, 0, 0),
                        crate::clock::kst(day, 8, 0, 0),
                        crate::clock::kst(day, 10, 0, 0),
                    ],
                    [34_000, 39_000, 32_000, 37_000, 20],
                ),
                (
                    Period::M240,
                    vec![
                        crate::clock::kst(prev_day, 12, 0, 0),
                        crate::clock::kst(day, 8, 0, 0),
                    ],
                    [34_000, 48_000, 32_000, 47_000, 90],
                ),
            ] {
                let key = SeriesKey::new(Feed::Stock(code, venue), period, session);
                let first = bars.page(key, None, 10).await.unwrap();
                assert_eq!(first.bars.iter().map(|b| b.bucket.start()).collect::<Vec<_>>(), expected_starts);
                assert_eq!(first.current.unwrap().bucket.start(), crate::clock::kst(day, 12, 0, 0));

                let calls_after_first = fake.market_sent().len();
                let refreshed = bars.page(key, None, 10).await.unwrap();
                assert_eq!(refreshed.bars, first.bars);
                assert_eq!(refreshed.current, first.current);
                assert_eq!(fake.market_sent().len(), calls_after_first);

                let morning_bucket = period.bucket(crate::clock::kst(day, 8, 0, 0));
                let verified = bars.verify_confirmed(key, morning_bucket).await.unwrap().expect("today 08:00 bar verified");
                assert_eq!(
                    [
                        verified.ohlcv.open().centi(),
                        verified.ohlcv.high().centi(),
                        verified.ohlcv.low().centi(),
                        verified.ohlcv.close().centi(),
                        verified.ohlcv.volume().0,
                    ],
                    expected_morning,
                );
                assert_eq!(fake.market_sent().len(), calls_after_first);
            }
        }
    }
}
