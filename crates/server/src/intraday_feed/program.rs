use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::extract::{Path, Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, StockCode, Symbol, Weekday};

use crate::api;
use crate::collected::kind::CollectedProgramRow;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, Lookup};
use crate::market_source::{Cursor, GenerationScoped, GenerationTicket, MarketFeature, MarketSource, Priority, SourceError, SourceGeneration};

use kiwoom_core::market::intraday::ProgramTradesCursor;

use super::{format_hms, listed_stock, pages_param, require, symbol_code};

pub const DEFAULT_PROGRAM_LIMIT: usize = 300;
pub const DEFAULT_PROGRAM_MAX_PAGES: usize = 3;
const FIRST_PROGRAM_PAGES: usize = 1;
pub const PROGRAM_CACHE_TTL_SECS: i64 = 15;
const MAX_PAST_PROGRAM_DAYS: usize = 5;

#[derive(Clone)]
struct CachedProgramTrades {
    date: KstDate,
    fetched_at: KstTime,
    points: Vec<api::ProgramTradePoint>,
    skipped_rows: u32,
    truncated: bool,
    next_cursor: Option<String>,
    shown_date: Option<String>,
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

pub(super) async fn program_trades<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::ProgramTradeTimeline>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let Symbol::Stock(stock) = Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
            return Err(ApiFailure::bad_request("지수에는 호가·체결·프로그램매매 자료가 없습니다"));
        };
        let cursor = program_cursor_param(&q)?;
        let custom_pages = pages_param(&q)?.filter(|_| st.source_budget().takes_custom_pages());
        let default_pages = if cursor.is_some() { DEFAULT_PROGRAM_MAX_PAGES } else { FIRST_PROGRAM_PAGES };
        let max_pages = custom_pages.unwrap_or(default_pages);
        let target_rows = custom_pages.is_none().then_some(DEFAULT_PROGRAM_LIMIT + 1);
        let use_cache = custom_pages.is_none();
        let now = st.clock().now();
        let today = now.kst_date();
        let today_str = today.yyyymmdd();
        if let Some(cursor) = cursor {
            listed_stock(st, &code).await?;
            require(st, Lookup::ProgramTrades, MarketFeature::ProgramTrades)?;
            let walk = walk_program_trades(st.source_reads().source, stock, cursor.date, max_pages, target_rows, Some(Cursor::new(cursor.next_key)))
                .await
                .map_err(|err| Lookup::ProgramTrades.failure(err.into(), st.clock().now()))?;
            return Ok(Json(api::ProgramTradeTimeline {
                symbol: symbol_code(stock),
                points: walk.points,
                skipped_rows: walk.skipped_rows,
                date: (cursor.date != today).then(|| cursor.date.yyyymmdd()),
                truncated: walk.truncated.then_some(true),
                next_cursor: walk.next.and_then(|next| next_program_cursor(cursor.date, next)),
            }));
        }
        if let Err(err) = listed_stock(st, &code).await {
            let listed = st.listing().as_ref().is_none_or(|dir| dir.get(Symbol::Stock(stock)).is_some());
            if listed && let Some((resolved_date, points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
                let date = (resolved_date != today_str).then_some(resolved_date);
                return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None, next_cursor: None }));
            }
            return Err(err);
        }
        if use_cache {
            if let Some(points) = collected_today_program(st, stock, today, &today_str, now).await {
                return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date: None, truncated: None, next_cursor: None }));
            }
            if let Some(cached) = st.services().program_trades.get(stock, today, now) {
                return Ok(Json(api::ProgramTradeTimeline {
                    symbol: symbol_code(stock),
                    points: cached.points,
                    skipped_rows: cached.skipped_rows,
                    date: cached.shown_date,
                    truncated: cached.truncated.then_some(true),
                    next_cursor: cached.next_cursor,
                }));
            }
        }
        let cache_ticket = st.services().program_trades.ticket();
        if let Err(source_error) = require(st, Lookup::ProgramTrades, MarketFeature::ProgramTrades) {
            if let Some((resolved_date, points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
                let date = (resolved_date != today_str).then_some(resolved_date);
                return Ok(Json(api::ProgramTradeTimeline { symbol: symbol_code(stock), points, skipped_rows: 0, date, truncated: None, next_cursor: None }));
            }
            return Err(source_error);
        }
        let walk = match walk_program_trades(st.source_reads().source, stock, today, max_pages, target_rows, None).await {
            Ok(result) => result,
            Err(SourceError::Failed(failure)) if failure.kiwoom_unusable() => {
                if let Some((resolved_date, fallback_points)) = collected_program_fallback(st, stock, today, &today_str, now).await {
                    let date = (resolved_date != today_str).then_some(resolved_date);
                    return Ok(Json(api::ProgramTradeTimeline {
                        symbol: symbol_code(stock),
                        points: fallback_points,
                        skipped_rows: 0,
                        date,
                        truncated: None,
                        next_cursor: None,
                    }));
                }
                return Err(Lookup::ProgramTrades.failure(SourceError::Failed(failure).into(), st.clock().now()));
            }
            Err(err) => return Err(Lookup::ProgramTrades.failure(err.into(), st.clock().now())),
        };
        if !walk.points.is_empty() {
            let next_cursor = walk.next.clone().and_then(|next| next_program_cursor(today, next));
            if use_cache {
                st.services().program_trades.insert(
                    cache_ticket,
                    stock,
                    CachedProgramTrades {
                        date: today,
                        fetched_at: now,
                        points: walk.points.clone(),
                        skipped_rows: walk.skipped_rows,
                        truncated: walk.truncated,
                        next_cursor: next_cursor.clone(),
                        shown_date: None,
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
                next_cursor,
            }));
        }
        let fallback = collected_program_fallback(st, stock, today, &today_str, now).await.map(|(resolved_date, points)| ((resolved_date != today_str).then_some(resolved_date), points));
        if use_cache && st.source_budget().caches_empty_program_days() {
            let (shown_date, points) = fallback.clone().unwrap_or_default();
            st.services().program_trades.insert(cache_ticket, stock, CachedProgramTrades { date: today, fetched_at: now, points, skipped_rows: walk.skipped_rows, truncated: false, next_cursor: None, shown_date }, st.clock().now());
        }
        if let Some((date, fallback_points)) = fallback {
            return Ok(Json(api::ProgramTradeTimeline {
                symbol: symbol_code(stock),
                points: fallback_points,
                skipped_rows: walk.skipped_rows,
                date,
                truncated: None,
                next_cursor: None,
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
                date: Some(resolved_date.yyyymmdd()),
                truncated: fallback_walk.truncated.then_some(true),
                next_cursor: fallback_walk.next.and_then(|next| next_program_cursor(resolved_date, next)),
            }));
        }
        Ok(Json(api::ProgramTradeTimeline {
            symbol: symbol_code(stock),
            points: walk.points,
            skipped_rows: walk.skipped_rows,
            date: None,
            truncated: None,
            next_cursor: None,
        }))
    })
    .await
}

