use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use broker_core::health::{Admission as JudgedAdmission, Evidence, Jitter, Witness};
use contract::Broker;
use domain::KstTime;
use kis_core::classify::{kis_fault_evidence, kis_served};
use tokio::sync::{Notify, oneshot};
use tokio::time::{Instant, sleep, sleep_until};

use super::api::KisEndpoint;
use super::auth::{AuthError, Halt, KisAuth, TokenLease};
use super::error::{Category, Failure, Policy, judge_market};
use super::token_file::FileError;
use super::transport::{HttpRequest, Method, Transport, TransportError};
use crate::config::Secret;
use crate::market_source::health::{GateScope, QueryJudge, StreamLedger};

pub const KIS_PER_SECOND_LIMIT: u32 = 15;
const SEND_WINDOW: Duration = Duration::from_secs(1);
const WINDOW_MARGIN: Duration = Duration::from_millis(50);
const SCREEN_RESERVED_SLOTS: u32 = 2;
const SCREEN_ACTIVITY_SPAN: Duration = Duration::from_secs(10);
const MAX_RATE_LIMITED: u8 = 3;
const UNKNOWN_GATE_STEPS: [Duration; 3] = [Duration::from_secs(30), Duration::from_secs(5 * 60), Duration::from_secs(30 * 60)];
const CUSTOMER_TYPE_PERSONAL: &str = "P";
const MORE_PAGES: [&str; 2] = ["F", "M"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Priority {
    Order,
    Screen,
    ScreenBulk,
    Recovery,
    Background,
}

const PRIORITIES: [Priority; 5] = [Priority::Order, Priority::Screen, Priority::ScreenBulk, Priority::Recovery, Priority::Background];

impl Priority {
    fn lane(self) -> usize {
        self as usize
    }

    fn uses_reserved_slots(self) -> bool {
        matches!(self, Priority::Order | Priority::Screen)
    }
}

pub type Admission = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone)]
pub struct SendOnce {
    pub transmitted: Arc<std::sync::atomic::AtomicBool>,
    pub admit: Admission,
}

impl SendOnce {
    pub fn new(admit: Admission) -> SendOnce {
        SendOnce { transmitted: Arc::default(), admit }
    }

    pub fn happened(&self) -> bool {
        self.transmitted.load(std::sync::atomic::Ordering::SeqCst)
    }
}

impl fmt::Debug for SendOnce {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SendOnce").field("transmitted", &self.happened()).finish_non_exhaustive()
    }
}

#[derive(Debug, Clone)]
pub struct KisRequest {
    pub api: KisEndpoint,
    pub query: Vec<(&'static str, String)>,
    pub next_page: bool,
    pub priority: Priority,
    pub body: Option<Secret<String>>,
    pub once: Option<SendOnce>,
}

impl KisRequest {
    pub fn new(api: impl Into<KisEndpoint>, query: Vec<(&'static str, String)>, priority: Priority) -> Self {
        KisRequest { api: api.into(), query, next_page: false, priority, body: None, once: None }
    }

    pub fn write_once(api: impl Into<KisEndpoint>, body: Secret<String>, once: SendOnce) -> Self {
        KisRequest { api: api.into(), query: Vec::new(), next_page: false, priority: Priority::Order, body: Some(body), once: Some(once) }
    }

    pub fn next_page(self) -> Self {
        KisRequest { next_page: true, ..self }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KisPage {
    pub body: Arc<str>,
    pub more: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KisError {
    Failed(Failure),
    Gated { until: KstTime },
    PathClosed { failure: Failure, until: KstTime },
    Stopped(Failure),
    TokenFile(FileError),
    TokenNotSupplied,
    Transport(TransportError),
    BadTokenResponse,
    QueueGone,
    NotAdmitted,
}

impl fmt::Display for KisError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KisError::Failed(failure) | KisError::Stopped(failure) => failure.fmt(f),
            KisError::Gated { .. } => f.write_str("한투 토큰 발급 간격(10분)이 지날 때까지 요청하지 않습니다"),
            KisError::PathClosed { failure, .. } => write!(f, "한투 요청을 잠시 보내지 않습니다. 마지막 실패: {failure}"),
            KisError::TokenFile(e) => write!(f, "한투 토큰 파일: {e}"),
            KisError::TokenNotSupplied => f.write_str("한투 접근토큰이 아직 전달되지 않았거나 다시 받아야 합니다"),
            KisError::Transport(e) => write!(f, "한투 요청 실패: {e}"),
            KisError::BadTokenResponse => f.write_str("한투 인증 응답에서 값을 읽지 못했습니다"),
            KisError::QueueGone => f.write_str("한투 요청 대기열이 요청을 끝내지 못했습니다"),
            KisError::NotAdmitted => f.write_str("주문 사용이 꺼져 한투에 보내지 않았습니다"),
        }
    }
}

impl std::error::Error for KisError {}

impl From<AuthError> for KisError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::Halted(Halt::Rejected(failure)) => KisError::Stopped(failure),
            AuthError::Halted(Halt::TokenFileUnreadable(e)) | AuthError::NotRecorded(e) => KisError::TokenFile(e),
            AuthError::IssueInterval { retry_at } => KisError::Gated { until: retry_at },
            AuthError::IssueDisabled => KisError::TokenNotSupplied,
            AuthError::Transport(e) => KisError::Transport(e),
            AuthError::Failed(failure) => KisError::Failed(failure),
            AuthError::BadResponse => KisError::BadTokenResponse,
        }
    }
}

