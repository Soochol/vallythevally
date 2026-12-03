use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use domain::{KstDate, KstTime};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::clock::Clock;
use crate::http::AppState;
use crate::market::hub::HubHandle;
pub use crate::market_overview::observation_day as whale_observation_day;
use crate::shared_data::{
    CollectorPathsSlot, KeyedWhaleRecord, WHALE_RETENTION_DAYS, WhaleDayPoll, WhaleDayTailer, WhaleLogRecord, WhaleLogWriter, local_whale_log_path, prune_old_whale_files, read_whale_log_file,
    whales_day_dir,
};

pub const WHALE_POLL_INTERVAL: Duration = Duration::from_millis(250);
pub const COLLECTOR_STALE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_LOCAL_PENDING: usize = 65_536;

#[derive(Clone)]
pub struct WhaleSink {
    local_tx: mpsc::UnboundedSender<(KstDate, WhaleLogRecord)>,
    reset_tx: mpsc::UnboundedSender<KstDate>,
}

impl WhaleSink {
    pub fn record_local(&self, day: KstDate, record: WhaleLogRecord) {
        let _ = self.local_tx.send((day, record));
    }

    pub fn notify_rollover(&self, day: KstDate) {
        let _ = self.reset_tx.send(day);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct InitialWhaleRestore {
    pub local: Vec<WhaleLogRecord>,
    pub collector: Vec<KeyedWhaleRecord>,
    pub collector_active: bool,
}

pub enum CollectorPollOutcome {
    Idle,
    Batch(WhaleDayPoll),
    Demoted,
}

pub struct WhaleSourceState {
    shared_dir: Option<PathBuf>,
    local_dir: PathBuf,
    active_day: KstDate,
    collector_active: bool,
    last_collector_progress: Option<KstTime>,
    stale_timeout: Duration,
    tailer: Option<WhaleDayTailer>,
    local_writer: Option<(KstDate, WhaleLogWriter)>,
    local_pruned_day: Option<KstDate>,
}

impl WhaleSourceState {
    pub fn new(shared_dir: Option<PathBuf>, local_dir: PathBuf, active_day: KstDate) -> WhaleSourceState {
        Self::with_stale_timeout(shared_dir, local_dir, active_day, COLLECTOR_STALE_TIMEOUT)
    }

    pub fn with_stale_timeout(shared_dir: Option<PathBuf>, local_dir: PathBuf, active_day: KstDate, stale_timeout: Duration) -> WhaleSourceState {
        let tailer = shared_dir.as_ref().map(|dir| WhaleDayTailer::new(whales_day_dir(dir, &active_day.yyyymmdd())));
        WhaleSourceState {
            shared_dir,
            local_dir,
            active_day,
            collector_active: false,
            last_collector_progress: None,
            stale_timeout,
            tailer,
            local_writer: None,
            local_pruned_day: None,
        }
    }

    pub fn active_day(&self) -> KstDate {
        self.active_day
    }

    pub fn is_collector_active(&self) -> bool {
        self.collector_active
    }

    pub fn initial_restore(&mut self, now: KstTime) -> InitialWhaleRestore {
        self.prune_local_if_needed(self.active_day);
        let path = local_whale_log_path(&self.local_dir, &self.active_day.yyyymmdd());
        let local = match read_whale_log_file(&path) {
            Ok(records) => records,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "로컬 고래 로그를 읽지 못했습니다");
                Vec::new()
            }
        };
        let mut collector = Vec::new();
        let mut collector_active = false;
        if let Some(tailer) = &mut self.tailer {
            let poll = tailer.poll();
            if poll.files_present > 0 {
                collector_active = true;
                self.collector_active = true;
                self.last_collector_progress = Some(now);
                collector = poll.records;
            }
        }
        InitialWhaleRestore { local, collector, collector_active }
    }

