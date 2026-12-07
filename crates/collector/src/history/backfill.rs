use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use domain::{Feed, IndexCode, KstDate, StockCode, Venue};
use server::history::{
    CreditDay, DailyBar, FillBound, ForeignHoldingDay, HistoryError, HistoryWriter, InvestorDay, InvestorSide, InvestorUnit, MinuteDay, ProgramDay,
    Series,
};
use server::kiwoom::api::ListedMarket;
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::backfill_plan::{
    STAGE_FLOW_FINAL_DAYS, STAGE_MEDIUM_DAYS, STAGE_MINUTE_FINAL_DAYS, STAGE_SHALLOW_DAYS, index_feeds, is_series_covered, merge_fill,
    stock_flow_series_ordered, stock_ohlcv_feeds_ordered,
};
pub use crate::history::backfill_plan::{ScreenerImportOutcome, compute_backfill_status, import_screener_copy, load_turnover_order};
use crate::history::fetch::{
    FetchStop, MinuteFetchPlan, PagedFetch, PagedStatus, RunnerStop, STATUS_HEARTBEAT_SECS, fetch_minute_pages, fetch_paged, fetch_paged_async,
    fetch_sector_daily_pages, start_concurrent,
};
use crate::history::{SECTOR_DAILY_MIN_DAYS, sector_index_codes};
use crate::history::run::{FetchContext, UniverseStock};
use crate::history::schedule::{is_observation_day, observation_days_back};
use crate::history::status::BackfillStatus;
use crate::history::wire::{HistoryFetchResponse, HistoryPayload, HistoryRequestKind};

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
    Partial { status: BackfillStatus, failed_count: usize, last_error: Option<String> },
    DailyLimitReached { status: BackfillStatus, message: String },
    WindowClosed(BackfillStatus),
    Shutdown(BackfillStatus),
}

