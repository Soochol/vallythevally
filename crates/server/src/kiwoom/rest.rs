//! 키움 조회 대기열(backend.md §4.2, §4.3). 서버 전체의 키움 REST 요청은 여기 한 곳에서 나간다.
//!
//! - TR(api-id)마다 최근 1초 전송 수를 센다. 한도(실전 5, 모의 1) 미만이면 곧바로 보내고, 찼으면 창 안 가장 오래된 전송 + 1초 + 여유(`WINDOW_MARGIN`)에 보낸다. TR 사이에는 간격이 없다.
//!   주문 쓰기 네 TR은 한 창으로 센다. 토큰 발급, 다시 보내기, 연속조회 페이지도 같은 창에 센다.
//! - `with_total_per_second`로 켜면 TR별 창과 별개로 모든 TR의 합계 창도 지킨다. 기본은 꺼져 있다. 꺼져 있어도 키 전체의 초당 전송 최댓값은 센다.
//! - 제한 응답은 그 TR(주문 쓰기면 묶음)만 창이 비는 시각까지 붙잡고 같은 요청을 그때 다시 보낸다. 응답의 `유량=N`이 그 TR의 한도가 된다. 대기열 전체는 멈추지 않는다.
//! - 주문 쓰기도 제한 응답(HTTP 429)이면 최대 `ORDER_RATE_LIMIT_RESENDS`번 다시 보낸다. 그 밖의 실패는 다시 보내지 않는다.
//! - 1분마다 TR별 전송·제한 응답·다시 보낸 수와 창 때문에 기다린 가장 긴 시간을 로그 한 줄씩 남긴다.
//! - 시험용 손잡이(`with_send_spacing`)로 만든 대기열은 창 대신 모든 전송 사이 최소 간격을 둔다. 모의투자는 거기에 같은 TR 1초를 더한다.
//! - 토큰 발급이 먼저 나가고, 그다음 `Order` > `Screen` > `ScreenBulk` > `Recovery` > `Background` 순서다.
//! - 토큰은 보내는 순간에 읽는다(D16). 대기 중인 요청은 토큰을 쥐고 있지 않다.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::{Notify, oneshot, watch};
use tokio::time::Instant;

use super::api::{Endpoint, MarketRequest};
use super::auth::{BeginIssueError, Halt, KiwoomAuth, MIN_ISSUE_INTERVAL_SECS, PendingAuthBlock, TokenGen};
use super::down_record::{DownRecord, DownVerdict};
use super::error::{self, CONFIRM_DELAY, Category, Failure, Note, Retry, Stop, Surface};
use super::token_file::FileError;
use super::upstream::{self, Upstream, UpstreamNotice};
use crate::market_source::health::{GateScope, HealthPhase, QueryDecision, REST_POLICY, ShadowVerdict, SourceHealthReport, Witness};
use broker_core::health::EvidenceOutcome;
use super::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use super::wire::TokenResponse;
use crate::api::{ApiErrorCode, ApiErrorReason, KiwoomEnvironment, LinkClosure, UnixSeconds};
use crate::clock::Clock;
use crate::config::Secret;
use domain::KstTime;

const SEND_WINDOW: Duration = Duration::from_secs(1);
const WINDOW_MARGIN: Duration = Duration::from_millis(50);
const REAL_SENDS_PER_WINDOW: u32 = 5;
const MOCK_SENDS_PER_WINDOW: u32 = 1;
const MOCK_SAME_TR_SPACING: Duration = Duration::from_secs(1);
const SCREEN_RESERVED_SLOTS: u32 = 2;
const SCREEN_ACTIVITY_SPAN: Duration = Duration::from_secs(10);
const MAX_RATE_LIMITED: u8 = 3;
const ORDER_RATE_LIMIT_RESENDS: u8 = 2;
const COUNTER_REPORT_PERIOD: Duration = Duration::from_secs(60);
const SCREEN_RETRY_DELAYS: &[Duration] = &[Duration::from_millis(500)];
const OTHER_RETRY_DELAYS: &[Duration] = &[Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4)];
const SCREEN_SEND_BUDGET: u8 = 4;
const OTHER_SEND_BUDGET: u8 = 6;
const GATE_WAIT: Duration = Duration::from_secs(30);
const PROBE_YIELD: Duration = Duration::from_secs(30);
const GATE_LONG_WAIT: Duration = Duration::from_secs(5 * 60);
const GATE_MISSES_BEFORE_LONG_WAIT: u8 = 3;
const PATH_GATE_WAITS: &[Duration] = &[
    Duration::from_secs(30),
    Duration::from_secs(5 * 60),
    Duration::from_secs(30 * 60),
];
const AUTH_GATE_WAIT: Duration = Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64);
const OUTAGE_JITTER_PERCENT: i32 = 20;
const SHADOW_LOG_TARGET: &str = "kiwoom_query_shadow";
const UPSTREAM_TICK: Duration = Duration::from_secs(5);
const AUTH_8050_TEXT: &str = "지정단말기 인증에 실패했습니다. 공인 IP 미등록이거나 반복 발급 잠금입니다. \
     지금 공인 IP를 증권사 포털에 등록하세요. 반복 발급 잠금이면 포털에서 해제됐는지 확인하세요. \
     조회와 토큰 발급을 모두 멈췄습니다. 고친 뒤 시스템 설정에서 다시 연결하세요. 서버를 다시 켤 필요는 없습니다";
