use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use domain::{Feed, IndexCode, KstDate, KstTime, StockCode, Venue};
use server::history::{
    CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, InvestorSide, InvestorUnit, MinuteDay, ProgramDay,
    Series,
};
use server::kiwoom::api::ListedMarket;
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::adjust::{detect_daily_mismatch, record_detected_adjustment};
use crate::history::backfill_plan::{
    index_feeds, merge_fill, stock_flow_series_ordered, stock_ohlcv_feeds_ordered,
};
use crate::history::fetch::{
    FetchStop, MinuteFetchPlan, RunnerStop, fetch_minute_pages, fetch_paged, start_concurrent,
};
use crate::history::run::{FetchContext, UniverseStock, kind_name};
use crate::history::schedule::{in_working_window, observation_days_back, observation_days_between, retry_delay_for_attempt};
use crate::history::status::{KindProgress, NightlyStatus, SectorDailyStatus};
use crate::history::wire::{HistoryPayload, HistoryRequestKind};
use crate::history::{SECTOR_DAILY_MIN_DAYS, sector_index_codes};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ScanMarket {
    Kospi,
    Kosdaq,
}

impl ScanMarket {
    const ALL: [Self; 2] = [Self::Kospi, Self::Kosdaq];

    const fn into_listed(self) -> ListedMarket {
        match self {
            Self::Kospi => ListedMarket::Kospi,
            Self::Kosdaq => ListedMarket::Kosdaq,
        }
    }
}

const FLOW_VENUES: [Venue; 2] = [Venue::Krx, Venue::Combined];
const INVESTOR_SIDES: [InvestorSide; 2] = [InvestorSide::Buy, InvestorSide::Sell];
const INVESTOR_UNITS: [InvestorUnit; 2] = [InvestorUnit::Amount, InvestorUnit::Quantity];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct InvestorScanKey {
    pub market: ScanMarket,
    pub venue: Venue,
    pub side: InvestorSide,
    pub unit: InvestorUnit,
}