    pub fn poll_collector(&mut self, shared_dir_now: Option<&Path>, now: KstTime) -> CollectorPollOutcome {
        match shared_dir_now {
            Some(dir) if self.shared_dir.as_deref() != Some(dir) => {
                self.shared_dir = Some(dir.to_path_buf());
                self.tailer = Some(WhaleDayTailer::new(whales_day_dir(dir, &self.active_day.yyyymmdd())));
            }
            None if self.shared_dir.is_some() => {
                self.shared_dir = None;
                self.tailer = None;
            }
            _ => {}
        }
        let Some(tailer) = self.tailer.as_mut() else {
            if self.collector_active {
                self.collector_active = false;
                self.last_collector_progress = None;
                return CollectorPollOutcome::Demoted;
            }
            return CollectorPollOutcome::Idle;
        };
        let poll = tailer.poll();
        if poll.files_present == 0 {
            if self.collector_active {
                self.collector_active = false;
                self.last_collector_progress = None;
                return CollectorPollOutcome::Demoted;
            }
            return CollectorPollOutcome::Idle;
        }
        if poll.advanced || !poll.records.is_empty() {
            let promoted = !self.collector_active;
            self.collector_active = true;
            self.last_collector_progress = Some(now);
            if let Some((_, writer)) = self.local_writer.take() {
                let _ = writer.sync();
            }
            if promoted || !poll.records.is_empty() {
                return CollectorPollOutcome::Batch(poll);
            }
            return CollectorPollOutcome::Idle;
        }
        if self.collector_active
            && self
                .last_collector_progress
                .is_some_and(|last| now.unix().saturating_sub(last.unix()) >= self.stale_timeout.as_secs() as i64)
        {
            self.collector_active = false;
            return CollectorPollOutcome::Demoted;
        }
        CollectorPollOutcome::Idle
    }

    pub fn append_local(&mut self, entries: Vec<(KstDate, WhaleLogRecord)>) {
        if self.collector_active || entries.is_empty() {
            return;
        }
        let mut by_day: BTreeMap<KstDate, Vec<WhaleLogRecord>> = BTreeMap::new();
        for (day, record) in entries {
            if day == self.active_day {
                by_day.entry(day).or_default().push(record);
            }
        }
        for (day, mut batch) in by_day {
            self.prune_local_if_needed(day);
            let result = self.local_writer_for(day).and_then(|writer| writer.append_next_batch(&mut batch));
            if let Err(error) = result {
                tracing::warn!(%error, day = %day.yyyymmdd(), "로컬 고래 로그를 쓰지 못했습니다");
                self.local_writer = None;
            }
        }
    }

    pub fn rollover(&mut self, new_day: KstDate, shared_dir_now: Option<&Path>) -> bool {
        if self.active_day == new_day {
            return false;
        }
        self.active_day = new_day;
        self.collector_active = false;
        self.last_collector_progress = None;
        if let Some((_, writer)) = self.local_writer.take() {
            let _ = writer.sync();
        }
        if let Some(dir) = shared_dir_now {
            self.shared_dir = Some(dir.to_path_buf());
        }
        let day_str = new_day.yyyymmdd();
        self.tailer = self.shared_dir.as_ref().map(|dir| WhaleDayTailer::new(whales_day_dir(dir, &day_str)));
        self.prune_local_if_needed(new_day);
        true
    }

    pub fn finish(&mut self) {
        if let Some((_, writer)) = self.local_writer.take() {
            let _ = writer.sync();
        }
    }

    fn local_writer_for(&mut self, day: KstDate) -> std::io::Result<&mut WhaleLogWriter> {
        if self.local_writer.as_ref().is_none_or(|(open_day, _)| *open_day != day) {
            if let Some((_, prev)) = self.local_writer.take() {
                let _ = prev.sync();
            }
            let path = local_whale_log_path(&self.local_dir, &day.yyyymmdd());
            let writer = WhaleLogWriter::open(&path)?;
            self.local_writer = Some((day, writer));
        }
        Ok(&mut self.local_writer.as_mut().expect("opened local writer").1)
    }

    fn prune_local_if_needed(&mut self, day: KstDate) {
        if self.local_pruned_day == Some(day) {
            return;
        }
        if let Ok(date_u32) = day.yyyymmdd().parse::<u32>()
            && let Err(error) = prune_old_whale_files(&self.local_dir, date_u32, WHALE_RETENTION_DAYS)
        {
            tracing::warn!(%error, day = %day.yyyymmdd(), "오래된 로컬 고래 로그를 정리하지 못했습니다");
        }
        self.local_pruned_day = Some(day);
    }
}

pub struct WhaleSourceHandle {
    task: JoinHandle<()>,
}

impl WhaleSourceHandle {
    pub fn into_task(self) -> JoinHandle<()> {
        self.task
    }

    pub async fn finish(self) {
        let _ = self.task.await;
    }
}

pub async fn start(state: Arc<AppState>, local_dir: PathBuf) {
    let handle = start_with_parts(
        state.collector_paths.clone(),
        local_dir,
        state.clock.clone(),
        state.hub.clone(),
        state.subscribe_shutdown(),
        WHALE_POLL_INTERVAL,
    )
    .await;
    state.register_shutdown_task(handle.into_task());
}