const LONG_PATH_GATE_WAITS: &[Duration] = &[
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

    fn unit(&self) -> f64 {
        let offset = (self.0)().clamp(-OUTAGE_JITTER_PERCENT, OUTAGE_JITTER_PERCENT);
        f64::from(offset + OUTAGE_JITTER_PERCENT) / f64::from(2 * OUTAGE_JITTER_PERCENT)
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
    fn lane(self) -> usize {
        self as usize
    }

    fn send_budget(self) -> u8 {
        if matches!(self, Priority::Order | Priority::Screen | Priority::ScreenBulk) { SCREEN_SEND_BUDGET } else { OTHER_SEND_BUDGET }
    }

    fn retry_delays(self) -> &'static [Duration] {
        if matches!(self, Priority::Screen | Priority::ScreenBulk) { SCREEN_RETRY_DELAYS } else { OTHER_RETRY_DELAYS }
    }

    fn uses_reserved_slots(self) -> bool {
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KiwoomError {
    Failed(Failure),
    Gated { until: KstTime, cause: GateCause },
    Stopped(Failure),
    TokenFile(FileError),
    NotConnected,
    Interrupted { retry_at: Option<KstTime> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Closed,
    Interrupted { retry_at: Option<KstTime> },
    Connecting,
    Reconnecting,
    Open,
}

impl Access {
    pub fn is_closed(self) -> bool {
        matches!(self, Access::Closed | Access::Interrupted { .. })
    }

    pub fn is_connecting(self) -> bool {
        matches!(self, Access::Connecting | Access::Reconnecting)
    }

    fn refusal(self, halted: impl FnOnce() -> Option<KiwoomError>) -> Option<KiwoomError> {
        match self {
            Access::Closed => Some(KiwoomError::NotConnected),
            Access::Interrupted { retry_at } => Some(halted().unwrap_or(KiwoomError::Interrupted { retry_at })),
            Access::Connecting | Access::Reconnecting | Access::Open => None,
        }
    }

    fn reader_refusal(self, halted: impl FnOnce() -> Option<KiwoomError>) -> Option<KiwoomError> {
        match self {
            Access::Reconnecting => Some(halted().unwrap_or(KiwoomError::Interrupted { retry_at: None })),
            other => other.refusal(halted),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateCause {
    IssueInterval,
    Failure(Failure),
    EndpointDown(Failure),
}

impl KiwoomError {
    pub fn failure(&self) -> Option<&Failure> {
        match self {
            KiwoomError::Failed(f) | KiwoomError::Stopped(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } => Some(f),
            KiwoomError::Gated { cause: GateCause::IssueInterval, .. } | KiwoomError::TokenFile(_) | KiwoomError::NotConnected | KiwoomError::Interrupted { .. } => None,
        }
    }

    pub fn retry_at(&self) -> Option<KstTime> {
        match self {
            KiwoomError::Gated { until, .. } => Some(*until),
            KiwoomError::Interrupted { retry_at } => *retry_at,
            KiwoomError::Failed(_) | KiwoomError::Stopped(_) | KiwoomError::TokenFile(_) | KiwoomError::NotConnected => None,
        }
    }

    pub fn manual_action_required(&self) -> bool {
        matches!(self, KiwoomError::Stopped(_) | KiwoomError::TokenFile(_))
    }

    pub fn link_closure(&self) -> LinkClosure {
        if matches!(self, KiwoomError::Interrupted { .. }) { LinkClosure::Interrupted } else { LinkClosure::NotClosed }
    }

    pub fn kiwoom_unusable(&self) -> bool {
        self.shown_reason().kiwoom_unusable(self.link_closure())
    }

    pub fn upstream_down(&self) -> bool {
        matches!(self, KiwoomError::Failed(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } if f.category() == Category::UpstreamDown)
    }

    pub fn upstream_not_answering(&self) -> bool {
        match self {
            KiwoomError::Failed(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } => matches!(f.category(), Category::UpstreamDown | Category::Transient),
            KiwoomError::Interrupted { .. } => true,
            KiwoomError::Gated { cause: GateCause::IssueInterval, .. } | KiwoomError::Stopped(_) | KiwoomError::TokenFile(_) | KiwoomError::NotConnected => false,
        }
    }

    pub fn user_message(&self) -> String {
        self.user_message_retrying_at(self.retry_at())
    }

    pub fn user_message_retrying_at(&self, retry_at: Option<KstTime>) -> String {
        let failure = self.failure();
        if failure.is_some_and(|f| f.category() == Category::AuthBlocked && f.detail() == Some(error::CodeKey::Rest(8050))) {
            return AUTH_8050_TEXT.to_owned();
        }
        let shown = self.shown();
        let vendor = failure.and_then(Failure::vendor_reason).and_then(error::VendorReason::known_text);
        shown.reason.upstream_message(vendor, retry_at).unwrap_or_else(|| self.to_string())
    }

    pub fn shown(&self) -> Shown {
        Shown { code: self.shown_code(), reason: self.shown_reason(), retry_at: self.retry_at(), manual_action_required: self.manual_action_required() }
    }

    fn shown_code(&self) -> ApiErrorCode {
        match self.failure().map(Failure::surface) {
            Some(Surface::Unavailable) => ApiErrorCode::KiwoomUnavailable,
            Some(Surface::AuthFailed) => ApiErrorCode::KiwoomAuthFailed,
            Some(Surface::UnknownSymbol) => ApiErrorCode::UnknownSymbol,
            Some(Surface::Internal) => ApiErrorCode::Internal,
            None if matches!(self, KiwoomError::TokenFile(_)) => ApiErrorCode::KiwoomAuthFailed,
            None => ApiErrorCode::KiwoomUnavailable,
        }
    }

    fn shown_reason(&self) -> ApiErrorReason {
        use ApiErrorReason as R;
        let Some(f) = self.failure() else {
            return match self {
                KiwoomError::TokenFile(_) => R::TokenFile,
                KiwoomError::NotConnected => R::NotConnected,
                KiwoomError::Interrupted { .. } => R::UpstreamMaintenance,
                _ => R::IssueInterval,
            };
        };
        match f.category() {
            Category::RateLimit => R::RateLimited,
            Category::Transient => match f.note() {
                Note::Transport(t) if t.timed_out => R::KiwoomTimeout,
                Note::Transport(_) | Note::QueueGone => R::KiwoomUnreachable,
                _ => R::KiwoomError,
            },
            Category::TokenInvalid => R::TokenInvalid,
            Category::AuthBlocked => R::AuthBlocked,
            Category::AuthIndeterminate => R::AuthIndeterminate,
            Category::InvalidRequest | Category::BatchLimit => R::InvalidRequest,
            Category::BusinessRejected => R::BusinessRejected,
            Category::SymbolMismatch => R::SymbolMismatch,
            Category::Unsupported => R::Unsupported,
            Category::Protocol => R::Protocol,
            Category::UpstreamDown => R::UpstreamMaintenance,
            Category::Unknown | Category::RealtimeCapacity | Category::ControlRejected | Category::SubscriptionMismatch => R::UnknownFailure,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shown {
    pub code: ApiErrorCode,
    pub reason: ApiErrorReason,
    pub retry_at: Option<KstTime>,
    pub manual_action_required: bool,
}

impl fmt::Display for KiwoomError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KiwoomError::Failed(failure) => failure.fmt(f),
            KiwoomError::Gated { until, cause: GateCause::IssueInterval } => write!(
                f,
                "키움 토큰은 발급 사이를 {}분 띄웁니다. {until}부터 다시 받으니 그 뒤에 다시 시도하세요",
                MIN_ISSUE_INTERVAL_SECS / 60
            ),
            KiwoomError::Gated { until, cause: GateCause::Failure(failure) | GateCause::EndpointDown(failure) } => write!(f, "{failure}. {until}에 확인 요청 하나를 보냅니다"),
            KiwoomError::Stopped(failure) => match failure.category() {
                Category::AuthBlocked | Category::Unsupported => failure.fmt(f),
                _ => write!(f, "{failure}. 운영자가 확인하고 서버를 다시 켤 때까지 보내지 않습니다"),
            },
            KiwoomError::NotConnected => f.write_str("키움에 연결하지 않았습니다. 시스템 설정에서 연결하세요"),
            KiwoomError::Interrupted { retry_at: Some(at) } => write!(f, "키움이 응답하지 않아 연결하지 못했습니다. {at}에 다시 연결합니다"),
            KiwoomError::Interrupted { retry_at: None } => f.write_str("키움이 응답하지 않아 연결하지 못했습니다"),
            KiwoomError::TokenFile(e) => write!(
                f,
                "토큰 파일을 쓸 수 없어 키움 토큰을 발급하지 않습니다({e}). 파일을 고치거나, 마지막 발급 요청에서 {}분이 지난 뒤 지우고 시스템 설정에서 토큰 파일을 다시 확인하세요",
                MIN_ISSUE_INTERVAL_SECS / 60
            ),
        }
    }
}

impl std::error::Error for KiwoomError {}

impl From<Halt> for KiwoomError {
    fn from(h: Halt) -> Self {
        match h {
            Halt::Rejected(failure) => KiwoomError::Stopped(failure),
            Halt::TokenFileUnreadable(e) => KiwoomError::TokenFile(e),
        }
    }
}

#[derive(Clone)]
struct RawPage {
    body: Arc<str>,
    next: Option<ContKey>,
    continues_without_key: bool,
    envelope: error::Envelope,
}

type JobResult = Result<RawPage, KiwoomError>;

/// 같은 요청 합치기의 키: (합치기 범위, api-id, 정규화한 본문, 연속조회 키).
#[derive(Clone, PartialEq, Eq, Hash)]
struct DedupeKey {
    scope: MergeScope,
    api_id: Endpoint,
    body: String,
    cont: Option<ContKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JobState {
    Queued,
    InFlight,
    /// 네트워크 오류 뒤 다시 보내기 전까지 쉬는 중.
    Backoff,
}

pub(crate) type Admission = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone, Default)]
pub(crate) struct Transmitted(Arc<std::sync::atomic::AtomicBool>);

impl Transmitted {
    pub(crate) fn happened(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::SeqCst)
    }
}

pub(crate) struct SendOnce {
    pub transmitted: Transmitted,
}

pub(crate) struct Dispatch<'a> {
    pub endpoint: Endpoint,
    pub body: String,
    pub cont: Option<&'a ContKey>,
    pub priority: Priority,
    pub scope: MergeScope,
    pub admit: Option<Admission>,
    pub once: Option<SendOnce>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum WindowKey {
    Tr(Endpoint),
    OrderWrites,
}

impl WindowKey {
    fn sharers(endpoint: Endpoint) -> Vec<Endpoint> {
        match Self::of(endpoint) {
            WindowKey::OrderWrites => crate::trading::TradingApiId::ORDER_WRITES.into_iter().map(Endpoint::from).collect(),
            WindowKey::Tr(only) => vec![only],
        }
    }

    fn of(endpoint: Endpoint) -> Self {
        match endpoint {
            Endpoint::Trading(id) if id.is_order_write() => WindowKey::OrderWrites,
            other => WindowKey::Tr(other),
        }
    }
}

struct SendWindow {
    sent: VecDeque<Instant>,
    limit: u32,
    held_until: Option<Instant>,
    last_screen_send: Option<Instant>,
}

impl SendWindow {
    fn new(limit: u32) -> Self {
        SendWindow { sent: VecDeque::new(), limit, held_until: None, last_screen_send: None }
    }

    fn reserved_slots(&self) -> u32 {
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

    fn span() -> Duration {
        SEND_WINDOW + WINDOW_MARGIN
    }

    fn forget_expired(&mut self, now: Instant) {
        while self.sent.front().is_some_and(|&t| t + Self::span() <= now) {
            self.sent.pop_front();
        }
    }

    fn record(&mut self, now: Instant, serves_screen: bool) -> Instant {
        self.forget_expired(now);
        let oldest = self.sent.front().copied().unwrap_or(now);
        self.sent.push_back(now);
        if serves_screen {
            self.last_screen_send = Some(now);
        }
        oldest
    }

    fn ready_at(&self, now: Instant, limited: bool, priority: Priority) -> Option<Instant> {
        let full = limited.then(|| self.slot_free_at(now, self.limit)).flatten();
        let ready = match self.screen_active_until(now).filter(|_| limited && !priority.uses_reserved_slots()) {
            Some(reserve_lifts) => self.slot_free_at(now, self.limit - self.reserved_slots()).map(|beyond_reserve| beyond_reserve.min(reserve_lifts.max(full.unwrap_or(now)))),
            None => full,
        };
        ready.into_iter().chain(self.held_until).max().filter(|&r| r > now)
    }

    fn hold_until_oldest_leaves(&mut self, oldest_at_send: Option<Instant>, now: Instant) {
        let oldest = oldest_at_send.or_else(|| {
            self.forget_expired(now);
            self.sent.front().copied()
        });
        self.held_until = self.held_until.into_iter().chain(oldest.map(|t| t + Self::span())).max();
    }

    fn set_limit(&mut self, limit: u32) -> bool {
        std::mem::replace(&mut self.limit, limit) != limit
    }

    fn sent_in_window(&self) -> u32 {
        u32::try_from(self.sent.len()).unwrap_or(u32::MAX)
    }
}

#[derive(Default, Clone, Copy)]
struct TrCounter {
    sent: u32,
    rate_limited: u32,
    resent: u32,
    max_wait: Duration,
    max_total_wait: Duration,
    max_per_second: u32,
}

impl TrCounter {
    fn has_activity(&self) -> bool {
        self.sent > 0 || self.rate_limited > 0 || self.resent > 0
    }
}

#[derive(Default, Clone, Copy)]
struct TrTotals {
    sent: u64,
    rate_limited: u64,
}

struct FinishedMinute {
    started_at: KstTime,
    counters: HashMap<Endpoint, TrCounter>,
    key_max_per_second: u32,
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

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct QueueDepth {
    pub(crate) queued: usize,
    pub(crate) abandoned: usize,
}

#[cfg(test)]
pub(crate) struct QueueHold(Arc<Inner>);

#[cfg(test)]
impl Drop for QueueHold {
    fn drop(&mut self) {
        self.0.lock().held = false;
        self.0.wake.notify_one();
    }
}

struct Job {
    once: Option<SendOnce>,
    admit: Option<Admission>,
    key: DedupeKey,
    priority: Priority,
    state: JobState,
    waiters: Vec<oneshot::Sender<JobResult>>,
    sends: u8,
    rate_limited: u8,
    transport_failures: usize,
    confirming: bool,
    resend_in: Option<Duration>,
    window_blocked_since: Option<Instant>,
    window_oldest_at_send: Option<Instant>,
    total_blocked_since: Option<Instant>,
}

impl Job {
    fn slot(&self) -> (Endpoint, Priority) {
        (self.key.api_id, self.priority)
    }

    fn is_abandoned(&self) -> bool {
        self.once.is_none() && self.state == JobState::Queued && self.waiters.iter().all(|w| w.is_closed())
    }
}

#[derive(Default)]
enum Gate {
    #[default]
    Open,
    Closed { opens: Instant, until: KstTime, cause: Failure, misses: u8 },
    Probing { probe: u64, cause: Failure, misses: u8 },
}

struct ProbeTurn {
    failed: Endpoint,
    another_tr_waited: bool,
}

#[derive(Default)]
struct Queue {
    #[cfg(test)]
    held: bool,
    lanes: [VecDeque<u64>; 5],
    jobs: HashMap<u64, Job>,
    by_key: HashMap<DedupeKey, u64>,
    issue_waiters: Vec<(u64, oneshot::Sender<Result<TokenGen, KiwoomError>>)>,
    last_send: Option<Instant>,
    last_send_by_endpoint: HashMap<Endpoint, Instant>,
    windows: HashMap<WindowKey, SendWindow>,
    total: Option<SendWindow>,
    counters: HashMap<Endpoint, TrCounter>,
    key_sends: VecDeque<Instant>,
    key_max_per_second: u32,
    last_minute: Option<FinishedMinute>,
    totals: HashMap<Endpoint, TrTotals>,
    next_id: u64,
    stopped_paths: HashMap<Endpoint, Failure>,
    path_gates: HashMap<Endpoint, Gate>,
    long_path_strikes: HashMap<Endpoint, u8>,
    failed_once: HashSet<Endpoint>,
    gate: Gate,
    probe_turn: Option<ProbeTurn>,
    down: DownRecord,
    upstream: Upstream,
    jitter: Jitter,
}

impl Queue {
    fn has_market_work(&self) -> bool {
        self.lanes.iter().any(|l| !l.is_empty())
    }

    fn has_dispatchable_market_work(&self) -> bool {
        self.lanes.iter().flatten().any(|id| !self.path_gate_probing(self.jobs[id].key.api_id))
    }

    fn window(&mut self, endpoint: Endpoint, default_limit: u32) -> &mut SendWindow {
        self.windows.entry(WindowKey::of(endpoint)).or_insert_with(|| SendWindow::new(default_limit))
    }

    fn requeue_front(&mut self, id: u64) {
        if let Some(job) = self.jobs.get_mut(&id) {
            job.state = JobState::Queued;
            self.lanes[job.priority.lane()].push_front(id);
        }
    }

    fn take_job_waiters(&mut self, id: u64) -> Vec<oneshot::Sender<JobResult>> {
        match self.jobs.remove(&id) {
            Some(job) => {
                if job.once.is_none() {
                    self.by_key.remove(&job.key);
                }
                job.waiters
            }
            None => Vec::new(),
        }
    }

    fn finish(&mut self, id: u64, result: JobResult) {
        for w in self.take_job_waiters(id) {
            let _ = w.send(result.clone());
        }
    }

    fn drain_all_issue_waiters(&mut self, outcome: &Result<TokenGen, KiwoomError>) {
        for (_, w) in self.issue_waiters.drain(..) {
            let _ = w.send(outcome.clone());
        }
    }

    fn drain_issue_waiters_for(&mut self, expected_gen: u64, outcome: &Result<TokenGen, KiwoomError>) {
        let mut remaining = Vec::new();
        for (rebind_gen, w) in self.issue_waiters.drain(..) {
            if rebind_gen == expected_gen {
                let _ = w.send(outcome.clone());
            } else {
                remaining.push((rebind_gen, w));
            }
        }
        self.issue_waiters = remaining;
    }

    fn fail_stale_issue_waiters(&mut self, current_gen: u64) {
        let mut remaining = Vec::new();
        for (rebind_gen, w) in self.issue_waiters.drain(..) {
            if rebind_gen == current_gen {
                remaining.push((rebind_gen, w));
            } else {
                let _ = w.send(Err(KiwoomError::NotConnected));
            }
        }
        self.issue_waiters = remaining;
    }

    fn drop_abandoned(&mut self) {
        let abandoned: Vec<u64> = self.lanes.iter().flatten().copied().filter(|id| self.jobs[id].is_abandoned()).collect();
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

    fn fail_queued(&mut self, err: &KiwoomError) {
        let ids: Vec<u64> = self.lanes.iter_mut().flat_map(|l| l.drain(..)).collect();
        for id in ids {
            self.finish(id, Err(err.clone()));
        }
    }

    fn fail_endpoint_queued(&mut self, api_id: Endpoint, err: &KiwoomError) {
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

    fn refuse_while_shared_gate_closed(&mut self, err: &KiwoomError) {
        if let Some(turn) = &mut self.probe_turn {
            turn.another_tr_waited |= self.lanes.iter().flatten().any(|id| self.jobs[id].key.api_id != turn.failed);
        }
        self.fail_queued(err);
    }

    fn tr_yielding_the_probe(&self) -> Option<Endpoint> {
        self.probe_turn.as_ref().filter(|turn| turn.another_tr_waited).map(|turn| turn.failed)
    }

    fn stop_path(&mut self, failure: &Failure) {
        let api_id = failure.api_id();
        self.path_gates.remove(&api_id);
        self.stopped_paths.insert(api_id, failure.clone());
        self.fail_endpoint_queued(api_id, &KiwoomError::Stopped(failure.clone()));
    }

    fn stopped(&self, api_id: Endpoint) -> Option<KiwoomError> {
        self.stopped_paths.get(&api_id).cloned().map(KiwoomError::Stopped)
    }

    fn path_gate_closed(&self, api_id: Endpoint, now: Instant) -> Option<KiwoomError> {
        match self.path_gates.get(&api_id) {
            Some(Gate::Closed { opens, until, cause, .. }) if now < *opens => Some(path_gated(*until, cause)),
            _ => None,
        }
    }

    fn path_gate_probing(&self, api_id: Endpoint) -> bool {
        matches!(self.path_gates.get(&api_id), Some(Gate::Probing { .. }))
    }

    fn clear_stopped_paths(&mut self, reset_issue_repeat: bool) {
        if reset_issue_repeat || self.stopped_paths.contains_key(&Endpoint::ISSUE) {
            self.failed_once.remove(&Endpoint::ISSUE);
        }
        self.stopped_paths.clear();
        self.path_gates.clear();
        self.long_path_strikes.clear();
    }
}

enum Pacing {
    PerTr,
    SharedSpacing(Duration),
}

struct Inner {
    transport: Arc<dyn Transport>,
    auth: KiwoomAuth,
    clock: Clock,
    pacing: Pacing,
    environment: KiwoomEnvironment,
    order_resends: u8,
    total_limit: Option<u32>,
    queue: Mutex<Queue>,
    wake: Notify,
    path_stopped: Notify,
    access: watch::Sender<Access>,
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
    fn closed_by_upstream_fault(&self) -> bool {
        match self {
            Gate::Open => false,
            Gate::Closed { cause, .. } | Gate::Probing { cause, .. } => matches!(cause.category(), Category::UpstreamDown | Category::Transient),
        }
    }

    fn view(&self) -> Option<GateView> {
        let reason = |cause: &Failure| KiwoomError::Failed(cause.clone()).shown().reason;
        match self {
            Gate::Open => None,
            Gate::Closed { until, cause, .. } => Some(GateView { reason: reason(cause), until: Some(UnixSeconds(until.unix())), probing: false }),
            Gate::Probing { cause, .. } => Some(GateView { reason: reason(cause), until: None, probing: true }),
        }
    }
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

enum Step {
    Idle,
    Wait(Instant),
    Issue { expected_rebind_gen: u64 },
    Send { id: u64, req: HttpRequest, priority: Priority },
    Again,
}

impl KiwoomRest {
    /// 보내는 태스크를 하나 띄운다. tokio 런타임 안에서 부른다.
    pub fn new(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock) -> Self {
        Self::for_environment(transport, auth, clock, KiwoomEnvironment::Real)
    }

    pub fn for_environment(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, environment: KiwoomEnvironment) -> Self {
        Self::start(transport, auth, clock, Pacing::PerTr, environment, ORDER_RATE_LIMIT_RESENDS, None)
    }

    pub fn with_total_per_second(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, environment: KiwoomEnvironment, total_per_second: Option<u32>) -> Self {
        Self::start(transport, auth, clock, Pacing::PerTr, environment, ORDER_RATE_LIMIT_RESENDS, total_per_second)
    }

    pub fn with_send_spacing(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, send_spacing: Duration) -> Self {
        Self::build(transport, auth, clock, send_spacing, KiwoomEnvironment::Real)
    }

    pub(crate) fn build(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, send_spacing: Duration, environment: KiwoomEnvironment) -> Self {
        Self::start(transport, auth, clock, Pacing::SharedSpacing(send_spacing), environment, ORDER_RATE_LIMIT_RESENDS, None)
    }

    fn start(transport: Arc<dyn Transport>, auth: KiwoomAuth, clock: Clock, pacing: Pacing, environment: KiwoomEnvironment, order_resends: u8, total_limit: Option<u32>) -> Self {
        let inner = Arc::new(Inner { transport, auth, clock, pacing, environment, order_resends, total_limit, queue: Mutex::new(Queue { total: total_limit.map(SendWindow::new), ..Queue::default() }), wake: Notify::new(), path_stopped: Notify::new(), access: watch::channel(Access::Open).0 });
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

    #[cfg(test)]
    pub(crate) fn hold_queue(&self) -> QueueHold {
        self.inner.lock().held = true;
        QueueHold(self.inner.clone())
    }

    #[cfg(test)]
    pub(crate) fn queue_depth(&self, api_id: impl Into<Endpoint>) -> QueueDepth {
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
            if !auth.needs_issue(now) {
                return None;
            }
            self.stopped(Endpoint::ISSUE)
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

    /// 토큰을 새로 받는다. 서버를 켤 때와 매일 20:05에만 부른다.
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
        self.call_endpoint(Dispatch { endpoint: R::API_ID.into(), body, cont, priority, scope, admit: None, once: None }, |response| req.answers(response)).await
    }

    pub(crate) async fn call_endpoint<T: serde::de::DeserializeOwned>(&self, call: Dispatch<'_>, answers: impl FnOnce(&T) -> bool) -> Result<Page<T>, KiwoomError> {
        let Dispatch { endpoint, body, cont, priority, scope, admit, once } = call;
        let key = DedupeKey { scope, api_id: endpoint, body, cont: cont.cloned() };
        let once_requested = once.is_some();
        let rx = self.inner.enqueue(key, priority, admit, once);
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
        if once_requested {
            return Err(KiwoomError::Failed(failure));
        }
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

async fn tick_upstream(inner: Arc<Inner>) {
    let mut ticks = tokio::time::interval_at(Instant::now() + UPSTREAM_TICK, UPSTREAM_TICK);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        let now = inner.clock.now();
        inner.lock().upstream.tick(now);
    }
}

async fn report_counters(inner: Arc<Inner>) {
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

fn queue_gone(api_id: Endpoint) -> KiwoomError {
    KiwoomError::Failed(Failure::queue_gone(api_id))
}

async fn run(inner: Arc<Inner>) {
    loop {
        match inner.next_step() {
            Step::Idle => inner.wake.notified().await,
            Step::Wait(t) => {
                tokio::select! {
                    _ = tokio::time::sleep_until(t) => {}
                    _ = inner.wake.notified() => {}
                }
            }
            Step::Issue { expected_rebind_gen } => inner.issue(expected_rebind_gen).await,
            Step::Send { id, req, priority } => {
                tokio::spawn(inner.clone().send_market(id, req, priority));
            }
            Step::Again => {}
        }
    }
}

impl Inner {
    fn access_refusal(&self) -> Option<KiwoomError> {
        let access = *self.access.borrow();
        access.refusal(|| self.auth.halted().map(KiwoomError::from))
    }

    fn reader_refusal(&self) -> Option<KiwoomError> {
        let access = *self.access.borrow();
        access.reader_refusal(|| self.auth.halted().map(KiwoomError::from))
    }

    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().expect("대기열 잠금")
    }

    fn enqueue(&self, key: DedupeKey, priority: Priority, admit: Option<Admission>, once: Option<SendOnce>) -> oneshot::Receiver<JobResult> {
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
        if let Some(&id) = q.by_key.get(&key).filter(|_| once.is_none()) {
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
            if once.is_none() {
                q.by_key.insert(key.clone(), id);
            }
            q.jobs.insert(
                id,
                Job {
                    once,
                    admit,
                    key,
                    priority,
                    state: JobState::Queued,
                    waiters: vec![tx],
                    sends: 0,
                    rate_limited: 0,
                    transport_failures: 0,
                    confirming: false,
                    resend_in: None,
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

    fn next_step(&self) -> Step {
        let now_kst = self.clock.now();
        let mut q = self.lock();
        #[cfg(test)]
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
            q.drain_all_issue_waiters(&Err(err));
            return Step::Idle;
        }
        q.drop_abandoned();
        let mut has_market = q.has_market_work();
        let market_needs_token = has_market && self.auth.needs_issue(now_kst);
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
            let closed_paths: Vec<(Endpoint, KiwoomError)> = q
                .path_gates
                .iter()
                .filter_map(|(&api_id, gate)| match gate {
                    Gate::Closed { opens, until, cause, .. } if now < *opens => Some((api_id, path_gated(*until, cause))),
                    _ => None,
                })
                .collect();
            for (api_id, err) in closed_paths {
                q.fail_endpoint_queued(api_id, &err);
            }
            has_market = q.has_dispatchable_market_work();
        }
        let wants_issue = !q.issue_waiters.is_empty() || (has_market && self.auth.needs_issue(now_kst));
        if !wants_issue && !has_market {
            return Step::Idle;
        }
        if let Pacing::SharedSpacing(spacing) = self.pacing
            && let Some(r) = q.last_send.map(|t| t + spacing).filter(|&r| r > now)
        {
            return Step::Wait(r);
        }
        if wants_issue {
            if let Some(r) = self.endpoint_ready_at(&q, Endpoint::ISSUE, Priority::Order, now) {
                return Step::Wait(r);
            }
            q.last_send = Some(now);
            self.record_send(&mut q, Endpoint::ISSUE, false, now, (None, None), false);
            return Step::Issue { expected_rebind_gen: current_gen };
        }
        let blocked: Vec<(u64, bool)> = q
            .lanes
            .iter()
            .flatten()
            .copied()
            .filter_map(|id| {
                let (endpoint, priority) = q.jobs[&id].slot();
                if q.path_gate_probing(endpoint) {
                    return None;
                }
                self.endpoint_ready_at(&q, endpoint, priority, now).map(|_| (id, self.tr_ready_at(&q, endpoint, priority, now).is_some()))
            })
            .collect();
        for (id, by_tr) in blocked {
            let job = q.jobs.get_mut(&id).expect("대기열의 id는 jobs에 있다");
            if by_tr { &mut job.window_blocked_since } else { &mut job.total_blocked_since }.get_or_insert(now);
        }
        let ready_job = q.lanes.iter().enumerate().find_map(|(lane, ids)| {
            ids.iter()
                .position(|id| !q.path_gate_probing(q.jobs[id].key.api_id) && self.job_ready_at(&q, &q.jobs[id], now).is_none())
                .map(|position| (lane, position))
        });
        let Some((lane, position)) = ready_job else {
            let soonest = q
                .lanes
                .iter()
                .flatten()
                .filter(|id| !q.path_gate_probing(q.jobs[id].key.api_id))
                .filter_map(|id| self.job_ready_at(&q, &q.jobs[id], now))
                .min();
            return soonest.map_or(Step::Idle, Step::Wait);
        };
        q.last_send = Some(now);
        let id = q.lanes[lane].remove(position).expect("찾은 자리는 대기열에 있다");
        let Some((token, _)) = self.auth.current(now_kst) else {
            q.requeue_front(id);
            return Step::Again;
        };
        let api_id = q.jobs.get(&id).expect("대기열의 id는 jobs에 있다").key.api_id;
        if let Some(err) = q.stopped(api_id) {
            q.finish(id, Err(err));
            return Step::Again;
        }
        if let Some(err) = q.path_gate_closed(api_id, now) {
            q.finish(id, Err(err));
            return Step::Again;
        }
        if q.jobs.get(&id).and_then(|job| job.admit.as_ref()).is_some_and(|admit| !admit()) {
            q.finish(id, Err(KiwoomError::NotConnected));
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
        if let Some(once) = &job.once {
            once.transmitted.0.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        let req = HttpRequest {
            api_id: job.key.api_id,
            token: Some(token),
            cont: job.key.cont.clone(),
            body: Secret::new(job.key.body.clone()),
        };
        Step::Send { id, req, priority: job.priority }
    }

    fn usage(&self) -> Usage {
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
                    limit: q.windows.get(&WindowKey::of(endpoint)).map_or_else(|| self.default_limit(), |w| w.limit),
                    last_minute: MinuteUsage { sent: minute.sent, max_per_second: minute.max_per_second, max_wait: minute.max_wait, rate_limited: minute.rate_limited, resent: minute.resent },
                    total_sent: totals.sent,
                    total_rate_limited: totals.rate_limited,
                }
            })
            .collect();
        Usage { last_minute_started_at: last_minute.map(|m| m.started_at), last_minute_key_max_per_second: last_minute.map_or(0, |m| m.key_max_per_second), total_rate_limited: q.totals.values().map(|t| t.rate_limited).sum(), trs }
    }

    fn default_limit(&self) -> u32 {
        match self.environment {
            KiwoomEnvironment::Real => REAL_SENDS_PER_WINDOW,
            KiwoomEnvironment::Mock => MOCK_SENDS_PER_WINDOW,
        }
    }

    fn job_ready_at(&self, q: &Queue, job: &Job, now: Instant) -> Option<Instant> {
        let (endpoint, priority) = job.slot();
        self.endpoint_ready_at(q, endpoint, priority, now)
    }

    fn endpoint_ready_at(&self, q: &Queue, endpoint: Endpoint, priority: Priority, now: Instant) -> Option<Instant> {
        self.tr_ready_at(q, endpoint, priority, now).into_iter().chain(self.total_ready_at(q, endpoint, priority, now)).max()
    }

    fn total_ready_at(&self, q: &Queue, endpoint: Endpoint, priority: Priority, now: Instant) -> Option<Instant> {
        if endpoint == Endpoint::ISSUE || !matches!(self.pacing, Pacing::PerTr) {
            return None;
        }
        q.total.as_ref().and_then(|total| total.ready_at(now, true, priority))
    }

    fn tr_ready_at(&self, q: &Queue, endpoint: Endpoint, priority: Priority, now: Instant) -> Option<Instant> {
        let window = q.windows.get(&WindowKey::of(endpoint));
        let held = window.and_then(|w| w.ready_at(now, matches!(self.pacing, Pacing::PerTr), priority));
        let same_tr = match (&self.pacing, self.environment) {
            (Pacing::SharedSpacing(_), KiwoomEnvironment::Mock) => q.last_send_by_endpoint.get(&endpoint).map(|sent| *sent + MOCK_SAME_TR_SPACING).filter(|&r| r > now),
            _ => None,
        };
        held.into_iter().chain(same_tr).max()
    }

    fn record_send(&self, q: &mut Queue, endpoint: Endpoint, serves_screen: bool, now: Instant, waited: (Option<Duration>, Option<Duration>), resent: bool) -> Instant {
        if matches!(self.pacing, Pacing::SharedSpacing(_)) && self.environment == KiwoomEnvironment::Mock {
            q.last_send_by_endpoint.insert(endpoint, now);
        }
        let window = q.window(endpoint, self.default_limit());
        let oldest_in_window = window.record(now, serves_screen);
        let sent_in_window = window.sent_in_window();
        if endpoint != Endpoint::ISSUE
            && let Some(total) = q.total.as_mut()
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
        for sharer in WindowKey::sharers(endpoint) {
            let sharer_counter = q.counters.entry(sharer).or_default();
            sharer_counter.max_per_second = sharer_counter.max_per_second.max(sent_in_window);
        }
        q.totals.entry(endpoint).or_default().sent += 1;
        oldest_in_window
    }

    fn note_rate_limited(&self, q: &mut Queue, failure: &Failure, oldest_at_send: Option<Instant>) {
        let endpoint = failure.api_id();
        q.counters.entry(endpoint).or_default().rate_limited += 1;
        q.totals.entry(endpoint).or_default().rate_limited += 1;
        let window = q.window(endpoint, self.default_limit());
        if let Some(limit) = failure.rate_allowance()
            && window.set_limit(limit)
        {
            tracing::warn!(api_id = endpoint.as_str(), limit, "키움이 알려 준 초당 한도로 이 TR의 한도를 바꿉니다");
        }
        window.hold_until_oldest_leaves(oldest_at_send, Instant::now());
    }

    fn abort_issue_if_rebound(&self, expected_rebind_gen: u64) -> bool {
        if self.auth.rebind_gen() == expected_rebind_gen {
            return false;
        }
        self.lock().drain_issue_waiters_for(expected_rebind_gen, &Err(KiwoomError::NotConnected));
        true
    }

    fn aborted_issue_error(&self) -> KiwoomError {
        self.auth.halted().map_or(KiwoomError::NotConnected, KiwoomError::from)
    }

    async fn issue(&self, expected_rebind_gen: u64) {
        let access = self.access.subscribe();
        let (outcome, pending_halt) = match self.auth.begin_issue_guarded_async(self.clock.now(), expected_rebind_gen, move || !access.borrow().is_closed()).await {
            Ok(body) => {
                if self.abort_issue_if_rebound(expected_rebind_gen) {
                    return;
                }
                if let Some(halt) = self.auth.halted() {
                    (Err(KiwoomError::from(halt)), None)
                } else if let Some(refusal) = self.access_refusal() {
                    (Err(refusal), None)
                } else {
                    let started = Instant::now();
                    let res = self.transport.send(HttpRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body }).await;
                    let judged = self.judge_issue(res, started).await;
                    let mut q = self.lock();
                    let connecting = self.access.borrow().is_connecting();
                    q.upstream.issue_answered(judged.as_ref().err(), connecting, self.clock.now());
                    if self.auth.rebind_gen() != expected_rebind_gen {
                        q.drain_issue_waiters_for(expected_rebind_gen, &Err(KiwoomError::NotConnected));
                        return;
                    }
                    match judged {
                        Ok(generation) => {
                            q.failed_once.remove(&Endpoint::ISSUE);
                            (Ok(generation), None)
                        }
                        Err(_) if !self.auth.issue_is_for_current_key() => (Err(queue_gone(Endpoint::ISSUE)), None),
                        Err(failure) => {
                            if failure.category() == Category::RateLimit {
                                self.note_rate_limited(&mut q, &failure, None);
                            }
                            let (err, pending_halt) = self.settle(&mut q, failure);
                            (Err(err), pending_halt)
                        }
                    }
                }
            }
            Err(BeginIssueError::Aborted) => {
                if self.abort_issue_if_rebound(expected_rebind_gen) {
                    return;
                }
                (Err(self.aborted_issue_error()), None)
            }
            Err(BeginIssueError::NoKey) => (Err(KiwoomError::NotConnected), None),
            Err(BeginIssueError::Halted(halt)) => (Err(KiwoomError::from(halt)), None),
            Err(BeginIssueError::IssueInterval(until)) => (Err(KiwoomError::Gated { until, cause: GateCause::IssueInterval }), None),
            Err(BeginIssueError::File(e)) => {
                tracing::error!(error = %e, "토큰 파일에 발급 요청 시각을 쓰지 못해 발급 요청을 보내지 않습니다");
                (Err(KiwoomError::TokenFile(e)), None)
            }
        };
        if let Some(pending) = pending_halt {
            self.auth.persist_auth_block_async(pending).await;
        }
        let mut q = self.lock();
        if self.auth.rebind_gen() != expected_rebind_gen {
            q.drain_issue_waiters_for(expected_rebind_gen, &Err(KiwoomError::NotConnected));
            return;
        }
        if let Err(e) = &outcome {
            q.fail_queued(e);
        }
        q.drain_issue_waiters_for(expected_rebind_gen, &outcome);
    }

    fn settle(&self, q: &mut Queue, failure: Failure) -> (KiwoomError, Option<PendingAuthBlock>) {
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

    fn close_gate(&self, q: &mut Queue, cause: Failure, misses: u8) -> KiwoomError {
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

    fn close_path_gate(&self, q: &mut Queue, cause: Failure, misses: u8) -> KiwoomError {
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

    fn forgive_long_path_strikes(&self, endpoint: Endpoint) {
        let mut q = self.lock();
        if q.long_path_strikes.remove(&endpoint).is_some() {
            tracing::info!(api_id = endpoint.as_str(), "응답 형식이 다시 맞아 이 경로의 긴 관문 횟수를 지웁니다");
        }
    }

    fn wait_issue_interval(&self, failure: Failure) -> KiwoomError {
        let now = self.clock.now();
        KiwoomError::Gated { until: self.auth.issue_blocked_until(now).unwrap_or(now), cause: GateCause::Failure(failure) }
    }

    /// au10001 응답 판정. 본문에는 토큰이 있으므로 로그에 남기지 않는다.
    async fn judge_issue(&self, res: Result<HttpResponse, TransportError>, started: Instant) -> Result<TokenGen, Failure> {
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let resp = match res {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(api_id = "au10001", elapsed_ms, error = %e, "토큰 발급 요청이 키움에 닿지 못했습니다");
                return Err(Failure::transport(Endpoint::ISSUE, e));
            }
        };
        let judged = error::judge(Endpoint::ISSUE, resp.status, &resp.body);
        let failed = judged.as_ref().err();
        tracing::info!(
            api_id = "au10001",
            elapsed_ms,
            http = resp.status,
            category = ?failed.map(Failure::category),
            return_code = ?failed.and_then(Failure::return_code),
            detail = ?failed.and_then(Failure::detail),
            "토큰 발급 응답"
        );
        judged?;
        let bad_token = || Failure::protocol(Endpoint::ISSUE, Note::BadTokenResponse);
        let token: TokenResponse = serde_json::from_str(&resp.body).map_err(|_| bad_token())?;
        let generation = self.auth.record_issued_async(token, self.clock.now()).await.map_err(|_| bad_token())?;
        tracing::info!(generation = generation.0, "새 토큰을 받았습니다");
        Ok(generation)
    }

    async fn send_market(self: Arc<Self>, id: u64, req: HttpRequest, priority: Priority) {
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
            let answered_at = self.clock.now();
            q.upstream.answered(witness, outcome.as_ref().err(), answered_at);
            let is_query = q.jobs.get(&id).is_some_and(|job| job.once.is_none());
            let shadow = is_query
                .then(|| {
                    let queue = &mut *q;
                    let jitter = &queue.jitter;
                    queue.upstream.shadow_observe(api_id, outcome.as_ref().err(), shared_probe, &mut || jitter.unit(), answered_at)
                })
                .flatten();
            let fault_category = outcome.as_ref().err().map(Failure::category);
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
            let deferred_halt = match outcome {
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
            };
            if let (Some(shadow), Some(category)) = (shadow.filter(|verdict| verdict.evidence.outcome == EvidenceOutcome::Fault), fault_category) {
                let gate_now = query_decision_now(&q, id, api_id);
                if gate_now != shadow.decision {
                    log_query_shadow_difference(api_id, category, gate_now, &shadow);
                }
            }
            deferred_halt
        };
        if let Some((waiters, err, pending)) = deferred_halt {
            self.auth.persist_auth_block_async(pending).await;
            for w in waiters {
                let _ = w.send(Err(err.clone()));
            }
        }
        self.wake.notify_one();
    }

    fn resends_order_write(&self, job: &Job, failure: &Failure) -> bool {
        job.once.is_some() && failure.category() == Category::RateLimit && failure.http_status() == Some(429) && job.rate_limited < self.order_resends
    }

    fn finish_or_defer_halt(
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

    fn path_probe_failed(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let api_id = failure.api_id();
        let Some(Gate::Probing { misses, .. }) = q.path_gates.remove(&api_id) else {
            unreachable!("send_market이 경로 확인 요청임을 확인했다")
        };
        let is_order_write = q.jobs.get(&id).is_some_and(|job| job.once.is_some());
        if !is_order_write && (failure.policy().stop.closes_path_gate() || failure.policy().stop.waits_for_second_answer()) {
            let err = self.close_path_gate(q, failure, misses.saturating_add(1));
            q.finish(id, Err(err));
            return None;
        }
        self.market_failed(q, id, failure)
    }

    fn probe_failed(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let Gate::Probing { cause, misses, .. } = std::mem::take(&mut q.gate) else {
            unreachable!("send_market이 확인 요청임을 확인했다")
        };
        let is_order_write = q.jobs.get(&id).is_some_and(|job| job.once.is_some());
        let order_write_resends = q.jobs.get(&id).is_some_and(|job| self.resends_order_write(job, &failure));
        if is_order_write && (order_write_resends || failure.policy().stop.closes_shared_gate()) {
            return self.market_failed(q, id, failure);
        }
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

    fn requeue_after(self: &Arc<Self>, job: &mut Job, id: u64, delay: Duration) {
        job.state = JobState::Backoff;
        job.resend_in = Some(delay);
        let inner = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            inner.lock().requeue_front(id);
            inner.wake.notify_one();
        });
    }

    fn confirm_down(
        self: &Arc<Self>,
        q: &mut Queue,
        id: u64,
        failure: Failure,
    ) -> Option<(Vec<oneshot::Sender<JobResult>>, KiwoomError, PendingAuthBlock)> {
        let job = q.jobs.get_mut(&id).expect("send_market이 확인했다");
        match q.down.seen_down(failure.api_id(), job.confirming, Instant::now()) {
            DownVerdict::AskAgain if job.sends < job.priority.send_budget() => {
                tracing::warn!(api_id = failure.api_id().as_str(), "{failure}. 한 번뿐이라 관문을 닫지 않고 잠시 뒤 다시 보냅니다");
                job.confirming = true;
                self.requeue_after(job, id, CONFIRM_DELAY);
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

    fn market_failed(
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
        let job = q.jobs.get_mut(&id).expect("send_market이 확인했다");
        if job.once.is_some() {
            if self.resends_order_write(job, &failure) {
                job.rate_limited += 1;
                if let Some(once) = &job.once {
                    once.transmitted.0.store(false, std::sync::atomic::Ordering::SeqCst);
                }
                tracing::warn!(api_id, resends = job.rate_limited, "주문 쓰기가 요청 개수 초과를 받아 창이 비는 시각에 같은 요청을 다시 보냅니다");
                q.requeue_front(id);
                return None;
            }
            if failure.category() == Category::TokenInvalid {
                tracing::error!(api_id, "주문 쓰기가 토큰 무효 응답을 받았습니다. 토큰을 스스로 다시 받지 않고 이 키의 조회와 토큰 발급을 멈춥니다");
                let pending_halt = self.auth.halt_in_memory(failure.clone(), self.clock.now());
                return Self::finish_or_defer_halt(q, id, KiwoomError::Failed(failure), pending_halt);
            }
            let (err, pending_halt) = match failure.policy().stop {
                Stop::Path | Stop::PathOnRepeat | Stop::Gate | Stop::OutageOnRepeat | Stop::PathGate | Stop::LongPathGate => {
                    tracing::warn!(api_id, "주문 쓰기가 실패했습니다. 다시 보내지 않고 경로나 관문도 닫지 않습니다: {failure}");
                    (KiwoomError::Failed(failure), None)
                }
                _ => self.settle(q, failure),
            };
            return Self::finish_or_defer_halt(q, id, err, pending_halt);
        }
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
                if let Some(&delay) = job.priority.retry_delays().get(job.transport_failures) {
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

fn query_decision_now(q: &Queue, id: u64, api_id: Endpoint) -> QueryDecision {
    let gate = if q.gate.closed_by_upstream_fault() {
        GateScope::Shared
    } else if q.path_gates.get(&api_id).is_some_and(Gate::closed_by_upstream_fault) {
        GateScope::Path
    } else {
        GateScope::Open
    };
    let resend_after = q.jobs.get(&id).filter(|job| job.state == JobState::Backoff).and_then(|job| job.resend_in);
    QueryDecision { gate, resend_after }
}

fn log_query_shadow_difference(api_id: Endpoint, category: Category, old: QueryDecision, shadow: &ShadowVerdict) {
    tracing::info!(
        target: SHADOW_LOG_TARGET,
        api_id = api_id.as_str(),
        category = ?category,
        strength = ?shadow.evidence.strength,
        old_decision = %old,
        new_decision = %shadow.decision,
        new_state = ?shadow.state.state,
        "조회 관문과 그림자 판정의 결정이 다릅니다"
    );
}

fn path_gated(until: KstTime, cause: &Failure) -> KiwoomError {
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
        let continues_without_key = resp.next_key.as_deref() == Some(super::transport::NEXT_KEY_ABSENT);
        RawPage { body: resp.body.into(), next: resp.next_key.filter(|key| key != super::transport::NEXT_KEY_ABSENT).map(ContKey), continues_without_key, envelope }
    })
}

#[cfg(test)]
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
            self.sent().into_iter().filter(|s| s.api_id != ApiId::Au10001).collect()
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

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::json;

    use super::testing::*;
    use super::*;
    use crate::trading::TradingApiId;

    const SEND_SPACING: Duration = Duration::from_millis(260);
    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::error::{CONFIRM_WINDOW, CodeKey};
    use crate::clock::kst;
    use crate::kiwoom::api::StockList;
    use domain::KstDate;

    fn rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        KiwoomRest::new(Arc::new(fake.clone()), auth, clock)
    }

    type Guards = (tempfile::TempDir, crate::instance::InstanceLock);

    fn rest_with_saved_token(fake: &Arc<FakeTransport>) -> (KiwoomRest, Guards) {
        use crate::kiwoom::token_file::{Saved, SavedToken, credential_id, testing::temp_token_file};
        let start = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0);
        let (dir, lock, file) = temp_token_file();
        let an_hour_ago = start.unix() - 3600;
        let token = SavedToken { value: "tok-0".into(), expires_dt: "20991231000000".into(), issued_at: an_hour_ago };
        file.save(&Saved { credential: Some(credential_id("k")), token: Some(token), last_request_at: an_hour_ago, ..Saved::default() }).unwrap();
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file));
        (KiwoomRest::new(Arc::new(fake.clone()), auth, Clock::fake(start)), (dir, lock))
    }

    fn invalid_token() -> Result<HttpResponse, TransportError> {
        ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}), None)
    }

    fn list_ok() -> Result<HttpResponse, TransportError> {
        ok(json!({"list": [], "return_code": 0, "return_msg": "정상"}), None)
    }

    /// 요청 본문이 서로 다르도록 mrkt_tp 대신 연속조회 키를 바꿔 쓴다.
    fn cont(i: usize) -> ContKey {
        ContKey::new(format!("k{i}"))
    }

    async fn call_k(rest: &KiwoomRest, i: usize, p: Priority) -> Result<Page<crate::kiwoom::wire::StockListResponse>, KiwoomError> {
        rest.call(&StockList::EXCHANGE, Some(&cont(i)), p, MergeScope::default()).await
    }

    fn verdict(e: Option<KiwoomError>) -> Option<(Category, Option<CodeKey>)> {
        e.and_then(|e| e.failure().map(|f| (f.category(), f.detail())))
    }

    fn category(e: Option<KiwoomError>) -> Option<Category> {
        verdict(e).map(|(c, _)| c)
    }

    fn token_counter() -> impl Fn(&Sent) -> Option<Result<HttpResponse, TransportError>> {
        let n = AtomicUsize::new(0);
        move |s: &Sent| (s.api_id == ApiId::Au10001).then(|| token(n.fetch_add(1, Ordering::SeqCst) + 1))
    }

    const BUY_WRITE: TradingApiId = TradingApiId::ORDER_WRITES[0];
    const SELL_WRITE: TradingApiId = TradingApiId::ORDER_WRITES[1];

    fn assert_at_most_per_second(sent: &[Sent], limit: usize) {
        for (i, a) in sent.iter().enumerate() {
            let in_window = sent[i..].iter().take_while(|b| b.at.duration_since(a.at) <= Duration::from_secs(1)).count();
            assert!(in_window <= limit, "{}번째 전송부터 1초 안에 {in_window}번", i);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_window_holds_across_token_retries_and_continuations() {
        let tokens = token_counter();
        let (k3_failures, k5_failures) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let fake = Arc::new(FakeTransport::new(Duration::from_millis(30), move |s| {
            if let Some(t) = tokens(s) {
                return t;
            }
            if s.cont.as_deref() == Some("k3") && k3_failures.fetch_add(1, Ordering::SeqCst) < 1 {
                return status(500, json!({}));
            }
            if s.cont.as_deref() == Some("k5") && k5_failures.fetch_add(1, Ordering::SeqCst) < 1 {
                return status(429, json!({"return_code": 5, "return_msg": "초과[1700:유량=5]"}));
            }
            list_ok()
        }));
        let rest = rest(&fake);
        let calls = (0..12).map(|i| {
            let rest = rest.clone();
            async move { call_k(&rest, i, Priority::Screen).await.map(|_| ()) }
        });
        let results = futures::future::join_all(calls).await;
        assert!(results.iter().all(Result::is_ok), "{results:?}");
        let sent = fake.sent();
        assert_eq!(sent[0].api_id, ApiId::Au10001, "토큰 발급이 먼저 나간다");
        assert_eq!(sent.len(), 1 + 12 + 1 + 1);
        assert_at_most_per_second(&fake.market_sent(), 5);
    }

    fn basic_info_ok() -> Result<HttpResponse, TransportError> {
        let mut body: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/kiwoom/ka10001_005930_AL.json")).unwrap();
        body["return_code"] = 0.into();
        body["return_msg"] = "정상".into();
        ok(body, None)
    }

    fn two_tr_transport(latency: Duration) -> Arc<FakeTransport> {
        let tokens = token_counter();
        Arc::new(FakeTransport::new(latency, move |s| {
            tokens(s).unwrap_or_else(|| if s.api_id == ApiId::Ka10001 { basic_info_ok() } else { list_ok() })
        }))
    }

    fn rest_in(fake: &Arc<FakeTransport>, environment: KiwoomEnvironment) -> KiwoomRest {
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        KiwoomRest::for_environment(Arc::new(fake.clone()), auth, clock, environment)
    }

    async fn basic_info(rest: &KiwoomRest, p: Priority) -> Result<(), KiwoomError> {
        let samsung = domain::StockCode::parse("005930").unwrap();
        rest.call(&crate::kiwoom::api::StockBasicInfo::new(samsung), None, p, MergeScope::default()).await.map(drop)
    }

    fn sent_order(fake: &FakeTransport) -> Vec<String> {
        fake.market_sent().iter().map(|s| s.cont.clone().unwrap_or_else(|| s.api_id.as_str().to_owned())).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn mock_queue_spaces_the_same_tr_by_one_second() {
        let fake = two_tr_transport(Duration::from_millis(10));
        let rest = rest_in(&fake, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let calls = (0..3).map(|i| call_k(&rest, i, Priority::Screen));
        for r in futures::future::join_all(calls).await {
            r.unwrap();
        }
        let sent = fake.market_sent();
        assert_eq!(sent.len(), 3);
        for w in sent.windows(2) {
            assert!(w[1].at.duration_since(w[0].at) >= SEND_WINDOW + WINDOW_MARGIN, "{:?}", w[1].at.duration_since(w[0].at));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn mock_queue_sends_other_trs_while_one_waits() {
        let fake = two_tr_transport(Duration::from_millis(10));
        let rest = rest_in(&fake, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let (a, b, c, d) = tokio::join!(call_k(&rest, 0, Priority::Screen), call_k(&rest, 1, Priority::Screen), basic_info(&rest, Priority::Screen), async {
            let samsung = domain::StockCode::parse("005930").unwrap();
            rest.call(&crate::kiwoom::api::StockBasicInfo::new(samsung), Some(&cont(9)), Priority::Screen, MergeScope::default()).await.map(drop)
        });
        a.unwrap();
        b.unwrap();
        c.unwrap();
        d.unwrap();
        let sent = fake.market_sent();
        let kinds: Vec<_> = sent.iter().map(|s| s.api_id).collect();
        assert_eq!(kinds, [ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10099, ApiId::Ka10001].map(Endpoint::from));
        assert_eq!(sent[1].at, sent[0].at, "기다리는 TR 뒤의 다른 TR은 기다리지 않고 먼저 나간다");
        assert_eq!(sent[2].at.duration_since(sent[0].at), Duration::from_millis(1050));
        assert_eq!(sent[3].at.duration_since(sent[1].at), Duration::from_millis(1050));
    }

    #[tokio::test(start_paused = true)]
    async fn mock_queue_keeps_order_priority() {
        let fake = two_tr_transport(Duration::from_millis(10));
        let rest = rest_in(&fake, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let handles: Vec<_> = [(1, Priority::Background), (0, Priority::Order), (2, Priority::Order)]
            .into_iter()
            .map(|(i, p)| {
                let rest = rest.clone();
                tokio::spawn(async move { call_k(&rest, i, p).await.map(drop) })
            })
            .chain(std::iter::once({
                let rest = rest.clone();
                tokio::spawn(async move { basic_info(&rest, Priority::Screen).await })
            }))
            .collect();
        for h in handles {
            h.await.unwrap().unwrap();
        }
        let sent = fake.market_sent();
        assert_eq!(sent_order(&fake), ["k0", "ka10001", "k2", "k1"]);
        assert_eq!(sent[2].at.duration_since(sent[0].at), Duration::from_millis(1050));
        assert_eq!(sent[3].at.duration_since(sent[2].at), Duration::from_millis(1050));
    }

    #[tokio::test(start_paused = true)]
    async fn the_spacing_knob_queue_spaces_every_send_by_that_interval() {
        let fake = two_tr_transport(Duration::from_millis(10));
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::with_send_spacing(Arc::new(fake.clone()), auth, clock, SEND_SPACING);
        rest.issue_token().await.unwrap();
        let (a, b, c) = tokio::join!(call_k(&rest, 0, Priority::Screen), basic_info(&rest, Priority::Screen), call_k(&rest, 1, Priority::Screen));
        a.unwrap();
        b.unwrap();
        c.unwrap();
        let sent = fake.sent();
        for w in sent.windows(2) {
            assert_eq!(w[1].at.duration_since(w[0].at), SEND_SPACING, "손잡이 대기열은 토큰 발급과 TR이 달라도 모든 전송 사이를 그 간격으로 띄운다");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_spacing_knob_mock_queue_keeps_the_same_tr_second() {
        let fake = two_tr_transport(Duration::from_millis(10));
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::build(Arc::new(fake.clone()), auth, clock, SEND_SPACING, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let (a, b, c) = tokio::join!(call_k(&rest, 0, Priority::Screen), call_k(&rest, 1, Priority::Screen), basic_info(&rest, Priority::Screen));
        a.unwrap();
        b.unwrap();
        c.unwrap();
        let sent = fake.market_sent();
        let kinds: Vec<_> = sent.iter().map(|s| s.api_id).collect();
        assert_eq!(kinds, [ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10099].map(Endpoint::from));
        assert_eq!(sent[1].at.duration_since(sent[0].at), SEND_SPACING);
        assert!(sent[2].at.duration_since(sent[0].at) >= Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn screen_goes_before_background() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::from_millis(10), move |s| tokens(s).unwrap_or_else(list_ok)));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let mut handles = Vec::new();
        for (i, p) in [(0, Priority::Background), (1, Priority::Background), (2, Priority::Background), (3, Priority::Screen), (4, Priority::Recovery)] {
            let rest = rest.clone();
            handles.push(tokio::spawn(async move { call_k(&rest, i, p).await.map(|_| ()) }));
        }
        for h in handles {
            h.await.unwrap().unwrap();
        }
        let order: Vec<_> = fake.market_sent().iter().map(|s| s.cont.clone().unwrap()).collect();
        assert_eq!(order, ["k3", "k4", "k0", "k1", "k2"]);
    }

    #[tokio::test(start_paused = true)]
    async fn identical_requests_share_one_send_and_raise_priority() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::from_millis(200), move |s| tokens(s).unwrap_or_else(list_ok)));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let bg = rest.clone();
        let slow = tokio::spawn(async move { call_k(&bg, 9, Priority::Background).await.map(|_| ()) });
        let other = rest.clone();
        let other = tokio::spawn(async move { call_k(&other, 1, Priority::Background).await.map(|_| ()) });
        tokio::task::yield_now().await;
        let (a, b) = tokio::join!(
            call_k(&rest, 9, Priority::Screen),
            call_k(&rest, 9, Priority::Screen)
        );
        assert!(a.is_ok() && b.is_ok());
        slow.await.unwrap().unwrap();
        other.await.unwrap().unwrap();
        let sent = fake.market_sent();
        assert_eq!(sent.iter().filter(|s| s.cont.as_deref() == Some("k9")).count(), 1);
        assert_eq!(sent.len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_rate_limited_tr_fails_after_three_and_closes_the_shared_gate_without_pausing_other_trs() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if let Some(t) = tokens(s) {
                return t;
            }
            if s.cont.as_deref() == Some("k0") {
                return rate_limited();
            }
            list_ok()
        }));
        let rest = rest(&fake);
        let (a, other) = tokio::join!(call_k(&rest, 0, Priority::Screen), tr_call(&rest, ApiId::Ka10001, "other", Priority::Screen));
        assert_eq!(category(a.err()), Some(Category::RateLimit));
        other.unwrap();
        let k0: Vec<_> = fake.market_sent().into_iter().filter(|s| s.cont.as_deref() == Some("k0")).collect();
        assert_eq!(k0.len(), 3);
        assert_eq!(at_ms(&k0, k0[0].at), [0, 1050, 2100], "429 뒤 그 TR의 창이 비는 시각에 같은 요청을 다시 보낸다");
        let ka10001 = fake.market_sent().into_iter().find(|s| s.api_id == ApiId::Ka10001).unwrap();
        assert_eq!(ka10001.at, k0[0].at, "다른 TR은 429를 받은 TR을 기다리지 않는다");
        assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { .. })), "세 번째 429 뒤 공유 관문이 닫힌다");
    }

    #[tokio::test(start_paused = true)]
    async fn the_third_rate_limit_closes_the_gate_for_thirty_seconds() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if let Some(t) = tokens(s) {
                return t;
            }
            if s.body.contains("\"0\"") {
                return rate_limited();
            }
            list_ok()
        }));
        let rest = rest(&fake);
        let scope = MergeScope::default();
        assert_eq!(category(rest.call(&StockList::EXCHANGE, None, Priority::Screen, scope).await.err()), Some(Category::RateLimit));
        assert!(matches!(rest.call(&StockList::KOSDAQ, None, Priority::Screen, scope).await, Err(KiwoomError::Gated { .. })));
        assert_eq!(fake.market_sent().len(), 3, "세 번째 429 뒤 다른 요청은 관문에서 기다린다");
        tokio::time::sleep(GATE_WAIT).await;
        rest.call(&StockList::KOSDAQ, None, Priority::Screen, scope).await.unwrap();
        let sent = fake.market_sent();
        assert!(sent[3].at.duration_since(sent[2].at) >= GATE_WAIT);
    }

    #[tokio::test(start_paused = true)]
    async fn invalid_token_stops_the_key_without_reissuing_and_only_a_user_connect_issues_a_new_token() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::from_millis(50), move |s| {
            tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { invalid_token() } else { list_ok() })
        }));
        let (rest, _guards) = rest_with_saved_token(&fake);
        let invalid = Some((Category::TokenInvalid, Some(CodeKey::Rest(8005))));
        let (a, b, c) = tokio::join!(
            call_k(&rest, 0, Priority::Screen),
            call_k(&rest, 1, Priority::Screen),
            call_k(&rest, 2, Priority::Background)
        );
        assert_eq!([verdict(a.err()), verdict(b.err()), verdict(c.err())], [invalid, invalid, invalid]);
        assert_eq!(verdict(rest.halted()), invalid);
        assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 0, "토큰 무효 응답은 스스로 다시 발급하지 않는다");
        tokio::time::sleep(Duration::from_secs(24 * 3600)).await;
        assert_eq!(verdict(call_k(&rest, 3, Priority::Screen).await.err()), invalid);
        assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 0, "시계가 흘러도 발급은 0회다");

        rest.auth().release_acknowledged();
        rest.issue_token().await.unwrap();
        assert_eq!(fake.sent().iter().filter(|s| s.api_id == ApiId::Au10001).count(), 1, "사용자가 다시 연결한 뒤에만 발급한다");
        call_k(&rest, 4, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().last().unwrap().token.as_deref(), Some("tok-1"));
    }

    #[tokio::test(start_paused = true)]
    async fn invalid_token_halts_everything_after_one_send() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(invalid_token)));
        let (rest, _guards) = rest_with_saved_token(&fake);
        let r = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await;
        let invalid = Some((Category::TokenInvalid, Some(CodeKey::Rest(8005))));
        assert_eq!(verdict(r.err()), invalid);
        assert_eq!(fake.market_sent().len(), 1, "다시 보내지 않는다");
        assert_eq!(fake.sent().len(), 1);
        assert_eq!(verdict(rest.halted()), invalid);
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(verdict(call_k(&rest, 1, Priority::Screen).await.err()), invalid);
        assert_eq!(fake.sent().len(), 1, "멈춘 뒤에는 10분이 지나도 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_blocked_daily_reissue_does_not_fail_requests_that_have_a_valid_token() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
        let (issue, page) = tokio::join!(rest.issue_token(), call_k(&rest, 0, Priority::Screen));
        assert!(matches!(issue, Err(KiwoomError::Gated { cause: GateCause::IssueInterval, .. })), "{issue:?}");
        assert!(page.is_ok(), "{page:?}");
        assert_eq!(fake.market_sent()[0].token.as_deref(), Some("tok-1"));
    }

    #[tokio::test(start_paused = true)]
    async fn no_reissue_within_ten_minutes_of_the_last_issue_request() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
        let rest = rest(&fake);
        let first_issue = rest.inner.clock.now();
        let until = first_issue.plus_secs(MIN_ISSUE_INTERVAL_SECS);
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        rest.auth().invalidate(TokenGen(1)).unwrap();
        assert_eq!(call_k(&rest, 1, Priority::Screen).await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
        assert_eq!(rest.blocked(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
        assert_eq!(call_k(&rest, 2, Priority::Screen).await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
        assert_eq!(rest.issue_token().await.err(), Some(KiwoomError::Gated { until, cause: GateCause::IssueInterval }));
        assert_eq!(fake.sent().len(), 2, "발급 한 번, 조회 한 번");

        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(rest.blocked(), None);
        call_k(&rest, 3, Priority::Screen).await.unwrap();
        let issues: Vec<_> = fake.sent().into_iter().filter(|s| s.api_id == ApiId::Au10001).collect();
        assert_eq!(issues.len(), 2);
        assert!(issues[1].at.duration_since(issues[0].at) >= Duration::from_secs(600));
    }

    #[tokio::test(start_paused = true)]
    async fn app_key_rejection_halts_everything() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| ok(json!({"return_code": 3, "return_msg": "인증 실패[8030:투자구분]"}), None))
        }));
        let rest = rest(&fake);
        let rejected = Some((Category::AuthBlocked, Some(CodeKey::Rest(8030))));
        assert_eq!(verdict(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), rejected);
        assert_eq!(verdict(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), rejected);
        assert_eq!(verdict(rest.issue_token().await.err()), rejected);
        assert_eq!(fake.sent().len(), 2, "멈춘 뒤에는 아무것도 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn designated_terminal_rejection_halts_even_on_a_non_200_status() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| status(503, json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기]"})))
        }));
        let rest = rest(&fake);
        let halted = Some((Category::AuthBlocked, Some(CodeKey::Rest(8050))));
        assert_eq!(verdict(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), halted);
        assert_eq!(verdict(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), halted);
        assert_eq!(verdict(rest.issue_token().await.err()), halted);
        assert_eq!(fake.sent().len(), 2, "토큰 한 번, 조회 한 번. 재시도도 재발급도 없다");
    }

    #[tokio::test(start_paused = true)]
    async fn bad_requests_are_not_retried() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| match s.cont.as_deref() {
                Some("k0") => ok(json!({"return_code": 2, "return_msg": "입력 값 오류입니다[1511:필수]"}), None),
                Some("k1") => ok(json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1634]"}), None),
                _ => ok(json!({"return_code": 1, "return_msg": "알 수 없음"}), None),
            })
        }));
        let rest = rest(&fake);
        let expected = [
            (Category::InvalidRequest, Some(CodeKey::Rest(1511))),
            (Category::BatchLimit, Some(CodeKey::Rest(1634))),
            (Category::Unknown, None),
        ];
        for (i, want) in expected.into_iter().enumerate() {
            assert_eq!(verdict(call_k(&rest, i, Priority::Screen).await.err()), Some(want), "k{i}");
        }
        assert_eq!(fake.market_sent().len(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn unsupported_failures_stop_their_path_until_cleared() {
        for (name, reply) in [("미지원 API", json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"}))] {
            let tokens = token_counter();
            let fail = Arc::new(std::sync::atomic::AtomicBool::new(true));
            let fail_clone = fail.clone();
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
                tokens(s).unwrap_or_else(|| match s.api_id.market().unwrap() {
                    ApiId::Ka10099 if fail_clone.load(Ordering::SeqCst) => ok(reply.clone(), None),
                    ApiId::Ka10099 => list_ok(),
                    _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
                })
            }));
            let rest = rest(&fake);
            let first = call_k(&rest, 0, Priority::Background).await.unwrap_err();
            assert_eq!(first.failure().map(Failure::category), Some(Category::Unsupported), "{name}: {first:?}");
            assert!(first.manual_action_required(), "{name}: {first:?}");
            assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), first.failure().map(Failure::category), "{name}");
            assert_eq!(fake.market_sent().len(), 1, "{name}: 다시 보내지 않고, 다른 요청도 같은 경로로 보내지 않는다");
            assert!(rest.stopped(ApiId::Ka10099).is_some() && rest.halted().is_none(), "{name}: 그 경로만 멈춘다");
            let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
            rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();
            fail.store(false, Ordering::SeqCst);
            rest.clear_stopped_paths();
            assert!(rest.stopped(ApiId::Ka10099).is_none(), "{name}: 멈춤을 비우면 풀린다");
            call_k(&rest, 2, Priority::Screen).await.unwrap();
        }
    }

    #[tokio::test(start_paused = true)]
    async fn unknown_market_failures_close_a_per_path_gate_and_recover_on_probe() {
        for (name, reply) in [
            ("상세 없는 비0", json!({"return_code": 1, "return_msg": "알 수 없음"})),
            ("표에 없는 상세", json!({"return_code": 3, "return_msg": "실패[8100:처음 보는 코드]"})),
        ] {
            let tokens = token_counter();
            let remaining_failures = Arc::new(AtomicUsize::new(4));
            let remaining_clone = remaining_failures.clone();
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
                tokens(s).unwrap_or_else(|| match s.api_id.market().unwrap() {
                    ApiId::Ka10099 if remaining_clone.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() => ok(reply.clone(), None),
                    ApiId::Ka10099 => list_ok(),
                    _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
                })
            }));
            let rest = rest(&fake);
            let first = call_k(&rest, 0, Priority::Background).await.unwrap_err();
            assert_eq!(category(Some(first.clone())), Some(Category::Unknown), "{name}");
            assert_eq!(gated_for(&rest, &first), Some(30), "{name}: 첫 실패는 30초 경로 관문을 닫는다");
            assert!(!first.manual_action_required(), "{name}: 전역 멈춤 배너를 띄우지 않는다");
            assert!(first.to_string().contains("확인 요청 하나를 보냅니다") && !first.to_string().contains("다시 켤"), "{name}: {first}");
            assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.halted().is_none(), "{name}");
            assert!(rest.gate_until().is_none(), "{name}: 공유 관문은 닫지 않는다");

            let held_while_closed = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
            assert_eq!(held_while_closed.retry_at(), first.retry_at(), "{name}: 닫힌 동안 같은 경로는 보내지 않는다");
            assert_eq!(fake.market_sent().len(), 1, "{name}");

            let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
            rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();

            let mut waits = Vec::new();
            for (step, sleep_secs) in [(2usize, 30u64), (3, 300), (4, 1800)] {
                tokio::time::sleep(Duration::from_secs(sleep_secs)).await;
                let (probe, waiter) = tokio::join!(call_k(&rest, step, Priority::Screen), call_k(&rest, 100 + step, Priority::Screen));
                let err = probe.unwrap_err();
                assert_eq!(category(Some(err.clone())), Some(Category::Unknown), "{name} step={step}");
                waits.push(gated_for(&rest, &err).unwrap());
                assert!(matches!(waiter, Err(KiwoomError::Gated { .. })), "{name}: 확인 요청이 나가는 동안 다른 요청은 보내지 않는다");
            }
            assert_eq!(waits, [300, 1800, 1800], "{name}: 30초 -> 5분 -> 30분 상한");
            assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 4, "{name}: 첫 실패 1회와 확인 요청 3회만 나간다");

            tokio::time::sleep(Duration::from_secs(1800)).await;
            call_k(&rest, 5, Priority::Screen).await.unwrap();
            call_k(&rest, 6, Priority::Screen).await.unwrap();
            assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 6, "{name}: 확인 요청이 성공하면 경로 관문이 열린다");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn observed_1631_retries_with_backoff_and_never_stops_the_path() {
        let tokens = token_counter();
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_clone = calls.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| {
                if calls_clone.fetch_add(1, Ordering::SeqCst) == 0 {
                    ok(json!({"return_code": 7, "return_msg": "일시 오류[1631]"}), None)
                } else {
                    list_ok()
                }
            })
        }));
        let rest = rest(&fake);
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().len(), 2, "1631은 일시 장애로 백오프 재시도해 복구한다");
        assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.halted().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_unknown_failure_never_retries_or_closes_a_path_gate() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_clone = calls.clone();
        let fake = fake_with(Duration::ZERO, move |_| {
            if calls_clone.fetch_add(1, Ordering::SeqCst) == 0 {
                ok(json!({"return_code": 7, "return_msg": "알 수 없는 오류[9997]"}), None)
            } else {
                list_ok()
            }
        });
        let rest = real_rest(&fake).await;
        let err = write_call(&rest, BUY_WRITE, "w0", None).await.unwrap_err();
        assert!(matches!(err, KiwoomError::Failed(ref f) if f.category() == Category::Unknown), "{err:?}");
        assert!(!err.manual_action_required());
        assert_eq!(fake.market_sent().len(), 1, "주문 쓰기는 다시 보내지 않는다");
        write_call(&rest, BUY_WRITE, "w1", None).await.unwrap();
        assert_eq!(fake.market_sent().len(), 2, "다음 주문 쓰기를 경로 관문으로 막지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn the_same_detail_gets_the_same_handling_on_any_http_status() {
        for http in [200, 403, 429, 500] {
            let tokens = token_counter();
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
                tokens(s).unwrap_or_else(|| status(http, json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기]"})))
            }));
            let blocked = rest(&fake);
            assert_eq!(category(call_k(&blocked, 0, Priority::Screen).await.err()), Some(Category::AuthBlocked), "8050 HTTP {http}");
            assert_eq!(fake.sent().len(), 2, "8050 HTTP {http}: 발급 한 번, 조회 한 번");

            let tokens = token_counter();
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
                tokens(s).unwrap_or_else(|| if s.token.as_deref() == Some("tok-0") { status(http, json!({"return_code": 3, "return_msg": "[8005:Token이 유효하지 않습니다]"})) } else { list_ok() })
            }));
            let (saved, _guards) = rest_with_saved_token(&fake);
            assert_eq!(category(call_k(&saved, 0, Priority::Screen).await.err()), Some(Category::TokenInvalid), "8005 HTTP {http}");
            let ids: Vec<_> = fake.sent().iter().map(|s| s.api_id).collect();
            assert_eq!(ids, [ApiId::Ka10099], "8005 HTTP {http}: 다시 발급도 다시 보내기도 하지 않는다");

            let tokens = token_counter();
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
                tokens(s).unwrap_or_else(|| status(http, json!({"return_code": 2, "return_msg": "[1511:필수]"})))
            }));
            let fresh = rest(&fake);
            assert_eq!(category(call_k(&fresh, 0, Priority::Background).await.err()), Some(Category::InvalidRequest), "1511 HTTP {http}");
            assert_eq!(fake.market_sent().len(), 1, "1511 HTTP {http}: 다시 보내지 않는다");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_issue_failure_that_is_not_transient_stops_issuing_but_not_requests_with_a_valid_token() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 => ok(json!({"return_code": 1, "return_msg": "알 수 없음"}), None),
            _ => list_ok(),
        }));
        let (rest, _guards) = rest_with_saved_token(&fake);
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(rest.issue_token().await.err()), Some(Category::Unknown));
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(rest.issue_token().await.err()), Some(Category::Unknown));
        let ids: Vec<_> = fake.sent().iter().map(|s| s.api_id).collect();
        assert_eq!(ids, [ApiId::Au10001, ApiId::Ka10099], "발급은 한 번만, 쥐고 있는 토큰의 조회는 계속");
    }

    #[tokio::test(start_paused = true)]
    async fn an_ambiguous_issue_failure_waits_ten_minutes_and_stops_after_the_second() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 => ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8003:토큰 조회 실패]"}), None),
            _ => list_ok(),
        }));
        let rest = rest(&fake);
        assert_eq!(category(call_k(&rest, 0, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
        assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { cause: GateCause::IssueInterval, .. })));
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(call_k(&rest, 2, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(call_k(&rest, 3, Priority::Screen).await.err()), Some(Category::AuthIndeterminate));
        assert_eq!(category(rest.blocked()), Some(Category::AuthIndeterminate));
        assert_eq!(fake.sent().len(), 2, "발급 두 번, 그 뒤로는 아무것도 보내지 않는다");
        assert!(rest.halted().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_broken_token_response_waits_the_issue_interval_and_stops_issuing_after_the_second() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 => ok(json!({"return_code": 0, "return_msg": "정상"}), None),
            _ => list_ok(),
        }));
        let rest = rest(&fake);
        let first = rest.issue_token().await.unwrap_err();
        assert!(matches!(&first, KiwoomError::Gated { cause: GateCause::Failure(f), .. } if f.category() == Category::Protocol), "{first:?}");
        assert!(rest.stopped(ApiId::Au10001).is_none());
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert!(matches!(call_k(&rest, 0, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::Protocol));
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), Some(Category::Protocol));
        assert_eq!(fake.sent().len(), 2, "발급 두 번, 그 뒤로는 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_broken_token_response_still_stops_issuing_on_the_second_one_during_an_outage() {
        let issues = Arc::new(AtomicUsize::new(0));
        let counter = issues.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) == 0 => maintenance_page(),
            ApiId::Au10001 => ok(json!({"return_code": 0, "return_msg": "정상"}), None),
            _ => list_ok(),
        }));
        let rest = rest(&fake);
        call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert_eq!(rest.health().phase, HealthPhase::Suspect);
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert_eq!(category(call_k(&rest, 1, Priority::Screen).await.err()), Some(Category::Protocol));
        assert!(rest.stopped(ApiId::Au10001).is_none());
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::Protocol));
        assert_eq!(issues.load(Ordering::SeqCst), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn network_errors_retry_by_priority() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
        let rest = rest(&fake);
        assert_eq!(category(call_k(&rest, 0, Priority::Screen).await.err()), Some(Category::Transient));
        let screen: Vec<_> = fake.market_sent();
        assert_eq!(screen.len(), 2);
        assert!(screen[1].at.duration_since(screen[0].at) >= Duration::from_millis(500));
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
        let rest = super::tests::rest(&fake);
        assert_eq!(category(call_k(&rest, 1, Priority::Background).await.err()), Some(Category::Transient));
        let bg: Vec<_> = fake.market_sent().into_iter().filter(|s| s.cont.as_deref() == Some("k1")).collect();
        assert_eq!(bg.len(), 4);
        let gaps: Vec<u64> = bg.windows(2).map(|w| w[1].at.duration_since(w[0].at).as_secs()).collect();
        assert_eq!(gaps, [1, 2, 4]);
    }

    fn replies(seq: Vec<Result<HttpResponse, TransportError>>) -> impl Fn(&Sent) -> Result<HttpResponse, TransportError> {
        let tokens = token_counter();
        let n = AtomicUsize::new(0);
        move |s| tokens(s).unwrap_or_else(|| seq.get(n.fetch_add(1, Ordering::SeqCst)).cloned().unwrap_or_else(|| status(500, json!({}))))
    }

    fn rate_limited() -> Result<HttpResponse, TransportError> {
        status(429, json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:유량=5]"}))
    }

    fn unavailable() -> Result<HttpResponse, TransportError> {
        status(500, json!({}))
    }

    fn maintenance_page() -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, next_key: None, body: "<!DOCTYPE html><html><body>시스템 점검 중입니다</body></html>".to_owned() })
    }

    fn indeterminate() -> Result<HttpResponse, TransportError> {
        ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8003:토큰 조회 실패]"}), None)
    }

    fn gated_for(rest: &KiwoomRest, e: &KiwoomError) -> Option<i64> {
        matches!(e, KiwoomError::Gated { .. }).then(|| e.retry_at().unwrap().unix() - rest.inner.clock.now().unix())
    }

    #[tokio::test(start_paused = true)]
    async fn one_request_sends_at_most_four_times_on_screen_and_six_otherwise() {
        for (priority, budget) in [(Priority::Screen, 4), (Priority::Background, 6)] {
            let seq = vec![rate_limited(), rate_limited(), unavailable(), unavailable(), unavailable(), unavailable(), unavailable(), unavailable()];
            let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(seq)));
            let (rest, _guards) = rest_with_saved_token(&fake);
            let err = call_k(&rest, 0, priority).await.unwrap_err();
            assert_eq!(fake.market_sent().len(), budget, "{priority:?}: 한도 초과·일시 장애가 번갈아도 총 전송은 예산까지");
            assert!(gated_for(&rest, &err).is_some(), "{priority:?}: {err:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn exhausted_transient_failures_close_a_shared_gate_for_thirty_seconds() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![unavailable(), unavailable(), list_ok(), list_ok()])));
        let rest = rest(&fake);
        let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &err), Some(30));
        assert_eq!(category(Some(err)), Some(Category::Transient));
        let blocked = call_k(&rest, 1, Priority::Background).await.unwrap_err();
        assert_eq!(blocked.retry_at(), rest.gate_until(), "다른 요청도 같은 관문에서 기다린다");
        assert_eq!(fake.market_sent().len(), 2, "관문이 닫힌 동안 보내지 않는다");
        tokio::time::sleep(Duration::from_secs(30)).await;
        call_k(&rest, 1, Priority::Background).await.unwrap();
        call_k(&rest, 2, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().len(), 4, "확인 요청이 성공하면 다시 연다");
    }

    #[tokio::test(start_paused = true)]
    async fn three_failed_checks_stretch_the_gate_to_five_minutes() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![])));
        let rest = rest(&fake);
        call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        let mut waits = Vec::new();
        for i in 1..=4 {
            let wait = rest.gate_until().unwrap().unix() - rest.inner.clock.now().unix();
            tokio::time::sleep(Duration::from_secs(wait as u64)).await;
            let (probe, held) = tokio::join!(call_k(&rest, i, Priority::Screen), call_k(&rest, 100 + i, Priority::Screen));
            waits.push(gated_for(&rest, &probe.unwrap_err()).unwrap());
            assert!(matches!(held, Err(KiwoomError::Gated { .. })), "확인 요청이 나가는 동안 다른 요청은 보내지 않는다");
        }
        assert_eq!(waits, [30, 30, 300, 300]);
        assert_eq!(fake.market_sent().len(), 2 + 4, "확인은 한 번에 하나, 다시 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn only_the_check_request_reopens_the_gate() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::from_secs(1), move |s| {
            tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") { unavailable() } else { list_ok() })
        }));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let failing = rest.clone();
        let failing = tokio::spawn(async move { call_k(&failing, 0, Priority::Screen).await });
        tokio::time::sleep(Duration::from_millis(2000)).await;
        call_k(&rest, 1, Priority::Screen).await.unwrap();
        assert!(matches!(failing.await.unwrap(), Err(KiwoomError::Gated { .. })));
        assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Gated { .. })), "관문이 닫힌 뒤 도착한 다른 성공은 관문을 열지 않는다");
        assert_eq!(fake.market_sent().len(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn an_ambiguous_auth_failure_on_a_market_request_holds_every_request_for_ten_minutes_then_stops() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![indeterminate(), indeterminate()])));
        let rest = rest(&fake);
        let first = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert_eq!(category(Some(first.clone())), Some(Category::AuthIndeterminate));
        assert_eq!(gated_for(&rest, &first), Some(MIN_ISSUE_INTERVAL_SECS));
        let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
        assert!(matches!(rest.call(&daily, None, Priority::Screen, MergeScope::default()).await, Err(KiwoomError::Gated { .. })), "다른 API도 같은 자격증명이라 기다린다");
        assert_eq!(fake.market_sent().len(), 1);
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        let second = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
        assert!(matches!(&second, KiwoomError::Stopped(f) if f.category() == Category::AuthIndeterminate), "{second:?}");
        assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(_))));
        assert_eq!(fake.market_sent().len(), 2, "10분 뒤 확인 한 번, 그 뒤로는 사람이 다시 켤 때까지 보내지 않는다");
    }

    fn gate_wait(rest: &KiwoomRest) -> u64 {
        (rest.gate_until().unwrap().unix() - rest.inner.clock.now().unix()) as u64
    }

    fn bad_gateway() -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 502, next_key: None, body: "<html><head><title>502 Bad Gateway</title></head><body>Bad Gateway</body></html>".to_owned() })
    }

    #[tokio::test(start_paused = true)]
    async fn a_single_bad_gateway_page_is_sent_again_after_a_short_pause_and_closes_no_gate() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), list_ok(), list_ok()])));
        let rest = rest(&fake);
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        let sent = fake.market_sent();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1].at.duration_since(sent[0].at), CONFIRM_DELAY);
        assert!(rest.gate_until().is_none() && rest.gates().shared.is_none() && rest.health().phase == HealthPhase::Up);
        call_k(&rest, 1, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().len(), 3);
    }

    #[derive(Clone, Default)]
    struct CapturedLogs(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for CapturedLogs {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl CapturedLogs {
        fn capture(&self) -> tracing::subscriber::DefaultGuard {
            let writer = self.clone();
            tracing::subscriber::set_default(tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).with_max_level(tracing::Level::INFO).finish())
        }

        fn shadow_lines(&self) -> Vec<String> {
            let text = String::from_utf8(self.0.lock().unwrap().clone()).unwrap();
            text.lines().filter(|line| line.contains(SHADOW_LOG_TARGET)).map(str::to_owned).collect()
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_lone_bad_gateway_keeps_the_old_gate_behaviour_and_the_shadow_logs_one_line_that_would_not_close_and_resends_once() {
        let logs = CapturedLogs::default();
        let _capture = logs.capture();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), list_ok()])));
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        tr_call(&rest, ApiId::Ka10004, "a", Priority::Screen).await.unwrap();
        let sent = fake.market_sent();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1].at.duration_since(sent[0].at), CONFIRM_DELAY);
        assert!(rest.gate_until().is_none() && rest.gates().shared.is_none() && rest.health().phase == HealthPhase::Up);
        let lines = logs.shadow_lines();
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].contains("ka10004") && lines[0].contains("strength=Weak"), "{}", lines[0]);
        assert!(lines[0].contains("old_decision=닫지 않음·재전송 1회(500ms 뒤)"), "{}", lines[0]);
        assert!(lines[0].contains("new_decision=닫지 않음·재전송 1회(550ms 뒤)"), "{}", lines[0]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_maintenance_page_logs_only_the_first_answer_where_the_old_gate_still_asks_again_and_the_shadow_already_closes() {
        let logs = CapturedLogs::default();
        let _capture = logs.capture();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![maintenance_page(), maintenance_page()])));
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let err = tr_call(&rest, ApiId::Ka10004, "a", Priority::Screen).await.unwrap_err();
        assert!(matches!(err, KiwoomError::Gated { .. }), "{err:?}");
        assert_eq!(fake.market_sent().len(), 2, "옛 관문은 한 번 더 보내 확인한 뒤 닫는다");
        let lines = logs.shadow_lines();
        assert_eq!(lines.len(), 1, "둘째 응답에서는 옛 결정도 닫음이라 같다: {lines:?}");
        assert!(lines[0].contains("strength=Strong"), "{}", lines[0]);
        assert!(lines[0].contains("old_decision=닫지 않음·재전송 1회(500ms 뒤)") && lines[0].contains("new_decision=공유 관문 닫음·재전송 없음"), "{}", lines[0]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_tr_failing_inside_the_window_logs_nothing_when_both_decisions_close_the_shared_gate() {
        let logs = CapturedLogs::default();
        let _capture = logs.capture();
        let fake = fake_with(Duration::ZERO, |_| bad_gateway());
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let (first, second) = tokio::join!(tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen), tr_call(&rest, ApiId::Ka10099, "b", Priority::Screen));
        assert!(matches!(first, Err(KiwoomError::Gated { .. })) && matches!(second, Err(KiwoomError::Gated { .. })));
        let lines = logs.shadow_lines();
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].contains("ka10081") && lines[0].contains("new_decision=닫지 않음"), "둘째 TR의 응답은 옛·새 모두 공유 관문 닫음이다: {}", lines[0]);
    }

    #[tokio::test(start_paused = true)]
    async fn answers_that_are_only_served_write_no_shadow_line() {
        let logs = CapturedLogs::default();
        let _capture = logs.capture();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![list_ok(), list_ok(), list_ok(), list_ok(), list_ok()])));
        let rest = rest(&fake);
        for i in 0..5 {
            call_k(&rest, i, Priority::Screen).await.unwrap();
        }
        assert_eq!(fake.market_sent().len(), 5);
        assert!(logs.shadow_lines().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn other_requests_keep_going_while_the_bad_gateway_one_waits_to_be_sent_again() {
        let tokens = token_counter();
        let first = AtomicUsize::new(0);
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") && first.fetch_add(1, Ordering::SeqCst) == 0 { bad_gateway() } else { list_ok() })
        }));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let waiting = rest.clone();
        let waiting = tokio::spawn(async move { call_k(&waiting, 0, Priority::Screen).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        call_k(&rest, 1, Priority::Screen).await.unwrap();
        assert!(!waiting.is_finished() && rest.gate_until().is_none());
        waiting.await.unwrap().unwrap();
        assert_eq!(fake.market_sent().len(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_bad_gateway_page_twice_in_a_row_closes_the_shared_gate() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), bad_gateway()])));
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &err), Some(30));
        assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance);
        assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Gated { .. })));
        assert_eq!(fake.market_sent().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_tr_failing_inside_the_window_closes_the_gate_without_waiting_for_the_retry() {
        let fake = fake_with(Duration::ZERO, |_| bad_gateway());
        let rest = rest(&fake);
        let (first, second) = tokio::join!(tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen), tr_call(&rest, ApiId::Ka10099, "b", Priority::Screen));
        assert!(matches!(first, Err(KiwoomError::Gated { .. })) && matches!(second, Err(KiwoomError::Gated { .. })));
        assert_eq!(fake.market_sent().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_bad_gateway_answer_to_the_retry_still_closes_the_gate() {
        let fake = fake_with(CONFIRM_WINDOW * 2, |_| bad_gateway());
        let rest = rest(&fake);
        let err = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert!(matches!(err, KiwoomError::Gated { .. }), "{err:?}");
        assert_eq!(fake.market_sent().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_served_answer_between_two_bad_gateway_pages_leaves_the_gate_open() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| if s.cont.as_deref() == Some("k0") { bad_gateway() } else { list_ok() })
        }));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let failing = rest.clone();
        let failing = tokio::spawn(async move { call_k(&failing, 0, Priority::Screen).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        call_k(&rest, 1, Priority::Screen).await.unwrap();
        let err = failing.await.unwrap().unwrap_err();
        assert!(matches!(&err, KiwoomError::Failed(f) if f.category() == Category::UpstreamDown), "{err:?}");
        assert!(rest.gate_until().is_none());
        call_k(&rest, 2, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().len(), 4);
    }

    fn only_the_daily_chart_is_down() -> (Arc<FakeTransport>, Arc<std::sync::atomic::AtomicBool>) {
        let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let switch = down.clone();
        let fake = fake_with(Duration::ZERO, move |s| if s.api_id == ApiId::Ka10081 && switch.load(Ordering::SeqCst) { bad_gateway() } else { list_ok() });
        (fake, down)
    }

    fn sends_of(fake: &FakeTransport, api: ApiId) -> usize {
        fake.market_sent().iter().filter(|sent| sent.api_id == api).count()
    }

    #[tokio::test(start_paused = true)]
    async fn a_tr_that_alone_keeps_answering_bad_gateway_is_held_at_its_own_gate_while_others_flow() {
        let (fake, _down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        rest.issue_token().await.unwrap();
        for i in 0..20 {
            let failing = rest.clone();
            let failing = tokio::spawn(async move { tr_call(&failing, ApiId::Ka10081, &format!("chart{i}"), Priority::Screen).await });
            tokio::time::sleep(Duration::from_millis(100)).await;
            tr_call(&rest, ApiId::Ka10099, &format!("list{i}"), Priority::Screen).await.unwrap();
            failing.await.unwrap().unwrap_err();
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        assert!(sends_of(&fake, ApiId::Ka10081) <= 4, "{}", sends_of(&fake, ApiId::Ka10081));
        assert_eq!(sends_of(&fake, ApiId::Ka10099), 20);
        let gates = rest.gates();
        assert!(gates.shared.is_none(), "{gates:?}");
        assert_eq!(gates.paths.iter().map(|path| (path.api_id, path.stopped)).collect::<Vec<_>>(), [("ka10081", false)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_tr_that_was_already_down_when_others_answered_gets_its_own_gate_the_next_time() {
        let (fake, _down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let err = tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &err), Some(30), "다른 답이 하나도 없으면 상류 전체로 본다");
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10099, "probe", Priority::Screen).await.unwrap();
        let err = tr_call(&rest, ApiId::Ka10081, "again", Priority::Screen).await.unwrap_err();
        assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::EndpointDown(_), .. }), "{err:?}");
        assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance);
        assert!(rest.gates().shared.is_none());
        tr_call(&rest, ApiId::Ka10099, "flows", Priority::Screen).await.unwrap();
        assert_eq!(sends_of(&fake, ApiId::Ka10081), 4);
    }

    #[tokio::test(start_paused = true)]
    async fn a_single_tr_gate_probes_once_on_the_outage_waits_and_opens_when_the_tr_answers() {
        let (fake, down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        rest.issue_token().await.unwrap();
        let failing = rest.clone();
        let failing = tokio::spawn(async move { tr_call(&failing, ApiId::Ka10081, "first", Priority::Screen).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        tr_call(&rest, ApiId::Ka10099, "between", Priority::Screen).await.unwrap();
        let mut err = failing.await.unwrap().unwrap_err();
        let mut waits = Vec::new();
        for i in 0..5 {
            let wait = gated_for(&rest, &err).unwrap();
            waits.push(wait);
            tokio::time::sleep(Duration::from_secs(wait as u64)).await;
            let before = sends_of(&fake, ApiId::Ka10081);
            err = tr_call(&rest, ApiId::Ka10081, &format!("probe{i}"), Priority::Screen).await.unwrap_err();
            assert_eq!(sends_of(&fake, ApiId::Ka10081), before + 1);
        }
        assert_eq!(waits, [30, 60, 120, 300, 300]);
        down.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(300)).await;
        tr_call(&rest, ApiId::Ka10081, "healed", Priority::Screen).await.unwrap();
        assert!(rest.gates().paths.is_empty() && rest.gates().shared.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_shared_gate_hands_the_probe_to_another_tr_after_one_tr_fails_it() {
        let (fake, _down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
        tr_call(&rest, ApiId::Ka10099, "waited", Priority::Screen).await.unwrap_err();
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        let before = sends_of(&fake, ApiId::Ka10081);
        let yielded = tr_call(&rest, ApiId::Ka10081, "yielded", Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &yielded), Some(30));
        assert_eq!(sends_of(&fake, ApiId::Ka10081), before, "방금 확인에 실패한 TR은 다른 TR에 차례를 넘긴다");
        tr_call(&rest, ApiId::Ka10099, "takes-the-turn", Priority::Screen).await.unwrap();
        let err = tr_call(&rest, ApiId::Ka10081, "after", Priority::Screen).await.unwrap_err();
        assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::EndpointDown(_), .. }), "{err:?}");
        assert!(rest.gates().shared.is_none());
        tr_call(&rest, ApiId::Ka10099, "flows", Priority::Screen).await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_tr_that_failed_the_probe_probes_again_when_the_other_tr_does_not_come_back() {
        let (fake, down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        tr_call(&rest, ApiId::Ka10081, "quiet", Priority::Screen).await.unwrap_err();
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
        tr_call(&rest, ApiId::Ka10099, "waited", Priority::Screen).await.unwrap_err();
        down.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest)) + PROBE_YIELD).await;
        tr_call(&rest, ApiId::Ka10081, "alone", Priority::Screen).await.unwrap();
        assert!(rest.gates().shared.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn two_requests_of_one_tr_failing_together_wait_for_their_confirmations() {
        let (fake, _down) = only_the_daily_chart_is_down();
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        tr_call(&rest, ApiId::Ka10099, "before", Priority::Screen).await.unwrap();
        let failing = rest.clone();
        let failing = tokio::spawn(async move { tokio::join!(tr_call(&failing, ApiId::Ka10081, "a", Priority::Screen), tr_call(&failing, ApiId::Ka10081, "b", Priority::Screen)) });
        tokio::time::sleep(Duration::from_millis(100)).await;
        tr_call(&rest, ApiId::Ka10099, "between", Priority::Screen).await.unwrap();
        let (first, second) = failing.await.unwrap();
        first.unwrap_err();
        second.unwrap_err();
        let gates = rest.gates();
        assert!(gates.shared.is_none(), "{gates:?}");
        assert_eq!(gates.paths.iter().map(|path| path.api_id).collect::<Vec<_>>(), ["ka10081"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_tr_failing_with_nothing_answered_closes_the_shared_gate_even_after_an_earlier_outage() {
        let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let switch = down.clone();
        let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { bad_gateway() } else { list_ok() });
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        tokio::join!(tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen), tr_call(&rest, ApiId::Ka10099, "b", Priority::Screen)).0.unwrap_err();
        down.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10001, "recovered", Priority::Screen).await.unwrap();
        down.store(true, Ordering::SeqCst);
        tokio::time::sleep(CONFIRM_WINDOW * 2).await;
        tr_call(&rest, ApiId::Ka10081, "again", Priority::Screen).await.unwrap_err();
        assert!(rest.gates().shared.is_none());
        tr_call(&rest, ApiId::Ka10099, "again", Priority::Screen).await.unwrap_err();
        assert!(rest.gates().shared.is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn bad_gateway_pages_far_apart_are_each_a_first_one() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![bad_gateway(), list_ok(), bad_gateway(), list_ok()])));
        let rest = rest(&fake);
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        tokio::time::sleep(CONFIRM_WINDOW * 2).await;
        call_k(&rest, 1, Priority::Screen).await.unwrap();
        assert!(rest.gate_until().is_none());
        assert_eq!(fake.market_sent().len(), 4);
    }

    #[tokio::test(start_paused = true)]
    async fn maintenance_pages_on_six_trs_stop_no_path_and_probe_on_a_growing_interval() {
        let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let switch = down.clone();
        let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { maintenance_page() } else { list_ok() });
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let trs = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10099, ApiId::Ka10001, ApiId::Ka10095, ApiId::Ka20006];
        let results = futures::future::join_all(trs.iter().map(|&api| tr_call(&rest, api, "b", Priority::Screen))).await;
        for (api, result) in trs.iter().zip(&results) {
            let err = result.as_ref().unwrap_err();
            assert!(matches!(err, KiwoomError::Gated { .. }) && !err.manual_action_required(), "{api:?}: {err:?}");
            assert_eq!(err.shown().reason, ApiErrorReason::UpstreamMaintenance, "{api:?}");
            assert!(rest.stopped(*api).is_none(), "{api:?}: 점검 응답은 경로를 멈추지 않는다");
        }
        assert!(rest.halted().is_none() && rest.stopped(ApiId::Au10001).is_none() && rest.upstream_down_since().is_some());
        assert!(fake.market_sent().len() <= trs.len());

        let mut waits = Vec::new();
        for i in 0..5 {
            let wait = gate_wait(&rest);
            waits.push(wait);
            tokio::time::sleep(Duration::from_secs(wait - 1)).await;
            let before = fake.market_sent().len();
            assert!(matches!(tr_call(&rest, ApiId::Ka10081, &format!("early{i}"), Priority::Screen).await, Err(KiwoomError::Gated { .. })));
            assert_eq!(fake.market_sent().len(), before, "관문 시각 전에는 키움에 보내지 않는다");
            tokio::time::sleep(Duration::from_secs(1)).await;
            let (probe, held) = tokio::join!(tr_call(&rest, ApiId::Ka10081, &format!("probe{i}"), Priority::Screen), tr_call(&rest, ApiId::Ka10099, &format!("held{i}"), Priority::Screen));
            assert!(matches!(probe, Err(KiwoomError::Gated { .. })) && matches!(held, Err(KiwoomError::Gated { .. })));
            assert_eq!(fake.market_sent().len(), before + 1, "확인 요청 한 건만 보낸다");
        }
        waits.push(gate_wait(&rest));
        assert_eq!(waits, [30, 60, 120, 300, 300, 300], "30초 -> 1분 -> 2분 -> 5분 상한");

        down.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10081, "up", Priority::Screen).await.unwrap();
        tr_call(&rest, ApiId::Ka10099, "up", Priority::Screen).await.unwrap();
        assert!(rest.gate_until().is_none() && rest.health().phase == HealthPhase::Recovering, "확인 요청이 성공하면 관문이 열리고 복구 중으로 간다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_maintenance_page_and_a_failed_probe_put_kiwoom_in_outage_until_two_clean_minutes_after_the_probe() {
        let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let switch = down.clone();
        let fake = fake_with(Duration::ZERO, move |_| if switch.load(Ordering::SeqCst) { maintenance_page() } else { list_ok() });
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let mut notices = rest.upstream_notices();
        let mut phases = rest.watch_health();
        tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen).await.unwrap_err();
        assert_eq!((rest.health().phase, rest.health().witnesses_down), (HealthPhase::Suspect, 1), "TR 하나의 점검 응답만으로는 장애로 보지 않는다");
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10081, "probe", Priority::Screen).await.unwrap_err();
        assert_eq!(rest.health().phase, HealthPhase::Outage, "공유 관문의 확인 요청이 두 번째 증인이다");
        assert_eq!(*phases.borrow_and_update(), HealthPhase::Outage);
        assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageBegan { .. })));

        down.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(gate_wait(&rest))).await;
        tr_call(&rest, ApiId::Ka10099, "up", Priority::Screen).await.unwrap();
        assert_eq!(rest.health().phase, HealthPhase::Recovering);
        tokio::time::sleep(Duration::from_secs(119)).await;
        assert_eq!(rest.health().phase, HealthPhase::Recovering);
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(rest.health().phase, HealthPhase::Up);
        assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageEnded { .. })));
        assert!(notices.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_repeated_maintenance_page_on_the_connecting_issue_is_an_outage_but_the_first_and_a_daily_reissue_are_not() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |sent| if sent.api_id == ApiId::Au10001 { maintenance_page() } else { list_ok() }));
        let connecting = rest(&fake);
        let mut notices = connecting.upstream_notices();
        connecting.set_access(Access::Connecting);
        connecting.issue_token().await.unwrap_err();
        assert_eq!(connecting.health().phase, HealthPhase::Suspect, "연결 중 첫 발급 상류 장애는 의심이다");
        assert!(notices.try_recv().is_err());

        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        connecting.issue_token().await.unwrap_err();
        let report = connecting.health();
        assert_eq!(report.phase, HealthPhase::Outage, "다시 연결한 발급도 상류 장애면 장애다");
        assert!(report.next_probe_ms.is_some(), "다음 확인 시각이 잡혀야 다시 연결이 따른다");
        assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::OutageBegan { .. })));

        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        connecting.issue_token().await.unwrap_err();
        assert!(notices.try_recv().is_err(), "같은 장애 동안 알림을 되풀이하지 않는다");

        let connected = rest(&fake);
        connected.issue_token().await.unwrap_err();
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        connected.issue_token().await.unwrap_err();
        assert_eq!(connected.health().phase, HealthPhase::Suspect, "연결된 채 하는 매일 재발급은 되풀이돼도 증인 하나다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_connecting_maintenance_page_long_after_a_disconnected_one_is_a_first_answer_again() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |sent| if sent.api_id == ApiId::Au10001 { maintenance_page() } else { list_ok() }));
        let rest = rest(&fake);
        let mut notices = rest.upstream_notices();
        rest.set_access(Access::Connecting);
        rest.issue_token().await.unwrap_err();
        rest.set_access(Access::Closed);
        rest.set_access(Access::Connecting);
        tokio::time::sleep(Duration::from_secs(601)).await;
        rest.issue_token().await.unwrap_err();
        assert_eq!(rest.health().phase, HealthPhase::Suspect, "사용자가 끊은 뒤의 연결은 새 시작이다");
        assert!(notices.try_recv().is_err());

        tokio::time::sleep(Duration::from_secs(3 * 24 * 3600)).await;
        rest.set_access(Access::Connecting);
        rest.issue_token().await.unwrap_err();
        assert_eq!(rest.health().phase, HealthPhase::Suspect, "사흘 뒤 새 연결의 첫 상류 장애 답은 첫 번째다");
        assert!(notices.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_link_closed_by_an_upstream_that_does_not_answer_refuses_with_a_reason_that_saved_bars_can_answer() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = rest(&fake);
        let retry_at = rest.inner.clock.now().plus_secs(600);
        rest.set_access(Access::Interrupted { retry_at: Some(retry_at) });
        let interrupted = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        let shown = interrupted.shown();
        assert_eq!((shown.code, shown.reason, shown.retry_at), (ApiErrorCode::KiwoomUnavailable, ApiErrorReason::UpstreamMaintenance, Some(retry_at)));
        assert!(!shown.manual_action_required);

        rest.set_access(Access::Closed);
        let closed = call_k(&rest, 1, Priority::Screen).await.unwrap_err();
        assert_eq!((closed.clone(), closed.shown().reason), (KiwoomError::NotConnected, ApiErrorReason::NotConnected), "키가 없거나 끈 연결은 그대로 미연결이다");
        assert!(fake.market_sent().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_reconnect_after_an_interruption_lets_its_own_requests_through_while_readers_still_see_the_closed_link() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = rest(&fake);
        rest.set_access(Access::Reconnecting);
        assert_eq!(rest.blocked(), Some(KiwoomError::Interrupted { retry_at: None }), "읽는 쪽은 닫힌 연결로 본다");
        call_k(&rest, 0, Priority::Screen).await.unwrap();
        assert_eq!(fake.market_sent().len(), 1, "다시 연결하는 중의 요청은 나간다");

        rest.set_access(Access::Connecting);
        assert_eq!(rest.blocked(), None, "처음 연결하는 중은 읽는 쪽에도 닫히지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn the_gate_report_names_the_shared_gate_and_each_stopped_or_gated_path() {
        let fake = fake_with(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Ka10099 => ok(json!({"list": "not a list", "return_code": 0}), None),
            _ => maintenance_page(),
        });
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        tr_call(&rest, ApiId::Ka10081, "a", Priority::Screen).await.unwrap_err();
        let report = rest.gates();
        let shared_until = rest.gate_until().map(|at| UnixSeconds(at.unix()));
        assert_eq!(report.shared, Some(GateView { reason: ApiErrorReason::UpstreamMaintenance, until: shared_until, probing: false }));
        assert!(report.upstream_down_since.is_none() && shared_until.is_some(), "TR 하나의 점검 응답은 관문만 닫고 장애 시작으로 보지 않는다");
        assert_eq!(rest.health().phase, HealthPhase::Suspect);
        let path_until = report.paths[0].gate.until;
        assert_eq!(report.paths, [PathGateReport { api_id: "ka10099", stopped: false, gate: GateView { reason: ApiErrorReason::Protocol, until: path_until, probing: false } }]);
        assert!(path_until.is_some());
        rest.clear_stopped_paths();
        assert!(rest.gates().paths.is_empty());
    }

    #[test]
    fn user_messages_carry_the_reason_but_never_the_broker_name_its_text_or_a_page_body() {
        let page = error::judge(ApiId::Ka10081, 200, "<!DOCTYPE html><html><body>키움 시스템 점검 MARKER-HTML</body></html>").unwrap_err();
        let echoed = error::judge(ApiId::Ka10081, 200, r#"{"return_code": 20, "return_msg": "MARKER-ECHO 키움 장애 [2000](999999:한투 점검)"}"#).unwrap_err();
        let rejected = error::judge(ApiId::Ka10081, 200, r#"{"return_code": 20, "return_msg": "[2000](571489:합성 MARKER-KNOWN)"}"#).unwrap_err();
        let auth = error::judge(Endpoint::ISSUE, 200, r#"{"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다 MARKER-AUTH]"}"#).unwrap_err();
        let until = KstTime::from_unix(1_800_000_000);
        let errors = [
            KiwoomError::Failed(page.clone()),
            KiwoomError::Gated { until, cause: GateCause::Failure(page) },
            KiwoomError::Failed(echoed.clone()),
            KiwoomError::Stopped(echoed),
            KiwoomError::Failed(rejected),
            KiwoomError::Stopped(auth),
            KiwoomError::Gated { until, cause: GateCause::IssueInterval },
            KiwoomError::NotConnected,
            KiwoomError::Interrupted { retry_at: Some(until) },
            KiwoomError::Interrupted { retry_at: None },
        ];
        for error in &errors {
            let message = error.user_message();
            assert!(!message.is_empty(), "{error:?}");
            for banned in ["키움", "한투", "점검", "장애", "MARKER", "<", "html", "ka1", "au1", "HTTP", "200", "571489", "999999", "8050", "[", "("] {
                assert!(!message.contains(banned), "{banned} in {message:?} ({error:?})");
            }
        }
        assert!(errors[1].user_message().ends_with(&format!("{until}에 다시 시도합니다")), "{}", errors[1].user_message());
        assert!(errors[4].user_message().contains("장이 열리지 않는 날입니다"), "{}", errors[4].user_message());
        assert!(errors[5].user_message().contains("공인 IP"), "{}", errors[5].user_message());
    }

    #[test]
    fn the_outage_wait_spreads_by_at_most_twenty_percent() {
        let wait = Duration::from_secs(300);
        assert_eq!(Jitter::none().spread(wait), wait);
        assert_eq!(Jitter::percent(20).spread(wait), Duration::from_secs(360));
        assert_eq!(Jitter::percent(-90).spread(wait), Duration::from_secs(240));
        for _ in 0..50 {
            assert!((240..=360).contains(&Jitter::random().spread(wait).as_secs()));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_maintenance_page_on_the_issue_request_waits_the_issue_interval_and_never_stops_issuing() {
        let issues = Arc::new(AtomicUsize::new(0));
        let counter = issues.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) < 2 => maintenance_page(),
            ApiId::Au10001 => token(1),
            _ => list_ok(),
        }));
        let rest = rest(&fake);
        for i in 0..2 {
            let err = call_k(&rest, i, Priority::Screen).await.unwrap_err();
            assert!(matches!(&err, KiwoomError::Gated { cause: GateCause::Failure(f), .. } if f.category() == Category::UpstreamDown), "{err:?}");
            assert_eq!(gated_for(&rest, &err), Some(MIN_ISSUE_INTERVAL_SECS));
            assert!(rest.stopped(ApiId::Au10001).is_none() && rest.halted().is_none(), "발급 점검 응답은 반복해도 발급을 멈추지 않는다");
            tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        }
        call_k(&rest, 2, Priority::Screen).await.unwrap();
        assert_eq!((issues.load(Ordering::SeqCst), fake.market_sent().len()), (3, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn an_ambiguous_auth_failure_that_kiwoom_keeps_answering_after_an_outage_halts() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![maintenance_page(), maintenance_page(), indeterminate(), indeterminate()])));
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        assert_eq!(gated_for(&rest, &call_k(&rest, 0, Priority::Screen).await.unwrap_err()), Some(30));
        assert_eq!(rest.health().phase, HealthPhase::Suspect);
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert_eq!(gated_for(&rest, &call_k(&rest, 1, Priority::Screen).await.unwrap_err()), Some(MIN_ISSUE_INTERVAL_SECS));
        assert!(!rest.inner.lock().upstream.take_issue_exemption(), "점검이 아닌 형식 맞는 봉투를 받으면 상류 장애 표시를 지운다");
        assert!(rest.halted().is_none());
        tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64)).await;
        assert!(matches!(call_k(&rest, 2, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthIndeterminate));
        assert!(rest.halted().is_some(), "점검 뒤 인증 불확실이 계속되면 원래대로 멈춘다");
    }

    #[tokio::test(start_paused = true)]
    async fn an_ambiguous_auth_failure_on_the_issue_request_right_after_an_outage_is_waited_out_once_before_the_repeat_policy_counts() {
        let issues = Arc::new(AtomicUsize::new(0));
        let counter = issues.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Au10001 if counter.fetch_add(1, Ordering::SeqCst) == 0 => maintenance_page(),
            ApiId::Au10001 => indeterminate(),
            _ => list_ok(),
        }));
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let wait = Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64);
        for i in 0..3 {
            let err = call_k(&rest, i, Priority::Screen).await.unwrap_err();
            assert_eq!(gated_for(&rest, &err), Some(MIN_ISSUE_INTERVAL_SECS), "{i}: {err:?}");
            assert!(rest.stopped(ApiId::Au10001).is_none() && rest.halted().is_none(), "{i}: 점검 직후 첫 불확실과 그 다음 첫 반복은 발급을 멈추지 않는다");
            tokio::time::sleep(wait).await;
        }
        assert!(matches!(call_k(&rest, 3, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthIndeterminate));
        assert!(rest.stopped(ApiId::Au10001).is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_real_auth_failure_after_one_outage_halts_instead_of_probing_forever() {
        let sent = Arc::new(AtomicUsize::new(0));
        let counter = sent.clone();
        let fake = fake_with(Duration::ZERO, move |_| if counter.fetch_add(1, Ordering::SeqCst) < 2 { maintenance_page() } else { indeterminate() });
        let rest = rest(&fake);
        rest.set_jitter(Jitter::none());
        let _ = call_k(&rest, 0, Priority::Screen).await;
        for i in 1..10 {
            tokio::time::sleep(Duration::from_secs(MIN_ISSUE_INTERVAL_SECS as u64 + 30)).await;
            let _ = call_k(&rest, i, Priority::Screen).await;
        }
        assert!(rest.halted().is_some());
        assert!(fake.market_sent().len() <= 5, "멈춘 뒤에는 확인 요청도 보내지 않는다: {}", fake.market_sent().len());
    }

    #[tokio::test(start_paused = true)]
    async fn an_invalid_token_twice_after_an_outage_halts_everything() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, replies(vec![maintenance_page(), maintenance_page(), invalid_token(), invalid_token(), list_ok()])));
        let (rest, _guards) = rest_with_saved_token(&fake);
        rest.set_jitter(Jitter::none());
        call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert!(matches!(call_k(&rest, 1, Priority::Screen).await, Err(KiwoomError::Stopped(f)) if f.category() == Category::TokenInvalid));
        assert!(rest.halted().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_schema_break_closes_only_its_path_for_thirty_minutes_then_two_hours_then_six() {
        let broken = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let flag = broken.clone();
        let fake = fake_with(Duration::ZERO, move |s| match s.api_id.market().unwrap() {
            ApiId::Ka10099 if flag.load(Ordering::SeqCst) => ok(json!({"list": "not a list", "return_code": 0}), None),
            ApiId::Ka10099 => list_ok(),
            _ => ok(json!({"return_code": 0, "stk_dt_pole_chart_qry": []}), None),
        });
        let rest = rest(&fake);
        let mut notices = rest.upstream_notices();
        let first = call_k(&rest, 0, Priority::Screen).await.unwrap_err();
        assert_eq!(category(Some(first.clone())), Some(Category::Protocol));
        assert!(rest.stopped(ApiId::Ka10099).is_none() && rest.gate_until().is_none() && !first.manual_action_required());
        let daily = crate::kiwoom::api::DailyChart::new(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx, KstDate::new(2026, 11, 9).unwrap());
        rest.call(&daily, None, Priority::Screen, MergeScope::default()).await.unwrap();
        let mut waits = vec![gated_for(&rest, &first).unwrap()];
        for i in 1..=3 {
            tokio::time::sleep(Duration::from_secs(*waits.last().unwrap() as u64)).await;
            waits.push(gated_for(&rest, &call_k(&rest, i, Priority::Screen).await.unwrap_err()).unwrap());
        }
        assert_eq!(waits, [1800, 7200, 21600, 21600], "30분 -> 2시간 -> 6시간 상한");
        assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 4);
        assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::SchemaBroke { endpoint, .. }) if endpoint == Endpoint::from(ApiId::Ka10099)));
        assert!(notices.try_recv().is_err(), "같은 형식 깨짐은 첫 번째만 알린다");
        broken.store(false, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(21600)).await;
        call_k(&rest, 10, Priority::Screen).await.unwrap();
        broken.store(true, Ordering::SeqCst);
        assert_eq!(gated_for(&rest, &call_k(&rest, 11, Priority::Screen).await.unwrap_err()), Some(1800), "형식이 맞는 응답을 받으면 횟수를 다시 센다");
        assert!(matches!(notices.try_recv(), Ok(UpstreamNotice::SchemaBroke { .. })), "횟수를 다시 센 뒤 깨지면 다시 알린다");
        assert_eq!(rest.health().phase, HealthPhase::Up, "형식 깨짐은 증권사 전체 장애가 아니다");
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_schema_breaks_on_one_tr_count_as_one_incident() {
        let fake = fake_with(Duration::from_secs(2), move |_| ok(json!({"list": "not a list", "return_code": 0}), None));
        let rest = rest(&fake);
        let start = rest.inner.clock.now();
        let errs = futures::future::join_all((0..3).map(|i| call_k(&rest, i, Priority::Screen))).await;
        assert_eq!(sent_of(&fake, ApiId::Ka10099).len(), 3, "세 요청이 관문이 닫히기 전에 모두 나갔다");
        for err in errs.into_iter().map(Result::unwrap_err) {
            let wait = err.retry_at().unwrap().unix() - start.unix();
            assert!((1800..1830).contains(&wait), "첫 사고는 30분 칸 하나만 간다: {wait}초");
        }
        tokio::time::sleep(Duration::from_secs(1830)).await;
        let probe = call_k(&rest, 9, Priority::Screen).await.unwrap_err();
        assert_eq!(gated_for(&rest, &probe), Some(7200), "확인 요청이 실패해야 다음 칸이다");
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_that_gets_a_maintenance_page_fails_without_closing_a_gate() {
        let fake = write_fake(vec![maintenance_page(), list_ok()]);
        let rest = real_rest(&fake).await;
        let (call, transmitted) = tracked_write_call(&rest, BUY_WRITE, "order", None);
        let err = call.await.unwrap_err();
        assert!(matches!(&err, KiwoomError::Failed(f) if f.category() == Category::UpstreamDown), "{err:?}");
        assert!(transmitted.happened() && rest.gate_until().is_none());
        assert_eq!(fake.market_sent().len(), 1, "주문 쓰기는 다시 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn unparseable_body_is_a_parse_error() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| ok(json!({"list": "not a list", "return_code": 0}), None))
        }));
        let rest = rest(&fake);
        assert_eq!(category(rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.err()), Some(Category::Protocol));
        assert_eq!(category(rest.call(&StockList::KOSDAQ, None, Priority::Screen, MergeScope::default()).await.err()), Some(Category::Protocol));
        assert_eq!(fake.market_sent().len(), 1, "형식이 틀린 경로로는 다시 보내지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_schema_failure_keeps_the_http_status_and_return_code_it_received() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| ok(json!({"return_code": 0, "return_msg": "정상"}), None))));
        let rest = rest(&fake);
        let err = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.unwrap_err();
        let f = err.failure().unwrap();
        assert_eq!((f.category(), f.http_status(), f.return_code()), (Category::Protocol, Some(200), Some(0)));
    }

    #[tokio::test(start_paused = true)]
    async fn continuation_headers_round_trip() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            tokens(s).unwrap_or_else(|| ok(json!({"list": [], "return_code": 0}), (s.cont.is_none()).then_some("NEXT-1")))
        }));
        let rest = rest(&fake);
        let p1 = rest.call(&StockList::EXCHANGE, None, Priority::Screen, MergeScope::default()).await.unwrap();
        assert_eq!(p1.next, Some(ContKey::new("NEXT-1")));
        let p2 = rest.call(&StockList::EXCHANGE, p1.next.as_ref(), Priority::Screen, MergeScope::default()).await.unwrap();
        assert_eq!(p2.next, None);
        assert_eq!(fake.market_sent()[1].cont.as_deref(), Some("NEXT-1"));
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_sent_when_the_issue_request_time_cannot_be_saved() {
        let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let state_dir = file.path().parent().unwrap().to_owned();
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), Some(file));
        std::fs::create_dir_all(state_dir.parent().unwrap()).unwrap();
        std::fs::write(&state_dir, "디렉터리 자리를 일반 파일이 막는다").unwrap();
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(list_ok)));
        let rest = KiwoomRest::new(Arc::new(fake.clone()), auth, Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0)));
        assert!(rest.issue_token().await.is_err());
        assert!(call_k(&rest, 0, Priority::Screen).await.is_err());
        assert!(rest.issue_token().await.is_err());
        assert_eq!(fake.sent().len(), 0, "{:?}", fake.sent().iter().map(|s| s.api_id).collect::<Vec<_>>());
    }
    #[test]
    fn a_kiwoom_failure_shows_its_code_reason_and_resume_time_from_one_place() {
        use crate::api::{ApiErrorCode as C, ApiErrorReason as R};
        use crate::kiwoom::error::judge;
        use crate::kiwoom::transport::{Stage, TransportError};
        let rejected = |detail: u16| KiwoomError::Failed(judge(ApiId::Ka10081, 200, &format!(r#"{{"return_code": 3, "return_msg": "실패[{detail}:사유]"}}"#)).unwrap_err());
        let transport = |stage, timed_out| KiwoomError::Failed(Failure::transport(ApiId::Ka10081, TransportError { stage, timed_out }));
        let until = kst(KstDate::new(2026, 11, 9).unwrap(), 9, 10, 0);
        let cases = [
            (rejected(1700), C::KiwoomUnavailable, R::RateLimited),
            (rejected(8005), C::KiwoomAuthFailed, R::TokenInvalid),
            (rejected(8003), C::KiwoomAuthFailed, R::AuthIndeterminate),
            (rejected(1901), C::UnknownSymbol, R::SymbolMismatch),
            (rejected(1501), C::Internal, R::InvalidRequest),
            (rejected(2000), C::KiwoomUnavailable, R::BusinessRejected),
            (transport(Stage::AwaitResponse, true), C::KiwoomUnavailable, R::KiwoomTimeout),
            (transport(Stage::Connect, false), C::KiwoomUnavailable, R::KiwoomUnreachable),
            (KiwoomError::NotConnected, C::KiwoomUnavailable, R::NotConnected),
            (KiwoomError::Gated { until, cause: GateCause::IssueInterval }, C::KiwoomUnavailable, R::IssueInterval),
        ];
        for (error, code, reason) in cases {
            let shown = error.shown();
            assert_eq!((shown.code, shown.reason), (code, reason), "{error}");
            assert_eq!((shown.retry_at, shown.manual_action_required), (error.retry_at(), error.manual_action_required()), "{error}");
        }
        assert_eq!(KiwoomError::Gated { until, cause: GateCause::IssueInterval }.shown().retry_at, Some(until));
    }

    fn at_ms(sent: &[Sent], origin: Instant) -> Vec<u64> {
        sent.iter().map(|s| s.at.duration_since(origin).as_millis() as u64).collect()
    }

    fn sent_of(fake: &FakeTransport, api: impl Into<Endpoint>) -> Vec<Sent> {
        let api = api.into();
        fake.market_sent().into_iter().filter(|s| s.api_id == api).collect()
    }

    fn fake_with(latency: Duration, handler: impl Fn(&Sent) -> Result<HttpResponse, TransportError> + Send + Sync + 'static) -> Arc<FakeTransport> {
        let tokens = token_counter();
        Arc::new(FakeTransport::new(latency, move |s| tokens(s).unwrap_or_else(|| handler(s))))
    }

    fn limited_with(allowance: Option<u32>) -> Result<HttpResponse, TransportError> {
        let counted = allowance.map(|n| format!(" 유량={n}, API ID=ka10080")).unwrap_or_default();
        status(429, json!({"return_code": 5, "return_msg": format!("허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다.{counted}]")}))
    }

    type Call<'a> = futures::future::BoxFuture<'a, Result<(), KiwoomError>>;

    fn tr_call<'a>(rest: &'a KiwoomRest, api: impl Into<Endpoint>, body: &str, priority: Priority) -> Call<'a> {
        let dispatch = Dispatch { endpoint: api.into(), body: body.to_owned(), cont: None, priority, scope: MergeScope::default(), admit: None, once: None };
        Box::pin(async move { rest.call_endpoint(dispatch, |_: &serde_json::Value| true).await.map(drop) })
    }

    fn write_call<'a>(rest: &'a KiwoomRest, api: TradingApiId, body: &str, admit: Option<Admission>) -> Call<'a> {
        tracked_write_call(rest, api, body, admit).0
    }

    fn tracked_write_call<'a>(rest: &'a KiwoomRest, api: TradingApiId, body: &str, admit: Option<Admission>) -> (Call<'a>, Transmitted) {
        let transmitted = Transmitted::default();
        let dispatch = Dispatch {
            endpoint: api.into(),
            body: body.to_owned(),
            cont: None,
            priority: Priority::Order,
            scope: MergeScope::default(),
            admit,
            once: Some(SendOnce { transmitted: transmitted.clone() }),
        };
        (Box::pin(async move { rest.call_endpoint(dispatch, |_: &serde_json::Value| true).await.map(drop) }), transmitted)
    }

    async fn all_ok(calls: Vec<Call<'_>>) {
        for r in futures::future::join_all(calls).await {
            r.unwrap();
        }
    }

    async fn real_rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
        let rest = rest_in(fake, KiwoomEnvironment::Real);
        rest.issue_token().await.unwrap();
        rest
    }

    #[tokio::test(start_paused = true)]
    async fn one_tr_sends_five_at_once_and_the_sixth_when_its_window_frees() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        all_ok((0..12).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("b{i}"), Priority::Screen)).collect()).await;
        let sent = fake.market_sent();
        assert_eq!(at_ms(&sent, origin), [0, 0, 0, 0, 0, 1050, 1050, 1050, 1050, 1050, 2100, 2100]);
        assert_at_most_per_second(&sent, 5);
    }

    #[tokio::test(start_paused = true)]
    async fn a_full_tr_does_not_hold_back_other_trs_and_keeps_priority_inside_the_tr() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let screen = |i: usize| tr_call(&rest, ApiId::Ka10080, &format!("s{i}"), Priority::Screen);
        let background = |i: usize| tr_call(&rest, ApiId::Ka10080, &format!("b{i}"), Priority::Background);
        let mut calls: Vec<Call> = (1..=5).map(screen).collect();
        calls.extend((1..=5).map(background));
        calls.push(screen(6));
        calls.push(tr_call(&rest, ApiId::Ka10081, "other", Priority::Background));
        all_ok(calls).await;
        let sent = fake.market_sent();
        let order: Vec<_> = sent.iter().map(|s| s.body.clone()).collect();
        assert_eq!(order, ["s1", "s2", "s3", "s4", "s5", "other", "s6", "b1", "b2", "b3", "b4", "b5"]);
        assert_eq!(at_ms(&sent, origin), [0, 0, 0, 0, 0, 0, 1050, 1050, 1050, 2100, 2100, 2100], "화면이 쓰는 TR이라 배경은 창의 3칸까지만 쓴다");
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_goes_before_a_screen_request_of_the_same_tr() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        all_ok((0..4).map(|i| tr_call(&rest, ApiId::Ka10001, &format!("e{i}"), Priority::Screen)).collect()).await;
        tokio::time::sleep(Duration::from_millis(10)).await;
        all_ok(vec![tr_call(&rest, ApiId::Ka10001, "screen", Priority::Screen), tr_call(&rest, ApiId::Ka10001, "order", Priority::Order)]).await;
        let sent = fake.market_sent();
        let last: Vec<_> = sent[4..].iter().map(|s| (s.body.as_str(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(last, [("order", 10), ("screen", 1050)]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_four_order_write_trs_share_one_window_and_queries_do_not_wait() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let [buy, sell, revise, cancel] = TradingApiId::ORDER_WRITES;
        let writes = [buy, sell, revise, cancel, buy, sell];
        let mut calls: Vec<Call> = vec![tr_call(&rest, ApiId::Ka10001, "screen-same-lane", Priority::Screen), tr_call(&rest, TradingApiId::BALANCE_READ, "account", Priority::Screen)];
        calls.extend(writes.iter().enumerate().map(|(i, api)| write_call(&rest, *api, &format!("w{i}"), None)));
        all_ok(calls).await;
        let sent = fake.market_sent();
        let writes_at: Vec<_> = sent.iter().filter(|s| s.body.starts_with('w')).map(|s| (s.body.as_str(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(writes_at, [("w0", 0), ("w1", 0), ("w2", 0), ("w3", 0), ("w4", 0), ("w5", 1050)]);
        let queries: Vec<_> = sent.iter().filter(|s| !s.body.starts_with('w')).map(|s| s.at.duration_since(origin).as_millis() as u64).collect();
        assert_eq!(queries, [0, 0]);
        assert_eq!(sent.iter().position(|s| s.body == "w0"), Some(0), "주문 요청이 먼저 나간다");
    }

    #[tokio::test(start_paused = true)]
    async fn mock_queue_counts_the_order_writes_as_one_window_of_one() {
        let fake = fake_with(Duration::from_millis(10), |_| list_ok());
        let rest = rest_in(&fake, KiwoomEnvironment::Mock);
        rest.issue_token().await.unwrap();
        let origin = Instant::now();
        all_ok(vec![
            write_call(&rest, BUY_WRITE, "w0", None),
            write_call(&rest, SELL_WRITE, "w1", None),
            tr_call(&rest, ApiId::Ka10001, "q", Priority::Screen),
        ])
        .await;
        let at: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(at, [("w0".to_owned(), 0), ("q".to_owned(), 0), ("w1".to_owned(), 1050)]);
    }

    async fn call_at(rest: &KiwoomRest, after_ms: u64, api: ApiId, body: &str) -> Result<(), KiwoomError> {
        tokio::time::sleep(Duration::from_millis(after_ms)).await;
        tr_call(rest, api, body, Priority::Screen).await
    }

    #[tokio::test(start_paused = true)]
    async fn a_rate_limited_request_is_sent_again_when_its_window_frees_while_other_trs_keep_going() {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "c" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let (a, b, c, d) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 100, ApiId::Ka10080, "b"), call_at(&rest, 200, ApiId::Ka10080, "c"), call_at(&rest, 300, ApiId::Ka10081, "d"));
        a.unwrap();
        b.unwrap();
        c.unwrap();
        d.unwrap();
        let sent = fake.market_sent();
        let timeline: Vec<_> = sent.iter().map(|s| (s.body.as_str(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(timeline, [("a", 0), ("b", 100), ("c", 200), ("d", 300), ("c", 1050)]);
    }

    async fn window_after_a_limit_response(allowance: Option<u32>) -> (Vec<u64>, Vec<u64>) {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(allowance) } else { list_ok() });
        let rest = real_rest(&fake).await;
        all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("x{i}"), Priority::Screen)).collect()).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        let origin = Instant::now();
        let mut calls: Vec<Call> = (0..6).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("w{i}"), Priority::Screen)).collect();
        calls.extend((0..6).map(|i| tr_call(&rest, ApiId::Ka10081, &format!("y{i}"), Priority::Screen)));
        all_ok(calls).await;
        let after = |api: ApiId| at_ms(&sent_of(&fake, api).into_iter().filter(|s| s.at >= origin).collect::<Vec<_>>(), origin);
        (after(ApiId::Ka10080), after(ApiId::Ka10081))
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_response_with_a_count_changes_only_that_trs_limit() {
        let (limited, other) = window_after_a_limit_response(Some(2)).await;
        assert_eq!(limited, [0, 0, 1050, 1050, 2100, 2100], "유량=2 뒤 그 TR은 최근 1초 2건까지");
        assert_eq!(other, [0, 0, 0, 0, 0, 1050], "다른 TR의 한도는 그대로");
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_response_without_a_count_keeps_the_limit() {
        let (limited, _) = window_after_a_limit_response(None).await;
        assert_eq!(limited, [0, 0, 0, 0, 0, 1050]);
    }

    fn write_fake(replies: Vec<Result<HttpResponse, TransportError>>) -> Arc<FakeTransport> {
        Arc::new(FakeTransport::new(Duration::ZERO, replies_for_writes(replies)))
    }

    fn replies_for_writes(seq: Vec<Result<HttpResponse, TransportError>>) -> impl Fn(&Sent) -> Result<HttpResponse, TransportError> {
        replies(seq)
    }

    fn the_write(rest: &KiwoomRest) -> Call<'_> {
        write_call(rest, BUY_WRITE, "order", None)
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_that_is_rate_limited_is_sent_again_when_the_bundle_window_frees() {
        let fake = write_fake(vec![limited_with(Some(5)), list_ok()]);
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        the_write(&rest).await.unwrap();
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 1050]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_fails_with_the_rate_limit_after_three_sends() {
        let fake = write_fake(vec![limited_with(Some(5)), limited_with(Some(5)), limited_with(Some(5)), list_ok()]);
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let err = the_write(&rest).await.unwrap_err();
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 1050, 2100]);
        assert!(matches!(err, KiwoomError::Failed(_)), "{err:?}");
        assert_eq!(category(Some(err)), Some(Category::RateLimit));
        assert_eq!(rest.gate_until(), None, "주문 쓰기는 관문을 닫지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_is_sent_once_when_the_resend_switch_is_off() {
        let fake = write_fake(vec![limited_with(Some(5)), list_ok()]);
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, 0, None);
        rest.issue_token().await.unwrap();
        assert_eq!(category(the_write(&rest).await.err()), Some(Category::RateLimit));
        assert_eq!(fake.market_sent().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_checks_admission_again_before_sending_again() {
        let fake = write_fake(vec![limited_with(Some(5)), list_ok()]);
        let rest = real_rest(&fake).await;
        let checks = Arc::new(AtomicUsize::new(0));
        let admit: Admission = {
            let checks = checks.clone();
            Arc::new(move || checks.fetch_add(1, Ordering::SeqCst) == 0)
        };
        let (call, transmitted) = tracked_write_call(&rest, BUY_WRITE, "order", Some(admit));
        let err = call.await.unwrap_err();
        assert_eq!(err, KiwoomError::NotConnected);
        assert_eq!(fake.market_sent().len(), 1);
        assert_eq!(checks.load(Ordering::SeqCst), 2);
        assert!(!transmitted.happened());
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_cancelled_by_disconnect_while_waiting_to_resend_after_429_is_not_transmitted() {
        let fake = write_fake(vec![limited_with(Some(5)), list_ok()]);
        let rest = real_rest(&fake).await;
        let transmitted = Transmitted::default();
        let pending = tokio::spawn({
            let rest = rest.clone();
            let transmitted = transmitted.clone();
            async move {
                let dispatch = Dispatch {
                    endpoint: BUY_WRITE.into(),
                    body: "order".to_owned(),
                    cont: None,
                    priority: Priority::Order,
                    scope: MergeScope::default(),
                    admit: None,
                    once: Some(SendOnce { transmitted }),
                };
                rest.call_endpoint(dispatch, |_: &serde_json::Value| true).await.map(drop)
            }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(fake.market_sent().len(), 1);
        assert!(!transmitted.happened());
        rest.set_access(Access::Closed);
        let err = pending.await.unwrap().unwrap_err();
        assert_eq!(err, KiwoomError::NotConnected);
        assert_eq!(fake.market_sent().len(), 1);
        assert!(!transmitted.happened());
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_marks_transmitted_again_when_resending_after_429() {
        let fake = write_fake(vec![limited_with(Some(5)), Err(TransportError::refused())]);
        let rest = real_rest(&fake).await;
        let (call, transmitted) = tracked_write_call(&rest, BUY_WRITE, "order", None);
        let err = call.await.unwrap_err();
        assert!(matches!(err, KiwoomError::Failed(_)), "{err:?}");
        assert_eq!(fake.market_sent().len(), 2);
        assert!(transmitted.happened());
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_is_not_sent_again_for_any_other_failure() {
        let unreadable = || ok(json!("not an object"), None);
        let rate_limited_in_200 = || ok(json!({"return_code": 5, "return_msg": "초과[1700:유량=5]"}), None);
        let temporarily_down = || ok(json!({"return_code": 1, "return_msg": "점검[1999:일시 장애]"}), None);
        let failures = [Err(TransportError::refused()), unavailable(), temporarily_down(), unreadable(), rate_limited_in_200()];
        for failure in failures {
            let fake = write_fake(vec![failure.clone(), list_ok()]);
            let rest = real_rest(&fake).await;
            assert!(the_write(&rest).await.is_err(), "{failure:?}");
            assert_eq!(fake.market_sent().len(), 1, "{failure:?}");
        }
    }

    struct Logs;

    fn capture_logs() -> Logs {
        crate::kiwoom::stream::tests::install_global_log_capture();
        crate::kiwoom::stream::tests::start_capturing_logs_of_this_thread();
        Logs
    }

    impl Logs {
        fn text(&self) -> String {
            crate::kiwoom::stream::tests::logs_captured_on_this_thread()
        }

        fn counter_lines(&self) -> Vec<String> {
            self.text().lines().filter(|l| l.contains("키움 대기열 1분 계수")).map(str::to_owned).collect()
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_queue_logs_per_tr_counts_every_minute_and_skips_idle_trs() {
        let logs = capture_logs();
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "secret-a2" && !limited.swap(true, Ordering::SeqCst) { limited_with(None) } else { list_ok() });
        let rest = real_rest(&fake).await;
        let mut calls: Vec<Call> = (0..6).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("secret-a{i}"), Priority::Screen)).collect();
        calls.push(tr_call(&rest, ApiId::Ka10081, "secret-x", Priority::Screen));
        all_ok(calls).await;
        tokio::time::sleep(Duration::from_secs(61)).await;
        let first = logs.counter_lines();
        let find = |api: &str| first.iter().find(|l| l.contains(&format!("api_id=\"{api}\""))).unwrap_or_else(|| panic!("{api}: {first:?}")).to_owned();
        let numbers = |line: String| line.split(" sent=").nth(1).unwrap().to_owned();
        assert_eq!(numbers(find("ka10080")), "7 rate_limited=1 resent=1 max_wait_ms=1050 max_per_second=5");
        assert_eq!(numbers(find("ka10081")), "1 rate_limited=0 resent=0 max_wait_ms=0 max_per_second=1");
        assert_eq!(numbers(find("au10001")), "1 rate_limited=0 resent=0 max_wait_ms=0 max_per_second=1");
        assert_eq!(first.len(), 3);
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(logs.counter_lines().len(), 3, "보낸 것이 없는 1분에는 줄이 없다");
        tr_call(&rest, ApiId::Ka10081, "secret-y", Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
        let all = logs.counter_lines();
        assert_eq!(all.len(), 4, "{all:?}");
        assert!(all[3].contains("api_id=\"ka10081\"") && all[3].contains("sent=1 "), "{}", all[3]);
        let text = logs.text();
        assert!(!text.contains("secret-") && !text.contains("tok-"), "로그에 본문이나 토큰이 없다");
    }

    struct Timed {
        label: &'static str,
        enqueued_ms: u64,
        done_ms: u64,
    }

    fn timed<'a>(origin: Instant, label: &'static str, after_ms: u64, call: Call<'a>) -> futures::future::BoxFuture<'a, Timed> {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(after_ms)).await;
            let enqueued_ms = Instant::now().duration_since(origin).as_millis() as u64;
            call.await.unwrap();
            Timed { label, enqueued_ms, done_ms: Instant::now().duration_since(origin).as_millis() as u64 }
        })
    }

    async fn settled_rest(fake: &Arc<FakeTransport>, shared_spacing: bool) -> KiwoomRest {
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = if shared_spacing {
            KiwoomRest::with_send_spacing(Arc::new(fake.clone()), auth, clock, SEND_SPACING)
        } else {
            KiwoomRest::new(Arc::new(fake.clone()), auth, clock)
        };
        rest.issue_token().await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        rest
    }

    async fn symbol_switch(shared_spacing: bool) -> (Vec<Timed>, usize) {
        let fake = fake_with(Duration::from_millis(30), |_| list_ok());
        let rest = settled_rest(&fake, shared_spacing).await;
        let origin = Instant::now();
        let screen = |label: &'static str, api: Endpoint, body: &'static str, after_ms: u64| timed(origin, label, after_ms, tr_call(&rest, api, body, Priority::Screen));
        let calls = vec![
            screen("ka10081", ApiId::Ka10081.into(), "chart", 0),
            screen("ka10080", ApiId::Ka10080.into(), "minute", 0),
            screen("ka10004", ApiId::Ka10004.into(), "book", 0),
            screen("ka10095", ApiId::Ka10095.into(), "quote", 0),
            screen("ka10003", ApiId::Ka10003.into(), "ticks", 0),
            screen("ka10001", ApiId::Ka10001.into(), "info", 0),
            screen(TradingApiId::BUYABLE_READ.as_str(), TradingApiId::BUYABLE_READ.into(), "buyable", 0),
            screen("ka10095 again", ApiId::Ka10095.into(), "quote", 50),
        ];
        let timeline = futures::future::join_all(calls).await;
        let sends = fake.market_sent().len();
        for t in &timeline {
            println!("종목 전환 {} {:<14} 넣음 {:>5}ms 끝남 {:>5}ms", if shared_spacing { "지금(260ms)" } else { "새 규칙   " }, t.label, t.enqueued_ms, t.done_ms);
        }
        (timeline, sends)
    }

    #[tokio::test(start_paused = true)]
    async fn probe_symbol_switch_before_and_after_the_window_queue() {
        let (before, before_sends) = symbol_switch(true).await;
        let (after, after_sends) = symbol_switch(false).await;
        let slowest = |t: &[Timed]| t.iter().map(|t| t.done_ms).max().unwrap();
        assert!(slowest(&before) > 1500, "지금 동작은 마지막 완료가 1.5초를 넘는다: {}ms", slowest(&before));
        assert_eq!(before_sends, 7, "지금은 아직 줄에 있는 같은 ka10095를 합친다");
        assert_eq!(after_sends, 8);
        for t in &after {
            assert!(t.done_ms - t.enqueued_ms <= 35, "{}: 넣은 뒤 {}ms", t.label, t.done_ms - t.enqueued_ms);
        }
    }

    async fn one_order(shared_spacing: bool) -> (Vec<Timed>, u64) {
        let fake = fake_with(Duration::from_millis(30), |_| list_ok());
        let rest = settled_rest(&fake, shared_spacing).await;
        let origin = Instant::now();
        let account = |api: TradingApiId| timed(origin, api.as_str(), 0, tr_call(&rest, api, api.as_str(), Priority::Screen));
        let steps = async {
            let rest = &rest;
            let mut done = Vec::new();
            done.push(timed(origin, "ka10001", 0, tr_call(rest, ApiId::Ka10001, "price band", Priority::Order)).await);
            done.push(timed(origin, TradingApiId::BUYABLE_READ.as_str(), 0, tr_call(rest, TradingApiId::BUYABLE_READ, "buyable", Priority::Order)).await);
            done.push(timed(origin, BUY_WRITE.as_str(), 0, write_call(rest, BUY_WRITE, "buy", None)).await);
            done
        };
        let (mut timeline, chain) = tokio::join!(futures::future::join_all(vec![account(TradingApiId::BALANCE_READ), account(TradingApiId::FILLS_READ), account(TradingApiId::OPEN_ORDERS_READ)]), steps);
        timeline.extend(chain);
        let write_sent = fake.market_sent().into_iter().find(|s| s.api_id == Endpoint::from(BUY_WRITE)).unwrap().at.duration_since(origin).as_millis() as u64;
        for t in &timeline {
            println!("주문 1건 {} {:<8} 넣음 {:>4}ms 끝남 {:>4}ms", if shared_spacing { "지금(260ms)" } else { "새 규칙   " }, t.label, t.enqueued_ms, t.done_ms);
        }
        (timeline, write_sent)
    }

    #[tokio::test(start_paused = true)]
    async fn probe_one_order_before_and_after_the_window_queue() {
        let (_, before_write_sent) = one_order(true).await;
        let (after, after_write_sent) = one_order(false).await;
        assert!(before_write_sent >= 520, "지금 동작은 쓰기가 520ms 이후에 나간다: {before_write_sent}ms");
        let write = after.iter().find(|t| t.label == BUY_WRITE.as_str()).unwrap();
        assert!(write.done_ms <= 95, "새 동작은 쓰기 완료가 약 90ms: {}ms", write.done_ms);
        assert_eq!(after_write_sent, 60);
    }

    async fn seven_trs_with_total_limit(total_limit: Option<u32>) -> (Vec<u64>, Vec<String>) {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let logs = capture_logs();
        let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, ORDER_RATE_LIMIT_RESENDS, total_limit);
        rest.issue_token().await.unwrap();
        let origin = Instant::now();
        let trs = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10004, ApiId::Ka10095, ApiId::Ka10003, ApiId::Ka10001, ApiId::Ka10100];
        all_ok(trs.iter().map(|api| tr_call(&rest, *api, "x", Priority::Screen)).collect()).await;
        tokio::time::sleep(Duration::from_secs(61)).await;
        (at_ms(&fake.market_sent(), origin), logs.counter_lines())
    }

    #[tokio::test(start_paused = true)]
    async fn the_total_window_is_off_by_default_and_seven_trs_go_at_once() {
        let (at, lines) = seven_trs_with_total_limit(None).await;
        assert_eq!(at, [0; 7]);
        assert!(lines.iter().all(|l| !l.contains("max_total_wait_ms")), "{lines:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn with_the_total_window_off_one_tr_stays_at_five_per_window_and_two_trs_do_not_wait() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        all_ok((0..6).map(|i| tr_call(&rest, ApiId::Ka10081, &format!("a{i}"), Priority::Screen)).collect()).await;
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 0, 0, 1050]);
        tokio::time::sleep(Duration::from_secs(5)).await;
        let second = Instant::now();
        let both = [ApiId::Ka10001, ApiId::Ka10004].into_iter().flat_map(|api| (0..5).map(move |i| (api, format!("{}{i}", api.as_str()))));
        all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
        let later: Vec<_> = fake.market_sent().into_iter().filter(|s| s.at >= second).collect();
        assert_eq!(at_ms(&later, second), [0; 10]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_public_total_constructor_keeps_any_one_second_within_the_total() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::with_total_per_second(Arc::new(fake.clone()), auth, clock, KiwoomEnvironment::Real, Some(5));
        rest.issue_token().await.unwrap();
        let origin = Instant::now();
        let both = [ApiId::Ka10001, ApiId::Ka10004].into_iter().flat_map(|api| (0..5).map(move |i| (api, format!("{}{i}", api.as_str()))));
        all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
        let at = at_ms(&fake.market_sent(), origin);
        assert_eq!(at.len(), 10);
        assert!(at.iter().all(|&a| at.iter().filter(|&&b| b >= a && b < a + 1000).count() <= 5), "{at:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn the_key_peak_counts_every_tr_even_with_the_total_window_off() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let both = [ApiId::Ka10001, ApiId::Ka10004].into_iter().flat_map(|api| (0..3).map(move |i| (api, format!("{}{i}", api.as_str()))));
        all_ok(both.map(|(api, body)| tr_call(&rest, api, &body, Priority::Screen)).collect()).await;
        let usage = pass_the_first_minute(&rest).await;
        assert_eq!(row(&usage, ApiId::Ka10001.as_str()).last_minute.max_per_second, 3);
        assert_eq!(row(&usage, ApiId::Ka10004.as_str()).last_minute.max_per_second, 3);
        assert_eq!(usage.last_minute_key_max_per_second, 6);
    }

    #[tokio::test(start_paused = true)]
    async fn the_total_window_sends_five_at_once_and_the_rest_when_it_frees() {
        let (at, lines) = seven_trs_with_total_limit(Some(5)).await;
        assert_eq!(at, [0, 0, 0, 0, 0, 1050, 1050]);
        let waited: Vec<_> = lines.iter().filter(|l| l.contains("max_total_wait_ms=1050")).collect();
        assert_eq!(waited.len(), 2, "{lines:?}");
        assert!(lines.iter().filter(|l| l.contains("au10001")).all(|l| l.contains("max_total_wait_ms=0")), "토큰 발급은 합계에 세지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn the_total_window_counts_order_writes_and_the_tr_window_still_applies() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, ORDER_RATE_LIMIT_RESENDS, Some(3));
        rest.issue_token().await.unwrap();
        let origin = Instant::now();
        all_ok(vec![
            write_call(&rest, BUY_WRITE, "w0", None),
            write_call(&rest, SELL_WRITE, "w1", None),
            tr_call(&rest, ApiId::Ka10001, "a", Priority::Screen),
            tr_call(&rest, ApiId::Ka10001, "b", Priority::Screen),
        ])
        .await;
        let at: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(at, [("w0".to_owned(), 0), ("w1".to_owned(), 0), ("a".to_owned(), 0), ("b".to_owned(), 1050)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_response_resends_when_the_window_of_its_own_send_frees() {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::from_millis(30), move |s| if s.body == "b" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let (a, b) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 1020, ApiId::Ka10080, "b"));
        a.unwrap();
        b.unwrap();
        let timeline: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(timeline, [("a".to_owned(), 0), ("b".to_owned(), 1020), ("b".to_owned(), 1050)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_limit_response_resends_when_it_arrives() {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::from_millis(1200), move |s| if s.body == "a" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(5)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let (a, c) = tokio::join!(call_at(&rest, 0, ApiId::Ka10080, "a"), call_at(&rest, 500, ApiId::Ka10080, "c"));
        a.unwrap();
        c.unwrap();
        let timeline: Vec<_> = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
        assert_eq!(timeline, [("a".to_owned(), 0), ("c".to_owned(), 500), ("a".to_owned(), 1200)]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_that_probes_the_gate_is_resent_on_429_without_closing_the_gate() {
        let write_limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| {
            if s.api_id == Endpoint::from(ApiId::Ka10001) {
                return limited_with(Some(5));
            }
            if s.api_id == Endpoint::from(BUY_WRITE) && !write_limited.swap(true, Ordering::SeqCst) {
                return limited_with(Some(5));
            }
            list_ok()
        });
        let rest = real_rest(&fake).await;
        assert_eq!(category(tr_call(&rest, ApiId::Ka10001, "k", Priority::Screen).await.err()), Some(Category::RateLimit));
        assert!(rest.gate_until().is_some());
        tokio::time::sleep(GATE_WAIT + Duration::from_secs(1)).await;
        the_write(&rest).await.unwrap();
        assert_eq!(sent_of(&fake, BUY_WRITE).len(), 2);
        assert_eq!(rest.gate_until(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_that_probes_the_gate_and_hits_a_gate_failure_does_not_reclose_the_gate() {
        let fake = fake_with(Duration::ZERO, move |s| {
            if s.api_id == Endpoint::from(ApiId::Ka10001) && s.body == "k0" {
                return limited_with(Some(5));
            }
            if s.api_id == Endpoint::from(BUY_WRITE) {
                return status(500, json!({"return_code": -1, "return_msg": "서버 오류"}));
            }
            list_ok()
        });
        let rest = real_rest(&fake).await;
        assert_eq!(category(tr_call(&rest, ApiId::Ka10001, "k0", Priority::Screen).await.err()), Some(Category::RateLimit));
        assert!(rest.gate_until().is_some());
        tokio::time::sleep(GATE_WAIT + Duration::from_secs(1)).await;
        let err = the_write(&rest).await.unwrap_err();
        assert!(matches!(err, KiwoomError::Failed(ref f) if f.category() == Category::Transient), "{err:?}");
        assert_eq!(sent_of(&fake, BUY_WRITE).len(), 1);
        assert_eq!(rest.gate_until(), None);
        tr_call(&rest, ApiId::Ka10001, "k1", Priority::Screen).await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_response_that_arrives_in_a_later_minute_is_still_counted() {
        let logs = capture_logs();
        let fake = fake_with(Duration::from_millis(200), |s| if s.api_id == Endpoint::from(ApiId::Ka10080) { limited_with(None) } else { list_ok() });
        let rest = rest_in(&fake, KiwoomEnvironment::Real);
        rest.issue_token().await.unwrap();
        tokio::time::sleep(Duration::from_millis(57_500)).await;
        tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap_err();
        assert_eq!(fake.market_sent().len(), 3);
        tokio::time::sleep(Duration::from_secs(130)).await;
        let limited: u32 = logs
            .counter_lines()
            .iter()
            .filter(|l| l.contains("api_id=\"ka10080\""))
            .map(|l| l.split(" rate_limited=").nth(1).unwrap().split(' ').next().unwrap().parse::<u32>().unwrap())
            .sum();
        assert_eq!(limited, 3);
    }

    fn row(usage: &Usage, api: &str) -> TrUsage {
        usage.trs.iter().find(|tr| tr.api_id == api).unwrap_or_else(|| panic!("{api}: {:?}", usage.trs)).clone()
    }

    async fn pass_the_first_minute(rest: &KiwoomRest) -> Usage {
        assert_eq!(rest.usage().last_minute_started_at, None, "1분이 지나기 전에는 지난 1분이 없다");
        tokio::time::sleep(COUNTER_REPORT_PERIOD + Duration::from_secs(1)).await;
        rest.usage()
    }

    #[tokio::test(start_paused = true)]
    async fn the_peak_per_second_follows_the_window_for_spaced_and_bursty_sends() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        for i in 0..3 {
            tr_call(&rest, ApiId::Ka10080, &format!("s{i}"), Priority::Screen).await.unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        all_ok((0..6).map(|i| tr_call(&rest, ApiId::Ka10081, &format!("b{i}"), Priority::Screen)).collect()).await;
        let usage = pass_the_first_minute(&rest).await;
        assert_eq!(row(&usage, "ka10080").last_minute.max_per_second, 3);
        let burst = row(&usage, "ka10081").last_minute;
        assert_eq!((burst.sent, burst.max_per_second), (6, 5));
        assert!(burst.max_wait > Duration::ZERO);
        assert_eq!(row(&usage, "ka10080").last_minute.max_wait, Duration::ZERO);
    }

    #[tokio::test(start_paused = true)]
    async fn order_write_trs_report_the_peak_of_their_shared_window() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        all_ok(vec![write_call(&rest, BUY_WRITE, "w0", None), write_call(&rest, SELL_WRITE, "w1", None), write_call(&rest, BUY_WRITE, "w2", None)]).await;
        let usage = pass_the_first_minute(&rest).await;
        let (buy, sell) = (row(&usage, BUY_WRITE.as_str()), row(&usage, SELL_WRITE.as_str()));
        assert_eq!((buy.last_minute.sent, sell.last_minute.sent), (2, 1));
        assert_eq!((buy.last_minute.max_per_second, sell.last_minute.max_per_second), (3, 3));
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_minute_appears_after_a_minute_stays_put_when_read_and_leaves_the_next_minute_out() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert_eq!(rest.usage().last_minute_started_at, None);
        assert_eq!(rest.usage().trs.len(), 0, "지난 1분도 제한 응답도 없으면 줄이 없다");
        tokio::time::sleep(Duration::from_secs(31)).await;
        let first = rest.usage();
        let started = first.last_minute_started_at.expect("1분이 지났다");
        assert_eq!(row(&first, "ka10080").last_minute.sent, 1);
        assert_eq!(rest.usage(), first, "읽어도 값이 지워지지 않는다");
        tr_call(&rest, ApiId::Ka10080, "b", Priority::Screen).await.unwrap();
        tr_call(&rest, ApiId::Ka10081, "c", Priority::Screen).await.unwrap();
        let during = rest.usage();
        assert_eq!(row(&during, "ka10080").last_minute.sent, 1, "그다음 분의 전송은 지난 1분에 섞이지 않는다");
        assert!(during.trs.iter().all(|tr| tr.api_id != "ka10081"));
        assert_eq!(during.last_minute_started_at, Some(started));
        tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
        let second = rest.usage();
        assert_eq!(row(&second, "ka10080").last_minute.sent, 1);
        assert_eq!(row(&second, "ka10081").last_minute.sent, 1);
        assert_eq!(second.last_minute_started_at.map(|t| t.unix() - started.unix()), Some(COUNTER_REPORT_PERIOD.as_secs() as i64));
    }

    #[tokio::test(start_paused = true)]
    async fn totals_since_start_carry_across_minutes_and_count_limit_responses_where_they_arrive() {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::from_millis(200), move |s| if s.api_id == Endpoint::from(ApiId::Ka10080) && !limited.swap(true, Ordering::SeqCst) { limited_with(None) } else { list_ok() });
        let rest = rest_in(&fake, KiwoomEnvironment::Real);
        rest.issue_token().await.unwrap();
        tokio::time::sleep(Duration::from_millis(59_700)).await;
        tr_call(&rest, ApiId::Ka10080, "a", Priority::Screen).await.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        let after_first_minute = rest.usage();
        let tr = row(&after_first_minute, "ka10080");
        assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1));
        assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited), (1, 0), "보낸 분에는 1건, 제한 응답은 아직 안 도착했다");
        assert_eq!(after_first_minute.total_rate_limited, 1);
        tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
        let tr = row(&rest.usage(), "ka10080");
        assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited, tr.last_minute.resent), (1, 1, 1), "제한 응답은 도착한 분에 센다");
        assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1));
        tokio::time::sleep(COUNTER_REPORT_PERIOD).await;
        tr_call(&rest, ApiId::Ka10081, "b", Priority::Screen).await.unwrap();
        let quiet_minute = rest.usage();
        let tr = row(&quiet_minute, "ka10080");
        assert_eq!((tr.last_minute.sent, tr.last_minute.rate_limited), (0, 0));
        assert_eq!((tr.total_sent, tr.total_rate_limited), (2, 1), "분이 바뀌어도 누적이 이어진다");
        assert_eq!(quiet_minute.trs.iter().map(|t| t.api_id).collect::<Vec<_>>(), ["ka10080"], "지난 1분에 없어도 제한 응답이 있었던 TR은 줄이 남는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_response_with_a_count_shows_as_that_trs_limit_in_the_usage() {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(3)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("x{i}"), Priority::Screen)).collect()).await;
        tr_call(&rest, ApiId::Ka10081, "y", Priority::Screen).await.unwrap();
        let usage = pass_the_first_minute(&rest).await;
        assert_eq!(row(&usage, "ka10080").limit, 3);
        assert_eq!(row(&usage, "ka10081").limit, REAL_SENDS_PER_WINDOW);
    }

    #[tokio::test(start_paused = true)]
    async fn the_usage_lists_trs_by_api_id_and_carries_no_request_text() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        all_ok(vec![tr_call(&rest, ApiId::Ka10081, "secret-b", Priority::Screen), tr_call(&rest, ApiId::Ka10080, "secret-a", Priority::Screen)]).await;
        let usage = pass_the_first_minute(&rest).await;
        let ids: Vec<_> = usage.trs.iter().map(|tr| tr.api_id).collect();
        assert_eq!(ids, ["au10001", "ka10080", "ka10081"]);
        let text = format!("{usage:?}");
        assert!(!text.contains("secret-") && !text.contains("tok-"), "{text}");
    }

    type Pending = tokio::task::JoinHandle<Result<(), KiwoomError>>;

    fn spawn_call(rest: &KiwoomRest, api: impl Into<Endpoint>, body: &str) -> Pending {
        let (rest, api, body) = (rest.clone(), api.into(), body.to_owned());
        tokio::spawn(async move { tr_call(&rest, api, &body, Priority::Screen).await })
    }

    async fn leave(pending: Pending) {
        pending.abort();
        let _ = pending.await;
    }

    fn sent_bodies(fake: &FakeTransport, api: ApiId) -> Vec<String> {
        sent_of(fake, api).into_iter().map(|s| s.body).collect()
    }

    const SCREEN_TRS: [ApiId; 3] = [ApiId::Ka10081, ApiId::Ka10080, ApiId::Ka10004];

    async fn fast_symbol_switch(leave_the_old_symbol: bool) -> (Vec<(String, u64)>, u64) {
        let fake = fake_with(Duration::from_millis(30), |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let mut previous: Vec<Pending> = Vec::new();
        for symbol in 0..15 {
            let current: Vec<Pending> = SCREEN_TRS.iter().map(|api| spawn_call(&rest, *api, &format!("s{symbol:02}"))).collect();
            tokio::task::yield_now().await;
            for old in previous.drain(..) {
                if leave_the_old_symbol {
                    leave(old).await;
                } else {
                    drop(old);
                }
            }
            previous = current;
            if symbol < 14 {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        for last in previous {
            last.await.unwrap().unwrap();
        }
        let done = Instant::now().duration_since(origin).as_millis() as u64;
        let sent = fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect();
        (sent, done)
    }

    #[tokio::test(start_paused = true)]
    async fn probe_fast_symbol_switch_before_and_after_dropping_abandoned_requests() {
        let (kept, kept_done) = fast_symbol_switch(false).await;
        let (dropped, dropped_done) = fast_symbol_switch(true).await;
        for (label, sent, done) in [("버리지 않음", &kept, kept_done), ("떠난 요청 뺌", &dropped, dropped_done)] {
            let last: Vec<_> = sent.iter().filter(|(body, _)| body == "s14").map(|(_, at)| *at).collect();
            println!("빠른 종목 전환 {label}: 전송 {}건, 마지막 종목 전송 {last:?}ms, 마지막 완료 {done}ms", sent.len());
        }
        assert!(kept_done > 2000, "받는 쪽을 버리지 않으면 마지막 완료가 2초를 넘는다: {kept_done}ms");
        assert_eq!(dropped.len(), 18);
        let first_five: Vec<_> = dropped.iter().filter(|(body, _)| body.as_str() < "s05").collect();
        assert_eq!(first_five.len(), 15);
        assert!(dropped.iter().all(|(body, _)| body.as_str() < "s05" || body == "s14"), "6~14번째 종목의 요청은 나가지 않는다: {dropped:?}");
        assert_eq!(dropped.iter().filter(|(body, _)| body == "s14").map(|(_, at)| *at).collect::<Vec<_>>(), [1050; 3]);
        assert_eq!(dropped_done, 1080);
    }

    async fn full_window_of_ka10080(rest: &KiwoomRest) -> Vec<Pending> {
        let sent = (0..5).map(|i| spawn_call(rest, ApiId::Ka10080, &format!("full{i}"))).collect();
        tokio::task::yield_now().await;
        sent
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_one_window_left_but_another_still_waits_is_sent_for_the_one_that_stays() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        full_window_of_ka10080(&rest).await;
        let leaves = spawn_call(&rest, ApiId::Ka10080, "shared");
        let stays = spawn_call(&rest, ApiId::Ka10080, "shared");
        tokio::time::sleep(Duration::from_millis(100)).await;
        leave(leaves).await;
        stays.await.unwrap().unwrap();
        let shared: Vec<_> = sent_of(&fake, ApiId::Ka10080).into_iter().filter(|s| s.body == "shared").collect();
        assert_eq!(at_ms(&shared, origin), [1050]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_write_whose_waiters_left_is_still_sent() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let spawn_write = |api: TradingApiId, body: String| {
            let rest = rest.clone();
            tokio::spawn(async move { write_call(&rest, api, &body, None).await })
        };
        let first_five: Vec<_> = (0..5).map(|i| spawn_write(BUY_WRITE, format!("w{i}"))).collect();
        tokio::task::yield_now().await;
        let sixth = spawn_write(SELL_WRITE, "w5".to_owned());
        tokio::time::sleep(Duration::from_millis(100)).await;
        leave(sixth).await;
        for done in first_five {
            done.await.unwrap().unwrap();
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        let writes: Vec<_> = fake.market_sent().into_iter().filter(|s| s.body.starts_with('w')).collect();
        assert_eq!(writes.len(), 6, "{writes:?}");
        assert_eq!(at_ms(&writes[5..], origin), [1050]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_whose_waiters_left_after_it_was_sent_is_cleaned_up_and_the_next_one_goes() {
        let fake = fake_with(Duration::from_millis(30), |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let in_flight = spawn_call(&rest, ApiId::Ka10080, "a");
        tokio::time::sleep(Duration::from_millis(10)).await;
        leave(in_flight).await;
        spawn_call(&rest, ApiId::Ka10080, "b").await.unwrap().unwrap();
        assert_eq!(sent_bodies(&fake, ApiId::Ka10080), ["a", "b"]);
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 10]);
        let again = spawn_call(&rest, ApiId::Ka10080, "a");
        again.await.unwrap().unwrap();
        assert_eq!(sent_bodies(&fake, ApiId::Ka10080), ["a", "b", "a"], "정리됐으니 같은 요청이 새로 나간다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_whose_waiters_left_while_it_rests_is_not_sent_again() {
        let tokens = token_counter();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| tokens(s).unwrap_or_else(|| Err(TransportError::refused()))));
        let rest = rest(&fake);
        rest.issue_token().await.unwrap();
        let resting = spawn_call(&rest, ApiId::Ka10080, "a");
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(fake.market_sent().len(), 1);
        leave(resting).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(fake.market_sent().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn an_abandoned_request_does_not_take_a_slot_of_its_tr_window() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let mut staggered = Vec::new();
        for i in 0..5 {
            staggered.push(spawn_call(&rest, ApiId::Ka10080, &format!("w{i}")));
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let abandoned = spawn_call(&rest, ApiId::Ka10080, "abandoned");
        tokio::time::sleep(Duration::from_millis(50)).await;
        let live = spawn_call(&rest, ApiId::Ka10080, "live");
        tokio::time::sleep(Duration::from_millis(50)).await;
        leave(abandoned).await;
        live.await.unwrap().unwrap();
        for done in staggered {
            done.await.unwrap().unwrap();
        }
        let sent = sent_of(&fake, ApiId::Ka10080);
        assert_eq!(sent.iter().map(|s| s.body.as_str()).collect::<Vec<_>>(), ["w0", "w1", "w2", "w3", "w4", "live"]);
        assert_eq!(at_ms(&sent[5..], origin), [1050]);
    }

    fn spawn_with(rest: &KiwoomRest, api: impl Into<Endpoint>, body: &str, priority: Priority) -> Pending {
        let (rest, api, body) = (rest.clone(), api.into(), body.to_owned());
        tokio::spawn(async move { tr_call(&rest, api, &body, priority).await })
    }

    async fn finish(pending: Vec<Pending>) {
        for p in pending {
            p.await.unwrap().unwrap();
        }
    }

    fn sent_at(fake: &FakeTransport, origin: Instant) -> Vec<(String, u64)> {
        fake.market_sent().iter().map(|s| (s.body.clone(), s.at.duration_since(origin).as_millis() as u64)).collect()
    }

    fn timeline(entries: &[(&str, u64)]) -> Vec<(String, u64)> {
        entries.iter().map(|(body, at)| ((*body).to_owned(), *at)).collect()
    }

    fn backgrounds(rest: &KiwoomRest, count: usize) -> Vec<Pending> {
        (0..count).map(|i| spawn_with(rest, ApiId::Ka10080, &format!("b{i}"), Priority::Background)).collect()
    }

    #[test]
    fn the_reserve_is_two_slots_but_never_the_whole_limit() {
        let reserved: Vec<_> = [5, 4, 3, 2, 1].map(|limit| SendWindow::new(limit).reserved_slots()).into();
        assert_eq!(reserved, [2, 2, 2, 1, 0]);
    }

    #[tokio::test(start_paused = true)]
    async fn background_alone_uses_the_whole_window() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        finish(backgrounds(&rest, 6)).await;
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 0, 0, 1050]);
    }

    #[tokio::test(start_paused = true)]
    async fn background_leaves_two_slots_while_the_screen_uses_the_tr() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        finish(backgrounds(&rest, 6)).await;
        assert_eq!(sent_at(&fake, origin), timeline(&[("s", 0), ("b0", 0), ("b1", 0), ("b2", 1050), ("b3", 1050), ("b4", 1050), ("b5", 2100)]));
    }

    #[tokio::test(start_paused = true)]
    async fn screen_requests_use_the_reserved_slots_and_the_third_waits_for_the_window() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        let mut pending = backgrounds(&rest, 6);
        tokio::time::sleep(Duration::from_millis(10)).await;
        pending.extend((0..3).map(|i| spawn_with(&rest, ApiId::Ka10080, &format!("x{i}"), Priority::Screen)));
        finish(pending).await;
        let sent = sent_at(&fake, origin);
        let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
        assert_eq!([at("b0"), at("b1")], [0, 0]);
        assert_eq!([at("x0"), at("x1")], [10, 10], "넣은 시각에 나간다");
        assert_eq!(at("x2"), 1050, "창이 비는 시각에 나간다");
    }

    #[tokio::test(start_paused = true)]
    async fn order_queries_use_the_reserved_slots_too() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        let mut pending = backgrounds(&rest, 4);
        tokio::time::sleep(Duration::from_millis(10)).await;
        pending.extend((0..2).map(|i| spawn_with(&rest, ApiId::Ka10080, &format!("o{i}"), Priority::Order)));
        finish(pending).await;
        let sent = sent_at(&fake, origin);
        let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
        assert_eq!([at("o0"), at("o1")], [10, 10]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_reserve_lifts_ten_seconds_after_the_last_screen_send_and_screen_pays_for_it_once() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        tokio::time::sleep(SCREEN_ACTIVITY_SPAN).await;
        let pending = backgrounds(&rest, 6);
        tokio::time::sleep(Duration::from_millis(10)).await;
        let late_screen = spawn_with(&rest, ApiId::Ka10080, "late", Priority::Screen);
        finish(pending).await;
        late_screen.await.unwrap().unwrap();
        let sent = sent_at(&fake, origin);
        let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
        assert_eq!([at("b0"), at("b1"), at("b2"), at("b3"), at("b4")], [10_000; 5], "10초가 지나면 배경이 다시 5건을 보낸다");
        assert_eq!(at("late"), 11_050, "배경이 5칸을 채운 직후의 화면 요청은 창이 비는 시각까지 기다린다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_reserve_that_ends_before_a_slot_frees_lets_the_request_go_when_it_ends() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        tokio::time::sleep(SCREEN_ACTIVITY_SPAN - Duration::from_millis(100)).await;
        finish(backgrounds(&rest, 4)).await;
        let bodies = sent_at(&fake, origin);
        assert_eq!(bodies, timeline(&[("s", 0), ("b0", 9900), ("b1", 9900), ("b2", 9900), ("b3", 10_000)]));
    }

    #[tokio::test(start_paused = true)]
    async fn lanes_go_screen_then_screen_bulk_then_recovery_then_background() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        finish((0..5).map(|i| spawn_with(&rest, ApiId::Ka10080, &format!("f{i}"), Priority::Screen)).collect()).await;
        tokio::time::sleep(Duration::from_millis(10)).await;
        finish(vec![
            spawn_with(&rest, ApiId::Ka10080, "background", Priority::Background),
            spawn_with(&rest, ApiId::Ka10080, "recovery", Priority::Recovery),
            spawn_with(&rest, ApiId::Ka10080, "bulk", Priority::ScreenBulk),
            spawn_with(&rest, ApiId::Ka10080, "screen", Priority::Screen),
        ])
        .await;
        let sent = sent_at(&fake, origin);
        assert_eq!(sent[5..], timeline(&[("screen", 1050), ("bulk", 1050), ("recovery", 1050), ("background", 2100)])[..]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_screen_request_that_joins_a_waiting_bulk_request_takes_the_reserved_slots() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        let mut pending = backgrounds(&rest, 2);
        tokio::time::sleep(Duration::from_millis(10)).await;
        pending.push(spawn_with(&rest, ApiId::Ka10080, "shared", Priority::ScreenBulk));
        tokio::time::sleep(Duration::from_millis(10)).await;
        pending.push(spawn_with(&rest, ApiId::Ka10080, "shared", Priority::Screen));
        finish(pending).await;
        let shared: Vec<_> = sent_at(&fake, origin).into_iter().filter(|(body, _)| body == "shared").collect();
        assert_eq!(shared, timeline(&[("shared", 20)]));
    }

    async fn bulk_after_a_limit_response(allowance: u32) -> Vec<u64> {
        let limited = std::sync::atomic::AtomicBool::new(false);
        let fake = fake_with(Duration::ZERO, move |s| if s.body == "x2" && !limited.swap(true, Ordering::SeqCst) { limited_with(Some(allowance)) } else { list_ok() });
        let rest = real_rest(&fake).await;
        all_ok((0..3).map(|i| tr_call(&rest, ApiId::Ka10080, &format!("x{i}"), Priority::Screen)).collect()).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        finish(backgrounds(&rest, 3)).await;
        let sent = sent_of(&fake, ApiId::Ka10080).into_iter().filter(|s| s.body.starts_with('b')).collect::<Vec<_>>();
        at_ms(&sent, origin)
    }

    #[tokio::test(start_paused = true)]
    async fn the_reserve_follows_a_limit_that_the_response_changed() {
        assert_eq!(bulk_after_a_limit_response(3).await, [1050, 2100, 3150], "유량=3이면 뒤쪽 단계는 창에 1건까지");
        assert_eq!(bulk_after_a_limit_response(2).await, [1050, 2100, 3150], "유량=2면 1건까지");
        assert_eq!(bulk_after_a_limit_response(1).await, [1050, 2100, 3150], "유량=1이면 예약 없이 한도 1건");
        assert_eq!(bulk_after_a_limit_response(4).await, [0, 1050, 1050], "유량=4면 2건까지");
    }

    async fn total_window_rest(fake: &Arc<FakeTransport>) -> KiwoomRest {
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::start(Arc::new(fake.clone()), auth, clock, Pacing::PerTr, KiwoomEnvironment::Real, ORDER_RATE_LIMIT_RESENDS, Some(5));
        rest.issue_token().await.unwrap();
        rest
    }

    const BACKGROUND_TRS: [ApiId; 5] = [ApiId::Ka10081, ApiId::Ka10004, ApiId::Ka10095, ApiId::Ka10003, ApiId::Ka10001];

    #[tokio::test(start_paused = true)]
    async fn the_total_window_keeps_two_slots_for_screen_sends_on_any_tr() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = total_window_rest(&fake).await;
        let origin = Instant::now();
        tr_call(&rest, ApiId::Ka10080, "s", Priority::Screen).await.unwrap();
        finish(BACKGROUND_TRS.iter().map(|api| spawn_with(&rest, *api, "x", Priority::Background)).collect()).await;
        assert_eq!(at_ms(&fake.market_sent(), origin), [0, 0, 0, 1050, 1050, 1050]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_total_window_gives_background_all_five_without_screen_sends() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = total_window_rest(&fake).await;
        let origin = Instant::now();
        finish(BACKGROUND_TRS.iter().map(|api| spawn_with(&rest, *api, "x", Priority::Background)).collect()).await;
        assert_eq!(at_ms(&fake.market_sent(), origin), [0; 5]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_spacing_knob_queue_has_no_reserve_but_keeps_the_lane_order() {
        let fake = fake_with(Duration::ZERO, |_| list_ok());
        let rest = settled_rest(&fake, true).await;
        finish(vec![
            spawn_with(&rest, ApiId::Ka10080, "background", Priority::Background),
            spawn_with(&rest, ApiId::Ka10080, "recovery", Priority::Recovery),
            spawn_with(&rest, ApiId::Ka10080, "bulk", Priority::ScreenBulk),
            spawn_with(&rest, ApiId::Ka10080, "screen", Priority::Screen),
        ])
        .await;
        let sent = fake.market_sent();
        assert_eq!(sent.iter().map(|s| s.body.as_str()).collect::<Vec<_>>(), ["screen", "bulk", "recovery", "background"]);
        for w in sent.windows(2) {
            assert_eq!(w[1].at.duration_since(w[0].at), SEND_SPACING);
        }
    }

    const TRADE_PAGES: usize = 16;

    async fn trade_walk_with_a_symbol_switch(later_pages: Priority) -> Vec<(String, u64)> {
        let fake = fake_with(Duration::from_millis(10), |_| list_ok());
        let rest = real_rest(&fake).await;
        let origin = Instant::now();
        let rest = &rest;
        let walk = async {
            for page in 1..=TRADE_PAGES {
                let priority = if page == 1 { Priority::Screen } else { later_pages };
                tr_call(rest, ApiId::Ka10003, &format!("a{page:02}"), priority).await.unwrap();
            }
        };
        let first_page = |body: &'static str, after_ms: u64| async move {
            tokio::time::sleep(Duration::from_millis(after_ms)).await;
            tr_call(rest, ApiId::Ka10003, body, Priority::Screen).await.unwrap();
        };
        tokio::join!(walk, first_page("b01", 300), first_page("c01", 600));
        sent_at(&fake, origin)
    }

    #[tokio::test(start_paused = true)]
    async fn probe_trade_walk_second_pages_before_and_after_screen_bulk() {
        let before = trade_walk_with_a_symbol_switch(Priority::Screen).await;
        let after = trade_walk_with_a_symbol_switch(Priority::ScreenBulk).await;
        for (label, sent) in [("둘째 쪽부터 화면(지금)", &before), ("둘째 쪽부터 화면 뒤쪽", &after)] {
            let at = |body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
            println!("체결 연속조회 {label}: A 첫 쪽 {}ms, B 첫 쪽(300ms에 넣음) {}ms, C 첫 쪽(600ms에 넣음) {}ms, A {TRADE_PAGES}쪽 {}ms", at("a01"), at("b01"), at("c01"), at(&format!("a{TRADE_PAGES:02}")));
            println!("체결 연속조회 {label}: 전송 시각 {sent:?}");
        }
        let at = |sent: &[(String, u64)], body: &str| sent.iter().find(|(b, _)| b == body).unwrap().1;
        assert_eq!([at(&after, "b01"), at(&after, "c01")], [300, 600], "새 동작은 B와 C의 첫 쪽이 넣은 시각에 나간다");
        assert!(at(&before, "b01") >= 1050, "지금 동작은 B의 첫 쪽이 창이 빌 때까지 기다린다: {}ms", at(&before, "b01"));
    }

    #[tokio::test]
    async fn issue_returns_stopped_when_halted_even_if_access_closed_concurrently() {
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| testing::token(1)));
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let rest = KiwoomRest::with_send_spacing(Arc::new(fake), auth, clock.clone(), Duration::ZERO);
        rest.set_access(Access::Open);

        let expected_gen = rest.auth().rebind_gen();
        let failure = super::super::error::judge(
            Endpoint::ISSUE,
            200,
            r#"{"return_code":3,"return_msg":"[8050]지정단말기 인증에 실패했습니다"}"#,
        )
        .unwrap_err();
        let _ = rest.auth().halt_in_memory(failure, clock.now());
        rest.set_access(Access::Closed);

        let (tx, rx) = oneshot::channel();
        rest.inner.lock().issue_waiters.push((expected_gen, tx));
        rest.inner.issue(expected_gen).await;
        assert!(matches!(rx.await.unwrap(), Err(KiwoomError::Stopped(f)) if f.category() == Category::AuthBlocked));
    }

    struct GatedIssueTransport {
        first_seen: tokio::sync::Notify,
        first_reply: Mutex<Option<oneshot::Receiver<Result<HttpResponse, TransportError>>>>,
        bodies: Mutex<Vec<String>>,
    }

    impl Transport for Arc<GatedIssueTransport> {
        fn send(&self, req: HttpRequest) -> futures::future::BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let body = req.body.expose().clone();
            self.bodies.lock().unwrap().push(body.clone());
            let gate = self.first_reply.lock().unwrap().take();
            if let Some(rx) = gate {
                self.first_seen.notify_one();
                Box::pin(async move { rx.await.unwrap() })
            } else {
                let n = if body.contains("KEY-B") { 2 } else { 99 };
                Box::pin(async move { testing::token(n) })
            }
        }
    }

    #[tokio::test]
    async fn stale_key_issue_response_after_rebind_does_not_wake_new_key_waiter() {
        for first_response in [
            testing::token(1),
            status(500, json!({"return_code": 500, "return_msg": "server error"})),
        ] {
            let (tx, rx) = oneshot::channel();
            let transport = Arc::new(GatedIssueTransport {
                first_seen: tokio::sync::Notify::new(),
                first_reply: Mutex::new(Some(rx)),
                bodies: Mutex::new(Vec::new()),
            });
            let auth = KiwoomAuth::new(Secret::new("KEY-A".into()), Secret::new("SEC-A".into()), None);
            let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
            let rest = KiwoomRest::with_send_spacing(Arc::new(transport.clone()), auth, clock.clone(), Duration::ZERO);
            rest.set_access(Access::Open);

            let seen = transport.first_seen.notified();
            let rest_a = rest.clone();
            let task_a = tokio::spawn(async move { rest_a.issue_token().await });
            seen.await;

            rest.auth().rebind(Some((Secret::new("KEY-B".into()), Secret::new("SEC-B".into()), None)));
            let rest_b = rest.clone();
            let task_b = tokio::spawn(async move { rest_b.issue_token().await });
            tokio::task::yield_now().await;

            let _ = tx.send(first_response);

            assert!(matches!(task_a.await.unwrap(), Err(KiwoomError::NotConnected)));
            let gen_b = task_b.await.unwrap().unwrap();
            assert_eq!(gen_b, TokenGen(1));
            let (tok, current_gen) = rest.auth().current(clock.now()).unwrap();
            assert_eq!(tok.expose(), "tok-2");
            assert_eq!(current_gen, TokenGen(1));
            let bodies = transport.bodies.lock().unwrap();
            assert_eq!(bodies.len(), 2);
            assert!(bodies[0].contains("KEY-A"));
            assert!(bodies[1].contains("KEY-B"));
        }
    }
}
