//! 키움 조회 대기열(backend.md §4.2, §4.3). 서버 전체의 키움 REST 요청은 여기 한 곳에서 나간다.
//!
//! - TR(api-id)마다 최근 1초 전송 수를 센다. 시작 한도(실전 기본 5·지정 19개 TR 3, 모의 1) 미만이면 곧바로 보내고, 찼으면 창 안 가장 오래된 전송 + 1초 + 여유(`WINDOW_MARGIN`)에 보낸다. TR 사이에는 간격이 없다.
//!   토큰 발급, 다시 보내기, 연속조회 페이지도 같은 창에 센다.
//! - `with_total_per_second`로 켜면 TR별 창과 별개로 모든 TR의 합계 창도 지킨다. 기본은 꺼져 있다. 꺼져 있어도 키 전체의 초당 전송 최댓값은 센다.
//! - 제한 응답은 그 TR만 창이 비는 시각까지 붙잡고 같은 요청을 그때 다시 보낸다. 응답의 `유량=N`이 그 TR의 한도가 된다. 대기열 전체는 멈추지 않는다.
//! - 1분마다 TR별 전송·제한 응답·다시 보낸 수와 창 때문에 기다린 가장 긴 시간을 로그 한 줄씩 남긴다.
//! - 시험용 손잡이(`with_send_spacing`)로 만든 대기열은 창 대신 모든 전송 사이 최소 간격을 둔다. 모의투자는 거기에 같은 TR 1초를 더한다.
//! - 토큰 발급이 먼저 나가고, 그다음 `Order` > `Screen` > `ScreenBulk` > `Recovery` > `Background` 순서다.
//! - 토큰은 보내는 순간에 읽는다(D16). 대기 중인 요청은 토큰을 쥐고 있지 않다.


mod auth;
mod dispatch;
mod queue;
#[cfg(test)]
mod tests;

pub use auth::{Access, GateCause, IssuePause, KiwoomError, Shown};
pub use queue::{GateReport, GateView, MinuteUsage, PathGateReport, TrUsage, Usage};
use auth::IssueRun;
use dispatch::{queue_gone, report_counters, run, tick_upstream};
use queue::{DedupeKey, Dispatch, Gate, Pacing, Queue, RateWindows, SendWindow};
#[cfg(any(test, feature = "testing"))]
pub use queue::{QueueDepth, QueueHold};

use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::{Notify, oneshot, watch};

use super::api::{Endpoint, MarketRequest};
use super::auth::{BeginIssueError, BeginRevokeError, Halt, KiwoomAuth, MIN_ISSUE_INTERVAL_SECS, PendingAuthBlock, TokenGen};
use super::down_record::{DownRecord, DownVerdict};
use super::error::{self, CONFIRM_DELAY, Category, Failure, Note, Retry, Stop, Surface};
use super::token_file::FileError;
use super::upstream::{self, Upstream, UpstreamNotice};
use crate::market_source::health::{HealthPhase, REST_POLICY, SourceHealthReport, Witness};
use super::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use super::wire::TokenResponse;
use browser_contract::{ApiErrorCode, ApiErrorReason, KiwoomEnvironment, LinkClosure, UnixSeconds};
use market_time::Clock;
use kiwoom_core::secret::Secret;
use crate::pause_gate::{Pause, PauseGate};
use domain::KstTime;


