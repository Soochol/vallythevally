#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use domain::KstDate;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::clock::Clock;
use crate::http::AppState;
use crate::market::hub::HubHandle;
pub use crate::market_overview::observation_day as whale_observation_day;
use crate::shared_data::{CollectorPathsSlot, WhaleLogRecord};

pub use shared_data::whale_tail::{COLLECTOR_LINK_STALE_TIMEOUT, CollectorLinksState, CollectorPollOutcome, CollectorTailPoll, CollectorWhaleTail, InitialWhaleRestore, WhaleSourceState};

pub const WHALE_POLL_INTERVAL: Duration = Duration::from_millis(250);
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

pub struct WhaleSourceHandle {
    task: JoinHandle<()>,
    rounds: watch::Receiver<u64>,
}

impl WhaleSourceHandle {
    pub fn watch_rounds(&self) -> watch::Receiver<u64> {
        self.rounds.clone()
    }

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
    start_with_options(collector_paths, local_dir, clock, hub, shutdown, poll_interval, COLLECTOR_LINK_STALE_TIMEOUT).await
}

pub async fn start_with_options(
    collector_paths: Arc<CollectorPathsSlot>,
    local_dir: PathBuf,
    clock: Clock,
    hub: HubHandle,
    shutdown: watch::Receiver<bool>,
    poll_interval: Duration,
    link_stale_timeout: Duration,
) -> WhaleSourceHandle {
    let (local_tx, local_rx) = mpsc::unbounded_channel();
    let (reset_tx, reset_rx) = mpsc::unbounded_channel();
    let (finished_rounds, rounds) = watch::channel(0);
    hub.install_whale_sink(WhaleSink { local_tx, reset_tx });

    let now = clock.now();
    let initial_day = whale_observation_day(now);
    let shared_dir = collector_paths.shared_dir().map(Path::to_path_buf);
    let collector_configured = shared_dir.is_some();
    let local_exists = local_dir.exists();
    let mut source_state = WhaleSourceState::with_link_stale_timeout(shared_dir, local_dir, initial_day, link_stale_timeout);
    let (source_state, restored) = if !collector_configured && !local_exists {
        (source_state, InitialWhaleRestore { local: Vec::new(), collector: Vec::new(), collector_active: false })
    } else {
        match tokio::task::spawn_blocking(move || {
            let restored = source_state.initial_restore(now);
            (source_state, restored)
        })
        .await
        {
            Ok(pair) => pair,
            Err(error) => {
                tracing::error!(%error, "고래 로그 초기 복원 작업이 멈췄습니다");
                return WhaleSourceHandle { task: tokio::spawn(async {}), rounds };
            }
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
        finished_rounds,
    }));
    WhaleSourceHandle { task, rounds }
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
    finished_rounds: watch::Sender<u64>,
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
        finished_rounds,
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
                    finished_rounds.send_modify(|rounds| *rounds += 1);
                    continue;
                }
                let to_write = std::mem::take(&mut pending_local);
                let Some(state) = state_slot.take() else {
                    break;
                };
                let step = tokio::task::spawn_blocking(move || {
                    let mut state = state;
                    let rolled_over = state.rollover(now_day, shared_dir.as_deref());
                    state.append_local(to_write);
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
                            CollectorPollOutcome::Batch { poll, collector_active: batch_active } => {
                                collector_configured = configured_now;
                                hub.apply_collector_whales(active_day, poll.records, batch_active, configured_now);
                            }
                            CollectorPollOutcome::Promoted => {
                                collector_configured = configured_now;
                                hub.set_collector_whales_state(active_day, true, configured_now);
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
                finished_rounds.send_modify(|rounds| *rounds += 1);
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
    if let Some(state) = state_slot.take()
        && (!pending_local.is_empty() || state.has_open_writer())
    {
        let _ = tokio::task::spawn_blocking(move || {
            let mut state = state;
            state.append_local(pending_local);
            state.finish();
        })
        .await;
    }
}
