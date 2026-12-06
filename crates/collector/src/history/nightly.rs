use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::{Feed, KstDate, KstTime, StockCode, Venue};
use futures::stream::{self, StreamExt};
use server::history::{
    CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, MinuteBar, MinuteDay, MinuteOfDay, ProgramDay, Series,
};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::adjust::{RebuildFailure, detect_daily_mismatch, process_pending_adjustments, record_detected_adjustment};
use crate::history::backfill_plan::{index_feeds, stock_flow_series_ordered, stock_ohlcv_feeds_ordered};
use crate::history::client::FetchError;
use crate::history::run::{FetchContext, UniverseStock, kind_name};
use crate::history::schedule::{in_working_window, observation_days_between, retry_delay_for_attempt};
use crate::history::status::{KindProgress, NightlyStatus};
use crate::history::wire::{
    HistoryCursor, HistoryFetchRequest, HistoryFetchResponse, HistoryPayload, HistoryRequestKind, WireInvestorSide, WireInvestorUnit, WireMarket,
    WireVenue,
};
use crate::history::ROWS_PER_PAGE_KA20005;

const MAX_LANE_LOST_RESTARTS: usize = 3;
const MINUTE_PAGE_ROWS: usize = 900;

fn market_from_flag(flag: u8) -> WireMarket {
    if flag == 0 { WireMarket::Kospi } else { WireMarket::Kosdaq }
}

fn wire_venue_from_flag(flag: u8) -> WireVenue {
    if flag == 0 { WireVenue::Krx } else { WireVenue::Combined }
}

fn venue_from_flag(flag: u8) -> Venue {
    if flag == 0 { Venue::Krx } else { Venue::Combined }
}

