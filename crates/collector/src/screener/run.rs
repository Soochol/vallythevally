use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use domain::KstDate;
use browser_contract::{KstDate as ApiDate, UnixSeconds, UpdateOrigin, UpdatePhase};
use server::bars::BarError;
use market_time::Clock;
use server::screener::acquire_writer_lock;
use server::screener::feed::{CalendarUse, ScreenerFeed, calendar_need_day, calendar_target};
use server::screener::refetch_policy::AUTO_REFETCH_MAX_SYMBOLS;
use server::screener::status_file::{CopyStatusFile, DaemonRunState, ExportRecord, RefetchSummaryStatus, STATUS_FILE_VERSION, status_file_path};
use server::screener::store::Store;
use server::screener::update::{UpdateKind, UpdateRunner, refill_listing_from_feed};
use shared_data::daily_micro_dir_fingerprint;
use tokio::sync::{mpsc, watch};

use super::alert::AlertState;
use super::config::{RUN_SPEC, RunConfig, SOCKET_FILE_NAME};
use super::feed::QuerySocketFeed;
use super::schedule::{DEFAULT_POLL_INTERVAL, HEARTBEAT_INTERVAL, ScheduleAction, ScheduleState, next_check_at};
use super::socket::{self, ControlRequest};
use super::watch::{AdjustmentWatch, WatchOutcome};
use super::wire::{Command, Reply};
use crate::args::Arguments;
use crate::collect::config::process_variables;
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::fs_util::write_atomically;

const RUNTIME_STOP_LIMIT: Duration = Duration::from_secs(5);
const CONTROL_CHANNEL_CAP: usize = 32;
const PROGRESS_CHANNEL_CAP: usize = 64;
const PROGRESS_STATUS_WRITE_INTERVAL: Duration = Duration::from_secs(1);

pub struct DaemonRuntime {
    pub config: RunConfig,
    pub clock: Clock,
    pub poll_interval: Duration,
    pub heartbeat_interval: Duration,
    pub status: watch::Sender<Option<CopyStatusFile>>,
}

struct ActiveJob {
    id: u64,
    kind: UpdateKind,
    handle: tokio::task::AbortHandle,
}

struct ProgressUpdate {
    id: u64,
    phase: UpdatePhase,
    done: u32,
    total: u32,
}

struct JobDone {
    id: u64,
    origin: UpdateOrigin,
    result: Result<(), BarError>,
}

struct Daemon {
    config: RunConfig,
    store: Arc<Store>,
    feed: Arc<QuerySocketFeed>,
    clock: Clock,
    schedule: ScheduleState,
    watch: AdjustmentWatch,
    alerts: AlertState,
    state: DaemonRunState,
    last_day: Option<KstDate>,
    need_day: Option<KstDate>,
    refetch: RefetchSummaryStatus,
    last_export: Option<ExportRecord>,
    last_export_error: Option<String>,
    active: Option<ActiveJob>,
    next_job_id: u64,
    progress_tx: mpsc::Sender<ProgressUpdate>,
    done_tx: mpsc::Sender<JobDone>,
    status: watch::Sender<Option<CopyStatusFile>>,
}

impl Daemon {
    fn snapshot_status(&self) -> CopyStatusFile {
        let now = self.clock.now();
        CopyStatusFile {
            v: STATUS_FILE_VERSION,
            state: self.state.clone(),
            last_day: self.last_day.map(ApiDate),
            need_day: self.need_day.map(ApiDate),
            refetch: self.refetch,
            last_export: self.last_export,
            next_check_at: Some(UnixSeconds(next_check_at(now).unix())),
            copy_path: self.config.copy_path.to_string_lossy().into_owned(),
            heartbeat_at: UnixSeconds(now.unix()),
        }
    }

