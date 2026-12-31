mod clause;
pub mod condition_code;
mod custom;
mod engine;
mod exact;
pub mod feed;
pub mod follow;
pub mod funnel;
mod history;
mod indicator;
mod line;
mod live;
mod market_cap;
pub mod memory;
mod micro;
pub mod minute;
pub mod period;
mod quote;
pub mod refetch_policy;
mod rank;
mod rules;
mod shared;
pub mod status_file;
pub mod store;
pub mod summary;
pub mod to_code;
pub mod update;
pub mod writer;
mod writing;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use domain::{KstDate, KstTime, Period, StockCode, TimeOfDay, Weekday};

use crate::api::{self, ApiErrorBody, ApiErrorReason, FullHistory, LiveToken, RefetchMismatch, RefetchStatus, Screen, ScreenerHistoryRefused, ScreenerHistoryRequest, ScreenerFunnel, ScreenerFunnelRequest, ScreenerHistoryResult, ScreenerLines, ScreenerLinesRequest, ScreenerLive, ScreenerLiveRequest, ScreenerResult, ScreenerStatus, ScreenerUpdate, ScreenerUpdateRequest, SymbolCode, UpdateOrigin, UpdatePhase};
use crate::bars::{BarError, BarService};
use crate::clock::Clock;
use crate::compute_gate::{MAX_IDLE_LANES, OPERATOR_LANE, OwnerLanes, Stop};
use crate::custom_indicators::get_custom_indicator;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::kiwoom::api::ApiId;
use crate::market_source::{KiwoomHandle, Priority, SourceFailure};
use crate::shared_data::{DailyMicroLive, MicroLiveCache, MicroLiveVersion, daily_micro_dir_fingerprint, kst_date_yyyymmdd};
use crate::symbols::SymbolDirectory;
use crate::setup_documents::parse_stored_screen;
use crate::user_routes::read_json;
use setup::JSON_LIMIT;
use clause::Shortfall;
use memory::{Edition, Memory};
use live::{DataVersion, LOCAL_COLLECT_INTERVAL_SECS, LiveFailure};
use micro::MicroRule;
use minute::{
    ClosedMinuteProvider, MinuteBasisInput, MinuteCacheKey, MinuteContext, MinuteEditionCache, QuoteColumnNeeds, build_minute_context, check_minute_freshness, check_quote_cell_freshness,
    minute_session,
};
pub use custom::{CUSTOM_TIME_LIMIT, CustomPace, CustomTuning, IndicatorSources};
pub(crate) use rules::{Invalid, RunnableScreen, parse_screen};
pub use shared::{ReuseCounts, detect_snapshot_adjustments, detect_snapshot_resolved_mismatches, snapshot_row_to_day_quote};
pub use writer::{WriterError, acquire_writer_lock, writer_held_elsewhere, writer_lock_path};
use shared::{ResultKey, ScreenKeys, SharedQuotes, SharedResult, screen_keys};
use summary::{CollectionBasis, CollectionError, SummaryBatch, SummaryCollector};
use store::{Listed, RefetchMismatchRecord, Store, StoreError};
use feed::{CalendarUse, KiwoomFeed, calendar_last_before, calendar_need_day, calendar_target, fetch_or_cached_calendar};
use refetch_policy::{AUTO_REFETCH_MAX_DAILY_RETRIES, AUTO_REFETCH_MAX_SYMBOLS, AutoRefetchPolicy};
use update::{UpdateKind, refill_listing_from_feed};

fn effective_micro_keys(uses_micro: bool, micro_live: Option<&Arc<DailyMicroLive>>, daily_micro_stamp: u64) -> (Option<MicroLiveVersion>, u64) {
    if !uses_micro {
        return (None, 0);
    }
    (micro_live.map(|live| live.version), daily_micro_stamp)
}

