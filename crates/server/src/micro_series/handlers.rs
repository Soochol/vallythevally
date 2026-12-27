use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use axum::Extension;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::{IntoResponse, Json, Response};
use domain::{KstDate, KstTime, Period, StockCode, Symbol, TimeOfDay};

use crate::api::{ApiErrorCode, BrokerDaySource, SymbolCode};
use crate::collected_host::CollectedHost;
use crate::http::ApiFailure;
use crate::market_source::stream::TradeSide;
use crate::shared_data::CollectorPaths;

use super::aggregate::{
    build_volume_profile, period_seconds, rollup_foreign_broker_day, rollup_program_day, rollup_tape_velocity_day, rollup_tick_cvd_day,
};
use super::daily_watch::program_series_daily;
use super::summary_store::{self, DaySummary, SummaryColumns};
use super::types::{
    ForeignBrokerSeriesPage, MicroSeriesState, ProgramSeriesPage, TapeVelocityPage, TickCvdPage, VolumeProfilePage,
};
use super::{ANSWERED_BY_KIWOOM, MAX_RANGE_DAYS, MAX_UNIX_SECS, MicroSeriesCache, TRADING_DAY_MINUTES};

const LAST_SECOND_OF_DAY: i64 = 86_399;

pub(super) enum ProgramAnswer {
    FromKiwoom(ProgramSeriesPage),
    Local(ProgramSeriesPage),
}

impl IntoResponse for ProgramAnswer {
    fn into_response(self) -> Response {
        match self {
            ProgramAnswer::FromKiwoom(page) => ([(ANSWERED_BY_KIWOOM, "1")], Json(page)).into_response(),
            ProgramAnswer::Local(page) => Json(page).into_response(),
        }
    }
}

struct MicroQuery {
    stock: StockCode,
    period: Period,
    period_secs: i64,
    from: Option<i64>,
    to: Option<i64>,
}

enum ProgramPeriod {
    Intraday { period: Period, period_secs: i64 },
    DailyOrHigher(Period),
}

struct ProgramQuery {
    stock: StockCode,
    period: ProgramPeriod,
    from: Option<i64>,
    to: Option<i64>,
}

#[derive(Clone, Copy)]
pub(super) enum IntradayKind {
    Ticks,
    Program,
    Brokers,
}

impl IntradayKind {
    fn summary_columns(self) -> SummaryColumns {
        match self {
            IntradayKind::Ticks => SummaryColumns::Ticks,
            IntradayKind::Program => SummaryColumns::ProgramWithTicks,
            IntradayKind::Brokers => SummaryColumns::Brokers,
        }
    }

    fn days_error_message(self) -> &'static str {
        match self {
            IntradayKind::Ticks => "체결 날짜 목록을 읽지 못했습니다",
            IntradayKind::Program => "프로그램 날짜 목록을 읽지 못했습니다",
            IntradayKind::Brokers => "거래원 날짜 목록을 읽지 못했습니다",
        }
    }

    fn invalid_date_message(self) -> &'static str {
        match self {
            IntradayKind::Ticks => "체결 날짜 형식이 잘못되었습니다",
            IntradayKind::Program => "프로그램 날짜 형식이 잘못되었습니다",
            IntradayKind::Brokers => "거래원 날짜 형식이 잘못되었습니다",
        }
    }
}

#[derive(Clone, Copy)]
enum SpanLimit {
    Points { period_secs: i64, max_points: i64 },
    Days(i64),
}

impl SpanLimit {
    fn check(self, span: i64) -> Result<(), ApiFailure> {
        match self {
            SpanLimit::Points { period_secs, max_points } => {
                let period_minutes = (period_secs / 60).max(1);
                let points_per_day = (TRADING_DAY_MINUTES / period_minutes).max(1);
                if span.saturating_mul(points_per_day) > max_points {
                    return Err(ApiFailure::bad_request(format!("조회 범위는 어림 {max_points}점까지입니다")));
                }
            }
            SpanLimit::Days(max_days) => {
                if span > max_days {
                    return Err(ApiFailure::bad_request(format!("조회 범위는 {max_days}일까지입니다")));
                }
            }
        }
        Ok(())
    }
}

