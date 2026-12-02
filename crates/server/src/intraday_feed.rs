use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue, Weekday};
use serde::{Deserialize, Serialize};

use crate::api;
use crate::bars::BarError;
use crate::collected::TradeWindowQuery;
use crate::collected::kind::CollectedProgramRow;
use crate::collected::CollectedHost;
use crate::http::{ApiFailure, AppState, Lookup, SourceReads, venue_param};
use crate::market_source::{Cursor, GenerationScoped, GenerationTicket, MarketFeature, MarketSource, Priority, SourceError, SourceGeneration};
use crate::quotes::{effective_book_venue, effective_venue};

pub const DEFAULT_TRADE_LIMIT: usize = 200;
pub const DEFAULT_OLDER_TRADE_LIMIT: usize = 300;
pub const MAX_TRADE_LIMIT: usize = 500;
pub const DEFAULT_PROGRAM_LIMIT: usize = 300;
pub const DEFAULT_PROGRAM_MAX_PAGES: usize = 3;
pub const PROGRAM_CACHE_TTL_SECS: i64 = 15;
const MAX_PAGES: usize = 30;
const MAX_OLDER_API_PAGES: usize = MAX_PAGES;
const MAX_BOUNDARY_SECOND_ROWS: usize = 2_000;
const MAX_OLDER_CURSOR_LEN: usize = 4_096;
const MAX_PAST_PROGRAM_DAYS: usize = 5;
const MAX_SECOND_OF_DAY: u32 = 86_399;

#[derive(Clone)]
struct CachedProgramTrades {
    date: KstDate,
    fetched_at: KstTime,
    points: Vec<api::ProgramTradePoint>,
    skipped_rows: u32,
    truncated: bool,
}

impl CachedProgramTrades {
    fn is_fresh(&self, today: KstDate, now: KstTime) -> bool {
        self.date == today && now.unix() >= self.fetched_at.unix() && now.unix() - self.fetched_at.unix() < PROGRAM_CACHE_TTL_SECS
    }
}

#[derive(Clone, Copy)]
struct CacheTicket {
    generation: GenerationTicket,
    epoch: u64,
}

pub struct ProgramTradeCache {
    entries: GenerationScoped<HashMap<StockCode, CachedProgramTrades>>,
    epoch: AtomicU64,
}

impl ProgramTradeCache {
    pub fn with_generation(generation: SourceGeneration) -> Self {
        Self { entries: GenerationScoped::new(generation), epoch: AtomicU64::new(0) }
    }

    pub fn clear(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        self.entries.read(HashMap::clear);
    }

    fn ticket(&self) -> CacheTicket {
        CacheTicket { generation: self.entries.ticket(), epoch: self.epoch.load(Ordering::SeqCst) }
    }

    fn get(&self, stock: StockCode, today: KstDate, now: KstTime) -> Option<CachedProgramTrades> {
        self.entries.read(|entries| {
            let entry = entries.get(&stock)?;
            entry.is_fresh(today, now).then(|| entry.clone())
        })
    }

    fn insert(&self, started: CacheTicket, stock: StockCode, entry: CachedProgramTrades, now: KstTime) {
        let today = now.kst_date();
        self.entries.keep(started.generation, |entries| {
            if self.epoch.load(Ordering::SeqCst) != started.epoch {
                return;
            }
            entries.retain(|_, existing| existing.is_fresh(today, now));
            if !entry.is_fresh(today, now) {
                return;
            }
            if entries.get(&stock).is_some_and(|existing| existing.fetched_at.unix() > entry.fetched_at.unix()) {
                return;
            }
            entries.insert(stock, entry);
        });
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/symbols/{code}/order-book", get(order_book))
        .route("/api/symbols/{code}/trades", get(trades))
        .merge(routes_for())
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/trades/older", get(trades_older::<H>))
        .route("/api/symbols/{code}/program-trades", get(program_trades::<H>))
}

fn parse_stock(code: &str) -> Result<StockCode, ApiFailure> {
    match Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다")),
    }
}

async fn listed_stock<H: CollectedHost>(st: &H, code: &str) -> Result<StockCode, ApiFailure> {
    listed_stock_in(&st.source_reads(), code).await
}

async fn listed_stock_in(reads: &SourceReads<'_>, code: &str) -> Result<StockCode, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다"));
    };
    if reads.directory().await?.get(Symbol::Stock(stock)).is_none() {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    Ok(stock)
}

fn symbol_code(stock: StockCode) -> api::SymbolCode {
    api::SymbolCode(Symbol::Stock(stock).as_wire())
}

fn require<H: CollectedHost>(st: &H, lookup: Lookup, feature: MarketFeature) -> Result<(), ApiFailure> {
    st.source_reads().source.requires(feature).map_err(|e| lookup.failure(e, st.clock().now()))
}