pub(super) const CALENDAR_DAYS: usize = 10;
pub(super) const CALENDAR_FRESH_SECS: i64 = 5 * 60;
const CALENDAR_REFRESH: Duration = Duration::from_secs(CALENDAR_FRESH_SECS as u64);
const REFETCH_SAMPLE_LIMIT: usize = 5;
const PERSISTENT_MISMATCH_LIST_LIMIT: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Progress {
    phase: UpdatePhase,
    done: u32,
    total: u32,
    full: bool,
    origin: UpdateOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutoRefetchBlock {
    PublicListener,
    CopyMode,
    NoKiwoomKey,
    AuthBlocked,
    FullRefetchPending,
    TooManySymbols { count: usize },
    DailyCapReached,
    Cancelled { until: KstTime },
    Cooldown { until: KstTime },
    GateWait { until: KstTime },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutoRefetchDecision {
    AlreadyRunning { done: u32, total: u32 },
    Start,
    Blocked(AutoRefetchBlock),
}

enum Run {
    Idle,
    Running { id: u64, progress: Progress, task: tokio::task::AbortHandle },
    Failed { progress: Progress, error: ApiErrorBody },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Observation {
    Current,
    PreviousOnly(KstDate),
    Unresolved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CalendarSource {
    Broker,
    LocalFallback,
}

pub(super) struct Calendar {
    pub(super) fetched_at: KstTime,
    pub(super) days: Vec<KstDate>,
    pub(super) source: CalendarSource,
}

impl Calendar {
    fn last_before(&self, day: KstDate) -> Option<KstDate> {
        calendar_last_before(&self.days, day)
    }

    fn observation(&self, now: KstTime) -> Observation {
        let today = now.kst_date();
        if self.days.contains(&today) {
            return Observation::Current;
        }
        let before_first_krx_trades = now.kst_time_of_day() < TimeOfDay::hms(8, 0, 0).expect("KRX 최초 거래 시작");
        let after_krx_trading = now.kst_time_of_day() >= TimeOfDay::hms(20, 0, 0).expect("KRX 종료 시간");
        if before_first_krx_trades || (after_krx_trading && self.fetched_at.kst_time_of_day() >= TimeOfDay::hms(20, 0, 0).expect("KRX 종료 시간")) || matches!(today.weekday(), Weekday::Sat | Weekday::Sun) {
            self.last_before(today).map_or(Observation::Unresolved, Observation::PreviousOnly)
        } else {
            Observation::Unresolved
        }
    }

    fn need_day(&self, now: KstTime) -> Option<KstDate> {
        calendar_need_day(&self.days, now)
    }

    fn target(&self, now: KstTime) -> Option<KstDate> {
        calendar_target(&self.days, now)
    }
}

struct SnapshotRun {
    screen: RunnableScreen,
    keys: ScreenKeys,
    calendar: Arc<Calendar>,
    need_day: Option<KstDate>,
    now: KstTime,
    update_epoch: u64,
    from_shared_data_only: bool,
    micro_live: Option<Arc<DailyMicroLive>>,
}

struct MicroFiltering {
    base: Arc<ScreenerResult>,
    group_unjudged: Arc<[(StockCode, Shortfall)]>,
    micros: Vec<MicroRule>,
    now: KstTime,
    basis: CollectionBasis,
    micro_live: Option<Arc<DailyMicroLive>>,
}

struct LocalLiveRun {
    screen: RunnableScreen,
    calendar: Arc<Calendar>,
    need_day: Option<KstDate>,
    observation: Observation,
    now: KstTime,
    update_epoch: u64,
    from_shared_data_only: bool,
    known: Option<LiveToken>,
    parsed_known: Option<live::ParsedToken>,
}

struct SharedLiveRun {
    snapshot_run: SnapshotRun,
    daily_micro_stamp: u64,
    observation: Observation,
    known: Option<LiveToken>,
    parsed_known: Option<live::ParsedToken>,
}

struct SharedJudging {
    screen: RunnableScreen,
    edition: Arc<Edition>,
    calendar: Arc<Calendar>,
    need_day: Option<KstDate>,
    now: KstTime,
    basis: CollectionBasis,
    from_shared_data_only: bool,
    minute: Option<MinuteContext>,
    micro_live: Option<Arc<DailyMicroLive>>,
}

struct Judging {
    screen: RunnableScreen,
    edition: Arc<Edition>,
    batch: Arc<SummaryBatch>,
    calendar: Arc<Calendar>,
    need_day: Option<KstDate>,
    now: KstTime,
    basis: CollectionBasis,
    from_shared_data_only: bool,
    minute: Option<MinuteContext>,
    micro_live: Option<Arc<DailyMicroLive>>,
}

pub struct Screener {
    store: Arc<Store>,
    memory: Memory,
    minute_cache: Arc<MinuteEditionCache>,
    summaries: Arc<SummaryCollector>,
    shared: OnceLock<SharedQuotes>,
    daily_micro_dir: OnceLock<PathBuf>,
    micro_live: Arc<MicroLiveCache>,
    last_ingested_micro_stamp: Mutex<Option<u64>>,
    export_lock: tokio::sync::Mutex<()>,
    kiwoom: KiwoomHandle,
    bars: Arc<BarService>,
    symbols: Arc<SymbolDirectory>,
    clock: Clock,
    run: Mutex<Run>,
    auto_refetch: Mutex<AutoRefetchPolicy>,
    next_run: AtomicU64,
    recents_started: AtomicU64,
    calendar: Arc<tokio::sync::Mutex<Option<Arc<Calendar>>>>,
    copy_path: OnceLock<PathBuf>,
    writer: writer::WriterSeat,
    judge_permits: Arc<tokio::sync::Semaphore>,
    history_permits: Arc<tokio::sync::Semaphore>,
    history_waiters: AtomicUsize,
    history_lanes: OwnerLanes,
    shutting_down: AtomicBool,
    custom_tuning: OnceLock<CustomTuning>,
    update_changes: tokio::sync::watch::Sender<u64>,
}

fn default_judge_permits() -> usize {
    std::thread::available_parallelism().map(usize::from).unwrap_or(4).saturating_sub(2).max(1)
}

impl Screener {
    pub fn new(store: Store, kiwoom: impl Into<KiwoomHandle>, bars: Arc<BarService>, symbols: Arc<SymbolDirectory>, clock: Clock) -> Self {
        let kiwoom = kiwoom.into();
        Screener {
            store: Arc::new(store),
            memory: Memory::default(),
            minute_cache: Arc::new(MinuteEditionCache::default()),
            summaries: SummaryCollector::new(kiwoom.clone(), clock.clone()),
            shared: OnceLock::new(),
            daily_micro_dir: OnceLock::new(),
            micro_live: Arc::new(MicroLiveCache::default()),
            last_ingested_micro_stamp: Mutex::new(None),
            export_lock: tokio::sync::Mutex::new(()),
            kiwoom,
            bars,
            symbols,
            clock,
            run: Mutex::new(Run::Idle),
            auto_refetch: Mutex::new(AutoRefetchPolicy::default()),
            next_run: AtomicU64::new(1),
            recents_started: AtomicU64::new(0),
            calendar: Arc::new(tokio::sync::Mutex::new(None)),
            copy_path: OnceLock::new(),
            writer: writer::WriterSeat::default(),
            judge_permits: Arc::new(tokio::sync::Semaphore::new(default_judge_permits())),
            history_permits: Arc::new(tokio::sync::Semaphore::new(history::MAX_HISTORY_CONCURRENCY)),
            history_waiters: AtomicUsize::new(0),
            history_lanes: OwnerLanes::new(MAX_IDLE_LANES),
            shutting_down: AtomicBool::new(false),
            custom_tuning: OnceLock::new(),
            update_changes: tokio::sync::watch::Sender::default(),
        }
    }

    pub fn tune_custom(&self, tuning: CustomTuning) {
        let _ = self.custom_tuning.set(tuning);
    }

    fn tuned(&self, mut screen: RunnableScreen) -> RunnableScreen {
        if let Some(tuning) = self.custom_tuning.get() {
            screen.tuning = tuning.clone();
        }
        screen
    }

    pub fn begin_shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
    }

    pub fn is_copy_mode(&self) -> bool {
        self.store.is_read_only()
    }

    pub fn is_configured(&self) -> bool {
        self.store.is_configured()
    }

    pub fn watch_update_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.update_changes.subscribe()
    }

    fn update_changed(&self) {
        self.update_changes.send_modify(|changes| *changes += 1);
    }

    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().expect("업데이트 상태 잠금")
    }

    fn auto_refetch(&self) -> MutexGuard<'_, AutoRefetchPolicy> {
        self.auto_refetch.lock().expect("자동 재조회 상태 잠금")
    }

    async fn with_store<T: Send + 'static>(&self, f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static) -> Result<T, StoreError> {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || f(&store)).await.map_err(|e| StoreError(format!("저장소 작업이 끝나지 못했습니다: {e}")))?
    }

    pub(crate) async fn current_edition(&self) -> Result<Arc<memory::Edition>, ApiFailure> {
        if !self.is_configured() {
            return Err(self.not_configured());
        }
        let generation = self.with_store(|store| Ok(store.generation())).await?;
        let edition = self.memory.edition_for(&self.store, generation).await?;
        if edition.last_day().is_none() {
            return Err(ApiFailure::new(api::ApiErrorCode::ScreenerNotReady, "조건검색 저장소가 아직 비어 있습니다. 조건검색 업데이트를 먼저 돌리세요"));
        }
        Ok(edition)
    }

    pub fn read_shared_snapshots(&self, data: Arc<crate::shared_data::SharedData>, stale_limit: Duration) {
        if self.shared.set(SharedQuotes::new(data.clone(), stale_limit)).is_err() {
            tracing::warn!("조건검색이 이미 공용 스냅샷을 읽고 있어 다시 켜지 않습니다");
        } else {
            self.minute_cache.set_provider(Arc::new(minute::DiskClosedMinuteProvider::new(data)));
        }
    }

    pub fn set_closed_minute_provider(&self, provider: Arc<dyn ClosedMinuteProvider>) {
        self.minute_cache.set_provider(provider);
    }

    pub fn read_daily_micro(&self, shared_dir: PathBuf) {
        let _ = self.daily_micro_dir.set(shared_dir);
    }

    pub fn has_daily_micro_dir(&self) -> bool {
        self.daily_micro_dir.get().is_some()
    }

    async fn ingest_daily_micro_store_only(&self) -> Result<usize, StoreError> {
        if self.store.is_read_only() {
            return Ok(0);
        }
        let Some(shared_dir) = self.daily_micro_dir.get().cloned() else {
            return Ok(0);
        };
        let stamp_before = self.shared.get().map(SharedQuotes::daily_micro_stamp);
        let updated = self.with_store(move |store| store.ingest_daily_micro(&shared_dir)).await?;
        if let Some(stamp) = stamp_before {
            *self.last_ingested_micro_stamp.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(stamp);
        }
        Ok(updated)
    }

    async fn ingest_daily_micro_and_sync_copy(self: &Arc<Self>) -> Result<usize, StoreError> {
        let updated = self.ingest_daily_micro_store_only().await?;
        if updated > 0 && self.copy_path.get().is_some() {
            let me = self.clone();
            tokio::spawn(async move { me.export_copy_only().await });
        }
        Ok(updated)
    }

    async fn ingest_daily_micro_best_effort(&self) {
        if let Err(error) = self.ingest_daily_micro_store_only().await {
            tracing::warn!(%error, "일별 미시 자료를 적재하지 못했습니다");
        }
    }

    async fn load_micro_live(&self, day: KstDate) -> Option<Arc<DailyMicroLive>> {
        let shared_dir = self.daily_micro_dir.get().cloned()?;
        let cache = self.micro_live.clone();
        tokio::task::spawn_blocking(move || cache.load(&shared_dir, day)).await.ok().flatten()
    }

    async fn load_read_only_micro(&self, day: KstDate, fallback_stamp: u64) -> (Option<Arc<DailyMicroLive>>, u64) {
        let Some(shared_dir) = self.daily_micro_dir.get().cloned() else {
            return (None, fallback_stamp);
        };
        let cache = self.micro_live.clone();
        tokio::task::spawn_blocking(move || {
            let live = cache.load(&shared_dir, day);
            let stamp = daily_micro_dir_fingerprint(&shared_dir);
            (live, stamp)
        })
        .await
        .unwrap_or((None, fallback_stamp))
    }

    pub fn result_reuse(&self) -> Option<ReuseCounts> {
        self.shared.get().map(SharedQuotes::counts)
    }

    pub fn bar_stage_reuse(&self) -> Option<ReuseCounts> {
        self.shared.get().map(SharedQuotes::bar_stage_counts)
    }

    pub fn judge_concurrency_limit(&self) -> usize {
        self.judge_permits.available_permits()
    }

    pub async fn store_generation(&self) -> Result<u64, StoreError> {
        self.with_store(|store| Ok(store.generation())).await
    }

    pub(crate) fn generation_hint(&self) -> u64 {
        self.store.generation_hint()
    }

    pub async fn warm_calendar(&self) {
        if let Err(e) = self.calendar(CalendarUse::Update).await {
            tracing::warn!(error = %e, "거래일 달력을 새로 받지 못했습니다");
            if let Err(store_err) = self.refresh_fallback_calendar().await {
                tracing::warn!(error = %store_err, "로컬 저장소에서 폴백 거래일 달력을 만들지 못했습니다");
            }
        }
    }

    pub async fn keep_calendar_fresh(self: &Arc<Self>) {
        self.warm_calendar().await;
        let me = self.clone();
        tokio::spawn(async move {
            let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + CALENDAR_REFRESH, CALENDAR_REFRESH);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticks.tick().await;
                me.warm_calendar().await;
            }
        });
    }

    pub fn warm_memory(self: &Arc<Self>) {
        if !self.is_configured() || self.shutting_down.load(Ordering::Acquire) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            if me.shutting_down.load(Ordering::Acquire) {
                return;
            }
            let generation = match me.with_store(|store| Ok(store.generation())).await {
                Ok(generation) => generation,
                Err(e) => {
                    tracing::warn!(error = %e, "저장소 세대를 읽지 못해 조건검색 메모리 판을 미리 올리지 못했습니다");
                    return;
                }
            };
            if me.shutting_down.load(Ordering::Acquire) {
                return;
            }
            if let Err(e) = me.memory.edition_for(&me.store, generation).await {
                tracing::warn!(error = %e, "조건검색 메모리 판을 미리 올리지 못했습니다. 실행할 때 다시 올립니다");
            }
        });
    }

    pub async fn recent_closes(&self, codes: Vec<domain::StockCode>, count: usize) -> Result<store::RecentCloses, StoreError> {
        self.with_store(move |store| store.recent_closes(&codes, count)).await
    }

    pub async fn recent_dated_closes(&self, codes: Vec<domain::StockCode>, count: usize) -> Result<store::RecentDatedCloses, StoreError> {
        self.with_store(move |store| store.recent_dated_closes(&codes, count)).await
    }

    pub async fn average_traded(&self, codes: Vec<domain::StockCode>, count: usize) -> Result<HashMap<domain::StockCode, crate::kiwoom::wire::MillionWon>, StoreError> {
        self.with_store(move |store| store.average_traded(&codes, count)).await
    }

    pub async fn listed_meta(&self) -> Result<Vec<store::ListedMeta>, StoreError> {
        self.with_store(Store::listed_meta).await
    }

    pub async fn day_bars_between(&self, code: domain::StockCode, from: KstDate, to: KstDate) -> Result<Vec<store::DayBar>, StoreError> {
        self.with_store(move |store| store.bars_between(code, from, to)).await
    }

    pub async fn last_day_bar(&self, code: domain::StockCode) -> Result<Option<KstDate>, StoreError> {
        self.with_store(move |store| store.last_bar_day(code)).await
    }

    pub async fn daily_codes(&self) -> Result<Vec<domain::StockCode>, StoreError> {
        self.with_store(Store::daily_codes).await
    }

    pub async fn recent_trading_days(&self, count: usize) -> Result<Vec<KstDate>, StoreError> {
        self.with_store(move |store| store.recent_trading_days(count)).await
    }

    pub async fn daily_micro_program_series(
        &self,
        code: domain::StockCode,
        from: Option<KstDate>,
        to: Option<KstDate>,
    ) -> Result<(bool, Vec<store::DailyMicroProgramRow>), StoreError> {
        if !self.is_configured() {
            return Ok((false, Vec::new()));
        }
        let shared_dir = self.daily_micro_dir.get().cloned();
        self.with_store(move |store| {
            if let Some(shared_dir) = shared_dir {
                store.ingest_daily_micro(&shared_dir)?;
            }
            let has_any = store.has_daily_micro_for_symbol(code)?;
            let rows = store.daily_micro_program_series(code, from, to)?;
            Ok((has_any, rows))
        })
        .await
    }

    pub fn start(self: &Arc<Self>, full: bool) {
        let kind = if full { UpdateKind::Full } else { UpdateKind::Normal };
        let _ = self.start_kind(kind, UpdateOrigin::Manual, 0);
    }

    fn start_kind(self: &Arc<Self>, kind: UpdateKind, origin: UpdateOrigin, initial_total: u32) -> bool {
        if !self.may_write() {
            return false;
        }
        let mut run = self.run();
        if matches!(*run, Run::Running { .. }) {
            return false;
        }
        let mut guard = self.auto_refetch();
        if origin == UpdateOrigin::Manual {
            guard.record_manual_start();
        } else if origin == UpdateOrigin::AutoRefetch {
            guard.record_attempt(self.clock.now());
        }
        drop(guard);
        self.spawn_update(&mut run, kind, origin, initial_total);
        true
    }

    fn spawn_update(self: &Arc<Self>, run: &mut Run, kind: UpdateKind, origin: UpdateOrigin, initial_total: u32) {
        let id = self.next_run.fetch_add(1, Ordering::SeqCst);
        let me = self.clone();
        let task = tokio::spawn(async move {
            let outcome = me.update(id, kind).await;
            let succeeded = outcome.is_ok();
            if succeeded {
                me.ingest_daily_micro_best_effort().await;
            }
            me.finish(id, outcome);
            if succeeded {
                me.export_copy_only().await;
            }
            me.warm_memory();
        });
        let phase = if kind == UpdateKind::RefetchOnly { UpdatePhase::Refetch } else { UpdatePhase::Symbols };
        let full = kind == UpdateKind::Full;
        *run = Run::Running { id, progress: Progress { phase, done: 0, total: initial_total, full, origin }, task: task.abort_handle() };
        self.update_changed();
    }

    pub fn cancel(&self) {
        let mut run = self.run();
        if let Run::Running { task, .. } = &*run {
            task.abort();
            tracing::info!("조건검색 업데이트를 취소했습니다");
            let mut guard = self.auto_refetch();
            guard.record_cancel(self.clock.now());
            *run = Run::Idle;
            self.update_changed();
        }
    }

    fn report(&self, id: u64, phase: UpdatePhase, done: usize, total: usize) {
        if let Run::Running { id: running, progress, .. } = &mut *self.run()
            && *running == id
        {
            if phase == UpdatePhase::Recent && progress.phase != UpdatePhase::Recent {
                self.recents_started.fetch_add(1, Ordering::SeqCst);
            }
            *progress = Progress { phase, done: done as u32, total: total as u32, full: progress.full, origin: progress.origin };
            self.update_changed();
        }
    }

    pub async fn update_if_behind(self: &Arc<Self>) {
        if self.is_copy_mode() || !self.is_configured() {
            return;
        }
        let calendar = match self.calendar(CalendarUse::Update).await {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(error = %e, "코스피 일봉을 받지 못해 서버를 켤 때의 조건검색 업데이트를 건너뜁니다");
                return;
            }
        };
        let Some(target) = calendar.target(self.clock.now()) else {
            tracing::warn!("코스피 일봉에 관측일이 없어 서버를 켤 때의 조건검색 업데이트를 건너뜁니다");
            return;
        };
        let (summary, refetch) = match self.with_store(|s| Ok((s.summary()?, s.refetch_summary()?))).await {
            Ok(pair) => pair,
            Err(e) => {
                tracing::error!(error = %e, "조건검색 저장소를 읽지 못해 서버를 켤 때의 업데이트를 건너뜁니다");
                return;
            }
        };
        if summary.last_day.is_some_and(|last| last >= target) {
            if !refetch.full_refetch
                && !refetch.pending_codes.is_empty()
                && refetch.pending_codes.len() <= AUTO_REFETCH_MAX_SYMBOLS
                && self.kiwoom.can_update_screener()
            {
                tracing::info!(count = refetch.pending_codes.len(), "남아 있는 수정 이력 확인을 자동으로 재개합니다");
                let _ = self.start_kind(UpdateKind::RefetchOnly, UpdateOrigin::Startup, refetch.pending_codes.len() as u32);
                return;
            }
            tracing::info!(%target, full_refetch = refetch.full_refetch, pending = refetch.pending_codes.len(), "조건검색 저장소가 목표 관측일까지 차 있어 업데이트를 시작하지 않습니다");
            return;
        }
        tracing::info!(last_day = ?summary.last_day, %target, "조건검색 저장소가 목표 관측일보다 뒤처져 업데이트를 시작합니다");
        let _ = self.start_kind(UpdateKind::Normal, UpdateOrigin::Startup, 0);
    }

    fn finish(&self, id: u64, outcome: Result<(), BarError>) {
        let mut run = self.run();
        let Run::Running { id: running, progress, .. } = &*run else {
            return;
        };
        if *running != id {
            return;
        }
        let progress = *progress;
        let mut guard = self.auto_refetch();
        *run = match outcome {
            Ok(()) => {
                guard.record_success();
                tracing::info!(full = progress.full, origin = ?progress.origin, "조건검색 업데이트를 마쳤습니다");
                Run::Idle
            }
            Err(e) => {
                let now = self.clock.now();
                if progress.origin == UpdateOrigin::AutoRefetch {
                    guard.record_failure(now);
                }
                Run::Failed { progress, error: Lookup::ScreenerUpdate.failure(e, now).into_body() }
            }
        };
        self.update_changed();
    }

    fn evaluate_auto_refetch(
        &self,
        run: &Run,
        guard: &mut AutoRefetchPolicy,
        now: KstTime,
        from_shared_data_only: bool,
        full_refetch_pending: bool,
        pending_count: usize,
    ) -> AutoRefetchDecision {
        guard.roll_day(now);
        if let Run::Running { progress, .. } = run {
            return AutoRefetchDecision::AlreadyRunning { done: progress.done, total: progress.total };
        }
        if from_shared_data_only {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::PublicListener);
        }
        if self.is_copy_mode() {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::CopyMode);
        }
        if full_refetch_pending {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::FullRefetchPending);
        }
        if self.kiwoom.auth_halted() || matches!(run, Run::Failed { error, .. } if error.manual_action_required) {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::AuthBlocked);
        }
        if !self.kiwoom.can_update_screener() {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::NoKiwoomKey);
        }
        if pending_count > AUTO_REFETCH_MAX_SYMBOLS {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::TooManySymbols { count: pending_count });
        }
        if guard.daily_cap_reached() {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::DailyCapReached);
        }
        if let Some(until) = guard.cancel_hold_until(now) {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::Cancelled { until });
        }
        if let Ok(rest) = self.kiwoom.rest() {
            if let Some(err) = rest.stopped(ApiId::Ka10081) {
                if err.manual_action_required() {
                    return AutoRefetchDecision::Blocked(AutoRefetchBlock::AuthBlocked);
                }
                if let Some(until) = err.retry_at().filter(|until| *until > now) {
                    return AutoRefetchDecision::Blocked(AutoRefetchBlock::GateWait { until });
                }
            }
            if let Some(until) = rest.gate_until().filter(|until| *until > now) {
                return AutoRefetchDecision::Blocked(AutoRefetchBlock::GateWait { until });
            }
        }
        if let Run::Failed { error, .. } = run
            && let Some(retry_at) = error.retry_at
            && retry_at.0 > now.unix()
        {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::GateWait { until: KstTime::from_unix(retry_at.0) });
        }
        if let Some(until) = guard.cooldown_until(now) {
            return AutoRefetchDecision::Blocked(AutoRefetchBlock::Cooldown { until });
        }
        AutoRefetchDecision::Start
    }

    fn handle_pending_refetch(self: &Arc<Self>, codes: &[StockCode], full_refetch: bool, now: KstTime, from_shared_data_only: bool) -> ApiFailure {
        let mut run = self.run();
        let mut guard = self.auto_refetch();
        match self.evaluate_auto_refetch(&run, &mut guard, now, from_shared_data_only, full_refetch, codes.len()) {
            AutoRefetchDecision::AlreadyRunning { done, total } => refetch_in_progress(done, total),
            AutoRefetchDecision::Start => {
                guard.record_attempt(now);
                drop(guard);
                self.spawn_update(&mut run, UpdateKind::RefetchOnly, UpdateOrigin::AutoRefetch, codes.len() as u32);
                refetch_started(codes)
            }
            AutoRefetchDecision::Blocked(block) => refetch_required(codes, block),
        }
    }

    pub(super) fn kiwoom_feed(&self) -> KiwoomFeed {
        KiwoomFeed::new(self.kiwoom.clone(), self.bars.clone(), self.symbols.clone(), self.clock.clone(), self.calendar.clone())
    }

    async fn derive_local_calendar(&self) -> Result<Option<Arc<Calendar>>, StoreError> {
        let mut days = self.with_store(|store| store.recent_trading_days(CALENDAR_DAYS)).await?;
        if days.is_empty() {
            return Ok(None);
        }
        if let Some(snapshot_day) = self.shared.get().and_then(SharedQuotes::observation_day)
            && !days.contains(&snapshot_day)
        {
            days.push(snapshot_day);
            days.sort_unstable();
        }
        if days.len() > CALENDAR_DAYS {
            days.drain(..days.len() - CALENDAR_DAYS);
        }
        Ok(Some(Arc::new(Calendar { fetched_at: self.clock.now(), days, source: CalendarSource::LocalFallback })))
    }

    async fn refresh_fallback_calendar(&self) -> Result<Option<Arc<Calendar>>, StoreError> {
        let Some(local) = self.derive_local_calendar().await? else {
            return Ok(None);
        };
        let mut cached = self.calendar.lock().await;
        if cached.as_ref().is_some_and(|c| c.source == CalendarSource::Broker) {
            return Ok(cached.clone());
        }
        *cached = Some(local.clone());
        Ok(Some(local))
    }

    async fn public_calendar(&self) -> Result<Option<Arc<Calendar>>, StoreError> {
        let cached = self.calendar.lock().await.clone();
        if let Some(cal) = cached {
            if cal.source == CalendarSource::Broker {
                return Ok(Some(cal));
            }
            let now = self.clock.now();
            let shared_day = self.shared.get().and_then(SharedQuotes::observation_day);
            let up_to_date = cal.fetched_at.kst_date() == now.kst_date()
                && shared_day.is_none_or(|day| cal.days.first().is_some_and(|first| day < *first) || cal.days.contains(&day));
            if up_to_date {
                return Ok(Some(cal));
            }
        }
        self.refresh_fallback_calendar().await
    }

    async fn calendar(&self, using: CalendarUse) -> Result<Arc<Calendar>, BarError> {
        fetch_or_cached_calendar(&self.bars, &self.clock, &self.calendar, using).await
    }

    pub async fn status(&self) -> Result<ScreenerStatus, StoreError> {
        self.status_for(false).await
    }

    pub async fn status_for(&self, from_shared_data_only: bool) -> Result<ScreenerStatus, StoreError> {
        let calendar = if from_shared_data_only {
            self.public_calendar().await?
        } else {
            match self.calendar(CalendarUse::Status).await {
                Ok(c) => Some(c),
                Err(e) => {
                    tracing::warn!(error = %e, "코스피 일봉을 받지 못해 필요 관측일을 모릅니다");
                    None
                }
            }
        };
        let now = self.clock.now();
        let today = now.kst_date();
        let refetch_summary = self.with_store(Store::refetch_summary).await?;
        let (update, auto_retry_at) = if self.is_copy_mode() {
            (None, None)
        } else {
            let run = self.run();
            let mut guard = self.auto_refetch();
            let update = match &*run {
                Run::Idle => None,
                Run::Running { progress, .. } => Some(update_view(progress, None)),
                Run::Failed { progress, error } => Some(update_view(progress, Some(error.clone()))),
            };
            let auto_retry_at = if !refetch_summary.pending_codes.is_empty() && !matches!(*run, Run::Running { .. }) {
                match self.evaluate_auto_refetch(&run, &mut guard, now, from_shared_data_only, refetch_summary.full_refetch, refetch_summary.pending_codes.len()) {
                    AutoRefetchDecision::Blocked(
                        AutoRefetchBlock::Cancelled { until } | AutoRefetchBlock::Cooldown { until } | AutoRefetchBlock::GateWait { until },
                    ) => Some(api::UnixSeconds(until.unix())),
                    _ => None,
                }
            } else {
                None
            };
            (update, auto_retry_at)
        };
        let mut summary = self.with_store(Store::summary).await?;
        if !self.is_copy_mode() && summary.listing_lost {
            let current = self.symbols.updates().borrow().clone();
            if let Some(directory) = current
                && self.with_store(move |s| s.fill_lost_listing(directory.screener_listing())).await? == Listed::Filled
            {
                summary = self.with_store(Store::summary).await?;
            }
        }
        let need_day = calendar.as_ref().and_then(|c| c.need_day(now));
        let writer = if self.is_copy_mode() {
            let copy_path = self.store.path().to_path_buf();
            let file = tokio::task::spawn_blocking(move || status_file::read_status_file(&copy_path)).await.ok().flatten();
            status_file::writer_status_when_daemon_enabled(file.as_ref(), summary.last_day, need_day, now)
        } else {
            None
        };
        let persistent_mismatch_count = refetch_summary.persistent_mismatches.len() as u32;
        let persistent_mismatches = refetch_summary.persistent_mismatches.into_iter().take(PERSISTENT_MISMATCH_LIST_LIMIT).map(mismatch_view).collect();
        let pending_count = refetch_summary.pending_codes.len() as u32;
        let pending_sample = refetch_summary.pending_codes.into_iter().take(REFETCH_SAMPLE_LIMIT).map(|c| SymbolCode(c.as_str().to_owned())).collect();
        Ok(ScreenerStatus {
            last_day: summary.last_day.map(api::KstDate),
            need_day: need_day.map(api::KstDate),
            today_available: calendar.as_ref().and_then(|c| c.target(now)) == Some(today) && summary.last_day < Some(today),
            full_history: FullHistory { done: summary.complete, total: summary.listed },
            unconfirmed: summary.unconfirmed,
            update,
            refetch: RefetchStatus {
                pending_count,
                pending_sample,
                full_refetch_pending: refetch_summary.full_refetch,
                auto_retry_at,
                persistent_mismatches,
                persistent_mismatch_count,
            },
            writer,
        })
    }

    async fn refill_listing(&self) -> Result<Listed, BarError> {
        if self.is_copy_mode() || !self.is_configured() {
            return Ok(Listed::Present);
        }
        let feed = self.kiwoom_feed();
        refill_listing_from_feed(&self.store, &feed).await
    }

    async fn run_screen(self: &Arc<Self>, screen: RunnableScreen, keys: ScreenKeys, from_shared_data_only: bool) -> Result<ScreenerResult, ApiFailure> {
        if !self.is_configured() {
            return Err(self.not_configured());
        }
        let keys = keys.with_code(screen.custom_code());
        let screen = self.tuned(screen);
        let now = self.clock.now();
        let calendar = if from_shared_data_only {
            self.public_calendar().await?.ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotPrepared, "서버가 아직 거래일 달력을 받지 못했습니다"))?
        } else {
            self.calendar(CalendarUse::Status).await.map_err(|e| Lookup::ScreenerRun.failure(e, now))?
        };
        let need_day = calendar.need_day(now);
        if !from_shared_data_only && !self.is_copy_mode() {
            self.refill_listing().await.map_err(|e| Lookup::ScreenerRun.failure(e, now))?;
        }
        self.recents_started_outside_recent()?;
        let update_epoch = self.next_run.load(Ordering::SeqCst);
        if let Some(shared) = self.shared.get() {
            let (micro_live, daily_micro_stamp) = if self.store.is_read_only() {
                self.load_read_only_micro(now.kst_date(), shared.daily_micro_stamp()).await
            } else {
                (self.load_micro_live(now.kst_date()).await, shared.daily_micro_stamp())
            };
            return self
                .run_from_snapshot(
                    shared,
                    SnapshotRun { screen, keys, calendar, need_day, now, update_epoch, from_shared_data_only, micro_live },
                    daily_micro_stamp,
                )
                .await;
        }
        if screen.has_minute_lines() {
            return Err(ApiFailure::screener_not_ready(ApiErrorReason::MinuteUnavailable, "분봉 조건은 공용 자료가 있는 서버에서만 됩니다"));
        }
        self.ingest_daily_micro_and_sync_copy().await?;
        let micro_live = self.load_micro_live(now.kst_date()).await;
        let (generation, codes) = self.with_store(Store::collection_targets).await?;
        let edition = self.memory.edition_for(&self.store, generation).await?;
        self.check_ready(&edition, need_day, now, from_shared_data_only)?;
        let basis = CollectionBasis { generation, update_epoch };
        let batch = self.summaries.collect_observing(codes, basis, calendar.observation(now)).await.map_err(|error| match error {
            CollectionError::Kiwoom(error) => Lookup::ScreenerRun.failure(error.into(), self.clock.now()),
            CollectionError::Kis(error) => Lookup::ScreenerRun.failure(error.into(), self.clock.now()),
            error => data_changed(error.to_string()),
        })?;
        self.judge(Judging { screen, edition, batch, calendar, need_day, now, basis, from_shared_data_only, minute: None, micro_live }).await.map(|judged| judged.result)
    }

    async fn build_minute_basis(
        &self,
        screen: &RunnableScreen,
        shared: &SharedQuotes,
        now: KstTime,
        observation: Observation,
        need_day: Option<KstDate>,
    ) -> Result<(Option<MinuteContext>, Option<MinuteCacheKey>), ApiFailure> {
        if !screen.has_minute_lines() {
            return Ok((None, None));
        }
        let session = minute_session(now, observation);
        let live = shared.minutes().krx_snapshot();
        let today = now.kst_date();
        check_minute_freshness(session, today, &live, now)?;
        let uses_quotes = screen.uses_quote_cells();
        let quote_live = if uses_quotes {
            let snap = shared.quote_cells().snapshot();
            check_quote_cell_freshness(session, today, &snap, now)?;
            Some(snap)
        } else {
            None
        };
        let periods = screen.minute_periods();
        let cache = self.minute_cache.clone();
        let period_needs: Vec<(period::MinutePeriod, QuoteColumnNeeds)> = periods
            .iter()
            .map(|&p| (p, screen.quote_column_needs_for(p)))
            .collect();
        let loaded = tokio::task::spawn_blocking(move || -> Result<Vec<_>, String> {
            period_needs
                .into_iter()
                .map(|(p, needs)| cache.get_or_load_with_quotes(p, today, now, needs).map(|(ed, quotes)| (p, ed, quotes)))
                .collect()
        })
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("닫힌 날 분봉 판을 읽지 못했습니다: {e}")))?
        .map_err(|e| ApiFailure::screener_not_ready(ApiErrorReason::MinuteUnavailable, format!("닫힌 날 분봉 판을 읽지 못했습니다: {e}")))?;
        let mut closed = Vec::with_capacity(loaded.len());
        let mut closed_quotes = Vec::new();
        for (p, ed, quotes) in loaded {
            closed.push((p, ed));
            if uses_quotes {
                closed_quotes.push((p, quotes));
            }
        }
        let input = MinuteBasisInput { mode: screen.minute_bars, session, today, previous_day: need_day, now };
        let (ctx, key) = build_minute_context(&periods, input, live, closed, quote_live, closed_quotes);
        Ok((Some(ctx), Some(key)))
    }

    async fn judge_shared_stages(
        self: &Arc<Self>,
        shared: &SharedQuotes,
        snapshot: &shared::Snapshot,
        bar_screen_key: String,
        version: &DataVersion,
        mut judging: SharedJudging,
    ) -> Result<engine::Judged, ApiFailure> {
        let make_batch = |edition: &Edition, basis: CollectionBasis, now: KstTime| {
            shared.batch(
                snapshot,
                edition.stocks.iter().filter(|stock| stock.delisted_on.is_none()).map(|stock| stock.code),
                basis,
                now.kst_date(),
            )
        };
        if !judging.screen.splits_micro_stage() {
            let batch = make_batch(&judging.edition, judging.basis, judging.now);
            return self
                .judge(Judging {
                    screen: judging.screen,
                    edition: judging.edition,
                    batch,
                    calendar: judging.calendar,
                    need_day: judging.need_day,
                    now: judging.now,
                    basis: judging.basis,
                    from_shared_data_only: judging.from_shared_data_only,
                    minute: judging.minute,
                    micro_live: judging.micro_live,
                })
                .await;
        }
        let micros = std::mem::take(&mut judging.screen.micros).into_iter().map(|micro| micro.rule).collect();
        let micro_live = judging.micro_live.take();
        let now = judging.now;
        let basis = judging.basis;
        let bar_key = ResultKey::new(bar_screen_key, version.without_micro());
        let bar_slot = shared.bar_slot(bar_key.clone());
        let mut bar_judged_here = false;
        let bar_result = bar_slot
            .get_or_try_init(|| async {
                bar_judged_here = true;
                let batch = make_batch(&judging.edition, basis, now);
                let judged = self
                    .judge(Judging {
                        screen: judging.screen,
                        edition: judging.edition,
                        batch,
                        calendar: judging.calendar,
                        need_day: judging.need_day,
                        now,
                        basis,
                        from_shared_data_only: judging.from_shared_data_only,
                        minute: judging.minute,
                        micro_live: None,
                    })
                    .await?;
                let shared_bar = SharedResult::new(judged);
                shared.record_bar_bytes(&bar_key, shared_bar.bytes);
                Ok::<_, ApiFailure>(shared_bar)
            })
            .await?;
        shared.count_bar_stage(bar_judged_here);
        let result = self
            .filter_micro_stage(MicroFiltering {
                base: bar_result.result.clone(),
                group_unjudged: bar_result.group_unjudged.clone(),
                micros,
                now,
                basis,
                micro_live,
            })
            .await?;
        Ok(engine::Judged { result, group_unjudged: Vec::new() })
    }

    async fn run_from_snapshot(self: &Arc<Self>, shared: &SharedQuotes, run: SnapshotRun, daily_micro_stamp: u64) -> Result<ScreenerResult, ApiFailure> {
        let SnapshotRun { screen, keys, calendar, need_day, now, update_epoch, from_shared_data_only, micro_live } = run;
        if !self.store.is_read_only()
            && self.daily_micro_dir.get().is_some()
            && *self.last_ingested_micro_stamp.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) != Some(daily_micro_stamp)
        {
            self.ingest_daily_micro_and_sync_copy().await?;
        }
        let generation = self.with_store(|store| Ok(store.generation())).await?;
        let edition = self.memory.edition_for(&self.store, generation).await?;
        self.check_ready(&edition, need_day, now, from_shared_data_only)?;
        let observation = calendar.observation(now);
        let Some(snapshot) = shared.snapshot(observation, now.kst_date(), need_day) else {
            return Err(ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "공용 시세 스냅샷을 아직 받지 못했습니다. 오늘 첫 스냅샷이 들어온 뒤 다시 실행하세요"));
        };
        if observation == Observation::Current && !Period::Day.bucket(now).is_confirmed_at(now) {
            shared.refuse_if_stale(&snapshot, now)?;
        }
        let (minute_ctx, minute_key) = self.build_minute_basis(&screen, shared, now, observation, need_day).await?;
        let basis = CollectionBasis { generation, update_epoch };
        let uses_micro = screen.reads_micro_data();
        let (micro_live_version, effective_daily_micro_stamp) = effective_micro_keys(uses_micro, micro_live.as_ref(), daily_micro_stamp);
        let version = DataVersion::for_shared(basis, now.kst_date(), observation, snapshot.id(), minute_key, micro_live_version, effective_daily_micro_stamp);
        let result_key = ResultKey::new(keys.full, version.clone());
        let slot = shared.slot(result_key.clone());
        let mut judged_here = false;
        let slot_micro_live = uses_micro.then(|| micro_live.clone()).flatten();
        let result = slot
            .get_or_try_init(|| async {
                judged_here = true;
                let judged = self
                    .judge_shared_stages(
                        shared,
                        &snapshot,
                        keys.bar,
                        &version,
                        SharedJudging { screen, edition: edition.clone(), calendar, need_day, now, basis, from_shared_data_only, minute: minute_ctx, micro_live: slot_micro_live },
                    )
                    .await?;
                let shared_result = SharedResult::new(judged);
                shared.record_result_bytes(&result_key, shared_result.bytes);
                Ok::<_, ApiFailure>(shared_result)
            })
            .await?;
        shared.count(judged_here);
        if uses_micro {
            return Ok(ScreenerResult::clone(&result.result));
        }
        self.overlay_micro_if_needed(result.result.clone(), &edition, now, basis, micro_live).await
    }

    async fn live_screen(
        self: &Arc<Self>,
        screen: RunnableScreen,
        keys: ScreenKeys,
        known: Option<LiveToken>,
        from_shared_data_only: bool,
    ) -> Result<ScreenerLive, LiveFailure> {
        if !self.is_configured() {
            return Err(self.not_configured().into());
        }
        let keys = keys.with_code(screen.custom_code());
        let screen = self.tuned(screen);
        let now = self.clock.now();
        let calendar = if from_shared_data_only {
            self.public_calendar().await?.ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotPrepared, "서버가 아직 거래일 달력을 받지 못했습니다"))?
        } else {
            self.calendar(CalendarUse::Status).await.map_err(|e| Lookup::ScreenerRun.failure(e, now))?
        };
        let need_day = calendar.need_day(now);
        let observation = calendar.observation(now);
        self.recents_started_outside_recent()?;
        if let Run::Running { progress, .. } = &*self.run()
            && (progress.phase == UpdatePhase::Refetch || progress.full)
        {
            return Err(refetch_in_progress(progress.done, progress.total).into());
        }
        let update_epoch = self.next_run.load(Ordering::SeqCst);
        let parsed_known = known.as_ref().and_then(live::parse_token);
        if let Some(shared) = self.shared.get() {
            let (micro_live, daily_micro_stamp) = if self.store.is_read_only() {
                self.load_read_only_micro(now.kst_date(), shared.daily_micro_stamp()).await
            } else {
                (self.load_micro_live(now.kst_date()).await, shared.daily_micro_stamp())
            };
            return self
                .live_from_snapshot(
                    shared,
                    SharedLiveRun {
                        snapshot_run: SnapshotRun { screen, keys, calendar, need_day, now, update_epoch, from_shared_data_only, micro_live },
                        daily_micro_stamp,
                        observation,
                        known,
                        parsed_known,
                    },
                )
                .await;
        }
        self.live_local(LocalLiveRun { screen, calendar, need_day, observation, now, update_epoch, from_shared_data_only, known, parsed_known }).await
    }

    async fn live_from_snapshot(self: &Arc<Self>, shared: &SharedQuotes, run: SharedLiveRun) -> Result<ScreenerLive, LiveFailure> {
        let SharedLiveRun { snapshot_run, daily_micro_stamp, observation, known, parsed_known } = run;
        let SnapshotRun { screen, keys, calendar, need_day, now, update_epoch, from_shared_data_only, micro_live } = snapshot_run;
        let Some(snapshot) = shared.snapshot(observation, now.kst_date(), need_day) else {
            return Err(ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "공용 시세 스냅샷을 아직 받지 못했습니다. 오늘 첫 스냅샷이 들어온 뒤 다시 실행하세요").into());
        };
        if observation == Observation::Current && !Period::Day.bucket(now).is_confirmed_at(now) {
            shared.refuse_if_stale(&snapshot, now)?;
        }
        let (minute_ctx, minute_key) = self.build_minute_basis(&screen, shared, now, observation, need_day).await?;
        let uses_micro = screen.reads_micro_data();
        let (micro_live_version, effective_daily_micro_stamp) = effective_micro_keys(uses_micro, micro_live.as_ref(), daily_micro_stamp);
        let (cadence, next_check_at) = live::schedule_shared(observation, now, snapshot.id(), micro_live_version, uses_micro, minute_ctx.as_ref(), screen.has_calendar_lines());
        let hint_basis = CollectionBasis { generation: self.generation_hint(), update_epoch };
        let hint_version = DataVersion::for_shared(
            hint_basis,
            now.kst_date(),
            observation,
            snapshot.id(),
            minute_key.clone(),
            micro_live_version,
            effective_daily_micro_stamp,
        );
        if let Some(parsed) = parsed_known
            && parsed.data == live::data_token(hint_version.fingerprint(), screen.custom_code())
        {
            return Ok(ScreenerLive { token: known.expect("parsed token came from known"), cadence, next_check_at, result: None });
        }
        if !from_shared_data_only && !self.is_copy_mode() {
            self.refill_listing().await.map_err(|e| Lookup::ScreenerRun.failure(e, now))?;
        }
        if !self.store.is_read_only()
            && self.daily_micro_dir.get().is_some()
            && *self.last_ingested_micro_stamp.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) != Some(daily_micro_stamp)
        {
            self.ingest_daily_micro_and_sync_copy().await?;
        }
        let generation = self.with_store(|store| Ok(store.generation())).await?;
        let edition = self.memory.edition_for(&self.store, generation).await?;
        self.check_ready(&edition, need_day, now, from_shared_data_only)?;
        let basis = CollectionBasis { generation, update_epoch };
        let version = DataVersion::for_shared(basis, now.kst_date(), observation, snapshot.id(), minute_key, micro_live_version, effective_daily_micro_stamp);
        let data_fp = live::data_token(version.fingerprint(), screen.custom_code());
        let result_key = ResultKey::new(keys.full, version.clone());
        let slot = shared.slot(result_key.clone());
        let mut judged_here = false;
        let slot_micro_live = uses_micro.then(|| micro_live.clone()).flatten();
        let shared_result = slot
            .get_or_try_init(|| async {
                judged_here = true;
                let judged = self
                    .judge_shared_stages(
                        shared,
                        &snapshot,
                        keys.bar,
                        &version,
                        SharedJudging { screen, edition: edition.clone(), calendar, need_day, now, basis, from_shared_data_only, minute: minute_ctx, micro_live: slot_micro_live },
                    )
                    .await?;
                let wrapped = SharedResult::new(judged);
                shared.record_result_bytes(&result_key, wrapped.bytes);
                Ok::<_, LiveFailure>(wrapped)
            })
            .await?;
        shared.count(judged_here);
        if uses_micro {
            let token = live::format_token(data_fp, shared_result.rows_hash);
            let result = parsed_known.is_none_or(|parsed| parsed.rows != shared_result.rows_hash).then(|| ScreenerResult::clone(&shared_result.result));
            return Ok(ScreenerLive { token, cadence, next_check_at, result });
        }
        let overlaid = self.overlay_micro_if_needed(shared_result.result.clone(), &edition, now, basis, micro_live).await?;
        let rows_hash = live::rows_fingerprint(&overlaid);
        let token = live::format_token(data_fp, rows_hash);
        let result = parsed_known.is_none_or(|parsed| parsed.rows != rows_hash).then_some(overlaid);
        Ok(ScreenerLive { token, cadence, next_check_at, result })
    }

    async fn live_local(self: &Arc<Self>, run: LocalLiveRun) -> Result<ScreenerLive, LiveFailure> {
        let LocalLiveRun { screen, calendar, need_day, observation, now, update_epoch, from_shared_data_only, known, parsed_known } = run;
        if screen.has_minute_lines() {
            return Err(ApiFailure::screener_not_ready(ApiErrorReason::MinuteUnavailable, "분봉 조건은 공용 자료가 있는 서버에서만 됩니다").into());
        }
        let micro_live = self.load_micro_live(now.kst_date()).await;
        let uses_micro = screen.reads_micro_data();
        let micro_live_version = uses_micro.then(|| micro_live.as_ref().map(|live| live.version)).flatten();
        let hint_generation = self.generation_hint();
        let closed = live::is_market_closed(observation, now);
        let reusable = self.summaries.completed().filter(|batch| {
            batch.target == now.kst_date()
                && batch.basis.generation == hint_generation
                && batch.basis.update_epoch == update_epoch
                && (closed || now.unix() - batch.completed_at.unix() < LOCAL_COLLECT_INTERVAL_SECS)
        });
        if let Some(batch) = &reusable {
            let hint_version = DataVersion::for_local(batch.basis, now.kst_date(), observation, Some(batch.id), micro_live_version);
            let (cadence, next_check_at) = live::schedule_local(observation, now, batch.completed_at);
            if let Some(parsed) = parsed_known
                && parsed.data == live::data_token(hint_version.fingerprint(), screen.custom_code())
            {
                return Ok(ScreenerLive { token: known.expect("parsed token came from known"), cadence, next_check_at, result: None });
            }
        }
        if !from_shared_data_only && !self.is_copy_mode() {
            self.refill_listing().await.map_err(|e| Lookup::ScreenerRun.failure(e, now))?;
        }
        self.ingest_daily_micro_and_sync_copy().await?;
        let (generation, codes) = self.with_store(Store::collection_targets).await?;
        let edition = self.memory.edition_for(&self.store, generation).await?;
        self.check_ready(&edition, need_day, now, from_shared_data_only)?;
        let basis = CollectionBasis { generation, update_epoch };
        let batch = match self.summaries.completed().filter(|batch| {
            batch.target == now.kst_date()
                && batch.basis == basis
                && (closed || now.unix() - batch.completed_at.unix() < LOCAL_COLLECT_INTERVAL_SECS)
        }) {
            Some(batch) => batch,
            None => self.summaries.collect_observing_with_priority(codes, basis, observation, Priority::Background).await.map_err(|error| match error {
                CollectionError::Kiwoom(error) => Lookup::ScreenerRun.failure(error.into(), self.clock.now()),
                CollectionError::Kis(error) => Lookup::ScreenerRun.failure(error.into(), self.clock.now()),
                error => data_changed(error.to_string()),
            })?,
        };
        let version = DataVersion::for_local(basis, now.kst_date(), observation, Some(batch.id), micro_live_version);
        let (cadence, next_check_at) = live::schedule_local(observation, now, batch.completed_at);
        let data_fp = live::data_token(version.fingerprint(), screen.custom_code());
        let judged = self.judge(Judging { screen, edition, batch, calendar, need_day, now, basis, from_shared_data_only, minute: None, micro_live }).await?.result;
        let rows_hash = live::rows_fingerprint(&judged);
        let token = live::format_token(data_fp, rows_hash);
        let result = parsed_known.is_none_or(|parsed| parsed.rows != rows_hash).then_some(judged);
        Ok(ScreenerLive { token, cadence, next_check_at, result })
    }

    async fn overlay_micro_if_needed(
        self: &Arc<Self>,
        base: Arc<ScreenerResult>,
        edition: &Edition,
        now: KstTime,
        basis: CollectionBasis,
        micro_live: Option<Arc<DailyMicroLive>>,
    ) -> Result<ScreenerResult, ApiFailure> {
        let has_live = micro_live
            .as_deref()
            .is_some_and(|live| base.as_of.0 == now.kst_date() && live.version.date == kst_date_yyyymmdd(base.as_of.0));
        if base.rows.is_empty() || (!edition.has_daily_micro() && self.daily_micro_dir.get().is_none() && !has_live) {
            return Ok(ScreenerResult::clone(&base));
        }
        self.filter_micro_stage(MicroFiltering { base, group_unjudged: Arc::default(), micros: Vec::new(), now, basis, micro_live }).await
    }

    async fn filter_micro_stage(self: &Arc<Self>, filtering: MicroFiltering) -> Result<ScreenerResult, ApiFailure> {
        let MicroFiltering { base, group_unjudged, micros, now, basis, micro_live } = filtering;
        let _permit = self.judge_permits.acquire().await.expect("판정 세마포어가 열려 있다");
        let me = self.clone();
        let started = std::time::Instant::now();
        let filtered = tokio::task::spawn_blocking(move || -> Result<ScreenerResult, ApiFailure> {
            if me.clock.now().kst_date() != now.kst_date() {
                return Err(data_changed("실행 중 날짜가 바뀌었습니다. 다시 실행하세요"));
            }
            if me.store.generation() != basis.generation || me.next_run.load(Ordering::SeqCst) != basis.update_epoch {
                return Err(data_changed("조회 중 확정 이력이 바뀌었습니다. 업데이트가 끝난 뒤 다시 실행하세요"));
            }
            if base.rows.is_empty() && group_unjudged.is_empty() {
                return Ok(ScreenerResult::clone(&base));
            }
            let program_days = micros.iter().find_map(|rule| match *rule {
                MicroRule::ProgramNetBuy { days, .. } => Some(days),
                _ => None,
            }).unwrap_or(1);
            let whale_days = micros.iter().find_map(|rule| match *rule {
                MicroRule::WhaleNetBuy { days, .. } => Some(days),
                _ => None,
            }).unwrap_or(1);
            let vi_days = micros.iter().find_map(|rule| match *rule {
                MicroRule::ViTriggered { days, .. } => Some(days),
                _ => None,
            }).unwrap_or(1);
            let mut days_list: Vec<u32> = micros.iter().map(MicroRule::days).chain([program_days, whale_days, vi_days]).collect();
            days_list.sort_unstable();
            days_list.dedup();
            let as_of = base.as_of.0;
            let live_today = micro_live
                .as_deref()
                .filter(|live| as_of == now.kst_date() && live.version.date == kst_date_yyyymmdd(as_of))
                .map(|live| &live.rows);
            let micro_windows = me.store.micro_windows(as_of, &days_list, live_today, me.daily_micro_dir.get().map(PathBuf::as_path))?;
            let admitted = |code: &StockCode| micros.iter().all(|rule| rule.admits(micro_windows.get(&rule.days()).and_then(|map| map.get(code))));
            let mut excluded = base.excluded;
            for &(_, why) in group_unjudged.iter().filter(|(code, _)| !admitted(code)) {
                engine::count_exclusion(&mut excluded, why, |count| count - 1);
            }
            let mut rows = Vec::with_capacity(base.rows.len());
            for row in &base.rows {
                let Ok(code) = StockCode::parse(&row.symbol.0) else {
                    continue;
                };
                if !admitted(&code) {
                    continue;
                }
                let mut next = row.clone();
                next.program_net_million_won = micro_windows
                    .get(&program_days)
                    .and_then(|map| map.get(&code))
                    .map(|sums| won_to_million(sums.program_net_won));
                next.whale_net_million_won = micro_windows
                    .get(&whale_days)
                    .and_then(|map| map.get(&code))
                    .map(|sums| won_to_million(sums.whale_net_won));
                next.vi_count = micro_windows
                    .get(&vi_days)
                    .and_then(|map| map.get(&code))
                    .map(|sums| sums.vi_count);
                rows.push(next);
            }
            if me.store.generation() != basis.generation || me.next_run.load(Ordering::SeqCst) != basis.update_epoch || me.clock.now().kst_date() != now.kst_date() {
                return Err(data_changed("판정 중 날짜나 확정 이력이 바뀌었습니다. 다시 실행하세요"));
            }
            Ok(ScreenerResult {
                as_of: base.as_of,
                collection_started_at: base.collection_started_at,
                collection_completed_at: base.collection_completed_at,
                missing_summary: base.missing_summary,
                universe: base.universe,
                excluded,
                minute_basis: base.minute_basis.clone(),
                rows,
            })
        })
        .await
        .map_err(|e| StoreError(format!("실행 작업이 끝나지 못했습니다: {e}")))??;
        tracing::info!(micro_filter_us = started.elapsed().as_micros() as u64, rows = filtered.rows.len(), "조건검색 미시 필터 단계를 마쳤습니다");
        Ok(filtered)
    }

    fn stale_basis_failure(self: &Arc<Self>, from_shared_data_only: bool) -> ApiFailure {
        if let Run::Running { progress, .. } = &*self.run()
            && (progress.phase == UpdatePhase::Refetch || progress.full)
        {
            return refetch_in_progress(progress.done, progress.total);
        }
        let refetch_summary = match self.store.refetch_summary() {
            Ok(summary) => summary,
            Err(err) => return err.into(),
        };
        if !refetch_summary.pending_codes.is_empty() || refetch_summary.full_refetch {
            return self.handle_pending_refetch(&refetch_summary.pending_codes, refetch_summary.full_refetch, self.clock.now(), from_shared_data_only);
        }
        data_changed("조회 중 확정 이력이 바뀌었습니다. 업데이트가 끝난 뒤 다시 실행하세요")
    }

    async fn judge(self: &Arc<Self>, judging: Judging) -> Result<engine::Judged, ApiFailure> {
        let Judging { screen, edition, batch, calendar, need_day, now, basis, from_shared_data_only, minute, micro_live } = judging;
        let (generation, update_epoch) = (basis.generation, basis.update_epoch);
        let edition_generation = edition.generation();
        let _permit = self.judge_permits.acquire().await.expect("판정 세마포어가 열려 있다");
        let me = self.clone();
        let started = std::time::Instant::now();
        let (judged, cleared_mismatches) = tokio::task::spawn_blocking(move || -> Result<(engine::Judged, bool), ApiFailure> {
            if me.clock.now().kst_date() != batch.target || batch.target != now.kst_date() {
                return Err(data_changed("실행 중 날짜가 바뀌었습니다. 다시 실행하세요"));
            }
            if batch.basis != basis || me.store.generation() != generation || me.next_run.load(Ordering::SeqCst) != update_epoch {
                return Err(me.stale_basis_failure(from_shared_data_only));
            }
            me.check_ready(&edition, need_day, now, from_shared_data_only)?;
            let adjustments = engine::adjustments(&edition, &batch);
            if !adjustments.is_empty() {
                let codes: Vec<StockCode> = adjustments.iter().map(|req| req.code).collect();
                let wrote = me.store.is_read_only() || me.store.require_refetch(&adjustments, Some(generation))?;
                if wrote {
                    return Err(me.handle_pending_refetch(&codes, false, me.clock.now(), from_shared_data_only));
                }
                return Err(me.stale_basis_failure(from_shared_data_only));
            }
            let resolved = engine::resolved_mismatches(&edition, &batch);
            let (active_edition, expected_gen, cleared) = if !resolved.is_empty() && me.store.clear_mismatches(&resolved, Some(generation))? {
                let fresh = Arc::new(Edition::load(&me.store)?);
                let fresh_gen = fresh.generation();
                (fresh, fresh_gen, true)
            } else {
                (edition, generation, false)
            };
            let micro_ctx = engine::MicroContext {
                live: micro_live.as_deref(),
                shared_dir: me.daily_micro_dir.get().map(PathBuf::as_path),
            };
            let result = engine::judge(&active_edition, &screen, &batch, calendar.observation(me.clock.now()), &me.store, minute.as_ref(), micro_ctx)?;
            if me.store.generation() != expected_gen || me.next_run.load(Ordering::SeqCst) != update_epoch || me.clock.now().kst_date() != batch.target {
                return Err(data_changed("판정 중 날짜나 확정 이력이 바뀌었습니다. 다시 실행하세요"));
            }
            Ok((result, cleared))
        }).await.map_err(|e| StoreError(format!("실행 작업이 끝나지 못했습니다: {e}")))?.map(|(result, cleared)| (Ok(result), cleared)).unwrap_or_else(|err| (Err(err), false));
        if cleared_mismatches {
            self.warm_memory();
        }
        tracing::info!(judging_us = started.elapsed().as_micros() as u64, edition = edition_generation, ok = judged.is_ok(), "조건검색 판정을 마쳤습니다");
        judged
    }

    fn check_ready(self: &Arc<Self>, edition: &Edition, need_day: Option<KstDate>, now: KstTime, from_shared_data_only: bool) -> Result<(), ApiFailure> {
        self.recents_started_outside_recent()?;
        if let Run::Running { progress, .. } = &*self.run()
            && (progress.phase == UpdatePhase::Refetch || progress.full)
        {
            return Err(refetch_in_progress(progress.done, progress.total));
        }
        if edition.full_refetch || !edition.pending_refetch.is_empty() {
            return Err(self.handle_pending_refetch(&edition.pending_refetch, edition.full_refetch, now, from_shared_data_only));
        }
        if edition.listing_lost {
            return Err(Lookup::ScreenerRun.failure(BarError::ListNotReady, now));
        }
        if edition.last_day.is_none_or(|last| need_day.is_some_and(|need| last < need)) {
            let message = match need_day {
                Some(need) => format!("저장소에 필요 관측일 {need}의 자료가 없습니다. 업데이트하세요"),
                None => "조건검색 저장소가 비어 있습니다. 업데이트하세요".to_owned(),
            };
            return Err(ApiFailure::screener_not_ready(ApiErrorReason::MissingDay, message));
        }
        Ok(())
    }

    fn not_configured(&self) -> ApiFailure {
        let message = if self.is_copy_mode() {
            "조건검색 저장소 사본이 아직 준비되지 않았습니다"
        } else {
            "다른 프로세스가 조건검색 저장소에 쓰고 있어 저장소를 열지 않았습니다"
        };
        ApiFailure::screener_not_ready(ApiErrorReason::NotConfigured, message)
    }

    fn recents_started_outside_recent(&self) -> Result<u64, ApiFailure> {
        let run = self.run();
        if matches!(&*run, Run::Running { progress, .. } if progress.phase == UpdatePhase::Recent) {
            return Err(updating());
        }
        Ok(self.recents_started.load(Ordering::SeqCst))
    }
}