fn validate_span(from: Option<i64>, to: Option<i64>, limit: SpanLimit) -> Result<(), ApiFailure> {
    if let (Some(start), Some(end)) = (from, to) {
        let from_date = KstTime::from_unix(start).kst_date();
        let to_date = KstTime::from_unix(end).kst_date();
        let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
        limit.check(span)?;
    }
    Ok(())
}

fn explicit_dates(from: Option<i64>, to: Option<i64>, now: KstTime, limit: SpanLimit) -> Result<Option<Vec<KstDate>>, ApiFailure> {
    match (from, to) {
        (Some(start), Some(end)) => Ok(Some(date_range(KstTime::from_unix(start).kst_date(), KstTime::from_unix(end).kst_date()))),
        (Some(start), None) => {
            let from_date = KstTime::from_unix(start).kst_date();
            let today = now.kst_date();
            let to_date = if from_date <= today { today } else { from_date };
            let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
            limit.check(span)?;
            Ok(Some(date_range(from_date, to_date)))
        }
        (None, Some(end)) => Ok(Some(vec![KstTime::from_unix(end).kst_date()])),
        (None, None) => Ok(None),
    }
}

fn parse_stock_and_range(
    code: &str,
    q: &HashMap<String, String>,
    index_error: &str,
) -> Result<(StockCode, Option<i64>, Option<i64>), ApiFailure> {
    let symbol = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(format!("{e}: {code}")))?;
    let Symbol::Stock(stock) = symbol else {
        return Err(ApiFailure::bad_request(format!("{index_error}: {code}")));
    };
    let from = parse_optional_unix(q, "from")?;
    let to = parse_optional_unix(q, "to")?;
    if let (Some(start), Some(end)) = (from, to)
        && start > end
    {
        return Err(ApiFailure::bad_request("from은 to보다 늦을 수 없습니다"));
    }
    Ok((stock, from, to))
}

fn parse_stock_and_period(code: &str, q: &HashMap<String, String>) -> Result<(StockCode, Period, Option<i64>, Option<i64>), ApiFailure> {
    let (stock, from, to) = parse_stock_and_range(code, q, "지수는 미세 수급 지표를 지원하지 않습니다")?;
    let period_raw = q.get("period").ok_or_else(|| ApiFailure::bad_request("period가 필요합니다"))?;
    let period = Period::parse(period_raw).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    Ok((stock, period, from, to))
}

fn parse_query(code: &str, q: &HashMap<String, String>, max_points: i64) -> Result<MicroQuery, ApiFailure> {
    let (stock, period, from, to) = parse_stock_and_period(code, q)?;
    let Some(period_secs) = period_seconds(period) else {
        let period_raw = q.get("period").map(String::as_str).unwrap_or("");
        return Err(ApiFailure::bad_request(format!("분봉 주기만 지원합니다: {period_raw}")));
    };
    validate_span(from, to, SpanLimit::Points { period_secs, max_points })?;
    Ok(MicroQuery { stock, period, period_secs, from, to })
}

fn parse_program_query(code: &str, q: &HashMap<String, String>, max_points: i64) -> Result<ProgramQuery, ApiFailure> {
    let (stock, period, from, to) = parse_stock_and_period(code, q)?;
    let period = match period_seconds(period) {
        Some(period_secs) => {
            validate_span(from, to, SpanLimit::Points { period_secs, max_points })?;
            ProgramPeriod::Intraday { period, period_secs }
        }
        None => ProgramPeriod::DailyOrHigher(period),
    };
    Ok(ProgramQuery { stock, period, from, to })
}

pub(super) fn daily_date_bounds(period: Period, from: Option<i64>, to: Option<i64>) -> (Option<KstDate>, Option<KstDate>) {
    let from_date = from.map(|s| period.bucket(KstTime::from_unix(s)).start().kst_date());
    let to_date = to.map(|s| period.bucket(KstTime::from_unix(s)).end().kst_date().add_days(-1));
    (from_date, to_date)
}

fn parse_optional_unix(q: &HashMap<String, String>, name: &str) -> Result<Option<i64>, ApiFailure> {
    q.get(name)
        .filter(|raw| !raw.is_empty())
        .map(|raw| {
            raw.parse::<i64>()
                .ok()
                .filter(|secs| (0..=MAX_UNIX_SECS).contains(secs))
                .ok_or_else(|| ApiFailure::bad_request(format!("{name}{} 0~{MAX_UNIX_SECS} 사이 Unix 초여야 합니다: {raw}", josa::particle(name, "은", "는"))))
        })
        .transpose()
}