fn program_cursor_param(q: &HashMap<String, String>) -> Result<Option<ProgramTradesCursor>, ApiFailure> {
    q.get("cursor").map(|raw| ProgramTradesCursor::parse(raw).ok_or_else(|| ApiFailure::bad_request("cursor 형식이 올바르지 않습니다"))).transpose()
}

fn next_program_cursor(date: KstDate, next: Cursor) -> Option<String> {
    let next_key = next.as_str();
    (!next_key.is_empty()).then(|| ProgramTradesCursor { date, pin: None, next_key: next_key.to_owned() }.encode())
}

struct ProgramWalk {
    points: Vec<api::ProgramTradePoint>,
    skipped_rows: u32,
    truncated: bool,
    next: Option<Cursor>,
}

async fn walk_program_trades(
    source: &dyn MarketSource,
    stock: StockCode,
    date: KstDate,
    max_pages: usize,
    target_rows: Option<usize>,
    start: Option<Cursor>,
) -> Result<ProgramWalk, SourceError> {
    let (mut points, mut skipped_rows, mut truncated, mut next_page) = (Vec::new(), 0, false, None);
    let mut seen_keys: HashSet<Cursor> = start.iter().cloned().collect();
    let mut cont = start;
    for page_index in 0..max_pages {
        let priority = if page_index == 0 { Priority::Screen } else { Priority::ScreenBulk };
        let page = source.program_trades_page(stock, date, cont.clone(), priority).await?;
        points.extend(page.rows);
        skipped_rows += page.skipped;
        if target_rows.is_some_and(|limit| points.len() >= limit) {
            truncated = page.next.is_some();
            next_page = page.next;
            break;
        }
        match page.next {
            Some(next) if page_index + 1 == max_pages => {
                truncated = true;
                next_page = Some(next);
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
    Ok(ProgramWalk { points, skipped_rows, truncated, next: next_page })
}

async fn past_program_trades_fallback(
    source: &dyn MarketSource,
    stock: StockCode,
    today: KstDate,
    max_pages: usize,
    target_rows: Option<usize>,
) -> Option<(KstDate, ProgramWalk)> {
    let mut candidate = today;
    let mut checked = 0usize;
    while checked < MAX_PAST_PROGRAM_DAYS {
        candidate = candidate.add_days(-1);
        if matches!(candidate.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        checked += 1;
        match walk_program_trades(source, stock, candidate, max_pages, target_rows, None).await {
            Ok(walk) if !walk.points.is_empty() => return Some((candidate, walk)),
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
    match st.services().collected.program_day(paths, stock, today, today_str, None, now).await {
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
    match st.services().collected.program_day_or_latest(paths, stock, today, today_str, now).await {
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
            next_cursor: None,
            shown_date: None,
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