async fn order_book(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::OrderBook>, ApiFailure> {
    order_book_from(&SourceReads::of(&st), &code, &q).await.map(Json)
}

pub(crate) async fn order_book_from(reads: &SourceReads<'_>, code: &str, q: &HashMap<String, String>) -> Result<api::OrderBook, ApiFailure> {
    let requested = venue_param(q)?.unwrap_or(Venue::Combined);
    let stock = listed_stock_in(reads, code).await?;
    let nxt_enabled = reads.directory().await?.get(Symbol::Stock(stock)).map(|info| info.nxt_enabled);
    let venue = effective_book_venue(requested, nxt_enabled);
    reads.source.requires(MarketFeature::OrderBook).map_err(|e| Lookup::OrderBook.failure(e, reads.clock.now()))?;
    let book = reads.source.order_book(stock, venue, Priority::Screen).await.map_err(|e| Lookup::OrderBook.failure(e.into(), reads.clock.now()))?;
    Ok(api::OrderBook {
        symbol: symbol_code(stock),
        asks: book.asks,
        bids: book.bids,
        total_ask_quantity: book.total_ask_quantity,
        total_bid_quantity: book.total_bid_quantity,
        after_hours_ask_quantity: book.after_hours_ask_quantity,
        after_hours_bid_quantity: book.after_hours_bid_quantity,
        book_time: book.book_time,
        expected: book.expected,
    })
}

fn pages_param(q: &HashMap<String, String>) -> Result<Option<usize>, ApiFailure> {
    q.get("pages")
        .map(|s| s.parse::<usize>().ok().filter(|n| (1..=MAX_PAGES).contains(n)).ok_or_else(|| ApiFailure::bad_request(format!("pages는 1~{MAX_PAGES}입니다: {s}"))))
        .transpose()
}

fn min_amount_param(q: &HashMap<String, String>) -> Result<u64, ApiFailure> {
    match q.get("min_amount") {
        None => Ok(0),
        Some(s) => s.parse::<u64>().map_err(|_| ApiFailure::bad_request(format!("min_amount는 0 이상의 정수여야 합니다: {s}"))),
    }
}

fn until_sec_param(q: &HashMap<String, String>) -> Result<u32, ApiFailure> {
    let raw = q
        .get("untilSec")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiFailure::bad_request("untilSec 쿼리가 필요합니다"))?;
    let sec: u32 = raw
        .parse()
        .map_err(|_| ApiFailure::bad_request(format!("untilSec는 0~{MAX_SECOND_OF_DAY} 정수여야 합니다: {raw}")))?;
    if sec > MAX_SECOND_OF_DAY {
        return Err(ApiFailure::bad_request(format!("untilSec는 0~{MAX_SECOND_OF_DAY} 범위여야 합니다: {sec}")));
    }
    Ok(sec)
}

fn min_won_param(q: &HashMap<String, String>) -> Result<u64, ApiFailure> {
    match q.get("minWon") {
        None => Ok(0),
        Some(raw) => raw.parse::<u64>().map_err(|_| ApiFailure::bad_request(format!("minWon은 0 이상의 정수여야 합니다: {raw}"))),
    }
}

fn older_trade_limit_param(q: &HashMap<String, String>) -> Result<usize, ApiFailure> {
    match q.get("limit") {
        None => Ok(DEFAULT_OLDER_TRADE_LIMIT),
        Some(raw) => raw
            .parse::<usize>()
            .ok()
            .filter(|n| (1..=MAX_TRADE_LIMIT).contains(n))
            .ok_or_else(|| ApiFailure::bad_request(format!("limit은 1~{MAX_TRADE_LIMIT}입니다: {raw}"))),
    }
}

fn cursor_param(q: &HashMap<String, String>) -> Result<Option<OlderTradeCursor>, ApiFailure> {
    match q.get("cursor") {
        None => Ok(None),
        Some(raw) => OlderTradeCursor::decode(raw)
            .map(Some)
            .ok_or_else(|| ApiFailure::bad_request("cursor 형식이 올바르지 않습니다")),
    }
}

fn resolve_trade_venue<H: CollectedHost>(st: &H, stock: StockCode, requested: Venue) -> Venue {
    if requested != Venue::Nxt {
        return requested;
    }
    let Some(directory) = st.listing() else {
        return requested;
    };
    let nxt_enabled = directory.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled);
    effective_venue(requested, nxt_enabled)
}

