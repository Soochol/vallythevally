#![allow(dead_code, unused_imports)]

#[path = "../support/mod.rs"]
pub mod support;
pub use support::{APP_KEY, APP_SECRET, ScriptedTransport, TOKEN};

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::io::Write;
use std::time::{Duration, Instant};
use server::kiwoom::link::{ConnectStep, LinkState};
use tokio::sync::watch;
use tracing_subscriber::prelude::*;

pub fn token_path(lock: &Path) -> PathBuf { lock.with_file_name("token.json") }

pub fn http_client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new).clone()
}

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>, watch::Sender<usize>);

impl Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        self.1.send_modify(|written| *written += buf.len());
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

struct Control {
    link: server::kiwoom::link::Link,
    rest: server::kiwoom::rest::KiwoomRest,
    runtime: tokio::runtime::Handle,
    clock: market_time::Clock,
    keys: Arc<server::kiwoom::keys::KeyRing>,
    screener: Arc<server::screener::Screener>,
    state: Arc<server::http::AppState>,
}

const HANG_LIMIT: Duration = Duration::from_secs(60);

pub async fn after_each_change<S, T, Seen: std::fmt::Debug>(mut changes: watch::Receiver<S>, what: &str, mut read: impl AsyncFnMut() -> Result<T, Seen>) -> T {
    let mut last_seen = None;
    let reached = async {
        loop {
            changes.mark_unchanged();
            match read().await {
                Ok(found) => return found,
                Err(seen) => last_seen = Some(seen),
            }
            changes.changed().await.unwrap_or_else(|_| panic!("{what}: 기다리는 동안 서버가 멈췄습니다"));
        }
    };
    match tokio::time::timeout(HANG_LIMIT, reached).await {
        Ok(found) => found,
        Err(_) => panic!("{what}: {}초 동안 이뤄지지 않았습니다. 마지막으로 본 것: {last_seen:?}", HANG_LIMIT.as_secs()),
    }
}

const TEST_TIME_LIMIT_SECS: u64 = 300;
const UNSCRIPTED_GRACE: Duration = Duration::from_secs(3);
const ABORT_GRACE: Duration = Duration::from_secs(15);
const GUARD_POLL: Duration = Duration::from_millis(50);
pub const DEFAULT_CLOCK_START: &str = "20261108020000";

static TEST_DEADLINES: LazyLock<Mutex<std::collections::HashMap<String, Instant>>> = LazyLock::new(Default::default);

fn test_time_limit(overrides: &std::collections::HashMap<String, String>) -> Duration {
    Duration::from_secs(overrides.get("VALLY_TEST_TIME_LIMIT_SECS").and_then(|secs| secs.parse().ok()).unwrap_or(TEST_TIME_LIMIT_SECS))
}

fn current_test() -> String {
    std::thread::current().name().unwrap_or("이름 없는 시험").to_owned()
}

#[derive(Default)]
struct Waits {
    next: std::sync::atomic::AtomicU64,
    open: Mutex<Vec<(u64, String)>>,
    stopped_by_watchdog: Mutex<Option<String>>,
}

impl Waits {
    fn fail_if_stopped(&self) {
        if let Some(report) = self.stopped_by_watchdog.lock().unwrap().as_ref() {
            panic!("{report}");
        }
    }
}

pub struct Waiting {
    waits: Arc<Waits>,
    id: u64,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.waits.open.lock().unwrap().retain(|(id, _)| *id != self.id);
    }
}

pub struct Server {
    control: Arc<std::sync::OnceLock<Control>>,
    thread: Option<std::thread::JoinHandle<()>>,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    address: watch::Receiver<Option<SocketAddr>>,
    output: Captured,
    transport: ScriptedTransport,
    waits: Arc<Waits>,
    watchdog_done: Option<std::sync::mpsc::Sender<()>>,
    pub events: tokio::sync::mpsc::Sender<server::market_source::stream::StreamEvent>,
}

struct Watchdog {
    test: String,
    deadline: Instant,
    limit: Duration,
    transport: ScriptedTransport,
    waits: Arc<Waits>,
    control: Arc<std::sync::OnceLock<Control>>,
    output: Captured,
    cancel: Arc<tokio::sync::Notify>,
    done: std::sync::mpsc::Receiver<()>,
}

