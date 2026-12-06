use std::collections::{BTreeMap, HashMap};
use std::path::Path;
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
use crate::history::adjust::{MorningCheckOutcome, RebuildFailure, process_pending_adjustments, run_morning_check};
use crate::history::backfill::{BackfillOutcome, BackfillScope, import_screener_copy, run_backfill_pass};
use crate::history::client::{FetchError, HistoryClient};
use crate::history::config::{RUN_SPEC, RunConfig};
use crate::history::nightly::{NightlyOutcome, NightlyRetryState, run_nightly_pass, unsealed_days};
use crate::history::schedule::{
    in_maintenance_window, in_working_window, is_morning_check_window, latest_closed_observation_day, maintenance_ends_at, next_wake_time,
};
use crate::history::status::{BackfillStatus, HistoryPhase, HistoryStatus, NightlyStatus, STATUS_FORMAT_VERSION, write_status};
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

fn seals_to_map(seals: &BTreeMap<DataKind, KstDate>) -> BTreeMap<String, String> {
    seals
        .iter()
        .map(|(&kind, &day)| (kind_name(kind).to_owned(), day.yyyymmdd()))
        .collect()
}

async fn load_calendar(data_dir: &Path, now: KstTime) -> Calendar {
    Calendar::load(data_dir, &CachedHolidaysOnly, &Secret::new(String::new()), now.unix().saturating_mul(1_000)).await
}

async fn wait_for_next_tick(
    clock: &Clock,
    wake_at: Option<KstTime>,
    poll_interval: Duration,
    shutdown: &mut watch::Receiver<bool>,
) {
    let now = clock.now();
    let target = wake_at.filter(|&at| at > now);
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
                _ = clock.sleep_until(now.plus_secs(1)) => {}
                _ = tokio::time::sleep(poll_interval) => {}
            }
        }
    }
}

struct StatusTracker {
    state_dir: std::path::PathBuf,
    phase: HistoryPhase,
    seals: BTreeMap<String, String>,
    nightly: NightlyStatus,
    backfill: BackfillStatus,
    pending_adjustments: usize,
    requests_day: KstDate,
    last_error: Option<String>,
    universe_reason: Option<String>,
}

impl StatusTracker {
    fn snapshot(&self, ctx: &FetchContext<'_>, now: KstTime) -> HistoryStatus {
        let mut backfill = self.backfill.clone();
        backfill.ka10008_rows_per_page = ctx.ka10008_rows_per_page();
        HistoryStatus {
            version: STATUS_FORMAT_VERSION,
            updated_at_unix: now.unix(),
            phase: self.phase,
            seals: self.seals.clone(),
            nightly: self.nightly.clone(),
            backfill,
            pending_adjustments: self.pending_adjustments,
            dropped_rows: ctx.dropped_rows(),
            requests_day: self.requests_day.yyyymmdd(),
            requests_today: ctx.requests_today(),
            last_error: self.last_error.clone(),
            universe_reason: self.universe_reason.clone(),
        }
    }

    fn flush(&self, ctx: &FetchContext<'_>, now: KstTime) {
        let status = self.snapshot(ctx, now);
        if let Err(err) = write_status(&self.state_dir, &status) {
            tracing::warn!(%err, "히스토리 상태 파일을 쓰지 못했습니다");
        }
    }

    async fn refresh_from_store(&mut self, writer: &HistoryWriter) {
        if let Ok(seals) = writer.reader().seals().await {
            self.seals = seals_to_map(&seals);
        }
        if let Ok(pending) = writer.reader().pending_adjustments().await {
            self.pending_adjustments = pending.len();
        }
    }
}