    fn write_status_file(&self) {
        let status = self.snapshot_status();
        let bytes = match serde_json::to_vec(&status) {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::warn!(%error, "스크리너 상태 파일 직렬화에 실패했습니다");
                return;
            }
        };
        let path = status_file_path(&self.config.copy_path);
        if let Err(error) = write_atomically(&path, &bytes) {
            tracing::warn!(path = %path.display(), %error, "스크리너 상태 파일을 쓰지 못했습니다");
        }
        self.status.send_replace(Some(status));
    }

    async fn refresh_store_meta(&mut self) {
        let store = self.store.clone();
        match tokio::task::spawn_blocking(move || Ok::<_, server::screener::store::StoreError>((store.summary()?, store.refetch_summary()?))).await {
            Ok(Ok((summary, refetch))) => {
                self.last_day = summary.last_day;
                self.refetch = RefetchSummaryStatus { pending: refetch.pending_codes.len() as u32, full: refetch.full_refetch };
            }
            Ok(Err(error)) => tracing::warn!(%error, "스크리너 저장소 요약을 읽지 못했습니다"),
            Err(error) => tracing::warn!(%error, "스크리너 저장소 요약 작업이 끝나지 못했습니다"),
        }
    }

    async fn export_copy_now(&mut self) {
        let store = self.store.clone();
        let target = self.config.copy_path.clone();
        let started = Instant::now();
        let outcome = tokio::task::spawn_blocking(move || {
            if let Some(parent) = target.parent().filter(|p| !p.as_os_str().is_empty()) {
                std::fs::create_dir_all(parent).map_err(|e| server::screener::store::StoreError(e.to_string()))?;
            }
            store.export_copy(&target)?;
            let bytes = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
            Ok::<_, server::screener::store::StoreError>(bytes)
        })
        .await;
        match outcome {
            Ok(Ok(bytes)) => {
                let millis = started.elapsed().as_millis() as u64;
                let at = UnixSeconds(self.clock.now().unix());
                self.last_export = Some(ExportRecord { at, bytes, millis });
                self.last_export_error = None;
                tracing::info!(path = %self.config.copy_path.display(), bytes, millis, "스크리너 저장소 사본을 내보냈습니다");
            }
            Ok(Err(error)) => {
                let message = error.to_string();
                self.last_export_error = Some(message.clone());
                tracing::warn!(path = %self.config.copy_path.display(), error = %message, "스크리너 저장소 사본을 내보내지 못했습니다");
            }
            Err(error) => {
                let message = error.to_string();
                self.last_export_error = Some(message.clone());
                tracing::warn!(error = %message, "스크리너 저장소 사본 내보내기 작업이 멈췄습니다");
            }
        }
    }

    async fn ingest_micro_best_effort(&self) -> usize {
        let store = self.store.clone();
        let shared_dir = self.config.shared_dir.clone();
        match tokio::task::spawn_blocking(move || store.ingest_daily_micro(&shared_dir)).await {
            Ok(Ok(updated)) => updated,
            Ok(Err(error)) => {
                tracing::warn!(%error, "일별 미시 자료 적재에 실패했습니다");
                0
            }
            Err(error) => {
                tracing::warn!(%error, "일별 미시 자료 적재 작업이 멈췄습니다");
                0
            }
        }
    }

    fn spawn_job(&mut self, kind: UpdateKind, origin: UpdateOrigin, initial_total: u32) -> bool {
        if self.active.is_some() {
            return false;
        }
        self.next_job_id += 1;
        let id = self.next_job_id;
        let full = kind == UpdateKind::Full;
        let initial_phase = if kind == UpdateKind::RefetchOnly { UpdatePhase::Refetch } else { UpdatePhase::Symbols };
        self.state = DaemonRunState::Updating { phase: initial_phase, done: 0, total: initial_total, full, origin };
        let store = self.store.clone();
        let clock = self.clock.clone();
        let feed = self.feed.clone();
        let progress_tx = self.progress_tx.clone();
        let done_tx = self.done_tx.clone();
        let handle = tokio::spawn(async move {
            let report = |phase: UpdatePhase, done: usize, total: usize| {
                let _ = progress_tx.try_send(ProgressUpdate { id, phase, done: done as u32, total: total as u32 });
            };
            let result = UpdateRunner::new(&store, &clock, feed.as_ref(), &report).run(kind).await;
            let _ = done_tx.send(JobDone { id, origin, result }).await;
        })
        .abort_handle();
        self.active = Some(ActiveJob { id, kind, handle });
        self.write_status_file();
        true
    }

    fn cancel_active(&mut self) {
        if let Some(job) = self.active.take() {
            job.handle.abort();
            tracing::info!(id = job.id, kind = ?job.kind, "진행 중인 스크리너 갱신을 취소했습니다");
        }
    }

    async fn check_if_behind(&mut self, origin: UpdateOrigin) {
        if self.active.is_some() || self.schedule.paused {
            return;
        }
        let days = match self.feed.calendar(CalendarUse::Update).await {
            Ok(days) => days,
            Err(error) => {
                if let Some(unreachable) = self.feed.last_unreachable() {
                    self.state = DaemonRunState::FeedUnavailable { error: unreachable };
                    self.write_status_file();
                } else {
                    tracing::warn!(%error, "거래일 달력을 받지 못해 뒤처짐 확인을 건너뜁니다");
                }
                return;
            }
        };
        let now = self.clock.now();
        self.need_day = calendar_need_day(&days, now);
        let Some(target) = calendar_target(&days, now) else {
            return;
        };
        self.refresh_store_meta().await;
        if self.last_day.is_some_and(|last| last >= target) {
            if !self.refetch.full && self.refetch.pending > 0 && (self.refetch.pending as usize) <= AUTO_REFETCH_MAX_SYMBOLS {
                tracing::info!(pending = self.refetch.pending, "남아 있는 수정 이력 재조회를 재개합니다");
                self.spawn_job(UpdateKind::RefetchOnly, origin, self.refetch.pending);
                return;
            }
            if self.last_day.is_some() && !self.config.copy_path.is_file() {
                self.export_copy_now().await;
            }
            self.write_status_file();
            return;
        }
        tracing::info!(last_day = ?self.last_day, %target, "스크리너 저장소가 목표 관측일보다 뒤처져 갱신을 시작합니다");
        self.spawn_job(UpdateKind::Normal, origin, 0);
    }

    async fn startup(&mut self) {
        self.refresh_store_meta().await;
        self.schedule.seed_micro_stamp(daily_micro_dir_fingerprint(&self.config.shared_dir));
        if let Err(error) = self.feed.probe_reachable().await {
            tracing::warn!(%error, "조회 풀 소켓에 닿지 않아 대기 상태로 시작합니다");
            self.state = DaemonRunState::FeedUnavailable { error };
            self.write_status_file();
            return;
        }
        if let Err(error) = refill_listing_from_feed(&self.store, self.feed.as_ref()).await {
            tracing::warn!(%error, "시작 시 빈 종목 목록 채우기를 건너뜁니다");
        }
        self.check_if_behind(UpdateOrigin::Startup).await;
    }

    async fn handle_command(&mut self, command: Command) -> Reply {
        let mut refused = None;
        match command {
            Command::Status => {}
            Command::Start { full } => {
                if self.active.is_some() {
                    refused = Some("이미 스크리너 갱신이 진행 중입니다".to_owned());
                } else {
                    self.schedule.paused = false;
                    self.watch.record_manual_start();
                    let kind = if full { UpdateKind::Full } else { UpdateKind::Normal };
                    self.spawn_job(kind, UpdateOrigin::Manual, 0);
                }
            }
            Command::Cancel => {
                if self.active.is_some() {
                    self.watch.record_cancel(self.clock.now());
                }
                self.cancel_active();
                self.state = if self.schedule.paused { DaemonRunState::Paused } else { DaemonRunState::Idle };
                self.write_status_file();
            }
            Command::Pause => {
                self.schedule.paused = true;
                self.cancel_active();
                self.state = DaemonRunState::Paused;
                self.write_status_file();
            }
            Command::Resume => {
                self.schedule.paused = false;
                if self.active.is_none() {
                    self.state = DaemonRunState::Idle;
                    self.write_status_file();
                    self.check_if_behind(UpdateOrigin::Startup).await;
                }
            }
        }
        Reply { status: self.snapshot_status(), refused }
    }

    async fn handle_job_done(&mut self, done: JobDone) {
        let Some(active) = self.active.as_ref() else {
            return;
        };
        if active.id != done.id {
            return;
        }
        self.active = None;
        let now = self.clock.now();
        match done.result {
            Ok(()) => {
                self.watch.record_success();
                let _ = self.ingest_micro_best_effort().await;
                self.schedule.seed_micro_stamp(daily_micro_dir_fingerprint(&self.config.shared_dir));
                self.refresh_store_meta().await;
                if let Some(last) = self.last_day {
                    self.schedule.record_closing_done(last);
                }
                self.export_copy_now().await;
                self.state = if self.schedule.paused { DaemonRunState::Paused } else { DaemonRunState::Idle };
                tracing::info!(last_day = ?self.last_day, "스크리너 갱신과 사본 내보내기를 마쳤습니다");
            }
            Err(error) => {
                if done.origin == UpdateOrigin::AutoRefetch {
                    self.watch.record_failure(now);
                } else {
                    self.schedule.record_closing_failed(now);
                }
                if let Some(unreachable) = self.feed.last_unreachable() {
                    self.state = DaemonRunState::FeedUnavailable { error: unreachable };
                } else {
                    self.state = DaemonRunState::Failed { error: error.to_string() };
                }
                tracing::error!(%error, "스크리너 갱신이 실패했습니다");
            }
        }
        self.write_status_file();
        self.send_pending_alerts().await;
    }

    async fn poll_tick(&mut self) {
        if self.active.is_some() {
            self.send_pending_alerts().await;
            return;
        }
        if self.schedule.paused {
            self.send_pending_alerts().await;
            return;
        }
        let was_unavailable = matches!(self.state, DaemonRunState::FeedUnavailable { .. });
        if let Err(error) = self.feed.probe_reachable().await {
            if !was_unavailable {
                self.state = DaemonRunState::FeedUnavailable { error };
                self.write_status_file();
            }
            self.send_pending_alerts().await;
            return;
        }
        if was_unavailable {
            self.state = DaemonRunState::Idle;
            self.write_status_file();
            self.check_if_behind(UpdateOrigin::Startup).await;
            if self.active.is_some() {
                self.send_pending_alerts().await;
                return;
            }
        }
        let now = self.clock.now();
        let snapshot = self.feed.current_snapshot();
        let micro_stamp = daily_micro_dir_fingerprint(&self.config.shared_dir);
        match self.schedule.decide(now, self.last_day, snapshot.as_deref(), micro_stamp) {
            ScheduleAction::RunNormal { .. } => {
                self.spawn_job(UpdateKind::Normal, UpdateOrigin::Startup, 0);
            }
            ScheduleAction::CheckBehind => {
                self.check_if_behind(UpdateOrigin::Startup).await;
            }
            ScheduleAction::IngestMicroAndExport => {
                if self.ingest_micro_best_effort().await > 0 {
                    self.export_copy_now().await;
                    self.write_status_file();
                }
            }
            ScheduleAction::None => {
                if let Some(loaded) = snapshot.clone()
                    && !loaded.body.closing
                {
                    match self.watch.observe(self.store.clone(), loaded, now).await {
                        Ok(WatchOutcome::StartRefetch { count }) => {
                            tracing::info!(count, "장중 스냅샷에서 수정주가를 감지해 자동 재조회를 시작합니다");
                            self.spawn_job(UpdateKind::RefetchOnly, UpdateOrigin::AutoRefetch, count as u32);
                        }
                        Ok(_) => {}
                        Err(error) => tracing::warn!(%error, "수정주가 감시 확인에 실패했습니다"),
                    }
                }
            }
        }
        self.send_pending_alerts().await;
    }

    async fn send_pending_alerts(&mut self) {
        let status = self.snapshot_status();
        let calendar_paths = shared_data::CollectorPaths::shared_only(self.config.shared_dir.clone());
        let alerts = self.alerts.observe(&status, self.last_export_error.as_deref(), self.clock.now(), |day| server::calendar::is_trading_day(&calendar_paths, day));
        let Some(telegram) = &self.config.telegram else {
            return;
        };
        for alert in alerts {
            if let Err(error) = telegram.send(&alert.message()).await {
                tracing::warn!(%error, "스크리너 텔레그램 경보 전송에 실패했습니다");
            }
        }
    }
}