impl Watchdog {
    fn run(self) {
        let mut unscripted_since: Option<Instant> = None;
        loop {
            if !matches!(self.done.recv_timeout(Duration::from_millis(100)), Err(std::sync::mpsc::RecvTimeoutError::Timeout)) {
                return;
            }
            let unscripted = self.transport.seen.unscripted_message();
            if unscripted.is_some() {
                unscripted_since.get_or_insert_with(Instant::now);
            }
            let reason = if Instant::now() >= self.deadline {
                Some(format!("실제 시간 {}초 안에 끝나지 않았습니다", self.limit.as_secs()))
            } else if unscripted_since.is_some_and(|since| since.elapsed() >= UNSCRIPTED_GRACE) {
                unscripted
            } else {
                None
            };
            if let Some(reason) = reason {
                let report = self.report(&reason);
                let _ = writeln!(std::io::stderr(), "{report}");
                *self.waits.stopped_by_watchdog.lock().unwrap() = Some(report);
                self.cancel.notify_one();
                if self.done.recv_timeout(ABORT_GRACE).is_err_and(|e| e == std::sync::mpsc::RecvTimeoutError::Timeout) {
                    let _ = writeln!(std::io::stderr(), "[하네스] {}: 서버를 멈췄는데도 시험이 끝나지 않아 프로세스를 끝냅니다", self.test);
                    std::process::exit(101);
                }
                return;
            }
        }
    }

    fn report(&self, reason: &str) -> String {
        let waits: Vec<String> = self.waits.open.lock().unwrap().iter().map(|(_, what)| what.clone()).collect();
        let requests = self.transport.seen.request_summary();
        let recent: Vec<_> = requests.iter().rev().take(20).rev().collect();
        let link = self.control.get().map(|control| format!("연결 {:?}, 시계 {}", control.link.state(), control.clock.now()));
        let logs = String::from_utf8_lossy(&self.output.0.lock().unwrap()).into_owned();
        let tail: Vec<&str> = logs.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev().collect();
        format!(
            "[하네스] {}: {reason}\n  기다리던 것: {}\n  지금까지 보낸 요청 {}건, 마지막 20건: {recent:?}\n  대본에 없는 요청: {:?}\n  {}\n  서버 로그 끝:\n{}",
            self.test,
            if waits.is_empty() { "시험 본문이 하네스 도우미 밖에서 기다리는 중".to_owned() } else { waits.join(", ") },
            requests.len(),
            self.transport.seen.unscripted.lock().unwrap(),
            link.unwrap_or_else(|| "서버가 아직 준비되지 않았습니다".to_owned()),
            tail.join("\n"),
        )
    }
}

impl Server {
    pub fn spawn(transport: &ScriptedTransport, lock: &Path, static_dir: &Path) -> Self {
        Self::spawn_with(transport, lock, static_dir, &[])
    }

    pub fn spawn_with(transport: &ScriptedTransport, lock: &Path, static_dir: &Path, overrides: &[(&str, &std::ffi::OsStr)]) -> Self {
        Self::spawn_with_kis(transport, None, lock, static_dir, overrides)
    }

    pub fn spawn_with_kis(transport: &ScriptedTransport, kis: Option<Arc<dyn server::kis::transport::Transport>>, lock: &Path, static_dir: &Path, overrides: &[(&str, &std::ffi::OsStr)]) -> Self {
        Self::spawn_with_kis_feed(transport, kis, None, lock, static_dir, overrides)
    }

