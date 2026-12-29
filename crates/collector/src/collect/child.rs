use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::mpsc::Receiver;
use std::time::Duration;

use rustix::process::{Signal, getppid, set_parent_process_death_signal};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use super::config::{Variables, process_variables};
use super::link::{ChildLink, Commands, Events, Incoming, LoopProgress};
use super::output::{Output, Throughput};
use super::registry::Registry;
use super::session::{Finish, Halt, Session, SessionParts, SystemWallClock, Timings, Tokens, WallClock};
use super::start::{KIWOOM_WS_URL, exit_status, forward_termination_signals, init_logging};
use super::ws::{Connector, WebSocketConnector};
use crate::protocol::{Command, Event, HEARTBEAT_EVERY, KeyName, ProtocolError, SessionState, encode_line, parse_command};
use crate::shared::{HubTapSetting, LiveTapConfig, spawn_live_tap};

pub const WS_URL_VARIABLE: &str = "VALLY_COLLECTOR_WS_URL";
pub const CLOCK_START_VARIABLE: &str = "VALLY_CLOCK_START";
pub const HEARTBEAT_MS_VARIABLE: &str = "VALLY_TEST_HEARTBEAT_MS";
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "[::1]"];

pub struct ChildParts {
    pub key: KeyName,
    pub data_dir: PathBuf,
    pub connector: Arc<dyn Connector>,
    pub wall_clock: Arc<dyn WallClock>,
    pub timings: Timings,
    pub commands: Commands,
    pub events: Events,
    pub shutdown: watch::Receiver<bool>,
    pub tap: LiveTapConfig,
}

pub async fn run_session(parts: ChildParts) -> Finish {
    run_session_with_heartbeat(parts, HEARTBEAT_EVERY).await
}

async fn run_session_with_heartbeat(parts: ChildParts, heartbeat_every: Duration) -> Finish {
    let ChildParts { key, data_dir, connector, wall_clock, timings, commands, events, shutdown, tap } = parts;
    if let Err(error) = std::fs::create_dir_all(data_dir.join("raw")) {
        let halt = Halt::Output(error);
        events.halted(&halt.reason(), halt.action());
        return Finish::Halted(halt);
    }
    let output = Output::for_key(data_dir, key.clone());
    let (state, observed_state) = watch::channel(SessionState::WaitingForToken);
    let progress = Arc::new(LoopProgress::new());
    let heartbeat = tokio::spawn(heartbeat_with_interval(events.clone(), output.throughput(), observed_state, progress.clone(), HEARTBEAT_EVERY * 2, heartbeat_every));
    let (tap_feed, tap_worker) = match spawn_live_tap(tap, key, wall_clock.clone()) {
        Some((feed, worker)) => (Some(feed), Some(worker)),
        None => (None, None),
    };
    let session = Session::new(SessionParts {
        tokens: Tokens::supplied(),
        registry: Registry::default(),
        output,
        connector,
        wall_clock,
        timings,
        shutdown,
        child: Some(ChildLink { commands, events, state, progress }),
        tap: tap_feed,
    });
    let finish = session.run().await;
    heartbeat.abort();
    let _ = heartbeat.await;
    if let Some(worker) = tap_worker {
        worker.finish().await;
    }
    finish
}

#[cfg(test)]
pub(super) async fn heartbeat(
    events: Events,
    throughput: Arc<Throughput>,
    state: watch::Receiver<SessionState>,
    progress: Arc<LoopProgress>,
    stall_limit: Duration,
) {
    heartbeat_with_interval(events, throughput, state, progress, stall_limit, HEARTBEAT_EVERY).await;
}

async fn heartbeat_with_interval(
    events: Events,
    throughput: Arc<Throughput>,
    state: watch::Receiver<SessionState>,
    progress: Arc<LoopProgress>,
    stall_limit: Duration,
    every: Duration,
) {
    let mut tick = interval_at(Instant::now() + every, every);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        if progress.elapsed() < stall_limit {
            let (frames, bytes) = throughput.take();
            events.heartbeat(frames, bytes, *state.borrow());
        }
    }
}