type JobResult = Result<KisPage, KisError>;

static NEXT_WRITE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Clone, PartialEq, Eq, Hash)]
struct DedupeKey {
    api: KisEndpoint,
    query: Vec<(&'static str, String)>,
    next_page: bool,
    write: Option<u64>,
}

impl DedupeKey {
    fn of(request: &KisRequest) -> Self {
        let mut query = request.query.clone();
        query.sort();
        let write = request.once.is_some().then(|| NEXT_WRITE.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        DedupeKey { api: request.api, query, next_page: request.next_page, write }
    }
}

#[derive(Default)]
struct Window {
    sent: VecDeque<Instant>,
    held_until: Option<Instant>,
    last_screen_send: Option<Instant>,
}

impl Window {
    fn span() -> Duration {
        SEND_WINDOW + WINDOW_MARGIN
    }

    fn reserved_slots() -> u32 {
        SCREEN_RESERVED_SLOTS.min(KIS_PER_SECOND_LIMIT.saturating_sub(1))
    }

    fn forget_expired(&mut self, now: Instant) {
        while self.sent.front().is_some_and(|&t| t + Self::span() <= now) {
            self.sent.pop_front();
        }
    }

    fn slot_free_at(&self, now: Instant, cap: u32) -> Option<Instant> {
        let cap = cap.max(1) as usize;
        let first_live = self.sent.partition_point(|&t| t + Self::span() <= now);
        let live = self.sent.len() - first_live;
        (live >= cap).then(|| self.sent[first_live + live - cap] + Self::span())
    }

    fn screen_active_until(&self, now: Instant) -> Option<Instant> {
        self.last_screen_send.map(|t| t + SCREEN_ACTIVITY_SPAN).filter(|&until| until > now)
    }

    fn ready_at(&self, now: Instant, priority: Priority) -> Option<Instant> {
        let full = self.slot_free_at(now, KIS_PER_SECOND_LIMIT);
        let ready = match self.screen_active_until(now).filter(|_| !priority.uses_reserved_slots()) {
            Some(reserve_lifts) => self.slot_free_at(now, KIS_PER_SECOND_LIMIT - Self::reserved_slots()).map(|beyond_reserve| beyond_reserve.min(reserve_lifts.max(full.unwrap_or(now)))),
            None => full,
        };
        ready.into_iter().chain(self.held_until).max().filter(|&r| r > now)
    }

    fn record(&mut self, now: Instant, priority: Priority) -> Instant {
        self.forget_expired(now);
        let oldest = self.sent.front().copied().unwrap_or(now);
        self.sent.push_back(now);
        if priority.uses_reserved_slots() {
            self.last_screen_send = Some(now);
        }
        oldest
    }