fn all_scan_pairs() -> Vec<(u8, u8)> {
    vec![(0, 0), (0, 1), (1, 0), (1, 1)]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct InvestorScanKey {
    pub market: u8,
    pub venue: u8,
    pub side: u8,
    pub unit: u8,
}

impl InvestorScanKey {
    fn all() -> Vec<Self> {
        let mut keys = Vec::with_capacity(16);
        for (market, venue) in all_scan_pairs() {
            for (side, unit) in all_scan_pairs() {
                keys.push(Self { market, venue, side, unit });
            }
        }
        keys
    }

    fn wire_side(self) -> WireInvestorSide {
        if self.side == 0 { WireInvestorSide::Buy } else { WireInvestorSide::Sell }
    }

    fn wire_unit(self) -> WireInvestorUnit {
        if self.unit == 0 { WireInvestorUnit::Amount } else { WireInvestorUnit::Quantity }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ProgramScanKey {
    pub market: u8,
    pub venue: u8,
}

impl ProgramScanKey {
    fn all() -> Vec<Self> {
        all_scan_pairs().into_iter().map(|(market, venue)| Self { market, venue }).collect()
    }
}

#[derive(Debug, Clone)]
pub enum FailedTargets {
    Feeds(BTreeSet<Feed>),
    InvestorScans(BTreeSet<InvestorScanKey>),
    StockVenues(BTreeSet<(StockCode, Venue)>),
    ProgramScans(BTreeSet<ProgramScanKey>),
    Stocks(BTreeSet<StockCode>),
}

#[derive(Debug, Clone)]
pub struct KindRetry {
    pub failed: FailedTargets,
    pub attempt: u32,
    pub next_retry_at: KstTime,
}

#[derive(Debug, Default, Clone)]
pub struct NightlyRetryState {
    entries: BTreeMap<(KstDate, DataKind), KindRetry>,
}

impl NightlyRetryState {
    pub fn earliest_retry_at(&self) -> Option<KstTime> {
        self.entries.values().map(|entry| entry.next_retry_at).min()
    }

    fn get(&self, day: KstDate, kind: DataKind) -> Option<&KindRetry> {
        self.entries.get(&(day, kind))
    }

    fn clear(&mut self, day: KstDate, kind: DataKind) {
        self.entries.remove(&(day, kind));
    }

    fn record_failure(&mut self, day: KstDate, kind: DataKind, failed: FailedTargets, now: KstTime) -> KstTime {
        let delay_attempt = self.entries.get(&(day, kind)).map_or(0, |entry| entry.attempt);
        let delay = retry_delay_for_attempt(delay_attempt);
        let next_retry_at = now.plus_secs(delay.as_secs() as i64);
        self.entries.insert(
            (day, kind),
            KindRetry { failed, attempt: delay_attempt.saturating_add(1), next_retry_at },
        );
        next_retry_at
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NightlyOutcome {
    Done {
        nightly: NightlyStatus,
        next_retry_at: Option<KstTime>,
        last_error: Option<String>,
    },
    DailyLimitReached(String),
    WindowClosed,
    Shutdown,
}

#[derive(Debug)]
enum TargetError {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
    Aborted,
    Failed(String),
}

enum StepStop {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
}

impl StepStop {
    fn into_outcome(self) -> NightlyOutcome {
        match self {
            StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
            StepStop::WindowClosed => NightlyOutcome::WindowClosed,
            StepStop::Shutdown => NightlyOutcome::Shutdown,
        }
    }
}

struct StepOutcome<K> {
    progress: KindProgress,
    failed: BTreeSet<K>,
    stop: Option<StepStop>,
    last_error: Option<String>,
}

#[derive(Clone, Copy)]
struct NightlyEnv<'a> {
    ctx: &'a FetchContext<'a>,
    calendar: &'a Calendar,
}

impl NightlyEnv<'_> {
    fn check_can_continue(&self, shutdown: &watch::Receiver<bool>, aborted: &AtomicBool) -> Result<(), TargetError> {
        if aborted.load(Ordering::Relaxed) {
            return Err(TargetError::Aborted);
        }
        if *shutdown.borrow() {
            return Err(TargetError::Shutdown);
        }
        if !in_working_window(self.calendar, self.ctx.clock.now()) {
            return Err(TargetError::WindowClosed);
        }
        Ok(())
    }

    async fn fetch_pages<Acc, Step>(
        &self,
        kind: HistoryRequestKind,
        unknown_as_empty: bool,
        shutdown: &mut watch::Receiver<bool>,
        aborted: &AtomicBool,
        mut step: Step,
    ) -> Result<Acc, TargetError>
    where
        Acc: Default,
        Step: FnMut(&mut Acc, HistoryFetchResponse) -> Result<bool, TargetError>,
    {
        'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
            let mut cursor: Option<HistoryCursor> = None;
            let mut acc = Acc::default();
            loop {
                self.check_can_continue(shutdown, aborted)?;
                let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                match self.ctx.fetch(&req, shutdown).await {
                    Ok(response) => {
                        let next = response.next.clone();
                        let done = step(&mut acc, response)?;
                        if done || next.is_none() {
                            return Ok(acc);
                        }
                        cursor = next;
                    }
                    Err(FetchError::UnknownSymbol) if unknown_as_empty => return Ok(Acc::default()),
                    Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                    Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                    Err(err) => return Err(TargetError::Failed(err.to_string())),
                }
            }
        }
        Err(TargetError::Failed("연속조회 재시도 한도를 넘었습니다".to_owned()))
    }
}

pub fn unsealed_days(seals: &BTreeMap<DataKind, KstDate>, calendar: &Calendar, latest: KstDate) -> Vec<KstDate> {
    if seals.is_empty() {
        return vec![latest];
    }
    let min_sealed = seals.values().copied().min().unwrap();
    if DataKind::ALL.iter().all(|kind| seals.contains_key(kind)) {
        observation_days_between(calendar, min_sealed, latest)
    } else {
        let mut days = Vec::new();
        if min_sealed <= latest {
            days.push(min_sealed);
        }
        days.extend(observation_days_between(calendar, min_sealed, latest));
        days
    }
}

fn all_ohlcv_feeds(universe: &[UniverseStock]) -> Vec<Feed> {
    let mut feeds = stock_ohlcv_feeds_ordered(universe);
    feeds.extend(index_feeds());
    feeds
}

fn match_single_day_page<W, T>(
    rows: Vec<W>,
    empty_response: bool,
    target_day: KstDate,
    matched: &mut Option<T>,
    day_of: fn(&T) -> KstDate,
) -> Result<bool, TargetError>
where
    T: TryFrom<W, Error = String>,
{
    let mut oldest_in_page: Option<KstDate> = None;
    for wire_row in rows {
        let row = T::try_from(wire_row).map_err(TargetError::Failed)?;
        let day = day_of(&row);
        oldest_in_page = Some(oldest_in_page.map_or(day, |prev| prev.min(day)));
        if day == target_day && matched.is_none() {
            *matched = Some(row);
        }
    }
    Ok(empty_response || oldest_in_page.is_some_and(|oldest| oldest <= target_day))
}

async fn fetch_daily_for_feed(
    env: NightlyEnv<'_>, feed: Feed, target_day: KstDate, latest_closed_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Vec<DailyBar>, TargetError> {
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily { code: code.as_str().to_owned(), venue: venue.into(), base: latest_closed_day.yyyymmdd() },
        Feed::Index(code) => HistoryRequestKind::IndexDaily { code: code.as_str().to_owned(), base: target_day.yyyymmdd() },
    };
    let single_page = matches!(feed, Feed::Index(_)) || target_day == latest_closed_day;
    let by_day: BTreeMap<KstDate, DailyBar> = env
        .fetch_pages(kind, true, &mut shutdown, aborted, |by_day: &mut BTreeMap<KstDate, DailyBar>, response| {
            let (rows, empty_response) = match response.payload {
                HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                other => return Err(TargetError::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
            };
            let mut oldest_in_page: Option<KstDate> = None;
            for wire_row in rows {
                let bar = DailyBar::try_from(wire_row).map_err(TargetError::Failed)?;
                oldest_in_page = Some(oldest_in_page.map_or(bar.day, |prev| prev.min(bar.day)));
                by_day.entry(bar.day).or_insert(bar);
            }
            Ok(single_page || empty_response || oldest_in_page.is_some_and(|oldest| oldest <= target_day))
        })
        .await?;
    Ok(by_day.into_values().collect())
}

async fn fetch_minute_for_feed(
    env: NightlyEnv<'_>, feed: Feed, target_day: KstDate, latest_closed_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Option<MinuteDay>, TargetError> {
    let (kind, page_limit) = match feed {
        Feed::Stock(code, venue) => (HistoryRequestKind::Minute { code: code.as_str().to_owned(), venue: venue.into(), base: latest_closed_day.yyyymmdd() }, MINUTE_PAGE_ROWS),
        Feed::Index(code) => (HistoryRequestKind::IndexMinute { code: code.as_str().to_owned(), base: target_day.yyyymmdd() }, ROWS_PER_PAGE_KA20005),
    };
    let same_day_base = matches!(feed, Feed::Index(_)) || target_day == latest_closed_day;
    let bars_for_day: BTreeMap<MinuteOfDay, MinuteBar> = env
        .fetch_pages(kind, true, &mut shutdown, aborted, |bars_for_day: &mut BTreeMap<MinuteOfDay, MinuteBar>, response| {
            let raw_row_count = response.raw_row_count;
            let (rows, empty_response) = match response.payload {
                HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
                other => return Err(TargetError::Failed(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
            };
            let mut oldest_in_page: Option<KstDate> = None;
            for wire_row in rows {
                let (day, bar) = <(KstDate, MinuteBar)>::try_from(wire_row).map_err(TargetError::Failed)?;
                oldest_in_page = Some(oldest_in_page.map_or(day, |prev| prev.min(day)));
                if day == target_day {
                    bars_for_day.entry(bar.minute()).or_insert(bar);
                }
            }
            Ok(empty_response || oldest_in_page.is_some_and(|oldest| oldest < target_day) || (same_day_base && raw_row_count < page_limit))
        })
        .await?;
    if bars_for_day.is_empty() {
        return Ok(None);
    }
    MinuteDay::new(target_day, bars_for_day.into_values().collect()).map(Some).map_err(|err| TargetError::Failed(err.to_string()))
}

fn collect_scan_rows<W, T>(rows: Vec<W>, empty_response: bool, out: &mut Vec<(StockCode, T)>) -> Result<bool, TargetError>
where
    (StockCode, T): TryFrom<W, Error = String>,
{
    for wire_row in rows {
        out.push(<(StockCode, T)>::try_from(wire_row).map_err(TargetError::Failed)?);
    }
    Ok(empty_response)
}

async fn fetch_investor_scan(
    env: NightlyEnv<'_>, scan: InvestorScanKey, target_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Vec<(StockCode, InvestorDay)>, TargetError> {
    let kind = HistoryRequestKind::InvestorAfterClose {
        market: market_from_flag(scan.market),
        venue: wire_venue_from_flag(scan.venue),
        day: target_day.yyyymmdd(),
        side: scan.wire_side(),
        unit: scan.wire_unit(),
    };
    env.fetch_pages(kind, false, &mut shutdown, aborted, |out, response| match response.payload {
        HistoryPayload::InvestorAfterClose { rows, empty_response } => collect_scan_rows(rows, empty_response, out),
        other => Err(TargetError::Failed(format!("예상치 못한 장마감 투자자 응답 형식: {other:?}"))),
    }).await
}

async fn fetch_past_investor_for_stock(
    env: NightlyEnv<'_>, code: StockCode, venue: Venue, target_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Vec<InvestorDay>, TargetError> {
    let combos = [
        (WireInvestorSide::Buy, WireInvestorUnit::Amount),
        (WireInvestorSide::Buy, WireInvestorUnit::Quantity),
        (WireInvestorSide::Sell, WireInvestorUnit::Amount),
        (WireInvestorSide::Sell, WireInvestorUnit::Quantity),
    ];
    let mut collected = Vec::new();
    for (side, unit) in combos {
        let kind = HistoryRequestKind::InvestorHistory { code: code.as_str().to_owned(), venue: venue.into(), dt: target_day.yyyymmdd(), side, unit };
        let combo_rows: Vec<InvestorDay> = env
            .fetch_pages(kind, true, &mut shutdown, aborted, |combo_rows: &mut Vec<InvestorDay>, response| {
                let (rows, empty_response) = match response.payload {
                    HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                    other => return Err(TargetError::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                };
                let mut oldest_in_page: Option<KstDate> = None;
                for wire_row in rows {
                    let row = InvestorDay::try_from(wire_row).map_err(TargetError::Failed)?;
                    oldest_in_page = Some(oldest_in_page.map_or(row.day, |prev| prev.min(row.day)));
                    if row.day == target_day {
                        combo_rows.push(row);
                    }
                }
                Ok(empty_response || oldest_in_page.is_some_and(|oldest| oldest <= target_day))
            })
            .await?;
        collected.extend(combo_rows);
    }
    Ok(collected)
}

async fn fetch_program_scan(
    env: NightlyEnv<'_>, scan: ProgramScanKey, target_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Vec<(StockCode, ProgramDay)>, TargetError> {
    let kind = HistoryRequestKind::ProgramDaily { market: market_from_flag(scan.market), venue: wire_venue_from_flag(scan.venue), dt: target_day.yyyymmdd() };
    env.fetch_pages(kind, false, &mut shutdown, aborted, |out, response| match response.payload {
        HistoryPayload::ProgramDaily { rows, empty_response } => collect_scan_rows(rows, empty_response, out),
        other => Err(TargetError::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
    }).await
}

async fn fetch_foreign_for_stock(
    env: NightlyEnv<'_>, code: StockCode, target_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Option<ForeignHoldingDay>, TargetError> {
    let kind = HistoryRequestKind::ForeignHolding { code: code.as_str().to_owned() };
    env.fetch_pages(kind, true, &mut shutdown, aborted, |matched, response| {
        env.ctx.record_ka10008_page_rows(response.raw_row_count);
        let (rows, empty_response) = match response.payload {
            HistoryPayload::ForeignHolding { rows, empty_response } => (rows, empty_response),
            other => return Err(TargetError::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
        };
        match_single_day_page(rows, empty_response, target_day, matched, |row: &ForeignHoldingDay| row.day)
    }).await
}

async fn fetch_credit_for_stock(
    env: NightlyEnv<'_>, code: StockCode, target_day: KstDate, mut shutdown: watch::Receiver<bool>, aborted: &AtomicBool,
) -> Result<Option<CreditDay>, TargetError> {
    let kind = HistoryRequestKind::CreditBalance { code: code.as_str().to_owned(), qry_dt: target_day.yyyymmdd() };
    env.fetch_pages(kind, true, &mut shutdown, aborted, |matched, response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::CreditBalance { rows, empty_response } => (rows, empty_response),
            other => return Err(TargetError::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
        };
        match_single_day_page(rows, empty_response, target_day, matched, |row: &CreditDay| row.day)
    }).await
}

async fn run_concurrent_step<K, T, Fetch, FetchFut, Handle, HandleFut>(
    targets: Vec<K>,
    max_in_flight: usize,
    shutdown: &watch::Receiver<bool>,
    fetch: Fetch,
    mut on_ok: Handle,
) -> Result<StepOutcome<K>, String>
where
    K: Copy + Ord,
    Fetch: Fn(K, watch::Receiver<bool>, Arc<AtomicBool>) -> FetchFut,
    FetchFut: Future<Output = Result<T, TargetError>>,
    Handle: FnMut(K, T) -> HandleFut,
    HandleFut: Future<Output = Result<bool, String>>,
{
    let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
    let mut failed = BTreeSet::new();
    let aborted = Arc::new(AtomicBool::new(false));
    let mut stop: Option<StepStop> = None;
    let mut last_error: Option<String> = None;

    let mut results = stream::iter(targets)
        .map(|item| {
            let fut = fetch(item, shutdown.clone(), Arc::clone(&aborted));
            async move { (item, fut.await) }
        })
        .buffer_unordered(max_in_flight);

    while let Some((item, result)) = results.next().await {
        match result {
            Ok(value) => {
                if on_ok(item, value).await? {
                    progress.missing_day += 1;
                }
                progress.done += 1;
            }
            Err(TargetError::Aborted) => {}
            Err(TargetError::DailyLimit(msg)) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(StepStop::DailyLimit(msg));
            }
            Err(TargetError::Shutdown) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(StepStop::Shutdown);
            }
            Err(TargetError::WindowClosed) => {
                aborted.store(true, Ordering::Relaxed);
                stop.get_or_insert(StepStop::WindowClosed);
            }
            Err(TargetError::Failed(msg)) => {
                last_error = Some(msg);
                progress.failed += 1;
                failed.insert(item);
            }
        }
    }

    Ok(StepOutcome { progress, failed, stop, last_error })
}

struct PassState {
    status: NightlyStatus,
    blocked_kinds: BTreeSet<DataKind>,
    last_error: Option<String>,
}

impl PassState {
    fn is_eligible(
        &self,
        kind: DataKind,
        target_day: KstDate,
        now: KstTime,
        seals: &BTreeMap<DataKind, KstDate>,
        retry: &NightlyRetryState,
    ) -> bool {
        !self.blocked_kinds.contains(&kind)
            && seals.get(&kind).is_none_or(|&sealed| sealed < target_day)
            && retry.get(target_day, kind).is_none_or(|entry| now >= entry.next_retry_at)
    }

    fn apply_step<K>(
        &mut self,
        target_day: KstDate,
        kind: DataKind,
        step: StepOutcome<K>,
        wrap_failed: fn(BTreeSet<K>) -> FailedTargets,
        retry_state: &mut NightlyRetryState,
        now: KstTime,
    ) -> Result<bool, NightlyOutcome> {
        self.status.kinds.insert(kind_name(kind).to_owned(), step.progress);
        if let Some(err) = step.last_error {
            self.last_error = Some(err);
        }
        if let Some(stop) = step.stop {
            return Err(stop.into_outcome());
        }
        if step.failed.is_empty() {
            Ok(true)
        } else {
            retry_state.record_failure(target_day, kind, wrap_failed(step.failed), now);
            self.blocked_kinds.insert(kind);
            Ok(false)
        }
    }
}

fn filter_venue_rows<T>(rows: Vec<(StockCode, T)>, venue: Venue, nxt_map: &HashMap<StockCode, bool>) -> Vec<(StockCode, Venue, T)> {
    rows.into_iter()
        .filter(|(code, _)| nxt_map.get(code).is_some_and(|&nxt| venue == Venue::Krx || nxt))
        .map(|(code, row)| (code, venue, row))
        .collect()
}

async fn store_optional_row<T, Put, Fut>(
    writer: &HistoryWriter,
    series: Series,
    bound: FillBound,
    maybe_row: Option<T>,
    put: Put,
) -> Result<bool, String>
where
    Put: FnOnce(T) -> Fut,
    Fut: Future<Output = Result<(), server::history::HistoryError>>,
{
    if let Some(row) = maybe_row {
        put(row).await.map_err(|err| err.to_string())?;
        Ok(false)
    } else {
        writer.extend_fill(series, bound).await.map_err(|err| err.to_string())?;
        Ok(true)
    }
}

async fn extend_flow_fills(
    writer: &HistoryWriter,
    universe: &[UniverseStock],
    bound: FillBound,
    make_series: fn(StockCode, Venue) -> Series,
) -> Result<(), String> {
    let fills: Vec<(Series, FillBound)> = stock_flow_series_ordered(universe)
        .into_iter()
        .map(|(code, venue)| (make_series(code, venue), bound))
        .collect();
    writer.extend_fill_batch(&fills).await.map_err(|err| err.to_string())
}

pub async fn run_nightly_pass(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    universe: &[UniverseStock],
    latest_closed_day: KstDate,
    retry_state: &mut NightlyRetryState,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<NightlyOutcome, String> {
    let mut seals = writer.reader().seals().await.map_err(|err| err.to_string())?;
    let days = unsealed_days(&seals, calendar, latest_closed_day);
    let mut pass = PassState { status: NightlyStatus::default(), blocked_kinds: BTreeSet::new(), last_error: None };
    if days.is_empty() {
        return Ok(NightlyOutcome::Done {
            nightly: pass.status,
            next_retry_at: retry_state.earliest_retry_at(),
            last_error: None,
        });
    }

    let env = NightlyEnv { ctx, calendar };
    let universe_nxt_map: HashMap<StockCode, bool> = universe.iter().map(|stock| (stock.code, stock.nxt_enabled)).collect();

    for target_day in days {
        if *shutdown.borrow() {
            return Ok(NightlyOutcome::Shutdown);
        }
        if !in_working_window(calendar, ctx.clock.now()) {
            return Ok(NightlyOutcome::WindowClosed);
        }

        pass.status.target_day = Some(target_day.yyyymmdd());
        pass.status.kinds.clear();
        let mut completed_kinds: Vec<DataKind> = Vec::new();
        let bound = FillBound { filled_from: target_day, earliest: None };
        let now = ctx.clock.now();

        for kind in DataKind::ALL {
            if retry_state.get(target_day, kind).is_some_and(|entry| now < entry.next_retry_at) {
                pass.blocked_kinds.insert(kind);
            }
        }

        macro_rules! retry_targets {
            ($kind:expr, $variant:ident, $default:expr) => {
                match retry_state.get(target_day, $kind) {
                    Some(KindRetry { failed: FailedTargets::$variant(failed), .. }) => failed.iter().copied().collect(),
                    _ => $default,
                }
            };
        }

        macro_rules! finish_kind {
            ($kind:expr, $step:expr, $wrap:expr) => {
                match pass.apply_step(target_day, $kind, $step, $wrap, retry_state, ctx.clock.now()) {
                    Ok(true) => completed_kinds.push($kind),
                    Ok(false) => {}
                    Err(outcome) => return Ok(outcome),
                }
            };
            ($kind:expr, $step:expr, $wrap:expr, $on_complete:expr) => {
                match pass.apply_step(target_day, $kind, $step, $wrap, retry_state, ctx.clock.now()) {
                    Ok(true) => {
                        $on_complete.await?;
                        completed_kinds.push($kind);
                    }
                    Ok(false) => {}
                    Err(outcome) => return Ok(outcome),
                }
            };
        }

        if pass.is_eligible(DataKind::Daily, target_day, ctx.clock.now(), &seals, retry_state) {
            let targets = retry_targets!(DataKind::Daily, Feeds, all_ohlcv_feeds(universe));
            let step = run_concurrent_step(
                targets, ctx.max_in_flight, shutdown,
                |feed, rx, aborted| async move { fetch_daily_for_feed(env, feed, target_day, latest_closed_day, rx, &aborted).await },
                |feed, bars| async move {
                    if let Feed::Stock(code, _) = feed
                        && let Some(oldest) = bars.iter().map(|bar| bar.day).min()
                        && oldest < target_day
                    {
                        let stored = writer.reader().stored_daily_bars(feed, oldest, target_day.add_days(-1)).await.map_err(|err| err.to_string())?;
                        if let Some((adjustment_day, ratio)) = detect_daily_mismatch(&stored, &bars, target_day) {
                            let _ = record_detected_adjustment(writer, code, adjustment_day, ratio, target_day).await.map_err(|err| err.to_string())?;
                        }
                    }
                    if let Some(bar) = bars.into_iter().find(|bar| bar.day == target_day) {
                        writer.put_daily_bars_and_extend(feed, &[bar], bound).await.map_err(|err| err.to_string())?;
                        Ok(false)
                    } else {
                        writer.extend_fill(Series::Daily(feed), bound).await.map_err(|err| err.to_string())?;
                        Ok(true)
                    }
                },
            ).await?;
            finish_kind!(DataKind::Daily, step, FailedTargets::Feeds);
        }

        if pass.is_eligible(DataKind::Minute, target_day, ctx.clock.now(), &seals, retry_state) {
            let targets = retry_targets!(DataKind::Minute, Feeds, all_ohlcv_feeds(universe));
            let step = run_concurrent_step(
                targets, ctx.max_in_flight, shutdown,
                |feed, rx, aborted| async move { fetch_minute_for_feed(env, feed, target_day, latest_closed_day, rx, &aborted).await },
                |feed, maybe_day| async move {
                    store_optional_row(writer, Series::Minute(feed), bound, maybe_day, |day| async move {
                        writer.put_minute_days_and_extend(feed, &[day], bound).await
                    }).await
                },
            ).await?;
            finish_kind!(DataKind::Minute, step, FailedTargets::Feeds);
        }

        if pass.is_eligible(DataKind::Investor, target_day, ctx.clock.now(), &seals, retry_state) {
            if target_day == latest_closed_day {
                let scans = retry_targets!(DataKind::Investor, InvestorScans, InvestorScanKey::all());
                let step = run_concurrent_step(
                    scans, ctx.max_in_flight, shutdown,
                    |scan, rx, aborted| async move { fetch_investor_scan(env, scan, target_day, rx, &aborted).await },
                    |scan, rows| {
                        let nxt_map = &universe_nxt_map;
                        async move {
                            let filtered = filter_venue_rows(rows, venue_from_flag(scan.venue), nxt_map);
                            if !filtered.is_empty() {
                                writer.put_investor_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                            }
                            Ok(false)
                        }
                    },
                ).await?;
                finish_kind!(DataKind::Investor, step, FailedTargets::InvestorScans, extend_flow_fills(writer, universe, bound, Series::Investor));
            } else {
                let targets = retry_targets!(DataKind::Investor, StockVenues, stock_flow_series_ordered(universe));
                let step = run_concurrent_step(
                    targets, ctx.max_in_flight, shutdown,
                    |(code, venue), rx, aborted| async move { fetch_past_investor_for_stock(env, code, venue, target_day, rx, &aborted).await },
                    |(code, venue), rows| async move {
                        if rows.is_empty() {
                            writer.extend_fill(Series::Investor(code, venue), bound).await.map_err(|err| err.to_string())?;
                            Ok(true)
                        } else {
                            writer.put_investor_days_and_extend(code, venue, &rows, bound).await.map_err(|err| err.to_string())?;
                            Ok(false)
                        }
                    },
                ).await?;
                finish_kind!(DataKind::Investor, step, FailedTargets::StockVenues);
            }
        }

        if pass.is_eligible(DataKind::Program, target_day, ctx.clock.now(), &seals, retry_state) {
            let scans = retry_targets!(DataKind::Program, ProgramScans, ProgramScanKey::all());
            let step = run_concurrent_step(
                scans, ctx.max_in_flight, shutdown,
                |scan, rx, aborted| async move { fetch_program_scan(env, scan, target_day, rx, &aborted).await },
                |scan, rows| {
                    let nxt_map = &universe_nxt_map;
                    async move {
                        let filtered = filter_venue_rows(rows, venue_from_flag(scan.venue), nxt_map);
                        if !filtered.is_empty() {
                            writer.put_program_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                        }
                        Ok(false)
                    }
                },
            ).await?;
            finish_kind!(DataKind::Program, step, FailedTargets::ProgramScans, extend_flow_fills(writer, universe, bound, Series::Program));
        }

        if pass.is_eligible(DataKind::ForeignHolding, target_day, ctx.clock.now(), &seals, retry_state) {
            let targets = retry_targets!(DataKind::ForeignHolding, Stocks, universe.iter().map(|s| s.code).collect());
            let step = run_concurrent_step(
                targets, ctx.max_in_flight, shutdown,
                |code, rx, aborted| async move { fetch_foreign_for_stock(env, code, target_day, rx, &aborted).await },
                |code, maybe_row| async move {
                    store_optional_row(writer, Series::ForeignHolding(code), bound, maybe_row, |row| async move {
                        writer.put_foreign_days_and_extend(code, &[row], bound).await
                    }).await
                },
            ).await?;
            finish_kind!(DataKind::ForeignHolding, step, FailedTargets::Stocks);
        }

        if pass.is_eligible(DataKind::Credit, target_day, ctx.clock.now(), &seals, retry_state) {
            let targets = retry_targets!(DataKind::Credit, Stocks, universe.iter().map(|s| s.code).collect());
            let step = run_concurrent_step(
                targets, ctx.max_in_flight, shutdown,
                |code, rx, aborted| async move { fetch_credit_for_stock(env, code, target_day, rx, &aborted).await },
                |code, maybe_row| async move {
                    store_optional_row(writer, Series::Credit(code), bound, maybe_row, |row| async move {
                        writer.put_credit_days_and_extend(code, &[row], bound).await
                    }).await
                },
            ).await?;
            finish_kind!(DataKind::Credit, step, FailedTargets::Stocks);
        }

        match process_pending_adjustments(writer, ctx, calendar, &universe_nxt_map, latest_closed_day, shutdown).await {
            Ok(_) => {}
            Err(RebuildFailure::DailyLimit(msg)) => return Ok(NightlyOutcome::DailyLimitReached(msg)),
            Err(RebuildFailure::Shutdown) => return Ok(NightlyOutcome::Shutdown),
            Err(err) => pass.last_error = Some(err.to_string()),
        }

        for kind in completed_kinds {
            let sealed = writer.advance_seal(kind, target_day).await.map_err(|err| err.to_string())?;
            seals.insert(kind, sealed);
            retry_state.clear(target_day, kind);
        }
    }

    Ok(NightlyOutcome::Done {
        nightly: pass.status,
        next_retry_at: retry_state.earliest_retry_at(),
        last_error: pass.last_error,
    })
}
