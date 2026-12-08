use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::{KstDate, KstTime, Listing, ListingRow, StockCode, Symbol};
use server::clock::Clock;
use server::config::Secret;
use server::history::{DataKind, HistoryError, HistoryWriter};
use server::shared_data::{Board, DataKind as SharedDataKind, SymbolsBody};
use tokio::sync::watch;

use crate::args::Arguments;
use crate::calendar::{CachedHolidaysOnly, Calendar};
use crate::collect::config::process_variables;
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::history::adjust::{
    MorningCheckOutcome, RebuildFailure, has_morning_snapshot, process_pending_adjustments, run_morning_check,
};
use crate::history::backfill::{
    BackfillOutcome, BackfillScope, ScreenerImportOutcome, import_screener_copy, run_backfill_pass,
};
use crate::history::backfill_plan::count_filled_sector_daily;
use crate::history::client::{FetchError, HistoryClient};
use crate::history::config::{RUN_SPEC, RunConfig};
use crate::history::fetch::STATUS_HEARTBEAT_SECS;
use crate::history::nightly::{
    NightlyOutcome, NightlyRetryState, NightlyScope, prune_sealed_floors, run_nightly_pass, unsealed_days,
};
use crate::history::schedule::{
    in_maintenance_window, in_working_window, is_morning_check_window, latest_closed_observation_day, maintenance_ends_at, next_wake_time,
    retry_delay_for_attempt,
};
use crate::history::status::{
    BackfillStatus, HistoryPhase, HistoryStatus, NightlyStatus, STATUS_FORMAT_VERSION, SectorDailyStatus, read_status, write_status,
};
use crate::history::sector_index_codes;
use crate::history::wire::{HistoryFetchRequest, HistoryFetchResponse};
use crate::universe::read_listing_upto;

const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(15);
const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);
const COOLING_RETRY_ATTEMPTS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UniverseStock {
    pub code: StockCode,
    pub nxt_enabled: bool,
}

pub struct FetchContext<'a> {
    pub client: &'a HistoryClient,
    pub clock: &'a Clock,
    pub max_in_flight: usize,
    pub requests_today: AtomicU64,
    pub dropped_rows: AtomicU64,
    pub ka10008_rows_per_page: Mutex<Option<usize>>,
}

impl<'a> FetchContext<'a> {
    pub fn new(client: &'a HistoryClient, clock: &'a Clock, max_in_flight: usize) -> Self {
        Self {
            client,
            clock,
            max_in_flight: max_in_flight.max(1),
            requests_today: AtomicU64::new(0),
            dropped_rows: AtomicU64::new(0),
            ka10008_rows_per_page: Mutex::new(None),
        }
    }

    pub async fn fetch(
        &self,
        request: &HistoryFetchRequest,
        shutdown: &mut watch::Receiver<bool>,
    ) -> Result<HistoryFetchResponse, FetchError> {
        self.requests_today.fetch_add(1, Ordering::Relaxed);
        let response = self
            .client
            .fetch_with_cooling_retry(request, self.clock, shutdown, COOLING_RETRY_ATTEMPTS)
            .await?;
        if !response.dropped.is_empty() {
            self.dropped_rows.fetch_add(response.dropped.len() as u64, Ordering::Relaxed);
        }
        Ok(response)
    }

    pub fn record_ka10008_page_rows(&self, raw_row_count: usize) {
        if raw_row_count == 0 {
            return;
        }
        let mut guard = self.ka10008_rows_per_page.lock().unwrap_or_else(|err| err.into_inner());
        if guard.is_none() {
            *guard = Some(raw_row_count);
        }
    }

    pub fn ka10008_rows_per_page(&self) -> Option<usize> {
        *self.ka10008_rows_per_page.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn requests_today(&self) -> u64 {
        self.requests_today.load(Ordering::Relaxed)
    }

    pub fn dropped_rows(&self) -> u64 {
        self.dropped_rows.load(Ordering::Relaxed)
    }

    pub fn reset_daily_requests(&self) {
        self.requests_today.store(0, Ordering::Relaxed);
    }
}

pub fn date_to_u32(date: KstDate) -> u32 {
    (date.year() as u32) * 10_000 + u32::from(date.month()) * 100 + u32::from(date.day())
}

pub const fn kind_name(kind: DataKind) -> &'static str {
    match kind {
        DataKind::Minute => "minute",
        DataKind::Daily => "daily",
        DataKind::Investor => "investor",
        DataKind::Program => "program",
        DataKind::ForeignHolding => "foreign_holding",
        DataKind::Credit => "credit",
    }
}