    fn hold_until_oldest_leaves(&mut self, oldest_at_send: Instant) {
        self.held_until = self.held_until.into_iter().chain([oldest_at_send + Self::span()]).max();
    }
}

#[derive(Default)]
struct Scheduler {
    lanes: [VecDeque<u64>; 5],
    window: Window,
    next_ticket: u64,
}

enum Decision {
    Granted { oldest_in_window: Instant },
    WaitUntil(Option<Instant>),
}

impl Scheduler {
    fn decide(&mut self, ticket: u64, priority: Priority, now: Instant) -> Decision {
        self.window.forget_expired(now);
        let outranking = PRIORITIES.iter().find(|&&p| self.lanes[p.lane()].front().is_some() && self.window.ready_at(now, p).is_none());
        let is_head = self.lanes[priority.lane()].front() == Some(&ticket);
        match outranking {
            Some(&best) if best == priority && is_head => {
                self.lanes[priority.lane()].pop_front();
                Decision::Granted { oldest_in_window: self.window.record(now, priority) }
            }
            _ if is_head => Decision::WaitUntil(self.window.ready_at(now, priority)),
            _ => Decision::WaitUntil(None),
        }
    }

    fn leave(&mut self, ticket: u64, priority: Priority) {
        self.lanes[priority.lane()].retain(|&t| t != ticket);
    }
}

struct PathGate {
    failure: Failure,
    until: Instant,
    closes: usize,
    probing: bool,
}

impl PathGate {
    fn closed(&self, now: Instant) -> bool {
        self.probing || now < self.until
    }

    fn rejection(&self, now: Instant, wall: KstTime) -> KisError {
        Self::rejection_until(self.failure.clone(), self.until, now, wall)
    }

    fn rejection_until(failure: Failure, until: Instant, now: Instant, wall: KstTime) -> KisError {
        let wait_secs = until.saturating_duration_since(now).as_millis().div_ceil(1000).max(1);
        KisError::PathClosed { failure, until: wall.plus_secs(wait_secs as i64) }
    }
}

struct Probe<'a> {
    inner: &'a Inner,
    api: KisEndpoint,
}

impl Drop for Probe<'_> {
    fn drop(&mut self) {
        if let Some(gate) = self.inner.gates().get_mut(&self.api) {
            gate.probing = false;
        }
    }
}

struct QueryHealth {
    judge: QueryJudge,
    failures: HashMap<KisEndpoint, Failure>,
}

struct SplitMix(u64);

impl Jitter for SplitMix {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((mixed ^ (mixed >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn witness_of(api: KisEndpoint) -> Witness {
    Witness(api.tr_id().bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)))
}

enum QueryOutcome {
    Resend(Duration),
    Settled,
}

struct Inner {
    transport: Arc<dyn Transport>,
    auth: KisAuth,
    health: Mutex<QueryHealth>,
    stream: StreamLedger,
    scheduler: Mutex<Scheduler>,
    changed: Notify,
    merged: Mutex<HashMap<DedupeKey, Vec<oneshot::Sender<JobResult>>>>,
    gates: Mutex<HashMap<KisEndpoint, PathGate>>,
}

#[derive(Clone)]
pub struct KisRest(Arc<Inner>);

impl fmt::Debug for KisRest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KisRest").field("auth", &self.0.auth).finish_non_exhaustive()
    }
}

struct Waiting<'a> {
    inner: &'a Inner,
    ticket: u64,
    priority: Priority,
    granted: bool,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        if !self.granted {
            self.inner.scheduler.lock().expect("대기열 잠금").leave(self.ticket, self.priority);
            self.inner.changed.notify_waiters();
        }
    }
}

impl KisRest {
    pub fn new(transport: Arc<dyn Transport>, auth: KisAuth) -> Self {
        let origin = Instant::now();
        let started = auth.now();
        let judge = QueryJudge::new(Broker::Kis, origin.into_std(), started.unix().saturating_mul(1000));
        let stream = StreamLedger::new(Broker::Kis, started);
        stream.expect_traffic(false, started);
        let health = Mutex::new(QueryHealth { judge, failures: HashMap::new() });
        KisRest(Arc::new(Inner { transport, auth, health, stream, scheduler: Mutex::default(), changed: Notify::new(), merged: Mutex::default(), gates: Mutex::default() }))
    }

