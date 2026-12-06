use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{Command, Engine, EngineEvent, HttpCall, HttpResult, Input, KeyView, Output, Policy, PoolView};
use futures::future::BoxFuture;
use futures::{SinkExt, StreamExt};
use kiwoom_core::api_id::Endpoint as CoreEndpoint;
use kiwoom_core::error::{Category, CodeKey, Failure, judge};
use kiwoom_core::transport::{Stage, TransportError};
use kiwoom_core::wire::{TokenResponse, parse_kst_datetime};
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::clock::Clock;
use crate::config::Secret;
use crate::kiwoom::api::Endpoint;
use crate::kiwoom::transport::{HttpRequest, HttpResponse, Transport};

pub type KeyId = BrokerKeyFingerprint;

pub const LEASE_WAIT: Duration = Duration::from_secs(30);
const IDLE_BEFORE_EXPIRY_MS: i64 = 7 * 60_000;
const IDLE_WITHOUT_EXPIRY_MS: i64 = 24 * 3_600_000;
const EVENT_BACKLOG: usize = 256;
const ENGINE_RETRY_MS: i64 = 5_000;

pub trait HttpIo: Send + Sync + 'static {
    fn call(&self, call: HttpCall) -> BoxFuture<'static, HttpResult>;
}

pub struct SocketPipe {
    pub outgoing: mpsc::UnboundedSender<String>,
    pub incoming: mpsc::UnboundedReceiver<String>,
}

pub trait SocketIo: Send + Sync + 'static {
    fn connect(&self, key: KeyId) -> BoxFuture<'static, Option<SocketPipe>>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseAnswer {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseError {
    TimedOut,
    HostGone,
    Transport(TransportError),
}

type LeaseReply = Result<LeaseAnswer, TransportError>;

enum Msg {
    Command(Command),
    Http { id: u64, result: HttpResult },
    Opened { key: KeyId, serial: u64, outgoing: mpsc::UnboundedSender<String> },
    Frame { key: KeyId, serial: u64, text: String },
    Closed { key: KeyId, serial: u64 },
    Lease { key: BrokerKey, reply: oneshot::Sender<LeaseReply> },
    Rejected { token: SecretText, ip: bool },
}

#[derive(Clone)]
pub struct EngineHandle {
    inbox: mpsc::UnboundedSender<Msg>,
    events: broadcast::Sender<EngineEvent>,
}

impl EngineHandle {
    pub fn command(&self, command: Command) {
        let _ = self.inbox.send(Msg::Command(command));
    }

    pub fn subscribe(&self) -> broadcast::Receiver<EngineEvent> {
        self.events.subscribe()
    }

    pub fn token_rejected(&self, token: &str, ip: bool) {
        let _ = self.inbox.send(Msg::Rejected { token: SecretText::new(token.to_owned()), ip });
    }

    pub async fn lease(&self, key: BrokerKey, wait: Duration) -> Result<LeaseAnswer, LeaseError> {
        let (reply, answer) = oneshot::channel();
        self.inbox.send(Msg::Lease { key, reply }).map_err(|_| LeaseError::HostGone)?;
        match tokio::time::timeout(wait, answer).await {
            Ok(Ok(Ok(answer))) => Ok(answer),
            Ok(Ok(Err(error))) => Err(LeaseError::Transport(error)),
            Ok(Err(_)) => Err(LeaseError::HostGone),
            Err(_) => Err(LeaseError::TimedOut),
        }
    }
}

pub struct EngineHost {
    pub handle: EngineHandle,
    pub task: JoinHandle<()>,
}

impl EngineHost {
    pub fn spawn(clock: Clock, http: Arc<dyn HttpIo>, sockets: Option<Arc<dyn SocketIo>>) -> EngineHost {
        let (inbox, receiver) = mpsc::unbounded_channel();
        let (events, _) = broadcast::channel(EVENT_BACKLOG);
        let handle = EngineHandle { inbox: inbox.clone(), events: events.clone() };
        let actor = Actor {
            engine: Engine::with_policy(clock.now_ms(), Policy { retry_ms: ENGINE_RETRY_MS, retry_token: false, learn_account: false }),
            clock,
            http,
            sockets,
            weak: inbox.downgrade(),
            events,
            leases: HashMap::new(),
            token_calls: HashMap::new(),
            live: HashMap::new(),
            next_serial: 1,
            pool_halted: false,
        };
        drop(inbox);
        let task = tokio::spawn(actor.run(receiver));
        EngineHost { handle, task }
    }
}

