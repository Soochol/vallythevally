use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::Extension;
use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, Period, StockCode, Symbol, TimeOfDay};

use crate::api;
use crate::bars::BarError;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, Lookup};
use crate::market_source::{DayRange, OverviewFeature, Priority, SourceError};
use crate::shared_data::CollectorPaths;

use super::aggregate::rollup_program_daily_bars;
use super::daily_cache::DEFAULT_DAILY_LOOKBACK_DAYS;
use super::handlers::{
    IntradayKind, ProgramAnswer, daily_date_bounds, format_yyyymmdd, internal_error, latest_collected_date, paths_enabled, symbol_code,
};
use super::summary_store::{self, ClosedSummaryRequest, DaySummary, SummaryColumns};
use super::types::{DailyProgramInput, MicroSeriesState, ProgramSeriesPage, WatchMicroPage, WatchMicroRow};
use super::{MAX_WATCH_MICRO_SYMBOLS, MicroSeriesCache, WON_PER_MILLION};

fn is_fallback_source_error(err: &SourceError) -> bool {
    matches!(
        err,
        SourceError::Failed(failure)
            if failure.kiwoom_unusable() || failure.reason == api::ApiErrorReason::UnsupportedBySource
    )
}

fn listed_for_source<H: CollectedHost>(st: &H, stock: StockCode) -> Result<bool, ApiFailure> {
    Ok(st.source_reads().listing()?.is_none_or(|directory| directory.get(Symbol::Stock(stock)).is_some()))
}

struct DailyFallbackQuery {
    paths: CollectorPaths,
    stock: StockCode,
    period: Period,
    from_date: Option<KstDate>,
    to_date: Option<KstDate>,
    now: KstTime,
}

pub(super) async fn program_series_daily<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    stock: StockCode,
    period: Period,
    from: Option<i64>,
    to: Option<i64>,
) -> Result<ProgramAnswer, ApiFailure> {
    let paths = st.collector_paths();
    let paths_active = paths_enabled(&paths);
    let (from_date, to_date) = daily_date_bounds(period, from, to);
    let now = st.clock().now();
    let today = now.kst_date();
    let overview = st
        .overview_source()
        .filter(|overview| overview.source.is_open() && overview.source.features().contains(OverviewFeature::StockProgramDaily));
    let overview = match overview {
        Some(overview) if listed_for_source(st, stock)? => Some(overview),
        _ => None,
    };
    if let Some(overview) = overview {
        let req_to = to_date.unwrap_or(today);
        let req_from = from_date.unwrap_or_else(|| {
            let lookback = req_to.add_days(-DEFAULT_DAILY_LOOKBACK_DAYS);
            period.bucket(KstTime::from_kst_civil(lookback, TimeOfDay::MIDNIGHT)).start().kst_date()
        });
        let req_from = st.source_budget().earliest_history(today).map_or(req_from, |earliest| req_from.max(earliest));
        let mut by_day: BTreeMap<KstDate, DailyProgramInput> = BTreeMap::new();
        if let Some(range) = DayRange::new(req_from, req_to) {
            let snapshot = st.services().daily_program.snapshot(stock, range, today, now);
            for row in snapshot.rows {
                by_day.insert(row.day.0, DailyProgramInput::from_kiwoom_day(&row));
            }
            for fetch_range in snapshot.missing {
                match overview.source.stock_program_daily(stock, fetch_range, now, Priority::Background).await {
                    Ok(history) => {
                        for row in &history.days {
                            if range.contains(row.day.0) {
                                by_day.insert(row.day.0, DailyProgramInput::from_kiwoom_day(row));
                            }
                        }
                        st.services().daily_program.insert_history(snapshot.ticket, stock, fetch_range, history, today, now);
                    }
                    Err(SourceError::UnknownSymbol) => {
                        st.services().daily_program.mark_exhausted(snapshot.ticket, stock, fetch_range, today, now);
                    }
                    Err(err) if is_fallback_source_error(&err) => {
                        return program_series_daily_fallback(st, cache, DailyFallbackQuery { paths, stock, period, from_date, to_date, now })
                            .await
                            .map(|Json(page)| ProgramAnswer::Local(page));
                    }
                    Err(err) => {
                        return Err(Lookup::ProgramDaily.failure(BarError::from(err), now));
                    }
                }
            }
        }
        let today_in_range = today >= req_from && today <= req_to;
        if paths_active && today_in_range {
            let today_str = format_yyyymmdd(today);
            let (collected, program_minutes) = cache
                .load_program_minutes(st, paths.clone(), stock, today, &today_str, now)
                .await
                .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
            if collected && !program_minutes.is_empty() {
                let (_, tick_minutes) = cache
                    .load_tick_minutes(st, paths, stock, today, &today_str, now)
                    .await
                    .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
                if let Some(live_today) = DailyProgramInput::from_live_day(today, &program_minutes, &tick_minutes) {
                    by_day.insert(today, live_today);
                }
            }
        }
        let inputs: Vec<DailyProgramInput> = by_day.into_values().collect();
        let points = rollup_program_daily_bars(&inputs, period);
        return Ok(ProgramAnswer::FromKiwoom(ProgramSeriesPage {
            symbol: symbol_code(stock),
            period: period.into(),
            state: MicroSeriesState::Ready,
            points,
        }));
    }
    program_series_daily_fallback(st, cache, DailyFallbackQuery { paths, stock, period, from_date, to_date, now })
        .await
        .map(|Json(page)| ProgramAnswer::Local(page))
}