pub(super) const SEND_WINDOW: Duration = Duration::from_secs(1);
pub(super) const WINDOW_MARGIN: Duration = Duration::from_millis(50);
pub(super) const REAL_SENDS_PER_WINDOW: u32 = broker_core::limit::REAL_SENDS_PER_WINDOW;
pub(super) const MOCK_SENDS_PER_WINDOW: u32 = 1;
pub(super) const MOCK_SAME_TR_SPACING: Duration = Duration::from_secs(1);
pub(super) const SCREEN_RESERVED_SLOTS: u32 = 2;
pub(super) const SCREEN_ACTIVITY_SPAN: Duration = Duration::from_secs(10);
pub(super) const MAX_RATE_LIMITED: u8 = 3;
pub(super) const COUNTER_REPORT_PERIOD: Duration = Duration::from_secs(60);
pub(super) const SCREEN_RETRY_DELAYS: &[Duration] = &[Duration::from_millis(500)];
pub(super) const OTHER_RETRY_DELAYS: &[Duration] = &[Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4)];
pub(super) const SCREEN_SEND_BUDGET: u8 = 4;
pub(super) const OTHER_SEND_BUDGET: u8 = 6;
pub(super) const GATE_WAIT: Duration = Duration::from_secs(30);
pub(super) const PROBE_YIELD: Duration = Duration::from_secs(30);
pub(super) const GATE_LONG_WAIT: Duration = Duration::from_secs(5 * 60);
pub(super) const GATE_MISSES_BEFORE_LONG_WAIT: u8 = 3;
pub(super) const PATH_GATE_WAITS: &[Duration] = &[
    Duration::from_secs(30),
    Duration::from_secs(5 * 60),
    Duration::from_secs(30 * 60),
];
pub(super) const AUTH_GATE_WAIT: Duration = Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64);
pub(super) const OUTAGE_JITTER_PERCENT: i32 = 20;
pub(super) const UPSTREAM_TICK: Duration = Duration::from_secs(5);
pub(super) const AUTH_8050_TEXT: &str = "지정단말기 인증에 실패했습니다. 공인 IP 미등록이거나 반복 발급 잠금입니다. \
     지금 공인 IP를 증권사 포털에 등록하세요. 반복 발급 잠금이면 포털에서 해제됐는지 확인하세요. \
     조회와 토큰 발급을 모두 멈췄습니다. 고친 뒤 시스템 설정에서 다시 연결하세요. 서버를 다시 켤 필요는 없습니다";
pub(super) const LONG_PATH_GATE_WAITS: &[Duration] = &[
    Duration::from_secs(30 * 60),
    Duration::from_secs(2 * 60 * 60),
    Duration::from_secs(6 * 60 * 60),
];


#[derive(Clone)]
pub struct Jitter(Arc<dyn Fn() -> i32 + Send + Sync>);

impl Jitter {
    pub fn random() -> Jitter {
        let span = (2 * OUTAGE_JITTER_PERCENT + 1) as u32;
        Jitter(Arc::new(move || getrandom::u32().map_or(0, |r| (r % span) as i32 - OUTAGE_JITTER_PERCENT)))
    }

    pub fn none() -> Jitter {
        Jitter::percent(0)
    }

    pub fn percent(offset: i32) -> Jitter {
        Jitter(Arc::new(move || offset))
    }

    fn spread(&self, wait: Duration) -> Duration {
        let percent = 100 + (self.0)().clamp(-OUTAGE_JITTER_PERCENT, OUTAGE_JITTER_PERCENT);
        wait * percent as u32 / 100
    }

    fn spread_later(&self, wait: Duration) -> Duration {
        let percent = 100 + (self.0)().clamp(-OUTAGE_JITTER_PERCENT, OUTAGE_JITTER_PERCENT).abs();
        wait * percent as u32 / 100
    }
}

pub(crate) fn spread_outage_wait(wait: Duration) -> Duration {
    Jitter::random().spread(wait)
}

impl Default for Jitter {
    fn default() -> Jitter {
        Jitter::random()
    }
}

pub use crate::market_source::Priority;

impl Priority {
    pub(super) fn lane(self) -> usize {
        self as usize
    }

    pub(super) fn send_budget(self) -> u8 {
        if matches!(self, Priority::Order | Priority::Screen | Priority::ScreenBulk) { SCREEN_SEND_BUDGET } else { OTHER_SEND_BUDGET }
    }

    pub(super) fn retry_delays(self) -> &'static [Duration] {
        if matches!(self, Priority::Screen | Priority::ScreenBulk) { SCREEN_RETRY_DELAYS } else { OTHER_RETRY_DELAYS }
    }

    pub(super) fn uses_reserved_slots(self) -> bool {
        matches!(self, Priority::Order | Priority::Screen)
    }
}