pub(super) fn paths_enabled(paths: &CollectorPaths) -> bool {
    paths.hoga_dir().is_some() || paths.shared_dir().is_some()
}

fn date_range(from: KstDate, to: KstDate) -> Vec<KstDate> {
    let span = to.days_since_epoch() - from.days_since_epoch() + 1;
    (0..span).map(|offset| from.add_days(offset)).collect()
}

pub(super) fn format_yyyymmdd(date: KstDate) -> String {
    format!("{:04}{:02}{:02}", date.year(), date.month(), date.day())
}

pub(super) fn symbol_code(stock: StockCode) -> SymbolCode {
    SymbolCode(Symbol::Stock(stock).as_wire())
}

pub(super) fn internal_error(context: &str, detail: impl std::fmt::Display) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(ApiErrorCode::Internal, context)
}

async fn native_days<H: CollectedHost>(st: &H, paths: CollectorPaths, stock: StockCode, now: KstTime, kind: IntradayKind) -> Result<Vec<String>, ApiFailure> {
    match kind {
        IntradayKind::Ticks => st.services().collected.ticks_days(paths, stock, now).await,
        IntradayKind::Program => st.services().collected.program_days(paths, stock, now).await,
        IntradayKind::Brokers => st.services().collected.broker_days(paths, stock, now).await.map(|result| result.days),
    }
    .map_err(|e| internal_error(kind.days_error_message(), e))
}

async fn day_has_intraday_points<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: &CollectorPaths,
    stock: StockCode,
    date: KstDate,
    now: KstTime,
    kind: IntradayKind,
) -> Result<bool, ApiFailure> {
    let date_str = format_yyyymmdd(date);
    match kind {
        IntradayKind::Ticks => {
            let (_, minutes) = cache
                .load_tick_minutes(st, paths.clone(), stock, date, &date_str, now)
                .await
                .map_err(|e| internal_error("체결 자료를 읽지 못했습니다", e))?;
            Ok(!minutes.is_empty())
        }
        IntradayKind::Program => {
            let (_, minutes) = cache
                .load_program_minutes(st, paths.clone(), stock, date, &date_str, now)
                .await
                .map_err(|e| internal_error("프로그램 자료를 읽지 못했습니다", e))?;
            Ok(!minutes.is_empty())
        }
        IntradayKind::Brokers => {
            let (_, minutes) = cache
                .load_broker_minutes(st, paths.clone(), stock, date, &date_str, now)
                .await
                .map_err(|e| internal_error("거래원 자료를 읽지 못했습니다", e))?;
            Ok(!minutes.is_empty())
        }
    }
}

pub(super) async fn latest_collected_date<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: &CollectorPaths,
    stock: StockCode,
    now: KstTime,
    kind: IntradayKind,
) -> Result<Option<KstDate>, ApiFailure> {
    let available = native_days(st, paths.clone(), stock, now, kind).await?;
    let mut parsed_native = Vec::with_capacity(available.len());
    for date_str in &available {
        let date = KstDate::parse_yyyymmdd(date_str)
            .ok_or_else(|| internal_error(kind.invalid_date_message(), date_str))?;
        parsed_native.push(date);
    }
    let today = now.kst_date();
    if parsed_native.last().copied() == Some(today)
        && day_has_intraday_points(st, cache, paths, stock, today, now, kind).await?
    {
        return Ok(Some(today));
    }
    let summary_latest = summary_store::latest_summary_day(
        st.services().collected.store(),
        paths,
        stock,
        today,
        kind.summary_columns(),
    )
    .await
    .map_err(|e| internal_error("분 요약 최신 날짜를 읽지 못했습니다", e))?;
    for &date in parsed_native.iter().rev() {
        if summary_latest.is_some_and(|summary_day| date <= summary_day) {
            break;
        }
        if date == today {
            continue;
        }
        if day_has_intraday_points(st, cache, paths, stock, date, now, kind).await? {
            return Ok(Some(date));
        }
    }
    Ok(summary_latest.or_else(|| parsed_native.last().copied()))
}