pub fn write_events(events: Receiver<Event>, mut out: impl Write) {
    let mut broken = false;
    for event in events {
        if broken {
            continue;
        }
        if let Err(error) = out.write_all(encode_line(&event).as_bytes()).and_then(|()| out.flush()) {
            eprintln!("collect: 사건을 stdout에 쓰지 못했습니다: {error}");
            broken = true;
        }
    }
}

pub fn read_commands(input: impl BufRead, sink: &mpsc::UnboundedSender<Incoming>) {
    for line in input.lines() {
        let incoming = match line {
            Ok(line) => parse_command(&line),
            Err(_) => Err(ProtocolError::Unreadable),
        };
        let last = !matches!(&incoming, Ok(command) if *command != Command::Shutdown);
        if sink.send(incoming).is_err() || last {
            return;
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParentWatch {
    Armed,
    ParentGone,
}

pub fn die_with_parent() -> io::Result<ParentWatch> {
    let parent = getppid();
    set_parent_process_death_signal(Some(Signal::TERM))?;
    Ok(if getppid() == parent { ParentWatch::Armed } else { ParentWatch::ParentGone })
}

pub fn guard_parent(name: &str) -> Option<ExitCode> {
    match die_with_parent() {
        Ok(ParentWatch::Armed) => None,
        Ok(ParentWatch::ParentGone) => {
            eprintln!("{name}: 데몬이 이미 끝났습니다. 시작하지 않고 끝납니다");
            Some(ExitCode::SUCCESS)
        }
        Err(error) => {
            eprintln!("{name}: 부모 종료 신호를 걸지 못했습니다: {error}");
            Some(ExitCode::FAILURE)
        }
    }
}

pub struct Linked {
    pub commands: Commands,
    pub events: Events,
    pub shutdown: watch::Receiver<bool>,
}

pub fn run_linked<Fut: Future<Output = ExitCode>>(name: &str, body: impl FnOnce(Linked) -> Fut) -> ExitCode {
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("{name}: 실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::from(2);
        }
    };
    let (event_sink, event_source) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || write_events(event_source, io::stdout().lock()));
    let events = Events::to(event_sink);
    let (command_sink, commands): (mpsc::UnboundedSender<Incoming>, Commands) = mpsc::unbounded_channel();
    std::thread::spawn(move || read_commands(io::stdin().lock(), &command_sink));
    let (stop, shutdown) = watch::channel(false);
    let code = runtime.block_on(async {
        tokio::spawn(forward_termination_signals(stop));
        body(Linked { commands, events: events.clone(), shutdown }).await
    });
    drop(events);
    runtime.shutdown_background();
    let _ = writer.join();
    code
}

pub fn connector(variables: &Variables) -> Result<WebSocketConnector, String> {
    let Some(url) = variables.get(WS_URL_VARIABLE).filter(|url| !url.is_empty()) else {
        return Ok(WebSocketConnector::new(KIWOOM_WS_URL));
    };
    if is_loopback_ws(url) {
        Ok(WebSocketConnector::new(url.clone()))
    } else {
        Err(format!("{WS_URL_VARIABLE}는 ws://127.0.0.1, ws://localhost, ws://[::1] 주소만 받습니다. 토큰을 밖으로 보내지 않기 위해서입니다"))
    }
}

pub fn is_loopback_ws(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("ws://") else {
        return false;
    };
    if rest.contains('#') {
        return false;
    }
    let authority = rest.split(['/', '?']).next().unwrap_or_default();
    if authority.contains(['@', '\\']) {
        return false;
    }
    let (host, port) = match authority.strip_prefix('[') {
        Some(inside) => match inside.split_once(']') {
            Some((address, "")) => (format!("[{address}]"), None),
            Some((address, tail)) => match tail.strip_prefix(':') {
                Some(port) => (format!("[{address}]"), Some(port)),
                None => return false,
            },
            None => return false,
        },
        None => match authority.split_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        },
    };
    let port_ok = port.is_none_or(|port| !port.is_empty() && port.bytes().all(|digit| digit.is_ascii_digit()) && port.parse::<u16>().is_ok());
    port_ok && LOOPBACK_HOSTS.contains(&host.as_str())
}