async fn program_series_daily_fallback<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    query: DailyFallbackQuery,
) -> Result<Json<ProgramSeriesPage>, ApiFailure> {
    let DailyFallbackQuery { paths, stock, period, from_date, to_date, now } = query;
    let paths_active = paths_enabled(&paths);
    let today = now.kst_date();
    let daily_micro_configured = st.screener().is_some_and(crate::screener::Screener::has_daily_micro_dir);
    let (has_any_daily_micro, micro_rows) = match st.screener() {
        Some(screener) => screener
            .daily_micro_program_series(stock, from_date, to_date)
            .await
            .map_err(|e| internal_error("일별 프로그램 자료를 읽지 못했습니다", e))?,
        None => (false, Vec::new()),
    };
    if !paths_active && !daily_micro_configured && !has_any_daily_micro {
        return Ok(Json(ProgramSeriesPage {
            symbol: symbol_code(stock),
            period: period.into(),
            state: MicroSeriesState::Disabled,
            points: Vec::new(),
        }));
    }
    let today_in_range = from_date.is_none_or(|start| today >= start) && to_date.is_none_or(|end| today <= end);
    let has_today_in_micro = micro_rows.iter().any(|row| row.date == today);
    let mut inputs: Vec<DailyProgramInput> = micro_rows.into_iter().map(DailyProgramInput::from_daily_micro).collect();
    if paths_active && today_in_range && !has_today_in_micro {
        let today_str = format_yyyymmdd(today);
        let (collected, program_minutes) = cache
            .load_program_minutes(st, paths.clone(), stock, today, &today_str, now)
            .await
            .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
        if collected && !program_minutes.is_empty() {
            let (_, tick_minutes) = cache
                .load_tick_minutes(st, paths.clone(), stock, today, &today_str, now)
                .await
                .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
            if let Some(today_input) = DailyProgramInput::from_live_day(today, &program_minutes, &tick_minutes) {
                inputs.push(today_input);
            }
        }
    }
    let points = rollup_program_daily_bars(&inputs, period);
    let state = if !points.is_empty() || has_any_daily_micro {
        MicroSeriesState::Ready
    } else if paths_active {
        let available = st
            .services()
            .collected
            .program_days(paths, stock, now)
            .await
            .map_err(|e| internal_error("프로그램 수집 날짜 목록을 읽지 못했습니다", e))?;
        if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready }
    } else {
        MicroSeriesState::NotCollected
    };
    Ok(Json(ProgramSeriesPage { symbol: symbol_code(stock), period: period.into(), state, points }))
}

fn parse_watch_symbols(q: &HashMap<String, String>, max_symbols: usize) -> Result<Vec<StockCode>, ApiFailure> {
    let raw = q.get("symbols").map(String::as_str).unwrap_or("");
    let tokens: Vec<&str> = raw.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    if tokens.len() > max_symbols {
        return Err(ApiFailure::bad_request(format!("종목은 한 번에 {max_symbols}개까지입니다")));
    }
    let mut stocks = Vec::with_capacity(tokens.len());
    for token in tokens {
        let symbol = Symbol::parse(token).map_err(|e| ApiFailure::bad_request(format!("{e}: {token}")))?;
        if let Symbol::Stock(stock) = symbol
            && !stocks.contains(&stock)
        {
            stocks.push(stock);
        }
    }
    Ok(stocks)
}