fn runner_stop_into_outcome(stop: RunnerStop, status: BackfillStatus) -> BackfillOutcome {
    match stop {
        RunnerStop::DailyLimit(message) => BackfillOutcome::DailyLimitReached { status, message },
        RunnerStop::WindowClosed => BackfillOutcome::WindowClosed(status),
        RunnerStop::Shutdown => BackfillOutcome::Shutdown(status),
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

fn earliest_fill_bound(oldest_seen: Option<KstDate>, existing: Option<FillBound>, fallback: KstDate) -> FillBound {
    let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => fallback,
    };
    FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
}

fn store_err(err: HistoryError) -> FetchStop {
    FetchStop::Failed(err.to_string())
}

fn filter_dated_rows<T>(
    rows: Vec<T>,
    empty_response: bool,
    existing: Option<FillBound>,
    day_of: fn(&T) -> KstDate,
) -> ParsedPage<T> {
    let mut filtered = Vec::with_capacity(rows.len());
    let mut page_oldest: Option<KstDate> = None;
    let mut filtered_oldest: Option<KstDate> = None;
    for row in rows {
        let day = day_of(&row);
        page_oldest = Some(page_oldest.map_or(day, |prev| prev.min(day)));
        if existing.is_none_or(|b| day <= b.filled_from) {
            filtered_oldest = Some(filtered_oldest.map_or(day, |prev| prev.min(day)));
            filtered.push(row);
        }
    }
    ParsedPage { rows: filtered, empty_response, page_oldest, filtered_oldest }
}

struct PagedRowsState {
    current: Option<FillBound>,
    oldest_seen: Option<KstDate>,
}

impl BackfillEnv<'_> {
    async fn backfill_paged_rows<Row, Parse, Write, WriteFut>(
        self,
        spec: PagedSeriesSpec,
        mut shutdown: watch::Receiver<bool>,
        aborted: &AtomicBool,
        mut parse_page: Parse,
        mut write_rows: Write,
    ) -> (Option<FillBound>, Result<(), FetchStop>)
    where
        Parse: FnMut(HistoryFetchResponse) -> Result<ParsedPage<Row>, FetchStop>,
        Write: FnMut(Vec<Row>, FillBound) -> WriteFut,
        WriteFut: Future<Output = Result<(), HistoryError>>,
    {
        let writer = self.writer;
        let series = spec.series;
        let target_day = spec.target_day;
        let existing = spec.existing;
        let fallback_day = spec.fallback_day;
        let initial = PagedRowsState { current: existing, oldest_seen: None };
        let (mut state, status) = fetch_paged_async(
            PagedFetch {
                ctx: self.ctx,
                calendar: Some(self.calendar),
                kind: spec.kind,
                aborted,
            },
            &mut shutdown,
            initial,
            |state| state.oldest_seen = None,
            |mut state, response| {
                let has_next = response.next.is_some();
                let write_action = match parse_page(response) {
                    Err(err) => Err(err),
                    Ok(parsed) => {
                        if let Some(oldest) = parsed.page_oldest {
                            state.oldest_seen = Some(state.oldest_seen.map_or(oldest, |prev| prev.min(oldest)));
                        }
                        let reached_end = parsed.empty_response || !has_next;
                        let reached_target = target_day.is_some_and(|t| parsed.page_oldest.is_some_and(|o| o <= t));
                        if reached_end || reached_target {
                            let bound = if reached_end {
                                earliest_fill_bound(state.oldest_seen, existing, fallback_day)
                            } else {
                                let target = target_day.unwrap();
                                FillBound { filled_from: state.oldest_seen.map_or(target, |o| o.min(target)), earliest: None }
                            };
                            if parsed.rows.is_empty() {
                                Ok(Some((None, bound, true)))
                            } else {
                                Ok(Some((Some(write_rows(parsed.rows, bound)), bound, true)))
                            }
                        } else if let Some(min_day) = parsed.filtered_oldest {
                            let bound = FillBound { filled_from: min_day, earliest: None };
                            Ok(Some((Some(write_rows(parsed.rows, bound)), bound, false)))
                        } else {
                            Ok(None)
                        }
                    }
                };
                async move {
                    match write_action {
                        Err(err) => (state, Err(err)),
                        Ok(None) => (state, Ok(false)),
                        Ok(Some((write_fut, bound, done))) => {
                            let res = match write_fut {
                                Some(fut) => fut.await,
                                None => writer.extend_fill(series, bound).await,
                            };
                            match res {
                                Ok(()) => {
                                    state.current = Some(merge_fill(state.current, bound));
                                    (state, Ok(done))
                                }
                                Err(err) => (state, Err(store_err(err))),
                            }
                        }
                    }
                }
            },
        )
        .await;
        let result = match status {
            Ok(PagedStatus::Completed) => Ok(()),
            Ok(PagedStatus::UnknownSymbol) => {
                let earliest_day = existing.map_or(fallback_day, |b| b.filled_from);
                let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                match writer.extend_fill(series, bound).await {
                    Ok(()) => {
                        state.current = Some(merge_fill(state.current, bound));
                        Ok(())
                    }
                    Err(err) => Err(store_err(err)),
                }
            }
            Err(err) => Err(err),
        };
        (state.current, result)
    }
}

fn feed_base_day(feed: Feed, existing: Option<FillBound>, latest_closed_day: KstDate) -> KstDate {
    match feed {
        Feed::Stock(_, _) => latest_closed_day,
        Feed::Index(_) => existing.map_or(latest_closed_day, |b| b.filled_from),
    }
}