fn usage_error(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("screener run: {message}");
    ExitCode::from(2)
}

fn failure(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("screener run: {message}");
    ExitCode::FAILURE
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &RUN_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return usage_error(error),
    };
    let config = match RunConfig::load(&arguments, &process_variables()) {
        Ok(config) => config,
        Err(message) => return usage_error(message),
    };
    init_logging();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failure(format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    let code = runtime.block_on(async move {
        tokio::spawn(forward_termination_signals(stop_tx));
        run_daemon(
            DaemonRuntime {
                config,
                clock: Clock::system(),
                poll_interval: DEFAULT_POLL_INTERVAL,
                heartbeat_interval: HEARTBEAT_INTERVAL,
                status: watch::Sender::default(),
            },
            stop_rx,
        )
        .await
    });
    runtime.shutdown_timeout(RUNTIME_STOP_LIMIT);
    code
}

pub async fn run_daemon(runtime: DaemonRuntime, mut stop: watch::Receiver<bool>) -> ExitCode {
    let DaemonRuntime { config, clock, poll_interval, heartbeat_interval, status } = runtime;
    let _writer = match acquire_writer_lock(&config.database) {
        Ok(lock) => lock,
        Err(error) => return usage_error(error),
    };
    let store = match open_store(&config.database, config.duckdb_threads).await {
        Ok(store) => Arc::new(store),
        Err(error) => return failure(format_args!("스크리너 저장소 {}를 열 수 없습니다: {error}", config.database.display())),
    };
    let bound = match socket::bind(&config.state_folder.join(SOCKET_FILE_NAME)) {
        Ok(socket) => socket,
        Err(error) => return usage_error(format_args!("상태 소켓을 열 수 없습니다: {error}")),
    };
    let (control_tx, mut control_rx) = mpsc::channel::<ControlRequest>(CONTROL_CHANNEL_CAP);
    let socket_task = tokio::spawn(socket::serve(bound, control_tx));
    let (progress_tx, mut progress_rx) = mpsc::channel::<ProgressUpdate>(PROGRESS_CHANNEL_CAP);
    let (done_tx, mut done_rx) = mpsc::channel::<JobDone>(4);
    let feed = Arc::new(QuerySocketFeed::new(config.query_socket.clone(), config.shared_dir.clone()));

    let alerts = AlertState::recorded_in(config.state_folder.join("screener-missed-day"));
    let mut daemon = Daemon {
        config,
        store,
        feed,
        clock,
        schedule: ScheduleState::default(),
        watch: AdjustmentWatch::default(),
        alerts,
        state: DaemonRunState::Idle,
        last_day: None,
        need_day: None,
        refetch: RefetchSummaryStatus { pending: 0, full: false },
        last_export: None,
        last_export_error: None,
        active: None,
        next_job_id: 0,
        progress_tx,
        done_tx,
        status,
    };

    tracing::info!(
        database = %daemon.config.database.display(),
        copy = %daemon.config.copy_path.display(),
        shared = %daemon.config.shared_dir.display(),
        query_socket = %daemon.config.query_socket.display(),
        "스크리너 자료 프로세스를 시작했습니다"
    );
    daemon.startup().await;

    let mut poll_tick = tokio::time::interval(poll_interval);
    poll_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    poll_tick.tick().await;
    let mut heartbeat_tick = tokio::time::interval(heartbeat_interval);
    heartbeat_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    heartbeat_tick.tick().await;

    let mut last_progress_write: Option<Instant> = None;
    loop {
        tokio::select! {
            _ = stop.changed() => {
                if *stop.borrow() {
                    break;
                }
            }
            Some(req) = control_rx.recv() => {
                let reply = daemon.handle_command(req.command).await;
                let _ = req.reply.send(reply);
            }
            Some(progress) = progress_rx.recv() => {
                if let Some(active) = daemon.active.as_ref()
                    && active.id == progress.id
                    && let DaemonRunState::Updating { full, origin, .. } = daemon.state
                {
                    let phase_changed = !matches!(previous_phase(&daemon.state), Some(phase) if phase == progress.phase);
                    daemon.state = DaemonRunState::Updating {
                        phase: progress.phase,
                        done: progress.done,
                        total: progress.total,
                        full,
                        origin,
                    };
                    if phase_changed || progress.done >= progress.total || last_progress_write.is_none_or(|at| at.elapsed() >= PROGRESS_STATUS_WRITE_INTERVAL) {
                        last_progress_write = Some(Instant::now());
                        daemon.write_status_file();
                    }
                }
            }
            Some(done) = done_rx.recv() => {
                daemon.handle_job_done(done).await;
            }
            _ = poll_tick.tick() => {
                daemon.poll_tick().await;
            }
            _ = heartbeat_tick.tick() => {
                daemon.write_status_file();
            }
        }
    }

    daemon.cancel_active();
    socket_task.abort();
    tracing::info!("스크리너 자료 프로세스를 끝냅니다");
    ExitCode::SUCCESS
}

fn previous_phase(state: &DaemonRunState) -> Option<UpdatePhase> {
    match state {
        DaemonRunState::Updating { phase, .. } => Some(*phase),
        _ => None,
    }
}

async fn open_store(path: &Path, duckdb_threads: usize) -> Result<Store, server::screener::store::StoreError> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || Store::open_with_threads(&path, duckdb_threads))
        .await
        .map_err(|error| server::screener::store::StoreError(error.to_string()))?
}