pub fn clock_start(variables: &Variables) -> Result<Option<domain::KstTime>, String> {
    let Some(text) = variables.get(CLOCK_START_VARIABLE).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if !variables.get(WS_URL_VARIABLE).filter(|url| !url.is_empty()).is_some_and(|url| is_loopback_ws(url)) {
        return Err(format!("{CLOCK_START_VARIABLE}는 루프백 {WS_URL_VARIABLE}와만 쓸 수 있습니다"));
    }
    broker_io::kiwoom::wire::parse_kst_datetime(text)
        .map(Some)
        .ok_or_else(|| format!("{CLOCK_START_VARIABLE}는 KST YYYYMMDDHHMMSS입니다: {text}"))
}

pub fn heartbeat_every(variables: &Variables) -> Result<Duration, String> {
    let Some(text) = variables.get(HEARTBEAT_MS_VARIABLE).filter(|value| !value.is_empty()) else {
        return Ok(HEARTBEAT_EVERY);
    };
    if !variables.get(WS_URL_VARIABLE).filter(|url| !url.is_empty()).is_some_and(|url| is_loopback_ws(url)) {
        return Err(format!("{HEARTBEAT_MS_VARIABLE}는 루프백 {WS_URL_VARIABLE}와만 쓸 수 있습니다"));
    }
    let millis: u64 = text.parse().map_err(|_| format!("{HEARTBEAT_MS_VARIABLE}는 밀리초 양의 정수입니다: {text}"))?;
    if millis == 0 {
        return Err(format!("{HEARTBEAT_MS_VARIABLE}는 1 이상이어야 합니다: {text}"));
    }
    Ok(Duration::from_millis(millis))
}

pub fn run(key: KeyName, data_dir: PathBuf, shared_dir: Option<PathBuf>, hub_tap_dir: Option<PathBuf>) -> ExitCode {
    init_logging();
    match die_with_parent() {
        Ok(ParentWatch::Armed) => {}
        Ok(ParentWatch::ParentGone) => {
            eprintln!("collect: 데몬이 이미 끝났습니다. 시작하지 않고 끝납니다");
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("collect: 부모 종료 신호를 걸지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    }
    let variables = process_variables();
    let connector = match connector(&variables) {
        Ok(connector) => connector,
        Err(message) => {
            eprintln!("collect: {message}");
            return ExitCode::from(2);
        }
    };
    let clock_start = match clock_start(&variables) {
        Ok(start) => start,
        Err(message) => {
            eprintln!("collect: {message}");
            return ExitCode::from(2);
        }
    };
    let heartbeat_interval = match heartbeat_every(&variables) {
        Ok(interval) => interval,
        Err(message) => {
            eprintln!("collect: {message}");
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("collect: 실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let (event_sink, event_source) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || write_events(event_source, io::stdout().lock()));
    let events = Events::to(event_sink);
    events.emit(Event::Hello { key: key.clone(), pid: std::process::id() });
    let (command_sink, commands) = mpsc::unbounded_channel();
    std::thread::spawn(move || read_commands(io::stdin().lock(), &command_sink));
    let (stop, shutdown) = watch::channel(false);
    let finish = runtime.block_on(async {
        tokio::spawn(forward_termination_signals(stop));
        let wall_clock: Arc<dyn WallClock> = match clock_start {
            None => Arc::new(SystemWallClock),
            Some(start) => {
                tracing::warn!(%start, "시험용 시계로 켭니다({CLOCK_START_VARIABLE})");
                Arc::new(market_time::Clock::fake(start))
            }
        };
        let tap = shared_dir
            .map_or_else(LiveTapConfig::none, |dir| LiveTapConfig::for_shared_dir(dir, &key))
            .with_hub(hub_tap_dir.map(|dir| HubTapSetting { dir, events: events.clone() }))
            .with_events(events.clone());
        run_session_with_heartbeat(
            ChildParts {
                key,
                data_dir,
                connector: Arc::new(connector),
                wall_clock,
                timings: Timings::default(),
                commands,
                events: events.clone(),
                shutdown,
                tap,
            },
            heartbeat_interval,
        )
        .await
    });
    drop(events);
    runtime.shutdown_background();
    let _ = writer.join();
    if let Finish::Halted(halt) = &finish {
        eprintln!("collect: 멈췄습니다. {}\n할 일: {}", halt.reason(), halt.action());
    }
    ExitCode::from(exit_status(&finish))
}
