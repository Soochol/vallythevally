//! 키움 WebSocket 세션(backend.md §5.1, §5.2). 토큰 하나에 세션 하나라서 서버 안에서도 세션은 언제나 하나다.

use std::collections::{BTreeSet, HashMap};
use std::time::Duration;

use domain::{IndexCode, KstDate, KstTime, Symbol, TimeOfDay, Volume};
use futures::{FutureExt, Sink, SinkExt, Stream, StreamExt, future::BoxFuture};
use tokio::sync::{broadcast, mpsc, watch};
use tokio::time::{Instant, sleep_until, timeout};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::connect_async;

use super::error::{Category, CodeKey, WsRejection, classify};
use super::rest::{Access, KiwoomRest, spread_outage_wait};
use super::vi::ViBackfill;
pub use super::wire::{AccountEvent, AccountFill, AccountKind};
use super::wire::{self, RealItem, RealType, Registrations, WsControl, WsFrame};
use browser_contract::KiwoomEnvironment;
use market_time::Clock;
pub use crate::market_source::stream::StreamEvent;
use crate::market_source::stream::{DayTotals, DesiredFeeds, MarketStream, RealTick, Restart, SeatRules, StreamKind};
use crate::market_source::vi::{ViHistory, ViSignal};

pub const KIWOOM_REALTIME_LIMIT: usize = 200;

pub struct KiwoomSeats;

impl SeatRules for KiwoomSeats {
    fn limit(&self) -> usize {
        KIWOOM_REALTIME_LIMIT
    }

    fn takes_own_seat(&self, kind: StreamKind) -> bool {
        RealType::from(kind).has_own_code()
    }

    fn companion(&self, kind: StreamKind) -> Option<StreamKind> {
        RealType::from(kind).companion().map(StreamKind::from)
    }
}

fn registrations(desired: &DesiredFeeds) -> Registrations {
    let feeds = desired.iter().flat_map(|(&symbol, kinds)| kinds.iter().map(move |&kind| (RealType::from(kind), symbol)));
    let expected = desired.iter().filter(|(symbol, kinds)| matches!(symbol, Symbol::Stock(_)) && kinds.contains(&StreamKind::Trades)).map(|(&symbol, _)| (RealType::Expected, symbol));
    feeds.chain(expected).collect()
}

#[derive(Clone)]
pub struct AccountFeed {
    wanted: std::sync::Arc<watch::Sender<bool>>,
    events: broadcast::Sender<AccountEvent>,
}

impl AccountFeed {
    fn new() -> AccountFeed {
        AccountFeed { wanted: std::sync::Arc::new(watch::channel(false).0), events: broadcast::channel(ACCOUNT_EVENT_BUFFER).0 }
    }

    pub fn set_wanted(&self, wanted: bool) {
        self.wanted.send_if_modified(|current| std::mem::replace(current, wanted) != wanted);
    }

    pub fn wanted(&self) -> bool {
        *self.wanted.borrow()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AccountEvent> {
        self.events.subscribe()
    }
}

const ACCOUNT_EVENT_BUFFER: usize = 64;

pub struct KiwoomStream {
    desired: watch::Sender<DesiredFeeds>,
    account: AccountFeed,
    vi_backfill: Option<ViBackfill>,
    restart: Restart,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamLane {
    Market,
    AccountOnly,
}

impl KiwoomStream {
    pub fn spawn_market_lane(url: String, rest: KiwoomRest, clock: Clock) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
        Self::spawn_connector(Box::new(WebSocketConnector(url)), rest, clock, Timings::default(), StreamLane::Market)
    }

    pub fn spawn(url: String, rest: KiwoomRest, clock: Clock) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
        KiwoomStream::spawn_with(url, rest, clock, Timings::default())
    }

    pub(crate) fn spawn_with(url: String, rest: KiwoomRest, clock: Clock, timings: Timings) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
        Self::spawn_connector(Box::new(WebSocketConnector(url)), rest, clock, timings, StreamLane::AccountOnly)
    }

    fn spawn_connector(connector: Box<dyn Connector>, rest: KiwoomRest, clock: Clock, timings: Timings, lane: StreamLane) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
        let (stream, desired) = KiwoomStream::detached();
        let (restart, restart_requests) = Restart::new();
        let stream = KiwoomStream { restart, ..stream };
        let stream = match lane {
            StreamLane::Market => stream.with_vi_backfill(rest.clone(), clock.clone()),
            StreamLane::AccountOnly => stream,
        };
        let registers_vi = lane == StreamLane::Market && rest.environment() != KiwoomEnvironment::Mock;
        let (events, rx) = mpsc::channel(EVENT_BUFFER);
        let access = rest.watch_access();
        let account = stream.account.clone();
        let account_wanted = account.wanted.subscribe();
        let session = Session { connector, rest, clock, timings, desired, access, events, account, account_wanted, account_registered: false, account_refused: None, registers_vi, budget: TokenBudget::Fresh, rebuild: ControlBudget::Fresh, dropped: Dropped::default(), restart: restart_requests, auto_retries: AutoRetries::default(), handshake_down: false, connect_failures: RepeatedFailures::new() };
        tokio::spawn(session.run());
        (stream, rx)
    }

    /// 세션 없이 손잡이만 만든다. 시험이 원하는 집합을 읽는다.
    pub fn detached() -> (KiwoomStream, watch::Receiver<DesiredFeeds>) {
        let (desired, rx) = watch::channel(DesiredFeeds::new());
        (KiwoomStream { desired, account: AccountFeed::new(), vi_backfill: None, restart: Restart::new().0 }, rx)
    }

    pub fn with_vi_backfill(self, rest: KiwoomRest, clock: Clock) -> KiwoomStream {
        KiwoomStream { vi_backfill: Some(ViBackfill::new(rest, clock)), ..self }
    }

    pub fn account_feed(&self) -> AccountFeed {
        self.account.clone()
    }
}

impl MarketStream for KiwoomStream {
    fn seat_rules(&self) -> std::sync::Arc<dyn SeatRules> {
        std::sync::Arc::new(KiwoomSeats)
    }

    fn watch_desired(&self) -> watch::Receiver<DesiredFeeds> {
        self.desired.subscribe()
    }

    fn set_desired(&self, desired: DesiredFeeds) {
        let desired: DesiredFeeds = desired
            .into_iter()
            .filter_map(|(symbol, kinds)| {
                let kinds: BTreeSet<StreamKind> = kinds.into_iter().filter(|kind| kind.serves(symbol)).collect();
                (!kinds.is_empty()).then_some((symbol, kinds))
            })
            .collect();
        self.desired.send_if_modified(|cur| {
            let changed = *cur != desired;
            *cur = desired;
            changed
        });
    }

    fn vi_history(&self) -> Option<ViHistory> {
        self.vi_backfill.as_ref()?.ask_if_due()
    }

    fn forget_vi_history(&self) {
        if let Some(backfill) = &self.vi_backfill {
            backfill.forget();
        }
    }

    fn restart(&self) {
        self.restart.request();
    }
}

const EVENT_BUFFER: usize = 4096;
const BACKOFF: [Duration; 5] = [Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4), Duration::from_secs(8), Duration::from_secs(10)];
const OUTAGE_BACKOFF: [Duration; 3] = [Duration::from_secs(30), Duration::from_secs(60), Duration::from_secs(120)];
const REPEATED_FAILURE_LOG_EVERY: Duration = Duration::from_secs(5 * 60);
const DROP_WARN_EVERY: Duration = Duration::from_secs(60);
const STABLE: Duration = Duration::from_secs(60);
const RATE_LIMIT_PAUSE: Duration = Duration::from_secs(1);
const CONTROL_CAP: Duration = Duration::from_secs(20);
const REG_SPACING: Duration = Duration::from_millis(200);
const DRAIN_AT_DEADLINE: usize = 1024;
const OPENING_COALESCE: Duration = Duration::from_secs(1);
const HALT_RETRY_AFTER: Duration = Duration::from_secs(600);
const HALT_RETRIES_PER_DAY: u8 = 3;
const OPENING_FROM: TimeOfDay = TimeOfDay::hms(8, 59, 30).expect("올바른 시각");
const OPENING_UNTIL: TimeOfDay = TimeOfDay::hms(9, 1, 0).expect("올바른 시각");

#[derive(Debug, Clone, Copy)]
pub(crate) struct Timings {
    /// LOGIN·REG·REMOVE 응답과 연결을 기다리는 시간.
    pub control: Duration,
    pub control_cap: Duration,
    pub reg_spacing: Duration,
    pub halt_retry_after: Duration,
    /// 아무 메시지도 없으면 연결이 죽었다고 보는 시간. 키움은 10초마다 PING을 보낸다(kiwoom.md §8).
    pub silence: Duration,
    /// n번째 다시 연결 전에 쉬는 시간. 끝 값을 계속 쓴다.
    pub backoff: [Duration; 5],
    pub outage_backoff: [Duration; 3],
    pub spread: fn(Duration) -> Duration,
    pub repeated_failure_log_every: Duration,
    pub live_resets_backoff_after: Duration,
    /// 키움 REG 유량은 공개 기록으로 약 초당 5회다(kiwoom-ws-errors.md).
    pub rate_limit_pause: Duration,
}

impl Default for Timings {
    fn default() -> Timings {
        Timings {
            control: Duration::from_secs(5),
            control_cap: CONTROL_CAP,
            silence: Duration::from_secs(30),
            backoff: BACKOFF,
            outage_backoff: OUTAGE_BACKOFF,
            spread: spread_outage_wait,
            repeated_failure_log_every: REPEATED_FAILURE_LOG_EVERY,
            live_resets_backoff_after: STABLE,
            rate_limit_pause: RATE_LIMIT_PAUSE,
            reg_spacing: REG_SPACING,
            halt_retry_after: HALT_RETRY_AFTER,
        }
    }
}

impl Timings {
    fn backoff(&self, attempt: u32) -> Duration {
        self.backoff[(attempt as usize).min(self.backoff.len() - 1)]
    }

    fn outage_backoff(&self, attempt: u32) -> Duration {
        (self.spread)(self.outage_backoff[(attempt as usize).min(self.outage_backoff.len() - 1)])
    }
}

struct RepeatedFailures {
    cause: Option<String>,
    logged_at: Option<Instant>,
    unlogged: u32,
}

impl RepeatedFailures {
    fn new() -> RepeatedFailures {
        RepeatedFailures { cause: None, logged_at: None, unlogged: 0 }
    }

    fn note(&mut self, cause: String, now: Instant, every: Duration) -> Option<u32> {
        let same = self.cause.as_ref() == Some(&cause);
        if same && self.logged_at.is_some_and(|at| now.saturating_duration_since(at) < every) {
            self.unlogged += 1;
            return None;
        }
        let unlogged = if same { std::mem::take(&mut self.unlogged) } else { 0 };
        self.unlogged = 0;
        self.cause = Some(cause);
        self.logged_at = Some(now);
        Some(unlogged)
    }

    fn quiet(&self) -> bool {
        self.unlogged > 0
    }

    fn clear(&mut self) -> u32 {
        std::mem::replace(self, RepeatedFailures::new()).unlogged
    }
}

fn gateway_status(e: &WsError) -> Option<u16> {
    match e {
        WsError::Http(response) => Some(response.status().as_u16()).filter(|status| (502..=504).contains(status)),
        _ => None,
    }
}

fn failure_cause(e: &WsError) -> String {
    match e {
        WsError::Http(response) => format!("HTTP {}", response.status().as_u16()),
        other => other.to_string(),
    }
}

enum SessionState {
    Disconnected { retry_at: Instant, attempt: u32 },
    Connecting { attempt: u32 },
    LoggingIn { conn: Conn, attempt: u32 },
    Live { conn: Conn, since: KstTime, accepted: Registrations, attempt: u32 },
    Halted(HaltCause),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HaltCause {
    ControlRejected,
    Authentication,
}

#[derive(Default)]
struct AutoRetries {
    day: Option<KstDate>,
    used: u8,
}

impl AutoRetries {
    fn left_on(&self, day: KstDate) -> bool {
        self.day != Some(day) || self.used < HALT_RETRIES_PER_DAY
    }

