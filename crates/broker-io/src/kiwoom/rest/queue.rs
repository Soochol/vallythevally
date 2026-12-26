use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use domain::KstTime;
use tokio::sync::oneshot;
use tokio::time::Instant;

use super::*;
use super::auth::*;
use super::dispatch::path_gated;

#[derive(Clone)]
pub(super) struct RawPage {
    pub(super) body: Arc<str>,
    pub(super) next: Option<ContKey>,
    pub(super) continues_without_key: bool,
    pub(super) envelope: error::Envelope,
}

pub(super) type JobResult = Result<RawPage, KiwoomError>;

/// 같은 요청 합치기의 키: (합치기 범위, api-id, 정규화한 본문, 연속조회 키).
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) struct DedupeKey {
    pub(super) scope: MergeScope,
    pub(super) api_id: Endpoint,
    pub(super) body: String,
    pub(super) cont: Option<ContKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum JobState {
    Queued,
    InFlight,
    /// 네트워크 오류 뒤 다시 보내기 전까지 쉬는 중.
    Backoff,
}

pub(crate) struct Dispatch<'a> {
    pub endpoint: Endpoint,
    pub body: String,
    pub cont: Option<&'a ContKey>,
    pub priority: Priority,
    pub scope: MergeScope,
}

pub(super) struct SendWindow {
    sent: VecDeque<Instant>,
    pub(super) limit: u32,
    held_until: Option<Instant>,
    last_screen_send: Option<Instant>,
}

impl SendWindow {
    pub(super) fn new(limit: u32) -> Self {
        SendWindow { sent: VecDeque::new(), limit, held_until: None, last_screen_send: None }
    }

    pub(super) fn reserved_slots(&self) -> u32 {
        SCREEN_RESERVED_SLOTS.min(self.limit.saturating_sub(1))
    }

    fn screen_active_until(&self, now: Instant) -> Option<Instant> {
        self.last_screen_send.map(|t| t + SCREEN_ACTIVITY_SPAN).filter(|&until| until > now)
    }

    fn slot_free_at(&self, now: Instant, cap: u32) -> Option<Instant> {
        let cap = cap.max(1) as usize;
        let first_live = self.sent.partition_point(|&t| t + Self::span() <= now);
        let live = self.sent.len() - first_live;
        (live >= cap).then(|| self.sent[first_live + live - cap] + Self::span())
    }

    pub(super) fn span() -> Duration {
        SEND_WINDOW + WINDOW_MARGIN
    }

    fn forget_expired(&mut self, now: Instant) {
        while self.sent.front().is_some_and(|&t| t + Self::span() <= now) {
            self.sent.pop_front();
        }
    }

    pub(super) fn record(&mut self, now: Instant, serves_screen: bool) -> Instant {
        self.forget_expired(now);
        let oldest = self.sent.front().copied().unwrap_or(now);
        self.sent.push_back(now);
        if serves_screen {
            self.last_screen_send = Some(now);
        }
        oldest
    }

    pub(super) fn ready_at(&self, now: Instant, limited: bool, priority: Priority) -> Option<Instant> {
        let full = limited.then(|| self.slot_free_at(now, self.limit)).flatten();
        let ready = match self.screen_active_until(now).filter(|_| limited && !priority.uses_reserved_slots()) {
            Some(reserve_lifts) => self.slot_free_at(now, self.limit - self.reserved_slots()).map(|beyond_reserve| beyond_reserve.min(reserve_lifts.max(full.unwrap_or(now)))),
            None => full,
        };
        ready.into_iter().chain(self.held_until).max().filter(|&r| r > now)
    }

    pub(super) fn hold_until_oldest_leaves(&mut self, oldest_at_send: Option<Instant>, now: Instant) {
        let oldest = oldest_at_send.or_else(|| {
            self.forget_expired(now);
            self.sent.front().copied()
        });
        self.held_until = self.held_until.into_iter().chain(oldest.map(|t| t + Self::span())).max();
    }

    pub(super) fn set_limit(&mut self, limit: u32) -> bool {
        std::mem::replace(&mut self.limit, limit) != limit
    }

    pub(super) fn sent_in_window(&self) -> u32 {
        u32::try_from(self.sent.len()).unwrap_or(u32::MAX)
    }
}

#[derive(Default, Clone, Copy)]
pub(super) struct TrCounter {
    pub(super) sent: u32,
    pub(super) rate_limited: u32,
    pub(super) resent: u32,
    pub(super) max_wait: Duration,
    pub(super) max_total_wait: Duration,
    pub(super) max_per_second: u32,
}