    pub fn stream_health(&self) -> &StreamLedger {
        &self.0.stream
    }

    pub fn auth(&self) -> &KisAuth {
        &self.0.auth
    }

    pub fn gated(&self, api: impl Into<KisEndpoint>) -> Option<Failure> {
        let now = Instant::now();
        let api = api.into();
        self.0.gates().get(&api).filter(|gate| gate.closed(now)).map(|gate| gate.failure.clone()).or_else(|| match self.0.held_by_judgement(api, now)? {
            KisError::PathClosed { failure, .. } => Some(failure),
            _ => None,
        })
    }

    fn rejected_by_gate(&self, api: KisEndpoint) -> Option<KisError> {
        let now = Instant::now();
        self.0.gates().get(&api).filter(|gate| gate.closed(now)).map(|gate| gate.rejection(now, self.0.auth.now())).or_else(|| self.0.held_by_judgement(api, now))
    }

    pub async fn call(&self, request: KisRequest) -> Result<KisPage, KisError> {
        if request.once.is_none()
            && let Some(rejection) = self.rejected_by_gate(request.api)
        {
            return Err(rejection);
        }
        let key = DedupeKey::of(&request);
        let (tx, rx) = oneshot::channel();
        let leads = {
            let mut merged = self.0.merged.lock().expect("합치기 잠금");
            match merged.get_mut(&key) {
                Some(waiters) => {
                    waiters.push(tx);
                    false
                }
                None => {
                    merged.insert(key.clone(), vec![tx]);
                    true
                }
            }
        };
        if leads {
            let inner = self.0.clone();
            tokio::spawn(async move {
                let result = inner.execute(&key, &request).await;
                inner.finish(&key, result);
            });
        }
        rx.await.unwrap_or(Err(KisError::QueueGone))
    }
}