    fn spend_on(&mut self, day: KstDate) {
        if self.day != Some(day) {
            *self = AutoRetries { day: Some(day), used: 0 };
        }
        self.used += 1;
    }
}

impl SessionState {
    fn name(&self) -> &'static str {
        match self {
            SessionState::Disconnected { .. } => "Disconnected",
            SessionState::Connecting { .. } => "Connecting",
            SessionState::LoggingIn { .. } => "LoggingIn",
            SessionState::Live { .. } => "Live",
            SessionState::Halted(_) => "Halted",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokenBudget {
    Fresh,
    Reissued,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ControlBudget {
    Fresh,
    Rebuilt,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Control {
    Reg(Registrations),
    Remove(RealType, BTreeSet<Symbol>),
    AccountReg,
    AccountRemove,
}

impl Control {
    /// 해지가 먼저다. 200개가 찬 채로 하나를 바꿀 때 REG를 먼저 보내면 잠깐 201개라 키움이 거절한다.
    fn next(desired: &Registrations, accepted: &Registrations) -> Option<Control> {
        let remove = RealType::ALL.into_iter().find_map(|kind| {
            let removed: BTreeSet<Symbol> = accepted.difference(desired).filter(|(k, _)| *k == kind).map(|&(_, symbol)| symbol).collect();
            (!removed.is_empty()).then_some(Control::Remove(kind, removed))
        });
        let added: Registrations = desired.difference(accepted).take(kiwoom_core::realtime::REG_BATCH).copied().collect();
        remove.or_else(|| (!added.is_empty()).then_some(Control::Reg(added)))
    }

    fn withdrawn_by(&self, account_wanted: bool) -> bool {
        match self {
            Control::AccountReg => !account_wanted,
            Control::AccountRemove => account_wanted,
            Control::Reg(_) | Control::Remove(..) => false,
        }
    }

    fn kind(&self) -> WsControl {
        match self {
            Control::Reg(_) | Control::AccountReg => WsControl::Reg,
            Control::Remove(..) | Control::AccountRemove => WsControl::Remove,
        }
    }

    fn message(&self) -> String {
        match self {
            Control::Reg(registrations) => wire::reg_message(registrations),
            Control::Remove(kind, symbols) => wire::remove_message(*kind, symbols),
            Control::AccountReg => wire::account_reg_message(),
            Control::AccountRemove => wire::account_remove_message(),
        }
    }

    fn apply(self, accepted: &mut Registrations) {
        match self {
            Control::Reg(registrations) => accepted.extend(registrations),
            Control::Remove(kind, symbols) => accepted.retain(|(k, symbol)| !(*k == kind && symbols.contains(symbol))),
            Control::AccountReg | Control::AccountRemove => {}
        }
    }
}

#[derive(Debug)]
enum End {
    Closed(Option<u16>),
    Silent,
    Transport(String),
    ControlTimeout(WsControl),
    ControlRejected(WsControl, WsRejection),
    LinkClosed,
    Shutdown,
    Withdrawn,
}

impl End {
    fn is_control_failure(&self) -> bool {
        matches!(self, End::ControlTimeout(_) | End::ControlRejected(..))
    }

    fn spends_control_rebuild(&self) -> bool {
        matches!(self, End::ControlRejected(..))
    }
}

impl std::fmt::Display for End {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            End::Closed(Some(code)) => write!(f, "키움이 연결을 닫았습니다(close {code}, {:?})", classify(CodeKey::WsClose(*code))),
            End::Closed(None) => f.write_str("close 프레임 없이 연결이 끊겼습니다"),
            End::Silent => f.write_str("정한 시간 동안 아무 메시지도 오지 않았습니다"),
            End::Transport(e) => write!(f, "WebSocket 전송 오류: {e}"),
            End::ControlTimeout(c) => write!(f, "{} 응답이 시간 안에 오지 않았습니다", c.trnm()),
            End::ControlRejected(c, r) => write!(f, "{}이 거절됐습니다({r:?})", c.trnm()),
            End::LinkClosed => f.write_str("연결을 끊었습니다"),
            End::Shutdown => f.write_str("세션을 끝냅니다"),
            End::Withdrawn => f.write_str("보내기 전에 뜻이 바뀌어 제어 메시지를 거둡니다"),
        }
    }
}

enum Wake {
    Ack(WsControl, Result<(), WsRejection>),
    Deadline,
    Desired,
}

#[derive(Clone, Copy)]
struct Deadline {
    cap: Instant,
    idle: Option<(Duration, Instant)>,
}

impl Deadline {
    fn at(cap: Instant) -> Deadline {
        Deadline { cap, idle: None }
    }

    fn without_progress(idle: Duration, cap: Duration) -> Deadline {
        let since = Instant::now();
        Deadline { cap: since + cap, idle: Some((idle, since)) }
    }

    fn due(&self, last_frame: Instant) -> Instant {
        match self.idle {
            Some((idle, since)) => (last_frame.max(since) + idle).min(self.cap),
            None => self.cap,
        }
    }
}

fn coalesces_changes_at(now: KstTime) -> bool {
    (OPENING_FROM..OPENING_UNTIL).contains(&now.kst_time_of_day())
}

#[derive(Default)]
struct Dropped {
    auction_only: u64,
    unparsed: u64,
    last_warn: Option<Instant>,
}

struct Session {
    connector: Box<dyn Connector>,
    rest: KiwoomRest,
    clock: Clock,
    timings: Timings,
    desired: watch::Receiver<DesiredFeeds>,
    access: watch::Receiver<Access>,
    events: mpsc::Sender<StreamEvent>,
    account: AccountFeed,
    account_wanted: watch::Receiver<bool>,
    account_registered: bool,
    account_refused: Option<bool>,
    registers_vi: bool,
    budget: TokenBudget,
    rebuild: ControlBudget,
    dropped: Dropped,
    restart: watch::Receiver<u64>,
    auto_retries: AutoRetries,
    handshake_down: bool,
    connect_failures: RepeatedFailures,
}

trait SessionSocket: Sink<Message, Error = WsError> + Stream<Item = Result<Message, WsError>> + Unpin + Send {}

impl<T> SessionSocket for T where T: Sink<Message, Error = WsError> + Stream<Item = Result<Message, WsError>> + Unpin + Send {}

type Socket = Box<dyn SessionSocket>;

trait Connector: Send + Sync {
    fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>>;
}

struct WebSocketConnector(String);

impl Connector for WebSocketConnector {
    fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>> {
        Box::pin(async { connect_async(self.0.as_str()).await.map(|(socket, _)| Box::new(socket) as Socket) })
    }
}

struct Conn {
    ws: Socket,
    silence: Duration,
    silent_at: Instant,
    last_frame: Instant,
    frames: u64,
    last_reg: Option<Instant>,
    /// 0J 체결량을 구하려고 지수마다 앞 프레임의 누적거래량을 든다. 연결마다 새로 시작한다.
    index_cumulative: HashMap<IndexCode, u64>,
    vi_reply_owed: bool,
}

impl Session {
    async fn run(mut self) {
        let mut state = SessionState::Disconnected { retry_at: Instant::now(), attempt: 0 };
        loop {
            let from = state.name();
            state = match state {
                SessionState::Disconnected { retry_at, attempt } => {
                    let (retry_at, attempt) = match self.wait_until_open().await {
                        None => return,
                        Some(false) => (retry_at, attempt),
                        Some(true) => (Instant::now(), 0),
                    };
                    match self.wait_and_get_token(retry_at, attempt).await {
                        Some(next) => next,
                        None => return,
                    }
                }
                SessionState::Connecting { attempt } => self.connect(attempt).await,
                SessionState::LoggingIn { conn, attempt } => match self.log_in(conn, attempt).await {
                    Some(next) => next,
                    None => return,
                },
                SessionState::Live { conn, since, accepted, attempt } => {
                    let entered = Instant::now();
                    let end = self.live(conn, accepted).await;
                    let live_duration = entered.elapsed();
                    if matches!(end, End::Shutdown) {
                        return;
                    }
                    let at = self.clock.now();
                    tracing::warn!(%end, %since, %at, "키움 WebSocket 세션이 끊겼습니다");
                    if self.events.send(StreamEvent::Down { at }).await.is_err() {
                        return;
                    }
                    let attempt = if live_duration >= self.timings.live_resets_backoff_after {
                        self.rebuild = ControlBudget::Fresh;
                        0
                    } else {
                        attempt
                    };
                    self.next_after_close(end, attempt)
                }
                SessionState::Halted(cause) => {
                    let today = self.clock.now().kst_date();
                    let retry_after = (cause == HaltCause::ControlRejected && self.auto_retries.left_on(today)).then_some(self.timings.halt_retry_after);
                    tracing::error!(?cause, retry_after_secs = retry_after.map(|wait| wait.as_secs()), "키움 WebSocket을 멈췄습니다. 실시간 다시 연결을 누르면 다시 접속합니다. 조회(REST)는 그대로 씁니다");
                    if self.events.send(StreamEvent::Halted).await.is_err() {
                        return;
                    }
                    self.restart.borrow_and_update();
                    tokio::select! {
                        closed = self.access.wait_for(|access| *access != Access::Open) => if closed.is_err() { return },
                        asked = self.restart.changed() => {
                            if asked.is_err() {
                                return;
                            }
                            tracing::info!("요청을 받아 키움 실시간을 다시 연결합니다");
                        }
                        () = tokio::time::sleep(retry_after.unwrap_or_default()), if retry_after.is_some() => {
                            self.auto_retries.spend_on(today);
                            tracing::warn!(used = self.auto_retries.used, per_day = HALT_RETRIES_PER_DAY, "멈춘 키움 실시간을 스스로 다시 연결합니다");
                        }
                        () = self.events.closed() => return,
                    }
                    self.budget = TokenBudget::Fresh;
                    self.rebuild = ControlBudget::Fresh;
                    SessionState::Disconnected { retry_at: Instant::now(), attempt: 0 }
                }
            };
            match &state {
                SessionState::Disconnected { retry_at, attempt } => {
                    let after_ms = retry_at.saturating_duration_since(Instant::now()).as_millis() as u64;
                    if self.connect_failures.quiet() {
                        tracing::debug!(from, to = "Disconnected", attempt, after_ms, "키움 WebSocket 상태");
                    } else {
                        tracing::info!(from, to = "Disconnected", attempt, after_ms, "키움 WebSocket 상태");
                    }
                }
                next if self.connect_failures.quiet() => tracing::debug!(from, to = next.name(), "키움 WebSocket 상태"),
                next => tracing::info!(from, to = next.name(), "키움 WebSocket 상태"),
            }
        }
    }

    async fn wait_until_open(&mut self) -> Option<bool> {
        if *self.access.borrow() == Access::Open {
            return Some(false);
        }
        self.events.send(StreamEvent::Idle).await.ok()?;
        tokio::select! {
            opened = self.access.wait_for(|access| *access == Access::Open) => { opened.ok()?; }
            () = self.events.closed() => return None,
        };
        self.budget = TokenBudget::Fresh;
        self.rebuild = ControlBudget::Fresh;
        self.events.send(StreamEvent::Down { at: self.clock.now() }).await.ok()?;
        Some(true)
    }

    fn upstream_down(&self) -> bool {
        self.handshake_down || self.rest.upstream_down()
    }

    fn retry_later(&self, attempt: u32) -> SessionState {
        let wait = if self.upstream_down() { self.timings.outage_backoff(attempt).max(self.rest.next_probe_in().unwrap_or_default()) } else { self.timings.backoff(attempt) };
        SessionState::Disconnected { retry_at: Instant::now() + wait, attempt: attempt + 1 }
    }

    fn connect_failed(&mut self, cause: String, error: &dyn std::fmt::Display) {
        let Some(unlogged) = self.connect_failures.note(cause, Instant::now(), self.timings.repeated_failure_log_every) else { return };
        let upstream_down = self.upstream_down();
        if unlogged == 0 {
            tracing::warn!(%error, upstream_down, "키움 WebSocket에 연결하지 못했습니다");
        } else {
            tracing::warn!(%error, upstream_down, unlogged, "키움 WebSocket에 같은 이유로 계속 연결하지 못합니다. 지난 로그 뒤 실패를 한 줄로 묶었습니다");
        }
    }

    fn next_after_close(&mut self, end: End, attempt: u32) -> SessionState {
        if !end.spends_control_rebuild() {
            return self.retry_later(attempt);
        }
        match self.rebuild {
            ControlBudget::Fresh => {
                self.rebuild = ControlBudget::Rebuilt;
                tracing::warn!(%end, budget = ?ControlBudget::Fresh, "제어가 실패했습니다. 세션을 한 번 다시 구성합니다");
                self.retry_later(attempt)
            }
            ControlBudget::Rebuilt => {
                tracing::error!(%end, budget = ?ControlBudget::Rebuilt, "다시 구성한 세션에서도 제어가 실패했습니다. 실시간만 멈춥니다");
                SessionState::Halted(HaltCause::ControlRejected)
            }
        }
    }

    async fn wait_and_get_token(&mut self, retry_at: Instant, attempt: u32) -> Option<SessionState> {
        tokio::select! {
            () = sleep_until(retry_at) => {}
            () = self.events.closed() => return None,
            _ = self.access.wait_for(|access| *access != Access::Open) => {}
        }
        if *self.access.borrow() != Access::Open {
            return Some(SessionState::Disconnected { retry_at: Instant::now(), attempt });
        }
        if self.rest.halted().is_some() {
            return Some(SessionState::Halted(HaltCause::Authentication));
        }
        if self.rest.auth().current(self.clock.now()).is_some() {
            return Some(SessionState::Connecting { attempt });
        }
        Some(match self.rest.issue_token().await {
            Ok(_) => SessionState::Connecting { attempt },
            Err(e) if self.rest.halted().is_some() || e.manual_action_required() => {
                tracing::error!(error = %e, "WebSocket에 쓸 토큰을 받지 못했습니다");
                SessionState::Halted(HaltCause::Authentication)
            }
            Err(e) => {
                tracing::warn!(error = %e, "WebSocket에 쓸 토큰을 받지 못했습니다");
                match e.retry_at() {
                    Some(until) => {
                        let wait = Duration::from_secs((until.unix() - self.clock.now().unix()).max(0) as u64);
                        SessionState::Disconnected { retry_at: Instant::now() + wait, attempt }
                    }
                    None => self.retry_later(attempt),
                }
            }
        })
    }

    async fn connect(&mut self, attempt: u32) -> SessionState {
        let connected = tokio::select! {
            connected = timeout(self.timings.control, self.connector.connect()) => connected,
            _ = self.access.wait_for(|access| *access != Access::Open) => return SessionState::Disconnected { retry_at: Instant::now(), attempt },
        };
        match connected {
            Ok(Ok(ws)) => {
                self.handshake_down = false;
                SessionState::LoggingIn { conn: Conn::new(ws, self.timings.silence), attempt }
            }
            Ok(Err(e)) => {
                self.handshake_down = gateway_status(&e).is_some();
                self.connect_failed(failure_cause(&e), &e);
                self.retry_later(attempt)
            }
            Err(_) => {
                let waited = format!("{}ms 안에 연결이 끝나지 않았습니다", self.timings.control.as_millis());
                self.connect_failed("timeout".to_owned(), &waited);
                self.retry_later(attempt)
            }
        }
    }

    async fn log_in(&mut self, mut conn: Conn, attempt: u32) -> Option<SessionState> {
        if *self.access.borrow() != Access::Open {
            conn.close().await;
            return Some(SessionState::Disconnected { retry_at: Instant::now(), attempt });
        }
        let Some((token, generation)) = self.rest.auth().current(self.clock.now()) else {
            conn.close().await;
            return Some(SessionState::Disconnected { retry_at: Instant::now(), attempt });
        };
        let login = wire::login_message(&token);
        tracing::debug!("LOGIN을 보냅니다");
        let sent = conn.send(login.expose().clone()).await;
        let reply = match sent {
            Ok(()) => self.await_ack(&mut conn, WsControl::Login).await,
            Err(end) => Err(end),
        };
        match reply {
            Ok(()) => {}
            Err(End::Shutdown) => return None,
            Err(End::ControlRejected(_, rejection)) if rejection.category == Category::TokenInvalid && self.budget == TokenBudget::Fresh => {
                tracing::warn!(?rejection, "LOGIN이 토큰 무효로 거절됐습니다. 토큰을 한 번 다시 받습니다");
                conn.close().await;
                self.budget = TokenBudget::Reissued;
                if self.rest.auth().invalidate(generation).is_err() {
                    return Some(SessionState::Halted(HaltCause::Authentication));
                }
                return Some(SessionState::Disconnected { retry_at: Instant::now(), attempt });
            }
            Err(End::ControlRejected(_, rejection)) => {
                tracing::error!(?rejection, "LOGIN이 거절됐습니다");
                conn.close().await;
                return Some(SessionState::Halted(HaltCause::Authentication));
            }
            Err(end) => {
                tracing::warn!(%end, "LOGIN을 마치지 못했습니다");
                conn.close().await;
                return Some(self.retry_later(attempt));
            }
        }
        let desired = registrations(&self.desired.borrow_and_update());
        let mut accepted = Registrations::new();
        if let Some(control) = Control::next(&desired, &accepted) {
            match self.control(&mut conn, &control).await {
                Ok(()) => control.apply(&mut accepted),
                Err(End::Shutdown) => return None,
                Err(end) => {
                    tracing::warn!(%end, "처음 REG를 마치지 못했습니다");
                    conn.close().await;
                    return Some(self.next_after_close(end, attempt));
                }
            }
        }
        self.account_registered = false;
        self.account_refused = None;
        match self.sync_account(&mut conn).await {
            Ok(_) => {}
            Err(End::Shutdown) => return None,
            Err(end) => {
                tracing::warn!(%end, "처음 계좌 REG를 마치지 못했습니다");
                conn.close().await;
                return Some(self.next_after_close(end, attempt));
            }
        }
        let since = self.clock.now();
        self.budget = TokenBudget::Fresh;
        let unlogged = self.connect_failures.clear();
        if unlogged > 0 {
            tracing::info!(unlogged, "키움 WebSocket에 다시 연결했습니다. 로그로 묶었던 연결 실패가 있었습니다");
        }
        self.events.send(StreamEvent::Live { since }).await.ok()?;
        Some(SessionState::Live { conn, since, accepted, attempt })
    }

    async fn live(&mut self, mut conn: Conn, mut accepted: Registrations) -> End {
        let mut vi_unasked = self.registers_vi;
        let end = loop {
            let desired = registrations(&self.desired.borrow_and_update());
            if let Some(control) = Control::next(&desired, &accepted) {
                match self.control(&mut conn, &control).await {
                    Ok(()) => control.apply(&mut accepted),
                    Err(end) => break end,
                }
                continue;
            }
            match self.sync_account(&mut conn).await {
                Ok(true) => continue,
                Ok(false) => {}
                Err(end) => break end,
            }
            if std::mem::take(&mut vi_unasked) {
                match self.register_vi(&mut conn).await {
                    Ok(()) => continue,
                    Err(end) => break end,
                }
            }
            match self.recv(&mut conn, None, true).await {
                Ok(Wake::Desired) if coalesces_changes_at(self.clock.now()) => {
                    if let Err(end) = self.serve_until(&mut conn, OPENING_COALESCE).await {
                        break end;
                    }
                }
                Ok(Wake::Desired) => {}
                Ok(Wake::Ack(control, _)) => {
                    conn.vi_reply_owed &= control != WsControl::Reg;
                    tracing::debug!(trnm = control.trnm(), "기다리지 않던 응답을 버립니다");
                }
                Ok(Wake::Deadline) => unreachable!("기한 없이 기다렸다"),
                Err(end) => break end,
            }
        };
        conn.close().await;
        end
    }

    async fn register_vi(&mut self, conn: &mut Conn) -> Result<(), End> {
        conn.send(wire::vi_reg_message()).await?;
        match self.await_ack(conn, WsControl::Reg).await {
            Err(end) if end.is_control_failure() => {
                conn.vi_reply_owed = matches!(end, End::ControlTimeout(_));
                tracing::warn!(%end, "VI 실시간 등록이 되지 않았습니다. 시세 세션은 그대로 두고 이 연결에서는 다시 보내지 않습니다");
                Ok(())
            }
            settled => settled,
        }
    }

    async fn sync_account(&mut self, conn: &mut Conn) -> Result<bool, End> {
        let wanted = *self.account_wanted.borrow_and_update();
        if wanted == self.account_registered || self.account_refused == Some(wanted) {
            return Ok(false);
        }
        let control = if wanted { Control::AccountReg } else { Control::AccountRemove };
        match self.control(conn, &control).await {
            Ok(()) => self.account_registered = wanted,
            Err(End::Withdrawn) => return Ok(true),
            Err(End::ControlRejected(kind, rejection)) if wanted => {
                tracing::warn!(trnm = kind.trnm(), ?rejection, "계좌 실시간 제어가 거절됐습니다. 시세 세션은 그대로 두고 이 연결에서는 다시 보내지 않습니다");
                self.account_refused = Some(wanted);
                return Ok(false);
            }
            Err(end) => return Err(end),
        }
        Ok(true)
    }

    /// 응답에 요청 번호가 없어서, 시간 안에 응답이 없으면 늦은 응답이 어느 요청의 것인지 알 수 없다. 그 연결로는 더 보내지 않는다.
    async fn control(&mut self, conn: &mut Conn, control: &Control) -> Result<(), End> {
        let message = control.message();
        if matches!(control, Control::Reg(_)) {
            let wait = conn.last_reg.map_or(Duration::ZERO, |at| (at + self.timings.reg_spacing).saturating_duration_since(Instant::now()));
            if !wait.is_zero() {
                self.serve_until(conn, wait).await?;
            }
            conn.last_reg = Some(Instant::now());
        }
        let mut resent = false;
        loop {
            tracing::debug!(trnm = control.kind().trnm(), resent, message = %message, "제어 메시지를 보냅니다");
            conn.send(message.clone()).await?;
            let rejection = match self.await_ack(conn, control.kind()).await {
                Ok(()) => return Ok(()),
                Err(End::ControlRejected(_, rejection)) if !resent && rejection.category != Category::RealtimeCapacity => rejection,
                Err(end) => return Err(end),
            };
            tracing::warn!(?rejection, "제어 메시지가 거절됐습니다. 한 번 다시 보냅니다");
            if rejection.category == Category::RateLimit {
                self.serve_until(conn, self.timings.rate_limit_pause).await?;
            }
            if control.withdrawn_by(*self.account_wanted.borrow()) {
                return Err(End::Withdrawn);
            }
            resent = true;
        }
    }

    async fn serve_until(&mut self, conn: &mut Conn, wait: Duration) -> Result<(), End> {
        let until = Deadline::at(Instant::now() + wait);
        loop {
            match self.recv(conn, Some(until), false).await? {
                Wake::Deadline => return Ok(()),
                Wake::Ack(got, _) => tracing::debug!(trnm = got.trnm(), "기다리지 않던 응답을 버립니다"),
                Wake::Desired => {}
            }
        }
    }

    async fn await_ack(&mut self, conn: &mut Conn, control: WsControl) -> Result<(), End> {
        let (sent_at, frames_before) = (Instant::now(), conn.frames);
        let result = self.await_reply(conn, control).await;
        let (waited_ms, frames, event_room) = (sent_at.elapsed().as_millis() as u64, conn.frames - frames_before, self.events.capacity());
        match &result {
            Err(End::ControlTimeout(_)) => tracing::warn!(trnm = control.trnm(), waited_ms, frames, event_room, "제어 응답을 기다리다 시간이 다 됐습니다"),
            _ => tracing::debug!(trnm = control.trnm(), waited_ms, frames, event_room, "제어 응답을 기다렸습니다"),
        }
        result
    }

    async fn await_reply(&mut self, conn: &mut Conn, control: WsControl) -> Result<(), End> {
        let deadline = Deadline::without_progress(self.timings.control, self.timings.control_cap);
        let mut maybe_vi_reply = None;
        loop {
            match self.recv(conn, Some(deadline), false).await? {
                Wake::Ack(got, result) if got == control => {
                    let result = result.map_err(|r| End::ControlRejected(control, r));
                    if control == WsControl::Reg && std::mem::take(&mut conn.vi_reply_owed) {
                        tracing::debug!(?result, "늦은 VI 등록 응답일 수 있어 다음 응답을 기다립니다");
                        maybe_vi_reply = Some(result);
                        continue;
                    }
                    return result;
                }
                Wake::Ack(got, _) => {
                    conn.vi_reply_owed &= got != WsControl::Reg;
                    tracing::debug!(trnm = got.trnm(), want = control.trnm(), "기다리던 것과 다른 응답을 버립니다");
                }
                Wake::Deadline => return maybe_vi_reply.unwrap_or(Err(End::ControlTimeout(control))),
                Wake::Desired => {}
            }
        }
    }

    async fn recv(&mut self, conn: &mut Conn, deadline: Option<Deadline>, watch_desired: bool) -> Result<Wake, End> {
        let mut drained = 0;
        loop {
            let due = deadline.map(|deadline| deadline.due(conn.last_frame));
            let message = tokio::select! {
                biased;
                _ = self.access.wait_for(|access| *access != Access::Open) => return Err(End::LinkClosed),
                () = sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => match conn.ws.next().now_or_never() {
                    Some(m) if drained < DRAIN_AT_DEADLINE => {
                        drained += 1;
                        m
                    }
                    _ => return Ok(Wake::Deadline),
                },
                changed = self.desired.changed(), if watch_desired => return changed.map(|()| Wake::Desired).map_err(|_| End::Shutdown),
                changed = self.account_wanted.changed(), if watch_desired => return changed.map(|()| Wake::Desired).map_err(|_| End::Shutdown),
                m = conn.ws.next() => m,
                () = sleep_until(conn.silent_at) => return Err(End::Silent),
            };
            let text = match message {
                Some(Ok(Message::Text(text))) => text,
                Some(Ok(Message::Close(frame))) => return Err(End::Closed(frame.map(|f| u16::from(f.code)))),
                Some(Ok(Message::Ping(_))) => {
                    conn.touch();
                    conn.ws.flush().await.map_err(|e| End::Transport(e.to_string()))?;
                    continue;
                }
                Some(Ok(_)) => {
                    conn.touch();
                    continue;
                }
                Some(Err(e)) => return Err(End::Transport(e.to_string())),
                None => return Err(End::Closed(None)),
            };
            conn.touch();
            match wire::parse_ws_frame(text.as_str()) {
                Ok(WsFrame::Ping) => conn.send(text.as_str().to_owned()).await?,
                Ok(WsFrame::Ack { control, result }) => return Ok(Wake::Ack(control, result)),
                Ok(WsFrame::Real(items)) => self.on_real(conn, items).await?,
                Ok(WsFrame::Other(trnm)) => tracing::debug!(%trnm, "모르는 WebSocket 메시지를 버립니다"),
                Err(e) => self.unparsed(&e),
            }
        }
    }

    async fn on_real(&mut self, conn: &mut Conn, items: Vec<Result<RealItem, wire::WireError>>) -> Result<(), End> {
        let received_at = self.clock.now();
        for item in items {
            let event = match item {
                Ok(RealItem::Trade(tick)) => StreamEvent::Tick { tick, received_at },
                Ok(RealItem::Index { index, hhmmss, price, cumulative, change_centi }) => {
                    let before = conn.index_cumulative.insert(index, cumulative);
                    let qty = before.map_or(0, |b| cumulative.saturating_sub(b));
                    let day = change_centi.map(|change_centi| DayTotals { change_centi, cumulative: Volume(cumulative), traded_million_won: None, open: None, high: None, low: None });
                    let tick = RealTick { symbol: Symbol::Index(index), hhmmss, price, qty: Volume(qty), exchange: None, day, strength_centi: None, same_time_ratio_centi: None, side: None };
                    StreamEvent::Tick { tick, received_at }
                }
                Ok(RealItem::Expected(quote)) => StreamEvent::Expected { quote, received_at },
                Ok(RealItem::NoExpectedPrice) => continue,
                Ok(RealItem::Book(frame)) => StreamEvent::Book { book: Box::new(frame.registered), received_at },
                Ok(RealItem::Program(row)) => StreamEvent::Program { row, received_at },
                Ok(RealItem::Broker(snapshot)) => StreamEvent::Broker { snapshot, received_at },
                Ok(RealItem::AfterHours(totals)) => StreamEvent::AfterHours { totals, received_at },
                Ok(RealItem::Vi(alert)) => StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at },
                Ok(RealItem::IgnoredVi) => continue,
                Ok(RealItem::Account(event)) => {
                    let _ = self.account.events.send(event);
                    continue;
                }
                Ok(RealItem::AuctionOnly) => {
                    self.dropped.auction_only += 1;
                    tracing::debug!(count = self.dropped.auction_only, "체결량 0인 0B(동시호가)를 버립니다");
                    continue;
                }
                Ok(RealItem::OtherType(kind)) => {
                    tracing::debug!(%kind, "받지 않는 실시간 항목을 버립니다");
                    continue;
                }
                Err(e) => {
                    self.unparsed(&e);
                    continue;
                }
            };
            self.events.send(event).await.map_err(|_| End::Shutdown)?;
        }
        Ok(())
    }

    fn unparsed(&mut self, e: &wire::WireError) {
        let d = &mut self.dropped;
        d.unparsed += 1;
        if d.last_warn.is_none_or(|t| t.elapsed() >= DROP_WARN_EVERY) {
            d.last_warn = Some(Instant::now());
            tracing::warn!(error = %e, count = d.unparsed, "읽지 못한 WebSocket 메시지를 버립니다");
        }
    }
}

impl Conn {
    fn new(ws: Socket, silence: Duration) -> Conn {
        let now = Instant::now();
        Conn { ws, silence, silent_at: now + silence, last_frame: now, frames: 0, last_reg: None, index_cumulative: HashMap::new(), vi_reply_owed: false }
    }