/// 응답 헤더가 `cont-yn: Y`일 때의 `next-key`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ContKey(String);

impl ContKey {
    pub fn new(s: impl Into<String>) -> Self {
        ContKey(s.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub use crate::market_source::MergeScope;

#[derive(Debug)]
pub struct Page<T> {
    pub body: T,
    pub next: Option<ContKey>,
    pub continues_without_key: bool,
}



struct Inner {
    transport: Arc<dyn Transport>,
    auth: KiwoomAuth,
    clock: Clock,
    pacing: Pacing,
    environment: KiwoomEnvironment,
    total_limit: Option<u32>,
    queue: Mutex<Queue>,
    wake: Notify,
    path_stopped: Notify,
    access: watch::Sender<Access>,
}

#[derive(Clone)]
pub struct KiwoomRest {
    inner: Arc<Inner>,
    _workers: Arc<Workers>,
}

struct Workers(Vec<tokio::task::JoinHandle<()>>);

impl Drop for Workers {
    fn drop(&mut self) {
        for worker in &self.0 {
            worker.abort();
        }
    }
}

impl fmt::Debug for KiwoomRest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KiwoomRest").field("auth", &self.inner.auth).finish_non_exhaustive()
    }
}


impl KiwoomRest {
    /// 보내는 태스크를 하나 띄운다. tokio 런타임 안에서 부른다.
    pub fn new(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock) -> Self {
        Self::for_environment(transport, auth, clock, KiwoomEnvironment::Real)
    }

    pub fn for_environment(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, environment: KiwoomEnvironment) -> Self {
        Self::start(transport, auth, clock, Pacing::PerTr, environment, None)
    }

    pub fn with_total_per_second(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, environment: KiwoomEnvironment, total_per_second: Option<u32>) -> Self {
        Self::start(transport, auth, clock, Pacing::PerTr, environment, total_per_second)
    }

    pub fn with_send_spacing(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, send_spacing: Duration) -> Self {
        Self::build(transport, auth, clock, send_spacing, KiwoomEnvironment::Real)
    }

    pub fn build(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, send_spacing: Duration, environment: KiwoomEnvironment) -> Self {
        Self::start(transport, auth, clock, Pacing::SharedSpacing(send_spacing), environment, None)
    }

    fn start(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, pacing: Pacing, environment: KiwoomEnvironment, total_limit: Option<u32>) -> Self {
        let rate_windows = RateWindows { total: total_limit.map(SendWindow::new), ..RateWindows::default() };
        let inner = Arc::new(Inner { transport, auth, clock, pacing, environment, total_limit, queue: Mutex::new(Queue { rate_windows, ..Queue::default() }), wake: Notify::new(), path_stopped: Notify::new(), access: watch::channel(Access::Open).0 });
        let workers = Workers(vec![tokio::spawn(run(inner.clone())), tokio::spawn(report_counters(inner.clone())), tokio::spawn(tick_upstream(inner.clone()))]);
        KiwoomRest { inner, _workers: Arc::new(workers) }
    }

    pub fn environment(&self) -> KiwoomEnvironment {
        self.inner.environment
    }

    pub fn same_lane(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.inner, &other.inner)
    }

