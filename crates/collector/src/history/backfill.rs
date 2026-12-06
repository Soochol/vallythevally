use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::{Feed, KstDate, StockCode, Venue};
use futures::stream::{self, StreamExt};
use server::history::{
    CreditDay, DailyBar, FillBound, ForeignHoldingDay, HistoryError, HistoryWriter, InvestorDay, MinuteBar, MinuteDay, MinuteOfDay, ProgramDay,
    Series,
};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::backfill_plan::{
    STAGE_FLOW_FINAL_DAYS, STAGE_MEDIUM_DAYS, STAGE_MINUTE_FINAL_DAYS, STAGE_SHALLOW_DAYS, index_feeds, is_series_covered, merge_fill,
    stock_flow_series_ordered, stock_ohlcv_feeds_ordered,
};
pub use crate::history::backfill_plan::{compute_backfill_status, import_screener_copy, load_turnover_order};
use crate::history::client::FetchError;
use crate::history::run::{FetchContext, UniverseStock};
use crate::history::schedule::{in_working_window, is_observation_day, observation_days_back};
use crate::history::status::BackfillStatus;
use crate::history::wire::{
    HistoryCursor, HistoryFetchRequest, HistoryFetchResponse, HistoryPayload, HistoryRequestKind, WireInvestorSide, WireInvestorUnit, WireMarket,
    WireVenue,
};

const MAX_LANE_LOST_RESTARTS: usize = 3;

#[derive(Clone, Copy)]
pub struct BackfillScope<'a> {
    pub calendar: &'a Calendar,
    pub data_dir: &'a Path,
    pub shared_dir: &'a Path,
    pub universe: &'a [UniverseStock],
    pub latest_closed_day: KstDate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackfillOutcome {
    Complete(BackfillStatus),
    DailyLimitReached { status: BackfillStatus, message: String },
    WindowClosed(BackfillStatus),
    Shutdown(BackfillStatus),
}

enum StepError {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
    Aborted,
    Failed(String),
}

enum BackfillStop {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
}

impl BackfillStop {
    fn is_daily_limit(&self) -> bool {
        matches!(self, BackfillStop::DailyLimit(_))
    }

    fn into_outcome(self, status: BackfillStatus) -> BackfillOutcome {
        match self {
            BackfillStop::DailyLimit(message) => BackfillOutcome::DailyLimitReached { status, message },
            BackfillStop::WindowClosed => BackfillOutcome::WindowClosed(status),
            BackfillStop::Shutdown => BackfillOutcome::Shutdown(status),
        }
    }
}

#[derive(Clone, Copy)]
struct BackfillEnv<'a> {
    writer: &'a HistoryWriter,
    ctx: &'a FetchContext<'a>,
    calendar: &'a Calendar,
    latest_closed_day: KstDate,
}

struct PagedSeriesSpec {
    series: Series,
    kind: HistoryRequestKind,
    target_day: Option<KstDate>,
    existing: Option<FillBound>,
    fallback_day: KstDate,
}

struct ParsedPage<Row> {
    rows: Vec<Row>,
    empty_response: bool,
    page_oldest: Option<KstDate>,
    filtered_oldest: Option<KstDate>,
}

fn check_can_continue(
    calendar: &Calendar,
    ctx: &FetchContext<'_>,
    shutdown: &watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<(), StepError> {
    if aborted.load(Ordering::Relaxed) {
        return Err(StepError::Aborted);
    }
    if *shutdown.borrow() {
        return Err(StepError::Shutdown);
    }
    if !in_working_window(calendar, ctx.clock.now()) {
        return Err(StepError::WindowClosed);
    }
    Ok(())
}

fn earliest_fill_bound(oldest_seen: Option<KstDate>, existing: Option<FillBound>, fallback: KstDate) -> FillBound {
    let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => fallback,
    };
    FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
}

fn store_err(err: HistoryError) -> StepError {
    StepError::Failed(err.to_string())
}