struct Issued {
    serial: u64,
    token: SecretText,
    expires_ms: Option<i64>,
    answer: LeaseAnswer,
}

#[derive(Default)]
struct Lease {
    view: Option<KeyView>,
    issued: Option<Issued>,
    handed: Option<u64>,
    handed_token: Option<SecretText>,
    issues: u64,
    failed: bool,
    last_answer: Option<LeaseAnswer>,
    waiters: Vec<oneshot::Sender<LeaseReply>>,
    idle_at_ms: Option<i64>,
}

struct Live {
    serial: u64,
    outgoing: Option<mpsc::UnboundedSender<String>>,
    reader: JoinHandle<()>,
}

struct Actor {
    engine: Engine,
    clock: Clock,
    http: Arc<dyn HttpIo>,
    sockets: Option<Arc<dyn SocketIo>>,
    weak: mpsc::WeakUnboundedSender<Msg>,
    events: broadcast::Sender<EngineEvent>,
    leases: HashMap<KeyId, Lease>,
    token_calls: HashMap<u64, KeyId>,
    live: HashMap<KeyId, Live>,
    next_serial: u64,
    pool_halted: bool,
}

impl Actor {
    async fn run(mut self, mut inbox: mpsc::UnboundedReceiver<Msg>) {
        loop {
            let wake = self.next_wake_ms();
            let sleep = match wake {
                Some(at_ms) => Duration::from_millis((at_ms - self.clock.now_ms()).max(1) as u64),
                None => Duration::from_secs(3_600),
            };
            tokio::select! {
                message = inbox.recv() => match message {
                    Some(message) => self.handle(message),
                    None => break,
                },
                () = tokio::time::sleep(sleep), if wake.is_some() => self.tick(),
            }
        }
        for (_, live) in self.live.drain() {
            live.reader.abort();
        }
    }

    fn next_wake_ms(&self) -> Option<i64> {
        let idle = self.leases.values().filter(|lease| lease.waiters.is_empty()).filter_map(|lease| lease.idle_at_ms);
        self.engine.next_wake_ms().into_iter().chain(idle).min()
    }

    fn tick(&mut self) {
        let now = self.clock.now_ms();
        let idle: Vec<KeyId> = self.leases.iter().filter(|(_, lease)| lease.waiters.is_empty() && lease.idle_at_ms.is_some_and(|at| at <= now)).map(|(id, _)| *id).collect();
        for id in idle {
            self.leases.remove(&id);
            self.input(Input::Command(Command::RemoveKey { id }));
        }
        self.input(Input::Tick);
    }

    fn handle(&mut self, message: Msg) {
        match message {
            Msg::Command(command) => self.input(Input::Command(command)),
            Msg::Http { id, result } => {
                let transient = self.note_answer(id, &result);
                self.input(Input::Http { id, result: result.clone() });
                if let Some(key) = transient {
                    self.give_up(key, result);
                }
            }
            Msg::Opened { key, serial, outgoing } => {
                if let Some(live) = self.live.get_mut(&key).filter(|live| live.serial == serial) {
                    live.outgoing = Some(outgoing);
                    self.input(Input::WsOpened { key });
                }
            }
            Msg::Frame { key, serial, text } => {
                if self.is_live(key, serial) {
                    self.input(Input::WsFrame { key, text });
                }
            }
            Msg::Closed { key, serial } => {
                if self.is_live(key, serial) {
                    self.live.remove(&key);
                    self.input(Input::WsClosed { key });
                }
            }
            Msg::Lease { key, reply } => self.lease(key, reply),
            Msg::Rejected { token, ip } => self.rejected(token, ip),
        }
    }

    fn is_live(&self, key: KeyId, serial: u64) -> bool {
        self.live.get(&key).is_some_and(|live| live.serial == serial)
    }

    fn input(&mut self, input: Input) {
        let now = self.clock.now_ms();
        let outputs = self.engine.step(now, input);
        for output in outputs {
            self.execute(output);
        }
        self.settle(now);
    }