    fn touch(&mut self) {
        self.last_frame = Instant::now();
        self.silent_at = self.last_frame + self.silence;
        self.frames += 1;
    }

    async fn send(&mut self, text: String) -> Result<(), End> {
        self.ws.send(Message::Text(text.into())).await.map_err(|e| End::Transport(e.to_string()))
    }

    /// 반쯤 열린 연결이면 close가 끝나지 않을 수 있어 기다리는 시간을 둔다.
    async fn close(mut self) {
        let _ = timeout(self.silence, self.ws.close()).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::pin::Pin;
    use std::sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}};
    use std::task::{Context, Poll};

    use domain::{KstDate, StockCode, TimeOfDay, Venue};
    use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
    use serde_json::{Value, json};

    use super::*;
    use kiwoom_core::secret::Secret;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::testing::{FakeTransport, token};
    use crate::kiwoom::wire::TokenResponse;
    use crate::market_source::stream::{Exchange, trades_only};

    const WAIT: Duration = Duration::from_secs(120);
    type Frames = UnboundedSender<Result<Message, WsError>>;
    type Script = dyn Fn(usize, &str, usize) -> Reply + Send + Sync;

    thread_local! {
        static CAPTURED_LOGS: std::cell::RefCell<Option<Vec<u8>>> = const { std::cell::RefCell::new(None) };
    }