async fn backfill_minute_feed(
    env: BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    existing: Option<FillBound>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), FetchStop>) {
    let series = Series::Minute(feed);
    let base_day = feed_base_day(feed, existing, env.latest_closed_day);
    let plan = MinuteFetchPlan {
        feed,
        base_day,
        stop_before_day: target_day,
        max_day_inclusive: env.latest_closed_day,
    };
    match fetch_minute_pages(env.ctx, Some(env.calendar), plan, &mut shutdown, aborted).await {
        Ok(res) => {
            let to_write: Vec<MinuteDay> = res
                .days
                .into_iter()
                .filter(|day| existing.is_none_or(|bound| day.day() <= bound.filled_from))
                .collect();
            let bound = if res.reached_earliest {
                earliest_fill_bound(res.oldest_complete_day, existing, base_day)
            } else {
                let filled_from = res.oldest_complete_day.or(target_day).unwrap_or(base_day);
                FillBound { filled_from, earliest: None }
            };
            let write_res = if to_write.is_empty() {
                env.writer.extend_fill(series, bound).await.map_err(store_err)
            } else {
                env.writer.put_minute_days_and_extend(feed, &to_write, bound).await.map_err(store_err)
            };
            match write_res {
                Ok(()) => (Some(merge_fill(existing, bound)), Ok(())),
                Err(err) => (existing, Err(err)),
            }
        }
        Err(err) => (existing, Err(err)),
    }
}