    fn execute(&mut self, output: Output) {
        match output {
            Output::Http(call) => self.http(call),
            Output::WsOpen { key } => self.open(key),
            Output::WsSend { key, text } => {
                if let Some(outgoing) = self.live.get(&key).and_then(|live| live.outgoing.as_ref()) {
                    let _ = outgoing.send(text.expose().to_owned());
                }
            }
            Output::WsClose { key } => {
                if let Some(live) = self.live.remove(&key) {
                    live.reader.abort();
                }
            }
            Output::Event(event) => {
                match &event {
                    EngineEvent::Key { key, view } => {
                        if let Some(lease) = self.leases.get_mut(key) {
                            lease.view = Some(*view);
                        }
                    }
                    EngineEvent::Seats { pool, .. } => self.pool_halted = matches!(pool, PoolView::IpRegistrationNeeded { .. }),
                    EngineEvent::KeyAccount { .. }
                    | EngineEvent::Session { .. }
                    | EngineEvent::Market { .. }
                    | EngineEvent::Account { .. }
                    | EngineEvent::OrderSwitch { .. }
                    | EngineEvent::OrderResult { .. }
                    | EngineEvent::OrderUnresolved { .. }
                    | EngineEvent::OrderManual { .. }
                    | EngineEvent::OrderRefusal { .. }
                    | EngineEvent::OrderResolved { .. }
                    | EngineEvent::OrderOutsideEngine { .. }
                    | EngineEvent::AccountQueryResult { .. }
                    | EngineEvent::RestResult { .. }
                    | EngineEvent::InvalidSymbols { .. } => {}
                }
                let _ = self.events.send(event);
            }
        }
    }

    fn http(&mut self, call: HttpCall) {
        if let Some(key) = self.engine.pending_token_key(call.id) {
            self.token_calls.insert(call.id, key);
        }
        let id = call.id;
        let weak = self.weak.clone();
        let pending = self.http.call(call);
        tokio::spawn(async move {
            let result = pending.await;
            if let Some(inbox) = weak.upgrade() {
                let _ = inbox.send(Msg::Http { id, result });
            }
        });
    }

    fn note_answer(&mut self, id: u64, result: &HttpResult) -> Option<KeyId> {
        let key = self.token_calls.remove(&id)?;
        let lease = self.leases.get_mut(&key)?;
        let HttpResult::Answered { status, body, .. } = result else { return Some(key) };
        let answer = LeaseAnswer { status: *status, body: body.clone() };
        lease.last_answer = Some(answer.clone());
        match judge(CoreEndpoint::ISSUE, *status, body) {
            Err(failure) => (!engine_refuses(&failure)).then_some(key),
            Ok(_) => {
                let issued = serde_json::from_str::<TokenResponse>(body).ok().filter(|issued| !issued.token.is_empty());
                let Some(issued) = issued else { return Some(key) };
                let expires_ms = parse_kst_datetime(&issued.expires_dt).map(|time| time.unix() * 1000);
                lease.issues += 1;
                lease.issued = Some(Issued { serial: lease.issues, token: SecretText::new(issued.token), expires_ms, answer });
                None
            }
        }
    }

    fn give_up(&mut self, key: KeyId, result: HttpResult) {
        let Some(lease) = self.leases.get_mut(&key) else { return };
        lease.failed = true;
        let waiters = std::mem::take(&mut lease.waiters);
        let reply: LeaseReply = match result {
            HttpResult::Answered { status, body, .. } => Ok(LeaseAnswer { status, body }),
            HttpResult::Failed { stage, timed_out } => Err(TransportError { stage: transport_stage(stage), timed_out }),
        };
        for waiter in waiters {
            let _ = waiter.send(reply.clone());
        }
    }

    fn rejected(&mut self, token: SecretText, ip: bool) {
        let Some(id) = self.leases.iter().find(|(_, lease)| lease.handed_token.as_ref() == Some(&token)).map(|(id, _)| *id) else { return };
        let command = if ip { Command::IpRejected { id } } else { Command::TokenRejected { id } };
        self.input(Input::Command(command));
    }

    fn open(&mut self, key: KeyId) {
        let Some(sockets) = self.sockets.clone() else { return };
        if let Some(previous) = self.live.remove(&key) {
            previous.reader.abort();
        }
        let serial = self.next_serial;
        self.next_serial += 1;
        let weak = self.weak.clone();
        let reader = tokio::spawn(async move {
            let Some(mut pipe) = sockets.connect(key).await else {
                if let Some(inbox) = weak.upgrade() {
                    let _ = inbox.send(Msg::Closed { key, serial });
                }
                return;
            };
            let Some(inbox) = weak.upgrade() else { return };
            if inbox.send(Msg::Opened { key, serial, outgoing: pipe.outgoing.clone() }).is_err() {
                return;
            }
            drop(inbox);
            while let Some(text) = pipe.incoming.recv().await {
                let Some(inbox) = weak.upgrade() else { return };
                if inbox.send(Msg::Frame { key, serial, text }).is_err() {
                    return;
                }
            }
            if let Some(inbox) = weak.upgrade() {
                let _ = inbox.send(Msg::Closed { key, serial });
            }
        });
        self.live.insert(key, Live { serial, outgoing: None, reader });
    }