async fn has_any_collected_day<H: CollectedHost>(
    st: &H,
    paths: &CollectorPaths,
    stock: StockCode,
    now: KstTime,
    kind: IntradayKind,
) -> Result<bool, ApiFailure> {
    if !native_days(st, paths.clone(), stock, now, kind).await?.is_empty() {
        return Ok(true);
    }
    let found = summary_store::latest_summary_day(
        st.services().collected.store(),
        paths,
        stock,
        now.kst_date(),
        kind.summary_columns(),
    )
    .await
    .map_err(|e| internal_error("분 요약 자료 여부를 확인하지 못했습니다", e))?;
    Ok(found.is_some())
}

struct PreparedIntraday {
    paths: CollectorPaths,
    now: KstTime,
    dates: Vec<KstDate>,
    summaries: BTreeMap<KstDate, DaySummary>,
    raw_days: usize,
}

enum IntradayPrep {
    State(MicroSeriesState),
    Ready(PreparedIntraday),
}

async fn prepare_intraday<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    query: &MicroQuery,
    kind: IntradayKind,
    allow_archive_only: bool,
) -> Result<IntradayPrep, ApiFailure> {
    let paths = st.collector_paths();
    if !(paths_enabled(&paths) || allow_archive_only && paths.archive_dir().is_some()) {
        return Ok(IntradayPrep::State(MicroSeriesState::Disabled));
    }
    let now = st.clock().now();
    let max_points = st.source_budget().micro_series_points();
    let limit = SpanLimit::Points { period_secs: query.period_secs, max_points };
    let dates = match explicit_dates(query.from, query.to, now, limit)? {
        Some(dates) => dates,
        None => match latest_collected_date(st, cache, &paths, query.stock, now, kind).await? {
            Some(latest) => vec![latest],
            None => return Ok(IntradayPrep::State(MicroSeriesState::NotCollected)),
        },
    };
    let (summaries, raw_days) = cache
        .load_closed_summaries(st, &paths, query.stock, &dates, now.kst_date(), kind.summary_columns())
        .await?;
    Ok(IntradayPrep::Ready(PreparedIntraday { paths, now, dates, summaries, raw_days }))
}

async fn finalize_empty_state<H: CollectedHost>(
    st: &H,
    paths: &CollectorPaths,
    stock: StockCode,
    now: KstTime,
    kind: IntradayKind,
) -> Result<MicroSeriesState, ApiFailure> {
    Ok(if has_any_collected_day(st, paths, stock, now, kind).await? {
        MicroSeriesState::Ready
    } else {
        MicroSeriesState::NotCollected
    })
}

async fn load_tick_series<H: CollectedHost, P>(
    st: &H,
    cache: &MicroSeriesCache,
    query: &MicroQuery,
    rollup: impl Fn(&[crate::shared_data::micro_minutes::TickMinuteBucket], Period, Option<i64>, Option<i64>) -> Vec<P>,
) -> Result<(MicroSeriesState, Vec<P>), ApiFailure> {
    let prep = match prepare_intraday(st, cache, query, IntradayKind::Ticks, false).await? {
        IntradayPrep::State(state) => return Ok((state, Vec::new())),
        IntradayPrep::Ready(prep) => prep,
    };
    let today = prep.now.kst_date();
    let mut any_collected = false;
    let mut points = Vec::new();
    for date in prep.dates {
        match prep.summaries.get(&date) {
            Some(DaySummary::Ready(buckets)) => {
                if buckets.has_symbol_rows {
                    any_collected = true;
                }
                if !buckets.ticks.is_empty() {
                    points.extend(rollup(&buckets.ticks, query.period, query.from, query.to));
                }
            }
            Some(DaySummary::NoSummary) | None => {
                if date > today {
                    continue;
                }
                let date_str = format_yyyymmdd(date);
                let (collected, minutes) = cache
                    .load_tick_minutes(st, prep.paths.clone(), query.stock, date, &date_str, prep.now)
                    .await
                    .map_err(|e| internal_error("체결 자료를 읽지 못했습니다", e))?;
                if collected {
                    any_collected = true;
                    points.extend(rollup(&minutes, query.period, query.from, query.to));
                }
            }
        }
    }
    if !any_collected {
        let state = finalize_empty_state(st, &prep.paths, query.stock, prep.now, IntradayKind::Ticks).await?;
        return Ok((state, Vec::new()));
    }
    Ok((MicroSeriesState::Ready, points))
}