async fn backfill_daily_feed(
    env: BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    existing: Option<FillBound>,
    shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), FetchStop>) {
    let base_day = feed_base_day(feed, existing, env.latest_closed_day);
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily { code: code.as_str().to_owned(), venue, base: base_day.yyyymmdd() },
        Feed::Index(code) => HistoryRequestKind::IndexDaily { code: code.as_str().to_owned(), base: base_day.yyyymmdd() },
    };
    let spec = PagedSeriesSpec { series: Series::Daily(feed), kind, target_day, existing, fallback_day: base_day };
    env.backfill_paged_rows(
        spec,
        shutdown,
        aborted,
        |response| {
            let (rows, empty_response) = match response.payload {
                HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                other => return Err(FetchStop::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
            };
            let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
            let mut page_oldest: Option<KstDate> = None;
            for bar in rows {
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

async fn backfill_sector_daily_feed(
    env: BackfillEnv<'_>,
    code: IndexCode,
    existing: Option<FillBound>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), FetchStop>) {
    let feed = Feed::Index(code);
    let series = Series::Daily(feed);
    let base_day = env.latest_closed_day;
    match fetch_sector_daily_pages(env.ctx, Some(env.calendar), code, base_day, SECTOR_DAILY_MIN_DAYS, &mut shutdown, aborted).await {
        Ok(fetched) => {
            let oldest = fetched.bars.first().map(|bar| bar.day).unwrap_or(base_day).min(base_day);
            let bound = FillBound {
                filled_from: oldest,
                earliest: fetched.reached_earliest.then_some(oldest),
            };
            let write_res = if fetched.bars.is_empty() {
                env.writer.extend_fill(series, bound).await.map_err(store_err)
            } else {
                env.writer.put_daily_bars_and_extend(feed, &fetched.bars, bound).await.map_err(store_err)
            };
            match write_res {
                Ok(()) => (Some(merge_fill(existing, bound)), Ok(())),
                Err(err) => (existing, Err(err)),
            }
        }
        Err(err) => (existing, Err(err)),
    }
}

async fn backfill_investor_series(
    env: BackfillEnv<'_>,
    code: StockCode,
    venue: Venue,
    target_day: KstDate,
    existing: Option<FillBound>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> (Option<FillBound>, Result<(), FetchStop>) {
    let series = Series::Investor(code, venue);
    let start_dt = existing.map_or(env.latest_closed_day, |b| b.filled_from);
    let combos = [
        (InvestorSide::Buy, InvestorUnit::Amount),
        (InvestorSide::Buy, InvestorUnit::Quantity),
        (InvestorSide::Sell, InvestorUnit::Amount),
        (InvestorSide::Sell, InvestorUnit::Quantity),
    ];

    let mut current = existing;
    let result: Result<(), FetchStop> = async {
        let mut all_rows: Vec<InvestorDay> = Vec::new();
        let mut min_oldest_any: Option<KstDate> = None;
        let mut max_oldest_stopped: Option<KstDate> = None;
        let mut all_reached_end = true;

        #[derive(Default)]
        struct ComboAcc {
            rows: Vec<InvestorDay>,
            oldest: Option<KstDate>,
            stopped_at_target: bool,
        }

        for (side, unit) in combos {
            let kind = HistoryRequestKind::InvestorHistory {
                code: code.as_str().to_owned(),
                venue,
                dt: start_dt.yyyymmdd(),
                side,
                unit,
            };
            let acc: ComboAcc = fetch_paged(env.ctx, Some(env.calendar), kind, true, &mut shutdown, aborted, |acc: &mut ComboAcc, response| {
                let has_next = response.next.is_some();
                let (rows, empty_response) = match response.payload {
                    HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                    other => return Err(FetchStop::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                };
                let mut page_oldest: Option<KstDate> = None;
                for row in rows {
                    page_oldest = Some(page_oldest.map_or(row.day, |prev| prev.min(row.day)));
                    acc.oldest = Some(acc.oldest.map_or(row.day, |prev| prev.min(row.day)));
                    acc.rows.push(row);
                }
                if empty_response || !has_next {
                    return Ok(true);
                }
                if page_oldest.is_some_and(|oldest| oldest <= target_day) {
                    acc.stopped_at_target = true;
                    return Ok(true);
                }
                Ok(false)
            })
            .await?;

            if let Some(oldest) = acc.oldest {
                min_oldest_any = Some(min_oldest_any.map_or(oldest, |prev| prev.min(oldest)));
                if acc.stopped_at_target {
                    max_oldest_stopped = Some(max_oldest_stopped.map_or(oldest, |prev| prev.max(oldest)));
                }
            }
            all_reached_end &= !acc.stopped_at_target;
            all_rows.extend(acc.rows);
        }

        let bound = if all_reached_end {
            earliest_fill_bound(min_oldest_any, existing, start_dt)
        } else {
            let safe_from = max_oldest_stopped.unwrap_or(target_day).min(target_day);
            FillBound { filled_from: safe_from, earliest: None }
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
    scan: (ListedMarket, Venue),
    universe_nxt_map: &HashMap<StockCode, bool>,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<(Vec<(StockCode, Venue, ProgramDay)>, bool), FetchStop> {
    let (market, venue) = scan;
    let kind = HistoryRequestKind::ProgramDaily { market, venue, dt: day.yyyymmdd() };
    fetch_paged(env.ctx, Some(env.calendar), kind, false, &mut shutdown, aborted, |(scan_rows, any_raw): &mut (Vec<(StockCode, Venue, ProgramDay)>, bool), response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::ProgramDaily { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
        };
        *any_raw |= !empty_response && response.raw_row_count > 0;
        for (code, row) in rows {
            if universe_nxt_map.get(&code).is_some_and(|&nxt| venue == Venue::Krx || nxt) {
                scan_rows.push((code, venue, row));
            }
        }
        Ok(empty_response)
    })
    .await
}

async fn extend_program_progress(
    writer: &HistoryWriter,
    expected: &[(StockCode, Venue)],
    progress: &mut BTreeMap<Series, FillBound>,
    bound: FillBound,
) -> Result<(), String> {
    let fills: Vec<(Series, FillBound)> = expected.iter().map(|&(code, venue)| (Series::Program(code, venue), bound)).collect();
    writer.extend_fill_batch(&fills).await.map_err(|err| err.to_string())?;
    for &(code, venue) in expected {
        let series = Series::Program(code, venue);
        progress.insert(series, merge_fill(progress.get(&series).copied(), bound));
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
) -> (Option<FillBound>, Result<(), FetchStop>) {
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
                other => return Err(FetchStop::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
            };
            Ok(filter_dated_rows(rows, empty_response, existing, |row: &ForeignHoldingDay| row.day))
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
) -> (Option<FillBound>, Result<(), FetchStop>) {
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
                other => return Err(FetchStop::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
            };
            let no_credit_rows = empty_response || rows.is_empty();
            Ok(filter_dated_rows(rows, no_credit_rows, existing, |row: &CreditDay| row.day))
        },
        |rows, bound| async move { env.writer.put_credit_days_and_extend(code, &rows, bound).await },
    )
    .await
}

struct BackfillRunner<'a, F> {
    env: BackfillEnv<'a>,
    universe: &'a [UniverseStock],
    ordered: Vec<UniverseStock>,
    progress: BTreeMap<Series, FillBound>,
    on_status: F,
    failed_count: usize,
    last_error: Option<String>,
    program_failed: bool,
}

impl<'a, F: FnMut(&BackfillStatus)> BackfillRunner<'a, F> {
    fn emit_status(&mut self, stage: Option<&str>, daily_limit: bool) -> BackfillStatus {
        let status = compute_backfill_status(
            &self.progress,
            self.universe,
            self.env.calendar,
            self.env.latest_closed_day,
            stage.map(str::to_owned),
            daily_limit,
            self.env.ctx.ka10008_rows_per_page(),
        );
        (self.on_status)(&status);
        status
    }

    async fn run_stage<I, Fetch, Fut>(
        &mut self,
        stage: &str,
        announce: bool,
        items: Vec<(Series, I)>,
        target_day: Option<KstDate>,
        shutdown: &watch::Receiver<bool>,
        fetch: Fetch,
    ) -> Result<Option<BackfillOutcome>, String>
    where
        Fetch: Fn(I, Option<FillBound>, watch::Receiver<bool>, std::sync::Arc<AtomicBool>) -> Fut,
        Fut: Future<Output = (Option<FillBound>, Result<(), FetchStop>)>,
    {
        if announce {
            self.emit_status(Some(stage), false);
        }
        let pending: Vec<(Series, I, Option<FillBound>)> = items
            .into_iter()
            .filter(|(series, _)| !is_series_covered(&self.progress, *series, target_day))
            .map(|(series, item)| (series, item, self.progress.get(&series).copied()))
            .collect();
        if pending.is_empty() {
            return Ok(None);
        }

        let env = self.env;
        let mut runner = start_concurrent(pending, env.ctx, shutdown, |(series, item, existing), rx, aborted| {
            let fut = fetch(item, existing, rx, aborted);
            async move { (series, fut.await) }
        });
        while let Some((series, (updated_bound, result))) = runner.next(env.ctx.clock, |_| { self.emit_status(Some(stage), false); }).await {
            if let Some(bound) = updated_bound {
                self.progress.insert(series, bound);
            }
            match result {
                Ok(()) => {}
                Err(FetchStop::Failed(err)) => {
                    tracing::warn!(stage, %err, "백필 항목에 실패해 다음 항목으로 넘어갑니다");
                    self.failed_count += 1;
                    self.last_error = Some(err);
                }
                Err(other) => runner.record_stop(other),
            }
        }

        if let Some(stop) = runner.into_stop() {
            let status = self.emit_status(Some(stage), stop.is_daily_limit());
            return Ok(Some(runner_stop_into_outcome(stop, status)));
        }
        Ok(None)
    }

    async fn run_program_stage(
        &mut self,
        stage: &str,
        target_day: KstDate,
        shutdown: &watch::Receiver<bool>,
    ) -> Result<Option<BackfillOutcome>, String> {
        if self.program_failed {
            return Ok(None);
        }
        self.emit_status(Some(stage), false);
        let expected = stock_flow_series_ordered(&self.ordered);
        if expected.is_empty() {
            return Ok(None);
        }
        let universe_nxt_map: HashMap<StockCode, bool> = self.ordered.iter().map(|s| (s.code, s.nxt_enabled)).collect();
        let scans = vec![
            (ListedMarket::Kospi, Venue::Krx),
            (ListedMarket::Kospi, Venue::Combined),
            (ListedMarket::Kosdaq, Venue::Krx),
            (ListedMarket::Kosdaq, Venue::Combined),
        ];

        let mut day = self.env.latest_closed_day;
        let mut consecutive_empty_days = 0usize;
        let mut oldest_non_empty: Option<KstDate> = expected
            .iter()
            .filter_map(|&(code, venue)| self.progress.get(&Series::Program(code, venue)).map(|b| b.filled_from))
            .min();
        let mut last_beat = self.env.ctx.clock.now().unix();

        while day >= target_day {
            if is_observation_day(self.env.calendar, day) {
                let all_covered = expected.iter().all(|&(code, venue)| {
                    self.progress
                        .get(&Series::Program(code, venue))
                        .is_some_and(|bound| bound.earliest.is_some() || bound.filled_from <= day)
                });
                if !all_covered {
                    let mut day_rows: Vec<(StockCode, Venue, ProgramDay)> = Vec::new();
                    let mut any_raw_rows = false;
                    let mut day_failed = false;
                    let env = self.env;
                    let mut runner = start_concurrent(scans.clone(), env.ctx, shutdown, |scan, rx, aborted| {
                        let nxt_map = &universe_nxt_map;
                        async move { fetch_program_day_scan(env, day, scan, nxt_map, rx, &aborted).await }
                    });
                    while let Some(res) = runner
                        .next(env.ctx.clock, |now| {
                            last_beat = now.unix();
                            self.emit_status(Some(stage), false);
                        })
                        .await
                    {
                        match res {
                            Ok((rows, raw)) => {
                                day_rows.extend(rows);
                                any_raw_rows |= raw;
                            }
                            Err(FetchStop::Failed(err)) => {
                                tracing::warn!(stage, %err, "프로그램 백필 조회에 실패했습니다");
                                day_failed = true;
                                self.failed_count += 1;
                                self.last_error = Some(err);
                            }
                            Err(other) => runner.record_stop(other),
                        }
                    }

                    if let Some(stop) = runner.into_stop() {
                        let status = self.emit_status(Some(stage), stop.is_daily_limit());
                        return Ok(Some(runner_stop_into_outcome(stop, status)));
                    }
                    if day_failed {
                        self.program_failed = true;
                        break;
                    }

                    if any_raw_rows {
                        consecutive_empty_days = 0;
                        oldest_non_empty = Some(oldest_non_empty.map_or(day, |prev| prev.min(day)));
                        if !day_rows.is_empty() {
                            self.env.writer.put_program_days_batch(&day_rows).await.map_err(|err| err.to_string())?;
                        }
                        extend_program_progress(self.env.writer, &expected, &mut self.progress, FillBound { filled_from: day, earliest: None }).await?;
                    } else {
                        consecutive_empty_days += 1;
                        let (bound, stop_here) = if consecutive_empty_days >= 2 {
                            let earliest_day = oldest_non_empty.unwrap_or(day);
                            (FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }, true)
                        } else {
                            (FillBound { filled_from: day, earliest: None }, false)
                        };
                        extend_program_progress(self.env.writer, &expected, &mut self.progress, bound).await?;
                        if stop_here {
                            break;
                        }
                    }

                    let now = self.env.ctx.clock.now().unix();
                    if now.saturating_sub(last_beat) >= STATUS_HEARTBEAT_SECS {
                        self.emit_status(Some(stage), false);
                        last_beat = now;
                    }
                }
            }
            day = day.add_days(-1);
        }

        Ok(None)
    }
}

pub async fn run_backfill_pass<F>(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    scope: BackfillScope<'_>,
    shutdown: &mut watch::Receiver<bool>,
    on_status: F,
) -> Result<BackfillOutcome, String>
where
    F: FnMut(&BackfillStatus),
{
    let BackfillScope { calendar, data_dir, shared_dir, universe, latest_closed_day } = scope;
    let progress = writer.reader().fill_progress_all().await.map_err(|err| err.to_string())?;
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
    let minute_items = |feeds: &[Feed]| -> Vec<(Series, Feed)> { feeds.iter().map(|&f| (Series::Minute(f), f)).collect() };
    let daily_items = |feeds: &[Feed]| -> Vec<(Series, Feed)> { feeds.iter().map(|&f| (Series::Daily(f), f)).collect() };
    let sector_daily_items: Vec<(Series, IndexCode)> = sector_index_codes()
        .into_iter()
        .map(|code| (Series::Daily(Feed::Index(code)), code))
        .collect();
    let investor_items = || -> Vec<(Series, (StockCode, Venue))> { flow_series.iter().map(|&sv| (Series::Investor(sv.0, sv.1), sv)).collect() };
    let foreign_items = || -> Vec<(Series, StockCode)> { ordered.iter().map(|s| (Series::ForeignHolding(s.code), s.code)).collect() };
    let credit_items = || -> Vec<(Series, StockCode)> { ordered.iter().map(|s| (Series::Credit(s.code), s.code)).collect() };

    let mut runner = BackfillRunner {
        env,
        universe,
        ordered: ordered.clone(),
        progress,
        on_status,
        failed_count: 0,
        last_error: None,
        program_failed: false,
    };

    if let Some(out) = runner.run_stage("stage1_20d_minute", true, minute_items(&all_feeds), Some(d20), shutdown, |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d20), ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage1_20d_daily", true, daily_items(&all_feeds), Some(d20), shutdown, |f, ex, rx, ab| async move { backfill_daily_feed(env, f, Some(d20), ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage1_sector_daily", true, sector_daily_items, Some(d20), shutdown, |c, ex, rx, ab| async move { backfill_sector_daily_feed(env, c, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage2_120d_minute", true, minute_items(&all_feeds), Some(d120), shutdown, |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d120), ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage2_120d_daily", true, daily_items(&all_feeds), Some(d120), shutdown, |f, ex, rx, ab| async move { backfill_daily_feed(env, f, Some(d120), ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage2_120d_investor", true, investor_items(), Some(d120), shutdown, |(c, v), ex, rx, ab| async move { backfill_investor_series(env, c, v, d120, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_program_stage("stage2_120d_program", d120, shutdown).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage2_120d_foreign", true, foreign_items(), Some(d120), shutdown, |c, ex, rx, ab| async move { backfill_foreign_stock(env, c, d120, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage3_250d_minute", true, minute_items(&stock_feeds), Some(d250), shutdown, |f, ex, rx, ab| async move { backfill_minute_feed(env, f, Some(d250), ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage3_full_index_minute", false, minute_items(&idx_feeds), None, shutdown, |f, ex, rx, ab| async move { backfill_minute_feed(env, f, None, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage3_full_daily", true, daily_items(&all_feeds), None, shutdown, |f, ex, rx, ab| async move { backfill_daily_feed(env, f, None, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage3_490d_investor", true, investor_items(), Some(d490), shutdown, |(c, v), ex, rx, ab| async move { backfill_investor_series(env, c, v, d490, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_program_stage("stage3_490d_program", d490, shutdown).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage3_490d_foreign", true, foreign_items(), Some(d490), shutdown, |c, ex, rx, ab| async move { backfill_foreign_stock(env, c, d490, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage4_120d_credit", true, credit_items(), Some(d120), shutdown, |c, ex, rx, ab| async move { backfill_credit_stock(env, c, d120, ex, rx, &ab).await }).await? { return Ok(out); }
    if let Some(out) = runner.run_stage("stage4_250d_credit", true, credit_items(), Some(d250), shutdown, |c, ex, rx, ab| async move { backfill_credit_stock(env, c, d250, ex, rx, &ab).await }).await? { return Ok(out); }

    let final_status = runner.emit_status(None, false);
    if runner.failed_count > 0 {
        Ok(BackfillOutcome::Partial {
            status: final_status,
            failed_count: runner.failed_count,
            last_error: runner.last_error,
        })
    } else {
        Ok(BackfillOutcome::Complete(final_status))
    }
}