    fn lease(&mut self, key: BrokerKey, reply: oneshot::Sender<LeaseReply>) {
        let id = key.fingerprint();
        let now = self.clock.now_ms();
        if self.pool_halted {
            self.input(Input::Command(Command::Reconnect));
        }
        if let std::collections::hash_map::Entry::Vacant(slot) = self.leases.entry(id) {
            slot.insert(Lease { waiters: vec![reply], idle_at_ms: Some(now + IDLE_WITHOUT_EXPIRY_MS), ..Lease::default() });
            self.input(Input::Command(Command::AddKey { id, key }));
            return;
        }
        let Some(lease) = self.leases.get_mut(&id) else { return };
        lease.waiters.push(reply);
        lease.idle_at_ms = Some(now + IDLE_WITHOUT_EXPIRY_MS);
        let command = if matches!(lease.view, Some(KeyView::Blocked { .. })) || std::mem::take(&mut lease.failed) {
            Some(Command::RetryKey { id })
        } else if lease.issued.as_ref().is_some_and(|issued| lease.handed == Some(issued.serial)) {
            lease.issued = None;
            Some(Command::RetryKey { id })
        } else {
            None
        };
        match command {
            Some(command) => self.input(Input::Command(command)),
            None => self.settle(now),
        }
    }

    fn settle(&mut self, now: i64) {
        let pool_halted = self.pool_halted;
        for lease in self.leases.values_mut() {
            if lease.waiters.is_empty() {
                continue;
            }
            let fresh = lease.issued.as_ref().filter(|issued| lease.handed != Some(issued.serial));
            let answer = if let Some(issued) = fresh {
                lease.idle_at_ms = Some(issued.expires_ms.map_or(now + IDLE_WITHOUT_EXPIRY_MS, |expires| expires - IDLE_BEFORE_EXPIRY_MS));
                lease.handed = Some(issued.serial);
                lease.handed_token = Some(issued.token.clone());
                Some(Ok(issued.answer.clone()))
            } else if pool_halted || matches!(lease.view, Some(KeyView::Blocked { .. })) {
                lease.last_answer.clone().map(Ok)
            } else {
                None
            };
            if let Some(answer) = answer {
                for waiter in lease.waiters.drain(..) {
                    let _ = waiter.send(answer.clone());
                }
            }
        }
        if pool_halted && !self.leases.is_empty() {
            self.forget_keys();
        }
    }

    fn forget_keys(&mut self) {
        let ids: Vec<KeyId> = self.leases.keys().copied().collect();
        self.leases.clear();
        for id in ids {
            let outputs = self.engine.step(self.clock.now_ms(), Input::Command(Command::RemoveKey { id }));
            for output in outputs {
                self.execute(output);
            }
        }
    }
}

pub struct TransportIo {
    transport: Arc<dyn Transport>,
}

impl TransportIo {
    pub fn new(transport: Arc<dyn Transport>) -> TransportIo {
        TransportIo { transport }
    }
}

fn engine_refuses(failure: &Failure) -> bool {
    matches!(failure.category(), Category::AuthBlocked | Category::TokenInvalid | Category::AuthIndeterminate)
}

fn transport_stage(stage: FailStage) -> Stage {
    match stage {
        FailStage::Connect => Stage::Connect,
        FailStage::AwaitResponse => Stage::AwaitResponse,
        FailStage::ReadBody => Stage::ReadBody,
    }
}

fn fail_stage(stage: Stage) -> FailStage {
    match stage {
        Stage::Connect => FailStage::Connect,
        Stage::AwaitResponse => FailStage::AwaitResponse,
        Stage::ReadBody => FailStage::ReadBody,
    }
}

impl HttpIo for TransportIo {
    fn call(&self, call: HttpCall) -> BoxFuture<'static, HttpResult> {
        let transport = self.transport.clone();
        Box::pin(async move {
            if call.api_id != CoreEndpoint::ISSUE.as_str() {
                return HttpResult::Failed { stage: FailStage::Connect, timed_out: false };
            }
            let request = HttpRequest { api_id: Endpoint::ISSUE, token: call.token.as_ref().map(|token| Secret::new(token.expose().to_owned())), cont: None, body: Secret::new(call.body.expose().to_owned()) };
            match transport.send(request).await {
                Ok(HttpResponse { status, body, next_key }) => HttpResult::Answered { status, body, next_key },
                Err(TransportError { stage, timed_out }) => HttpResult::Failed { stage: fail_stage(stage), timed_out },
            }
        })
    }
}