fn parse_kind_name(name: &str) -> Option<DataKind> {
    match name {
        "minute" => Some(DataKind::Minute),
        "daily" => Some(DataKind::Daily),
        "investor" => Some(DataKind::Investor),
        "program" => Some(DataKind::Program),
        "foreign_holding" => Some(DataKind::ForeignHolding),
        "credit" => Some(DataKind::Credit),
        _ => None,
    }
}

fn load_legacy_status_floors(state_dir: &Path) -> BTreeMap<DataKind, KstDate> {
    let status = match read_status(state_dir) {
        Ok(Some(status)) => status,
        Ok(None) => return BTreeMap::new(),
        Err(reason) => {
            tracing::warn!(%reason, "v1 히스토리 상태 파일에서 미봉인 하한을 읽지 못해 건너뜁니다");
            return BTreeMap::new();
        }
    };
    let mut floors = BTreeMap::new();
    for (kind_str, date_str) in status.unsealed_floors {
        if let (Some(kind), Some(day)) = (parse_kind_name(&kind_str), KstDate::parse_yyyymmdd(&date_str)) {
            floors.insert(kind, day);
        }
    }
    floors
}

pub fn load_universe(data_dir: &Path, shared_dir: &Path, date: KstDate) -> Result<Vec<UniverseStock>, String> {
    let date_u32 = date_to_u32(date);
    if let Ok(Some(file)) = read_listing_upto(data_dir, date_u32)
        && !file.stocks.is_empty()
    {
        let mut by_code: BTreeMap<StockCode, bool> = BTreeMap::new();
        for stock in file.stocks {
            if let Ok(code) = StockCode::parse(&stock.code) {
                by_code
                    .entry(code)
                    .and_modify(|nxt| *nxt |= stock.nxt_enabled)
                    .or_insert(stock.nxt_enabled);
            }
        }
        if !by_code.is_empty() {
            return Ok(by_code
                .into_iter()
                .map(|(code, nxt_enabled)| UniverseStock { code, nxt_enabled })
                .collect());
        }
    }

    let board = Board::<SymbolsBody>::new(SharedDataKind::Symbols);
    board.poll(shared_dir);
    if let Some(loaded) = board.current() {
        let mut by_code: BTreeMap<StockCode, bool> = BTreeMap::new();
        for row in &loaded.body.rows {
            let listing_row = ListingRow::from(row);
            if let Listing::Include(info) = domain::classify(&listing_row)
                && let Symbol::Stock(code) = info.symbol
            {
                by_code
                    .entry(code)
                    .and_modify(|nxt| *nxt |= info.nxt_enabled)
                    .or_insert(info.nxt_enabled);
            }
        }
        if !by_code.is_empty() {
            return Ok(by_code
                .into_iter()
                .map(|(code, nxt_enabled)| UniverseStock { code, nxt_enabled })
                .collect());
        }
    }

    Err("종목 목록 파일이 없습니다".to_owned())
}

pub struct HistoryRuntime {
    pub config: RunConfig,
    pub clock: Clock,
    pub poll_interval: Duration,
}

fn kind_dates_to_map(dates: &BTreeMap<DataKind, KstDate>) -> BTreeMap<String, String> {
    dates
        .iter()
        .map(|(&kind, &day)| (kind_name(kind).to_owned(), day.yyyymmdd()))
        .collect()
}

async fn load_calendar(data_dir: &Path, now: KstTime) -> Calendar {
    Calendar::load(data_dir, &CachedHolidaysOnly, &Secret::new(String::new()), now.unix().saturating_mul(1_000)).await
}

fn min_time(a: Option<KstTime>, b: Option<KstTime>) -> Option<KstTime> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.min(y)),
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (None, None) => None,
    }
}