fn parse_dated_rows<W, T>(
    rows: Vec<W>,
    empty_response: bool,
    existing: Option<FillBound>,
    day_of: fn(&T) -> KstDate,
) -> Result<ParsedPage<T>, StepError>
where
    T: TryFrom<W, Error = String>,
{
    let mut parsed = Vec::with_capacity(rows.len());
    let mut page_oldest: Option<KstDate> = None;
    let mut filtered_oldest: Option<KstDate> = None;
    for wire_row in rows {
        let row = T::try_from(wire_row).map_err(StepError::Failed)?;
        let day = day_of(&row);
        page_oldest = Some(page_oldest.map_or(day, |prev| prev.min(day)));
        if existing.is_none_or(|b| day <= b.filled_from) {
            filtered_oldest = Some(filtered_oldest.map_or(day, |prev| prev.min(day)));
            parsed.push(row);
        }
    }
    Ok(ParsedPage { rows: parsed, empty_response, page_oldest, filtered_oldest })
}

fn collect_minute_days(
    page_days: BTreeMap<KstDate, BTreeMap<MinuteOfDay, MinuteBar>>,
    filter_before: Option<FillBound>,
) -> Result<Vec<MinuteDay>, StepError> {
    let mut minute_days = Vec::with_capacity(page_days.len());
    for (day, bars_map) in page_days {
        if filter_before.is_some_and(|bound| day > bound.filled_from) {
            continue;
        }
        let bars: Vec<MinuteBar> = bars_map.into_values().collect();
        if !bars.is_empty() {
            minute_days.push(MinuteDay::new(day, bars).map_err(store_err)?);
        }
    }
    Ok(minute_days)
}

impl BackfillEnv<'_> {
    async fn backfill_paged_rows<Row, Parse, Write, WriteFut>(
        self,
        spec: PagedSeriesSpec,
        mut shutdown: watch::Receiver<bool>,
        aborted: &AtomicBool,
        mut parse_page: Parse,
        mut write_rows: Write,
    ) -> (Option<FillBound>, Result<(), StepError>)
    where
        Parse: FnMut(HistoryFetchResponse) -> Result<ParsedPage<Row>, StepError>,
        Write: FnMut(Vec<Row>, FillBound) -> WriteFut,
        WriteFut: Future<Output = Result<(), HistoryError>>,
    {
        let mut current = spec.existing;
        let result: Result<(), StepError> = async {
            'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
                let mut cursor: Option<HistoryCursor> = None;
                let mut oldest_seen: Option<KstDate> = None;
                loop {
                    check_can_continue(self.calendar, self.ctx, &shutdown, aborted)?;
                    let req = HistoryFetchRequest { kind: spec.kind.clone(), cursor };
                    match self.ctx.fetch(&req, &mut shutdown).await {
                        Ok(response) => {
                            let next = response.next.clone();
                            let parsed = parse_page(response)?;
                            if let Some(oldest) = parsed.page_oldest {
                                oldest_seen = Some(oldest_seen.map_or(oldest, |prev| prev.min(oldest)));
                            }
                            let reached_end = parsed.empty_response || next.is_none();
                            let reached_target = spec.target_day.is_some_and(|t| parsed.page_oldest.is_some_and(|o| o <= t));
                            if reached_end || reached_target {
                                let bound = if reached_end {
                                    earliest_fill_bound(oldest_seen, spec.existing, spec.fallback_day)
                                } else {
                                    let target = spec.target_day.unwrap();
                                    FillBound { filled_from: oldest_seen.map_or(target, |o| o.min(target)), earliest: None }
                                };
                                if parsed.rows.is_empty() {
                                    self.writer.extend_fill(spec.series, bound).await.map_err(store_err)?;
                                } else {
                                    write_rows(parsed.rows, bound).await.map_err(store_err)?;
                                }
                                current = Some(merge_fill(current, bound));
                                return Ok(());
                            }
                            if let Some(min_day) = parsed.filtered_oldest {
                                let bound = FillBound { filled_from: min_day, earliest: None };
                                write_rows(parsed.rows, bound).await.map_err(store_err)?;
                                current = Some(merge_fill(current, bound));
                            }
                            cursor = next;
                        }
                        Err(FetchError::UnknownSymbol) => {
                            let earliest_day = spec.existing.map_or(spec.fallback_day, |b| b.filled_from);
                            let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                            self.writer.extend_fill(spec.series, bound).await.map_err(store_err)?;
                            current = Some(merge_fill(current, bound));
                            return Ok(());
                        }
                        Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                        Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                        Err(err) => return Err(StepError::Failed(err.to_string())),
                    }
                }
            }
            Err(StepError::Failed("백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
        }
        .await;
        (current, result)
    }
}