pub(super) async fn tick_cvd<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MicroSeriesCache>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<TickCvdPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let query = parse_query(&code, &q, st.source_budget().micro_series_points())?;
        let (state, points) = load_tick_series(st, &cache, &query, rollup_tick_cvd_day).await?;
        Ok(Json(TickCvdPage { symbol: symbol_code(query.stock), period: query.period.into(), state, points }))
    })
    .await
}

pub(super) async fn tape_velocity<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MicroSeriesCache>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<TapeVelocityPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let query = parse_query(&code, &q, st.source_budget().micro_series_points())?;
        let (state, points) = load_tick_series(st, &cache, &query, rollup_tape_velocity_day).await?;
        Ok(Json(TapeVelocityPage { symbol: symbol_code(query.stock), period: query.period.into(), state, points }))
    })
    .await
}

async fn load_archive_broker_days<H: CollectedHost>(st: &H, archive_dir: &Path, stock: StockCode) -> Result<HashSet<String>, ApiFailure> {
    let store = Arc::clone(st.services().collected.store());
    let dir = archive_dir.to_path_buf();
    let stock_str = stock.as_str().to_owned();
    let days = tokio::task::spawn_blocking(move || store.archive().days_for_stock(&dir, &stock_str))
        .await
        .map_err(|e| internal_error("아카이브 거래원 날짜 확인 작업이 실패했습니다", e))?
        .map_err(|e| internal_error("아카이브 거래원 날짜를 읽지 못했습니다", e))?;
    Ok(days.into_iter().collect())
}

pub(super) async fn foreign_broker_series<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MicroSeriesCache>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<ForeignBrokerSeriesPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let query = parse_query(&code, &q, st.source_budget().micro_series_points())?;
        let prep = match prepare_intraday(st, &cache, &query, IntradayKind::Brokers, true).await? {
            IntradayPrep::State(state) => {
                return Ok(Json(ForeignBrokerSeriesPage {
                    symbol: symbol_code(query.stock),
                    period: query.period.into(),
                    state,
                    points: Vec::new(),
                }));
            }
            IntradayPrep::Ready(prep) => prep,
        };
        let needs_archive_lookup = prep.paths.archive_dir().is_some()
            && prep.dates.iter().any(|date| {
                matches!(prep.summaries.get(date), Some(DaySummary::Ready(buckets)) if buckets.brokers.is_empty())
            });
        let archive_days = match (needs_archive_lookup, prep.paths.archive_dir()) {
            (true, Some(dir)) => load_archive_broker_days(st, dir, query.stock).await?,
            _ => HashSet::new(),
        };
        if !archive_days.is_empty() {
            let archive_fallback_days = prep
                .dates
                .iter()
                .filter(|date| {
                    matches!(prep.summaries.get(date), Some(DaySummary::Ready(buckets)) if buckets.brokers.is_empty())
                        && archive_days.contains(&format_yyyymmdd(**date))
                })
                .count();
            let max_raw_days = st.source_budget().collected_days(MAX_RANGE_DAYS);
            if (prep.raw_days + archive_fallback_days) as i64 > max_raw_days {
                return Err(ApiFailure::bad_request(format!("요약이 없는 날 조회는 {max_raw_days}일까지입니다")));
            }
        }

        let today = prep.now.kst_date();
        let mut any_collected = false;
        let mut points = Vec::new();
        for date in prep.dates {
            match prep.summaries.get(&date) {
                Some(DaySummary::Ready(buckets)) => {
                    if !buckets.brokers.is_empty() {
                        any_collected = true;
                        points.extend(rollup_foreign_broker_day(&buckets.brokers, query.period, query.from, query.to));
                        continue;
                    }
                    let date_str = format_yyyymmdd(date);
                    if let Some(archive_dir) = prep.paths.archive_dir()
                        && archive_days.contains(&date_str)
                    {
                        let archive_paths = CollectorPaths::archive_only(archive_dir.to_path_buf());
                        let (collected, minutes) = cache
                            .load_broker_minutes(st, archive_paths, query.stock, date, &date_str, prep.now)
                            .await
                            .map_err(|e| internal_error("아카이브 거래원 자료를 읽지 못했습니다", e))?;
                        if collected {
                            any_collected = true;
                            points.extend(rollup_foreign_broker_day(&minutes, query.period, query.from, query.to));
                            continue;
                        }
                    }
                    if buckets.has_symbol_rows {
                        any_collected = true;
                    }
                }
                Some(DaySummary::NoSummary) | None => {
                    if date > today {
                        continue;
                    }
                    let date_str = format_yyyymmdd(date);
                    let (collected, minutes) = cache
                        .load_broker_minutes(st, prep.paths.clone(), query.stock, date, &date_str, prep.now)
                        .await
                        .map_err(|e| internal_error("거래원 자료를 읽지 못했습니다", e))?;
                    if collected {
                        any_collected = true;
                        points.extend(rollup_foreign_broker_day(&minutes, query.period, query.from, query.to));
                    }
                }
            }
        }
        let state = if any_collected {
            MicroSeriesState::Ready
        } else {
            finalize_empty_state(st, &prep.paths, query.stock, prep.now, IntradayKind::Brokers).await?
        };
        Ok(Json(ForeignBrokerSeriesPage { symbol: symbol_code(query.stock), period: query.period.into(), state, points }))
    })
    .await
}