async fn wait_for_next_tick(
    clock: &Clock,
    wake_at: Option<KstTime>,
    poll_interval: Duration,
    shutdown: &mut watch::Receiver<bool>,
) {
    let now = clock.now();
    let target = wake_at.filter(|&at| at > now);
    if poll_interval < Duration::from_secs(1) {
        match target {
            Some(at) => {
                tokio::select! {
                    _ = shutdown.wait_for(|stop| *stop) => {}
                    _ = clock.sleep_until(at) => {}
                    _ = tokio::time::sleep(poll_interval) => {}
                }
            }
            None => {
                tokio::select! {
                    _ = shutdown.wait_for(|stop| *stop) => {}
                    _ = tokio::time::sleep(poll_interval) => {}
                }
            }
        }
        return;
    }

    let poll_secs = i64::try_from(poll_interval.as_secs()).unwrap_or(STATUS_HEARTBEAT_SECS).max(1);
    let sleep_target = match target {
        Some(at) => at.min(now.plus_secs(STATUS_HEARTBEAT_SECS.max(poll_secs))),
        None => now.plus_secs(poll_secs),
    };
    tokio::select! {
        _ = shutdown.wait_for(|stop| *stop) => {}
        _ = clock.sleep_until(sleep_target) => {}
    }
}

fn same_status_body(left: &HistoryStatus, right: &HistoryStatus) -> bool {
    left.version == right.version
        && left.phase == right.phase
        && left.seals == right.seals
        && left.unsealed_floors == right.unsealed_floors
        && left.nightly == right.nightly
        && left.sector_daily == right.sector_daily
        && left.backfill == right.backfill
        && left.pending_adjustments == right.pending_adjustments
        && left.dropped_rows == right.dropped_rows
        && left.requests_day == right.requests_day
        && left.requests_today == right.requests_today
        && left.last_error == right.last_error
        && left.universe_reason == right.universe_reason
}

struct StatusTracker {
    state_dir: PathBuf,
    phase: HistoryPhase,
    seals: BTreeMap<String, String>,
    unsealed_floors: BTreeMap<String, String>,
    nightly: NightlyStatus,
    sector_daily: SectorDailyStatus,
    backfill: BackfillStatus,
    pending_adjustments: usize,
    requests_day: KstDate,
    last_error: Option<String>,
    universe_reason: Option<String>,
    last_written: Option<HistoryStatus>,
}

impl StatusTracker {
    fn new(state_dir: PathBuf, today: KstDate) -> Self {
        Self {
            state_dir,
            phase: HistoryPhase::Starting,
            seals: BTreeMap::new(),
            unsealed_floors: BTreeMap::new(),
            nightly: NightlyStatus::default(),
            sector_daily: SectorDailyStatus { total: sector_index_codes().len(), ..SectorDailyStatus::default() },
            backfill: BackfillStatus::default(),
            pending_adjustments: 0,
            requests_day: today,
            last_error: None,
            universe_reason: None,
            last_written: None,
        }
    }

    fn snapshot(&self, ctx: &FetchContext<'_>, now: KstTime) -> HistoryStatus {
        let mut backfill = self.backfill.clone();
        backfill.ka10008_rows_per_page = ctx.ka10008_rows_per_page();
        HistoryStatus {
            version: STATUS_FORMAT_VERSION,
            updated_at_unix: now.unix(),
            phase: self.phase,
            seals: self.seals.clone(),
            unsealed_floors: self.unsealed_floors.clone(),
            nightly: self.nightly.clone(),
            sector_daily: self.sector_daily.clone(),
            backfill,
            pending_adjustments: self.pending_adjustments,
            dropped_rows: ctx.dropped_rows(),
            requests_day: self.requests_day.yyyymmdd(),
            requests_today: ctx.requests_today(),
            last_error: self.last_error.clone(),
            universe_reason: self.universe_reason.clone(),
        }
    }

    fn write_now(&mut self, status: HistoryStatus) {
        if let Err(err) = write_status(&self.state_dir, &status) {
            tracing::warn!(%err, "히스토리 상태 파일을 쓰지 못했습니다");
        } else {
            self.last_written = Some(status);
        }
    }

    fn force_flush(&mut self, ctx: &FetchContext<'_>, now: KstTime) {
        let status = self.snapshot(ctx, now);
        self.write_now(status);
    }

    fn flush_if_needed(&mut self, ctx: &FetchContext<'_>, now: KstTime) {
        let status = self.snapshot(ctx, now);
        let needs_write = match &self.last_written {
            None => true,
            Some(prev) => {
                now.unix().saturating_sub(prev.updated_at_unix) >= STATUS_HEARTBEAT_SECS
                    || !same_status_body(prev, &status)
            }
        };
        if needs_write {
            self.write_now(status);
        }
    }