fn feed_request_kind(feed: Feed, existing: Option<FillBound>, latest_closed_day: KstDate, minute: bool) -> (KstDate, HistoryRequestKind) {
    let base_day = match feed {
        Feed::Stock(_, _) => latest_closed_day,
        Feed::Index(_) => existing.map_or(latest_closed_day, |b| b.filled_from),
    };
    let kind = match (feed, minute) {
        (Feed::Stock(code, venue), true) => HistoryRequestKind::Minute { code: code.as_str().to_owned(), venue: venue.into(), base: base_day.yyyymmdd() },
        (Feed::Index(code), true) => HistoryRequestKind::IndexMinute { code: code.as_str().to_owned(), base: base_day.yyyymmdd() },
        (Feed::Stock(code, venue), false) => HistoryRequestKind::Daily { code: code.as_str().to_owned(), venue: venue.into(), base: base_day.yyyymmdd() },
        (Feed::Index(code), false) => HistoryRequestKind::IndexDaily { code: code.as_str().to_owned(), base: base_day.yyyymmdd() },
    };
    (base_day, kind)
}

async fn backfill_minute_feed(
    env: BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    existing: Option<FillBound>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), StepError>) {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = env;
    let series = Series::Minute(feed);
    let mut current = existing;
    let (base_day, kind) = feed_request_kind(feed, existing, latest_closed_day, true);

    let result: Result<(), StepError> = async {
        'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
            let mut cursor: Option<HistoryCursor> = None;
            let mut pending_day: Option<(KstDate, BTreeMap<MinuteOfDay, MinuteBar>)> = None;
            let mut oldest_seen: Option<KstDate> = None;
            loop {
                check_can_continue(calendar, ctx, &shutdown, aborted)?;
                let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                match ctx.fetch(&req, &mut shutdown).await {
                    Ok(response) => {
                        let (rows, empty_response) = match response.payload {
                            HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
                            other => return Err(StepError::Failed(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
                        };
                        let mut page_days: BTreeMap<KstDate, BTreeMap<MinuteOfDay, MinuteBar>> = BTreeMap::new();
                        let mut page_oldest: Option<KstDate> = None;
                        for wire_row in rows {
                            let (day, bar) = <(KstDate, MinuteBar)>::try_from(wire_row).map_err(StepError::Failed)?;
                            page_oldest = Some(page_oldest.map_or(day, |prev| prev.min(day)));
                            oldest_seen = Some(oldest_seen.map_or(day, |prev| prev.min(day)));
                            page_days.entry(day).or_default().entry(bar.minute()).or_insert(bar);
                        }
                        if let Some((pending_date, pending_bars)) = pending_day.take() {
                            let entry = page_days.entry(pending_date).or_default();
                            for (minute, bar) in pending_bars {
                                entry.entry(minute).or_insert(bar);
                            }
                        }

                        let reached_end = empty_response || response.next.is_none();
                        let reached_target = target_day.is_some_and(|t| page_oldest.is_some_and(|o| o < t));
                        if reached_end || reached_target {
                            let minute_days = collect_minute_days(page_days, None)?;
                            let bound = if reached_end {
                                earliest_fill_bound(oldest_seen, existing, base_day)
                            } else {
                                let target = target_day.unwrap();
                                FillBound { filled_from: oldest_seen.map_or(target, |o| o.min(target)), earliest: None }
                            };
                            if minute_days.is_empty() {
                                writer.extend_fill(series, bound).await.map_err(store_err)?;
                            } else {
                                writer.put_minute_days_and_extend(feed, &minute_days, bound).await.map_err(store_err)?;
                            }
                            current = Some(merge_fill(current, bound));
                            return Ok(());
                        }

                        if let Some((oldest_key, oldest_bars)) = page_days.pop_first() {
                            pending_day = Some((oldest_key, oldest_bars));
                        }
                        let flush_days = collect_minute_days(page_days, existing)?;
                        if let Some(first) = flush_days.first() {
                            let bound = FillBound { filled_from: first.day(), earliest: None };
                            writer.put_minute_days_and_extend(feed, &flush_days, bound).await.map_err(store_err)?;
                            current = Some(merge_fill(current, bound));
                        }
                        cursor = response.next;
                    }
                    Err(FetchError::UnknownSymbol) => {
                        let earliest_day = existing.map_or(base_day, |b| b.filled_from);
                        let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                        writer.extend_fill(series, bound).await.map_err(store_err)?;
                        current = Some(merge_fill(current, bound));
                        return Ok(());
                    }
                    Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                    Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                    Err(err) => return Err(StepError::Failed(err.to_string())),
                }
            }
        }
        Err(StepError::Failed("분봉 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
    }
    .await;
    (current, result)
}

async fn backfill_daily_feed(
    env: BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    existing: Option<FillBound>,
    shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), StepError>) {
    let (base_day, kind) = feed_request_kind(feed, existing, env.latest_closed_day, false);
    let spec = PagedSeriesSpec { series: Series::Daily(feed), kind, target_day, existing, fallback_day: base_day };
    env.backfill_paged_rows(
        spec,
        shutdown,
        aborted,
        |response| {
            let (rows, empty_response) = match response.payload {
                HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                other => return Err(StepError::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
            };
            let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
            let mut page_oldest: Option<KstDate> = None;
            for wire_row in rows {
                let bar = DailyBar::try_from(wire_row).map_err(StepError::Failed)?;
                page_oldest = Some(page_oldest.map_or(bar.day, |prev| prev.min(bar.day)));
                by_day.entry(bar.day).or_insert(bar);
            }
            let filtered: Vec<DailyBar> = by_day.into_values().filter(|bar| existing.is_none_or(|b| bar.day <= b.filled_from)).collect();
            let filtered_oldest = filtered.first().map(|bar| bar.day);
            Ok(ParsedPage { rows: filtered, empty_response, page_oldest, filtered_oldest })
        },
        |bars, bound| async move { env.writer.put_daily_bars_and_extend(feed, &bars, bound).await },
    )
    .await
}

async fn backfill_investor_series(
    env: BackfillEnv<'_>,
    code: StockCode,
    venue: Venue,
    target_day: KstDate,
    existing: Option<FillBound>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), StepError>) {
    let series = Series::Investor(code, venue);
    let start_dt = existing.map_or(env.latest_closed_day, |b| b.filled_from);
    let combos = [
        (WireInvestorSide::Buy, WireInvestorUnit::Amount),
        (WireInvestorSide::Buy, WireInvestorUnit::Quantity),
        (WireInvestorSide::Sell, WireInvestorUnit::Amount),
        (WireInvestorSide::Sell, WireInvestorUnit::Quantity),
    ];

    let mut current = existing;
    let result: Result<(), StepError> = async {
        let mut all_rows: Vec<InvestorDay> = Vec::new();
        let mut oldest_seen: Option<KstDate> = None;
        let mut all_reached_end = true;

        for (side, unit) in combos {
            let kind = HistoryRequestKind::InvestorHistory {
                code: code.as_str().to_owned(),
                venue: venue.into(),
                dt: start_dt.yyyymmdd(),
                side,
                unit,
            };
            let mut combo_finished = false;
            let mut combo_reached_end = false;
            'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
                let mut cursor: Option<HistoryCursor> = None;
                let mut combo_rows: Vec<InvestorDay> = Vec::new();
                loop {
                    check_can_continue(env.calendar, env.ctx, &shutdown, aborted)?;
                    let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                    match env.ctx.fetch(&req, &mut shutdown).await {
                        Ok(response) => {
                            let (rows, empty_response) = match response.payload {
                                HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                                other => return Err(StepError::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                            };
                            let mut page_oldest: Option<KstDate> = None;
                            for wire_row in rows {
                                let row = InvestorDay::try_from(wire_row).map_err(StepError::Failed)?;
                                page_oldest = Some(page_oldest.map_or(row.day, |prev| prev.min(row.day)));
                                oldest_seen = Some(oldest_seen.map_or(row.day, |prev| prev.min(row.day)));
                                combo_rows.push(row);
                            }
                            let reached_end = empty_response || response.next.is_none();
                            if reached_end || page_oldest.is_some_and(|oldest| oldest <= target_day) {
                                combo_reached_end = reached_end;
                                all_rows.extend(combo_rows);
                                combo_finished = true;
                                break 'attempt;
                            }
                            cursor = response.next;
                        }
                        Err(FetchError::UnknownSymbol) => {
                            combo_reached_end = true;
                            combo_finished = true;
                            break 'attempt;
                        }
                        Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                        Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                        Err(err) => return Err(StepError::Failed(err.to_string())),
                    }
                }
            }
            if !combo_finished {
                return Err(StepError::Failed("투자자 백필 연속조회 재시도 한도를 넘었습니다".to_owned()));
            }
            all_reached_end &= combo_reached_end;
        }

        let bound = if all_reached_end {
            earliest_fill_bound(oldest_seen, existing, start_dt)
        } else {
            FillBound { filled_from: oldest_seen.map_or(target_day, |o| o.min(target_day)), earliest: None }
        };
        if all_rows.is_empty() {
            env.writer.extend_fill(series, bound).await.map_err(store_err)?;
        } else {
            env.writer.put_investor_days_and_extend(code, venue, &all_rows, bound).await.map_err(store_err)?;
        }
        current = Some(merge_fill(existing, bound));
        Ok(())
    }
    .await;
    (current, result)
}

async fn fetch_program_day_scan(
    env: BackfillEnv<'_>,
    day: KstDate,
    scan: (WireMarket, WireVenue, Venue),
    universe_nxt_map: &HashMap<StockCode, bool>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<(Vec<(StockCode, Venue, ProgramDay)>, bool), StepError> {
    let (market, wire_venue, venue) = scan;
    let kind = HistoryRequestKind::ProgramDaily { market, venue: wire_venue, dt: day.yyyymmdd() };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut scan_rows = Vec::new();
        let mut any_raw_rows = false;
        loop {
            check_can_continue(env.calendar, env.ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match env.ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::ProgramDaily { rows, empty_response } => (rows, empty_response),
                        other => return Err(StepError::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
                    };
                    any_raw_rows |= !empty_response && response.raw_row_count > 0;
                    for wire_row in rows {
                        let (code, row) = <(StockCode, ProgramDay)>::try_from(wire_row).map_err(StepError::Failed)?;
                        if universe_nxt_map.get(&code).is_some_and(|&nxt| venue == Venue::Krx || nxt) {
                            scan_rows.push((code, venue, row));
                        }
                    }
                    if empty_response || response.next.is_none() {
                        return Ok((scan_rows, any_raw_rows));
                    }
                    cursor = response.next;
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                Err(err) => return Err(StepError::Failed(err.to_string())),
            }
        }
    }
    Err(StepError::Failed("프로그램 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn extend_program_progress(
    writer: &HistoryWriter,
    expected: &[(StockCode, Venue)],
    progress: &mut BTreeMap<Series, FillBound>,
    bound: FillBound,
) -> Result<(), StepError> {
    let fills: Vec<(Series, FillBound)> = expected.iter().map(|&(code, venue)| (Series::Program(code, venue), bound)).collect();
    writer.extend_fill_batch(&fills).await.map_err(store_err)?;
    for &(code, venue) in expected {
        let series = Series::Program(code, venue);
        progress.insert(series, merge_fill(progress.get(&series).copied(), bound));
    }
    Ok(())
}

async fn backfill_program_stage(
    env: BackfillEnv<'_>,
    ordered: &[UniverseStock],
    target_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &watch::Receiver<bool>,
) -> Result<(), StepError> {
    let expected = stock_flow_series_ordered(ordered);
    if expected.is_empty() {
        return Ok(());
    }
    let universe_nxt_map: HashMap<StockCode, bool> = ordered.iter().map(|s| (s.code, s.nxt_enabled)).collect();
    let scans = [
        (WireMarket::Kospi, WireVenue::Krx, Venue::Krx),
        (WireMarket::Kospi, WireVenue::Combined, Venue::Combined),
        (WireMarket::Kosdaq, WireVenue::Krx, Venue::Krx),
        (WireMarket::Kosdaq, WireVenue::Combined, Venue::Combined),
    ];

    let mut day = env.latest_closed_day;
    let mut consecutive_empty_days = 0usize;
    let mut oldest_non_empty: Option<KstDate> = expected
        .iter()
        .filter_map(|&(code, venue)| progress.get(&Series::Program(code, venue)).map(|b| b.filled_from))
        .min();

    while day >= target_day {
        if is_observation_day(env.calendar, day) {
            let all_covered = expected.iter().all(|&(code, venue)| {
                progress
                    .get(&Series::Program(code, venue))
                    .is_some_and(|bound| bound.earliest.is_some() || bound.filled_from <= day)
            });
            if !all_covered {
                let aborted = Arc::new(AtomicBool::new(false));
                let mut results = stream::iter(scans)
                    .map(|scan| {
                        let rx = shutdown.clone();
                        let aborted = Arc::clone(&aborted);
                        let nxt_map = &universe_nxt_map;
                        async move { fetch_program_day_scan(env, day, scan, nxt_map, rx, &aborted).await }
                    })
                    .buffer_unordered(env.ctx.max_in_flight);

                let mut day_rows: Vec<(StockCode, Venue, ProgramDay)> = Vec::new();
                let mut any_raw_rows = false;
                let mut first_error: Option<StepError> = None;

                while let Some(res) = results.next().await {
                    match res {
                        Ok((rows, raw)) => {
                            day_rows.extend(rows);
                            any_raw_rows |= raw;
                        }
                        Err(StepError::Aborted) => {}
                        Err(err) => {
                            aborted.store(true, Ordering::Relaxed);
                            if first_error.is_none() {
                                first_error = Some(err);
                            }
                        }
                    }
                }
                if let Some(err) = first_error {
                    return Err(err);
                }

                if any_raw_rows {
                    consecutive_empty_days = 0;
                    oldest_non_empty = Some(oldest_non_empty.map_or(day, |prev| prev.min(day)));
                    if !day_rows.is_empty() {
                        env.writer.put_program_days_batch(&day_rows).await.map_err(store_err)?;
                    }
                    extend_program_progress(env.writer, &expected, progress, FillBound { filled_from: day, earliest: None }).await?;
                } else {
                    consecutive_empty_days += 1;
                    let (bound, stop_here) = if consecutive_empty_days >= 2 {
                        let earliest_day = oldest_non_empty.unwrap_or(day);
                        (FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }, true)
                    } else {
                        (FillBound { filled_from: day, earliest: None }, false)
                    };
                    extend_program_progress(env.writer, &expected, progress, bound).await?;
                    if stop_here {
                        break;
                    }
                }
            }
        }
        day = day.add_days(-1);
    }

    Ok(())
}

async fn backfill_foreign_stock(
    env: BackfillEnv<'_>,
    code: StockCode,
    target_day: KstDate,
    existing: Option<FillBound>,
    shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), StepError>) {
    let spec = PagedSeriesSpec {
        series: Series::ForeignHolding(code),
        kind: HistoryRequestKind::ForeignHolding { code: code.as_str().to_owned() },
        target_day: Some(target_day),
        existing,
        fallback_day: env.latest_closed_day,
    };
    env.backfill_paged_rows(
        spec,
        shutdown,
        aborted,
        |response| {
            env.ctx.record_ka10008_page_rows(response.raw_row_count);
            let (rows, empty_response) = match response.payload {
                HistoryPayload::ForeignHolding { rows, empty_response } => (rows, empty_response),
                other => return Err(StepError::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
            };
            parse_dated_rows(rows, empty_response, existing, |row: &ForeignHoldingDay| row.day)
        },
        |rows, bound| async move { env.writer.put_foreign_days_and_extend(code, &rows, bound).await },
    )
    .await
}

async fn backfill_credit_stock(
    env: BackfillEnv<'_>,
    code: StockCode,
    target_day: KstDate,
    existing: Option<FillBound>,
    shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), StepError>) {
    let start_dt = existing.map_or(env.latest_closed_day, |b| b.filled_from);
    let spec = PagedSeriesSpec {
        series: Series::Credit(code),
        kind: HistoryRequestKind::CreditBalance { code: code.as_str().to_owned(), qry_dt: start_dt.yyyymmdd() },
        target_day: Some(target_day),
        existing,
        fallback_day: start_dt,
    };
    env.backfill_paged_rows(
        spec,
        shutdown,
        aborted,
        |response| {
            let (rows, empty_response) = match response.payload {
                HistoryPayload::CreditBalance { rows, empty_response } => (rows, empty_response),
                other => return Err(StepError::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
            };
            parse_dated_rows(rows, empty_response, existing, |row: &CreditDay| row.day)
        },
        |rows, bound| async move { env.writer.put_credit_days_and_extend(code, &rows, bound).await },
    )
    .await
}

async fn run_concurrent_backfill<I, Fetch, Fut>(
    items: Vec<(Series, I)>,
    target_day: Option<KstDate>,
    max_in_flight: usize,
    stage: &str,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &watch::Receiver<bool>,
    fetch: Fetch,
) -> Option<BackfillStop>
where
    Fetch: Fn(I, Option<FillBound>, watch::Receiver<bool>, Arc<AtomicBool>) -> Fut,
    Fut: Future<Output = (Option<FillBound>, Result<(), StepError>)>,
{
    let pending: Vec<(Series, I, Option<FillBound>)> = items
        .into_iter()
        .filter(|(series, _)| !is_series_covered(progress, *series, target_day))
        .map(|(series, item)| (series, item, progress.get(&series).copied()))
        .collect();
    if pending.is_empty() {
        return None;
    }

    let aborted = Arc::new(AtomicBool::new(false));
    let mut stop: Option<BackfillStop> = None;

    let mut results = stream::iter(pending)
        .map(|(series, item, existing)| {
            let fut = fetch(item, existing, shutdown.clone(), Arc::clone(&aborted));
            async move { (series, fut.await) }
        })
        .buffer_unordered(max_in_flight);

    while let Some((series, (updated_bound, result))) = results.next().await {
        if let Some(bound) = updated_bound {
            progress.insert(series, bound);
        }
        match result {
            Ok(()) | Err(StepError::Aborted) => {}
            Err(StepError::DailyLimit(message)) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(BackfillStop::DailyLimit(message));
            }
            Err(StepError::WindowClosed) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(BackfillStop::WindowClosed);
            }
            Err(StepError::Shutdown) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(BackfillStop::Shutdown);
            }
            Err(StepError::Failed(err)) => {
                tracing::warn!(stage, %err, "백필 항목에 실패해 다음 항목으로 넘어갑니다");
            }
        }
    }

    stop
}