pub struct WebSocketIo {
    url: String,
}

impl WebSocketIo {
    pub fn new(url: String) -> WebSocketIo {
        WebSocketIo { url }
    }
}

impl SocketIo for WebSocketIo {
    fn connect(&self, _key: KeyId) -> BoxFuture<'static, Option<SocketPipe>> {
        let url = self.url.clone();
        Box::pin(async move {
            let (socket, _) = connect_async(url.as_str()).await.ok()?;
            let (mut sink, mut stream) = socket.split();
            let (outgoing, mut to_send) = mpsc::unbounded_channel::<String>();
            let (forward, incoming) = mpsc::unbounded_channel::<String>();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        text = to_send.recv() => match text {
                            Some(text) => {
                                if sink.send(Message::text(text)).await.is_err() {
                                    return;
                                }
                            }
                            None => {
                                let _ = sink.close().await;
                                return;
                            }
                        },
                        frame = stream.next() => match frame {
                            Some(Ok(Message::Text(text))) => {
                                if forward.send(text.to_string()).is_err() {
                                    return;
                                }
                            }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                            Some(Ok(_)) => {}
                        },
                    }
                }
            });
            Some(SocketPipe { outgoing, incoming })
        })
    }
}

fn report_rejection(host: &EngineHandle, endpoint: Endpoint, token: &str, response: &HttpResponse) {
    if !(response.body.contains("8005") || response.body.contains("8050")) {
        return;
    }
    let Err(failure) = judge(endpoint, response.status, &response.body) else { return };
    match (failure.category(), failure.detail()) {
        (Category::AuthBlocked, Some(CodeKey::Rest(8050))) => host.token_rejected(token, true),
        (Category::TokenInvalid, _) => host.token_rejected(token, false),
        _ => {}
    }
}

pub struct LeaseTransport {
    inner: Arc<dyn Transport>,
    host: EngineHandle,
    wait: Duration,
}

impl LeaseTransport {
    pub fn new(inner: Arc<dyn Transport>, host: EngineHandle) -> LeaseTransport {
        LeaseTransport { inner, host, wait: LEASE_WAIT }
    }

    pub fn with_wait(mut self, wait: Duration) -> LeaseTransport {
        self.wait = wait;
        self
    }
}