    struct CapturedLogs;

    impl std::io::Write for CapturedLogs {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            CAPTURED_LOGS.with(|logs| logs.borrow_mut().as_mut().map(|logs| logs.extend_from_slice(bytes)));
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    pub(crate) fn install_global_log_capture() {
        static INSTALLED: std::sync::Once = std::sync::Once::new();
        INSTALLED.call_once(|| {
            let subscriber = tracing_subscriber::fmt().with_writer(|| CapturedLogs).with_ansi(false).with_max_level(tracing::Level::TRACE).finish();
            tracing::subscriber::set_global_default(subscriber).expect("전역 로그 구독자는 이 시험 묶음이 처음 설치한다");
        });
    }

    pub(crate) fn start_capturing_logs_of_this_thread() {
        CAPTURED_LOGS.with(|logs| *logs.borrow_mut() = Some(Vec::new()));
    }

    pub(crate) fn logs_captured_on_this_thread() -> String {
        CAPTURED_LOGS.with(|logs| String::from_utf8(logs.borrow().clone().expect("로그 기록이 시작되지 않았다")).unwrap())
    }

    fn samsung() -> Symbol {
        Symbol::Stock(StockCode::parse("005930").unwrap())
    }

    fn kospi() -> Symbol {
        Symbol::Index(IndexCode::KOSPI)
    }

    fn fast() -> Timings {
        Timings {
            control: Duration::from_millis(500),
            control_cap: Duration::from_secs(2),
            silence: Duration::from_secs(30),
            backoff: [Duration::from_millis(50); 5],
            outage_backoff: OUTAGE_BACKOFF,
            spread: |wait| wait,
            repeated_failure_log_every: REPEATED_FAILURE_LOG_EVERY,
            live_resets_backoff_after: Duration::from_secs(60),
            rate_limit_pause: Duration::from_millis(300),
            reg_spacing: Duration::ZERO,
            halt_retry_after: HALT_RETRY_AFTER,
        }
    }

    fn clock() -> Clock {
        Clock::fake(market_time::kst(KstDate::new(2026, 11, 9).unwrap(), 9, 30, 0))
    }

    fn rest(clock: &Clock) -> (KiwoomRest, Arc<FakeTransport>) {
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| token(1)));
        let rest = KiwoomRest::new(Arc::new(transport.clone()), KiwoomAuth::new(Secret::new("key".into()), Secret::new("secret".into()), None), clock.clone());
        (rest, transport)
    }

    fn holding_unrecorded(rest: &KiwoomRest, clock: &Clock) {
        rest.auth().record_issued(TokenResponse { token: "revoked-token".into(), expires_dt: "20991231000000".into() }, clock.now().plus_secs(-601)).unwrap();
    }

    async fn next(events: &mut mpsc::Receiver<StreamEvent>) -> StreamEvent {
        timeout(WAIT, events.recv()).await.expect("이벤트가 오지 않았다").expect("세션 태스크가 끝났다")
    }