    pub fn spawn_with_kis_feed(transport: &ScriptedTransport, kis: Option<Arc<dyn server::kis::transport::Transport>>, kis_feed: Option<server::kis::feed::KisFeedParts>, lock: &Path, static_dir: &Path, overrides: &[(&str, &std::ffi::OsStr)]) -> Self {
        let output = Captured::default();
        let writer = output.clone();
        let transport = transport.clone();
        let lock = lock.to_owned();
        let static_dir = static_dir.to_owned();
        let overrides: std::collections::HashMap<String, String> = overrides.iter().map(|(key, value)| ((*key).into(), value.to_str().unwrap().into())).collect();
        let overrides_seen = overrides.clone();
        let (address, receiver) = watch::channel(None);
        let (events, stream_events) = tokio::sync::mpsc::channel(16);
        let control = Arc::new(std::sync::OnceLock::new());
        let publish = control.clone();
        let (shutdown, stopped) = tokio::sync::oneshot::channel();
        let cancel = Arc::new(tokio::sync::Notify::new());
        let cancelled = cancel.clone();
        let observed = transport.clone();
        let thread = std::thread::spawn(move || {
            let log_filter = overrides.get("VALLY_LOG").map_or("server=info,broker_io=info", String::as_str);
            let subscriber = tracing_subscriber::registry().with(tracing_subscriber::fmt::layer().with_ansi(false).with_writer(move || writer.clone()).with_filter(tracing_subscriber::EnvFilter::new(log_filter)));
            let _guard = test_features::logs::set_default(subscriber);
            let runtime = match overrides.get("SERVER_RUNTIME_THREADS") {
                Some(threads) => tokio::runtime::Builder::new_multi_thread().worker_threads(threads.parse().unwrap()).enable_all().build().unwrap(),
                None => tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(),
            };
            runtime.block_on(async move {
                let state_to_stop: Arc<std::sync::OnceLock<Arc<server::http::AppState>>> = Arc::new(std::sync::OnceLock::new());
                let publish_state = state_to_stop.clone();
                tokio::select! {
                    _ = stopped => {},
                    () = cancelled.notified() => {},
                    _ = async move {
            let value = |key: &str| overrides.get(key).map(String::as_str);
            let config = harness_config(&overrides, &lock, &static_dir);
            let instance = server::instance::InstanceLock::acquire(&lock).unwrap();
            if !overrides.contains_key("VALLY_DB_PATH") {
                support::template_db::seed_vally_db(&config.db_path);
            }
            if !overrides.contains_key("VALLY_SCREENER_DB_PATH") && value("VALLY_SCREENER_MODE") != Some("copy") {
                support::template_db::seed_screener_duckdb(&config.screener_db_path);
            }
            let millis = |key: &str| std::time::Duration::from_millis(value(key).map_or(1, |millis| millis.parse().unwrap()));
            let stream = if value("VALLY_KIWOOM_WS_URL").is_some() { server::app::StreamSource::Connect } else { server::app::StreamSource::Detached(stream_events) };
            let adapters = server::app::Adapters { kiwoom: transport.transport(), kis, kis_feed, stream, kiwoom_spacing: Some(millis("KIWOOM_SEND_SPACING_MILLIS")) };
            let started = server::app::start(&config, &instance, adapters).await.unwrap();
            let state = started.state.clone();
            state.rest.set_retry_delay_override(Duration::from_millis(1));
            let _ = publish_state.set(state.clone());
            let mut background = tokio::task::JoinSet::new();
            publish.set(Control { link: state.link.clone(), rest: state.rest.clone(), runtime: tokio::runtime::Handle::current(), clock: state.clock.clone(), keys: state.keys.clone(), screener: state.screener.clone(), state: state.clone() }).ok();
            if value("VALLY_KIWOOM_CONNECT") == Some("start") {
                state.keys.connect_at_start();
            } else if value("VALLY_KIWOOM_CONNECT") != Some("off") {
                let link = state.link.clone();
                background.spawn(async move { link.connect(false).await; });
                state.link.subscribe().wait_for(|state| matches!(state, LinkState::NoKey | LinkState::Connected | LinkState::Failed(_) | LinkState::Connecting(ConnectStep::IssueInterval(_) | ConnectStep::Symbols | ConnectStep::Realtime))).await.unwrap();
            }
            address.send_replace(Some(started.listener.local_addr().unwrap()));
            let listener = started.listener;
            let app = started.router;
            axum::serve(listener, app).await.unwrap();
                    } => {},
                }
                if let Some(state) = state_to_stop.get() {
                    state.begin_shutdown();
                    let _ = tokio::time::timeout(Duration::from_secs(5), state.db.close()).await;
                }
            });
        });
        let test = current_test();
        let limit = test_time_limit(&overrides_seen);
        let deadline = *TEST_DEADLINES.lock().unwrap().entry(test.clone()).or_insert_with(|| Instant::now() + limit);
        let waits = Arc::new(Waits::default());
        let (watchdog_done, done) = std::sync::mpsc::channel();
        let watchdog = Watchdog { test, deadline, limit, transport: observed.clone(), waits: waits.clone(), control: control.clone(), output: output.clone(), cancel, done };
        std::thread::spawn(move || watchdog.run());
        Self { control, thread: Some(thread), shutdown: Some(shutdown), address: receiver, output, transport: observed, waits, watchdog_done: Some(watchdog_done), events }
    }