pub async fn start_with_parts(
    collector_paths: Arc<CollectorPathsSlot>,
    local_dir: PathBuf,
    clock: Clock,
    hub: HubHandle,
    shutdown: watch::Receiver<bool>,
    poll_interval: Duration,
) -> WhaleSourceHandle {
    start_with_options(collector_paths, local_dir, clock, hub, shutdown, poll_interval, COLLECTOR_STALE_TIMEOUT).await
}

pub async fn start_with_options(
    collector_paths: Arc<CollectorPathsSlot>,
    local_dir: PathBuf,
    clock: Clock,
    hub: HubHandle,
    shutdown: watch::Receiver<bool>,
    poll_interval: Duration,
    stale_timeout: Duration,
) -> WhaleSourceHandle {
    let (local_tx, local_rx) = mpsc::unbounded_channel();
    let (reset_tx, reset_rx) = mpsc::unbounded_channel();
    hub.install_whale_sink(WhaleSink { local_tx, reset_tx });

    let now = clock.now();
    let initial_day = whale_observation_day(now);
    let shared_dir = collector_paths.shared_dir().map(Path::to_path_buf);
    let collector_configured = shared_dir.is_some();
    let mut source_state = WhaleSourceState::with_stale_timeout(shared_dir, local_dir, initial_day, stale_timeout);
    let (source_state, restored) = match tokio::task::spawn_blocking(move || {
        let restored = source_state.initial_restore(now);
        (source_state, restored)
    })
    .await
    {
        Ok(pair) => pair,
        Err(error) => {
            tracing::error!(%error, "고래 로그 초기 복원 작업이 멈췄습니다");
            return WhaleSourceHandle { task: tokio::spawn(async {}) };
        }
    };

    if restored.collector_active {
        tracing::info!(
            day = %initial_day.yyyymmdd(),
            collector = restored.collector.len(),
            local = restored.local.len(),
            "공용 고래 로그를 복원했습니다"
        );
    } else if !restored.local.is_empty() {
        tracing::info!(day = %initial_day.yyyymmdd(), count = restored.local.len(), "로컬 고래 로그를 복원했습니다");
    }
    hub.restore_whales(initial_day, restored.local, restored.collector, restored.collector_active, collector_configured);
    let _ = hub.ping().await;

    let task = tokio::spawn(run_loop(WhaleLoopParts {
        source_state,
        collector_paths,
        clock,
        hub,
        local_rx,
        reset_rx,
        shutdown,
        poll_interval,
        collector_configured,
    }));
    WhaleSourceHandle { task }
}

struct WhaleLoopParts {
    source_state: WhaleSourceState,
    collector_paths: Arc<CollectorPathsSlot>,
    clock: Clock,
    hub: HubHandle,
    local_rx: mpsc::UnboundedReceiver<(KstDate, WhaleLogRecord)>,
    reset_rx: mpsc::UnboundedReceiver<KstDate>,
    shutdown: watch::Receiver<bool>,
    poll_interval: Duration,
    collector_configured: bool,
}