    async fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..1000 {
            if f() { return; }
            tokio::task::yield_now().await;
        }
        panic!("기다린 상태가 되지 않았다: {what}");
    }

    fn tick(event: StreamEvent) -> RealTick {
        match event {
            StreamEvent::Tick { tick, .. } => tick,
            other => panic!("체결이 아니다: {other:?}"),
        }
    }

    fn trade(time: &str, price: i64, qty: i64, cumulative: i64, exchange: &str) -> Value {
        json!({"type": "0B", "item": "005930_AL", "values": {"20": time, "10": price.to_string(), "15": qty.to_string(), "13": cumulative.to_string(), "9081": exchange, "11": "0"}})
    }

    fn feeds(spec: &[(Symbol, &[RealType])]) -> DesiredFeeds {
        spec.iter().map(|&(symbol, kinds)| (symbol, kinds.iter().map(|&kind| StreamKind::from(kind)).collect())).collect()
    }

    fn book_frame(item: &str) -> Value {
        let mut values = json!({"21": "093001", "23": "0", "24": "0", "121": "5100", "125": "4200"});
        for depth in 1..=10_i64 {
            values[(40 + depth).to_string()] = json!(format!("+{}", 71_000 + depth * 100));
            values[(50 + depth).to_string()] = json!(format!("-{}", 71_000 - (depth - 1) * 100));
            values[(60 + depth).to_string()] = json!((100 * depth).to_string());
            values[(70 + depth).to_string()] = json!((10 * depth).to_string());
        }
        json!({"type": "0D", "item": item, "values": values})
    }

    fn index(centi: i64, cumulative: u64) -> Value {
        let sign = if centi < 0 { "-" } else { "+" };
        let magnitude = centi.unsigned_abs();
        json!({"type": "0J", "item": "001", "values": {"20": "093001", "10": format!("{sign}{}.{:02}", magnitude / 100, magnitude % 100), "13": cumulative.to_string()}})
    }

    struct ChannelSocket {
        incoming: UnboundedReceiver<Result<Message, WsError>>,
        outgoing: UnboundedSender<Message>,
    }

    impl Stream for ChannelSocket {
        type Item = Result<Message, WsError>;

        fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            Pin::new(&mut self.incoming).poll_next(cx)
        }
    }

    impl Sink<Message> for ChannelSocket {
        type Error = WsError;

        fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn start_send(self: Pin<&mut Self>, message: Message) -> Result<(), Self::Error> {
            self.outgoing.unbounded_send(message).map_err(|_| WsError::ConnectionClosed)
        }

        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }

        fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            self.outgoing.close_channel();
            Poll::Ready(Ok(()))
        }
    }

    #[derive(Clone, Copy)]
    enum Reply {
        Ok,
        Code(u32),
        Silent,
        OkThenBye,
        OkThenFlood,
        AfterLate { late: u32, own: u32 },
        Refuse,
        Gateway(u16),
        TicksThenOk { ticks: u32, every: Duration },
        FloodThenOk { ticks: usize },
    }

    #[derive(Clone)]
    struct Peer {
        script: Arc<Script>,
        seen: Arc<Mutex<Vec<(usize, Value, Instant)>>>,
        frames: Arc<Mutex<Vec<Frames>>>,
        attempts: Arc<AtomicUsize>,
    }

    impl Peer {
        fn new(script: impl Fn(usize, &str, usize) -> Reply + Send + Sync + 'static) -> Self {
            install_global_log_capture();
            Self { script: Arc::new(script), seen: Arc::default(), frames: Arc::default(), attempts: Arc::default() }
        }

        fn ok() -> Self {
            Self::new(|_, _, _| Reply::Ok)
        }

        fn start(&self, timings: Timings, desired: &[Symbol]) -> (KiwoomStream, mpsc::Receiver<StreamEvent>, Arc<FakeTransport>) {
            let clock = clock();
            let (rest, transport) = rest(&clock);
            let (stream, events) = self.start_rest(rest, clock, timings, desired);
            (stream, events, transport)
        }

        fn start_rest(&self, rest: KiwoomRest, clock: Clock, timings: Timings, desired: &[Symbol]) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
            self.start_feeds_rest(rest, clock, timings, trades_only(desired.iter().copied().collect()))
        }

        fn start_feeds_rest(&self, rest: KiwoomRest, clock: Clock, timings: Timings, desired: DesiredFeeds) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
            let (stream, events) = KiwoomStream::spawn_connector(Box::new(self.clone()), rest, clock, timings, StreamLane::AccountOnly);
            stream.set_desired(desired);
            (stream, events)
        }

        fn start_market_lane(&self, rest: KiwoomRest, clock: Clock, desired: DesiredFeeds) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
            let (stream, events) = KiwoomStream::spawn_connector(Box::new(self.clone()), rest, clock, fast(), StreamLane::Market);
            stream.set_desired(desired);
            (stream, events)
        }

        fn vi_registrations(&self, conn: usize) -> Vec<Value> {
            self.messages(conn).into_iter().filter(|m| m["data"][0]["type"] == json!(["1h"])).collect()
        }

        fn start_feeds(&self, desired: DesiredFeeds) -> (KiwoomStream, mpsc::Receiver<StreamEvent>) {
            let clock = clock();
            let (rest, _) = rest(&clock);
            self.start_feeds_rest(rest, clock, fast(), desired)
        }

        fn controls(&self, conn: usize) -> Vec<String> {
            self.seen.lock().unwrap().iter().filter(|(c, ..)| *c == conn).map(|(_, v, _)| v["trnm"].as_str().unwrap().to_owned()).collect()
        }

        fn messages(&self, conn: usize) -> Vec<Value> {
            self.seen.lock().unwrap().iter().filter(|(c, ..)| *c == conn).map(|(_, v, _)| v.clone()).collect()
        }

        fn logins(&self) -> usize {
            self.seen.lock().unwrap().iter().filter(|(_, v, _)| v["trnm"] == "LOGIN").count()
        }

        fn sent_at(&self, conn: usize, trnm: &str) -> Vec<Instant> {
            self.seen.lock().unwrap().iter().filter(|(c, v, _)| *c == conn && v["trnm"] == trnm).map(|(.., at)| *at).collect()
        }

        fn send(&self, conn: usize, message: Message) {
            self.frames.lock().unwrap()[conn].unbounded_send(Ok(message)).unwrap();
        }

        fn real(&self, conn: usize, items: Vec<Value>) {
            self.send(conn, Message::Text(json!({"trnm": "REAL", "data": items}).to_string().into()));
        }

        fn drop_session(&self, conn: usize) {
            self.send(conn, Message::Close(Some(tokio_tungstenite::tungstenite::protocol::CloseFrame { code: 1000.into(), reason: "Bye".into() })));
        }
    }

    impl Connector for Peer {
        fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>> {
            let conn = self.attempts.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                let (incoming_tx, incoming) = unbounded();
                self.frames.lock().unwrap().push(incoming_tx.clone());
                match (self.script)(conn, "CONNECT", 1) {
                    Reply::Refuse => return Err(WsError::ConnectionClosed),
                    Reply::Gateway(status) => {
                        let response = tokio_tungstenite::tungstenite::http::Response::builder().status(status).body(None).unwrap();
                        return Err(WsError::Http(Box::new(response)));
                    }
                    _ => {}
                }
                let (outgoing, mut outgoing_rx) = unbounded();
                let (script, seen) = (self.script.clone(), self.seen.clone());
                tokio::spawn(async move {
                    let mut counts: HashMap<String, usize> = HashMap::new();
                    while let Some(Message::Text(text)) = outgoing_rx.next().await {
                        let value: Value = serde_json::from_str(text.as_str()).unwrap();
                        let trnm = value["trnm"].as_str().unwrap().to_owned();
                        seen.lock().unwrap().push((conn, value, Instant::now()));
                        if trnm == "PING" { continue; }
                        let nth = counts.entry(trnm.clone()).and_modify(|n| *n += 1).or_insert(1);
                        let reply = script(conn, &trnm, *nth);
                        if let Reply::AfterLate { late, .. } = reply {
                            let ack = json!({"trnm": trnm, "return_code": late, "return_msg": ""});
                            let _ = incoming_tx.unbounded_send(Ok(Message::Text(ack.to_string().into())));
                        }
                        if let Reply::TicksThenOk { ticks, every } = reply {
                            let (incoming_tx, trnm) = (incoming_tx.clone(), trnm.clone());
                            tokio::spawn(async move {
                                for _ in 0..ticks {
                                    tokio::time::sleep(every).await;
                                    let frame = json!({"trnm": "REAL", "data": [trade("093001", 71000, 1, 100, "KRX")]});
                                    let _ = incoming_tx.unbounded_send(Ok(Message::Text(frame.to_string().into())));
                                }
                                let _ = incoming_tx.unbounded_send(Ok(Message::Text(json!({"trnm": trnm, "return_code": 0, "return_msg": ""}).to_string().into())));
                            });
                            continue;
                        }
                        if let Reply::FloodThenOk { ticks } = reply {
                            let frame = json!({"trnm": "REAL", "data": vec![trade("093001", 71000, 1, 100, "KRX"); ticks]});
                            let _ = incoming_tx.unbounded_send(Ok(Message::Text(frame.to_string().into())));
                        }
                        let code = match reply { Reply::Code(code) | Reply::AfterLate { own: code, .. } => code, _ => 0 };
                        if !matches!(reply, Reply::Silent | Reply::Refuse) {
                            let detail = if trnm == "LOGIN" && code == 3 { "(CODE=8005)" } else { "" };
                            let ack = json!({"trnm": trnm, "return_code": code, "return_msg": detail});
                            if incoming_tx.unbounded_send(Ok(Message::Text(ack.to_string().into()))).is_err() { return; }
                        }
                        if matches!(reply, Reply::OkThenBye) {
                            let _ = incoming_tx.unbounded_send(Ok(Message::Close(None)));
                        }
                        if matches!(reply, Reply::OkThenFlood) {
                            let frame = json!({"trnm": "REAL", "data": vec![trade("093001", 71000, 1, 100, "KRX"); EVENT_BUFFER]});
                            let _ = incoming_tx.unbounded_send(Ok(Message::Text(frame.to_string().into())));
                        }
                    }
                });
                Ok(Box::new(ChannelSocket { incoming, outgoing }) as Socket)
            })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn logs_in_registers_the_desired_set_and_turns_live() {
        let peer = Peer::ok();
        let (_stream, mut events, transport) = peer.start(fast(), &[samsung(), kospi()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.controls(0), ["LOGIN", "REG"]);
        assert_eq!(peer.messages(0)[1], json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": ["005930_AL"], "type": ["0B"]}, {"item": ["001"], "type": ["0J"]}, {"item": ["005930_AL"], "type": ["0H"]}]}));
        assert_eq!(transport.sent().len(), 1);
    }

    fn vi_frame(item: &str) -> Value {
        json!({"type": "1h", "item": item, "values": {"9001": "005930", "9068": "1", "9069": "1", "1221": "881000", "1223": "093000", "1224": "000000", "1236": "800000", "1237": "0"}})
    }

    fn only_trades() -> DesiredFeeds {
        feeds(&[(samsung(), &[RealType::Trade])])
    }

    #[tokio::test(start_paused = true)]
    async fn vi_is_registered_once_per_connection_and_a_refusal_keeps_the_feed() {
        let accepted_peer = Peer::ok();
        let refused_peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 2 { Reply::Code(105110) } else { Reply::Ok });
        let silent_peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 2 { Reply::Silent } else { Reply::Ok });
        for peer in [accepted_peer, refused_peer, silent_peer] {
            let clock = clock();
            let (rest, _) = rest(&clock);
            let (stream, mut events) = peer.start_market_lane(rest, clock, only_trades());
            for conn in 0..2 {
                assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
                until("1h REG", || peer.vi_registrations(conn).len() == 1).await;
                tokio::time::sleep(Duration::from_secs(5)).await;
                assert_eq!(peer.vi_registrations(conn), [json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": [""], "type": ["1h"]}]})]);
                assert_eq!(peer.controls(conn), ["LOGIN", "REG", "REG"]);
                assert_eq!(peer.logins(), conn + 1, "거절이나 무응답이 시세 세션을 끊지 않는다");
                peer.real(conn, vec![trade("093001", 71_200, 15, 100, "KRX"), vi_frame("005930_AL"), vi_frame("005930")]);
                assert_eq!(tick(next(&mut events).await).price.centi(), 7_120_000);
                let StreamEvent::Vi { signal: ViSignal::Alert(alert), .. } = next(&mut events).await else { panic!("VI 이벤트가 아니다") };
                assert_eq!(Symbol::Stock(alert.code), samsung());
                assert_eq!(KiwoomSeats.seats(&stream.watch_desired().borrow()), 1);
                assert_eq!(registrations(&stream.watch_desired().borrow()).len(), 2);
                if conn == 0 {
                    peer.drop_session(0);
                    assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
                }
            }
            stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book])]));
            until("시세 등록은 계속 된다", || peer.controls(1).len() == 4).await;
            assert_eq!(peer.messages(1)[3]["data"][0]["type"], json!(["0D"]));
            assert_eq!(peer.logins(), 2);
        }
    }

    async fn market_lane_with_a_silent_vi_reply(third_reg: Reply) -> (Peer, KiwoomStream, mpsc::Receiver<StreamEvent>) {
        let peer = Peer::new(move |conn, trnm, nth| match (conn, trnm, nth) {
            (0, "REG", 2) => Reply::Silent,
            (0, "REG", 3) => third_reg,
            _ => Reply::Ok,
        });
        let clock = clock();
        let (rest, _) = rest(&clock);
        let (stream, mut events) = peer.start_market_lane(rest, clock, only_trades());
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        until("1h REG", || peer.vi_registrations(0).len() == 1).await;
        tokio::time::sleep(Duration::from_secs(6)).await;
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book])]));
        until("호가 REG", || peer.controls(0).len() >= 4).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        (peer, stream, events)
    }

    #[tokio::test(start_paused = true)]
    async fn a_late_vi_refusal_is_not_read_as_the_next_registrations_answer() {
        let (peer, stream, mut events) = market_lane_with_a_silent_vi_reply(Reply::AfterLate { late: 105118, own: 0 }).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG", "REG"], "성공한 종목 등록을 다시 보내지 않는다");
        assert_eq!(peer.logins(), 1);
        peer.real(0, vec![trade("093001", 71_200, 15, 100, "KRX")]);
        assert_eq!(tick(next(&mut events).await).price.centi(), 7_120_000);
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade])]));
        until("등록이 성공으로 남아 해지가 나간다", || peer.controls(0).len() == 5).await;
        assert_eq!(peer.controls(0)[4], "REMOVE");
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_late_vi_success_does_not_hide_the_next_registrations_refusal() {
        let (peer, _stream, mut events) = market_lane_with_a_silent_vi_reply(Reply::AfterLate { late: 0, own: 105118 }).await;
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }), "종목 등록 거절은 지금처럼 세션을 다시 구성한다");
        assert_eq!(peer.controls(0).len(), 4);
    }

    #[tokio::test(start_paused = true)]
    async fn a_vi_registration_that_is_never_answered_only_delays_the_next_registrations_answer() {
        for (own, kept) in [(Reply::Ok, true), (Reply::Code(105118), false)] {
            let (peer, stream, mut events) = market_lane_with_a_silent_vi_reply(own).await;
            tokio::time::sleep(Duration::from_secs(3)).await;
            if kept {
                assert_eq!((peer.controls(0).len(), peer.logins()), (4, 1));
                stream.set_desired(only_trades());
                until("다음 제어는 기다림 없이 나간다", || peer.controls(0).len() == 5).await;
            } else {
                assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_late_vi_reply_that_arrives_before_the_next_registration_is_settled_at_once() {
        let peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 2 { Reply::Silent } else { Reply::Ok });
        let clock = clock();
        let (rest, _) = rest(&clock);
        let (stream, mut events) = peer.start_market_lane(rest, clock, only_trades());
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        until("1h REG", || peer.vi_registrations(0).len() == 1).await;
        tokio::time::sleep(Duration::from_secs(6)).await;
        peer.send(0, Message::Text(json!({"trnm": "REG", "return_code": 105118, "return_msg": ""}).to_string().into()));
        tokio::time::sleep(Duration::from_millis(10)).await;
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book])]));
        until("호가 REG", || peer.controls(0).len() == 4).await;
        stream.set_desired(only_trades());
        until("응답을 하나만 기다려 바로 다음 제어가 나간다", || peer.controls(0).len() == 5).await;
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn vi_is_not_registered_on_the_account_lane_or_in_the_mock_environment() {
        let account_lane = Peer::ok();
        let (_account, mut account_events) = account_lane.start_feeds(only_trades());
        assert!(matches!(next(&mut account_events).await, StreamEvent::Live { .. }));
        let mock = Peer::ok();
        let clock = clock();
        let transport = Arc::new(FakeTransport::new(Duration::ZERO, |_| token(1)));
        let rest = KiwoomRest::for_environment(Arc::new(transport), KiwoomAuth::new(Secret::new("key".into()), Secret::new("secret".into()), None), clock.clone(), KiwoomEnvironment::Mock);
        let (mock_stream, mut mock_events) = mock.start_market_lane(rest, clock, only_trades());
        assert!(matches!(next(&mut mock_events).await, StreamEvent::Live { .. }));
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(account_lane.controls(0), ["LOGIN", "REG"]);
        assert_eq!(mock.controls(0), ["LOGIN", "REG"]);
        assert!(mock_stream.vi_history().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn trades_become_ticks_and_auction_only_frames_are_dropped() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.real(0, vec![trade("093001", -71_200, -15, 100, "NXT")]);
        let t = tick(next(&mut events).await);
        assert_eq!((t.symbol, t.hhmmss, t.price.centi(), t.qty, t.exchange), (samsung(), TimeOfDay::hms(9, 30, 1).unwrap(), 7_120_000, Volume(15), Some(Exchange::Nxt)));
        peer.real(0, vec![trade("093002", 71_300, 0, 100, "KRX"), trade("093003", 71_400, 7, 107, "KRX")]);
        let t = tick(next(&mut events).await);
        assert_eq!((t.hhmmss, t.price.centi(), t.qty, t.exchange), (TimeOfDay::hms(9, 30, 3).unwrap(), 7_140_000, Volume(7), Some(Exchange::Krx)));
    }

    #[tokio::test(start_paused = true)]
    async fn index_ticks_take_the_level_and_the_cumulative_volume_increase() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[kospi()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let mut got = Vec::new();
        for (cum, centi) in [(1_000, -505_969), (1_250, 506_010), (1_200, 506_020)] {
            peer.real(0, vec![index(centi, cum)]);
            let t = tick(next(&mut events).await);
            assert_eq!((t.symbol, t.exchange), (kospi(), None));
            got.push((t.price.centi(), t.qty.0));
        }
        assert_eq!(got, [(505_969, 0), (506_010, 250), (506_020, 0)]);
    }

    #[tokio::test(start_paused = true)]
    async fn ping_is_echoed() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        for _ in 0..3 { peer.send(0, Message::Text(r#"{"trnm":"PING"}"#.into())); }
        until("PING 세 번을 돌려보냈다", || peer.controls(0).iter().filter(|s| *s == "PING").count() == 3).await;
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn watch_trades_register_expected_trades_too() {
        let peer = Peer::ok();
        let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(0)[1]["data"], json!([{"item": ["005930_AL"], "type": ["0B"]}, {"item": ["005930_AL"], "type": ["0H"]}]));
        stream.set_desired(DesiredFeeds::new());
        until("0B와 0H가 해지됐다", || peer.controls(0).len() == 4).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REMOVE", "REMOVE"]);
        assert_eq!(peer.messages(0)[2]["data"], json!([{"item": ["005930_AL"], "type": ["0B"]}]));
        assert_eq!(peer.messages(0)[3]["data"], json!([{"item": ["005930_AL"], "type": ["0H"]}]));
    }

    #[tokio::test(start_paused = true)]
    async fn desired_changes_are_one_reg_and_one_remove_per_type() {
        let peer = Peer::ok();
        let (stream, mut events, _) = peer.start(fast(), &[samsung(), kospi()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(DesiredFeeds::new());
        until("모두 해지됐다", || peer.controls(0).len() == 5).await;
        let messages = peer.messages(0);
        assert_eq!(messages[2]["data"], json!([{"item": ["005930_AL"], "type": ["0B"]}]));
        assert_eq!(messages[3]["data"], json!([{"item": ["001"], "type": ["0J"]}]));
        assert_eq!(messages[4]["data"], json!([{"item": ["005930_AL"], "type": ["0H"]}]));
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        until("다시 등록됐다", || peer.controls(0).len() == 6).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REMOVE", "REMOVE", "REMOVE", "REG"]);
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_dropped_session_goes_down_then_logs_in_again_with_the_same_token_and_registers_everything() {
        let peer = Peer::ok();
        let (_stream, mut events, transport) = peer.start(fast(), &[samsung(), kospi()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.drop_session(0);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.controls(1), ["LOGIN", "REG"]);
        assert_eq!(peer.messages(0), peer.messages(1));
        assert_eq!(transport.sent().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn silence_closes_the_session() {
        let peer = Peer::ok();
        let timings = Timings { silence: Duration::from_millis(300), ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        for _ in 0..5 {
            tokio::time::advance(Duration::from_millis(100)).await;
            peer.send(1, Message::Text(r#"{"trnm":"PING"}"#.into()));
            tokio::task::yield_now().await;
        }
        assert!(events.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_rejected_login_reissues_the_token_once_and_recovers() {
        let peer = Peer::new(|conn, trnm, _| if (conn, trnm) == (0, "LOGIN") { Reply::Code(3) } else { Reply::Ok });
        let clock = clock();
        let (rest, transport) = rest(&clock);
        holding_unrecorded(&rest, &clock);
        let (_stream, mut events) = peer.start_rest(rest, clock, fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(transport.sent().len(), 1);
        assert_eq!(peer.controls(0), ["LOGIN"]);
        assert_eq!(peer.controls(1), ["LOGIN", "REG"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_login_rejected_again_after_the_one_reissue_halts() {
        let peer = Peer::new(|_, trnm, _| if trnm == "LOGIN" { Reply::Code(3) } else { Reply::Ok });
        let clock = clock();
        let (rest, transport) = rest(&clock);
        holding_unrecorded(&rest, &clock);
        let (_stream, mut events) = peer.start_rest(rest.clone(), clock, fast(), &[samsung()]);
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        tokio::task::yield_now().await;
        assert!(events.try_recv().is_err(), "멈춘 세션은 연결을 끊기 전까지 더 보내지 않는다");
        assert_eq!((transport.sent().len(), peer.logins()), (1, 2));
        assert!(rest.halted().is_none());
        rest.set_access(Access::Closed);
        assert_eq!(next(&mut events).await, StreamEvent::Idle, "연결을 끊으면 멈춤에서 나와 접속하지 않는 상태로 돌아간다");
        assert_eq!(peer.logins(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_reissue_refused_by_the_issue_interval_waits_instead_of_looping() {
        let peer = Peer::new(|_, trnm, _| if trnm == "LOGIN" { Reply::Code(3) } else { Reply::Ok });
        let (_stream, mut events, transport) = peer.start(fast(), &[samsung()]);
        until("첫 LOGIN이 거절됐다", || peer.logins() == 1).await;
        tokio::time::advance(Duration::from_secs(1)).await;
        assert_eq!((transport.sent().len(), peer.logins()), (1, 1));
        assert!(events.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_closed_by_a_renewal_waits_for_the_new_token_and_logs_in_with_it() {
        let peer = Peer::ok();
        let clock = clock();
        let (rest, transport) = rest(&clock);
        holding_unrecorded(&rest, &clock);
        let (_stream, mut events) = peer.start_rest(rest.clone(), clock, fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let revoke = transport.hold(crate::kiwoom::api::Endpoint::REVOKE);
        let renewal = tokio::spawn({
            let rest = rest.clone();
            async move { rest.renew_token().await }
        });
        revoke.arrived().await;
        peer.drop_session(0);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(peer.logins(), 1, "새 토큰을 받기 전에는 LOGIN을 보내지 않는다");
        revoke.release();
        renewal.await.unwrap().unwrap();
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(1)[0]["token"], "tok-1");
        let sent: Vec<_> = transport.sent().iter().map(|sent| sent.api_id).collect();
        assert_eq!(sent, [crate::kiwoom::api::Endpoint::REVOKE, crate::kiwoom::api::Endpoint::ISSUE]);
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_the_handle_ends_the_session() {
        let peer = Peer::ok();
        let (stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        drop(stream);
        assert!(events.recv().await.is_none());
        until("세션이 닫혔다", || peer.frames.lock().unwrap()[0].is_closed()).await;
    }

    #[tokio::test]
    async fn websocket_connector_handshakes_sends_receives_and_closes() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let connector = WebSocketConnector(format!("ws://{}", listener.local_addr().unwrap()));
        let peer = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
            assert_eq!(socket.next().await.unwrap().unwrap(), Message::Text("outgoing".into()));
            socket.send(Message::Ping(vec![1, 2].into())).await.unwrap();
            assert_eq!(socket.next().await.unwrap().unwrap(), Message::Pong(vec![1, 2].into()));
            socket.send(Message::Text("incoming".into())).await.unwrap();
            assert!(matches!(socket.next().await.unwrap().unwrap(), Message::Close(_)));
        });
        let mut socket = timeout(Duration::from_secs(3), connector.connect()).await.unwrap().unwrap();
        socket.send(Message::Text("outgoing".into())).await.unwrap();
        assert!(matches!(socket.next().await.unwrap().unwrap(), Message::Ping(_)));
        socket.flush().await.unwrap();
        assert_eq!(socket.next().await.unwrap().unwrap(), Message::Text("incoming".into()));
        socket.close().await.unwrap();
        timeout(Duration::from_secs(3), peer).await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn a_wss_handshake_fails_without_a_crypto_provider_panic() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let connector = WebSocketConnector(format!("wss://{}", listener.local_addr().unwrap()));
        let peer = tokio::spawn(async move {
            let (mut tcp, _) = listener.accept().await.unwrap();
            tokio::io::AsyncWriteExt::write_all(&mut tcp, b"HTTP/1.1 400 Bad Request\r\n\r\n").await.unwrap();
        });
        assert!(timeout(Duration::from_secs(3), connector.connect()).await.unwrap().is_err());
        peer.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_control_answered_too_late_drops_the_connection_instead_of_resending_on_it() {
        let peer = Peer::new(|conn, trnm, _| if (conn, trnm) == (0, "REG") { Reply::Silent } else { Reply::Ok });
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.controls(0), ["LOGIN", "REG"]);
        assert_eq!(peer.controls(1), ["LOGIN", "REG"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_registration_refused_for_capacity_rebuilds_once_then_halts_only_the_stream() {
        for code in [105115, 105118] {
            let peer = Peer::new(move |_, trnm, _| if trnm == "REG" { Reply::Code(code) } else { Reply::Ok });
            let clock = clock();
            let (rest, transport) = rest(&clock);
            start_capturing_logs_of_this_thread();
            let (_stream, mut events) = peer.start_rest(rest.clone(), clock, fast(), &[samsung()]);
            assert_eq!(next(&mut events).await, StreamEvent::Halted, "{code}");
            assert_eq!(peer.logins(), 2);
            assert_eq!(transport.sent().len(), 1);
            assert!(rest.halted().is_none());
            let logs = logs_captured_on_this_thread();
            let line = logs.lines().find(|line| line.contains("다시 구성한 세션에서도 제어가 실패했습니다")).unwrap_or_else(|| panic!("{logs}"));
            assert!(line.contains("ERROR") && line.contains(&format!("return_code: Some({code})")) && line.contains("budget=Rebuilt"), "{line}");
            assert!(!logs.contains("tok-1"));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_rate_limited_registration_waits_before_it_is_sent_again_on_the_same_connection() {
        let peer = Peer::new(|_, trnm, nth| if (trnm, nth) == ("REG", 1) { Reply::Code(105110) } else { Reply::Ok });
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let regs = peer.sent_at(0, "REG");
        assert_eq!(regs.len(), 2);
        assert_eq!(regs[1] - regs[0], fast().rate_limit_pause);
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_gateway_error_on_the_handshake_for_forty_minutes_backs_off_to_two_minutes_and_logs_a_line_every_five() {
        let down = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let gateway = down.clone();
        let peer = Peer::new(move |_, trnm, _| if trnm == "CONNECT" && gateway.load(Ordering::SeqCst) { Reply::Gateway(502) } else { Reply::Ok });
        start_capturing_logs_of_this_thread();
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        tokio::time::sleep(Duration::from_secs(40 * 60)).await;
        let attempts = peer.attempts.load(Ordering::SeqCst);
        let logs = logs_captured_on_this_thread();
        let warns = logs.lines().filter(|line| line.contains("WARN")).count();
        assert_eq!(attempts, 22, "0초, 30초 뒤, 1분 뒤, 그 뒤로 2분마다\n{logs}");
        assert!(attempts <= 25 && warns <= 9, "시도 {attempts}번, WARN {warns}줄\n{logs}");
        assert_eq!(logs.lines().filter(|line| line.contains("INFO") && line.contains("키움 WebSocket 상태")).count(), 1 + 2 * warns, "첫 시도와 로그를 남긴 실패의 상태 줄만 INFO로 남긴다\n{logs}");
        assert!(logs.contains("unlogged="), "{logs}");

        down.store(false, Ordering::SeqCst);
        let waited_from = Instant::now();
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert!(waited_from.elapsed() <= OUTAGE_BACKOFF[2]);
        assert!(logs_captured_on_this_thread().contains("키움 WebSocket에 다시 연결했습니다"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_connection_keeps_the_short_backoff() {
        let peer = Peer::new(|conn, trnm, _| if trnm == "CONNECT" && conn < 3 { Reply::Refuse } else { Reply::Ok });
        let timings = Timings { backoff: [Duration::from_millis(100), Duration::from_millis(300), Duration::from_millis(700), Duration::from_millis(700), Duration::from_millis(700)], ..fast() };
        let started = Instant::now();
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(started.elapsed(), Duration::from_millis(100 + 300 + 700), "상류 장애가 아닌 연결 실패는 기존 간격을 쓴다");
    }

    #[tokio::test(start_paused = true)]
    async fn sessions_that_drop_right_after_turning_live_back_off_further_each_time() {
        let peer = Peer::ok();
        let timings = Timings { backoff: [Duration::from_millis(100), Duration::from_millis(300), Duration::from_millis(700), Duration::from_millis(700), Duration::from_millis(700)], ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let mut waits = Vec::new();
        for conn in 0..3 {
            peer.drop_session(conn);
            assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
            let at = Instant::now();
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            waits.push(at.elapsed());
        }
        assert_eq!(waits, [Duration::from_millis(100), Duration::from_millis(300), Duration::from_millis(700)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_that_stayed_live_long_enough_starts_the_backoff_over() {
        let peer = Peer::ok();
        let timings = Timings { backoff: [Duration::from_millis(100), Duration::from_millis(700), Duration::from_millis(700), Duration::from_millis(700), Duration::from_millis(700)], live_resets_backoff_after: Duration::from_millis(400), ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.drop_session(0);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        tokio::time::advance(timings.live_resets_backoff_after).await;
        peer.drop_session(1);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        let at = Instant::now();
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(at.elapsed(), Duration::from_millis(100));
    }

    #[tokio::test(start_paused = true)]
    async fn a_stable_session_gets_its_control_rebuild_back() {
        let peer = Peer::new(|conn, trnm, nth| match (conn, trnm, nth) {
            (0, "REG", _) | (1 | 2, "REG", 2) => Reply::Code(105118),
            _ => Reply::Ok,
        });
        let timings = Timings { control: Duration::from_millis(200), live_resets_backoff_after: Duration::from_millis(300), ..fast() };
        let (stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        tokio::time::advance(timings.live_resets_backoff_after).await;
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung()].into()));
        until("REMOVE가 받아들여졌다", || peer.controls(2).contains(&"REMOVE".to_owned())).await;
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        assert_eq!(peer.logins(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn registrations_that_time_out_twice_within_a_minute_reconnect_instead_of_halting() {
        let peer = Peer::new(|_, trnm, nth| if (trnm, nth) == ("REG", 2) { Reply::Silent } else { Reply::Ok });
        let timings = Timings { control: Duration::from_millis(200), ..fast() };
        let (stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung()].into()));
        until("REMOVE가 받아들여졌다", || peer.controls(1).contains(&"REMOVE".to_owned())).await;
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.logins(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_first_registration_that_never_answers_keeps_backing_off_up_to_ten_seconds() {
        let peer = Peer::new(|_, trnm, _| if trnm == "REG" { Reply::Silent } else { Reply::Ok });
        let timings = Timings { control: Duration::from_millis(500), backoff: Timings::default().backoff, ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        let gave_up_at = Instant::now() + Duration::from_secs(60);
        while peer.logins() < 7 && Instant::now() < gave_up_at {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(peer.logins(), 7, "무응답 REG가 이어져도 멈추지 않고 다시 접속한다");
        let logins: Vec<Instant> = (0..7).map(|conn| peer.sent_at(conn, "LOGIN")[0]).collect();
        let waits: Vec<Duration> = logins.windows(2).map(|pair| pair[1] - pair[0] - timings.control).collect();
        assert_eq!(waits, [1, 2, 4, 8, 10, 10].map(Duration::from_secs));
        while let Ok(event) = events.try_recv() {
            assert_ne!(event, StreamEvent::Halted);
        }
    }

    fn stock(code: u32) -> Symbol {
        Symbol::Stock(StockCode::parse(&format!("{code:06}")).unwrap())
    }

    fn items_in(message: &Value) -> usize {
        message["data"].as_array().unwrap().iter().map(|entry| entry["item"].as_array().unwrap().len()).sum()
    }

    fn drained(events: &mut mpsc::Receiver<StreamEvent>) -> Vec<StreamEvent> {
        std::iter::from_fn(|| events.try_recv().ok()).filter(|event| !matches!(event, StreamEvent::Tick { .. })).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn a_reply_behind_streaming_ticks_is_waited_for_while_frames_keep_coming() {
        let peer = Peer::new(|_, trnm, nth| if (trnm, nth) == ("REG", 2) { Reply::TicksThenOk { ticks: 4, every: Duration::from_millis(400) } } else { Reply::Ok });
        let (stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(drained(&mut events), []);
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"]);
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_reply_that_never_comes_times_out_at_the_cap_even_while_ticks_keep_coming() {
        let peer = Peer::new(|conn, trnm, nth| if (conn, trnm, nth) == (0, "REG", 2) { Reply::TicksThenOk { ticks: 100, every: Duration::from_millis(400) } } else { Reply::Ok });
        let (stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        let sent = Instant::now();
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(matches!(drained(&mut events).as_slice(), [StreamEvent::Down { .. }, StreamEvent::Live { .. }]));
        let down_after = peer.sent_at(1, "LOGIN")[0] - sent - fast().backoff[0];
        assert!(down_after >= fast().control_cap && down_after < fast().control_cap + fast().control, "{down_after:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_reply_already_received_when_the_deadline_passes_is_read_before_timing_out() {
        let peer = Peer::new(|_, trnm, nth| if (trnm, nth) == ("REG", 2) { Reply::FloodThenOk { ticks: EVENT_BUFFER + 10 } } else { Reply::Ok });
        let (stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        tokio::time::sleep(fast().control_cap * 2).await;
        for _ in 0..EVENT_BUFFER + 10 {
            assert!(matches!(next(&mut events).await, StreamEvent::Tick { .. }));
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(drained(&mut events), []);
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"]);
        assert_eq!(peer.logins(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_large_registration_goes_out_in_batches_of_fifty_spaced_apart() {
        let peer = Peer::ok();
        let symbols: Vec<Symbol> = (0..60).map(|n| stock(100_000 + n)).collect();
        let timings = Timings { reg_spacing: Timings::default().reg_spacing, ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &symbols);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        tokio::time::sleep(Duration::from_secs(1)).await;
        let regs: Vec<Value> = peer.messages(0).into_iter().filter(|m| m["trnm"] == "REG").collect();
        assert_eq!(regs.iter().map(items_in).collect::<Vec<_>>(), [50, 50, 20]);
        let at = peer.sent_at(0, "REG");
        assert_eq!([at[1] - at[0], at[2] - at[1]], [timings.reg_spacing; 2]);
        assert_eq!(drained(&mut events), []);
    }

    #[tokio::test(start_paused = true)]
    async fn changes_around_the_opening_bell_are_sent_together() {
        for ((h, m, s), regs) in [((8, 59, 50), 2), ((9, 30, 0), 3)] {
            let peer = Peer::ok();
            let clock = Clock::fake(market_time::kst(KstDate::new(2026, 11, 9).unwrap(), h, m, s));
            let (rest, _) = rest(&clock);
            let (stream, mut events) = peer.start_rest(rest, clock, fast(), &[samsung()]);
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            stream.set_desired(trades_only([samsung(), kospi()].into()));
            tokio::time::sleep(Duration::from_millis(300)).await;
            stream.set_desired(trades_only([samsung(), kospi(), stock(660)].into()));
            tokio::time::sleep(Duration::from_secs(2)).await;
            assert_eq!(peer.controls(0).iter().filter(|c| *c == "REG").count(), regs, "{h}:{m}:{s}");
            assert_eq!(items_in(peer.messages(0).last().unwrap()), if regs == 2 { 3 } else { 2 }, "{h}:{m}:{s}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_halted_stream_reconnects_when_asked_without_waiting_for_the_automatic_retry() {
        let peer = Peer::new(|_, trnm, _| if trnm == "REG" { Reply::Code(105118) } else { Reply::Ok });
        let (stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        assert_eq!(peer.logins(), 2);
        let asked = Instant::now();
        stream.restart();
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        assert_eq!(peer.logins(), 4, "다시 구성 예산도 처음으로 돌아간다");
        assert!(asked.elapsed() < fast().halt_retry_after);
    }

    #[tokio::test(start_paused = true)]
    async fn a_restart_asked_while_running_does_not_restart_a_later_halt() {
        let peer = Peer::new(|conn, trnm, nth| if trnm == "REG" && (conn, nth) != (0, 1) { Reply::Code(105118) } else { Reply::Ok });
        let timings = Timings { halt_retry_after: Duration::from_secs(60), ..fast() };
        let (stream, mut events, _) = peer.start(timings, &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.restart();
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        let logins = peer.logins();
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert_eq!(peer.logins(), logins);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_halted_by_rejections_retries_by_itself_three_times_a_day() {
        let peer = Peer::new(|_, trnm, _| if trnm == "REG" { Reply::Code(105118) } else { Reply::Ok });
        let timings = Timings { halt_retry_after: Duration::from_secs(60), ..fast() };
        let (_stream, mut events, _) = peer.start(timings, &[samsung()]);
        let mut halts = Vec::new();
        for _ in 0..4 {
            assert_eq!(next(&mut events).await, StreamEvent::Halted);
            halts.push(Instant::now());
        }
        assert!(halts.windows(2).all(|pair| pair[1] - pair[0] >= timings.halt_retry_after && pair[1] - pair[0] < timings.halt_retry_after + Duration::from_secs(1)));
        assert_eq!(peer.logins(), 8);
        tokio::time::sleep(Duration::from_secs(3600)).await;
        assert_eq!(peer.logins(), 8, "하루 3번을 넘기면 스스로 다시 연결하지 않는다");
        assert!(events.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_halted_by_authentication_does_not_retry_by_itself() {
        let peer = Peer::new(|_, trnm, _| if trnm == "LOGIN" { Reply::Code(3) } else { Reply::Ok });
        let clock = clock();
        let (rest, _) = rest(&clock);
        holding_unrecorded(&rest, &clock);
        let timings = Timings { halt_retry_after: Duration::from_secs(60), ..fast() };
        let (_stream, mut events) = peer.start_rest(rest, clock, timings, &[samsung()]);
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        let logins = peer.logins();
        tokio::time::sleep(Duration::from_secs(600)).await;
        assert_eq!(peer.logins(), logins);
    }

    #[tokio::test(start_paused = true)]
    async fn full_limit_removes_before_registering() {
        let peer = Peer::ok();
        let stock = |n: u32| Symbol::Stock(StockCode::parse(&format!("{n:06}")).unwrap());
        let both = |range: std::ops::RangeInclusive<u32>| -> DesiredFeeds { range.map(|n| (stock(n), [StreamKind::Trades, StreamKind::Book(Venue::Combined)].into())).collect() };
        let (stream, mut events) = peer.start_feeds(both(1..=200));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        until("처음 600개가 모두 등록됐다", || peer.controls(0).len() == 13).await;
        assert_eq!(peer.messages(0)[1..].iter().map(items_in).collect::<Vec<_>>(), [50; 12]);
        stream.set_desired(both(2..=201));
        until("바꾼 종목이 등록됐다", || peer.controls(0).len() == 17).await;
        assert_eq!(peer.controls(0)[13..], ["REMOVE", "REMOVE", "REMOVE", "REG"]);
        assert_eq!(peer.messages(0)[13]["data"], json!([{"item": ["000001_AL"], "type": ["0B"]}]));
        assert_eq!(peer.messages(0)[14]["data"], json!([{"item": ["000001_AL"], "type": ["0D"]}]));
        assert_eq!(peer.messages(0)[15]["data"], json!([{"item": ["000001_AL"], "type": ["0H"]}]));
        assert_eq!(peer.messages(0)[16]["data"], json!([{"item": ["000201_AL"], "type": ["0B"]}, {"item": ["000201_AL"], "type": ["0D"]}, {"item": ["000201_AL"], "type": ["0H"]}]));
        assert!(events.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn reg_adds_only_the_new_type_for_a_symbol() {
        let peer = Peer::ok();
        let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade]), (kospi(), &[RealType::Index])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book]), (kospi(), &[RealType::Index])]));
        until("0D가 등록됐다", || peer.controls(0).len() == 3).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"]);
        assert_eq!(peer.messages(0)[2], json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": ["005930_AL"], "type": ["0D"]}]}));
    }

    #[tokio::test(start_paused = true)]
    async fn remove_drops_only_the_removed_type() {
        let peer = Peer::ok();
        let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade, RealType::Book, RealType::Broker])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Broker])]));
        until("0D가 해지됐다", || peer.controls(0).len() == 3).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REMOVE"]);
        assert_eq!(peer.messages(0)[2], json!({"trnm": "REMOVE", "grp_no": "1", "data": [{"item": ["005930_AL"], "type": ["0D"]}]}));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade])]));
        until("0F가 해지됐다", || peer.controls(0).len() == 4).await;
        assert_eq!(peer.messages(0)[3]["data"], json!([{"item": ["005930_AL"], "type": ["0F"]}]));
    }

    #[tokio::test(start_paused = true)]
    async fn a_venue_book_registers_its_own_code_while_trades_stay_on_the_combined_code() {
        let peer = Peer::ok();
        let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::BookKrx, RealType::AfterHours])]));
        until("거래소 0D가 등록됐다", || peer.controls(0).len() == 3).await;
        assert_eq!(peer.messages(0)[2]["data"], json!([{"item": ["005930_AL"], "type": ["0E"]}, {"item": ["005930"], "type": ["0D"]}]));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::BookKrx, RealType::BookNxt, RealType::AfterHours])]));
        until("NXT 0D가 더해졌다", || peer.controls(0).len() == 4).await;
        assert_eq!(peer.messages(0)[3]["data"], json!([{"item": ["005930_NX"], "type": ["0D"]}]));
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::BookNxt, RealType::AfterHours])]));
        until("KRX 0D만 해지됐다", || peer.controls(0).len() == 5).await;
        assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG", "REG", "REMOVE"]);
        assert_eq!(peer.messages(0)[4], json!({"trnm": "REMOVE", "grp_no": "1", "data": [{"item": ["005930"], "type": ["0D"]}]}));
    }

    #[tokio::test(start_paused = true)]
    async fn reconnect_registers_the_venue_books_again() {
        let peer = Peer::ok();
        let (_stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade, RealType::BookKrx, RealType::BookNxt])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(0)[1]["data"], json!([
            {"item": ["005930_AL"], "type": ["0B"]},
            {"item": ["005930"], "type": ["0D"]},
            {"item": ["005930_NX"], "type": ["0D"]},
            {"item": ["005930_AL"], "type": ["0H"]},
        ]));
        peer.drop_session(0);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(0), peer.messages(1));
    }

    #[tokio::test(start_paused = true)]
    async fn book_frames_of_each_code_become_events_with_their_venue() {
        let peer = Peer::ok();
        let (_stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade, RealType::Book, RealType::BookKrx, RealType::BookNxt])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.real(0, vec![book_frame("005930_AL"), book_frame("005930"), book_frame("005930_NX")]);
        let mut venues = Vec::new();
        for _ in 0..3 {
            let StreamEvent::Book { book, .. } = next(&mut events).await else { panic!("호가가 아니다") };
            venues.push((book.symbol, book.venue));
        }
        assert_eq!(venues, [(samsung(), Venue::Combined), (samsung(), Venue::Krx), (samsung(), Venue::Nxt)]);
    }

    #[test]
    fn kinds_a_symbol_cannot_receive_are_dropped_before_the_session_sees_them() {
        let (stream, desired) = KiwoomStream::detached();
        stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Index]), (kospi(), &[RealType::Book, RealType::Index]), (Symbol::Index(IndexCode::KOSDAQ), &[RealType::Broker]), (Symbol::Stock(StockCode::parse("000660").unwrap()), &[])]));
        assert_eq!(*desired.borrow(), feeds(&[(samsung(), &[RealType::Trade]), (kospi(), &[RealType::Index])]));
    }

    #[tokio::test(start_paused = true)]
    async fn reconnect_registers_every_type_again() {
        let peer = Peer::ok();
        let all = [RealType::Trade, RealType::Book, RealType::Program, RealType::Broker];
        let (_stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &all), (kospi(), &[RealType::Index])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(0)[1]["data"], json!([
            {"item": ["005930_AL"], "type": ["0B"]},
            {"item": ["001"], "type": ["0J"]},
            {"item": ["005930_AL"], "type": ["0D"]},
            {"item": ["005930_AL"], "type": ["0w"]},
            {"item": ["005930_AL"], "type": ["0F"]},
            {"item": ["005930_AL"], "type": ["0H"]},
        ]));
        peer.drop_session(0);
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.messages(0), peer.messages(1));
    }

    #[tokio::test(start_paused = true)]
    async fn book_program_and_broker_frames_become_events_with_the_receive_time() {
        let peer = Peer::ok();
        let (_stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade, RealType::Book, RealType::Program, RealType::Broker])]));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let program = json!({"type": "0w", "item": "005930_AL", "values": {"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"}});
        let broker = json!({"type": "0F", "item": "005930_AL", "values": {"141": "미래에셋", "146": "001", "161": "5000", "166": "-30", "151": "키움", "156": "002", "171": "4000", "176": "10"}});
        peer.real(0, vec![book_frame("005930_AL"), program, broker]);
        let received_at = clock().now();
        let StreamEvent::Book { book, received_at: at } = next(&mut events).await else { panic!("호가가 아니다") };
        assert_eq!((book.symbol, book.hhmmss, at), (samsung(), TimeOfDay::hms(9, 30, 1).unwrap(), received_at));
        let StreamEvent::Program { row, .. } = next(&mut events).await else { panic!("프로그램이 아니다") };
        assert_eq!((row.hhmmss, row.net_buy_qty_change), (TimeOfDay::hms(9, 30, 2).unwrap(), -5));
        let StreamEvent::Broker { snapshot, received_at: at } = next(&mut events).await else { panic!("거래원이 아니다") };
        assert_eq!((snapshot.sells[0].member_name.as_str(), snapshot.buys[0].change_qty, at), ("미래에셋", 10, received_at));
    }

    #[tokio::test(start_paused = true)]
    async fn trade_tick_carries_strength_when_present() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        let mut with = trade("093001", 71_200, 15, 100, "KRX");
        with["values"]["228"] = json!("112.34");
        peer.real(0, vec![with, trade("093002", 71_200, 15, 115, "KRX")]);
        assert_eq!(tick(next(&mut events).await).strength_centi, Some(11_234));
        assert_eq!(tick(next(&mut events).await).strength_centi, None);
        let mut unreadable = trade("093003", 71_200, 5, 120, "KRX");
        unreadable["values"]["228"] = json!("n/a");
        peer.real(0, vec![unreadable]);
        assert_eq!(tick(next(&mut events).await).strength_centi, None);
    }

    #[tokio::test(start_paused = true)]
    async fn dropped_sessions_and_failed_connections_never_spend_the_control_rebuild() {
        let peer = Peer::new(|conn, trnm, _| match (conn, trnm) {
            (0 | 1, "CONNECT") => Reply::Refuse,
            (2..=4, "REG") => Reply::OkThenBye,
            (_, "REG") => Reply::Code(105118),
            _ => Reply::Ok,
        });
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        for _ in 2..=4 {
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        }
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        assert_eq!(peer.logins(), 5);
    }

    #[tokio::test(start_paused = true)]
    async fn down_delivery_delay_does_not_reset_the_control_budget() {
        let peer = Peer::new(|conn, trnm, nth| match (conn, trnm, nth) {
            (0, "REG", _) | (1, "REG", 2) => Reply::Code(105118),
            (1, "REG", 1) => Reply::OkThenFlood,
            _ => Reply::Ok,
        });
        let (stream, desired) = KiwoomStream::detached();
        let (events_tx, mut events) = mpsc::channel(EVENT_BUFFER);
        let clock = clock();
        let (rest, _) = rest(&clock);
        let access = rest.watch_access();
        let session = Session { connector: Box::new(peer.clone()), rest, clock, timings: Timings { reg_spacing: Duration::ZERO, ..Timings::default() }, desired, access, events: events_tx, account: stream.account_feed(), account_wanted: stream.account_feed().wanted.subscribe(), account_registered: false, account_refused: None, registers_vi: false, budget: TokenBudget::Fresh, rebuild: ControlBudget::Fresh, dropped: Dropped::default(), restart: Restart::new().1, auto_retries: AutoRetries::default(), handshake_down: false, connect_failures: RepeatedFailures::new() };
        let sender = session.events.clone();
        stream.set_desired(trades_only([samsung()].into()));
        tokio::spawn(session.run());
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        assert_eq!(peer.logins(), 2);
        until("4096 real ticks fill the production event queue", || sender.capacity() == 0).await;
        stream.set_desired(trades_only([samsung(), kospi()].into()));
        until("second capacity rejection", || peer.controls(1).len() == 3).await;
        tokio::task::yield_now().await;
        assert_eq!(sender.capacity(), 0);
        tokio::time::advance(Duration::from_secs(61)).await;
        for _ in 0..EVENT_BUFFER { assert!(matches!(events.recv().await.unwrap(), StreamEvent::Tick { .. })); }
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert_eq!(next(&mut events).await, StreamEvent::Halted);
        assert_eq!(peer.logins(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn transport_errors_reconnect_and_reset_index_cumulative_volume() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[kospi()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.real(0, vec![index(505_969, 1000)]);
        assert_eq!(tick(next(&mut events).await).qty, Volume(0));
        peer.frames.lock().unwrap()[0].unbounded_send(Err(WsError::ConnectionClosed)).unwrap();
        assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.real(1, vec![index(506_010, 1250)]);
        assert_eq!(tick(next(&mut events).await).qty, Volume(0));
    }

    #[tokio::test(start_paused = true)]
    async fn malformed_frames_and_stale_acks_do_not_interrupt_the_live_session() {
        let peer = Peer::ok();
        let (_stream, mut events, _) = peer.start(fast(), &[samsung()]);
        assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
        peer.send(0, Message::Text("invalid json".into()));
        peer.send(0, Message::Text(r#"{"trnm":"REG","return_code":105118}"#.into()));
        peer.real(0, vec![json!({"type":"0B", "item":"005930_AL", "values":{"20":"x"}}), trade("093001", 71_200, 15, 100, "KRX")]);
        assert_eq!(tick(next(&mut events).await).price.centi(), 7_120_000);
        assert_eq!(peer.logins(), 1);
    }

    mod trading_account {
        use super::*;
        use kiwoom_core::secret::Secret;

        const SYNTHETIC_ACCOUNT: &str = "5550123401";

        fn account_entry() -> Value {
            json!([{"item": [""], "type": ["00", "04"]}])
        }

        fn fill(account: &str) -> Value {
            json!({"type": "00", "item": "", "values": {"9201": account, "9203": "0000001", "913": "접수"}})
        }

        #[tokio::test(start_paused = true)]
        async fn account_realtime_registers_on_the_market_session() {
            let peer = Peer::ok();
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            assert_eq!(peer.controls(0), ["LOGIN", "REG"], "스위치가 꺼져 있으면 00·04를 등록하지 않는다");
            let account = stream.account_feed();
            account.set_wanted(true);
            until("00·04가 같은 세션에 등록됐다", || peer.controls(0).len() == 3).await;
            assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"]);
            assert_eq!(peer.messages(0)[2], json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": account_entry()}));
            assert_eq!(peer.logins(), 1, "시세와 같은 세션이다");
            account.set_wanted(false);
            until("스위치를 끄자 00·04가 해지됐다", || peer.controls(0).len() == 4).await;
            assert_eq!(peer.messages(0)[3], json!({"trnm": "REMOVE", "grp_no": "1", "data": account_entry()}));
            stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book])]));
            until("시세 등록은 계좌와 따로 움직인다", || peer.controls(0).len() == 5).await;
            assert_eq!(peer.messages(0)[4]["data"], json!([{"item": ["005930_AL"], "type": ["0D"]}]));
        }

        #[tokio::test(start_paused = true)]
        async fn account_registration_comes_after_the_market_registration_and_returns_after_a_reconnect() {
            let peer = Peer::ok();
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            stream.account_feed().set_wanted(true);
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            until("처음 연결의 계좌 등록", || peer.controls(0).len() == 3).await;
            assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"]);
            peer.drop_session(0);
            assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            assert_eq!(peer.controls(1), ["LOGIN", "REG", "REG"]);
            assert_eq!(peer.messages(1)[2]["data"], account_entry());
        }

        #[tokio::test(start_paused = true)]
        async fn a_rejected_account_registration_leaves_the_market_session_alone() {
            let peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 2 { Reply::Code(105118) } else { Reply::Ok });
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            stream.account_feed().set_wanted(true);
            until("계좌 REG가 보내졌다", || peer.controls(0).len() >= 3).await;
            tokio::task::yield_now().await;
            assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"], "거절된 계좌 REG는 이 연결에서 다시 보내지 않는다");
            tokio::time::sleep(Duration::from_secs(2)).await;
            assert_eq!(peer.logins(), 1, "시세 세션은 다시 연결하지 않는다");
            stream.set_desired(feeds(&[(samsung(), &[RealType::Trade, RealType::Book])]));
            until("시세 등록은 계속 된다", || peer.controls(0).len() == 4).await;
            assert_eq!(peer.messages(0)[3]["data"], json!([{"item": ["005930_AL"], "type": ["0D"]}]));
            assert_eq!(peer.logins(), 1);
        }

        #[tokio::test(start_paused = true)]
        async fn switching_off_while_a_rejected_account_registration_waits_to_be_resent_sends_no_registration() {
            let peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 2 { Reply::Code(105110) } else { Reply::Ok });
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            let account = stream.account_feed();
            account.set_wanted(true);
            until("계좌 REG가 거절됐다", || peer.controls(0).len() >= 3).await;
            account.set_wanted(false);
            tokio::time::sleep(Duration::from_secs(2)).await;
            assert_eq!(peer.controls(0), ["LOGIN", "REG", "REG"], "끈 뒤에는 00·04 REG를 다시 보내지 않는다");
            assert_eq!(peer.logins(), 1);
        }

        #[tokio::test(start_paused = true)]
        async fn a_rejected_account_removal_reconnects_so_the_new_session_drops_the_registration() {
            let peer = Peer::new(|conn, trnm, _| if conn == 0 && trnm == "REMOVE" { Reply::Code(105118) } else { Reply::Ok });
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            let account = stream.account_feed();
            account.set_wanted(true);
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            until("계좌 REG", || peer.controls(0).len() == 3).await;
            account.set_wanted(false);
            assert!(matches!(next(&mut events).await, StreamEvent::Down { .. }));
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            assert_eq!(peer.controls(1), ["LOGIN", "REG"], "다시 연결한 세션은 00·04를 등록하지 않는다");
        }

        #[tokio::test(start_paused = true)]
        async fn account_events_reach_the_feed_and_never_the_market_events() {
            let peer = Peer::ok();
            let (stream, mut events) = peer.start_feeds(feeds(&[(samsung(), &[RealType::Trade])]));
            let mut received = stream.account_feed().subscribe();
            assert!(matches!(next(&mut events).await, StreamEvent::Live { .. }));
            peer.real(0, vec![fill(SYNTHETIC_ACCOUNT), trade("093001", 71_200, 15, 100, "KRX")]);
            assert_eq!(tick(next(&mut events).await).price.centi(), 7_120_000);
            let event = received.recv().await.unwrap();
            assert_eq!(event, AccountEvent { kind: AccountKind::OrderFill, account: Secret::new(SYNTHETIC_ACCOUNT.into()), fill: None });
            assert!(!format!("{event:?}").contains(SYNTHETIC_ACCOUNT), "Debug 출력에 계좌번호가 없다");

            peer.real(0, vec![json!({"type": "00", "item": "", "values": {"9201": SYNTHETIC_ACCOUNT, "9203": "0000002", "913": "체결", "915": "3", "911": "8"}})]);
            let filled = received.recv().await.unwrap();
            assert_eq!(filled, AccountEvent { kind: AccountKind::OrderFill, account: Secret::new(SYNTHETIC_ACCOUNT.into()), fill: Some(AccountFill { order_no: Some("0000002".into()), quantity: Some(3), cumulative_quantity: Some(8) }) });
        }
    }
}