pub async fn run_backfill_pass<F>(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    scope: BackfillScope<'_>,
    shutdown: &mut watch::Receiver<bool>,
    mut on_status: F,
) -> Result<BackfillOutcome, String>
where
    F: FnMut(&BackfillStatus),
{
    let BackfillScope { calendar, data_dir, shared_dir, universe, latest_closed_day } = scope;

    let mut progress = writer.reader().fill_progress_all().await.map_err(|err| err.to_string())?;
    let ordered = load_turnover_order(data_dir, shared_dir, writer, universe, latest_closed_day).await;
    let stock_feeds = stock_ohlcv_feeds_ordered(&ordered);
    let idx_feeds = index_feeds();
    let all_feeds: Vec<Feed> = stock_feeds.iter().chain(idx_feeds.iter()).copied().collect();
    let flow_series = stock_flow_series_ordered(&ordered);

    let d20 = observation_days_back(calendar, latest_closed_day, STAGE_SHALLOW_DAYS);
    let d120 = observation_days_back(calendar, latest_closed_day, STAGE_MEDIUM_DAYS);
    let d250 = observation_days_back(calendar, latest_closed_day, STAGE_MINUTE_FINAL_DAYS);
    let d490 = observation_days_back(calendar, latest_closed_day, STAGE_FLOW_FINAL_DAYS);

    let env = BackfillEnv { writer, ctx, calendar, latest_closed_day };
    let report = |stage: &str, progress: &BTreeMap<Series, FillBound>, daily_limit: bool, on_status: &mut F| -> BackfillStatus {
        let st = compute_backfill_status(progress, universe, calendar, latest_closed_day, Some(stage.to_owned()), daily_limit, ctx.ka10008_rows_per_page());
        on_status(&st);
        st
    };

    macro_rules! run_stage {
        ($stage:expr, $items:expr, $target:expr, $fetch:expr) => {
            report($stage, &progress, false, &mut on_status);
            run_stage!(quiet $stage, $items, $target, $fetch);
        };
        (quiet $stage:expr, $items:expr, $target:expr, $fetch:expr) => {
            if let Some(stop) = run_concurrent_backfill($items, $target, ctx.max_in_flight, $stage, &mut progress, shutdown, $fetch).await {
                let st = report($stage, &progress, stop.is_daily_limit(), &mut on_status);
                return Ok(stop.into_outcome(st));
            }
        };
    }

    macro_rules! run_program {
        ($stage:expr, $target:expr) => {
            report($stage, &progress, false, &mut on_status);
            match backfill_program_stage(env, &ordered, $target, &mut progress, shutdown).await {
                Ok(()) | Err(StepError::Aborted) => {}
                Err(StepError::DailyLimit(message)) => {
                    return Ok(BackfillOutcome::DailyLimitReached { status: report($stage, &progress, true, &mut on_status), message });
                }
                Err(StepError::WindowClosed) => return Ok(BackfillOutcome::WindowClosed(report($stage, &progress, false, &mut on_status))),
                Err(StepError::Shutdown) => return Ok(BackfillOutcome::Shutdown(report($stage, &progress, false, &mut on_status))),
                Err(StepError::Failed(err)) => tracing::warn!(stage = $stage, %err, "백필 항목에 실패해 다음 항목으로 넘어갑니다"),
            }
        };
    }

    let minute_items = |feeds: &[Feed]| -> Vec<(Series, Feed)> { feeds.iter().map(|&f| (Series::Minute(f), f)).collect() };
    let daily_items = |feeds: &[Feed]| -> Vec<(Series, Feed)> { feeds.iter().map(|&f| (Series::Daily(f), f)).collect() };
    let investor_items = || -> Vec<(Series, (StockCode, Venue))> { flow_series.iter().map(|&sv| (Series::Investor(sv.0, sv.1), sv)).collect() };
    let foreign_items = || -> Vec<(Series, StockCode)> { ordered.iter().map(|s| (Series::ForeignHolding(s.code), s.code)).collect() };
    let credit_items = || -> Vec<(Series, StockCode)> { ordered.iter().map(|s| (Series::Credit(s.code), s.code)).collect() };

    run_stage!("stage1_20d_minute", minute_items(&all_feeds), Some(d20), |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d20), ex, rx, &ab).await });
    run_stage!("stage1_20d_daily", daily_items(&all_feeds), Some(d20), |f, ex, rx, ab| async move { backfill_daily_feed(env, f, Some(d20), ex, rx, &ab).await });
    run_stage!("stage2_120d_minute", minute_items(&all_feeds), Some(d120), |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d120), ex, rx, &ab).await });
    run_stage!("stage2_120d_daily", daily_items(&all_feeds), Some(d120), |f, ex, rx, ab| async move { backfill_daily_feed(env, f, Some(d120), ex, rx, &ab).await });
    run_stage!("stage2_120d_investor", investor_items(), Some(d120), |(c, v), ex, rx, ab| async move { backfill_investor_series(env, c, v, d120, ex, rx, &ab).await });
    run_program!("stage2_120d_program", d120);
    run_stage!("stage2_120d_foreign", foreign_items(), Some(d120), |c, ex, rx, ab| async move { backfill_foreign_stock(env, c, d120, ex, rx, &ab).await });
    run_stage!("stage3_250d_minute", minute_items(&stock_feeds), Some(d250), |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d250), ex, rx, &ab).await });
    run_stage!(quiet "stage3_full_index_minute", minute_items(&idx_feeds), None, |f, ex, rx, ab| async move { backfill_minute_feed(env, f, None, ex, rx, &ab).await });
    run_stage!("stage3_full_daily", daily_items(&all_feeds), None, |f, ex, rx, ab| async move { backfill_daily_feed(env, f, None, ex, rx, &ab).await });
    run_stage!("stage3_490d_investor", investor_items(), Some(d490), |(c, v), ex, rx, ab| async move { backfill_investor_series(env, c, v, d490, ex, rx, &ab).await });
    run_program!("stage3_490d_program", d490);
    run_stage!("stage3_490d_foreign", foreign_items(), Some(d490), |c, ex, rx, ab| async move { backfill_foreign_stock(env, c, d490, ex, rx, &ab).await });
    run_stage!("stage4_120d_credit", credit_items(), Some(d120), |c, ex, rx, ab| async move { backfill_credit_stock(env, c, d120, ex, rx, &ab).await });
    run_stage!("stage4_250d_credit", credit_items(), Some(d250), |c, ex, rx, ab| async move { backfill_credit_stock(env, c, d250, ex, rx, &ab).await });

    let final_status = compute_backfill_status(&progress, universe, calendar, latest_closed_day, None, false, ctx.ka10008_rows_per_page());
    on_status(&final_status);
    Ok(BackfillOutcome::Complete(final_status))
}