impl InvestorScanKey {
    fn all() -> Vec<Self> {
        let mut keys = Vec::with_capacity(16);
        for market in ScanMarket::ALL {
            for venue in FLOW_VENUES {
                for side in INVESTOR_SIDES {
                    for unit in INVESTOR_UNITS {
                        keys.push(Self { market, venue, side, unit });
                    }
                }
            }
        }
        keys
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ProgramScanKey {
    pub market: ScanMarket,
    pub venue: Venue,
}

impl ProgramScanKey {
    fn all() -> Vec<Self> {
        let mut keys = Vec::with_capacity(4);
        for market in ScanMarket::ALL {
            for venue in FLOW_VENUES {
                keys.push(Self { market, venue });
            }
        }
        keys
    }
}

#[derive(Debug, Clone)]
pub enum FailedTargets {
    Feeds(BTreeSet<Feed>),
    Daily {
        feeds: BTreeSet<Feed>,
        sectors: BTreeSet<IndexCode>,
        sectors_ran: bool,
    },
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

    pub fn earliest_day_for(&self, kind: DataKind) -> Option<KstDate> {
        self.entries
            .keys()
            .filter(|&&(_, entry_kind)| entry_kind == kind)
            .map(|&(day, _)| day)
            .min()
    }

    pub fn prune_sealed(&mut self, seals: &BTreeMap<DataKind, KstDate>) {
        self.entries
            .retain(|&(day, kind), _| seals.get(&kind).is_none_or(|&sealed| sealed < day));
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

#[derive(Clone, Copy)]
pub struct NightlyScope<'a> {
    pub calendar: &'a Calendar,
    pub universe: &'a [UniverseStock],
    pub latest_closed_day: KstDate,
}

#[derive(Clone, Copy)]
pub struct NightlyProgress<'a> {
    pub nightly: &'a NightlyStatus,
    pub sector_daily: Option<&'a SectorDailyStatus>,
    pub seals: &'a BTreeMap<DataKind, KstDate>,
    pub unsealed_floors: &'a BTreeMap<DataKind, KstDate>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NightlyOutcome {
    Done {
        nightly: NightlyStatus,
        sector_daily: Option<SectorDailyStatus>,
        next_retry_at: Option<KstTime>,
        last_error: Option<String>,
    },
    DailyLimitReached(String),
    WindowClosed,
    Shutdown,
}

fn runner_stop_into_outcome(stop: RunnerStop) -> NightlyOutcome {
    match stop {
        RunnerStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
        RunnerStop::WindowClosed => NightlyOutcome::WindowClosed,
        RunnerStop::Shutdown => NightlyOutcome::Shutdown,
    }
}

struct StepOutcome<K> {
    progress: KindProgress,
    failed: BTreeSet<K>,
    stop: Option<RunnerStop>,
    last_error: Option<String>,
}

pub fn prune_sealed_floors(floors: &mut BTreeMap<DataKind, KstDate>, seals: &BTreeMap<DataKind, KstDate>) {
    floors.retain(|kind, floor| seals.get(kind).is_none_or(|&sealed| sealed < *floor));
}

fn record_unsealed_floor(floors: &mut BTreeMap<DataKind, KstDate>, seals: &BTreeMap<DataKind, KstDate>, kind: DataKind, target_day: KstDate) {
    if !seals.contains_key(&kind) {
        floors.entry(kind).and_modify(|day| *day = (*day).min(target_day)).or_insert(target_day);
    }
}

fn record_all_unsealed_floors(floors: &mut BTreeMap<DataKind, KstDate>, seals: &BTreeMap<DataKind, KstDate>, target_day: KstDate) {
    for kind in DataKind::ALL {
        record_unsealed_floor(floors, seals, kind, target_day);
    }
}

pub fn unsealed_days(
    seals: &BTreeMap<DataKind, KstDate>,
    retry_state: &NightlyRetryState,
    persistent_floors: &BTreeMap<DataKind, KstDate>,
    calendar: &Calendar,
    latest: KstDate,
) -> Vec<KstDate> {
    let min_sealed = seals.values().copied().min();
    let mut earliest_needed: Option<KstDate> = None;

    for kind in DataKind::ALL {
        let needed = match seals.get(&kind).copied() {
            Some(sealed) if sealed >= latest => None,
            Some(sealed) => observation_days_between(calendar, sealed, latest).into_iter().next(),
            None => {
                let tracked = [persistent_floors.get(&kind).copied(), retry_state.earliest_day_for(kind)]
                    .into_iter()
                    .flatten()
                    .min();
                let day = tracked.or_else(|| min_sealed.map(|min| min.min(latest))).unwrap_or(latest);
                Some(day.min(latest))
            }
        };
        if let Some(day) = needed {
            earliest_needed = Some(earliest_needed.map_or(day, |prev| prev.min(day)));
        }
    }

    match earliest_needed {
        Some(start) => observation_days_between(calendar, start.add_days(-1), latest),
        None => Vec::new(),
    }
}

fn all_ohlcv_feeds(universe: &[UniverseStock]) -> Vec<Feed> {
    let mut feeds = stock_ohlcv_feeds_ordered(universe);
    feeds.extend(index_feeds());
    feeds
}

fn match_single_day_page<T>(
    rows: Vec<T>,
    empty_response: bool,
    target_day: KstDate,
    matched: &mut Option<T>,
    day_of: fn(&T) -> KstDate,
) -> bool {
    let mut oldest_in_page: Option<KstDate> = None;
    for row in rows {
        let day = day_of(&row);
        oldest_in_page = Some(oldest_in_page.map_or(day, |prev| prev.min(day)));
        if day == target_day && matched.is_none() {
            *matched = Some(row);
        }
    }
    empty_response || oldest_in_page.is_some_and(|oldest| oldest <= target_day)
}

#[derive(Clone, Copy)]
struct DailyFetchPlan {
    feed: Feed,
    target_day: KstDate,
    latest_closed_day: KstDate,
    stop_at_day: Option<KstDate>,
}

async fn fetch_daily_for_feed(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    plan: DailyFetchPlan,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<DailyBar>, FetchStop> {
    let DailyFetchPlan { feed, target_day, latest_closed_day, stop_at_day } = plan;
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily {
            code: code.as_str().to_owned(),
            venue,
            base: latest_closed_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexDaily {
            code: code.as_str().to_owned(),
            base: target_day.yyyymmdd(),
        },
    };
    let single_page = stop_at_day.is_none() && (matches!(feed, Feed::Index(_)) || target_day == latest_closed_day);
    let stop_day = stop_at_day.unwrap_or(target_day);
    let by_day: BTreeMap<KstDate, DailyBar> = fetch_paged(ctx, Some(calendar), kind, true, &mut shutdown, aborted, |by_day: &mut BTreeMap<KstDate, DailyBar>, response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
        };
        let mut oldest_in_page: Option<KstDate> = None;
        for bar in rows {
            oldest_in_page = Some(oldest_in_page.map_or(bar.day, |prev| prev.min(bar.day)));
            if !matches!(feed, Feed::Index(_)) || bar.day <= target_day {
                by_day.entry(bar.day).or_insert(bar);
            }
        }
        Ok(single_page || empty_response || oldest_in_page.is_some_and(|oldest| oldest <= stop_day))
    })
    .await?;
    Ok(by_day.into_values().collect())
}

async fn fetch_minute_for_feed(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    feed: Feed,
    target_day: KstDate,
    latest_closed_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<MinuteDay>, FetchStop> {
    let base_day = match feed {
        Feed::Stock(_, _) => latest_closed_day,
        Feed::Index(_) => target_day,
    };
    let plan = MinuteFetchPlan {
        feed,
        base_day,
        stop_before_day: Some(target_day),
        max_day_inclusive: latest_closed_day,
    };
    let res = fetch_minute_pages(ctx, Some(calendar), plan, &mut shutdown, aborted).await?;
    Ok(res.days.into_iter().find(|day| day.day() == target_day))
}

async fn fetch_investor_scan(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    scan: InvestorScanKey,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<(StockCode, InvestorDay)>, FetchStop> {
    let kind = HistoryRequestKind::InvestorAfterClose {
        market: scan.market.into_listed(),
        venue: scan.venue,
        day: target_day.yyyymmdd(),
        side: scan.side,
        unit: scan.unit,
    };
    fetch_paged(ctx, Some(calendar), kind, false, &mut shutdown, aborted, |out: &mut Vec<(StockCode, InvestorDay)>, response| match response.payload {
        HistoryPayload::InvestorAfterClose { rows, empty_response } => {
            out.extend(rows);
            Ok(empty_response)
        }
        other => Err(FetchStop::Failed(format!("예상치 못한 장마감 투자자 응답 형식: {other:?}"))),
    })
    .await
}

async fn fetch_past_investor_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    venue: Venue,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<InvestorDay>, FetchStop> {
    let mut collected = Vec::new();
    for side in INVESTOR_SIDES {
        for unit in INVESTOR_UNITS {
            let kind = HistoryRequestKind::InvestorHistory {
                code: code.as_str().to_owned(),
                venue,
                dt: target_day.yyyymmdd(),
                side,
                unit,
            };
            let combo_rows: Vec<InvestorDay> = fetch_paged(ctx, Some(calendar), kind, true, &mut shutdown, aborted, |combo_rows: &mut Vec<InvestorDay>, response| {
                let (rows, empty_response) = match response.payload {
                    HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                    other => return Err(FetchStop::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                };
                let mut oldest_in_page: Option<KstDate> = None;
                for row in rows {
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
    }
    Ok(collected)
}

async fn fetch_program_scan(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    scan: ProgramScanKey,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<(StockCode, ProgramDay)>, FetchStop> {
    let kind = HistoryRequestKind::ProgramDaily {
        market: scan.market.into_listed(),
        venue: scan.venue,
        dt: target_day.yyyymmdd(),
    };
    fetch_paged(ctx, Some(calendar), kind, false, &mut shutdown, aborted, |out: &mut Vec<(StockCode, ProgramDay)>, response| match response.payload {
        HistoryPayload::ProgramDaily { rows, empty_response } => {
            out.extend(rows);
            Ok(empty_response)
        }
        other => Err(FetchStop::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
    })
    .await
}

async fn fetch_foreign_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<ForeignHoldingDay>, FetchStop> {
    let kind = HistoryRequestKind::ForeignHolding { code: code.as_str().to_owned() };
    fetch_paged(ctx, Some(calendar), kind, true, &mut shutdown, aborted, |matched, response| {
        ctx.record_ka10008_page_rows(response.raw_row_count);
        let (rows, empty_response) = match response.payload {
            HistoryPayload::ForeignHolding { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
        };
        Ok(match_single_day_page(rows, empty_response, target_day, matched, |row: &ForeignHoldingDay| row.day))
    })
    .await
}

async fn fetch_credit_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<CreditDay>, FetchStop> {
    let kind = HistoryRequestKind::CreditBalance {
        code: code.as_str().to_owned(),
        qry_dt: target_day.yyyymmdd(),
    };
    fetch_paged(ctx, Some(calendar), kind, true, &mut shutdown, aborted, |matched, response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::CreditBalance { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
        };
        let no_credit_rows = empty_response || rows.is_empty();
        Ok(match_single_day_page(rows, no_credit_rows, target_day, matched, |row: &CreditDay| row.day))
    })
    .await
}

async fn run_step<K, T, Fetch, FetchFut, Handle, HandleFut, Heartbeat>(
    targets: Vec<K>,
    ctx: &FetchContext<'_>,
    shutdown: &watch::Receiver<bool>,
    mut heartbeat: Heartbeat,
    fetch: Fetch,
    mut on_ok: Handle,
) -> Result<StepOutcome<K>, String>
where
    K: Copy + Ord,
    Fetch: Fn(K, watch::Receiver<bool>, Arc<AtomicBool>) -> FetchFut,
    FetchFut: Future<Output = Result<T, FetchStop>>,
    Handle: FnMut(K, T) -> HandleFut,
    HandleFut: Future<Output = Result<bool, String>>,
    Heartbeat: FnMut(KstTime),
{
    let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
    let mut failed = BTreeSet::new();
    let mut last_error: Option<String> = None;

    let mut runner = start_concurrent(targets, ctx, shutdown, |item, rx, aborted| {
        let fut = fetch(item, rx, aborted);
        async move { (item, fut.await) }
    });
    while let Some((item, result)) = runner.next(ctx.clock, &mut heartbeat).await {
        match result {
            Ok(value) => {
                if on_ok(item, value).await? {
                    progress.missing_day += 1;
                }
                progress.done += 1;
            }
            Err(FetchStop::Failed(msg)) => {
                last_error = Some(msg);
                progress.failed += 1;
                failed.insert(item);
            }
            Err(other) => runner.record_stop(other),
        }
    }

    Ok(StepOutcome {
        progress,
        failed,
        stop: runner.into_stop(),
        last_error,
    })
}

struct PassState<'a> {
    status: NightlyStatus,
    sector_daily: Option<SectorDailyStatus>,
    blocked_kinds: BTreeSet<DataKind>,
    last_error: Option<String>,
    seals: BTreeMap<DataKind, KstDate>,
    retry_state: &'a mut NightlyRetryState,
    persistent_floors: BTreeMap<DataKind, KstDate>,
}

impl PassState<'_> {
    fn progress(&self) -> NightlyProgress<'_> {
        NightlyProgress {
            nightly: &self.status,
            sector_daily: self.sector_daily.as_ref(),
            seals: &self.seals,
            unsealed_floors: &self.persistent_floors,
        }
    }

    fn is_eligible(&self, kind: DataKind, target_day: KstDate, now: KstTime) -> bool {
        !self.blocked_kinds.contains(&kind)
            && self.seals.get(&kind).is_none_or(|&sealed| sealed < target_day)
            && self.retry_state.get(target_day, kind).is_none_or(|entry| now >= entry.next_retry_at)
    }

    fn apply_step<K>(
        &mut self,
        target_day: KstDate,
        kind: DataKind,
        step: StepOutcome<K>,
        wrap_failed: fn(BTreeSet<K>) -> FailedTargets,
        now: KstTime,
    ) -> Result<bool, RunnerStop> {
        self.status.kinds.insert(kind_name(kind).to_owned(), step.progress);
        if let Some(err) = step.last_error {
            self.last_error = Some(err);
        }
        if let Some(stop) = step.stop {
            record_all_unsealed_floors(&mut self.persistent_floors, &self.seals, target_day);
            return Err(stop);
        }
        if step.failed.is_empty() {
            Ok(true)
        } else {
            record_unsealed_floor(&mut self.persistent_floors, &self.seals, kind, target_day);
            self.retry_state.record_failure(target_day, kind, wrap_failed(step.failed), now);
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

fn retry_feeds(retry: &NightlyRetryState, day: KstDate, kind: DataKind, universe: &[UniverseStock]) -> Vec<Feed> {
    match retry.get(day, kind) {
        Some(KindRetry { failed: FailedTargets::Feeds(failed), .. }) => failed.iter().copied().collect(),
        _ => all_ohlcv_feeds(universe),
    }
}

fn retry_stocks(retry: &NightlyRetryState, day: KstDate, kind: DataKind, universe: &[UniverseStock]) -> Vec<StockCode> {
    match retry.get(day, kind) {
        Some(KindRetry { failed: FailedTargets::Stocks(failed), .. }) => failed.iter().copied().collect(),
        _ => universe.iter().map(|s| s.code).collect(),
    }
}

pub async fn run_nightly_pass<F>(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    scope: NightlyScope<'_>,
    retry_state: &mut NightlyRetryState,
    shutdown: &mut watch::Receiver<bool>,
    mut on_status: F,
) -> Result<NightlyOutcome, String>
where
    F: FnMut(NightlyProgress<'_>),
{
    let NightlyScope { calendar, universe, latest_closed_day } = scope;
    let seals = writer.reader().seals().await.map_err(|err| err.to_string())?;
    let mut persistent_floors = writer.reader().unsealed_floors().await.map_err(|err| err.to_string())?;
    retry_state.prune_sealed(&seals);
    prune_sealed_floors(&mut persistent_floors, &seals);
    let days = unsealed_days(&seals, retry_state, &persistent_floors, calendar, latest_closed_day);
    let mut pass = PassState {
        status: NightlyStatus::default(),
        sector_daily: None,
        blocked_kinds: BTreeSet::new(),
        last_error: None,
        seals,
        retry_state,
        persistent_floors,
    };
    if days.is_empty() {
        return Ok(NightlyOutcome::Done {
            nightly: pass.status,
            sector_daily: None,
            next_retry_at: pass.retry_state.earliest_retry_at(),
            last_error: None,
        });
    }

    let universe_nxt_map: HashMap<StockCode, bool> = universe.iter().map(|stock| (stock.code, stock.nxt_enabled)).collect();

    for target_day in days {
        let unsealed_for_day: Vec<(DataKind, KstDate)> = DataKind::ALL
            .into_iter()
            .filter(|kind| !pass.seals.contains_key(kind))
            .map(|kind| (kind, target_day))
            .collect();
        if !unsealed_for_day.is_empty() {
            writer.record_unsealed_floors(&unsealed_for_day).await.map_err(|err| err.to_string())?;
            record_all_unsealed_floors(&mut pass.persistent_floors, &pass.seals, target_day);
        }
        if *shutdown.borrow() {
            return Ok(NightlyOutcome::Shutdown);
        }
        if !in_working_window(calendar, ctx.clock.now()) {
            return Ok(NightlyOutcome::WindowClosed);
        }

        pass.status.target_day = Some(target_day.yyyymmdd());
        pass.status.kinds.clear();
        on_status(pass.progress());
        let mut completed_kinds: Vec<DataKind> = Vec::new();
        let bound = FillBound { filled_from: target_day, earliest: None };
        let now = ctx.clock.now();

        for kind in DataKind::ALL {
            if pass.retry_state.get(target_day, kind).is_some_and(|entry| now < entry.next_retry_at) {
                pass.blocked_kinds.insert(kind);
            }
        }

        if pass.is_eligible(DataKind::Daily, target_day, ctx.clock.now()) {
            let (core_targets, sector_targets, mut sectors_ran) = match pass.retry_state.get(target_day, DataKind::Daily) {
                Some(KindRetry { failed: FailedTargets::Daily { feeds, sectors, sectors_ran }, .. }) => {
                    let next_sectors = if *sectors_ran {
                        sectors.iter().copied().collect()
                    } else if target_day == latest_closed_day {
                        sector_index_codes()
                    } else {
                        Vec::new()
                    };
                    (feeds.iter().copied().collect(), next_sectors, *sectors_ran)
                }
                _ => {
                    let next_sectors = if target_day == latest_closed_day {
                        sector_index_codes()
                    } else {
                        Vec::new()
                    };
                    (all_ohlcv_feeds(universe), next_sectors, false)
                }
            };

            let failed_core = if core_targets.is_empty() {
                pass.status.kinds.insert(kind_name(DataKind::Daily).to_owned(), KindProgress::default());
                BTreeSet::new()
            } else {
                let progress_ref = pass.progress();
                let step = run_step(
                    core_targets,
                    ctx,
                    shutdown,
                    |_| on_status(progress_ref),
                    |feed, rx, aborted| async move {
                        let plan = DailyFetchPlan { feed, target_day, latest_closed_day, stop_at_day: None };
                        fetch_daily_for_feed(ctx, calendar, plan, rx, &aborted).await
                    },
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
                )
                .await?;
                pass.status.kinds.insert(kind_name(DataKind::Daily).to_owned(), step.progress);
                if let Some(err) = step.last_error {
                    pass.last_error = Some(err);
                }
                if let Some(stop) = step.stop {
                    record_all_unsealed_floors(&mut pass.persistent_floors, &pass.seals, target_day);
                    return Ok(runner_stop_into_outcome(stop));
                }
                on_status(pass.progress());
                step.failed
            };

            let failed_sectors = if sector_targets.is_empty() {
                BTreeSet::new()
            } else {
                let d20 = observation_days_back(calendar, target_day, SECTOR_DAILY_MIN_DAYS);
                let initial_progress = writer.reader().index_daily_fill_progress().await.map_err(|err| err.to_string())?;
                let covered_codes: BTreeSet<IndexCode> = initial_progress
                    .iter()
                    .filter(|(_, bound)| bound.earliest.is_some() || bound.filled_from <= d20)
                    .map(|(&code, _)| code)
                    .collect();
                let sector_progress = std::sync::Mutex::new(initial_progress);
                let progress_ref = pass.progress();
                let step = run_step(
                    sector_targets,
                    ctx,
                    shutdown,
                    |_| on_status(progress_ref),
                    |code, rx, aborted| {
                        let plan = DailyFetchPlan {
                            feed: Feed::Index(code),
                            target_day,
                            latest_closed_day,
                            stop_at_day: (!covered_codes.contains(&code)).then_some(d20),
                        };
                        async move { fetch_daily_for_feed(ctx, calendar, plan, rx, &aborted).await }
                    },
                    |code, bars| {
                        let feed = Feed::Index(code);
                        let (sector_bound, is_empty) = if bars.is_empty() {
                            (FillBound { filled_from: target_day, earliest: None }, true)
                        } else {
                            let oldest = bars.first().map(|bar| bar.day).unwrap_or(target_day).min(target_day);
                            (FillBound { filled_from: oldest, earliest: None }, false)
                        };
                        let has_target = bars.iter().any(|bar| bar.day == target_day);
                        let progress_lock = &sector_progress;
                        async move {
                            if is_empty {
                                writer.extend_fill(Series::Daily(feed), sector_bound).await.map_err(|err| err.to_string())?;
                            } else {
                                writer.put_daily_bars_and_extend(feed, &bars, sector_bound).await.map_err(|err| err.to_string())?;
                            }
                            let mut map = progress_lock.lock().expect("업종 일봉 진행 잠금");
                            let merged = merge_fill(map.get(&code).copied(), sector_bound);
                            map.insert(code, merged);
                            Ok(is_empty || !has_target)
                        }
                    },
                )
                .await?;
                if let Some(err) = step.last_error {
                    pass.last_error = Some(err);
                }
                if let Some(stop) = step.stop {
                    record_all_unsealed_floors(&mut pass.persistent_floors, &pass.seals, target_day);
                    return Ok(runner_stop_into_outcome(stop));
                }
                sectors_ran = true;
                let filled_series = {
                    let map = sector_progress.lock().expect("업종 일봉 진행 잠금");
                    sector_index_codes()
                        .into_iter()
                        .filter(|code| map.contains_key(code))
                        .count()
                };
                pass.sector_daily = Some(SectorDailyStatus {
                    target_day: Some(target_day.yyyymmdd()),
                    done: step.progress.done,
                    failed: step.progress.failed,
                    total: step.progress.total,
                    filled_series,
                });
                on_status(pass.progress());
                step.failed
            };

            if failed_core.is_empty() && failed_sectors.is_empty() {
                completed_kinds.push(DataKind::Daily);
            } else {
                record_unsealed_floor(&mut pass.persistent_floors, &pass.seals, DataKind::Daily, target_day);
                pass.retry_state.record_failure(
                    target_day,
                    DataKind::Daily,
                    FailedTargets::Daily { feeds: failed_core, sectors: failed_sectors, sectors_ran },
                    ctx.clock.now(),
                );
                pass.blocked_kinds.insert(DataKind::Daily);
            }
            on_status(pass.progress());
        }

        if pass.is_eligible(DataKind::Minute, target_day, ctx.clock.now()) {
            let targets = retry_feeds(pass.retry_state, target_day, DataKind::Minute, universe);
            let progress_ref = pass.progress();
            let step = run_step(
                targets,
                ctx,
                shutdown,
                |_| on_status(progress_ref),
                |feed, rx, aborted| async move { fetch_minute_for_feed(ctx, calendar, feed, target_day, latest_closed_day, rx, &aborted).await },
                |feed, maybe_day| async move {
                    store_optional_row(writer, Series::Minute(feed), bound, maybe_day, |day| async move {
                        writer.put_minute_days_and_extend(feed, &[day], bound).await
                    })
                    .await
                },
            )
            .await?;
            match pass.apply_step(target_day, DataKind::Minute, step, FailedTargets::Feeds, ctx.clock.now()) {
                Ok(true) => completed_kinds.push(DataKind::Minute),
                Ok(false) => {}
                Err(stop) => return Ok(runner_stop_into_outcome(stop)),
            }
            on_status(pass.progress());
        }

        if pass.is_eligible(DataKind::Investor, target_day, ctx.clock.now()) {
            let progress_ref = pass.progress();
            if target_day == latest_closed_day {
                let scans = match pass.retry_state.get(target_day, DataKind::Investor) {
                    Some(KindRetry { failed: FailedTargets::InvestorScans(failed), .. }) => failed.iter().copied().collect(),
                    _ => InvestorScanKey::all(),
                };
                let step = run_step(
                    scans,
                    ctx,
                    shutdown,
                    |_| on_status(progress_ref),
                    |scan, rx, aborted| async move { fetch_investor_scan(ctx, calendar, scan, target_day, rx, &aborted).await },
                    |scan, rows| {
                        let nxt_map = &universe_nxt_map;
                        async move {
                            let filtered = filter_venue_rows(rows, scan.venue, nxt_map);
                            if !filtered.is_empty() {
                                writer.put_investor_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                            }
                            Ok(false)
                        }
                    },
                )
                .await?;
                match pass.apply_step(target_day, DataKind::Investor, step, FailedTargets::InvestorScans, ctx.clock.now()) {
                    Ok(true) => {
                        extend_flow_fills(writer, universe, bound, Series::Investor).await?;
                        completed_kinds.push(DataKind::Investor);
                    }
                    Ok(false) => {}
                    Err(stop) => return Ok(runner_stop_into_outcome(stop)),
                }
            } else {
                let targets = match pass.retry_state.get(target_day, DataKind::Investor) {
                    Some(KindRetry { failed: FailedTargets::StockVenues(failed), .. }) => failed.iter().copied().collect(),
                    _ => stock_flow_series_ordered(universe),
                };
                let step = run_step(
                    targets,
                    ctx,
                    shutdown,
                    |_| on_status(progress_ref),
                    |(code, venue), rx, aborted| async move { fetch_past_investor_for_stock(ctx, calendar, code, venue, target_day, rx, &aborted).await },
                    |(code, venue), rows| async move {
                        if rows.is_empty() {
                            writer.extend_fill(Series::Investor(code, venue), bound).await.map_err(|err| err.to_string())?;
                            Ok(true)
                        } else {
                            writer.put_investor_days_and_extend(code, venue, &rows, bound).await.map_err(|err| err.to_string())?;
                            Ok(false)
                        }
                    },
                )
                .await?;
                match pass.apply_step(target_day, DataKind::Investor, step, FailedTargets::StockVenues, ctx.clock.now()) {
                    Ok(true) => completed_kinds.push(DataKind::Investor),
                    Ok(false) => {}
                    Err(stop) => return Ok(runner_stop_into_outcome(stop)),
                }
            }
            on_status(pass.progress());
        }

        if pass.is_eligible(DataKind::Program, target_day, ctx.clock.now()) {
            let scans = match pass.retry_state.get(target_day, DataKind::Program) {
                Some(KindRetry { failed: FailedTargets::ProgramScans(failed), .. }) => failed.iter().copied().collect(),
                _ => ProgramScanKey::all(),
            };
            let progress_ref = pass.progress();
            let step = run_step(
                scans,
                ctx,
                shutdown,
                |_| on_status(progress_ref),
                |scan, rx, aborted| async move { fetch_program_scan(ctx, calendar, scan, target_day, rx, &aborted).await },
                |scan, rows| {
                    let nxt_map = &universe_nxt_map;
                    async move {
                        let filtered = filter_venue_rows(rows, scan.venue, nxt_map);
                        if !filtered.is_empty() {
                            writer.put_program_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                        }
                        Ok(false)
                    }
                },
            )
            .await?;
            match pass.apply_step(target_day, DataKind::Program, step, FailedTargets::ProgramScans, ctx.clock.now()) {
                Ok(true) => {
                    extend_flow_fills(writer, universe, bound, Series::Program).await?;
                    completed_kinds.push(DataKind::Program);
                }
                Ok(false) => {}
                Err(stop) => return Ok(runner_stop_into_outcome(stop)),
            }
            on_status(pass.progress());
        }

        if pass.is_eligible(DataKind::ForeignHolding, target_day, ctx.clock.now()) {
            let targets = retry_stocks(pass.retry_state, target_day, DataKind::ForeignHolding, universe);
            let progress_ref = pass.progress();
            let step = run_step(
                targets,
                ctx,
                shutdown,
                |_| on_status(progress_ref),
                |code, rx, aborted| async move { fetch_foreign_for_stock(ctx, calendar, code, target_day, rx, &aborted).await },
                |code, maybe_row| async move {
                    store_optional_row(writer, Series::ForeignHolding(code), bound, maybe_row, |row| async move {
                        writer.put_foreign_days_and_extend(code, &[row], bound).await
                    })
                    .await
                },
            )
            .await?;
            match pass.apply_step(target_day, DataKind::ForeignHolding, step, FailedTargets::Stocks, ctx.clock.now()) {
                Ok(true) => completed_kinds.push(DataKind::ForeignHolding),
                Ok(false) => {}
                Err(stop) => return Ok(runner_stop_into_outcome(stop)),
            }
            on_status(pass.progress());
        }

        if pass.is_eligible(DataKind::Credit, target_day, ctx.clock.now()) {
            let targets = retry_stocks(pass.retry_state, target_day, DataKind::Credit, universe);
            let progress_ref = pass.progress();
            let step = run_step(
                targets,
                ctx,
                shutdown,
                |_| on_status(progress_ref),
                |code, rx, aborted| async move { fetch_credit_for_stock(ctx, calendar, code, target_day, rx, &aborted).await },
                |code, maybe_row| async move {
                    store_optional_row(writer, Series::Credit(code), bound, maybe_row, |row| async move {
                        writer.put_credit_days_and_extend(code, &[row], bound).await
                    })
                    .await
                },
            )
            .await?;
            match pass.apply_step(target_day, DataKind::Credit, step, FailedTargets::Stocks, ctx.clock.now()) {
                Ok(true) => completed_kinds.push(DataKind::Credit),
                Ok(false) => {}
                Err(stop) => return Ok(runner_stop_into_outcome(stop)),
            }
            on_status(pass.progress());
        }

        for kind in completed_kinds {
            let sealed = writer.advance_seal(kind, target_day).await.map_err(|err| err.to_string())?;
            pass.seals.insert(kind, sealed);
            pass.retry_state.clear(target_day, kind);
        }
        pass.retry_state.prune_sealed(&pass.seals);
        prune_sealed_floors(&mut pass.persistent_floors, &pass.seals);
        on_status(pass.progress());
    }

    Ok(NightlyOutcome::Done {
        nightly: pass.status,
        sector_daily: pass.sector_daily,
        next_retry_at: pass.retry_state.earliest_retry_at(),
        last_error: pass.last_error,
    })
}
