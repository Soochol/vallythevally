use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use domain::KstTime;
use tokio::sync::oneshot;
use tokio::time::Instant;

use super::*;
use super::auth::*;
use super::queue::*;

#[derive(Clone, Copy)]
struct SlotReady {
    at: Option<Instant>,
    by_tr: bool,
}

struct StepScan {
    first_ready: Option<(usize, usize)>,
    soonest: Option<Instant>,
}

pub(super) enum Step {
    Idle,
    Wait(Instant),
    Issue { expected_rebind_gen: u64, kind: IssueKind },
    Send { id: u64, req: HttpRequest, priority: Priority },
    Again,
}


pub(super) async fn tick_upstream(inner: Arc<Inner>) {
    let mut ticks = tokio::time::interval_at(Instant::now() + UPSTREAM_TICK, UPSTREAM_TICK);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        let now = inner.clock.now();
        inner.lock().upstream.tick(now);
    }
}

pub(super) async fn report_counters(inner: Arc<Inner>) {
    let mut ticks = tokio::time::interval_at(Instant::now() + COUNTER_REPORT_PERIOD, COUNTER_REPORT_PERIOD);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut started_at = inner.clock.now();
    loop {
        ticks.tick().await;
        let mut lines: Vec<_> = {
            let mut q = inner.lock();
            let counters = std::mem::take(&mut q.counters);
            let lines = counters.iter().filter(|(_, c)| c.has_activity()).map(|(endpoint, c)| (endpoint.as_str(), *c)).collect();
            let key_max_per_second = std::mem::take(&mut q.key_max_per_second);
            q.last_minute = Some(FinishedMinute { started_at, counters, key_max_per_second });
            lines
        };
        started_at = inner.clock.now();
        lines.sort_by_key(|(api_id, _)| *api_id);
        for (api_id, c) in lines {
            let max_wait_ms = c.max_wait.as_millis() as u64;
            if inner.total_limit.is_some() {
                tracing::info!(api_id, sent = c.sent, rate_limited = c.rate_limited, resent = c.resent, max_wait_ms, max_total_wait_ms = c.max_total_wait.as_millis() as u64, max_per_second = c.max_per_second, "키움 대기열 1분 계수");
            } else {
                tracing::info!(api_id, sent = c.sent, rate_limited = c.rate_limited, resent = c.resent, max_wait_ms, max_per_second = c.max_per_second, "키움 대기열 1분 계수");
            }
        }
    }
}

pub(super) fn queue_gone(api_id: Endpoint) -> KiwoomError {
    KiwoomError::Failed(Failure::queue_gone(api_id))
}

pub(super) async fn run(inner: Arc<Inner>) {
    loop {
        match inner.next_step() {
            Step::Idle => inner.wake.notified().await,
            Step::Wait(t) => {
                tokio::select! {
                    _ = tokio::time::sleep_until(t) => {}
                    _ = inner.wake.notified() => {}
                }
            }
            Step::Issue { expected_rebind_gen, kind } => {
                tokio::spawn(inner.clone().issue(expected_rebind_gen, kind));
            }
            Step::Send { id, req, priority } => {
                tokio::spawn(inner.clone().send_market(id, req, priority));
            }
            Step::Again => {}
        }
    }
}