async fn trades(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::TradeTape>, ApiFailure> {
    trades_from(&SourceReads::of(&st), &code, &q).await.map(Json)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct TradesQuery {
    pub(crate) venue: Venue,
    pub(crate) limit: usize,
    pub(crate) pages: usize,
    pub(crate) min_amount: u64,
}

pub(crate) fn parse_trades_query(q: &HashMap<String, String>) -> Result<TradesQuery, ApiFailure> {
    let venue = venue_param(q)?.unwrap_or(Venue::Combined);
    let limit = match q.get("limit") {
        None => DEFAULT_TRADE_LIMIT,
        Some(s) => s.parse::<usize>().ok().filter(|n| (1..=MAX_TRADE_LIMIT).contains(n)).ok_or_else(|| ApiFailure::bad_request(format!("limit은 1~{MAX_TRADE_LIMIT}입니다: {s}")))?,
    };
    let pages = pages_param(q)?.unwrap_or(MAX_PAGES);
    let min_amount = min_amount_param(q)?;
    Ok(TradesQuery { venue, limit, pages, min_amount })
}

pub(crate) async fn trades_from(reads: &SourceReads<'_>, code: &str, q: &HashMap<String, String>) -> Result<api::TradeTape, ApiFailure> {
    trades_with(reads, code, parse_trades_query(q)?).await
}

pub(crate) async fn trades_with(reads: &SourceReads<'_>, code: &str, query: TradesQuery) -> Result<api::TradeTape, ApiFailure> {
    let TradesQuery { venue: requested, limit, pages: max_pages, min_amount } = query;
    let stock = listed_stock_in(reads, code).await?;
    let nxt_enabled = reads.directory().await?.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled);
    let venue = effective_venue(requested, nxt_enabled);
    reads.source.requires(MarketFeature::Trades).map_err(|e| Lookup::Trades.failure(e, reads.clock.now()))?;
    let walk = walk_trades(reads.source, stock, venue, limit, max_pages, min_amount).await.map_err(|e| Lookup::Trades.failure(e, reads.clock.now()))?;
    Ok(api::TradeTape {
        symbol: symbol_code(stock),
        venue: venue.into(),
        trades: walk.trades,
        skipped_rows: walk.skipped_rows,
        next_cursor: walk.next_cursor,
        next_until_sec: walk.next_until_sec,
    })
}

fn empty_uncollected_older(stock: StockCode, venue: api::Venue, coverage: api::BookReplayCoverage) -> api::TradeTapeOlder {
    api::TradeTapeOlder {
        symbol: symbol_code(stock),
        venue,
        coverage,
        trades: Vec::new(),
        next_until_sec: None,
        gaps: Vec::new(),
        next_cursor: None,
        source: None,
    }
}

fn is_not_connected(err: &SourceError) -> bool {
    matches!(err, SourceError::Failed(failure) if failure.reason == api::ApiErrorReason::NotConnected)
}

async fn trades_older<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::TradeTapeOlder>, H::Failure> {
    trades_older_in(st.as_ref(), Path(code), Query(q)).await.map_err(|failure| st.fail(failure))
}

async fn trades_older_in<H: CollectedHost>(st: &H, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::TradeTapeOlder>, ApiFailure> {
    let stock = parse_stock(&code)?;
    let until_sec = until_sec_param(&q)?;
    let requested = venue_param(&q)?.unwrap_or(Venue::Combined);
    let venue = resolve_trade_venue(st, stock, requested);
    let min_won = min_won_param(&q)?;
    let limit = older_trade_limit_param(&q)?;
    let cursor = cursor_param(&q)?;
    let now = st.clock().now();
    let today = now.kst_date();
    let slice = st
        .collected()
        .ticks_window_at(
            st.collector_paths(),
            TradeWindowQuery {
                stock,
                date: today,
                date_str: today.yyyymmdd(),
                until_sec,
                venue,
                min_won,
                limit,
                whole_seconds: true,
                now,
            },
        )
        .await
        .map_err(|detail| {
            tracing::warn!(code = stock.as_str(), detail = %detail, "과거 체결 자료를 읽지 못했습니다");
            ApiFailure::new(api::ApiErrorCode::Internal, "과거 체결 자료를 읽지 못했습니다")
        })?;
    if slice.coverage == api::BookReplayCoverage::Collected {
        return Ok(Json(api::TradeTapeOlder {
            symbol: symbol_code(stock),
            venue: slice.venue_override.unwrap_or_else(|| venue.into()),
            coverage: slice.coverage,
            trades: slice.trades.into_iter().map(trade_print_from_replay).collect(),
            next_until_sec: slice.next_until_sec,
            gaps: slice.gaps,
            next_cursor: None,
            source: Some(api::TradeTapeOlderSource::Collected),
        }));
    }
    if st.source_reads().source.requires(MarketFeature::Trades).is_err() || st.source_reads().source.outage().as_ref().is_some_and(is_not_connected) {
        return Ok(Json(empty_uncollected_older(stock, venue.into(), slice.coverage)));
    }
    let listed = listed_stock(st, &code).await?;
    let nxt_enabled = st.source_reads().directory().await?.get(Symbol::Stock(listed)).is_some_and(|info| info.nxt_enabled);
    let api_venue = effective_venue(requested, nxt_enabled);
    match walk_older_trades_api(st.source_reads().source, listed, api_venue, until_sec, min_won, limit, cursor, st.source_budget().pages(MAX_OLDER_API_PAGES)).await {
        Ok(walk) => Ok(Json(api::TradeTapeOlder {
            symbol: symbol_code(listed),
            venue: api_venue.into(),
            coverage: slice.coverage,
            trades: walk.trades,
            next_until_sec: walk.next_until_sec,
            gaps: Vec::new(),
            next_cursor: walk.next_cursor,
            source: Some(api::TradeTapeOlderSource::Api),
        })),
        Err(err) if is_not_connected(&err) => Ok(Json(empty_uncollected_older(listed, api_venue.into(), slice.coverage))),
        Err(err) => Err(Lookup::Trades.failure(err.into(), st.clock().now())),
    }
}

async fn program_trades<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::ProgramTradeTimeline>, H::Failure> {
    program_trades_in(st.as_ref(), Path(code), Query(q)).await.map_err(|failure| st.fail(failure))
}

async fn program_trades_in<H: CollectedHost>(st: &H, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::ProgramTradeTimeline>, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다"));
    };
    let custom_pages = pages_param(&q)?.filter(|_| st.source_budget().takes_custom_pages());
    let max_pages = custom_pages.unwrap_or(DEFAULT_PROGRAM_MAX_PAGES);
    let target_rows = custom_pages.is_none().then_some(DEFAULT_PROGRAM_LIMIT + 1);
    let use_cache = custom_pages.is_none();
    let now = st.clock().now();
    let today = now.kst_date();
    let today_str = today.yyyymmdd();
    if let Err(err) = listed_stock(st, &code).await {
        let listed = st.listing().as_ref().is_none_or(|dir| dir.get(Symbol::Stock(stock)).is_some());
        if listed && let Some((resolved_date, points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
            let date = (resolved_date != today_str).then_some(resolved_date);
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None }));
        }
        return Err(err);
    }
    if use_cache {
        if let Some(points) = collected_today_program(st, stock, today, &today_str, now).await {
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date: None, truncated: None }));
        }
        if let Some(cached) = st.program_trades().get(stock, today, now) {
            if cached.points.is_empty()
                && let Some((resolved_date, points)) = collected_program_fallback(st, stock, today, &today_str, now).await
            {
                let date = (resolved_date != today_str).then_some(resolved_date);
                return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None }));
            }
            return Ok(Json(api::ProgramTradeTimeline {
                symbol: symbol_code(stock),
                points: cached.points,
                skipped_rows: cached.skipped_rows,
                date: None,
                truncated: cached.truncated.then_some(true),
            }));
        }
    }
    let cache_ticket = st.program_trades().ticket();
    if let Err(source_error) = require(st, Lookup::ProgramTrades, MarketFeature::ProgramTrades) {
        if let Some((resolved_date, points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
            let date = (resolved_date != today_str).then_some(resolved_date);
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None }));
        }
        return Err(source_error);
    }
    let walk = match walk_program_trades(st.source_reads().source, stock, today, max_pages, target_rows).await {
        Ok(result) => result,
        Err(SourceError::Failed(failure)) if failure.reason == api::ApiErrorReason::NotConnected => {
            if let Some((resolved_date, fallback_points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
                let date = (resolved_date != today_str).then_some(resolved_date);
                return Ok(Json(api::ProgramTradeTimeline {
                    symbol: symbol_code(stock),
                    points: fallback_points,
                    skipped_rows: 0,
                    date,
                    truncated: None,
                }));
            }
            return Err(Lookup::ProgramTrades.failure(SourceError::Failed(failure).into(), st.clock().now()));
        }
        Err(err) => return Err(Lookup::ProgramTrades.failure(err.into(), st.clock().now())),
    };
    if !walk.points.is_empty() {
        if use_cache {
            st.program_trades().insert(
                cache_ticket,
                stock,
                CachedProgramTrades {
                    date: today,
                    fetched_at: now,
                    points: walk.points.clone(),
                    skipped_rows: walk.skipped_rows,
                    truncated: walk.truncated,
                },
                st.clock().now(),
            );
        }
        return Ok(Json(api::ProgramTradeTimeline {
            symbol: symbol_code(stock),
            points: walk.points,
            skipped_rows: walk.skipped_rows,
            date: None,
            truncated: walk.truncated.then_some(true),
        }));
    }
    if use_cache && st.source_budget().caches_empty_program_days() {
        st.program_trades().insert(cache_ticket, stock, CachedProgramTrades { date: today, fetched_at: now, points: Vec::new(), skipped_rows: walk.skipped_rows, truncated: false }, st.clock().now());
    }
    if let Some((resolved_date, fallback_points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
        let date = (resolved_date != today_str).then_some(resolved_date);
        return Ok(Json(api::ProgramTradeTimeline {
            symbol: symbol_code(stock),
            points: fallback_points,
            skipped_rows: walk.skipped_rows,
            date,
            truncated: None,
        }));
    }
    if st.source_budget().walks_past_days()
        && st.source_reads().source.supports_past_program_trades()
        && let Some((resolved_date, fallback_walk)) = past_program_trades_fallback(st.source_reads().source, stock, today, max_pages, target_rows).await
    {
        return Ok(Json(api::ProgramTradeTimeline {
            symbol: symbol_code(stock),
            points: fallback_walk.points,
            skipped_rows: fallback_walk.skipped_rows,
            date: Some(resolved_date),
            truncated: fallback_walk.truncated.then_some(true),
        }));
    }
    Ok(Json(api::ProgramTradeTimeline {
        symbol: symbol_code(stock),
        points: walk.points,
        skipped_rows: walk.skipped_rows,
        date: None,
        truncated: None,
    }))
}

struct ProgramWalk {
    points: Vec<api::ProgramTradePoint>,
    skipped_rows: u32,
    truncated: bool,
}

async fn walk_program_trades(
    source: &dyn MarketSource,
    stock: StockCode,
    date: KstDate,
    max_pages: usize,
    target_rows: Option<usize>,
) -> Result<ProgramWalk, SourceError> {
    let (mut points, mut skipped_rows, mut truncated) = (Vec::new(), 0, false);
    let mut seen_keys = HashSet::new();
    let mut cont: Option<Cursor> = None;
    for page_index in 0..max_pages {
        let priority = if cont.is_none() { Priority::Screen } else { Priority::ScreenBulk };
        let page = source.program_trades_page(stock, date, cont.clone(), priority).await?;
        points.extend(page.rows);
        skipped_rows += page.skipped;
        let has_more = page.next.is_some();
        if target_rows.is_some_and(|limit| points.len() >= limit) {
            truncated = has_more;
            break;
        }
        match page.next {
            Some(_) if page_index + 1 == max_pages => {
                truncated = true;
                break;
            }
            Some(next) if seen_keys.insert(next.clone()) => cont = Some(next),
            Some(_) => {
                truncated = true;
                tracing::warn!(feature = MarketFeature::ProgramTrades.label(), code = stock.as_str(), "연속조회 키가 되풀이돼 여기서 멈춥니다");
                break;
            }
            None => break,
        }
    }
    Ok(ProgramWalk { points, skipped_rows, truncated })
}

async fn past_program_trades_fallback(
    source: &dyn MarketSource,
    stock: StockCode,
    today: KstDate,
    max_pages: usize,
    target_rows: Option<usize>,
) -> Option<(String, ProgramWalk)> {
    let mut candidate = today;
    let mut checked = 0usize;
    while checked < MAX_PAST_PROGRAM_DAYS {
        candidate = candidate.add_days(-1);
        if matches!(candidate.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        checked += 1;
        match walk_program_trades(source, stock, candidate, max_pages, target_rows).await {
            Ok(walk) if !walk.points.is_empty() => return Some((candidate.yyyymmdd(), walk)),
            Ok(_) => {}
            Err(reason) => {
                tracing::warn!(
                    code = stock.as_str(),
                    date = %candidate.yyyymmdd(),
                    reason = %reason,
                    "직전 거래일 프로그램매매 REST 폴백을 읽지 못했습니다"
                );
                break;
            }
        }
    }
    None
}

async fn collected_today_program<H: CollectedHost>(
    st: &H,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Option<Vec<api::ProgramTradePoint>> {
    let paths = st.collector_paths();
    match st.collected().program_day(paths, stock, today, today_str, None, now).await {
        Ok(slice)
            if !slice.snapshots.is_empty()
                && (slice.source == api::BrokerDaySource::Store || (slice.source == api::BrokerDaySource::Flow && slice.live)) =>
        {
            Some(slice.snapshots.into_iter().map(collected_program_point).collect())
        }
        Ok(_) => None,
        Err(reason) => {
            tracing::warn!(code = stock.as_str(), reason = %reason, "당일 수집 프로그램매매를 읽지 못했습니다");
            None
        }
    }
}

async fn collected_program_fallback<H: CollectedHost>(
    st: &H,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Option<(String, Vec<api::ProgramTradePoint>)> {
    let paths = st.collector_paths();
    match st.collected().program_day_or_latest(paths, stock, today, today_str, now).await {
        Ok((resolved_date, slice)) if slice.source != api::BrokerDaySource::None && !slice.snapshots.is_empty() => {
            let points = slice.snapshots.into_iter().map(collected_program_point).collect();
            Some((resolved_date, points))
        }
        Ok(_) => None,
        Err(reason) => {
            tracing::warn!(code = stock.as_str(), reason = %reason, "수집 프로그램매매 폴백을 읽지 못했습니다");
            None
        }
    }
}

fn format_hms(secs: u32) -> String {
    let hour = secs / 3600;
    let minute = (secs % 3600) / 60;
    let second = secs % 60;
    format!("{hour:02}:{minute:02}:{second:02}")
}

fn trade_print_from_replay(row: api::BookReplayTradeRow) -> api::TradePrint {
    let qty = i64::try_from(row.quantity).unwrap_or(i64::MAX);
    let quantity = match row.side {
        api::BookReplayTradeSide::Sell => -qty,
        api::BookReplayTradeSide::Buy | api::BookReplayTradeSide::None => qty,
    };
    api::TradePrint {
        time: format_hms(row.second_of_day),
        price: row.price,
        quantity,
        exchange: row.venue,
    }
}

fn collected_program_point(row: CollectedProgramRow) -> api::ProgramTradePoint {
    api::ProgramTradePoint {
        time: format_hms(row.hhmmss.secs()),
        price: row.price_won,
        buy_quantity: row.buy_qty,
        sell_quantity: row.sell_qty,
        net_quantity: row.net_buy_qty,
        buy_amount: (row.buy_amount_million_won as i64).saturating_mul(1_000_000),
        sell_amount: (row.sell_amount_million_won as i64).saturating_mul(1_000_000),
        net_amount: row.net_buy_amount_million_won.saturating_mul(1_000_000),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct OlderTradeCursor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    k: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    s: usize,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

impl OlderTradeCursor {
    fn at(key: Option<String>, raw_index: usize) -> Self {
        let s = if key.is_some() { raw_index } else { 0 };
        Self { k: key, s }
    }

    fn encode(&self) -> String {
        let json = serde_json::to_vec(self).expect("체결 커서 직렬화");
        URL_SAFE_NO_PAD.encode(json)
    }

    fn decode(raw: &str) -> Option<Self> {
        if raw.is_empty() || raw.len() > MAX_OLDER_CURSOR_LEN {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

fn parse_hms(time: &str) -> Option<u32> {
    let bytes = time.as_bytes();
    if bytes.len() != 8 || bytes[2] != b':' || bytes[5] != b':' {
        return None;
    }
    let hour: u32 = time[0..2].parse().ok()?;
    let minute: u32 = time[3..5].parse().ok()?;
    let second: u32 = time[6..8].parse().ok()?;
    (hour < 24 && minute < 60 && second < 60).then_some(hour * 3600 + minute * 60 + second)
}

fn passes_min_won(row: &api::TradePrint, min_won: u64) -> bool {
    min_won == 0 || row.price.saturating_mul(row.quantity.unsigned_abs()) >= min_won
}

struct TradeWalk {
    trades: Vec<api::TradePrint>,
    skipped_rows: u32,
    next_cursor: Option<String>,
    next_until_sec: Option<u32>,
}

async fn walk_trades(source: &dyn MarketSource, code: StockCode, venue: Venue, limit: usize, max_pages: usize, min_amount: u64) -> Result<TradeWalk, BarError> {
    let (mut trades, mut skipped_rows) = (Vec::new(), 0);
    let mut seen_keys = HashSet::new();
    let mut cont: Option<Cursor> = None;
    let mut last_raw_sec: Option<u32> = None;
    let mut last_raw_sec_start: Option<OlderTradeCursor> = None;
    let mut last_kept_sec: Option<u32> = None;
    let mut last_kept_sec_start: Option<OlderTradeCursor> = None;
    for page_index in 0..max_pages {
        let priority = if cont.is_none() { Priority::Screen } else { Priority::ScreenBulk };
        let page = source.trades_page(code, venue, cont.clone(), priority).await?;
        let page_key = cont.as_ref().map(|c| c.as_str().to_owned());
        let page_next = page.next;
        skipped_rows += page.skipped;
        for (raw_index, row) in page.rows.into_iter().enumerate() {
            let row_sec = parse_hms(&row.time);
            if row_sec != last_raw_sec {
                last_raw_sec = row_sec;
                last_raw_sec_start = Some(OlderTradeCursor::at(page_key.clone(), raw_index));
            }
            if trades.len() >= limit {
                if row_sec == last_kept_sec && !passes_min_won(&row, min_amount) {
                    continue;
                }
                if row_sec == last_kept_sec {
                    return Ok(TradeWalk {
                        trades,
                        skipped_rows,
                        next_cursor: last_kept_sec_start.map(|c| c.encode()),
                        next_until_sec: last_kept_sec,
                    });
                }
                let next_until_sec = last_kept_sec.and_then(|s| s.checked_sub(1)).or(row_sec);
                return Ok(TradeWalk {
                    trades,
                    skipped_rows,
                    next_cursor: next_until_sec.map(|_| OlderTradeCursor::at(page_key, raw_index).encode()),
                    next_until_sec,
                });
            }
            if passes_min_won(&row, min_amount) {
                if row_sec != last_kept_sec {
                    last_kept_sec = row_sec;
                    last_kept_sec_start = last_raw_sec_start.clone();
                }
                trades.push(row);
            }
        }
        if trades.len() >= limit {
            let Some(next) = page_next else {
                return Ok(TradeWalk { trades, skipped_rows, next_cursor: None, next_until_sec: None });
            };
            if last_kept_sec.is_some() && last_raw_sec == last_kept_sec {
                return Ok(TradeWalk {
                    trades,
                    skipped_rows,
                    next_cursor: last_kept_sec_start.map(|c| c.encode()),
                    next_until_sec: last_kept_sec,
                });
            }
            let next_until_sec = last_kept_sec.and_then(|s| s.checked_sub(1)).or(last_raw_sec);
            return Ok(TradeWalk {
                trades,
                skipped_rows,
                next_cursor: next_until_sec.map(|_| OlderTradeCursor::at(Some(next.as_str().to_owned()), 0).encode()),
                next_until_sec,
            });
        }
        match page_next {
            Some(next) if page_index + 1 == max_pages => {
                if last_kept_sec.is_some() && last_raw_sec == last_kept_sec {
                    return Ok(TradeWalk {
                        trades,
                        skipped_rows,
                        next_cursor: last_kept_sec_start.map(|c| c.encode()),
                        next_until_sec: last_kept_sec,
                    });
                }
                let next_until_sec = last_kept_sec.and_then(|s| s.checked_sub(1)).or(last_raw_sec);
                return Ok(TradeWalk {
                    trades,
                    skipped_rows,
                    next_cursor: next_until_sec.map(|_| OlderTradeCursor::at(Some(next.as_str().to_owned()), 0).encode()),
                    next_until_sec,
                });
            }
            Some(next) if seen_keys.insert(next.clone()) => cont = Some(next),
            Some(_) => {
                tracing::warn!(feature = MarketFeature::Trades.label(), code = code.as_str(), "연속조회 키가 되풀이돼 여기서 멈춥니다");
                break;
            }
            None => break,
        }
    }
    Ok(TradeWalk { trades, skipped_rows, next_cursor: None, next_until_sec: None })
}

struct OlderApiWalk {
    trades: Vec<api::TradePrint>,
    next_until_sec: Option<u32>,
    next_cursor: Option<String>,
}

struct OlderWalkError {
    err: SourceError,
    first_page: bool,
}

fn is_cursor_rejected(err: &SourceError) -> bool {
    match err {
        SourceError::Malformed(_) => true,
        SourceError::Failed(failure) => matches!(
            failure.reason,
            api::ApiErrorReason::InvalidRequest | api::ApiErrorReason::BusinessRejected | api::ApiErrorReason::UnknownFailure
        ),
        SourceError::UnknownSymbol => false,
    }
}

#[allow(clippy::too_many_arguments)]
async fn walk_older_trades_api(
    source: &dyn MarketSource,
    code: StockCode,
    venue: Venue,
    until_sec: u32,
    min_won: u64,
    limit: usize,
    cursor: Option<OlderTradeCursor>,
    max_pages: usize,
) -> Result<OlderApiWalk, SourceError> {
    let (start_cont, start_skip, explicit_cursor) = match cursor {
        Some(c) => match c.k {
            Some(key) => (Some(Cursor::new(key)), c.s, true),
            None => (source.trades_cursor_at(until_sec), c.s, false),
        },
        None => (source.trades_cursor_at(until_sec), 0, false),
    };
    match walk_older_pages(source, code, venue, until_sec, min_won, limit, start_cont, start_skip, max_pages).await {
        Ok(walk) => Ok(walk),
        Err(OlderWalkError { err, first_page: true }) if explicit_cursor && is_cursor_rejected(&err) => {
            tracing::warn!(code = code.as_str(), reason = %err, "이전 체결 연속조회 커서가 만료돼 처음부터 다시 조회합니다");
            walk_older_pages(source, code, venue, until_sec, min_won, limit, source.trades_cursor_at(until_sec), 0, max_pages)
                .await
                .map_err(|failure| failure.err)
        }
        Err(failure) => Err(failure.err),
    }
}

#[allow(clippy::too_many_arguments)]
async fn walk_older_pages(
    source: &dyn MarketSource,
    code: StockCode,
    venue: Venue,
    until_sec: u32,
    min_won: u64,
    limit: usize,
    start_cont: Option<Cursor>,
    start_skip: usize,
    max_pages: usize,
) -> Result<OlderApiWalk, OlderWalkError> {
    let mut trades = Vec::new();
    let mut seen_keys = HashSet::new();
    if let Some(ref initial) = start_cont {
        seen_keys.insert(initial.clone());
    }
    let mut cont = start_cont;
    let mut skip = start_skip;
    let mut boundary_sec: Option<u32> = None;
    let mut boundary_count = 0usize;
    let mut last_raw_sec: Option<u32> = None;
    let mut last_raw_sec_start: Option<OlderTradeCursor> = None;
    let mut last_kept_sec: Option<u32> = None;
    let mut last_kept_sec_start: Option<OlderTradeCursor> = None;
    let mut first_page_done = false;

    for page_index in 0..max_pages {
        let page = source
            .trades_page(code, venue, cont.clone(), Priority::ScreenBulk)
            .await
            .map_err(|err| OlderWalkError { err, first_page: !first_page_done })?;
        first_page_done = true;
        let page_key = cont.as_ref().map(|c| c.as_str().to_owned());
        let page_next = page.next;
        let skip_this_page = std::mem::take(&mut skip);
        for (raw_index, row) in page.rows.into_iter().enumerate() {
            if raw_index < skip_this_page {
                continue;
            }
            let Some(row_sec) = parse_hms(&row.time) else {
                continue;
            };
            if row_sec > until_sec {
                continue;
            }
            if last_raw_sec != Some(row_sec) {
                last_raw_sec = Some(row_sec);
                last_raw_sec_start = Some(OlderTradeCursor::at(page_key.clone(), raw_index));
            }
            if let Some(bound) = boundary_sec {
                if row_sec < bound {
                    return Ok(OlderApiWalk {
                        trades,
                        next_until_sec: Some(row_sec),
                        next_cursor: Some(OlderTradeCursor::at(page_key, raw_index).encode()),
                    });
                }
                if passes_min_won(&row, min_won) {
                    if boundary_count >= MAX_BOUNDARY_SECOND_ROWS {
                        let next_until_sec = bound.checked_sub(1);
                        return Ok(OlderApiWalk {
                            trades,
                            next_until_sec,
                            next_cursor: next_until_sec.map(|_| OlderTradeCursor::at(page_key, raw_index).encode()),
                        });
                    }
                    trades.push(row);
                    boundary_count += 1;
                }
                continue;
            }
            if !passes_min_won(&row, min_won) {
                continue;
            }
            if last_kept_sec != Some(row_sec) {
                last_kept_sec = Some(row_sec);
                last_kept_sec_start = last_raw_sec_start.clone();
                boundary_count = 0;
            }
            trades.push(row);
            boundary_count += 1;
            if trades.len() >= limit {
                boundary_sec = Some(row_sec);
            }
        }
        match page_next {
            None => return Ok(OlderApiWalk { trades, next_until_sec: None, next_cursor: None }),
            Some(next) if page_index + 1 == max_pages => {
                if !seen_keys.insert(next.clone()) {
                    tracing::warn!(feature = MarketFeature::Trades.label(), code = code.as_str(), "이전 체결 연속조회 키가 되풀이돼 여기서 멈춥니다");
                    return Ok(OlderApiWalk { trades, next_until_sec: None, next_cursor: None });
                }
                if trades.is_empty() {
                    let next_until_sec = last_raw_sec.unwrap_or(until_sec);
                    let next_cursor = Some(OlderTradeCursor::at(Some(next.as_str().to_owned()), 0).encode());
                    return Ok(OlderApiWalk { trades, next_until_sec: Some(next_until_sec), next_cursor });
                }
                if last_kept_sec.is_some() && last_raw_sec == last_kept_sec {
                    let first_sec = parse_hms(&trades[0].time);
                    if first_sec != last_kept_sec {
                        while trades.last().and_then(|row| parse_hms(&row.time)) == last_kept_sec {
                            trades.pop();
                        }
                        return Ok(OlderApiWalk {
                            trades,
                            next_until_sec: last_kept_sec,
                            next_cursor: last_kept_sec_start.map(|c| c.encode()),
                        });
                    }
                    let next_until_sec = last_kept_sec.and_then(|s| s.checked_sub(1));
                    return Ok(OlderApiWalk {
                        trades,
                        next_until_sec,
                        next_cursor: next_until_sec.map(|_| OlderTradeCursor::at(Some(next.as_str().to_owned()), 0).encode()),
                    });
                }
                let next_until_sec = last_raw_sec.or_else(|| last_kept_sec.and_then(|s| s.checked_sub(1)));
                let next_cursor = next_until_sec.map(|_| OlderTradeCursor::at(Some(next.as_str().to_owned()), 0).encode());
                return Ok(OlderApiWalk { trades, next_until_sec, next_cursor });
            }
            Some(next) if seen_keys.insert(next.clone()) => cont = Some(next),
            Some(_) => {
                tracing::warn!(feature = MarketFeature::Trades.label(), code = code.as_str(), "이전 체결 연속조회 키가 되풀이돼 여기서 멈춥니다");
                return Ok(OlderApiWalk { trades, next_until_sec: None, next_cursor: None });
            }
        }
    }
    Ok(OlderApiWalk { trades, next_until_sec: None, next_cursor: None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;

    fn sample_entry(date: KstDate, fetched_at: KstTime, net_quantity: i64) -> CachedProgramTrades {
        CachedProgramTrades {
            date,
            fetched_at,
            points: vec![api::ProgramTradePoint {
                time: "09:01:00".to_owned(),
                price: Some(70_000),
                buy_quantity: 30,
                sell_quantity: 10,
                net_quantity,
                buy_amount: 2_000_000,
                sell_amount: 1_000_000,
                net_amount: 1_000_000,
            }],
            skipped_rows: 0,
            truncated: false,
        }
    }

    #[test]
    fn slow_insert_keeps_newer_other_stock_skips_stale_entry_and_never_overwrites_newer_same_stock() {
        let generation = SourceGeneration::default();
        let cache = ProgramTradeCache::with_generation(generation);
        let day = KstDate::new(2026, 11, 9).unwrap();
        let at = |secs: u32| kst(day, 9, 0, secs);
        let samsung = StockCode::parse("005930").unwrap();
        let sk = StockCode::parse("000660").unwrap();

        let slow_ticket = cache.ticket();
        let fast_ticket = cache.ticket();
        cache.insert(fast_ticket, sk, sample_entry(day, at(2), 55), at(2));
        cache.insert(slow_ticket, samsung, sample_entry(day, at(0), 10), at(3));

        assert_eq!(cache.get(sk, day, at(4)).map(|e| e.points[0].net_quantity), Some(55));
        assert_eq!(cache.get(samsung, day, at(4)).map(|e| e.points[0].net_quantity), Some(10));

        let older_ticket = cache.ticket();
        let newer_ticket = cache.ticket();
        cache.insert(newer_ticket, samsung, sample_entry(day, at(6), 88), at(6));
        cache.insert(older_ticket, samsung, sample_entry(day, at(5), 11), at(7));
        assert_eq!(cache.get(samsung, day, at(8)).map(|e| e.points[0].net_quantity), Some(88));

        let expired_ticket = cache.ticket();
        cache.insert(expired_ticket, sk, sample_entry(day, at(0), 99), at(20));
        assert!(cache.get(sk, day, at(20)).is_none());
    }
}