    pub fn usage(&self) -> Usage {
        self.inner.usage()
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn hold_queue(&self) -> QueueHold {
        self.inner.lock().held = true;
        QueueHold(self.inner.clone())
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn dispatch_metrics(&self) -> (usize, usize) {
        self.inner.lock().metrics.snapshot()
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn set_retry_delay_override(&self, delay: Duration) {
        self.inner.lock().retry_delay_override = Some(delay);
    }

    pub fn pause_next_issue(&self) -> IssuePause {
        let (gate, pause) = PauseGate::new();
        self.inner.lock().pause_issue = Some(gate);
        IssuePause { inner: self.inner.clone(), pause: Some(pause) }
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn queue_depth(&self, api_id: impl Into<Endpoint>) -> QueueDepth {
        let api_id = api_id.into();
        let q = self.inner.lock();
        let mut queued = 0;
        let mut abandoned = 0;
        for id in q.lanes.iter().flatten() {
            let job = &q.jobs[id];
            if job.key.api_id == api_id {
                queued += 1;
                if job.is_abandoned() {
                    abandoned += 1;
                }
            }
        }
        QueueDepth { queued, abandoned }
    }

    pub fn auth(&self) -> &KiwoomAuth {
        &self.inner.auth
    }

    pub fn halted(&self) -> Option<KiwoomError> {
        self.inner.auth.halted().map(KiwoomError::from)
    }

    pub async fn until_halted(&self) -> KiwoomError {
        self.inner.auth.until_halted().await.into()
    }

    pub fn access(&self) -> Access {
        *self.inner.access.borrow()
    }

    pub fn watch_access(&self) -> watch::Receiver<Access> {
        self.inner.access.subscribe()
    }

    pub fn set_access(&self, access: Access) {
        if access == Access::Closed {
            self.inner.lock().upstream.forget_connect_issue_down();
        }
        self.inner.access.send_replace(access);
        self.inner.wake.notify_one();
    }

    pub fn blocked(&self) -> Option<KiwoomError> {
        let auth = &self.inner.auth;
        let now = self.inner.clock.now();
        if let Some(refusal) = self.inner.reader_refusal() {
            return Some(refusal);
        }
        self.halted().or_else(|| {
            let q = self.inner.lock();
            if q.issue != IssueRun::Idle || !auth.needs_issue(now) {
                return None;
            }
            q.stopped(Endpoint::ISSUE)
                .or_else(|| Some(KiwoomError::Gated { until: auth.issue_blocked_until(now)?, cause: GateCause::IssueInterval }))
        })
    }

    pub fn gate_until(&self) -> Option<KstTime> {
        match &self.inner.lock().gate {
            Gate::Closed { until, .. } => Some(*until),
            Gate::Open | Gate::Probing { .. } => None,
        }
    }

    pub fn stopped(&self, api_id: impl Into<Endpoint>) -> Option<KiwoomError> {
        self.inner.lock().stopped(api_id.into())
    }

    pub fn upstream_down_since(&self) -> Option<KstTime> {
        self.inner.lock().upstream.down_since()
    }

    pub fn upstream_down(&self) -> bool {
        self.inner.lock().upstream.down()
    }

    pub fn next_probe_in(&self) -> Option<Duration> {
        let now = self.inner.clock.now();
        self.inner.lock().upstream.probe_in(now)
    }

    pub fn gates(&self) -> GateReport {
        let q = self.inner.lock();
        let stopped = q.stopped_paths.iter().map(|(endpoint, failure)| PathGateReport {
            api_id: endpoint.as_str(),
            stopped: true,
            gate: GateView { reason: KiwoomError::Stopped(failure.clone()).shown().reason, until: None, probing: false },
        });
        let gated = q.path_gates.iter().filter_map(|(endpoint, gate)| gate.view().map(|gate| PathGateReport { api_id: endpoint.as_str(), stopped: false, gate }));
        let mut paths: Vec<PathGateReport> = stopped.chain(gated).collect();
        paths.sort_by_key(|path| (path.api_id, path.stopped));
        GateReport { shared: q.gate.view(), upstream_down_since: q.upstream.down_since().map(|since| UnixSeconds(since.unix())), paths }
    }

    pub fn health(&self) -> SourceHealthReport {
        let now = self.inner.clock.now();
        self.inner.lock().upstream.report(now)
    }

    pub fn watch_health(&self) -> watch::Receiver<HealthPhase> {
        self.inner.lock().upstream.watch()
    }

    pub fn upstream_notices(&self) -> tokio::sync::broadcast::Receiver<UpstreamNotice> {
        self.inner.lock().upstream.notices()
    }

    pub fn set_jitter(&self, jitter: Jitter) {
        self.inner.lock().jitter = jitter;
    }

    pub fn clear_stopped_paths(&self) {
        self.inner.lock().clear_stopped_paths(false);
        self.inner.wake.notify_one();
    }

    pub fn reset_stopped_paths_for_new_key(&self) {
        self.inner.lock().clear_stopped_paths(true);
        self.inner.wake.notify_one();
    }

    pub async fn until_stopped(&self, api_id: impl Into<Endpoint>) -> KiwoomError {
        let api_id = api_id.into();
        loop {
            let notified = self.inner.path_stopped.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if let Some(e) = self.stopped(api_id) {
                return e;
            }
            notified.await;
        }
    }

    pub async fn revoke_token(&self) -> Result<(), KiwoomError> {
        if let Some(refusal) = self.inner.access_refusal() {
            return Err(refusal);
        }
        let body = match self.inner.auth.begin_revoke_async().await {
            Ok(Some(body)) => body,
            Ok(None) => return Ok(()),
            Err(BeginRevokeError::Halted(halt)) => return Err(halt.into()),
            Err(BeginRevokeError::File(error)) => return Err(KiwoomError::TokenFile(error)),
        };
        self.inner.clone().revoke(body).await
    }

    /// 토큰을 새로 받는다. 만료가 가깝지 않으면 키움은 같은 토큰과 같은 만료 시각을 돌려주므로, 만료를 미루려면 먼저 `revoke_token`으로 폐기한다.
    pub async fn issue_token(&self) -> Result<TokenGen, KiwoomError> {
        if let Some(refusal) = self.inner.access_refusal() {
            return Err(refusal);
        }
        let (tx, rx) = oneshot::channel();
        {
            let mut q = self.inner.lock();
            let rebind_gen = self.inner.auth.rebind_gen();
            q.issue_waiters.push((rebind_gen, tx));
        }
        self.inner.wake.notify_one();
        rx.await.unwrap_or_else(|_| Err(queue_gone(Endpoint::ISSUE)))
    }

    /// 한 페이지를 받는다. `cont`가 있으면 그 연속조회 키로 다음 페이지를 받는다.
    pub async fn call<R: MarketRequest>(
        &self,
        req: &R,
        cont: Option<&ContKey>,
        priority: Priority,
        scope: MergeScope,
    ) -> Result<Page<R::Response>, KiwoomError> {
        let body = serde_json::to_string(req).expect("요청 타입은 언제나 직렬화된다");
        self.call_endpoint(Dispatch { endpoint: R::API_ID.into(), body, cont, priority, scope }, |response| req.answers(response)).await
    }

    pub(crate) async fn call_endpoint<T: serde::de::DeserializeOwned>(&self, call: Dispatch<'_>, answers: impl FnOnce(&T) -> bool) -> Result<Page<T>, KiwoomError> {
        let Dispatch { endpoint, body, cont, priority, scope } = call;
        let key = DedupeKey { scope, api_id: endpoint, body, cont: cont.cloned() };
        let rx = self.inner.enqueue(key, priority);
        let raw = rx.await.unwrap_or_else(|_| Err(queue_gone(endpoint)))?;
        let note = match serde_json::from_str::<T>(&raw.body) {
            Ok(body) if answers(&body) => {
                self.inner.forgive_long_path_strikes(endpoint);
                return Ok(Page { body, next: raw.next, continues_without_key: raw.continues_without_key });
            }
            Ok(_) => Note::AnotherRequestsAnswer,
            Err(e) => Note::Schema { line: e.line(), column: e.column() },
        };
        tracing::error!(api_id = endpoint.as_str(), %note, "키움 응답을 읽지 못했습니다");
        let failure = Failure::schema(endpoint, raw.envelope, note);
        let (err, pending_halt) = self.inner.settle(&mut self.inner.lock(), failure);
        if let Some(pending) = pending_halt {
            self.inner.auth.persist_auth_block_async(pending).await;
        }
        Err(err)
    }
}

pub fn same_tr_burst_duration(calls: usize) -> Duration {
    let windows_after_the_first = calls.div_ceil(REAL_SENDS_PER_WINDOW as usize).saturating_sub(1);
    (SEND_WINDOW + WINDOW_MARGIN) * windows_after_the_first as u32
}


impl Inner {
    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().expect("대기열 잠금")
    }

}

#[cfg(any(test, feature = "testing"))]
pub mod testing {
    //! 가짜 전송. 보낸 요청을 기록하고, 응답은 테스트가 준 함수가 만든다.

    use std::sync::Mutex;
    use std::time::Duration;

    use futures::future::BoxFuture;
    use tokio::time::Instant;

    pub use super::super::api::ApiId;
    use super::super::api::Endpoint;
    use super::super::transport::{HttpRequest, HttpResponse, Transport, TransportError};
    use crate::pause_gate::{Pause, PauseGate};

    #[derive(Debug, Clone)]
    pub struct Sent {
        pub at: Instant,
        pub api_id: Endpoint,
        pub token: Option<String>,
        pub cont: Option<String>,
        pub body: String,
    }

    type Handler = Box<dyn Fn(&Sent) -> Result<HttpResponse, TransportError> + Send + Sync>;

    pub struct FakeTransport {
        sent: Mutex<Vec<Sent>>,
        handler: Handler,
        latency: Duration,
        holds: Mutex<Vec<(Endpoint, std::sync::Arc<PauseGate>)>>,
    }

    impl FakeTransport {
        pub fn new(latency: Duration, handler: impl Fn(&Sent) -> Result<HttpResponse, TransportError> + Send + Sync + 'static) -> Self {
            FakeTransport { sent: Mutex::new(Vec::new()), handler: Box::new(handler), latency, holds: Mutex::new(Vec::new()) }
        }

        pub fn hold(&self, api_id: Endpoint) -> Pause {
            let (gate, pause) = PauseGate::new();
            let mut holds = self.holds.lock().unwrap();
            holds.retain(|(_, existing)| !existing.is_released());
            holds.push((api_id, gate));
            pause
        }

        pub fn sent(&self) -> Vec<Sent> {
            self.sent.lock().unwrap().clone()
        }

        pub fn market_sent(&self) -> Vec<Sent> {
            self.sent().into_iter().filter(|s| !s.api_id.market().is_some_and(ApiId::is_token_api)).collect()
        }
    }

    impl Transport for std::sync::Arc<FakeTransport> {
        fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let sent = Sent {
                at: Instant::now(),
                api_id: req.api_id,
                token: req.token.map(|t| t.expose().clone()),
                cont: req.cont.map(|c| c.as_str().to_owned()),
                body: req.body.expose().clone(),
            };
            let reply = (self.handler)(&sent);
            let held = self.holds.lock().unwrap().iter().find(|(api_id, gate)| !gate.is_released() && *api_id == sent.api_id).map(|(_, gate)| gate.clone());
            self.sent.lock().unwrap().push(sent);
            if let Some(held) = &held {
                held.arrive();
            }
            let latency = self.latency;
            Box::pin(async move {
                if let Some(held) = held {
                    held.wait_for_release().await;
                }
                tokio::time::sleep(latency).await;
                reply
            })
        }
    }

    pub fn ok(body: serde_json::Value, next: Option<&str>) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, next_key: next.map(str::to_owned), body: body.to_string() })
    }

    pub fn status(status: u16, body: serde_json::Value) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status, next_key: None, body: body.to_string() })
    }

    /// 토큰 n번째 발급 응답. 만료는 먼 미래.
    pub fn token(n: usize) -> Result<HttpResponse, TransportError> {
        ok(serde_json::json!({"token": format!("tok-{n}"), "expires_dt": "20991231000000", "return_code": 0, "return_msg": "정상"}), None)
    }
}