impl TrCounter {
    pub(super) fn has_activity(&self) -> bool {
        self.sent > 0 || self.rate_limited > 0 || self.resent > 0
    }
}

#[derive(Default, Clone, Copy)]
pub(super) struct TrTotals {
    pub(super) sent: u64,
    pub(super) rate_limited: u64,
}

pub(super) struct FinishedMinute {
    pub(super) started_at: KstTime,
    pub(super) counters: HashMap<Endpoint, TrCounter>,
    pub(super) key_max_per_second: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteUsage {
    pub sent: u32,
    pub max_per_second: u32,
    pub max_wait: Duration,
    pub rate_limited: u32,
    pub resent: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrUsage {
    pub api_id: &'static str,
    pub limit: u32,
    pub last_minute: MinuteUsage,
    pub total_sent: u64,
    pub total_rate_limited: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Usage {
    pub last_minute_started_at: Option<KstTime>,
    pub last_minute_key_max_per_second: u32,
    pub total_rate_limited: u64,
    pub trs: Vec<TrUsage>,
}

#[cfg(any(test, feature = "testing"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueueDepth {
    pub queued: usize,
    pub abandoned: usize,
}

#[cfg(any(test, feature = "testing"))]
pub struct QueueHold(pub(super) Arc<Inner>);

#[cfg(any(test, feature = "testing"))]
impl Drop for QueueHold {
    fn drop(&mut self) {
        self.0.lock().held = false;
        self.0.wake.notify_one();
    }
}


pub(super) struct Job {
    pub(super) key: DedupeKey,
    pub(super) priority: Priority,
    pub(super) state: JobState,
    pub(super) waiters: Vec<oneshot::Sender<JobResult>>,
    pub(super) sends: u8,
    pub(super) rate_limited: u8,
    pub(super) transport_failures: usize,
    pub(super) confirming: bool,
    pub(super) sent_with: Option<SentWith>,
    pub(super) window_blocked_since: Option<Instant>,
    pub(super) window_oldest_at_send: Option<Instant>,
    pub(super) total_blocked_since: Option<Instant>,
}

impl Job {
    pub(super) fn slot(&self) -> (Endpoint, Priority) {
        (self.key.api_id, self.priority)
    }

    pub(super) fn is_abandoned(&self) -> bool {
        self.state == JobState::Queued && self.waiters.iter().all(|w| w.is_closed())
    }
}

#[derive(Default)]
pub(super) enum Gate {
    #[default]
    Open,
    Closed { opens: Instant, until: KstTime, cause: Failure, misses: u8 },
    Probing { probe: u64, cause: Failure, misses: u8 },
}

pub(super) struct ProbeTurn {
    pub(super) failed: Endpoint,
    pub(super) another_tr_waited: bool,
}

#[cfg(any(test, feature = "testing"))]
#[derive(Default)]
pub(super) struct DispatchMetrics {
    job_visits: std::sync::atomic::AtomicUsize,
    window_evals: std::sync::atomic::AtomicUsize,
}

#[cfg(any(test, feature = "testing"))]
impl DispatchMetrics {
    pub(super) fn record_job_visit(&self) {
        self.job_visits.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    pub(super) fn record_window_eval(&self) {
        self.window_evals.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    pub(super) fn snapshot(&self) -> (usize, usize) {
        (
            self.job_visits.load(std::sync::atomic::Ordering::Relaxed),
            self.window_evals.load(std::sync::atomic::Ordering::Relaxed),
        )
    }
}

#[derive(Default)]
pub(super) struct RateWindows {
    pub(super) last_send_by_endpoint: HashMap<Endpoint, Instant>,
    pub(super) windows: HashMap<Endpoint, SendWindow>,
    pub(super) total: Option<SendWindow>,
}

impl RateWindows {
    pub(super) fn window(&mut self, endpoint: Endpoint, default_limit: u32) -> &mut SendWindow {
        self.windows.entry(endpoint).or_insert_with(|| SendWindow::new(default_limit))
    }
}

pub(super) struct IssueWaiter {
    pub(super) rebind_gen: u64,
    pub(super) kind: IssueKind,
    pub(super) reply: oneshot::Sender<Result<TokenGen, KiwoomError>>,
}

#[derive(Default)]
pub(super) struct Queue {
    #[cfg(any(test, feature = "testing"))]
    pub(super) held: bool,
    #[cfg(any(test, feature = "testing"))]
    pub(super) metrics: DispatchMetrics,
    #[cfg(any(test, feature = "testing"))]
    pub(super) retry_delay_override: Option<Duration>,
    pub(super) issue: IssueRun,
    pub(super) pause_issue: Option<Arc<PauseGate>>,
    pub(super) lanes: [VecDeque<u64>; 5],
    pub(super) jobs: HashMap<u64, Job>,
    pub(super) by_key: HashMap<DedupeKey, u64>,
    pub(super) issue_waiters: Vec<IssueWaiter>,
    pub(super) last_send: Option<Instant>,
    pub(super) rate_windows: RateWindows,
    pub(super) counters: HashMap<Endpoint, TrCounter>,
    pub(super) key_sends: VecDeque<Instant>,
    pub(super) key_max_per_second: u32,
    pub(super) last_minute: Option<FinishedMinute>,
    pub(super) totals: HashMap<Endpoint, TrTotals>,
    pub(super) next_id: u64,
    pub(super) stopped_paths: HashMap<Endpoint, Failure>,
    pub(super) path_gates: HashMap<Endpoint, Gate>,
    pub(super) long_path_strikes: HashMap<Endpoint, u8>,
    pub(super) failed_once: HashSet<Endpoint>,
    pub(super) gate: Gate,
    pub(super) probe_turn: Option<ProbeTurn>,
    pub(super) down: DownRecord,
    pub(super) upstream: Upstream,
    pub(super) jitter: Jitter,
}

impl Queue {
    pub(super) fn has_market_work(&self) -> bool {
        self.lanes.iter().any(|l| !l.is_empty())
    }

    pub(super) fn has_dispatchable_market_work(&self) -> bool {
        if !self.path_gates.values().any(|g| matches!(g, Gate::Probing { .. })) {
            return self.has_market_work();
        }
        self.lanes.iter().flatten().any(|id| {
            #[cfg(any(test, feature = "testing"))]
            self.metrics.record_job_visit();
            !self.path_gate_probing(self.jobs[id].key.api_id)
        })
    }

    pub(super) fn requeue_front(&mut self, id: u64) {
        if let Some(job) = self.jobs.get_mut(&id) {
            job.state = JobState::Queued;
            self.lanes[job.priority.lane()].push_front(id);
        }
    }

    pub(super) fn take_job_waiters(&mut self, id: u64) -> Vec<oneshot::Sender<JobResult>> {
        match self.jobs.remove(&id) {
            Some(job) => {
                self.by_key.remove(&job.key);
                job.waiters
            }
            None => Vec::new(),
        }
    }

    pub(super) fn finish(&mut self, id: u64, result: JobResult) {
        for w in self.take_job_waiters(id) {
            let _ = w.send(result.clone());
        }
    }

    pub(super) fn wanted_issue(&self) -> IssueKind {
        self.issue_waiters.iter().map(|waiter| waiter.kind).max().unwrap_or(IssueKind::Plain)
    }

    pub(super) fn drain_all_issue_waiters(&mut self, outcome: &Result<TokenGen, KiwoomError>) {
        for waiter in self.issue_waiters.drain(..) {
            let _ = waiter.reply.send(outcome.clone());
        }
    }

    pub(super) fn drain_issue_waiters_for(&mut self, expected_gen: u64, outcome: &Result<TokenGen, KiwoomError>) {
        let mut remaining = Vec::new();
        for waiter in self.issue_waiters.drain(..) {
            if waiter.rebind_gen == expected_gen {
                let _ = waiter.reply.send(outcome.clone());
            } else {
                remaining.push(waiter);
            }
        }
        self.issue_waiters = remaining;
    }

    pub(super) fn fail_stale_issue_waiters(&mut self, current_gen: u64) {
        let mut remaining = Vec::new();
        for waiter in self.issue_waiters.drain(..) {
            if waiter.rebind_gen == current_gen {
                remaining.push(waiter);
            } else {
                let _ = waiter.reply.send(Err(KiwoomError::NotConnected));
            }
        }
        self.issue_waiters = remaining;
    }

    pub(super) fn drop_abandoned(&mut self) {
        let abandoned: HashSet<u64> = self
            .lanes
            .iter()
            .flatten()
            .copied()
            .filter(|id| {
                #[cfg(any(test, feature = "testing"))]
                self.metrics.record_job_visit();
                self.jobs[id].is_abandoned()
            })
            .collect();
        if abandoned.is_empty() {
            return;
        }
        for lane in &mut self.lanes {
            lane.retain(|id| !abandoned.contains(id));
        }
        for id in abandoned {
            if let Some(job) = self.jobs.remove(&id) {
                self.by_key.remove(&job.key);
                tracing::debug!(api_id = job.key.api_id.as_str(), "기다리는 쪽이 모두 떠난 요청을 보내지 않고 뺍니다");
            }
        }
    }

    pub(super) fn fail_queued(&mut self, err: &KiwoomError) {
        let ids: Vec<u64> = self.lanes.iter_mut().flat_map(|l| l.drain(..)).collect();
        for id in ids {
            self.finish(id, Err(err.clone()));
        }
    }

    pub(super) fn fail_endpoints_queued(&mut self, closed: &HashMap<Endpoint, KiwoomError>) {
        if closed.is_empty() {
            return;
        }
        let jobs = &self.jobs;
        let mut ids = Vec::new();
        for lane in &mut self.lanes {
            lane.retain(|id| {
                let hit = jobs.get(id).is_some_and(|j| closed.contains_key(&j.key.api_id));
                if hit {
                    ids.push(*id);
                }
                !hit
            });
        }
        for id in ids {
            let api_id = self.jobs[&id].key.api_id;
            self.finish(id, Err(closed[&api_id].clone()));
        }
    }

    pub(super) fn fail_endpoint_queued(&mut self, api_id: Endpoint, err: &KiwoomError) {
        let jobs = &self.jobs;
        let mut ids = Vec::new();
        for lane in &mut self.lanes {
            lane.retain(|id| {
                let hit = jobs.get(id).is_some_and(|j| j.key.api_id == api_id);
                if hit {
                    ids.push(*id);
                }
                !hit
            });
        }
        for id in ids {
            self.finish(id, Err(err.clone()));
        }
    }

    pub(super) fn refuse_while_shared_gate_closed(&mut self, err: &KiwoomError) {
        if let Some(turn) = &mut self.probe_turn {
            turn.another_tr_waited |= self.lanes.iter().flatten().any(|id| self.jobs[id].key.api_id != turn.failed);
        }
        self.fail_queued(err);
    }

    pub(super) fn tr_yielding_the_probe(&self) -> Option<Endpoint> {
        self.probe_turn.as_ref().filter(|turn| turn.another_tr_waited).map(|turn| turn.failed)
    }

    pub(super) fn stop_path(&mut self, failure: &Failure) {
        let api_id = failure.api_id();
        self.path_gates.remove(&api_id);
        self.stopped_paths.insert(api_id, failure.clone());
        self.fail_endpoint_queued(api_id, &KiwoomError::Stopped(failure.clone()));
    }

    pub(super) fn stopped(&self, api_id: Endpoint) -> Option<KiwoomError> {
        self.stopped_paths.get(&api_id).cloned().map(KiwoomError::Stopped)
    }

    pub(super) fn path_gate_closed(&self, api_id: Endpoint, now: Instant) -> Option<KiwoomError> {
        match self.path_gates.get(&api_id) {
            Some(Gate::Closed { opens, until, cause, .. }) if now < *opens => Some(path_gated(*until, cause)),
            _ => None,
        }
    }

    pub(super) fn path_gate_probing(&self, api_id: Endpoint) -> bool {
        matches!(self.path_gates.get(&api_id), Some(Gate::Probing { .. }))
    }

    pub(super) fn clear_stopped_paths(&mut self, reset_issue_repeat: bool) {
        if reset_issue_repeat || self.stopped_paths.contains_key(&Endpoint::ISSUE) {
            self.failed_once.remove(&Endpoint::ISSUE);
        }
        self.stopped_paths.clear();
        self.path_gates.clear();
        self.long_path_strikes.clear();
    }
}

pub(super) enum Pacing {
    PerTr,
    SharedSpacing(Duration),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateView {
    pub reason: ApiErrorReason,
    pub until: Option<UnixSeconds>,
    pub probing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathGateReport {
    pub api_id: &'static str,
    pub stopped: bool,
    #[serde(flatten)]
    pub gate: GateView,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateReport {
    pub shared: Option<GateView>,
    pub upstream_down_since: Option<UnixSeconds>,
    pub paths: Vec<PathGateReport>,
}

impl Gate {
    pub(super) fn view(&self) -> Option<GateView> {
        let reason = |cause: &Failure| KiwoomError::Failed(cause.clone()).shown().reason;
        match self {
            Gate::Open => None,
            Gate::Closed { until, cause, .. } => Some(GateView { reason: reason(cause), until: Some(UnixSeconds(until.unix())), probing: false }),
            Gate::Probing { cause, .. } => Some(GateView { reason: reason(cause), until: None, probing: true }),
        }
    }
}

impl Inner {
    pub(super) fn usage(&self) -> Usage {
        let q = self.lock();
        let last_minute = q.last_minute.as_ref();
        let minute_of = |endpoint: &Endpoint| last_minute.and_then(|m| m.counters.get(endpoint)).copied().unwrap_or_default();
        let mut endpoints: Vec<Endpoint> = last_minute.into_iter().flat_map(|m| m.counters.iter()).filter(|(_, c)| c.has_activity()).map(|(endpoint, _)| *endpoint).collect();
        endpoints.extend(q.totals.iter().filter(|(_, t)| t.rate_limited > 0).map(|(endpoint, _)| *endpoint));
        endpoints.sort_by_key(|endpoint| endpoint.as_str());
        endpoints.dedup();
        let trs = endpoints
            .into_iter()
            .map(|endpoint| {
                let minute = minute_of(&endpoint);
                let totals = q.totals.get(&endpoint).copied().unwrap_or_default();
                TrUsage {
                    api_id: endpoint.as_str(),
                    limit: q.rate_windows.windows.get(&endpoint).map_or_else(|| self.default_limit(endpoint), |w| w.limit),
                    last_minute: MinuteUsage { sent: minute.sent, max_per_second: minute.max_per_second, max_wait: minute.max_wait, rate_limited: minute.rate_limited, resent: minute.resent },
                    total_sent: totals.sent,
                    total_rate_limited: totals.rate_limited,
                }
            })
            .collect();
        Usage { last_minute_started_at: last_minute.map(|m| m.started_at), last_minute_key_max_per_second: last_minute.map_or(0, |m| m.key_max_per_second), total_rate_limited: q.totals.values().map(|t| t.rate_limited).sum(), trs }
    }

    pub(super) fn default_limit(&self, endpoint: Endpoint) -> u32 {
        match self.environment {
            KiwoomEnvironment::Real => broker_core::limit::kiwoom_real_limit(endpoint.as_str()),
            KiwoomEnvironment::Mock => MOCK_SENDS_PER_WINDOW,
        }
    }

    pub(super) fn record_send(&self, q: &mut Queue, endpoint: Endpoint, serves_screen: bool, now: Instant, waited: (Option<Duration>, Option<Duration>), resent: bool) -> Instant {
        if matches!(self.pacing, Pacing::SharedSpacing(_)) && self.environment == KiwoomEnvironment::Mock {
            q.rate_windows.last_send_by_endpoint.insert(endpoint, now);
        }
        let window = q.rate_windows.window(endpoint, self.default_limit(endpoint));
        let oldest_in_window = window.record(now, serves_screen);
        let sent_in_window = window.sent_in_window();
        if endpoint != Endpoint::ISSUE
            && let Some(total) = q.rate_windows.total.as_mut()
        {
            total.record(now, serves_screen);
        }
        if endpoint != Endpoint::ISSUE {
            while q.key_sends.front().is_some_and(|&t| t + SendWindow::span() <= now) {
                q.key_sends.pop_front();
            }
            q.key_sends.push_back(now);
            q.key_max_per_second = q.key_max_per_second.max(u32::try_from(q.key_sends.len()).unwrap_or(u32::MAX));
        }
        let counter = q.counters.entry(endpoint).or_default();
        counter.sent += 1;
        counter.resent += u32::from(resent);
        counter.max_wait = counter.max_wait.max(waited.0.unwrap_or_default());
        counter.max_total_wait = counter.max_total_wait.max(waited.1.unwrap_or_default());
        counter.max_per_second = counter.max_per_second.max(sent_in_window);
        q.totals.entry(endpoint).or_default().sent += 1;
        oldest_in_window
    }

    pub(super) fn note_rate_limited(&self, q: &mut Queue, failure: &Failure, oldest_at_send: Option<Instant>) {
        let endpoint = failure.api_id();
        q.counters.entry(endpoint).or_default().rate_limited += 1;
        q.totals.entry(endpoint).or_default().rate_limited += 1;
        let window = q.rate_windows.window(endpoint, self.default_limit(endpoint));
        if let Some(limit) = failure.rate_allowance()
            && window.set_limit(limit)
        {
            tracing::warn!(api_id = endpoint.as_str(), limit, "키움이 알려 준 초당 한도로 이 TR의 한도를 바꿉니다");
        }
        window.hold_until_oldest_leaves(oldest_at_send, Instant::now());
    }
}