fn writer_elsewhere(message: impl Into<String>) -> ApiFailure {
    ApiFailure::screener_not_ready(ApiErrorReason::WriterElsewhere, message)
}

pub(super) fn data_changed(message: impl Into<String>) -> ApiFailure {
    ApiFailure::screener_not_ready(ApiErrorReason::DataChanged, message)
}

fn updating() -> ApiFailure {
    ApiFailure::screener_not_ready(ApiErrorReason::Updating, "최근 관측일을 채우는 동안에는 실행할 수 없습니다. 과거 이어 받기로 넘어가거나 업데이트가 끝나면 실행하세요")
}

fn sample_codes(codes: &[StockCode]) -> String {
    let named: Vec<&str> = codes.iter().take(REFETCH_SAMPLE_LIMIT).map(StockCode::as_str).collect();
    if codes.len() > named.len() {
        format!("{} 등", named.join(", "))
    } else {
        named.join(", ")
    }
}

fn refetch_started(codes: &[StockCode]) -> ApiFailure {
    ApiFailure::screener_not_ready(
        ApiErrorReason::RefetchStarted,
        format!("수정 이력 확인이 필요한 종목({})을 감지해 확정 이력 업데이트를 자동으로 시작했습니다. 끝나면 다시 실행하세요", sample_codes(codes)),
    )
}