fn covers_whole_day(date: KstDate, from: Option<i64>, to: Option<i64>) -> bool {
    let day_start = KstTime::from_kst_civil(date, TimeOfDay::MIDNIGHT).unix();
    from.is_none_or(|start| start <= day_start) && to.is_none_or(|end| end >= day_start + LAST_SECOND_OF_DAY)
}

pub(super) async fn volume_profile<H: CollectedHost>(
    State(st): State<Arc<H>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<VolumeProfilePage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let (stock, from, to) = parse_stock_and_range(&code, &q, "지수는 매물대 지표를 지원하지 않습니다")?;
        let day_limit = SpanLimit::Days(st.source_budget().collected_days(MAX_RANGE_DAYS));
        validate_span(from, to, day_limit)?;
        let bins_count = q
            .get("bins")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(32)
            .clamp(8, 120);
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(VolumeProfilePage {
                symbol: symbol_code(stock),
                state: MicroSeriesState::Disabled,
                bins: Vec::new(),
                poc_price: None,
                vah_price: None,
                val_price: None,
            }));
        }
        let now = st.clock().now();
        let dates = match explicit_dates(from, to, now, day_limit)? {
            Some(dates) => dates,
            None => {
                let available = st.services()
                    .collected
                    .ticks_days(paths.clone(), stock, now)
                    .await
                    .map_err(|e| internal_error("체결 날짜 목록을 읽지 못했습니다", e))?;
                let Some(latest_str) = available.last() else {
                    return Ok(Json(VolumeProfilePage {
                        symbol: symbol_code(stock),
                        state: MicroSeriesState::NotCollected,
                        bins: Vec::new(),
                        poc_price: None,
                        vah_price: None,
                        val_price: None,
                    }));
                };
                let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                    return Err(internal_error("체결 날짜 형식이 잘못되었습니다", latest_str));
                };
                vec![latest]
            }
        };
        let whole_days = dates.iter().copied().filter(|&date| covers_whole_day(date, from, to)).collect();
        let closed_volumes = st.services()
            .collected
            .closed_price_volumes(&paths, stock, whole_days)
            .await
            .map_err(|e| internal_error("체결 자료를 읽지 못했습니다", e))?;
        let mut any_collected = false;
        let mut raw_ticks: Vec<(u64, u64, u64)> = Vec::new();
        for date in dates {
            if let Some(volumes) = closed_volumes.get(&date) {
                any_collected = true;
                raw_ticks.extend(volumes.iter().map(|volume| (volume.price_won, volume.buy_qty, volume.sell_qty)));
                continue;
            }
            let date_str = format_yyyymmdd(date);
            let slice = st.services()
                .collected
                .ticks_day(paths.clone(), stock, date, &date_str, None, now)
                .await
                .map_err(|e| internal_error("체결 자료를 읽지 못했습니다", e))?;
            if slice.source == BrokerDaySource::None {
                continue;
            }
            any_collected = true;
            let day_start = KstTime::from_kst_civil(date, TimeOfDay::MIDNIGHT).unix();
            for tick in &slice.snapshots {
                let tick_unix = day_start + i64::from(tick.hhmmss.secs());
                if from.is_some_and(|start| tick_unix < start) || to.is_some_and(|end| tick_unix > end) {
                    continue;
                }
                let abs_qty = tick.signed_qty.unsigned_abs();
                let (buy_vol, sell_vol) = match tick.side() {
                    Some(TradeSide::Buy) => (abs_qty, 0),
                    Some(TradeSide::Sell) => (0, abs_qty),
                    None => (abs_qty / 2, abs_qty - abs_qty / 2),
                };
                raw_ticks.push((tick.price_won, buy_vol, sell_vol));
            }
        }
        if !any_collected {
            let available = st.services()
                .collected
                .ticks_days(paths, stock, now)
                .await
                .map_err(|e| internal_error("체결 날짜 목록을 읽지 못했습니다", e))?;
            let state = if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
            return Ok(Json(VolumeProfilePage {
                symbol: symbol_code(stock),
                state,
                bins: Vec::new(),
                poc_price: None,
                vah_price: None,
                val_price: None,
            }));
        }
        let (bins, poc_price, vah_price, val_price) = build_volume_profile(&raw_ticks, bins_count);
        Ok(Json(VolumeProfilePage {
            symbol: symbol_code(stock),
            state: MicroSeriesState::Ready,
            bins,
            poc_price,
            vah_price,
            val_price,
        }))
    })
    .await
}