impl Inner {
    pub(super) fn enqueue(&self, key: DedupeKey, priority: Priority) -> oneshot::Receiver<JobResult> {
        let (tx, rx) = oneshot::channel();
        let mut q = self.lock();
        if let Some(refusal) = self.access_refusal() {
            let _ = tx.send(Err(refusal));
            return rx;
        }
        if let Some(err) = q.stopped(key.api_id) {
            let _ = tx.send(Err(err));
            return rx;
        }
        if let Some(err) = q.path_gate_closed(key.api_id, Instant::now()) {
            let _ = tx.send(Err(err));
            return rx;
        }
        if let Some(&id) = q.by_key.get(&key) {
            let job = q.jobs.get_mut(&id).expect("by_key와 jobs는 함께 바뀐다");
            job.waiters.push(tx);
            if priority < job.priority {
                let (old, state) = (job.priority, job.state);
                job.priority = priority;
                if state == JobState::Queued {
                    q.lanes[old.lane()].retain(|&x| x != id);
                    q.lanes[priority.lane()].push_back(id);
                }
            }
        } else {
            let id = q.next_id;
            q.next_id += 1;
            q.by_key.insert(key.clone(), id);
            q.jobs.insert(
                id,
                Job {
                    key,
                    priority,
                    state: JobState::Queued,
                    waiters: vec![tx],
                    sends: 0,
                    rate_limited: 0,
                    transport_failures: 0,
                    confirming: false,
                    sent_with: None,
                    window_blocked_since: None,
                    window_oldest_at_send: None,
                    total_blocked_since: None,
                },
            );
            q.lanes[priority.lane()].push_back(id);
        }
        drop(q);
        self.wake.notify_one();
        rx
    }