fn refetch_in_progress(done: u32, total: u32) -> ApiFailure {
    let message = if total > 0 {
        format!("수정 이력을 확인하는 업데이트가 진행 중입니다({done}/{total}종목). 끝나면 다시 실행하세요")
    } else {
        "수정 이력을 확인하는 업데이트가 진행 중입니다. 끝나면 다시 실행하세요".to_owned()
    };
    ApiFailure::screener_not_ready(ApiErrorReason::RefetchInProgress, message)
}

fn refetch_required(codes: &[StockCode], block: AutoRefetchBlock) -> ApiFailure {
    let sample = sample_codes(codes);
    match block {
        AutoRefetchBlock::PublicListener => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            format!("기준가와 확정 이력의 차이가 커 수정 이력을 확인해야 합니다: {sample}. 공용 서버에서는 자동으로 업데이트하지 않으므로 운영자 업데이트가 끝난 뒤 다시 실행하세요"),
        ),
        AutoRefetchBlock::CopyMode => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            format!("기준가와 확정 이력의 차이가 커 수정 이력을 확인해야 합니다: {sample}. 사본 모드에서는 서버가 자동으로 업데이트하지 않으므로 자료 업데이트가 끝난 뒤 다시 실행하세요"),
        ),
        AutoRefetchBlock::NoKiwoomKey => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            format!("기준가와 확정 이력의 차이가 커 수정 이력을 확인해야 합니다: {sample}. 연결된 키움 키가 없어 자동으로 업데이트하지 못했습니다. 키움 키를 연결한 뒤 업데이트하세요"),
        ),
        AutoRefetchBlock::AuthBlocked => ApiFailure::screener_not_ready_with(
            ApiErrorReason::RefetchRequired,
            format!("키움 인증이 차단되어 수정 이력({sample})을 자동으로 업데이트하지 못했습니다. 시스템 설정에서 키움 연결을 복구한 뒤 업데이트하세요"),
            None,
            true,
        ),
        AutoRefetchBlock::FullRefetchPending => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            "중단된 전체 다시 받기를 마쳐야 실행할 수 있습니다. 위에서 업데이트를 이어서 실행하세요",
        ),
        AutoRefetchBlock::TooManySymbols { count } => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            format!("기준가 차이가 큰 종목이 {count}종목으로 많아 자동 업데이트를 건너뛰었습니다. 위에서 업데이트를 실행하세요"),
        ),
        AutoRefetchBlock::DailyCapReached => ApiFailure::screener_not_ready(
            ApiErrorReason::RefetchRequired,
            format!("수정 이력 자동 업데이트가 오늘 {AUTO_REFETCH_MAX_DAILY_RETRIES}회 연속 실패해 자동 재시도를 멈췄습니다. 위에서 수동으로 업데이트하세요"),
        ),
        AutoRefetchBlock::Cancelled { until } => ApiFailure::screener_not_ready_with(
            ApiErrorReason::RefetchRequired,
            "업데이트를 취소해 잠시 자동 업데이트를 보류했습니다. 필요하면 위에서 지금 업데이트를 누르세요",
            Some(until),
            false,
        ),
        AutoRefetchBlock::Cooldown { until } => ApiFailure::screener_not_ready_with(
            ApiErrorReason::RefetchRequired,
            "최근 자동 업데이트 시도 직후라 잠시 보류했습니다. 잠시 뒤 다시 실행하거나 위에서 지금 업데이트를 누르세요",
            Some(until),
            false,
        ),
        AutoRefetchBlock::GateWait { until } => ApiFailure::screener_not_ready_with(
            ApiErrorReason::RefetchRequired,
            "요청 대기 중이라 수정 이력 자동 업데이트를 보류했습니다. 대기 시각이 지난 뒤 다시 실행하세요",
            Some(until),
            false,
        ),
    }
}