    async fn refresh_from_store(&mut self, writer: &HistoryWriter) {
        let seals = writer.reader().seals().await.ok();
        if let Some(ref seals) = seals {
            self.seals = kind_dates_to_map(seals);
        }
        if let Ok(mut floors) = writer.reader().unsealed_floors().await {
            if let Some(ref seals) = seals {
                prune_sealed_floors(&mut floors, seals);
            }
            self.unsealed_floors = kind_dates_to_map(&floors);
        }
        if let Ok(pending) = writer.reader().pending_adjustments().await {
            self.pending_adjustments = pending.len();
        }
        if let Ok(progress) = writer.reader().index_daily_fill_progress().await {
            self.sector_daily.filled_series = count_filled_sector_daily(&progress);
            if self.sector_daily.total == 0 {
                self.sector_daily.total = sector_index_codes().len();
            }
        }
    }
}

struct DaemonState {
    calendar: Calendar,
    calendar_loaded_day: KstDate,
    morning_checked_day: Option<KstDate>,
    backfill_daily_limit_day: Option<KstDate>,
    nightly_daily_limit_day: Option<KstDate>,
    screener_imported: bool,
    backfill_complete_for_day: Option<KstDate>,
    backfill_retry_attempt: u32,
    next_backfill_retry_at: Option<KstTime>,
    retry_state: NightlyRetryState,
}

enum DaemonAction {
    Maintenance { ends_at: Option<KstTime> },
    MorningCheck { today: KstDate },
    WaitingWindow { wake_at: Option<KstTime>, daily_limited: bool },
    WorkWindow { today: KstDate, latest_closed: KstDate },
}

impl DaemonState {
    async fn init(data_dir: &Path, now: KstTime) -> Self {
        let today = now.kst_date();
        let calendar = load_calendar(data_dir, now).await;
        Self {
            calendar,
            calendar_loaded_day: today,
            morning_checked_day: None,
            backfill_daily_limit_day: None,
            nightly_daily_limit_day: None,
            screener_imported: false,
            backfill_complete_for_day: None,
            backfill_retry_attempt: 0,
            next_backfill_retry_at: None,
            retry_state: NightlyRetryState::default(),
        }
    }

    async fn rollover_day(&mut self, data_dir: &Path, ctx: &FetchContext<'_>, tracker: &mut StatusTracker, now: KstTime) {
        let today = now.kst_date();
        if today != tracker.requests_day {
            ctx.reset_daily_requests();
            tracker.requests_day = today;
            if self.backfill_daily_limit_day.is_some_and(|day| day < today) {
                self.backfill_daily_limit_day = None;
                tracker.backfill.daily_limit_reached = false;
            }
            if self.nightly_daily_limit_day.is_some_and(|day| day < today) {
                self.nightly_daily_limit_day = None;
            }
            self.backfill_retry_attempt = 0;
            self.next_backfill_retry_at = None;
        }
        if today != self.calendar_loaded_day {
            self.calendar = load_calendar(data_dir, now).await;
            self.calendar_loaded_day = today;
        }
    }

    fn decide_action(&self, now: KstTime) -> DaemonAction {
        let today = now.kst_date();
        if in_maintenance_window(now) {
            return DaemonAction::Maintenance { ends_at: maintenance_ends_at(now) };
        }
        if is_morning_check_window(&self.calendar, now) {
            if self.morning_checked_day != Some(today) && self.backfill_daily_limit_day != Some(today) {
                return DaemonAction::MorningCheck { today };
            }
            let wake = next_wake_time(&self.calendar, now, self.morning_checked_day == Some(today));
            return DaemonAction::WaitingWindow {
                wake_at: Some(wake),
                daily_limited: self.backfill_daily_limit_day == Some(today),
            };
        }
        if !in_working_window(&self.calendar, now) {
            let wake = next_wake_time(&self.calendar, now, self.morning_checked_day == Some(today));
            return DaemonAction::WaitingWindow {
                wake_at: Some(wake),
                daily_limited: self.backfill_daily_limit_day == Some(today),
            };
        }
        DaemonAction::WorkWindow {
            today,
            latest_closed: latest_closed_observation_day(&self.calendar, now),
        }
    }
}