pub async fn run_daemon(runtime: HistoryRuntime, mut shutdown: watch::Receiver<bool>) -> ExitCode {
    let HistoryRuntime { config, clock, poll_interval } = runtime;
    let writer = match HistoryWriter::open(&config.db_path).await {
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
    let mut calendar = load_calendar(&config.data_dir, clock.now()).await;
    let mut calendar_loaded_day = clock.now().kst_date();
    let mut morning_checked_day: Option<KstDate> = None;
    let mut daily_limit_day: Option<KstDate> = None;
    let mut nightly_daily_limit_day: Option<KstDate> = None;
    let mut screener_imported = false;
    let mut backfill_complete_for_day: Option<KstDate> = None;
    let mut retry_state = NightlyRetryState::default();

    let mut tracker = StatusTracker {
        state_dir: config.state_dir.clone(),
        phase: HistoryPhase::Starting,
        seals: BTreeMap::new(),
        nightly: NightlyStatus::default(),
        backfill: BackfillStatus::default(),
        pending_adjustments: 0,
        requests_day: clock.now().kst_date(),
        last_error: None,
        universe_reason: None,
    };
    tracker.refresh_from_store(&writer).await;
    tracker.flush(&ctx, clock.now());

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
        let today = now.kst_date();

        if today != tracker.requests_day {
            ctx.reset_daily_requests();
            tracker.requests_day = today;
            if daily_limit_day.is_some_and(|day| day < today) {
                daily_limit_day = None;
                tracker.backfill.daily_limit_reached = false;
            }
            if nightly_daily_limit_day.is_some_and(|day| day < today) {
                nightly_daily_limit_day = None;
            }
        }
        if today != calendar_loaded_day {
            calendar = load_calendar(&config.data_dir, now).await;
            calendar_loaded_day = today;
        }

        if in_maintenance_window(now) {
            tracker.phase = HistoryPhase::MaintenancePause;
            tracker.flush(&ctx, now);
            wait_for_next_tick(&clock, maintenance_ends_at(now), poll_interval, &mut shutdown).await;
            continue;
        }

        if is_morning_check_window(&calendar, now) {
            if morning_checked_day != Some(today) && daily_limit_day != Some(today) {
                match load_universe(&config.data_dir, &config.shared_dir, today) {
                    Ok(universe) => {
                        tracker.universe_reason = None;
                        tracker.phase = HistoryPhase::MorningCheck;
                        tracker.flush(&ctx, now);
                        let nxt_map: HashMap<StockCode, bool> = universe.iter().map(|s| (s.code, s.nxt_enabled)).collect();
                        match run_morning_check(&writer, &ctx, &calendar, &config.shared_dir, &nxt_map, today, &mut shutdown).await {
                            Ok(MorningCheckOutcome::NoSnapshot) => {}
                            Ok(MorningCheckOutcome::Checked { daily_limit_reached, .. }) => {
                                if daily_limit_reached {
                                    daily_limit_day = Some(today);
                                    tracker.backfill.daily_limit_reached = true;
                                    tracker.phase = HistoryPhase::DailyLimitStopped;
                                } else {
                                    morning_checked_day = Some(today);
                                }
                            }
                            Err(err) => {
                                tracker.last_error = Some(err);
                            }
                        }
                        tracker.refresh_from_store(&writer).await;
                    }
                    Err(reason) => {
                        tracker.universe_reason = Some(reason);
                        tracker.phase = HistoryPhase::MissingUniverse;
                        tracker.flush(&ctx, clock.now());
                        wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                        continue;
                    }
                }
            }
            tracker.phase = if daily_limit_day == Some(today) {
                HistoryPhase::DailyLimitStopped
            } else {
                HistoryPhase::WaitingWindow
            };
            tracker.flush(&ctx, clock.now());
            let wake = next_wake_time(&calendar, clock.now(), morning_checked_day == Some(today));
            wait_for_next_tick(&clock, Some(wake), poll_interval, &mut shutdown).await;
            continue;
        }

        if !in_working_window(&calendar, now) {
            tracker.phase = if daily_limit_day == Some(today) {
                HistoryPhase::DailyLimitStopped
            } else {
                HistoryPhase::WaitingWindow
            };
            tracker.flush(&ctx, now);
            let wake = next_wake_time(&calendar, now, morning_checked_day == Some(today));
            wait_for_next_tick(&clock, Some(wake), poll_interval, &mut shutdown).await;
            continue;
        }

        let latest_closed = latest_closed_observation_day(&calendar, now);
        let universe = match load_universe(&config.data_dir, &config.shared_dir, latest_closed) {
            Ok(universe) => {
                tracker.universe_reason = None;
                universe
            }
            Err(reason) => {
                tracker.universe_reason = Some(reason);
                tracker.phase = HistoryPhase::MissingUniverse;
                tracker.flush(&ctx, now);
                wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                continue;
            }
        };

        let seals = match writer.reader().seals().await {
            Ok(seals) => seals,
            Err(err) => {
                tracker.last_error = Some(err.to_string());
                tracker.flush(&ctx, clock.now());
                wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                continue;
            }
        };
        let mut next_retry_wake: Option<KstTime> = None;

        if nightly_daily_limit_day != Some(today) && !unsealed_days(&seals, &calendar, latest_closed).is_empty() {
            tracker.phase = HistoryPhase::Nightly;
            tracker.flush(&ctx, clock.now());
            match run_nightly_pass(&writer, &ctx, &calendar, &universe, latest_closed, &mut retry_state, &mut shutdown).await {
                Ok(NightlyOutcome::Done { nightly, next_retry_at, last_error }) => {
                    tracker.nightly = nightly;
                    if let Some(err) = last_error {
                        tracker.last_error = Some(err);
                    }
                    next_retry_wake = next_retry_at;
                    tracker.refresh_from_store(&writer).await;
                    tracker.flush(&ctx, clock.now());
                }
                Ok(NightlyOutcome::DailyLimitReached(msg)) => {
                    daily_limit_day = Some(today);
                    nightly_daily_limit_day = Some(today);
                    tracker.backfill.daily_limit_reached = true;
                    tracker.last_error = Some(msg);
                    tracker.phase = HistoryPhase::DailyLimitStopped;
                    tracker.refresh_from_store(&writer).await;
                    tracker.flush(&ctx, clock.now());
                    wait_for_next_tick(&clock, None, poll_interval, &mut shutdown).await;
                    continue;
                }
                Ok(NightlyOutcome::WindowClosed) => {
                    tracker.refresh_from_store(&writer).await;
                    tracker.flush(&ctx, clock.now());
                    continue;
                }
                Ok(NightlyOutcome::Shutdown) => break,
                Err(err) => {
                    tracker.last_error = Some(err);
                    tracker.refresh_from_store(&writer).await;
                    tracker.flush(&ctx, clock.now());
                }
            }
        }

        if in_working_window(&calendar, clock.now()) && !*shutdown.borrow() && daily_limit_day != Some(today) {
            let pending = writer.reader().pending_adjustments().await.unwrap_or_default();
            if !pending.is_empty() {
                let nxt_map: HashMap<StockCode, bool> = universe.iter().map(|s| (s.code, s.nxt_enabled)).collect();
                match process_pending_adjustments(&writer, &ctx, &calendar, &nxt_map, latest_closed, &mut shutdown).await {
                    Ok(_) => {}
                    Err(RebuildFailure::DailyLimit(msg)) => {
                        daily_limit_day = Some(today);
                        tracker.backfill.daily_limit_reached = true;
                        tracker.last_error = Some(msg);
                        tracker.phase = HistoryPhase::DailyLimitStopped;
                        tracker.refresh_from_store(&writer).await;
                        tracker.flush(&ctx, clock.now());
                        continue;
                    }
                    Err(RebuildFailure::Shutdown) => break,
                    Err(err) => {
                        tracker.last_error = Some(err.to_string());
                    }
                }
                tracker.refresh_from_store(&writer).await;
                tracker.flush(&ctx, clock.now());
            }
        }

        let current_seals = writer.reader().seals().await.unwrap_or_default();
        let all_sealed = DataKind::ALL
            .iter()
            .all(|kind| current_seals.get(kind).is_some_and(|&day| day >= latest_closed));
        let pending_count = writer.reader().pending_adjustments().await.map(|v| v.len()).unwrap_or(0);
        tracker.seals = seals_to_map(&current_seals);
        tracker.pending_adjustments = pending_count;

        if all_sealed && pending_count == 0 && in_working_window(&calendar, clock.now()) && !*shutdown.borrow() {
            if daily_limit_day == Some(today) {
                tracker.phase = HistoryPhase::DailyLimitStopped;
                tracker.backfill.daily_limit_reached = true;
                tracker.flush(&ctx, clock.now());
            } else {
                if !screener_imported {
                    if let Some(copy_path) = &config.screener_copy
                        && let Ok(mut progress) = writer.reader().fill_progress_all().await
                        && let Err(err) = import_screener_copy(&writer, copy_path, &universe, &mut progress).await
                    {
                        tracing::warn!(%err, "스크리너 사본 가져오기에 실패했습니다");
                        tracker.last_error = Some(err);
                    }
                    screener_imported = true;
                }

                if backfill_complete_for_day != Some(latest_closed) {
                    tracker.phase = HistoryPhase::Backfill;
                    tracker.flush(&ctx, clock.now());
                    let state_dir = config.state_dir.clone();
                    let seals_snapshot = tracker.seals.clone();
                    let nightly_snapshot = tracker.nightly.clone();
                    let requests_day_str = tracker.requests_day.yyyymmdd();
                    let last_error_snapshot = tracker.last_error.clone();
                    let universe_reason_snapshot = tracker.universe_reason.clone();
                    let scope = BackfillScope {
                        calendar: &calendar,
                        data_dir: &config.data_dir,
                        shared_dir: &config.shared_dir,
                        universe: &universe,
                        latest_closed_day: latest_closed,
                    };
                    let outcome = run_backfill_pass(
                        &writer,
                        &ctx,
                        scope,
                        &mut shutdown,
                        |bf| {
                            let status = HistoryStatus {
                                version: STATUS_FORMAT_VERSION,
                                updated_at_unix: clock.now().unix(),
                                phase: if bf.daily_limit_reached {
                                    HistoryPhase::DailyLimitStopped
                                } else {
                                    HistoryPhase::Backfill
                                },
                                seals: seals_snapshot.clone(),
                                nightly: nightly_snapshot.clone(),
                                backfill: bf.clone(),
                                pending_adjustments: pending_count,
                                dropped_rows: ctx.dropped_rows(),
                                requests_day: requests_day_str.clone(),
                                requests_today: ctx.requests_today(),
                                last_error: last_error_snapshot.clone(),
                                universe_reason: universe_reason_snapshot.clone(),
                            };
                            let _ = write_status(&state_dir, &status);
                        },
                    )
                    .await;

                    match outcome {
                        Ok(BackfillOutcome::Complete(bf)) => {
                            tracker.backfill = bf;
                            tracker.phase = HistoryPhase::Idle;
                            backfill_complete_for_day = Some(latest_closed);
                            tracker.flush(&ctx, clock.now());
                        }
                        Ok(BackfillOutcome::DailyLimitReached { status, message }) => {
                            daily_limit_day = Some(today);
                            tracker.backfill = status;
                            tracker.last_error = Some(message);
                            tracker.phase = HistoryPhase::DailyLimitStopped;
                            tracker.flush(&ctx, clock.now());
                            continue;
                        }
                        Ok(BackfillOutcome::WindowClosed(bf)) => {
                            tracker.backfill = bf;
                            tracker.flush(&ctx, clock.now());
                            continue;
                        }
                        Ok(BackfillOutcome::Shutdown(bf)) => {
                            tracker.backfill = bf;
                            break;
                        }
                        Err(err) => {
                            tracker.last_error = Some(err);
                            tracker.flush(&ctx, clock.now());
                        }
                    }
                } else {
                    tracker.phase = HistoryPhase::Idle;
                    tracker.flush(&ctx, clock.now());
                }
            }
        } else if nightly_daily_limit_day == Some(today) {
            tracker.phase = HistoryPhase::DailyLimitStopped;
            tracker.backfill.daily_limit_reached = true;
            tracker.flush(&ctx, clock.now());
        }

        wait_for_next_tick(&clock, next_retry_wake, poll_interval, &mut shutdown).await;
    }

    tracker.refresh_from_store(&writer).await;
    tracker.phase = HistoryPhase::Stopped;
    tracker.flush(&ctx, clock.now());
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