fn update_view(p: &Progress, error: Option<ApiErrorBody>) -> ScreenerUpdate {
    ScreenerUpdate { phase: p.phase, done: p.done, total: p.total, error, full: p.full, origin: p.origin }
}

fn mismatch_view(record: RefetchMismatchRecord) -> RefetchMismatch {
    RefetchMismatch {
        symbol: SymbolCode(record.code.as_str().to_owned()),
        name: record.name,
        observed_day: api::KstDate(record.observed_day),
        base_price: record.base_centi as f64 / 100.0,
        stored_close: record.stored_close_centi as f64 / 100.0,
        attempts: u32::from(record.attempts),
        last_checked_at: api::UnixSeconds(record.last_checked_at),
    }
}

impl From<StoreError> for ApiFailure {
    fn from(e: StoreError) -> Self {
        tracing::error!(error = %e, "조건검색 저장소 오류");
        ApiFailure::new(api::ApiErrorCode::Internal, "조건검색 저장소를 읽거나 쓰지 못했습니다")
    }
}

impl From<StoreError> for BarError {
    fn from(e: StoreError) -> Self {
        BarError::Internal(format!("조건검색 저장소 오류: {e}"))
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/screener/update", post(start_update))
        .route("/api/screener/update/cancel", post(cancel_update))
        .route("/api/screener/status", get(status))
        .route("/api/screener/run", post(run_screen))
        .route("/api/screener/live", post(live_screen))
        .route("/api/screener/history", post(history_screen))
        .route("/api/screener/funnel", post(funnel_of_screen))
        .route("/api/screener/lines", post(day_lines))
        .route("/api/screener/condition-code", post(condition_code::condition_code_from))
}

async fn start_update(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<ScreenerStatus>, ApiFailure> {
    let request: ScreenerUpdateRequest = read_json(body, JSON_LIMIT, "업데이트 본문").await?;
    if st.screener.is_copy_mode() {
        return Err(writer_elsewhere("사본 모드에서는 조건검색 업데이트를 실행할 수 없습니다. 자료는 자동으로 업데이트됩니다"));
    }
    refuse_without_kiwoom_key(&st)?;
    if !st.screener.is_configured() {
        if let Some(error) = st.screener.writer_held_elsewhere() {
            return Err(writer_elsewhere(error.to_string()));
        }
        return Err(st.screener.not_configured());
    }
    st.screener.claim_writer().map_err(|error| writer_elsewhere(error.to_string()))?;
    st.screener.start(request.full);
    Ok(Json(st.screener.status().await?))
}

fn refuse_without_kiwoom_key(st: &AppState) -> Result<(), ApiFailure> {
    if !st.route.kis_listed_without_connected_kiwoom() && !st.route.kiwoom_key_missing() {
        return Ok(());
    }
    let refusal = SourceFailure::new(api::ApiErrorCode::BadRequest, ApiErrorReason::UnsupportedBySource, "조건검색 갱신은 연결된 키움 키가 있어야 합니다. 지금은 연결된 키움 키가 없습니다");
    Err(Lookup::ScreenerUpdate.failure(BarError::Source(refusal), st.clock.now()))
}

async fn cancel_update(State(st): State<Arc<AppState>>) -> Result<Json<ScreenerStatus>, ApiFailure> {
    if st.screener.is_copy_mode() {
        return Err(writer_elsewhere("사본 모드에서는 조건검색 업데이트를 취소할 수 없습니다"));
    }
    if !st.screener.is_configured() {
        return Err(st.screener.not_configured());
    }
    st.screener.cancel();
    Ok(Json(st.screener.status().await?))
}

async fn status(State(st): State<Arc<AppState>>) -> Result<Json<ScreenerStatus>, ApiFailure> {
    if !st.screener.is_configured() {
        return Err(st.screener.not_configured());
    }
    Ok(Json(st.screener.status().await?))
}

async fn run_screen(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<ScreenerResult>, ApiFailure> {
    let screen: Screen = read_json(body, JSON_LIMIT, "조건식 본문").await?;
    let runnable = bound_for_operator(&st, parse_stored_screen(&screen)?).await?;
    Ok(Json(st.screener.run_screen(runnable, screen_keys(&screen), false).await?))
}

async fn bound_for_operator(st: &AppState, runnable: RunnableScreen) -> Result<RunnableScreen, ApiFailure> {
    let sources = operator_indicators(st, runnable.custom_indicator_ids()).await?;
    bound(runnable, sources).await
}

pub(crate) async fn operator_indicators(st: &AppState, ids: BTreeSet<String>) -> Result<IndicatorSources, ApiFailure> {
    let mut owned = BTreeMap::new();
    for id in ids {
        if let Some(found) = get_custom_indicator(&st.db, &id).await? {
            owned.insert(id, found.source);
        }
    }
    Ok(IndicatorSources::Account(owned))
}

async fn bound(runnable: RunnableScreen, sources: IndicatorSources) -> Result<RunnableScreen, ApiFailure> {
    if runnable.custom_indicator_ids().is_empty() {
        return Ok(runnable);
    }
    tokio::task::spawn_blocking(move || runnable.bind(&sources))
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("내 지표 코드를 검사하지 못했습니다: {e}")))?
}

async fn live_screen(
    State(st): State<Arc<AppState>>,
    body: Body,
) -> Response {
    let request: ScreenerLiveRequest = match read_json(body, JSON_LIMIT, "자동 갱신 본문").await {
        Ok(request) => request,
        Err(failure) => return failure.into_response(),
    };
    let parsed = match parse_stored_screen(&request.screen) {
        Ok(runnable) => runnable,
        Err(failure) => return ApiFailure::from(failure).into_response(),
    };
    let runnable = match bound_for_operator(&st, parsed).await {
        Ok(runnable) => runnable,
        Err(failure) => return failure.into_response(),
    };
    match st.screener.live_screen(runnable, screen_keys(&request.screen), request.known, false).await {
        Ok(reply) => Json(reply).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn history_screen(State(st): State<Arc<AppState>>, body: Body) -> Response {
    let request: ScreenerHistoryRequest = match read_json(body, JSON_LIMIT, "과거 실행 본문").await {
        Ok(request) => request,
        Err(failure) => return failure.into_response(),
    };
    let ids = custom_indicator_ids(&request.screen).unwrap_or_default();
    let sources = match operator_indicators(&st, ids).await {
        Ok(sources) => sources,
        Err(failure) => return failure.into_response(),
    };
    match st.screener.run_history_screen(request, sources, OPERATOR_LANE).await {
        Ok(result) => Json(result).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn funnel_of_screen(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<ScreenerFunnel>, HistoryFailure> {
    let request: ScreenerFunnelRequest = read_json(body, JSON_LIMIT, "조건별 종목 수 본문").await?;
    let sources = operator_indicators(&st, custom_indicator_ids(&request.screen)?).await?;
    Ok(Json(st.screener.funnel(&request, sources, OPERATOR_LANE, false).await?))
}

async fn day_lines(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<ScreenerLines>, ApiFailure> {
    let request: ScreenerLinesRequest = read_json(body, JSON_LIMIT, "종가 선 본문").await?;
    Ok(Json(st.screener.day_lines(request).await?))
}

pub enum HistoryFailure {
    Refused(ScreenerHistoryRefused),
    Api(ApiFailure),
}

impl From<ApiFailure> for HistoryFailure {
    fn from(failure: ApiFailure) -> Self {
        HistoryFailure::Api(failure)
    }
}

impl IntoResponse for HistoryFailure {
    fn into_response(self) -> Response {
        match self {
            HistoryFailure::Refused(refused) => (StatusCode::UNPROCESSABLE_ENTITY, Json(refused)).into_response(),
            HistoryFailure::Api(failure) => failure.into_response(),
        }
    }
}

struct HistoryWaiter<'a>(&'a AtomicUsize);

impl Drop for HistoryWaiter<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn history_stopped(stop: Stop, limit: Duration) -> ApiFailure {
    match stop {
        Stop::Cancelled => ApiFailure::new(api::ApiErrorCode::Conflict, "새 과거 실행이 들어와 이전 실행을 멈췄습니다"),
        Stop::TimeLimit => ApiFailure::bad_request(format!("과거 실행 시간 한도 {}초를 넘어 실행을 멈췄습니다. 기간이나 종목 범위를 줄이세요", limit.as_secs_f64())),
    }
}

fn won_to_million(won: i128) -> i64 {
    (won as f64 / 1_000_000.0).round().clamp(i64::MIN as f64, i64::MAX as f64) as i64
}

impl Screener {
    pub fn copy_after_updates(&self, target: PathBuf) {
        let _ = self.copy_path.set(target);
    }

    pub async fn export_copy(self: &Arc<Self>) {
        if self.is_copy_mode() || !self.is_configured() || self.copy_path.get().is_none() {
            return;
        }
        self.ingest_daily_micro_best_effort().await;
        self.export_copy_only().await;
    }

    async fn export_copy_only(self: &Arc<Self>) {
        let Some(target) = self.copy_path.get().cloned() else { return };
        let _guard = self.export_lock.lock().await;
        match self.with_store(move |store| store.export_copy(&target)).await {
            Ok(()) => tracing::info!("조건검색 저장소의 읽기 전용 사본을 만들었습니다"),
            Err(e) => tracing::warn!(error = %e, "조건검색 저장소의 읽기 전용 사본을 만들지 못했습니다"),
        }
    }

    pub fn reopen_copy(&self, path: &std::path::Path) -> Result<(), StoreError> {
        self.store.reopen_read_only(path)
    }

    pub async fn run_history_screen(
        &self,
        request: ScreenerHistoryRequest,
        sources: IndicatorSources,
        owner: &str,
    ) -> Result<ScreenerHistoryResult, HistoryFailure> {
        let from = request.from.0;
        let to = request.to.0;
        history::validate_range(from, to).map_err(ApiFailure::from)?;
        let limit = history::resolve_limit(request.limit).map_err(ApiFailure::from)?;
        let runnable = parse_stored_screen(&request.screen).map_err(ApiFailure::from)?;
        let refused = history::refused_for_history(&request.screen);
        if !refused.is_empty() {
            return Err(HistoryFailure::Refused(ScreenerHistoryRefused {
                error: ApiErrorBody {
                    code: api::ApiErrorCode::BadRequest,
                    message: "과거 날짜에는 실행할 수 없는 조건이 있습니다".to_owned(),
                    reason: Some(ApiErrorReason::Unsupported),
                    retry_at: None,
                    manual_action_required: false,
                    link_closure: api::LinkClosure::NotClosed,
                },
                refused,
            }));
        }
        let runnable = self.tuned(bound(runnable, sources).await?);
        let time_limit = if runnable.custom_indicator_ids().is_empty() {
            runnable.tuning.history_limit
        } else {
            runnable.tuning.history_limit.min(runnable.tuning.limit)
        };
        let edition = self.current_edition().await?;
        self.history_waiters
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |waiting| {
                (waiting < history::MAX_HISTORY_WAITERS).then_some(waiting + 1)
            })
            .map_err(|_| ApiFailure::rate_limited("과거 실행 대기 요청이 너무 많습니다. 잠시 뒤 다시 시도하세요"))?;
        let waiter_guard = HistoryWaiter(&self.history_waiters);
        let deadline_at = tokio::time::Instant::now() + time_limit;
        let deadline = deadline_at.into_std();
        let ticket = self.history_lanes.enter(owner);
        let _turn = tokio::time::timeout_at(deadline_at, ticket.wait_turn())
            .await
            .map_err(|_| history_stopped(Stop::TimeLimit, time_limit))?;
        if ticket.is_cancelled() {
            return Err(history_stopped(Stop::Cancelled, time_limit).into());
        }
        let _permit = tokio::time::timeout_at(deadline_at, self.history_permits.acquire())
            .await
            .map_err(|_| history_stopped(Stop::TimeLimit, time_limit))?
            .map_err(|_| ApiFailure::new(api::ApiErrorCode::Internal, "과거 실행 자리를 얻지 못했습니다"))?;
        drop(waiter_guard);
        if ticket.is_cancelled() {
            return Err(history_stopped(Stop::Cancelled, time_limit).into());
        }
        let flag = ticket.cancel_flag().clone();
        let sort = request.sort;
        let outcome = tokio::task::spawn_blocking(move || {
            history::run_history(&edition, &runnable, from, to, sort, limit, &flag, Some(deadline))
        })
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("과거 실행 작업이 끝나지 못했습니다: {e}")))?;
        match outcome {
            Ok(result) => Ok(result),
            Err(history::HistoryRunError::Stopped(stop)) => Err(history_stopped(stop, time_limit).into()),
            Err(history::HistoryRunError::Store(err)) => Err(ApiFailure::from(err).into()),
            Err(history::HistoryRunError::Unbound) => Err(ApiFailure::new(api::ApiErrorCode::Internal, "내 지표 조건을 읽지 않은 채 과거 실행을 시작했습니다").into()),
        }
    }

    pub async fn run_shared(self: &Arc<Self>, screen: &Screen) -> Result<ScreenerResult, ApiFailure> {
        self.run_shared_with(screen, IndicatorSources::SignedOut).await
    }

    pub async fn run_shared_with(self: &Arc<Self>, screen: &Screen, sources: IndicatorSources) -> Result<ScreenerResult, ApiFailure> {
        let runnable = bound(parse_stored_screen(screen)?, sources).await?;
        self.run_screen(runnable, screen_keys(screen), true).await
    }

    pub async fn live_shared(self: &Arc<Self>, request: &ScreenerLiveRequest) -> Result<ScreenerLive, ApiFailure> {
        self.live_shared_with(request, IndicatorSources::SignedOut).await
    }

    pub async fn live_shared_with(self: &Arc<Self>, request: &ScreenerLiveRequest, sources: IndicatorSources) -> Result<ScreenerLive, ApiFailure> {
        let runnable = bound(parse_stored_screen(&request.screen)?, sources).await?;
        match self.live_screen(runnable, screen_keys(&request.screen), request.known.clone(), true).await {
            Ok(reply) => Ok(reply),
            Err(LiveFailure::Api(failure)) => Err(failure),
        }
    }

    pub async fn shared_status(&self) -> Result<ScreenerStatus, ApiFailure> {
        if !self.is_configured() {
            return Err(self.not_configured());
        }
        Ok(self.status_for(true).await?)
    }
}

pub fn custom_indicator_ids(screen: &Screen) -> Result<BTreeSet<String>, ApiFailure> {
    Ok(parse_stored_screen(screen)?.custom_indicator_ids())
}

impl From<Invalid> for ApiFailure {
    fn from(invalid: Invalid) -> Self {
        ApiFailure::bad_request(invalid.to_string())
    }
}

#[cfg(test)]
mod refetch_message_tests {
    use std::collections::BTreeMap;
    use std::num::NonZeroU64;

    use domain::{Ohlcv, Price, Venue, Volume};

    use super::*;
    use crate::api::{Broker, Market};
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::wire::MillionWon;
    use crate::market_source::ScreenerListing;
    use crate::screener::store::{DayBar, RefetchRequest, Write};
    use crate::screener::summary::CollectionId;

    #[test]
    fn waiting_blocks_do_not_name_the_brokerage() {
        let until = KstTime::from_unix(1_794_182_400);
        for block in [AutoRefetchBlock::GateWait { until }, AutoRefetchBlock::Cancelled { until }, AutoRefetchBlock::Cooldown { until }] {
            let failure = refetch_required(&[], block);
            for name in ["키움", "한투"] {
                assert!(!failure.message().contains(name), "{}", failure.message());
            }
        }
    }

    #[tokio::test]
    async fn judge_handles_pending_refetch_when_generation_bumped_before_run_starts() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let code = StockCode::parse("300001").unwrap();
        let d1 = KstDate::new(2026, 11, 6).unwrap();
        let today = KstDate::new(2026, 11, 9).unwrap();
        let now = KstTime::from_kst_civil(today, TimeOfDay::hms(12, 0, 0).unwrap());

        let store = Store::open(&db).unwrap();
        let price = Price::from_centi(10_000).unwrap();
        let bar = DayBar { day: d1, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) };
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(d1), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) }]).unwrap();
        store.extend_calendar(&[d1]).unwrap();
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.set_last_day(d1).unwrap();

        let clock = Clock::frozen(now);
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("이 시험은 키움을 부르지 않는다")));
        let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::keyless(None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let bars = Arc::new(BarService::new(rest.clone(), symbols.clone(), clock.clone()));
        let screener = Arc::new(Screener::new(store, rest, bars, symbols, clock));

        let generation = screener.store.generation();
        let edition = screener.memory.edition_for(&screener.store, generation).await.unwrap();
        let basis = CollectionBasis { generation, update_epoch: screener.next_run.load(Ordering::SeqCst) };

        let wrote = screener.store.require_refetch(&[RefetchRequest { code, observed_day: Some(today), base_centi: Some(5_000) }], Some(generation)).unwrap();
        assert!(wrote);

        let screen = parse_screen(&Screen { id: "S1".into(), name: "전체".into(), markets: vec![], exclude: vec![], conditions: vec![], minute_bars: api::MinuteBarMode::default(), or_with_previous: vec![] }).unwrap();
        let batch = Arc::new(SummaryBatch {
            id: CollectionId::next(),
            basis,
            target: today,
            broker: Broker::Kiwoom,
            venue: Venue::Combined,
            started_at: now,
            completed_at: now,
            stocks: BTreeMap::new(),
        });
        let calendar = Arc::new(Calendar { fetched_at: now, days: vec![d1, today], source: CalendarSource::Broker });

        let err = screener
            .judge(Judging { screen, edition, batch, calendar, need_day: Some(d1), now, basis, from_shared_data_only: false, minute: None, micro_live: None })
            .await
            .unwrap_err();
        let reason = err.into_body().reason;
        assert!(
            matches!(reason, Some(ApiErrorReason::RefetchStarted | ApiErrorReason::RefetchInProgress)),
            "expected RefetchStarted or RefetchInProgress, got {reason:?}",
        );
        screener.cancel();
    }

    fn ready_screener_for_history() -> (tempfile::TempDir, Arc<Screener>, KstDate) {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let code = StockCode::parse("300001").unwrap();
        let d1 = KstDate::new(2026, 11, 6).unwrap();
        let now = KstTime::from_kst_civil(d1, TimeOfDay::hms(16, 0, 0).unwrap());

        let store = Store::open(&db).unwrap();
        let price = Price::from_centi(10_000).unwrap();
        let bar = DayBar {
            day: d1,
            ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(),
            traded: MillionWon(10),
        };
        store
            .replace_listing(&[ScreenerListing {
                code,
                name: "가상".into(),
                listed_on: Some(d1),
                excludable_as: vec![],
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            }])
            .unwrap();
        store.extend_calendar(&[d1]).unwrap();
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.set_last_day(d1).unwrap();

        let clock = Clock::frozen(now);
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| panic!("이 시험은 키움을 부르지 않는다")));
        let rest = KiwoomRest::new(Arc::new(transport), KiwoomAuth::keyless(None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let bars = Arc::new(BarService::new(rest.clone(), symbols.clone(), clock.clone()));
        let screener = Arc::new(Screener::new(store, rest, bars, symbols, clock));
        (dir, screener, d1)
    }

    fn empty_history_request(d: KstDate) -> ScreenerHistoryRequest {
        ScreenerHistoryRequest {
            screen: Screen {
                id: "H1".into(),
                name: "대기열시험".into(),
                markets: vec![],
                exclude: vec![],
                conditions: vec![],
                minute_bars: api::MinuteBarMode::default(),
                or_with_previous: vec![],
            },
            from: api::KstDate(d),
            to: api::KstDate(d),
            sort: api::ScreenerHistorySort::DayDesc,
            limit: None,
        }
    }

    #[tokio::test]
    async fn run_history_screen_rejects_with_429_when_waiter_cap_is_reached() {
        let (_dir, screener, d1) = ready_screener_for_history();
        screener.history_waiters.store(history::MAX_HISTORY_WAITERS, Ordering::SeqCst);

        let err = screener
            .run_history_screen(empty_history_request(d1), IndicatorSources::SignedOut, "cap-test")
            .await
            .expect_err("대기열 상한 초과 시 429를 돌려준다");
        let HistoryFailure::Api(failure) = err else {
            panic!("ApiFailure가 나와야 합니다");
        };
        let (status, body) = failure.into_status_and_body();
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(body.code, api::ApiErrorCode::RateLimited);
        assert_eq!(body.reason, Some(ApiErrorReason::RateLimited));
        assert_eq!(screener.history_waiters.load(Ordering::SeqCst), history::MAX_HISTORY_WAITERS);
    }

    #[tokio::test]
    async fn run_history_screen_times_out_when_permits_stay_full_and_releases_waiter_count() {
        let (_dir, screener, d1) = ready_screener_for_history();
        let _ = screener.current_edition().await.unwrap();
        let _held = screener
            .history_permits
            .acquire_many(history::MAX_HISTORY_CONCURRENCY as u32)
            .await
            .unwrap();

        tokio::time::pause();
        let err = screener
            .run_history_screen(empty_history_request(d1), IndicatorSources::SignedOut, "timeout-test")
            .await
            .expect_err("허가를 시간 한도 안에 얻지 못하면 시간 초과로 실패한다");
        let HistoryFailure::Api(failure) = err else {
            panic!("ApiFailure가 나와야 합니다");
        };
        let (status, body) = failure.into_status_and_body();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body.code, api::ApiErrorCode::BadRequest);
        assert!(body.message.contains("시간 한도"), "{}", body.message);
        assert_eq!(screener.history_waiters.load(Ordering::SeqCst), 0);
    }
}