    pub fn waiting(&self, what: impl Into<String>) -> Waiting {
        let id = self.waits.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.waits.open.lock().unwrap().push((id, what.into()));
        Waiting { waits: self.waits.clone(), id }
    }

    async fn guarded<T>(&self, what: &str, work: impl std::future::Future<Output = T>) -> T {
        let _waiting = self.waiting(what);
        let mut work = std::pin::pin!(work);
        loop {
            tokio::select! {
                output = &mut work => return output,
                () = tokio::time::sleep(GUARD_POLL) => {
                    self.waits.fail_if_stopped();
                    self.transport.seen.fail_on_unscripted();
                }
            }
        }
    }

    pub async fn wait_until(&self, what: &str, mut done: impl FnMut() -> bool) {
        self.guarded(what, async {
            while !done() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
    }

    pub async fn wait_until_answered(&self, what: &str, mut done: impl AsyncFnMut() -> bool) {
        self.guarded(what, async {
            while !done().await {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
    }

    pub fn link_state(&self) -> LinkState { self.control.get().expect("서버가 아직 준비되지 않았습니다").link.state() }

    pub async fn connect(&self, acknowledged: bool) -> LinkState {
        let control = self.control.get().expect("서버가 아직 준비되지 않았습니다");
        let link = control.link.clone();
        self.guarded("연결 완료", control.runtime.spawn(async move { link.connect(acknowledged).await })).await.unwrap()
    }

    pub async fn connect_until_waiting(&self, acknowledged: bool) -> LinkState {
        let control = self.control.get().expect("서버가 아직 준비되지 않았습니다");
        let link = control.link.clone();
        self.guarded("연결이 발급 간격을 기다릴 때까지", control.runtime.spawn(async move { link.connect_until_waiting(acknowledged).await })).await.unwrap()
    }

    pub async fn wait_for_state(&self, wanted: fn(&LinkState) -> bool) -> LinkState {
        let control = self.control.get().expect("서버가 아직 준비되지 않았습니다");
        let mut state = control.link.subscribe();
        let wait = control.runtime.spawn(async move { state.wait_for(wanted).await.unwrap().clone() });
        self.guarded("원하는 연결 상태", wait).await.unwrap()
    }

    pub async fn settled(&self) {
        self.settled_through(test_features::idle::SETTLING).await;
    }

    pub async fn settled_through(&self, virtual_time: Duration) {
        let control = self.control.get().expect("서버가 아직 준비되지 않았습니다");
        let db = control.state.db.clone();
        self.guarded("서버가 하던 일을 마칠 때까지", control.runtime.spawn(test_features::idle::until_idle_through(virtual_time, move || db.is_busy()))).await.unwrap();
    }

    pub async fn ask_and_settle(&self, request: axum::http::Request<axum::body::Body>) -> tokio::task::JoinHandle<(u16, serde_json::Value)> {
        let control = self.control.get().expect("서버가 아직 준비되지 않았습니다");
        let app = server::http::router(control.state.clone());
        let answer = control.runtime.spawn(async move {
            let response = tower::ServiceExt::oneshot(app, request).await.unwrap();
            let status = response.status().as_u16();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
        });
        self.settled().await;
        answer
    }

    pub fn keys(&self) -> Arc<server::kiwoom::keys::KeyRing> { self.control.get().expect("서버가 아직 준비되지 않았습니다").keys.clone() }

    pub fn clock(&self) -> market_time::Clock { self.control.get().expect("서버가 아직 준비되지 않았습니다").clock.clone() }

    pub fn screener(&self) -> Arc<server::screener::Screener> { self.control.get().expect("서버가 아직 준비되지 않았습니다").screener.clone() }

    fn state(&self) -> &server::http::AppState { &self.control.get().expect("서버가 아직 준비되지 않았습니다").state }

    pub fn watch_screener_update(&self) -> watch::Receiver<u64> { self.state().screener.watch_update_changes() }

    pub fn watch_shared_polls(&self) -> watch::Receiver<u64> { self.state().shared_data.watch_finished_polls() }

    pub fn watch_symbols(&self) -> watch::Receiver<Option<Arc<server::symbols::Directory>>> { self.state().symbols.updates() }

    pub fn watch_realtime(&self) -> watch::Receiver<server::api::RealtimeState> { self.state().hub.watch_realtime() }

    pub fn watch_etf_catalog(&self) -> watch::Receiver<u64> { self.state().etf.watch_revision() }

    pub fn watch_etf_backfills(&self) -> watch::Receiver<u64> { self.state().etf.shares().watch_finished_backfills() }

    pub async fn wait_for_symbol_list(&self) {
        self.addr().await;
        self.guarded("종목 목록", async {
            self.watch_symbols().wait_for(Option::is_some).await.map(drop).expect("종목 목록을 기다리는 동안 서버가 멈췄습니다");
        })
        .await;
    }

    pub async fn wait_for_etf_folder_read(&self) {
        self.addr().await;
        let mut reads = self.state().etf.watch_folder_reads();
        self.guarded("ETF 폴더 첫 읽기", async {
            reads.wait_for(|reads| *reads >= 1).await.map(drop).expect("ETF 폴더 읽기를 기다리는 동안 서버가 멈췄습니다");
        })
        .await;
    }

    pub async fn wait_for_shared_reread(&self) {
        self.addr().await;
        let mut polls = self.watch_shared_polls();
        let first_poll_started_after_now = *polls.borrow() + 2;
        self.guarded("공용 자료 다시 읽기", async {
            polls.wait_for(|polls| *polls >= first_poll_started_after_now).await.map(drop).expect("공용 자료를 기다리는 동안 서버가 멈췄습니다");
        })
        .await;
    }

    pub async fn wait_for_log(&self, text: &str) {
        after_each_change(self.output.1.subscribe(), text, async || if self.logs().contains(text) { Ok(()) } else { Err("아직 없는 로그") }).await;
    }

    pub async fn screener_updated_to(&self, last_day: domain::KstDate) {
        let url = format!("http://{}/api/screener/status", self.addr().await);
        after_each_change(self.watch_screener_update(), "조건검색 업데이트", async || {
            let status: serde_json::Value = serde_json::from_str(&http_client().get(&url).send().await.unwrap().text().await.unwrap()).unwrap();
            if status["update"].is_null() && status["lastDay"] == last_day.to_string() { Ok(()) } else { Err(status) }
        })
        .await;
    }

    pub fn link(&self) -> server::kiwoom::link::Link { self.control.get().expect("서버가 아직 준비되지 않았습니다").link.clone() }

    pub fn rest(&self) -> server::kiwoom::rest::KiwoomRest { self.control.get().expect("서버가 아직 준비되지 않았습니다").rest.clone() }

    pub fn logs(&self) -> String { String::from_utf8(self.output.0.lock().unwrap().clone()).unwrap() }

    pub fn log_reader(&self) -> impl Fn() -> String + Send + Sync + 'static {
        let output = self.output.clone();
        move || String::from_utf8_lossy(&output.0.lock().unwrap()).into_owned()
    }

    pub async fn addr(&self) -> SocketAddr {
        let mut address = self.address.clone();
        self.guarded("서버 주소", async {
            loop {
                if let Some(address) = *address.borrow() { return address; }
                address.changed().await.unwrap_or_else(|_| panic!("application initialization failed: {}", self.logs()));
            }
        })
        .await
    }

    pub async fn stop(mut self) -> String {
        self.watchdog_done.take();
        if let Some(shutdown) = self.shutdown.take() { let _ = shutdown.send(()); }
        if let Some(thread) = self.thread.take() { tokio::task::spawn_blocking(move || thread.join().unwrap()).await.unwrap(); }
        self.transport.seen.fail_on_unscripted();
        self.logs()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.watchdog_done.take();
        if let Some(shutdown) = self.shutdown.take() { let _ = shutdown.send(()); }
        if let Some(thread) = self.thread.take() { let _ = thread.join(); }
    }
}

const HARNESS_ONLY: [&str; 5] = ["KIWOOM_SEND_SPACING_MILLIS", "SERVER_RUNTIME_THREADS", "SERVER_BIND_IP", "VALLY_KIWOOM_CONNECT", "VALLY_TEST_TIME_LIMIT_SECS"];

fn harness_config(overrides: &std::collections::HashMap<String, String>, lock: &Path, static_dir: &Path) -> server::config::Config {
    let parent = lock.parent().unwrap();
    let path = |p: &Path| p.display().to_string();
    let value = |key: &str| overrides.get(key).map(String::as_str);
    let mut vars: std::collections::BTreeMap<String, String> = [
        ("VALLY_LOCK_PATH", path(lock)),
        ("VALLY_TOKEN_PATH", path(&token_path(lock))),
        ("VALLY_KIWOOM_KEY_PATH", path(&lock.with_file_name("kiwoom-key.json"))),
        ("VALLY_DB_PATH", path(&parent.join("vally.db"))),
        ("VALLY_SCREENER_DB_PATH", path(&parent.join("screener.duckdb"))),
        ("VALLY_STATIC_DIR", path(static_dir)),
        ("VALLY_BIND", format!("{}:0", value("SERVER_BIND_IP").unwrap_or("127.0.0.1"))),
        ("VALLY_LOG", "server=info,broker_io=info".into()),
        ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1".into()),
        ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1".into()),
        ("VALLY_KIS_BASE_URL", "http://127.0.0.1:1".into()),
        ("VALLY_KIS_WS_URL", "ws://127.0.0.1:1".into()),
        ("VALLY_PUBLIC_IP_URL", "http://127.0.0.1:1".into()),
        ("VALLY_NAVER_BASE_URL", "http://127.0.0.1:1".into()),
        ("VALLY_KRX_BASE_URL", "http://127.0.0.1:1".into()),
        ("VALLY_KIS_MASTER_BASE_URL", "http://127.0.0.1:1".into()),
        ("VALLY_ETF_COLLECT", "off".into()),
        ("VALLY_KIWOOM_THEMES_COLLECT", "off".into()),
        ("VALLY_ETF_CALL_SPACING_MILLIS", "1".into()),
        ("VALLY_DUCKDB_THREADS", "1".into()),
        ("VALLY_SYMBOL_READY_WAIT_MILLIS", "50".into()),
        ("VALLY_SCREENER_UPDATE_ON_START", "off".into()),
        ("VALLY_CLOCK_START", DEFAULT_CLOCK_START.into()),
    ].into_iter().map(|(key, value)| (key.to_owned(), value)).collect();
    let (key_name, secret_name) = if value("VALLY_KIWOOM_ENV") == Some("mock") { ("VALLY_KIWOOM_MOCK_APP_KEY", "VALLY_KIWOOM_MOCK_APP_SECRET") } else { ("VALLY_KIWOOM_APP_KEY", "VALLY_KIWOOM_APP_SECRET") };
    vars.insert(key_name.into(), APP_KEY.into());
    vars.insert(secret_name.into(), APP_SECRET.into());
    vars.extend(overrides.iter().filter(|(key, _)| !HARNESS_ONLY.contains(&key.as_str())).map(|(key, value)| (key.clone(), value.clone())));
    if overrides.get("VALLY_CLOCK_START").is_some_and(String::is_empty) {
        vars.remove("VALLY_CLOCK_START");
    }
    if value(key_name) == Some("") { vars.insert(secret_name.into(), String::new()); }
    server::config::Config::from_values(vars).unwrap().0
}