    pub(super) fn next_step(&self) -> Step {
        let now_kst = self.clock.now();
        let mut q = self.lock();
        #[cfg(any(test, feature = "testing"))]
        if q.held {
            return Step::Idle;
        }
        let current_gen = self.auth.rebind_gen();
        q.fail_stale_issue_waiters(current_gen);
        if let Some(err) = self.access_refusal() {
            q.fail_queued(&err);
            q.drain_all_issue_waiters(&Err(err));
            return Step::Idle;
        }
        if let Some(halt) = self.auth.halted() {
            let err = KiwoomError::from(halt);
            q.fail_queued(&err);
            if q.issue == IssueRun::Idle {
                q.drain_all_issue_waiters(&Err(err));
            }
            return Step::Idle;
        }
        q.drop_abandoned();
        let running = q.issue != IssueRun::Idle;
        let token_usable = self.auth.current(now_kst).is_some();
        let mut has_market = q.has_market_work();
        let market_needs_token = has_market && !token_usable;
        if !running {
            if let Some(err) = q.stopped(Endpoint::ISSUE).filter(|_| market_needs_token || !q.issue_waiters.is_empty()) {
                q.drain_all_issue_waiters(&Err(err.clone()));
                if market_needs_token {
                    q.fail_queued(&err);
                    has_market = false;
                }
            }
            if let Some(until) = self.auth.issue_blocked_until(now_kst).filter(|_| market_needs_token || !q.issue_waiters.is_empty()) {
                let err = KiwoomError::Gated { until, cause: GateCause::IssueInterval };
                tracing::warn!(%until, "마지막 토큰 발급 요청에서 10분이 지나지 않아 발급하지 않습니다");
                q.drain_all_issue_waiters(&Err(err.clone()));
                if market_needs_token {
                    q.fail_queued(&err);
                    has_market = false;
                }
            }
        }
        let now = Instant::now();
        if has_market {
            match &q.gate {
                Gate::Closed { opens, until, cause, .. } if now < *opens => {
                    let err = KiwoomError::Gated { until: *until, cause: GateCause::Failure(cause.clone()) };
                    q.refuse_while_shared_gate_closed(&err);
                    has_market = false;
                }
                Gate::Closed { opens, cause, .. } => {
                    let yield_ends = *opens + PROBE_YIELD;
                    if let Some(endpoint) = q.tr_yielding_the_probe().filter(|_| now < yield_ends) {
                        let until = now_kst.plus_secs(yield_ends.duration_since(now).as_secs_f64().ceil() as i64);
                        let err = KiwoomError::Gated { until, cause: GateCause::Failure(cause.clone()) };
                        q.fail_endpoint_queued(endpoint, &err);
                        has_market = q.has_market_work();
                    }
                }
                Gate::Probing { .. } => has_market = false,
                Gate::Open => {}
            }
        }
        if has_market {
            let closed_paths: HashMap<Endpoint, KiwoomError> = q
                .path_gates
                .iter()
                .filter_map(|(&api_id, gate)| match gate {
                    Gate::Closed { opens, until, cause, .. } if now < *opens => Some((api_id, path_gated(*until, cause))),
                    _ => None,
                })
                .collect();
            q.fail_endpoints_queued(&closed_paths);
            has_market = q.has_dispatchable_market_work();
        }
        let wants_issue = !q.issue_waiters.is_empty() || (has_market && !token_usable);
        if !wants_issue && !has_market {
            return Step::Idle;
        }
        if let Pacing::SharedSpacing(spacing) = self.pacing
            && let Some(r) = q.last_send.map(|t| t + spacing).filter(|&r| r > now)
        {
            return Step::Wait(r);
        }
        let mut issue_wait = None;
        if wants_issue && !running {
            if let Some(gate) = q.pause_issue.as_ref().filter(|gate| !gate.is_released()) {
                gate.arrive();
            } else if let Some(r) = self.slot_ready(&q.rate_windows, #[cfg(any(test, feature = "testing"))] &q.metrics, Endpoint::ISSUE, Priority::Order, now).at {
                issue_wait = Some(r);
            } else {
                q.last_send = Some(now);
                self.record_send(&mut q, Endpoint::ISSUE, false, now, (None, None), false);
                let kind = q.wanted_issue();
                q.issue = match kind {
                    IssueKind::Plain => IssueRun::Preparing { rebind_gen: current_gen },
                    IssueKind::RevokeFirst => IssueRun::OnWire { rebind_gen: current_gen },
                };
                return Step::Issue { expected_rebind_gen: current_gen, kind };
            }
        }
        if !(has_market && token_usable && !matches!(q.issue, IssueRun::OnWire { .. })) {
            return issue_wait.map_or(Step::Idle, Step::Wait);
        }
        let scan = self.scan(&mut q, now);
        let Some((lane, position)) = scan.first_ready else {
            return scan.soonest.into_iter().chain(issue_wait).min().map_or(Step::Idle, Step::Wait);
        };
        q.last_send = Some(now);
        let id = q.lanes[lane].remove(position).expect("찾은 자리는 대기열에 있다");
        let Some((token, token_gen)) = self.auth.current(now_kst) else {
            q.requeue_front(id);
            return Step::Again;
        };
        if self.auth.rebind_gen() != current_gen {
            q.requeue_front(id);
            return Step::Again;
        }
        let api_id = q.jobs.get(&id).expect("대기열의 id는 jobs에 있다").key.api_id;
        if let Some(err) = q.stopped(api_id) {
            q.finish(id, Err(err));
            return Step::Again;
        }
        if let Some(err) = q.path_gate_closed(api_id, now) {
            q.finish(id, Err(err));
            return Step::Again;
        }
        if let Gate::Closed { cause, misses, .. } = std::mem::take(&mut q.gate) {
            tracing::info!(api_id = api_id.as_str(), "관문을 확인하는 요청 하나를 보냅니다");
            q.gate = Gate::Probing { probe: id, cause, misses };
        }
        if matches!(q.path_gates.get(&api_id), Some(Gate::Closed { .. })) {
            let Some(Gate::Closed { cause, misses, .. }) = q.path_gates.remove(&api_id) else {
                unreachable!("방금 Closed임을 확인했다")
            };
            tracing::info!(api_id = api_id.as_str(), "경로 관문을 확인하는 요청 하나를 보냅니다");
            q.path_gates.insert(api_id, Gate::Probing { probe: id, cause, misses });
        }
        let job = q.jobs.get_mut(&id).expect("대기열의 id는 jobs에 있다");
        let waited = job.window_blocked_since.take().map(|since| now.duration_since(since));
        let total_waited = job.total_blocked_since.take().map(|since| now.duration_since(since));
        let resent = job.rate_limited > 0;
        let serves_screen = job.priority.uses_reserved_slots();
        let oldest_in_window = self.record_send(&mut q, api_id, serves_screen, now, (waited, total_waited), resent);
        let job = q.jobs.get_mut(&id).expect("대기열의 id는 jobs에 있다");
        job.window_oldest_at_send = Some(oldest_in_window);
        job.state = JobState::InFlight;
        job.sends += 1;
        job.sent_with = Some(SentWith { token: token_gen, rebind_gen: current_gen });
        let req = HttpRequest {
            api_id: job.key.api_id,
            token: Some(token),
            cont: job.key.cont.clone(),
            body: Secret::new(job.key.body.clone()),
        };
        Step::Send { id, req, priority: job.priority }
    }


