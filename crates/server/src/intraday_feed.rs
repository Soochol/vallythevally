use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue, Weekday};

use crate::api;
use crate::bars::BarError;
use crate::collected::TradeWindowQuery;
use crate::collected::kind::CollectedProgramRow;
use crate::http::{ApiFailure, AppState, Lookup, symbol_list, venue_param};
use crate::market_source::{Cursor, GenerationScoped, GenerationTicket, MarketFeature, MarketSource, Priority, SourceError, SourceGeneration};
use crate::quotes::{effective_book_venue, effective_venue};

pub const DEFAULT_TRADE_LIMIT: usize = 200;
pub const DEFAULT_OLDER_TRADE_LIMIT: usize = 300;
pub const MAX_TRADE_LIMIT: usize = 500;
pub const DEFAULT_PROGRAM_LIMIT: usize = 300;
pub const DEFAULT_PROGRAM_MAX_PAGES: usize = 3;
pub const PROGRAM_CACHE_TTL_SECS: i64 = 15;
const MAX_PAGES: usize = 30;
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

    fn insert(&self, started: CacheTicket, stock: StockCode, entry: CachedProgramTrades) {
        let (today, now) = (entry.date, entry.fetched_at);
        self.entries.keep(started.generation, |entries| {
            if self.epoch.load(Ordering::SeqCst) != started.epoch {
                return;
            }
            entries.retain(|_, existing| existing.is_fresh(today, now));
            entries.insert(stock, entry);
        });
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/symbols/{code}/order-book", get(order_book))
        .route("/api/symbols/{code}/trades", get(trades))
        .route("/api/symbols/{code}/trades/older", get(trades_older))
        .route("/api/symbols/{code}/program-trades", get(program_trades))
}

fn parse_stock(code: &str) -> Result<StockCode, ApiFailure> {
    match Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다")),
    }
}

async fn listed_stock(st: &AppState, code: &str) -> Result<StockCode, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다"));
    };
    if symbol_list(st).await?.get(Symbol::Stock(stock)).is_none() {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    Ok(stock)
}

fn symbol_code(stock: StockCode) -> api::SymbolCode {
    api::SymbolCode(Symbol::Stock(stock).as_wire())
}

fn require(st: &AppState, lookup: Lookup, feature: MarketFeature) -> Result<(), ApiFailure> {
    st.source.requires(feature).map_err(|e| lookup.failure(e, st.clock.now()))
}