async fn load_single_closed_summary<H: CollectedHost>(
    st: &H,
    paths: &CollectorPaths,
    stock: StockCode,
    date: KstDate,
    columns: SummaryColumns,
) -> Result<Option<summary_store::DaySummaryBuckets>, ApiFailure> {
    let loaded = summary_store::load_closed_summaries(ClosedSummaryRequest {
        store: st.services().collected.store(),
        paths,
        stock,
        closed_dates: &[date],
        non_closed_days: 0,
        columns,
        max_raw_days: 1,
    })
    .await
    .map_err(|err| match err {
        summary_store::SummaryLoadError::RawLimitExceeded => ApiFailure::bad_request("요약이 없는 닫힌 날 조회 한도를 넘었습니다"),
        summary_store::SummaryLoadError::Io(detail) => internal_error("분 요약 자료를 읽지 못했습니다", detail),
    })?;
    match loaded.days.into_values().next() {
        Some(DaySummary::Ready(buckets)) => Ok(Some(buckets)),
        Some(DaySummary::NoSummary) | None => Ok(None),
    }
}

async fn latest_program_net<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: CollectorPaths,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Result<Option<f64>, ApiFailure> {
    let (collected, minutes) = cache
        .load_program_minutes(st, paths.clone(), stock, today, today_str, now)
        .await
        .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
    if collected {
        return Ok(minutes.last().map(|bucket| bucket.net_buy_amount_million_won as f64));
    }
    let Some(latest) = latest_collected_date(st, &paths, stock, now, IntradayKind::Program).await? else {
        return Ok(None);
    };
    if latest < today
        && let Some(buckets) = load_single_closed_summary(st, &paths, stock, latest, SummaryColumns::ProgramWithTicks).await?
    {
        return Ok(buckets.program.last().map(|bucket| bucket.net_buy_amount_million_won as f64));
    }
    let latest_fmt = format_yyyymmdd(latest);
    let (_, latest_minutes) = cache
        .load_program_minutes(st, paths, stock, latest, &latest_fmt, now)
        .await
        .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
    Ok(latest_minutes.last().map(|bucket| bucket.net_buy_amount_million_won as f64))
}

async fn latest_whale_net<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: CollectorPaths,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Result<Option<f64>, ApiFailure> {
    let (collected, minutes) = cache
        .load_tick_minutes(st, paths.clone(), stock, today, today_str, now)
        .await
        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
    if collected {
        return Ok((!minutes.is_empty()).then(|| minutes.iter().map(|bucket| bucket.whale_won).sum::<i128>() as f64 / WON_PER_MILLION));
    }
    let Some(latest) = latest_collected_date(st, &paths, stock, now, IntradayKind::Ticks).await? else {
        return Ok(None);
    };
    if latest < today
        && let Some(buckets) = load_single_closed_summary(st, &paths, stock, latest, SummaryColumns::Ticks).await?
    {
        return Ok((!buckets.ticks.is_empty()).then(|| buckets.ticks.iter().map(|bucket| bucket.whale_won).sum::<i128>() as f64 / WON_PER_MILLION));
    }
    let latest_fmt = format_yyyymmdd(latest);
    let (_, latest_minutes) = cache
        .load_tick_minutes(st, paths, stock, latest, &latest_fmt, now)
        .await
        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
    Ok((!latest_minutes.is_empty()).then(|| latest_minutes.iter().map(|bucket| bucket.whale_won).sum::<i128>() as f64 / WON_PER_MILLION))
}

pub(super) async fn watch_micro<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MicroSeriesCache>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<WatchMicroPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let stocks = parse_watch_symbols(&q, st.source_budget().watch_symbols(MAX_WATCH_MICRO_SYMBOLS))?;
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(WatchMicroPage { state: MicroSeriesState::Disabled, rows: Vec::new() }));
        }
        if stocks.is_empty() {
            return Ok(Json(WatchMicroPage { state: MicroSeriesState::Ready, rows: Vec::new() }));
        }
        let now = st.clock().now();
        let today = now.kst_date();
        let today_str = format_yyyymmdd(today);
        let mut rows = Vec::with_capacity(stocks.len());
        for stock in stocks {
            let program_net_million_won = latest_program_net(st, &cache, paths.clone(), stock, today, &today_str, now).await?;
            let whale_net_million_won = latest_whale_net(st, &cache, paths.clone(), stock, today, &today_str, now).await?;
            if program_net_million_won.is_some() || whale_net_million_won.is_some() {
                rows.push(WatchMicroRow {
                    symbol: symbol_code(stock),
                    program_net_million_won,
                    whale_net_million_won,
                });
            }
        }
        Ok(Json(WatchMicroPage { state: MicroSeriesState::Ready, rows }))
    })
    .await
}