pub(super) async fn program_series<H: CollectedHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MicroSeriesCache>>,
    AxumPath(code): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<ProgramAnswer, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let query = parse_program_query(&code, &q, st.source_budget().micro_series_points())?;
        match query.period {
            ProgramPeriod::Intraday { period, period_secs } => {
                program_series_intraday(st, &cache, MicroQuery { stock: query.stock, period, period_secs, from: query.from, to: query.to })
                    .await
                    .map(|Json(page)| ProgramAnswer::Local(page))
            }
            ProgramPeriod::DailyOrHigher(period) => {
                program_series_daily(st, &cache, query.stock, period, query.from, query.to).await
            }
        }
    })
    .await
}

async fn program_series_intraday<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    query: MicroQuery,
) -> Result<Json<ProgramSeriesPage>, ApiFailure> {
    let prep = match prepare_intraday(st, cache, &query, IntradayKind::Program, false).await? {
        IntradayPrep::State(state) => {
            return Ok(Json(ProgramSeriesPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state,
                points: Vec::new(),
            }));
        }
        IntradayPrep::Ready(prep) => prep,
    };
    let today = prep.now.kst_date();
    let mut any_collected = false;
    let mut points = Vec::new();
    for date in prep.dates {
        match prep.summaries.get(&date) {
            Some(DaySummary::Ready(buckets)) => {
                if buckets.has_symbol_rows {
                    any_collected = true;
                }
                if !buckets.program.is_empty() {
                    points.extend(rollup_program_day(&buckets.program, &buckets.ticks, query.period, query.from, query.to));
                }
            }
            Some(DaySummary::NoSummary) | None => {
                if date > today {
                    continue;
                }
                let date_str = format_yyyymmdd(date);
                let (collected, program_minutes) = cache
                    .load_program_minutes(st, prep.paths.clone(), query.stock, date, &date_str, prep.now)
                    .await
                    .map_err(|e| internal_error("프로그램 자료를 읽지 못했습니다", e))?;
                if collected {
                    any_collected = true;
                    let (_, tick_minutes) = cache
                        .load_tick_minutes(st, prep.paths.clone(), query.stock, date, &date_str, prep.now)
                        .await
                        .map_err(|e| internal_error("체결 자료를 읽지 못했습니다", e))?;
                    points.extend(rollup_program_day(&program_minutes, &tick_minutes, query.period, query.from, query.to));
                }
            }
        }
    }
    let state = if any_collected {
        MicroSeriesState::Ready
    } else {
        finalize_empty_state(st, &prep.paths, query.stock, prep.now, IntradayKind::Program).await?
    };
    Ok(Json(ProgramSeriesPage { symbol: symbol_code(query.stock), period: query.period.into(), state, points }))
}