pub async fn run_daemon(runtime: HistoryRuntime, mut shutdown: watch::Receiver<bool>) -> ExitCode {
    let HistoryRuntime { config, clock, poll_interval } = runtime;
    let legacy_floors = load_legacy_status_floors(&config.state_dir);
    let writer = match HistoryWriter::open_with_v1_unsealed_floors(&config.db_path, &legacy_floors).await {
        Ok(writer) => writer,
        Err(error @ (HistoryError::WriterAlreadyRunning { .. } | HistoryError::DirectoryNotWritable(_))) => {
            eprintln!("history run: {error}");
            return ExitCode::from(2);
        }
        Err(error) => {
            eprintln!("history run: {error}");
            return ExitCode::FAILURE;
        }
    };

    let client = HistoryClient::new(config.query_socket.clone());
    let ctx = FetchContext::new(&client, &clock, config.max_in_flight);
    let mut state = DaemonState::init(&config.data_dir, clock.now()).await;
    let mut tracker = StatusTracker::new(config.state_dir.clone(), clock.now().kst_date());
    tracker.refresh_from_store(&writer).await;
    tracker.force_flush(&ctx, clock.now());

    tracing::info!(
        db = %config.db_path.display(),
        data = %config.data_dir.display(),
        shared = %config.shared_dir.display(),
        state = %config.state_dir.display(),
        "히스토리 창고 채우기 데몬을 시작했습니다"
    );

    loop {
        if *shutdown.borrow() {
            break;
        }
        let now = clock.now();
        state.rollover_day(&config.data_dir, &ctx, &mut tracker, now).await;

        match state.decide_action(now) {
            DaemonAction::Maintenance { ends_at } => {
                tracker.phase = HistoryPhase::MaintenancePause;
                tracker.flush_if_needed(&ctx, now);
                wait_for_next_tick(&clock, ends_at, poll_interval, &mut shutdown).await;
            }
            DaemonAction::WaitingWindow { wake_at, daily_limited } => {
                tracker.phase = if daily_limited { HistoryPhase::DailyLimitStopped } else { HistoryPhase::WaitingWindow };
                tracker.flush_if_needed(&ctx, now);
                wait_for_next_tick(&clock, wake_at, poll_interval, &mut shutdown).await;
            }
            DaemonAction::MorningCheck { today } => {
                if !has_morning_snapshot(&config.shared_dir, today) {
                    tracker.phase = HistoryPhase::WaitingWindow;
                    tracker.flush_if_needed(&ctx, now);
                    wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                    continue;
                }
                let universe = match load_universe(&config.data_dir, &config.shared_dir, today) {
                    Ok(universe) => {
                        tracker.universe_reason = None;
                        universe
                    }
                    Err(reason) => {
                        tracker.universe_reason = Some(reason);
                        tracker.phase = HistoryPhase::MissingUniverse;
                        tracker.flush_if_needed(&ctx, clock.now());
                        wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                        continue;
                    }
                };
                tracker.phase = HistoryPhase::MorningCheck;
                tracker.flush_if_needed(&ctx, now);
                let nxt_map: HashMap<StockCode, bool> = universe.iter().map(|s| (s.code, s.nxt_enabled)).collect();
                let mut wait_for_snapshot = false;
                match run_morning_check(&writer, &ctx, &state.calendar, &config.shared_dir, &nxt_map, today, &mut shutdown).await {
                    Ok(MorningCheckOutcome::NoSnapshot) => {
                        wait_for_snapshot = true;
                    }
                    Ok(MorningCheckOutcome::Checked { daily_limit_reached, .. }) => {
                        if daily_limit_reached {
                            state.backfill_daily_limit_day = Some(today);
                            tracker.backfill.daily_limit_reached = true;
                        } else {
                            state.morning_checked_day = Some(today);
                        }
                    }
                    Err(err) => {
                        tracker.last_error = Some(err);
                    }
                }
                tracker.refresh_from_store(&writer).await;
                tracker.phase = if state.backfill_daily_limit_day == Some(today) {
                    HistoryPhase::DailyLimitStopped
                } else {
                    HistoryPhase::WaitingWindow
                };
                tracker.flush_if_needed(&ctx, clock.now());
                let wake = if wait_for_snapshot {
                    None
                } else {
                    Some(next_wake_time(&state.calendar, clock.now(), state.morning_checked_day == Some(today)))
                };
                wait_for_next_tick(&clock, wake, poll_interval, &mut shutdown).await;
            }
            DaemonAction::WorkWindow { today, latest_closed } => {
                let universe = match load_universe(&config.data_dir, &config.shared_dir, latest_closed) {
                    Ok(universe) => {
                        tracker.universe_reason = None;
                        universe
                    }
                    Err(reason) => {
                        tracker.universe_reason = Some(reason);
                        tracker.phase = HistoryPhase::MissingUniverse;
                        tracker.flush_if_needed(&ctx, now);
                        wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                        continue;
                    }
                };

                let seals = match writer.reader().seals().await {
                    Ok(seals) => seals,
                    Err(err) => {
                        tracker.last_error = Some(err.to_string());
                        tracker.flush_if_needed(&ctx, clock.now());
                        wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                        continue;
                    }
                };
                let mut stored_floors = match writer.reader().unsealed_floors().await {
                    Ok(floors) => floors,
                    Err(err) => {
                        tracker.last_error = Some(err.to_string());
                        tracker.flush_if_needed(&ctx, clock.now());
                        wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                        continue;
                    }
                };
                state.retry_state.prune_sealed(&seals);
                prune_sealed_floors(&mut stored_floors, &seals);
                let mut next_retry_wake: Option<KstTime> = None;

                if state.nightly_daily_limit_day != Some(today)
                    && !unsealed_days(&seals, &state.retry_state, &stored_floors, &state.calendar, latest_closed).is_empty()
                {
                    tracker.phase = HistoryPhase::Nightly;
                    tracker.force_flush(&ctx, clock.now());
                    let state_dir = config.state_dir.clone();
                    let sector_daily_snapshot = tracker.sector_daily.clone();
                    let backfill_snapshot = tracker.backfill.clone();
                    let pending_snapshot = tracker.pending_adjustments;
                    let requests_day_str = tracker.requests_day.yyyymmdd();
                    let last_error_snapshot = tracker.last_error.clone();
                    let universe_reason_snapshot = tracker.universe_reason.clone();
                    let scope = NightlyScope {
                        calendar: &state.calendar,
                        universe: &universe,
                        latest_closed_day: latest_closed,
                    };
                    let outcome = run_nightly_pass(
                        &writer,
                        &ctx,
                        scope,
                        &mut state.retry_state,
                        &mut shutdown,
                        |progress| {
                            let mut bf = backfill_snapshot.clone();
                            bf.ka10008_rows_per_page = ctx.ka10008_rows_per_page();
                            let status = HistoryStatus {
                                version: STATUS_FORMAT_VERSION,
                                updated_at_unix: clock.now().unix(),
                                phase: HistoryPhase::Nightly,
                                seals: kind_dates_to_map(progress.seals),
                                unsealed_floors: kind_dates_to_map(progress.unsealed_floors),
                                nightly: progress.nightly.clone(),
                                sector_daily: progress.sector_daily.cloned().unwrap_or_else(|| sector_daily_snapshot.clone()),
                                backfill: bf,
                                pending_adjustments: pending_snapshot,
                                dropped_rows: ctx.dropped_rows(),
                                requests_day: requests_day_str.clone(),
                                requests_today: ctx.requests_today(),
                                last_error: last_error_snapshot.clone(),
                                universe_reason: universe_reason_snapshot.clone(),
                            };
                            if let Err(err) = write_status(&state_dir, &status) {
                                tracing::warn!(%err, "야간 갱신 중 히스토리 상태 파일을 쓰지 못했습니다");
                            }
                        },
                    )
                    .await;
                    tracker.last_written = None;

                    match outcome {
                        Ok(NightlyOutcome::Done { nightly, sector_daily, next_retry_at, last_error }) => {
                            tracker.nightly = nightly;
                            if let Some(sd) = sector_daily {
                                tracker.sector_daily = sd;
                            }
                            if let Some(err) = last_error {
                                tracker.last_error = Some(err);
                            }
                            next_retry_wake = next_retry_at;
                            tracker.refresh_from_store(&writer).await;
                            tracker.force_flush(&ctx, clock.now());
                        }
                        Ok(NightlyOutcome::DailyLimitReached(msg)) => {
                            state.backfill_daily_limit_day = Some(today);
                            state.nightly_daily_limit_day = Some(today);
                            tracker.backfill.daily_limit_reached = true;
                            tracker.last_error = Some(msg);
                            tracker.phase = HistoryPhase::DailyLimitStopped;
                            tracker.refresh_from_store(&writer).await;
                            tracker.force_flush(&ctx, clock.now());
                            wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                            continue;
                        }
                        Ok(NightlyOutcome::WindowClosed) => {
                            tracker.refresh_from_store(&writer).await;
                            tracker.force_flush(&ctx, clock.now());
                            continue;
                        }
                        Ok(NightlyOutcome::Shutdown) => break,
                        Err(err) => {
                            tracker.last_error = Some(err);
                            tracker.refresh_from_store(&writer).await;
                            tracker.force_flush(&ctx, clock.now());
                        }
                    }
                }

                if in_working_window(&state.calendar, clock.now())
                    && !*shutdown.borrow()
                    && state.backfill_daily_limit_day != Some(today)
                {
                    let pending = writer.reader().pending_adjustments().await.unwrap_or_default();
                    if !pending.is_empty() {
                        let nxt_map: HashMap<StockCode, bool> = universe.iter().map(|s| (s.code, s.nxt_enabled)).collect();
                        match process_pending_adjustments(&writer, &ctx, &state.calendar, &nxt_map, latest_closed, today, &mut shutdown).await {
                            Ok(_) => {}
                            Err(RebuildFailure::DailyLimit(msg)) => {
                                state.backfill_daily_limit_day = Some(today);
                                tracker.backfill.daily_limit_reached = true;
                                tracker.last_error = Some(msg);
                                tracker.phase = HistoryPhase::DailyLimitStopped;
                                tracker.refresh_from_store(&writer).await;
                                tracker.force_flush(&ctx, clock.now());
                                continue;
                            }
                            Err(RebuildFailure::Shutdown) => break,
                            Err(err) => {
                                tracker.last_error = Some(err.to_string());
                            }
                        }
                        tracker.refresh_from_store(&writer).await;
                        tracker.force_flush(&ctx, clock.now());
                    }
                }

                let current_seals = writer.reader().seals().await.unwrap_or_default();
                let mut current_floors = writer.reader().unsealed_floors().await.unwrap_or_default();
                prune_sealed_floors(&mut current_floors, &current_seals);
                let all_sealed = DataKind::ALL
                    .iter()
                    .all(|kind| current_seals.get(kind).is_some_and(|&day| day >= latest_closed));
                let pending_count = writer.reader().pending_adjustments().await.map(|v| v.len()).unwrap_or(0);
                tracker.seals = kind_dates_to_map(&current_seals);
                tracker.unsealed_floors = kind_dates_to_map(&current_floors);
                tracker.pending_adjustments = pending_count;

                if all_sealed && pending_count == 0 && in_working_window(&state.calendar, clock.now()) && !*shutdown.borrow() {
                    if state.backfill_daily_limit_day == Some(today) {
                        tracker.phase = HistoryPhase::DailyLimitStopped;
                        tracker.backfill.daily_limit_reached = true;
                        tracker.flush_if_needed(&ctx, clock.now());
                    } else {
                        if !state.screener_imported
                            && let Some(copy_path) = &config.screener_copy
                            && let Ok(mut progress) = writer.reader().fill_progress_all().await
                        {
                            match import_screener_copy(&writer, copy_path, &universe, latest_closed, &mut progress).await {
                                Ok(ScreenerImportOutcome::Imported(_)) => {
                                    state.screener_imported = true;
                                }
                                Ok(ScreenerImportOutcome::NotPresent) => {}
                                Err(err) => {
                                    tracing::warn!(%err, "스크리너 사본 가져오기에 실패했습니다");
                                    tracker.last_error = Some(err);
                                }
                            }
                        }

                        if state.backfill_complete_for_day != Some(latest_closed) {
                            if state.next_backfill_retry_at.is_none_or(|at| clock.now() >= at) {
                                tracker.phase = HistoryPhase::Backfill;
                                tracker.force_flush(&ctx, clock.now());
                                let state_dir = config.state_dir.clone();
                                let seals_snapshot = tracker.seals.clone();
                                let floors_snapshot = tracker.unsealed_floors.clone();
                                let nightly_snapshot = tracker.nightly.clone();
                                let sector_daily_snapshot = tracker.sector_daily.clone();
                                let requests_day_str = tracker.requests_day.yyyymmdd();
                                let last_error_snapshot = tracker.last_error.clone();
                                let universe_reason_snapshot = tracker.universe_reason.clone();
                                let scope = BackfillScope {
                                    calendar: &state.calendar,
                                    data_dir: &config.data_dir,
                                    shared_dir: &config.shared_dir,
                                    universe: &universe,
                                    latest_closed_day: latest_closed,
                                };
                                let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |bf| {
                                    let status = HistoryStatus {
                                        version: STATUS_FORMAT_VERSION,
                                        updated_at_unix: clock.now().unix(),
                                        phase: if bf.daily_limit_reached {
                                            HistoryPhase::DailyLimitStopped
                                        } else {
                                            HistoryPhase::Backfill
                                        },
                                        seals: seals_snapshot.clone(),
                                        unsealed_floors: floors_snapshot.clone(),
                                        nightly: nightly_snapshot.clone(),
                                        sector_daily: sector_daily_snapshot.clone(),
                                        backfill: bf.clone(),
                                        pending_adjustments: pending_count,
                                        dropped_rows: ctx.dropped_rows(),
                                        requests_day: requests_day_str.clone(),
                                        requests_today: ctx.requests_today(),
                                        last_error: last_error_snapshot.clone(),
                                        universe_reason: universe_reason_snapshot.clone(),
                                    };
                                    let _ = write_status(&state_dir, &status);
                                })
                                .await;
                                tracker.last_written = None;
                                tracker.refresh_from_store(&writer).await;

                                match outcome {
                                    Ok(BackfillOutcome::Complete(bf)) => {
                                        tracker.backfill = bf;
                                        tracker.phase = HistoryPhase::Idle;
                                        state.backfill_complete_for_day = Some(latest_closed);
                                        state.backfill_retry_attempt = 0;
                                        state.next_backfill_retry_at = None;
                                        tracker.force_flush(&ctx, clock.now());
                                    }
                                    Ok(BackfillOutcome::Partial { status, failed_count, last_error }) => {
                                        tracker.backfill = status;
                                        tracker.last_error = last_error.or_else(|| Some(format!("백필 {failed_count}건 실패")));
                                        tracker.phase = HistoryPhase::Backfill;
                                        let delay = retry_delay_for_attempt(state.backfill_retry_attempt);
                                        state.backfill_retry_attempt = state.backfill_retry_attempt.saturating_add(1);
                                        state.next_backfill_retry_at = Some(clock.now().plus_secs(delay.as_secs() as i64));
                                        tracker.force_flush(&ctx, clock.now());
                                    }
                                    Ok(BackfillOutcome::DailyLimitReached { status, message }) => {
                                        state.backfill_daily_limit_day = Some(today);
                                        tracker.backfill = status;
                                        tracker.last_error = Some(message);
                                        tracker.phase = HistoryPhase::DailyLimitStopped;
                                        tracker.force_flush(&ctx, clock.now());
                                        continue;
                                    }
                                    Ok(BackfillOutcome::WindowClosed(bf)) => {
                                        tracker.backfill = bf;
                                        tracker.force_flush(&ctx, clock.now());
                                        continue;
                                    }
                                    Ok(BackfillOutcome::Shutdown(bf)) => {
                                        tracker.backfill = bf;
                                        break;
                                    }
                                    Err(err) => {
                                        tracker.last_error = Some(err);
                                        tracker.force_flush(&ctx, clock.now());
                                    }
                                }
                            } else {
                                tracker.flush_if_needed(&ctx, clock.now());
                            }
                        } else {
                            tracker.phase = HistoryPhase::Idle;
                            tracker.flush_if_needed(&ctx, clock.now());
                        }
                    }
                } else if state.nightly_daily_limit_day == Some(today)
                    || (state.backfill_daily_limit_day == Some(today) && pending_count > 0)
                {
                    tracker.phase = HistoryPhase::DailyLimitStopped;
                    tracker.backfill.daily_limit_reached = true;
                    tracker.flush_if_needed(&ctx, clock.now());
                }

                let wake = min_time(next_retry_wake, state.next_backfill_retry_at);
                wait_for_next_tick(&clock, wake, poll_interval, &mut shutdown).await;
            }
        }
    }

    tracker.refresh_from_store(&writer).await;
    tracker.phase = HistoryPhase::Stopped;
    tracker.force_flush(&ctx, clock.now());
    tracing::info!("히스토리 창고 채우기 데몬을 종료합니다");
    ExitCode::SUCCESS
}

pub fn run(arguments: &[String]) -> ExitCode {
    let parsed = match Arguments::parse(arguments, &RUN_SPEC) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("history run: {error}");
            return ExitCode::from(2);
        }
    };
    let config = match RunConfig::load(&parsed, &process_variables()) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("history run: {error}");
            return ExitCode::from(2);
        }
    };
    init_logging();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("history run: 실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    let code = runtime.block_on(async move {
        tokio::spawn(forward_termination_signals(stop_tx));
        run_daemon(
            HistoryRuntime {
                config,
                clock: Clock::system(),
                poll_interval: DEFAULT_POLL_INTERVAL,
            },
            stop_rx,
        )
        .await
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}