async fn run_loop(parts: WhaleLoopParts) {
    let WhaleLoopParts {
        source_state,
        collector_paths,
        clock,
        hub,
        mut local_rx,
        mut reset_rx,
        mut shutdown,
        poll_interval,
        mut collector_configured,
    } = parts;
    let mut active_day = source_state.active_day();
    let mut collector_active = source_state.is_collector_active();
    let mut state_slot = Some(source_state);
    let mut pending_local: Vec<(KstDate, WhaleLogRecord)> = Vec::new();
    let mut tick = tokio::time::interval(poll_interval);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await;

    loop {
        tokio::select! {
            received = local_rx.recv() => match received {
                Some(entry) => {
                    if pending_local.len() < MAX_LOCAL_PENDING {
                        pending_local.push(entry);
                    }
                }
                None => break,
            },
            reset_day = reset_rx.recv() => match reset_day {
                Some(day) => {
                    if day == active_day {
                        continue;
                    }
                    pending_local.retain(|(entry_day, _)| *entry_day >= day);
                    let shared_dir = collector_paths.shared_dir().map(Path::to_path_buf);
                    if let Some(state) = state_slot.take() {
                        match tokio::task::spawn_blocking(move || {
                            let mut state = state;
                            state.rollover(day, shared_dir.as_deref());
                            state
                        })
                        .await
                        {
                            Ok(state) => {
                                active_day = state.active_day();
                                collector_active = state.is_collector_active();
                                state_slot = Some(state);
                            }
                            Err(error) => {
                                tracing::error!(%error, "고래 로그 롤오버 작업이 멈췄습니다");
                                break;
                            }
                        }
                    }
                }
                None => break,
            },
            _ = tick.tick() => {
                while let Ok(entry) = local_rx.try_recv() {
                    if pending_local.len() < MAX_LOCAL_PENDING {
                        pending_local.push(entry);
                    }
                }
                let now = clock.now();
                let now_day = whale_observation_day(now);
                let shared_dir = collector_paths.shared_dir().map(Path::to_path_buf);
                let configured_now = shared_dir.is_some();
                if now_day == active_day && pending_local.is_empty() && !configured_now && !collector_active {
                    if collector_configured != configured_now {
                        collector_configured = configured_now;
                        hub.set_collector_whales_state(active_day, false, false);
                    }
                    continue;
                }
                let to_write = std::mem::take(&mut pending_local);
                let Some(state) = state_slot.take() else {
                    break;
                };
                let step = tokio::task::spawn_blocking(move || {
                    let mut state = state;
                    let rolled_over = state.rollover(now_day, shared_dir.as_deref());
                    if !rolled_over {
                        state.append_local(to_write);
                    }
                    let outcome = state.poll_collector(shared_dir.as_deref(), now);
                    (state, rolled_over, outcome)
                })
                .await;
                match step {
                    Ok((state, rolled_over, outcome)) => {
                        active_day = state.active_day();
                        collector_active = state.is_collector_active();
                        state_slot = Some(state);
                        if rolled_over {
                            hub.rollover_whales(active_day);
                        }
                        match outcome {
                            CollectorPollOutcome::Batch(poll) => {
                                collector_configured = configured_now;
                                hub.apply_collector_whales(active_day, poll.records, poll.files_present > 0, configured_now);
                            }
                            CollectorPollOutcome::Demoted => {
                                collector_configured = configured_now;
                                hub.set_collector_whales_state(active_day, false, configured_now);
                            }
                            CollectorPollOutcome::Idle => {
                                if collector_configured != configured_now {
                                    collector_configured = configured_now;
                                    hub.set_collector_whales_state(active_day, collector_active, configured_now);
                                }
                            }
                        }
                    }
                    Err(error) => {
                        tracing::error!(%error, "고래 로그 폴링 작업이 멈췄습니다");
                        break;
                    }
                }
            },
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    break;
                }
            }
        }
    }

    while let Ok(entry) = local_rx.try_recv() {
        if pending_local.len() < MAX_LOCAL_PENDING {
            pending_local.push(entry);
        }
    }
    if let Some(state) = state_slot.take() {
        let _ = tokio::task::spawn_blocking(move || {
            let mut state = state;
            state.append_local(pending_local);
            state.finish();
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Arc;

    use domain::{Market, Price, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Volume};
    use tokio::sync::{mpsc, watch};

    use super::*;
    use crate::api::{ServerMessage, WhaleSide};
    use crate::bars::BarService;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::kiwoom::transport::TransportError;
    use crate::market::hub::MarketHub;
    use crate::market::outbox::{Outbox, WHALE_PENDING_CAPACITY};
    use crate::market_source::stream::{Exchange, RealTick, StreamEvent, TradeSide};
    use crate::shared_data::{CollectorPaths, WhaleLogSide, WhaleLogVenue, whale_log_path};
    use crate::symbols::{Directory, SymbolDirectory};

    fn kst(year: i32, month: u8, day: u8, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(year, month, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
    }

    fn log_record(seq: u64, at_ms: i64, sec: u32, symbol: &str, side: WhaleLogSide, price_won: i64, qty: u64) -> WhaleLogRecord {
        WhaleLogRecord {
            seq,
            at_ms,
            sec,
            symbol: symbol.to_owned(),
            side,
            price_won,
            qty,
            amount_won: price_won * qty as i64,
            venue: WhaleLogVenue::Krx,
        }
    }

    fn spawn_test_hub_with_symbols(clock: Clock, symbols: Arc<SymbolDirectory>) -> (HubHandle, mpsc::Sender<StreamEvent>) {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| Err(TransportError::refused())));
        let rest = KiwoomRest::new(Arc::new(fake), KiwoomAuth::keyless(None), clock.clone());
        let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
        let (stream, _desired) = KiwoomStream::detached();
        let (event_tx, event_rx) = mpsc::channel(64);
        let hub = MarketHub::spawn(bars, Arc::new(stream), event_rx, clock);
        (hub, event_tx)
    }

    fn spawn_test_hub(clock: Clock) -> (HubHandle, mpsc::Sender<StreamEvent>) {
        spawn_test_hub_with_symbols(clock, Arc::new(SymbolDirectory::default()))
    }

    fn stock_tick(code: &str, h: u32, m: u32, s: u32, price_won: u64, qty: u64, side: Option<TradeSide>) -> RealTick {
        RealTick {
            symbol: Symbol::Stock(StockCode::parse(code).unwrap()),
            hhmmss: TimeOfDay::hms(h, m, s).unwrap(),
            price: Price::from_centi(price_won * 100).unwrap(),
            qty: Volume(qty),
            exchange: Some(Exchange::Krx),
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side,
        }
    }

    fn next_whale_snapshot(outbox: &Outbox) -> Option<(Vec<crate::api::WhaleEvent>, Vec<crate::api::WhaleStockSummary>, u32)> {
        let mut last = None;
        for msg in outbox.take(false).messages {
            if let ServerMessage::WhaleSnapshot { events, summaries, watched_count } = msg {
                last = Some((events, summaries, watched_count));
            }
        }
        last
    }

    #[test]
    fn observation_day_keeps_previous_day_before_0745_and_switches_at_0745() {
        assert_eq!(whale_observation_day(kst(2026, 12, 3, 0, 0, 0)), KstDate::new(2026, 12, 2).unwrap());
        assert_eq!(whale_observation_day(kst(2026, 12, 3, 7, 44, 59)), KstDate::new(2026, 12, 2).unwrap());
        assert_eq!(whale_observation_day(kst(2026, 12, 3, 7, 45, 0)), KstDate::new(2026, 12, 3).unwrap());
        assert_eq!(whale_observation_day(kst(2026, 12, 3, 15, 30, 0)), KstDate::new(2026, 12, 3).unwrap());
    }

    #[tokio::test]
    async fn restores_multi_key_collector_logs_on_start_and_tails_incrementally_with_handover_dedup() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let start_time = kst(2026, 12, 3, 9, 5, 0);
        let day_str = "20261203";

        let mut w1 = WhaleLogWriter::open(&whale_log_path(&shared_dir, day_str, "k1")).unwrap();
        let mut w2 = WhaleLogWriter::open(&whale_log_path(&shared_dir, day_str, "k2")).unwrap();
        w1.append_one(&log_record(1, kst(2026, 12, 3, 9, 1, 0).unix() * 1_000, 32_460, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
        w2.append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 30).unix() * 1_000, 32_430, "000660", WhaleLogSide::Sell, 200_000, 200)).unwrap();

        let clock = Clock::frozen(start_time);
        let (hub, _event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir.clone()));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;

        let (events, summaries, _) = next_whale_snapshot(&outbox).expect("initial WhaleSnapshot");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].symbol.0, "005930");
        assert_eq!(events[1].symbol.0, "000660");
        assert_eq!(summaries.len(), 2);

        w1.append_one(&log_record(2, kst(2026, 12, 3, 9, 5, 1).unix() * 1_000, 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
        w2.append_one(&log_record(2, kst(2026, 12, 3, 9, 5, 2).unix() * 1_000, 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();

        let mut received_ticks = Vec::new();
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            for msg in outbox.take(false).messages {
                if let ServerMessage::WhaleTick { event, .. } = msg {
                    received_ticks.push(event);
                }
            }
            if !received_ticks.is_empty() {
                break;
            }
        }
        assert_eq!(received_ticks.len(), 1);
        assert_eq!(received_ticks[0].symbol.0, "035420");
        assert_eq!(received_ticks[0].side, WhaleSide::Buy);

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    #[tokio::test]
    async fn local_fallback_persists_signed_trades_restores_after_restart_and_promotes_to_collector() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let t0 = kst(2026, 12, 3, 9, 10, 0);
        let clock = Clock::frozen(t0);

        {
            let (hub, event_tx) = spawn_test_hub(clock.clone());
            let paths = Arc::new(CollectorPathsSlot::new());
            let (stop_tx, stop_rx) = watch::channel(false);
            let handle = start_with_parts(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

            event_tx.send(StreamEvent::Tick { tick: stock_tick("005930", 9, 10, 0, 75_000, 1_000, None), received_at: t0 }).await.unwrap();
            event_tx.send(StreamEvent::Tick { tick: stock_tick("005930", 9, 10, 0, 75_000, 1_000, Some(TradeSide::Buy)), received_at: t0 }).await.unwrap();
            hub.ping().await;

            let _ = stop_tx.send(true);
            handle.finish().await;
        }

        let local_path = local_whale_log_path(&local_dir, "20261203");
        let persisted = read_whale_log_file(&local_path).unwrap();
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].symbol, "005930");
        assert_eq!(persisted[0].amount_won, 75_000_000);

        let (hub2, _event_tx2) = spawn_test_hub(clock.clone());
        let paths2 = Arc::new(CollectorPathsSlot::new());
        paths2.configure(CollectorPaths::shared_only(shared_dir.clone()));
        let (stop_tx2, stop_rx2) = watch::channel(false);
        let handle2 = start_with_parts(paths2, local_dir.clone(), clock.clone(), hub2.clone(), stop_rx2, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub2.connect(outbox.clone());
        hub2.subscribe_whales(conn);
        hub2.ping().await;
        let (events, summaries, _) = next_whale_snapshot(&outbox).expect("restored local snapshot");
        assert_eq!(events.len(), 1);
        assert_eq!(summaries.len(), 1);

        let mut collector_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
        collector_writer
            .append_batch(&[
                log_record(1, t0.unix() * 1_000, 33_000, "005930", WhaleLogSide::Buy, 75_000, 1_000),
                log_record(2, t0.unix() * 1_000 + 500, 33_001, "000660", WhaleLogSide::Sell, 200_000, 200),
            ])
            .unwrap();

        let mut promoted_snapshot = None;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub2.ping().await;
            if let Some(snap) = next_whale_snapshot(&outbox) {
                promoted_snapshot = Some(snap);
                break;
            }
        }
        let (promoted_events, promoted_summaries, _) = promoted_snapshot.expect("promoted collector snapshot");
        assert_eq!(promoted_events.len(), 2);
        let samsung = promoted_summaries.iter().find(|s| s.symbol.0 == "005930").unwrap();
        assert_eq!(samsung.buy_count, 1);
        assert_eq!(samsung.buy_won, 75_000_000);

        let _ = stop_tx2.send(true);
        handle2.finish().await;
    }

    #[tokio::test]
    async fn restart_after_midday_promotion_merges_pre_promotion_local_and_collector_logs() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let day = "20261203";

        let mut local_writer = WhaleLogWriter::open(&local_whale_log_path(&local_dir, day)).unwrap();
        local_writer
            .append_batch(&[
                log_record(1, kst(2026, 12, 3, 9, 5, 0).unix() * 1_000, 32_700, "005930", WhaleLogSide::Buy, 75_000, 1_000),
                log_record(2, kst(2026, 12, 3, 9, 15, 0).unix() * 1_000, 33_300, "000660", WhaleLogSide::Sell, 200_000, 200),
            ])
            .unwrap();
        let mut collector_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, day, "k1")).unwrap();
        collector_writer
            .append_batch(&[
                log_record(1, kst(2026, 12, 3, 9, 15, 1).unix() * 1_000, 33_300, "000660", WhaleLogSide::Sell, 200_000, 200),
                log_record(2, kst(2026, 12, 3, 9, 20, 0).unix() * 1_000, 33_600, "035420", WhaleLogSide::Buy, 250_000, 100),
            ])
            .unwrap();

        let clock = Clock::frozen(kst(2026, 12, 3, 9, 30, 0));
        let (hub, _event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir, clock, hub.clone(), stop_rx, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;

        let (events, summaries, _) = next_whale_snapshot(&outbox).expect("merged restart snapshot");
        assert_eq!(events.len(), 3);
        let symbols: Vec<&str> = events.iter().map(|e| e.symbol.0.as_str()).collect();
        assert_eq!(symbols, vec!["035420", "000660", "005930"]);
        assert_eq!(summaries.len(), 3);
        let hynix = summaries.iter().find(|s| s.symbol.0 == "000660").unwrap();
        assert_eq!(hynix.sell_count, 1);

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    #[tokio::test]
    async fn collector_staleness_and_file_absence_demote_to_local_fallback_and_repromote_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let t0 = kst(2026, 12, 3, 9, 10, 0);
        let k1_path = whale_log_path(&shared_dir, "20261203", "k1");
        let mut w1 = WhaleLogWriter::open(&k1_path).unwrap();
        w1.append_one(&log_record(1, t0.unix() * 1_000, 33_000, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();

        let clock = Clock::frozen(t0);
        let (hub, event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_options(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(15), Duration::from_secs(10)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let _ = outbox.take(false);

        clock.jump(12);
        let mut demoted = false;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            if next_whale_snapshot(&outbox).is_some() {
                demoted = true;
                break;
            }
        }
        assert!(demoted);

        let t1 = clock.now();
        event_tx
            .send(StreamEvent::Tick { tick: stock_tick("000660", 9, 10, 12, 200_000, 200, Some(TradeSide::Sell)), received_at: t1 })
            .await
            .unwrap();
        hub.ping().await;
        let msgs = outbox.take(false).messages;
        assert!(msgs.iter().any(|m| matches!(m, ServerMessage::WhaleTick { event, .. } if event.symbol.0 == "000660")));

        w1.append_one(&log_record(2, t1.unix() * 1_000 + 2_000, 33_014, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
        let mut repromoted = None;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            if let Some(snap) = next_whale_snapshot(&outbox) {
                repromoted = Some(snap);
                break;
            }
        }
        let (events, summaries, _) = repromoted.expect("repromoted snapshot");
        assert_eq!(events.len(), 3);
        assert_eq!(summaries.len(), 3);

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    #[tokio::test]
    async fn double_rollover_and_stale_day_batch_do_not_duplicate_or_pollute_new_day() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let mut day2_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
        day2_writer
            .append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 5).unix() * 1_000, 32_405, "000660", WhaleLogSide::Sell, 200_000, 200))
            .unwrap();

        let clock = Clock::frozen(kst(2026, 12, 3, 7, 44, 59));
        let (hub, _event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(15)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let _ = outbox.take(false);

        clock.jump(1);
        let mut rolled_day2 = None;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            if let Some(snap) = next_whale_snapshot(&outbox)
                && !snap.0.is_empty()
            {
                rolled_day2 = Some(snap);
                break;
            }
        }
        assert_eq!(rolled_day2.expect("tick rollover loaded day2").0.len(), 1);

        hub.daily_reset();
        hub.apply_collector_whales(
            KstDate::new(2026, 12, 2).unwrap(),
            vec![KeyedWhaleRecord {
                key: "k1".to_owned(),
                generation: 0,
                record: log_record(99, kst(2026, 12, 2, 15, 0, 0).unix() * 1_000, 54_000, "005930", WhaleLogSide::Buy, 75_000, 1_000),
            }],
            true,
            true,
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
        hub.ping().await;

        let check_outbox = Outbox::new();
        let check_conn = hub.connect(check_outbox.clone());
        hub.subscribe_whales(check_conn);
        hub.ping().await;
        let (events, summaries, _) = next_whale_snapshot(&check_outbox).expect("day2 snapshot");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].symbol.0, "000660");
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].sell_count, 1);

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    #[tokio::test]
    async fn watched_count_excludes_indices_reports_premarket_collector_and_updates_on_directory_load() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");
        let clock = Clock::frozen(kst(2026, 12, 3, 8, 30, 0));
        let symbols = Arc::new(SymbolDirectory::default());
        let (hub, _event_tx) = spawn_test_hub_with_symbols(clock.clone(), symbols.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir, clock, hub.clone(), stop_rx, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let (_, _, before_count) = next_whale_snapshot(&outbox).expect("initial snapshot");
        assert_eq!(before_count, 0);

        symbols.replace(Directory::build(vec![
            SymbolInfo { symbol: Symbol::Stock(StockCode::parse("005930").unwrap()), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
            SymbolInfo { symbol: Symbol::Stock(StockCode::parse("000660").unwrap()), name: "SK하이닉스".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
        ]));

        let mut after_count = None;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            hub.ping().await;
            if let Some((_, _, count)) = next_whale_snapshot(&outbox) {
                after_count = Some(count);
                break;
            }
        }
        assert_eq!(after_count, Some(2));

        let _ = stop_tx.send(true);
        handle.finish().await;
    }

    #[tokio::test]
    async fn whale_burst_overflows_to_snapshot_without_closing_slow_client_connection() {
        let clock = Clock::frozen(kst(2026, 12, 3, 9, 10, 0));
        let (hub, event_tx) = spawn_test_hub(clock.clone());
        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let _ = outbox.take(false);

        for i in 0..(WHALE_PENDING_CAPACITY + 25) {
            let at = clock.now().plus_secs(i as i64 % 30);
            event_tx
                .send(StreamEvent::Tick {
                    tick: stock_tick("005930", 9, 10, (i % 30) as u32, 75_000, 1_000 + i as u64, Some(TradeSide::Buy)),
                    received_at: at,
                })
                .await
                .unwrap();
        }
        hub.ping().await;
        let batch = outbox.take(false);
        assert!(!batch.closed);
        assert!(batch.messages.iter().any(|m| matches!(m, ServerMessage::WhaleSnapshot { .. })));
    }

    #[tokio::test]
    async fn rolls_over_at_0745_clears_board_broadcasts_empty_snapshot_and_prunes_old_local_files() {
        let tmp = tempfile::tempdir().unwrap();
        let local_dir = tmp.path().join("local");
        fs::create_dir_all(&local_dir).unwrap();
        for day in [20261124, 20261125, 20261126, 20261127, 20261128, 20261129, 20261130, 20261201, 20261202] {
            fs::write(local_whale_log_path(&local_dir, &day.to_string()), b"").unwrap();
        }
        let mut prev_writer = WhaleLogWriter::open(&local_whale_log_path(&local_dir, "20261202")).unwrap();
        prev_writer
            .append_one(&log_record(1, kst(2026, 12, 2, 14, 0, 0).unix() * 1_000, 50_400, "005930", WhaleLogSide::Buy, 75_000, 1_000))
            .unwrap();

        let before_rollover = kst(2026, 12, 3, 7, 44, 59);
        let clock = Clock::frozen(before_rollover);
        let (hub, _event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir.clone(), clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let (events, summaries, _) = next_whale_snapshot(&outbox).expect("pre-0745 snapshot from previous day");
        assert_eq!(events.len(), 1);
        assert_eq!(summaries.len(), 1);

        clock.jump(1);
        let mut cleared_snapshot = None;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            if let Some(snap) = next_whale_snapshot(&outbox) {
                cleared_snapshot = Some(snap);
                break;
            }
        }
        let (after_events, after_summaries, _) = cleared_snapshot.expect("empty snapshot after 07:45 rollover");
        assert!(after_events.is_empty());
        assert!(after_summaries.is_empty());

        let _ = stop_tx.send(true);
        handle.finish().await;

        let mut remaining: Vec<String> = fs::read_dir(&local_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        remaining.sort();
        assert_eq!(
            remaining,
            [
                "20261127.jsonl",
                "20261128.jsonl",
                "20261129.jsonl",
                "20261130.jsonl",
                "20261201.jsonl",
                "20261202.jsonl",
            ]
        );
    }

    #[tokio::test]
    async fn daily_reset_switches_collector_tailer_to_new_observation_day() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_dir = tmp.path().join("shared");
        let local_dir = tmp.path().join("local");

        let mut day1_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261202", "k1")).unwrap();
        day1_writer
            .append_one(&log_record(1, kst(2026, 12, 2, 14, 0, 0).unix() * 1_000, 50_400, "005930", WhaleLogSide::Buy, 75_000, 1_000))
            .unwrap();

        let clock = Clock::frozen(kst(2026, 12, 3, 7, 44, 59));
        let (hub, _event_tx) = spawn_test_hub(clock.clone());
        let paths = Arc::new(CollectorPathsSlot::new());
        paths.configure(CollectorPaths::shared_only(shared_dir.clone()));
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = start_with_parts(paths, local_dir, clock.clone(), hub.clone(), stop_rx, Duration::from_millis(20)).await;

        let outbox = Outbox::new();
        let conn = hub.connect(outbox.clone());
        hub.subscribe_whales(conn);
        hub.ping().await;
        let (events, _, _) = next_whale_snapshot(&outbox).expect("day 1 snapshot");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].symbol.0, "005930");

        clock.jump(1);
        hub.daily_reset();
        hub.ping().await;
        let (cleared_events, cleared_summaries, _) = next_whale_snapshot(&outbox).expect("empty snapshot after daily_reset");
        assert!(cleared_events.is_empty());
        assert!(cleared_summaries.is_empty());

        let mut day2_writer = WhaleLogWriter::open(&whale_log_path(&shared_dir, "20261203", "k1")).unwrap();
        day2_writer
            .append_one(&log_record(1, kst(2026, 12, 3, 9, 0, 5).unix() * 1_000, 32_405, "000660", WhaleLogSide::Sell, 200_000, 200))
            .unwrap();

        let mut day2_snapshot = None;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(15)).await;
            hub.ping().await;
            if let Some(snap) = next_whale_snapshot(&outbox)
                && !snap.0.is_empty()
            {
                day2_snapshot = Some(snap);
                break;
            }
        }
        let (day2_events, _, _) = day2_snapshot.expect("day 2 collector snapshot");
        assert_eq!(day2_events.len(), 1);
        assert_eq!(day2_events[0].symbol.0, "000660");

        let _ = stop_tx.send(true);
        handle.finish().await;
    }
}