impl Inner {
    fn gates(&self) -> MutexGuard<'_, HashMap<KisEndpoint, PathGate>> {
        self.gates.lock().expect("경로 관문 잠금")
    }

    fn pass_gate(&self, api: KisEndpoint) -> Result<Option<Probe<'_>>, KisError> {
        let now = Instant::now();
        match self.gates().get_mut(&api) {
            None => Ok(None),
            Some(gate) if gate.closed(now) => Err(gate.rejection(now, self.auth.now())),
            Some(gate) => {
                gate.probing = true;
                Ok(Some(Probe { inner: self, api }))
            }
        }
    }

    fn held_by_judgement(&self, api: KisEndpoint, now: Instant) -> Option<KisError> {
        let health = self.health.lock().expect("조회 판정 잠금");
        let until = Instant::from_std(health.judge.held_until(witness_of(api), now.into_std())?);
        let failure = health.failures.get(&api).or_else(|| health.failures.values().next())?.clone();
        Some(PathGate::rejection_until(failure, until, now, self.auth.now()))
    }

    fn admit_by_judgement(&self, api: KisEndpoint, now: Instant) -> Result<(), KisError> {
        let mut health = self.health.lock().expect("조회 판정 잠금");
        let at = now.into_std();
        match health.judge.hold_probe(witness_of(api), at) {
            JudgedAdmission::Allow | JudgedAdmission::Probe => Ok(()),
            JudgedAdmission::Hold { until } => {
                let until = until.map_or(now + Duration::from_secs(1), |until| Instant::from_std(health.judge.instant(until)));
                match health.failures.get(&api).or_else(|| health.failures.values().next()).cloned() {
                    Some(failure) => Err(PathGate::rejection_until(failure, until, now, self.auth.now())),
                    None => Ok(()),
                }
            }
        }
    }

    fn judge(&self, api: KisEndpoint, failure: Option<&Failure>, now: Instant, jitter: &mut SplitMix) -> QueryOutcome {
        let mut health = self.health.lock().expect("조회 판정 잠금");
        let at = health.judge.mono(now.into_std());
        let witness = witness_of(api);
        let evidence = match failure {
            None => kis_served(witness, at),
            Some(failure) if failure.category() == Category::Unknown => return QueryOutcome::Settled,
            Some(failure) => kis_fault_evidence(failure, witness, at).unwrap_or_else(|| kis_served(witness, at)),
        };
        if evidence.outcome == broker_core::health::EvidenceOutcome::Served {
            health.failures.remove(&api);
        } else if let Some(failure) = failure {
            health.failures.insert(api, failure.clone());
        }
        let verdict = health.judge.observe(evidence, jitter);
        match (verdict.decision.gate, verdict.decision.resend_after) {
            (GateScope::Open, Some(after)) => QueryOutcome::Resend(after),
            _ => QueryOutcome::Settled,
        }
    }

    fn judge_transport_fault(&self, api: KisEndpoint, now: Instant, jitter: &mut SplitMix) -> QueryOutcome {
        let mut health = self.health.lock().expect("조회 판정 잠금");
        let at = health.judge.mono(now.into_std());
        let verdict = health.judge.observe(Evidence::weak_fault(witness_of(api), at), jitter);
        match (verdict.decision.gate, verdict.decision.resend_after) {
            (GateScope::Open, Some(after)) => QueryOutcome::Resend(after),
            _ => QueryOutcome::Settled,
        }
    }

    fn close_gate(&self, api: KisEndpoint, failure: Failure, probed: bool, steps: &[Duration]) {
        let now = Instant::now();
        let mut gates = self.gates();
        let closes = match gates.get(&api) {
            Some(_) if !probed => return,
            Some(gate) if gate.failure.category() == failure.category() => (gate.closes + 1).min(steps.len() - 1),
            _ => 0,
        };
        gates.insert(api, PathGate { failure, until: now + steps[closes], closes, probing: false });
    }

    fn open_gate(&self, api: KisEndpoint) {
        self.gates().remove(&api);
    }

    fn finish(&self, key: &DedupeKey, result: JobResult) {
        let waiters = self.merged.lock().expect("합치기 잠금").remove(key).unwrap_or_default();
        for waiter in waiters {
            let _ = waiter.send(result.clone());
        }
    }

    fn abandoned(&self, key: &DedupeKey) -> bool {
        self.merged.lock().expect("합치기 잠금").get(key).is_none_or(|waiters| waiters.iter().all(oneshot::Sender::is_closed))
    }

    async fn admit(&self, priority: Priority) -> Instant {
        let ticket = {
            let mut scheduler = self.scheduler.lock().expect("대기열 잠금");
            let ticket = scheduler.next_ticket;
            scheduler.next_ticket += 1;
            scheduler.lanes[priority.lane()].push_back(ticket);
            ticket
        };
        let mut waiting = Waiting { inner: self, ticket, priority, granted: false };
        loop {
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let decision = self.scheduler.lock().expect("대기열 잠금").decide(ticket, priority, Instant::now());
            match decision {
                Decision::Granted { oldest_in_window } => {
                    waiting.granted = true;
                    self.changed.notify_waiters();
                    return oldest_in_window;
                }
                Decision::WaitUntil(Some(at)) => {
                    tokio::select! {
                        _ = sleep_until(at) => {}
                        _ = &mut notified => {}
                    }
                }
                Decision::WaitUntil(None) => notified.await,
            }
        }
    }

    fn hold_window(&self, oldest_in_window: Instant) {
        self.scheduler.lock().expect("대기열 잠금").window.hold_until_oldest_leaves(oldest_in_window);
        self.changed.notify_waiters();
    }

    fn build(&self, request: &KisRequest, lease: &TokenLease) -> HttpRequest {
        let mut headers = self.auth.app_headers();
        headers.push(("authorization", Secret::new(format!("Bearer {}", lease.token.expose()))));
        headers.push(("tr_id", Secret::new(request.api.tr_id().to_owned())));
        headers.push(("custtype", Secret::new(CUSTOMER_TYPE_PERSONAL.to_owned())));
        headers.push(("tr_cont", Secret::new(if request.next_page { "N" } else { "" }.to_owned())));
        let method = if request.body.is_some() { Method::Post } else { Method::Get };
        HttpRequest { method, path: request.api.path(), headers, query: request.query.clone(), body: request.body.clone() }
    }

    async fn execute(&self, key: &DedupeKey, request: &KisRequest) -> JobResult {
        let mut rate_limited = 0_u8;
        let mut reissued = false;
        let mut resent = false;
        let mut probe = None;
        let mut admitted = false;
        let mut jitter = SplitMix(self.health.lock().expect("조회 판정 잠금").judge.mono(Instant::now().into_std()).since_origin().as_nanos() as u64 ^ NEXT_WRITE.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        loop {
            if self.abandoned(key) {
                return Err(KisError::QueueGone);
            }
            if request.once.as_ref().is_some_and(|once| !(once.admit)()) {
                return Err(KisError::NotAdmitted);
            }
            let _ = self.auth.token().await?;
            let oldest_in_window = self.admit(request.priority).await;
            let lease = self.auth.token().await?;
            if request.once.as_ref().is_some_and(|once| !(once.admit)()) {
                return Err(KisError::NotAdmitted);
            }
            if request.once.is_none() && !admitted {
                admitted = true;
                self.admit_by_judgement(request.api, Instant::now())?;
            }
            if request.once.is_none() && probe.is_none() {
                probe = self.pass_gate(request.api)?;
            }
            if let Some(once) = &request.once {
                once.transmitted.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            let response = match self.transport.send(self.build(request, &lease)).await {
                Ok(response) => response,
                Err(error) if request.once.is_none() => {
                    match self.judge_transport_fault(request.api, Instant::now(), &mut jitter) {
                        QueryOutcome::Resend(after) if !resent => {
                            resent = true;
                            sleep(after).await;
                            continue;
                        }
                        _ => return Err(KisError::Transport(error)),
                    }
                }
                Err(error) => return Err(KisError::Transport(error)),
            };
            let Some(failure) = judge_market(response.status, &response.body) else {
                if request.once.is_none() {
                    self.judge(request.api, None, Instant::now(), &mut jitter);
                }
                self.open_gate(request.api);
                let more = response.tr_cont.as_deref().is_some_and(|flag| MORE_PAGES.contains(&flag));
                return Ok(KisPage { body: response.body.into(), more });
            };
            tracing::warn!(api = ?request.api, category = ?failure.category(), code = failure.code(), status = failure.status(), "한투가 요청을 받아들이지 않았습니다");
            let verdict = if request.once.is_none() { self.judge(request.api, Some(&failure), Instant::now(), &mut jitter) } else { QueryOutcome::Settled };
            match failure.policy() {
                Policy::RetryAtWindowEnd => {
                    rate_limited += 1;
                    if rate_limited >= MAX_RATE_LIMITED {
                        return Err(KisError::Failed(failure));
                    }
                    self.hold_window(oldest_in_window);
                }
                Policy::ReissueOnce | Policy::ResendThenGatePath | Policy::GatePath if request.once.is_some() => {
                    if failure.policy() == Policy::ReissueOnce {
                        self.auth.invalidate(lease.generation);
                    }
                    return Err(KisError::Failed(failure));
                }
                Policy::ReissueOnce if !reissued => {
                    reissued = true;
                    self.auth.invalidate(lease.generation);
                }
                Policy::ReissueOnce if self.auth.is_supplied() => {
                    self.auth.invalidate(lease.generation);
                    return Err(KisError::Failed(failure));
                }
                Policy::ReissueOnce | Policy::HaltAll => {
                    self.auth.halt(failure.clone());
                    return Err(KisError::Stopped(failure));
                }
                Policy::ResendThenGatePath => match verdict {
                    QueryOutcome::Resend(after) if !resent => {
                        resent = true;
                        sleep(after).await;
                    }
                    _ => return Err(KisError::Failed(failure)),
                },
                Policy::GatePath => {
                    self.close_gate(request.api, failure.clone(), probe.is_some(), &UNKNOWN_GATE_STEPS);
                    return Err(KisError::Failed(failure));
                }
                Policy::FailRequest => {
                    self.open_gate(request.api);
                    return Err(KisError::Failed(failure));
                }
                Policy::WaitIssueInterval | Policy::FailRegistration | Policy::CloseSession => return Err(KisError::Failed(failure)),
            }
        }
    }
}