    fn slot_ready(&self, rate_windows: &RateWindows, #[cfg(any(test, feature = "testing"))] metrics: &DispatchMetrics, endpoint: Endpoint, priority: Priority, now: Instant) -> SlotReady {
        let tr_at = self.tr_ready_at(rate_windows, #[cfg(any(test, feature = "testing"))] metrics, endpoint, priority, now);
        let total_at = self.total_ready_at(rate_windows, #[cfg(any(test, feature = "testing"))] metrics, endpoint, priority, now);
        SlotReady { at: tr_at.into_iter().chain(total_at).max(), by_tr: tr_at.is_some() }
    }

    fn scan(&self, q: &mut Queue, now: Instant) -> StepScan {
        let Queue { lanes, jobs, path_gates, rate_windows, #[cfg(any(test, feature = "testing"))] metrics, .. } = &mut *q;
        let mut slots: HashMap<(Endpoint, Priority), SlotReady> = HashMap::new();
        let mut first_ready = None;
        let mut soonest: Option<Instant> = None;
        for (lane, ids) in lanes.iter().enumerate() {
            for (position, id) in ids.iter().enumerate() {
                #[cfg(any(test, feature = "testing"))]
                metrics.record_job_visit();
                let job = jobs.get_mut(id).expect("대기열의 id는 jobs에 있다");
                let (endpoint, priority) = job.slot();
                if matches!(path_gates.get(&endpoint), Some(Gate::Probing { .. })) {
                    continue;
                }
                let ready = *slots.entry((endpoint, priority)).or_insert_with(|| {
                    self.slot_ready(
                        rate_windows,
                        #[cfg(any(test, feature = "testing"))]
                        metrics,
                        endpoint,
                        priority,
                        now,
                    )
                });
                if let Some(at) = ready.at {
                    if ready.by_tr { &mut job.window_blocked_since } else { &mut job.total_blocked_since }.get_or_insert(now);
                    soonest = Some(soonest.map_or(at, |s| s.min(at)));
                } else if first_ready.is_none() {
                    first_ready = Some((lane, position));
                }
            }
        }
        StepScan { first_ready, soonest }
    }

    pub(super) fn total_ready_at(&self, rate_windows: &RateWindows, #[cfg(any(test, feature = "testing"))] metrics: &DispatchMetrics, endpoint: Endpoint, priority: Priority, now: Instant) -> Option<Instant> {
        if endpoint == Endpoint::ISSUE || !matches!(self.pacing, Pacing::PerTr) {
            return None;
        }
        rate_windows.total.as_ref().and_then(|total| {
            #[cfg(any(test, feature = "testing"))]
            metrics.record_window_eval();
            total.ready_at(now, true, priority)
        })
    }

    pub(super) fn tr_ready_at(&self, rate_windows: &RateWindows, #[cfg(any(test, feature = "testing"))] metrics: &DispatchMetrics, endpoint: Endpoint, priority: Priority, now: Instant) -> Option<Instant> {
        let window = rate_windows.windows.get(&endpoint);
        let held = window.and_then(|w| {
            #[cfg(any(test, feature = "testing"))]
            metrics.record_window_eval();
            w.ready_at(now, matches!(self.pacing, Pacing::PerTr), priority)
        });
        let same_tr = match (&self.pacing, self.environment) {
            (Pacing::SharedSpacing(_), KiwoomEnvironment::Mock) => rate_windows.last_send_by_endpoint.get(&endpoint).map(|sent| *sent + MOCK_SAME_TR_SPACING).filter(|&r| r > now),
            _ => None,
        };
        held.into_iter().chain(same_tr).max()
    }


    pub(super) fn settle(&self, q: &mut Queue, failure: Failure) -> (KiwoomError, Option<PendingAuthBlock>) {
        let api_id = failure.api_id();
        match failure.policy().stop {
            Stop::Nothing => (KiwoomError::Failed(failure), None),
            Stop::Gate | Stop::OutageOnRepeat | Stop::AuthGate => (self.close_gate(q, failure, 0), None),
            Stop::PathGate | Stop::LongPathGate => (self.close_path_gate(q, failure, 0), None),
            Stop::IssueInterval => (self.wait_issue_interval(failure), None),
            Stop::PathOnRepeat if matches!(failure.category(), Category::TokenInvalid | Category::AuthIndeterminate) && q.upstream.take_issue_exemption() => {
                tracing::warn!(api_id = api_id.as_str(), "{failure}. 키움 상류 장애 중이라 발급을 멈추지 않고 정상 응답 뒤에 다시 판정합니다");
                (self.wait_issue_interval(failure), None)
            }
            Stop::PathOnRepeat if q.failed_once.insert(api_id) => {
                tracing::warn!(api_id = api_id.as_str(), "{failure}. 다음 발급도 같은 범주로 실패하면 발급을 멈춥니다");
                (self.wait_issue_interval(failure), None)
            }
            Stop::Path | Stop::PathOnRepeat => {
                tracing::error!(api_id = api_id.as_str(), "{failure}");
                q.stop_path(&failure);
                self.path_stopped.notify_waiters();
                (KiwoomError::Stopped(failure), None)
            }
            Stop::Everything => {
                tracing::error!(api_id = api_id.as_str(), "{failure}");
                let pending_halt = self.auth.halt_in_memory(failure.clone(), self.clock.now());
                (KiwoomError::Stopped(failure), pending_halt)
            }
        }
    }

    pub(super) fn close_gate(&self, q: &mut Queue, cause: Failure, misses: u8) -> KiwoomError {
        let wait = match cause.policy().stop {
            Stop::AuthGate => AUTH_GATE_WAIT,
            Stop::OutageOnRepeat => {
                let wait = q.upstream.gate_wait(self.clock.now());
                q.jitter.spread_later(wait)
            }
            _ if misses >= GATE_MISSES_BEFORE_LONG_WAIT => GATE_LONG_WAIT,
            _ => GATE_WAIT,
        };
        let until = self.clock.now().plus_secs(wait.as_secs() as i64);
        tracing::warn!(api_id = cause.api_id().as_str(), category = ?cause.category(), misses, %until, "조회 관문을 닫습니다. 그 시각에 확인 요청 하나만 보냅니다");
        q.gate = Gate::Closed { opens: Instant::now() + wait, until, cause: cause.clone(), misses };
        q.probe_turn = None;
        KiwoomError::Gated { until, cause: GateCause::Failure(cause) }
    }

    pub(super) fn close_path_gate(&self, q: &mut Queue, cause: Failure, misses: u8) -> KiwoomError {
        let api_id = cause.api_id();
        if q.path_gate_probing(api_id) {
            return KiwoomError::Failed(cause);
        }
        if let Some(Gate::Closed { until, cause, .. }) = q.path_gates.get(&api_id) {
            return path_gated(*until, cause);
        }
        let stop = cause.policy().stop;
        let (waits, misses) = match stop {
            Stop::LongPathGate => {
                let strikes = q.long_path_strikes.entry(api_id).or_insert(0);
                let earlier = *strikes;
                *strikes = strikes.saturating_add(1);
                (LONG_PATH_GATE_WAITS, earlier)
            }
            Stop::OutageOnRepeat => (REST_POLICY.probe_waits, misses),
            _ => (PATH_GATE_WAITS, misses),
        };
        let wait = waits[usize::from(misses).min(waits.len() - 1)];
        let wait = if stop.waits_for_second_answer() { q.jitter.spread_later(wait) } else { wait };
        let until = self.clock.now().plus_secs(wait.as_secs() as i64);
        if cause.policy().stop == Stop::LongPathGate && misses == 0 {
            q.upstream.schema_broke(api_id, self.clock.now(), until);
        }
        tracing::error!(api_id = api_id.as_str(), category = ?cause.category(), misses, %until, "{cause}. 이 경로의 관문을 닫고 그 시각에 확인 요청 하나만 보냅니다");
        let err = path_gated(until, &cause);
        q.path_gates.insert(api_id, Gate::Closed { opens: Instant::now() + wait, until, cause, misses });
        q.fail_endpoint_queued(api_id, &err);
        err
    }

    pub(super) fn forgive_long_path_strikes(&self, endpoint: Endpoint) {
        let mut q = self.lock();
        if q.long_path_strikes.remove(&endpoint).is_some() {
            tracing::info!(api_id = endpoint.as_str(), "응답 형식이 다시 맞아 이 경로의 긴 관문 횟수를 지웁니다");
        }
    }


    pub(super) async fn send_market(self: Arc<Self>, id: u64, req: HttpRequest, priority: Priority) {
        let api_id = req.api_id;
        let started = Instant::now();
        let res = self.transport.send(req).await;
        let outcome = judge_market(api_id, priority, res, started);
        let deferred_halt = {
            let mut q = self.lock();
            if !q.jobs.contains_key(&id) {
                return;
            }
            let shared_probe = matches!(q.gate, Gate::Probing { probe, .. } if probe == id);
            let witness = if shared_probe { Witness::CANARY } else { upstream::witness_of(api_id) };
            q.upstream.answered(witness, outcome.as_ref().err(), self.clock.now());
            if outcome.as_ref().err().is_none_or(Failure::answered_with_envelope) {
                q.down.answered(api_id);
            }
            let path_probe = matches!(q.path_gates.get(&api_id), Some(Gate::Probing { probe, .. }) if *probe == id);
            if let Err(failure) = &outcome
                && failure.category() == Category::RateLimit
            {
                let oldest_at_send = q.jobs.get(&id).and_then(|job| job.window_oldest_at_send);
                self.note_rate_limited(&mut q, failure, oldest_at_send);
            }
            if let Err(failure) = &outcome
                && self.superseded_token(&q, &q.jobs[&id], failure)
            {
                if shared_probe
                    && let Gate::Probing { cause, misses, .. } = std::mem::take(&mut q.gate)
                {
                    q.gate = Gate::Closed { opens: Instant::now(), until: self.clock.now(), cause, misses };
                }
                if path_probe
                    && let Some(Gate::Probing { cause, misses, .. }) = q.path_gates.remove(&api_id)
                {
                    q.path_gates.insert(api_id, Gate::Closed { opens: Instant::now(), until: self.clock.now(), cause, misses });
                }
                let job = &q.jobs[&id];
                if job.sends < job.priority.send_budget() {
                    q.requeue_front(id);
                } else {
                    q.finish(id, Err(KiwoomError::Failed(failure.clone())));
                }
                None
            } else {
                match outcome {
                    Ok(page) => {
                        if shared_probe {
                            tracing::info!(api_id = api_id.as_str(), "확인 요청이 성공해 관문을 엽니다");
                            q.gate = Gate::Open;
                        }
                        if path_probe {
                            tracing::info!(api_id = api_id.as_str(), "확인 요청이 성공해 경로 관문을 엽니다");
                            q.path_gates.remove(&api_id);
                        }
                        q.finish(id, Ok(page));
                        None
                    }
                    Err(failure) if shared_probe && path_probe => {
                        if failure.policy().stop.closes_path_gate() {
                            q.gate = Gate::Open;
                            self.path_probe_failed(&mut q, id, failure)
                        } else {
                            q.path_gates.remove(&api_id);
                            self.probe_failed(&mut q, id, failure)
                        }
                    }
                    Err(failure) if shared_probe => self.probe_failed(&mut q, id, failure),
                    Err(failure) if path_probe => self.path_probe_failed(&mut q, id, failure),
                    Err(failure) => self.market_failed(&mut q, id, failure),
                }
            }
        };
        if let Some((waiters, err, pending)) = deferred_halt {
            self.auth.persist_auth_block_async(pending).await;
            for w in waiters {
                let _ = w.send(Err(err.clone()));
            }
        }
        self.wake.notify_one();
    }

    pub(super) fn finish_or_defer_halt(
        q: &mut Queue,
        id: u64,
        err: KiwoomError,
        pending_halt: Option<PendingAuthBlock>,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        match pending_halt {
            Some(pending) => Some((q.take_job_waiters(id), err, pending)),
            None => {
                q.finish(id, Err(err));
                None
            }
        }
    }

    pub(super) fn path_probe_failed(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let api_id = failure.api_id();
        let Some(Gate::Probing { misses, .. }) = q.path_gates.remove(&api_id) else {
            unreachable!("send_market이 경로 확인 요청임을 확인했다")
        };
        if failure.policy().stop.closes_path_gate() || failure.policy().stop.waits_for_second_answer() {
            let err = self.close_path_gate(q, failure, misses.saturating_add(1));
            q.finish(id, Err(err));
            return None;
        }
        self.market_failed(q, id, failure)
    }

    pub(super) fn probe_failed(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let Gate::Probing { cause, misses, .. } = std::mem::take(&mut q.gate) else {
            unreachable!("send_market이 확인 요청임을 확인했다")
        };
        let down_endpoint = failure.policy().stop.waits_for_second_answer().then(|| failure.api_id());
        let (err, pending_halt) = match (cause.policy().stop, failure.policy().stop) {
            (closed, again) if closed.closes_shared_gate() && again.closes_shared_gate() => (self.close_gate(q, failure, misses.saturating_add(1)), None),
            (_, again) if again.waits_for_second_answer() => (self.close_gate(q, failure, 0), None),
            (Stop::AuthGate, Stop::AuthGate) => {
                tracing::error!(api_id = failure.api_id().as_str(), "{failure}. 10분 뒤 확인도 실패해 조회와 토큰 발급을 멈춥니다");
                let pending_halt = self.auth.halt_in_memory(failure.clone(), self.clock.now());
                (KiwoomError::Stopped(failure), pending_halt)
            }
            _ => return self.market_failed(q, id, failure),
        };
        if let Some(endpoint) = down_endpoint {
            q.down.probe_unanswered(endpoint);
            q.probe_turn = Some(ProbeTurn { failed: endpoint, another_tr_waited: false });
        }
        Self::finish_or_defer_halt(q, id, err, pending_halt)
    }

    pub(super) fn requeue_after(self: &Arc<Self>, job: &mut Job, id: u64, delay: Duration) {
        job.state = JobState::Backoff;
        let inner = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            inner.lock().requeue_front(id);
            inner.wake.notify_one();
        });
    }

    pub(super) fn confirm_down(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        #[cfg(any(test, feature = "testing"))]
        let confirm_delay = q.retry_delay_override.unwrap_or(CONFIRM_DELAY);
        #[cfg(not(any(test, feature = "testing")))]
        let confirm_delay = CONFIRM_DELAY;
        let job = q.jobs.get_mut(&id).expect("send_market이 확인했다");
        match q.down.seen_down(failure.api_id(), job.confirming, Instant::now()) {
            DownVerdict::AskAgain if job.sends < job.priority.send_budget() => {
                tracing::warn!(api_id = failure.api_id().as_str(), "{failure}. 한 번뿐이라 관문을 닫지 않고 잠시 뒤 다시 보냅니다");
                job.confirming = true;
                self.requeue_after(job, id, confirm_delay);
                None
            }
            DownVerdict::AskAgain | DownVerdict::ThisRequest => {
                q.finish(id, Err(KiwoomError::Failed(failure)));
                None
            }
            DownVerdict::Endpoint => {
                let err = self.close_path_gate(q, failure, 0);
                q.finish(id, Err(err));
                None
            }
            DownVerdict::Upstream => {
                let (err, pending_halt) = self.settle(q, failure);
                Self::finish_or_defer_halt(q, id, err, pending_halt)
            }
        }
    }

    pub(super) fn market_failed(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let api_id = failure.api_id().as_str();
        match failure.category() {
            Category::RateLimit => tracing::warn!(api_id, "요청 개수 초과 응답을 받았습니다. 이 TR만 창이 비는 시각까지 붙잡고 대기열 전체는 멈추지 않습니다"),
            Category::InvalidRequest | Category::BatchLimit => tracing::error!(api_id, "{failure}. 우리 코드의 버그입니다"),
            _ => {}
        }
        #[cfg(any(test, feature = "testing"))]
        let retry_delay_override = q.retry_delay_override;
        let job = q.jobs.get_mut(&id).expect("send_market이 확인했다");
        if failure.policy().stop.waits_for_second_answer() {
            return self.confirm_down(q, id, failure);
        }
        let resend = match failure.policy().retry {
            _ if job.sends >= job.priority.send_budget() => {
                tracing::warn!(api_id, sends = job.sends, "요청 하나의 전송 예산을 다 썼습니다");
                false
            }
            Retry::Never => false,
            Retry::AfterPause => {
                job.rate_limited += 1;
                let again = job.rate_limited < MAX_RATE_LIMITED;
                if !again {
                    tracing::warn!(api_id, "요청 개수 초과가 세 번이라 실패로 돌려줍니다");
                }
                again
            }
            Retry::RefreshTokenOnce => {
                tracing::error!(api_id, "토큰 무효 응답을 받았습니다. 토큰을 스스로 다시 받지 않고 이 키의 조회와 토큰 발급을 멈춥니다. 사용자가 다시 연결해야 합니다");
                let pending_halt = self.auth.halt_in_memory(failure.clone(), self.clock.now());
                return Self::finish_or_defer_halt(q, id, KiwoomError::Stopped(failure), pending_halt);
            }
            Retry::Backoff => {
                if let Some(&default_delay) = job.priority.retry_delays().get(job.transport_failures) {
                    #[cfg(any(test, feature = "testing"))]
                    let delay = retry_delay_override.unwrap_or(default_delay);
                    #[cfg(not(any(test, feature = "testing")))]
                    let delay = default_delay;
                    job.transport_failures += 1;
                    self.requeue_after(job, id, delay);
                    return None;
                }
                false
            }
        };
        if resend {
            q.requeue_front(id);
            None
        } else {
            let (err, pending_halt) = self.settle(q, failure);
            Self::finish_or_defer_halt(q, id, err, pending_halt)
        }
    }
}

pub(super) fn path_gated(until: KstTime, cause: &Failure) -> KiwoomError {
    let cause = if cause.policy().stop.waits_for_second_answer() { GateCause::EndpointDown(cause.clone()) } else { GateCause::Failure(cause.clone()) };
    KiwoomError::Gated { until, cause }
}

fn judge_market(api_id: Endpoint, priority: Priority, res: Result<HttpResponse, TransportError>, started: Instant) -> Result<RawPage, Failure> {
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let resp = match res {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(api_id = api_id.as_str(), ?priority, elapsed_ms, error = %e, "키움에 닿지 못했습니다");
            return Err(Failure::transport(api_id, e));
        }
    };
    let judged = error::judge(api_id, resp.status, &resp.body);
    let failed = judged.as_ref().err();
    tracing::info!(
        api_id = api_id.as_str(),
        ?priority,
        elapsed_ms,
        http = resp.status,
        category = ?failed.map(Failure::category),
        return_code = ?failed.and_then(Failure::return_code),
        detail = ?failed.and_then(Failure::detail),
        reason = ?failed.and_then(Failure::vendor_reason),
        "키움 조회"
    );
    judged.map(|envelope| {
        let continues_without_key = resp.next_key.as_deref() == Some(super::super::transport::NEXT_KEY_ABSENT);
        RawPage { body: resp.body.into(), next: resp.next_key.filter(|key| key != super::super::transport::NEXT_KEY_ABSENT).map(ContKey), continues_without_key, envelope }
    })
}