impl Transport for LeaseTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        if request.api_id != Endpoint::ISSUE {
            let lent = request.token.as_ref().map(|token| token.expose().to_owned());
            let endpoint = request.api_id;
            let pending = self.inner.send(request);
            let host = self.host.clone();
            return Box::pin(async move {
                let result = pending.await;
                if let (Some(token), Ok(response)) = (lent, &result) {
                    report_rejection(&host, endpoint, &token, response);
                }
                result
            });
        }
        #[derive(serde::Deserialize)]
        struct IssueBody<'a> {
            appkey: &'a str,
            secretkey: &'a str,
        }
        let host = self.host.clone();
        let wait = self.wait;
        let credentials = serde_json::from_str::<IssueBody>(request.body.expose())
            .ok()
            .map(|body| (body.appkey.to_owned(), body.secretkey.to_owned()));
        let inner = self.inner.clone();
        Box::pin(async move {
            let Some((app_key, app_secret)) = credentials else { return inner.send(request).await };
            let key = BrokerKey { broker: Broker::Kiwoom, label: String::new(), app_key: SecretText::new(app_key), app_secret: SecretText::new(app_secret), hts_id: None, account_no: None };
            match host.lease(key, wait).await {
                Ok(LeaseAnswer { status, body }) => Ok(HttpResponse { status, next_key: None, body }),
                Err(LeaseError::TimedOut) => Err(TransportError { stage: Stage::AwaitResponse, timed_out: true }),
                Err(LeaseError::Transport(error)) => Err(error),
                Err(LeaseError::HostGone) => Err(TransportError::refused()),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, VecDeque};
    use std::sync::Mutex;

    use domain::KstTime;
    use serde_json::json;

    use super::*;
    use crate::kiwoom::auth::format_kst_datetime;

    const START_UNIX: i64 = 1_796_500_000;

    fn clock() -> Clock {
        Clock::fake(KstTime::from_unix(START_UNIX))
    }

    fn key(name: &str) -> BrokerKey {
        BrokerKey { broker: Broker::Kiwoom, label: name.to_owned(), app_key: SecretText::new(format!("KEY-{name}")), app_secret: SecretText::new(format!("SECRET-{name}")), hts_id: None, account_no: None }
    }

    fn token(n: usize, lives_secs: i64) -> HttpResult {
        let expires = format_kst_datetime(KstTime::from_unix(START_UNIX + lives_secs));
        HttpResult::Answered { next_key: None, status: 200, body: json!({"token": format!("tok-{n}"), "expires_dt": expires, "return_code": 0, "return_msg": "정상"}).to_string() }
    }

    fn refused(code: u16) -> HttpResult {
        HttpResult::Answered { next_key: None, status: 200, body: json!({"return_code": code, "return_msg": format!("인증에 실패했습니다[{code}:시험]")}).to_string() }
    }

    fn unreachable() -> HttpResult {
        HttpResult::Failed { stage: FailStage::Connect, timed_out: false }
    }

    #[derive(Default)]
    struct Script {
        answers: Mutex<HashMap<String, VecDeque<HttpResult>>>,
        issued: Mutex<HashMap<String, usize>>,
    }

    impl Script {
        fn then(&self, key: &str, answer: HttpResult) {
            self.answers.lock().unwrap().entry(format!("KEY-{key}")).or_default().push_back(answer);
        }

        fn issues(&self, key: &str) -> usize {
            self.issued.lock().unwrap().get(&format!("KEY-{key}")).copied().unwrap_or(0)
        }
    }

    impl HttpIo for Arc<Script> {
        fn call(&self, call: HttpCall) -> BoxFuture<'static, HttpResult> {
            let app_key = serde_json::from_str::<serde_json::Value>(call.body.expose()).unwrap()["appkey"].as_str().unwrap().to_owned();
            let count = {
                let mut issued = self.issued.lock().unwrap();
                let entry = issued.entry(app_key.clone()).or_insert(0);
                *entry += 1;
                *entry
            };
            let scripted = self.answers.lock().unwrap().get_mut(&app_key).and_then(VecDeque::pop_front);
            let answer = scripted.unwrap_or_else(|| token(count, 86_400));
            Box::pin(async move { answer })
        }
    }

    fn host(script: &Arc<Script>) -> EngineHost {
        EngineHost::spawn(clock(), Arc::new(script.clone()), None)
    }

    fn body_of(answer: LeaseAnswer) -> serde_json::Value {
        serde_json::from_str(&answer.body).unwrap()
    }

    async fn settle() {
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_lease_issues_once_and_a_second_lease_asks_for_a_new_token() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        let first = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(first)["token"], "tok-1");
        assert_eq!(script.issues("A"), 1);
        let second = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(second)["token"], "tok-2", "빌려 간 토큰을 다시 달라고 하면 새로 받는다");
        assert_eq!(script.issues("A"), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_token_that_has_not_been_handed_out_yet_is_not_issued_again() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        let (one, two) = tokio::join!(host.handle.lease(key("A"), LEASE_WAIT), host.handle.lease(key("A"), LEASE_WAIT));
        assert_eq!(body_of(one.unwrap())["token"], "tok-1");
        assert_eq!(body_of(two.unwrap())["token"], "tok-1", "동시에 부른 둘은 같은 토큰을 받는다");
        assert_eq!(script.issues("A"), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_rejected_token_is_answered_as_it_came_and_the_engine_never_issues_again_by_itself() {
        let script = Arc::new(Script::default());
        script.then("A", refused(8005));
        let host = host(&script);
        let answer = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(answer)["return_code"], 8005);
        tokio::time::advance(Duration::from_secs(3_600)).await;
        settle().await;
        assert_eq!(script.issues("A"), 1, "8005 뒤에는 시계가 흘러도 발급하지 않는다");
        let again = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(again)["token"], "tok-2", "다시 연결을 누른 쪽의 요청만 새 토큰을 받는다");
        assert_eq!(script.issues("A"), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn an_ip_refusal_stops_the_pool_and_one_reconnect_does_not_reissue_the_other_keys() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        host.handle.lease(key("B"), LEASE_WAIT).await.unwrap();
        script.then("A", refused(8050));
        let answer = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(answer)["return_code"], 8050);
        tokio::time::advance(Duration::from_secs(3_600)).await;
        settle().await;
        assert_eq!((script.issues("A"), script.issues("B")), (2, 1), "정지 중에는 어느 키도 발급하지 않는다");
        let back = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(back)["token"], "tok-3");
        assert_eq!(script.issues("B"), 1, "받아 둔 토큰이 있는 다른 키의 토큰을 다시 받지 않는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_transient_failure_goes_back_to_the_caller_and_the_engine_does_not_keep_retrying() {
        let script = Arc::new(Script::default());
        script.then("A", unreachable());
        let host = host(&script);
        let failed = host.handle.lease(key("A"), LEASE_WAIT).await;
        assert_eq!(failed, Err(LeaseError::Transport(TransportError { stage: Stage::Connect, timed_out: false })));
        tokio::time::advance(Duration::from_secs(120)).await;
        settle().await;
        assert_eq!(script.issues("A"), 1, "엔진의 5초 재시도는 이 앱의 발급 간격을 깨므로 돌지 않는다");
        let later = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(later)["token"], "tok-2");
    }

    #[tokio::test(start_paused = true)]
    async fn a_key_nobody_asks_for_is_released_before_the_engine_would_refresh_its_token() {
        let script = Arc::new(Script::default());
        script.then("A", token(1, 3_600));
        let host = host(&script);
        host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        tokio::time::advance(Duration::from_secs(2 * 3_600)).await;
        settle().await;
        assert_eq!(script.issues("A"), 1, "아무도 찾지 않는 키는 만료 전에 엔진이 갱신하지 않는다");
        let again = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(again)["token"], "tok-2");
    }

    #[tokio::test(start_paused = true)]
    async fn a_lease_that_never_gets_an_answer_times_out_for_the_caller() {
        struct Silent;
        impl HttpIo for Silent {
            fn call(&self, _: HttpCall) -> BoxFuture<'static, HttpResult> {
                Box::pin(futures::future::pending())
            }
        }
        let host = EngineHost::spawn(clock(), Arc::new(Silent), None);
        assert_eq!(host.handle.lease(key("A"), Duration::from_secs(5)).await, Err(LeaseError::TimedOut));
    }

    struct Station {
        from_engine: mpsc::UnboundedReceiver<String>,
        to_engine: mpsc::UnboundedSender<String>,
    }

    #[derive(Default)]
    struct Sockets {
        stations: Mutex<VecDeque<Station>>,
        connects: Mutex<usize>,
    }

    impl SocketIo for Arc<Sockets> {
        fn connect(&self, _key: KeyId) -> BoxFuture<'static, Option<SocketPipe>> {
            *self.connects.lock().unwrap() += 1;
            let (outgoing, from_engine) = mpsc::unbounded_channel();
            let (to_engine, incoming) = mpsc::unbounded_channel();
            self.stations.lock().unwrap().push_back(Station { from_engine, to_engine });
            Box::pin(async move { Some(SocketPipe { outgoing, incoming }) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_account_socket_logs_in_with_the_issued_token_and_reopens_after_it_closes() {
        let script = Arc::new(Script::default());
        let sockets = Arc::new(Sockets::default());
        let host = EngineHost::spawn(clock(), Arc::new(script.clone()), Some(Arc::new(sockets.clone())));
        host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        settle().await;
        let mut station = sockets.stations.lock().unwrap().pop_front().expect("토큰을 받으면 계좌 소켓을 연다");
        let login = station.from_engine.recv().await.unwrap();
        assert!(login.contains("LOGIN") && login.contains("tok-1"), "{}", login.replace("tok-1", "***"));
        drop(station.to_engine);
        settle().await;
        tokio::time::advance(Duration::from_secs(6)).await;
        settle().await;
        assert_eq!(*sockets.connects.lock().unwrap(), 2, "소켓이 닫히면 5초 뒤 다시 연다");
    }

    #[tokio::test(start_paused = true)]
    async fn without_a_socket_connector_the_host_only_owns_tokens() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        settle().await;
        tokio::time::advance(Duration::from_secs(60)).await;
        settle().await;
        assert_eq!(script.issues("A"), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_lent_token_the_caller_saw_rejected_blocks_the_key_until_the_next_request() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        let mut events = host.handle.subscribe();
        host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        host.handle.token_rejected("tok-1", false);
        settle().await;
        let mut blocked = false;
        while let Ok(event) = events.try_recv() {
            blocked |= matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. });
        }
        assert!(blocked, "빌린 토큰이 거절되면 엔진도 그 키를 막는다");
        tokio::time::advance(Duration::from_secs(3_600)).await;
        settle().await;
        assert_eq!(script.issues("A"), 1);
        let again = host.handle.lease(key("A"), LEASE_WAIT).await.unwrap();
        assert_eq!(body_of(again)["token"], "tok-2");
        host.handle.token_rejected("not-lent", false);
        settle().await;
        assert_eq!(script.issues("A"), 2, "빌려 준 적 없는 토큰의 거절은 무시한다");
    }

    struct Inner {
        sent: Mutex<Vec<String>>,
        reply: Mutex<String>,
    }

    impl Transport for Inner {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            self.sent.lock().unwrap().push(request.api_id.as_str().to_owned());
            let body = self.reply.lock().unwrap().clone();
            Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body }) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_lease_transport_hands_token_requests_to_the_engine_and_passes_everything_else_through() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        let inner = Arc::new(Inner { sent: Mutex::new(Vec::new()), reply: Mutex::new("{}".to_owned()) });
        let lease = LeaseTransport::new(inner.clone(), host.handle.clone());
        let issue = HttpRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body: Secret::new(json!({"grant_type": "client_credentials", "appkey": "KEY-A", "secretkey": "SECRET-A"}).to_string()) };
        let answered = lease.send(issue).await.unwrap();
        assert!(answered.body.contains("tok-1"));
        assert!(inner.sent.lock().unwrap().is_empty(), "토큰 발급은 안쪽 전송으로 가지 않는다");
        assert_eq!(script.issues("A"), 1);
        let other = HttpRequest { api_id: Endpoint::Market(crate::kiwoom::api::ApiId::Ka10095), token: None, cont: None, body: Secret::new("{}".to_owned()) };
        lease.send(other).await.unwrap();
        assert_eq!(inner.sent.lock().unwrap().as_slice(), ["ka10095"]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_lease_transport_tells_the_engine_when_a_lent_token_is_refused_on_another_request() {
        let script = Arc::new(Script::default());
        let host = host(&script);
        let mut events = host.handle.subscribe();
        let inner = Arc::new(Inner { sent: Mutex::new(Vec::new()), reply: Mutex::new("{}".to_owned()) });
        let lease = LeaseTransport::new(inner.clone(), host.handle.clone());
        let issue = HttpRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body: Secret::new(json!({"appkey": "KEY-A", "secretkey": "SECRET-A"}).to_string()) };
        lease.send(issue).await.unwrap();
        let chart = |token: &str| HttpRequest { api_id: Endpoint::Market(crate::kiwoom::api::ApiId::Ka10095), token: Some(Secret::new(token.to_owned())), cont: None, body: Secret::new("{}".to_owned()) };
        lease.send(chart("tok-1")).await.unwrap();
        settle().await;
        while let Ok(event) = events.try_recv() {
            assert!(!matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. }), "정상 응답은 엔진에 알리지 않는다");
        }
        *inner.reply.lock().unwrap() = json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}).to_string();
        lease.send(chart("tok-1")).await.unwrap();
        settle().await;
        let mut blocked = false;
        while let Ok(event) = events.try_recv() {
            blocked |= matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. });
        }
        assert!(blocked);
    }

    struct CapturingTransport {
        bodies: Mutex<Vec<String>>,
        reply: String,
    }

    impl Transport for CapturingTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            self.bodies.lock().unwrap().push(request.body.expose().to_owned());
            let body = self.reply.clone();
            Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body }) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_lease_transport_sends_single_layer_json_through_transport_io() {
        let expires = format_kst_datetime(KstTime::from_unix(START_UNIX + 3_600));
        let upstream = Arc::new(CapturingTransport {
            bodies: Mutex::new(Vec::new()),
            reply: json!({"token": "tok-1", "expires_dt": expires, "return_code": 0, "return_msg": "정상"}).to_string(),
        });
        let host = EngineHost::spawn(clock(), Arc::new(TransportIo::new(upstream.clone())), None);
        let inner = Arc::new(Inner { sent: Mutex::new(Vec::new()), reply: Mutex::new("{}".to_owned()) });
        let lease = LeaseTransport::new(inner, host.handle.clone());
        let issue = HttpRequest {
            api_id: Endpoint::ISSUE,
            token: None,
            cont: None,
            body: Secret::new(json!({"grant_type": "client_credentials", "appkey": "KEY-A", "secretkey": "SECRET-A"}).to_string()),
        };
        let answered = lease.send(issue).await.unwrap();
        let bodies = upstream.bodies.lock().unwrap();
        assert_eq!(bodies.len(), 1);
        let parsed: serde_json::Value = serde_json::from_str(&bodies[0]).unwrap();
        assert!(parsed.is_object());
        assert_eq!(parsed["grant_type"], "client_credentials");
        assert_eq!(parsed["appkey"], "KEY-A");
        assert_eq!(parsed["secretkey"], "SECRET-A");
        let reply: serde_json::Value = serde_json::from_str(&answered.body).unwrap();
        assert_eq!(reply["token"], "tok-1");
    }
}