async fn order_book(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::OrderBook>, ApiFailure> {
    let requested = venue_param(&q)?.unwrap_or(Venue::Combined);
    let stock = listed_stock(&st, &code).await?;
    let nxt_enabled = symbol_list(&st).await?.get(Symbol::Stock(stock)).map(|info| info.nxt_enabled);
    let venue = effective_book_venue(requested, nxt_enabled);
    require(&st, Lookup::OrderBook, MarketFeature::OrderBook)?;
    let book = st.source.order_book(stock, venue, Priority::Screen).await.map_err(|e| Lookup::OrderBook.failure(e.into(), st.clock.now()))?;
    Ok(Json(api::OrderBook {
        symbol: symbol_code(stock),
        asks: book.asks,
        bids: book.bids,
        total_ask_quantity: book.total_ask_quantity,
        total_bid_quantity: book.total_bid_quantity,
        after_hours_ask_quantity: book.after_hours_ask_quantity,
        after_hours_bid_quantity: book.after_hours_bid_quantity,
        book_time: book.book_time,
        expected: book.expected,
    }))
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

fn resolve_trade_venue(st: &AppState, stock: StockCode, requested: Venue) -> Venue {
    if requested != Venue::Nxt {
        return requested;
    }
    let Some(directory) = st.symbols.updates().borrow().clone() else {
        return requested;
    };
    let nxt_enabled = directory.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled);
    effective_venue(requested, nxt_enabled)
}

async fn trades(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::TradeTape>, ApiFailure> {
    let requested = venue_param(&q)?.unwrap_or(Venue::Combined);
    let limit = match q.get("limit") {
        None => DEFAULT_TRADE_LIMIT,
        Some(s) => s.parse::<usize>().ok().filter(|n| (1..=MAX_TRADE_LIMIT).contains(n)).ok_or_else(|| ApiFailure::bad_request(format!("limit은 1~{MAX_TRADE_LIMIT}입니다: {s}")))?,
    };
    let max_pages = pages_param(&q)?.unwrap_or(MAX_PAGES);
    let min_amount = min_amount_param(&q)?;
    let stock = listed_stock(&st, &code).await?;
    let nxt_enabled = symbol_list(&st).await?.get(Symbol::Stock(stock)).is_some_and(|info| info.nxt_enabled);
    let venue = effective_venue(requested, nxt_enabled);
    require(&st, Lookup::Trades, MarketFeature::Trades)?;
    let (trades, skipped_rows) = walk_trades(st.source.as_ref(), stock, venue, limit, max_pages, min_amount).await.map_err(|e| Lookup::Trades.failure(e, st.clock.now()))?;
    Ok(Json(api::TradeTape { symbol: symbol_code(stock), venue: venue.into(), trades, skipped_rows }))
}

async fn trades_older(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::TradeTapeOlder>, ApiFailure> {
    let stock = parse_stock(&code)?;
    let until_sec = until_sec_param(&q)?;
    let requested = venue_param(&q)?.unwrap_or(Venue::Combined);
    let venue = resolve_trade_venue(&st, stock, requested);
    let min_won = min_won_param(&q)?;
    let limit = older_trade_limit_param(&q)?;
    let now = st.clock.now();
    let today = now.kst_date();
    let slice = st
        .collected
        .ticks_window_at(
            st.collector_paths.snapshot(),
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
    Ok(Json(api::TradeTapeOlder {
        symbol: symbol_code(stock),
        venue: slice.venue_override.unwrap_or_else(|| venue.into()),
        coverage: slice.coverage,
        trades: slice.trades.into_iter().map(trade_print_from_replay).collect(),
        next_until_sec: slice.next_until_sec,
        gaps: slice.gaps,
    }))
}

async fn program_trades(State(st): State<Arc<AppState>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::ProgramTradeTimeline>, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다"));
    };
    let custom_pages = pages_param(&q)?;
    let max_pages = custom_pages.unwrap_or(DEFAULT_PROGRAM_MAX_PAGES);
    let target_rows = custom_pages.is_none().then_some(DEFAULT_PROGRAM_LIMIT + 1);
    let use_cache = custom_pages.is_none();
    let now = st.clock.now();
    let today = now.kst_date();
    let today_str = today.yyyymmdd();
    if let Err(err) = listed_stock(&st, &code).await {
        let listed = st.symbols.updates().borrow().as_ref().is_none_or(|dir| dir.get(Symbol::Stock(stock)).is_some());
        if listed && let Some((resolved_date, points)) = collected_program_fallback(&st, stock, today, &today_str, now).await {
            let date = (resolved_date != today_str).then_some(resolved_date);
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None }));
        }
        return Err(err);
    }
    if use_cache {
        if let Some(points) = collected_today_program(&st, stock, today, &today_str, now).await {
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date: None, truncated: None }));
        }
        if let Some(cached) = st.program_trades.get(stock, today, now) {
            return Ok(Json(api::ProgramTradeTimeline {
                symbol: symbol_code(stock),
                points: cached.points,
                skipped_rows: cached.skipped_rows,
                date: None,
                truncated: cached.truncated.then_some(true),
            }));
        }
    }
    let cache_ticket = st.program_trades.ticket();
    if let Err(source_error) = require(&st, Lookup::ProgramTrades, MarketFeature::ProgramTrades) {
        if let Some((resolved_date, points)) = collected_program_fallback(&st, stock, today, &today_str, now).await {
            let date = (resolved_date != today_str).then_some(resolved_date);
            return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None }));
        }
        return Err(source_error);
    }
    let walk = match walk_program_trades(st.source.as_ref(), stock, today, max_pages, target_rows).await {
        Ok(result) => result,
        Err(SourceError::Failed(failure)) if failure.reason == api::ApiErrorReason::NotConnected => {
            if let Some((resolved_date, fallback_points)) = collected_program_fallback(&st, stock, today, &today_str, now).await {
                let date = (resolved_date != today_str).then_some(resolved_date);
                return Ok(Json(api::ProgramTradeTimeline {
                    symbol: symbol_code(stock),
                    points: fallback_points,
                    skipped_rows: 0,
                    date,
                    truncated: None,
                }));
            }
            return Err(Lookup::ProgramTrades.failure(SourceError::Failed(failure).into(), st.clock.now()));
        }
        Err(err) => return Err(Lookup::ProgramTrades.failure(err.into(), st.clock.now())),
    };
    if !walk.points.is_empty() {
        if use_cache {
            st.program_trades.insert(
                cache_ticket,
                stock,
                CachedProgramTrades {
                    date: today,
                    fetched_at: now,
                    points: walk.points.clone(),
                    skipped_rows: walk.skipped_rows,
                    truncated: walk.truncated,
                },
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
    if let Some((resolved_date, fallback_points)) = collected_program_fallback(&st, stock, today, &today_str, now).await {
        let date = (resolved_date != today_str).then_some(resolved_date);
        return Ok(Json(api::ProgramTradeTimeline {
            symbol: symbol_code(stock),
            points: fallback_points,
            skipped_rows: walk.skipped_rows,
            date,
            truncated: None,
        }));
    }
    if st.source.supports_past_program_trades()
        && let Some((resolved_date, fallback_walk)) = past_program_trades_fallback(st.source.as_ref(), stock, today, max_pages, target_rows).await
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

async fn collected_today_program(
    st: &AppState,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Option<Vec<api::ProgramTradePoint>> {
    let paths = st.collector_paths.snapshot();
    match st.collected.program_day(paths, stock, today, today_str, None, now).await {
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

async fn collected_program_fallback(
    st: &AppState,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Option<(String, Vec<api::ProgramTradePoint>)> {
    let paths = st.collector_paths.snapshot();
    match st.collected.program_day_or_latest(paths, stock, today, today_str, now).await {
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

async fn walk_trades(source: &dyn MarketSource, code: StockCode, venue: Venue, limit: usize, max_pages: usize, min_amount: u64) -> Result<(Vec<api::TradePrint>, u32), BarError> {
    let (mut trades, mut skipped) = (Vec::new(), 0);
    let mut seen_keys = HashSet::new();
    let mut cont: Option<Cursor> = None;
    for _ in 0..max_pages {
        let priority = if cont.is_none() { Priority::Screen } else { Priority::ScreenBulk };
        let page = source.trades_page(code, venue, cont.clone(), priority).await?;
        if min_amount == 0 {
            trades.extend(page.rows);
        } else {
            trades.extend(page.rows.into_iter().filter(|row| row.price.saturating_mul(row.quantity.unsigned_abs()) >= min_amount));
        }
        skipped += page.skipped;
        if trades.len() >= limit {
            break;
        }
        match page.next {
            Some(next) if seen_keys.insert(next.clone()) => cont = Some(next),
            Some(_) => {
                tracing::warn!(feature = MarketFeature::Trades.label(), code = code.as_str(), "연속조회 키가 되풀이돼 여기서 멈춥니다");
                break;
            }
            None => break,
        }
    }
    trades.truncate(limit);
    Ok((trades, skipped))
}
