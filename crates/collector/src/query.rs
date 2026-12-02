use std::io;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use rest_pool::{Health, LaneSpec, PoolSettings, RestPool};
use server::clock::Clock;
use server::kiwoom::transport::{ReqwestTransport, Transport};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use crate::args::{ArgSpec, Arguments};
use crate::collect::child::{ParentWatch, die_with_parent, read_commands, write_events};
use crate::collect::config::process_variables;
use crate::collect::link::{Commands, Events, Incoming};
use crate::collect::start::{forward_termination_signals, init_logging};
use crate::protocol::{Command, Event, HEARTBEAT_EVERY, KeyName, LaneHealth, LaneLine, QueryLane};
use crate::supervise::rest_base_url;

pub const QUERY_POOL_NAME: &str = "query-pool";
const TOKEN_FILE_POLL: Duration = Duration::from_secs(1);

pub fn pool_name() -> KeyName {
    KeyName::parse(QUERY_POOL_NAME).expect("조회 풀 이름은 키 이름 규칙을 지킨다")
}

pub struct QueryParts {
    pub transport: Arc<dyn Transport>,
    pub clock: Clock,
    pub settings: PoolSettings,
    pub commands: Commands,
    pub events: Events,
    pub shutdown: watch::Receiver<bool>,
}

struct Serving {
    lanes: Vec<QueryLane>,
    pool: Arc<RestPool>,
    follower: JoinHandle<()>,
}

impl Serving {
    fn start(lanes: Vec<QueryLane>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> Serving {
        let specs = lanes.iter().map(|lane| LaneSpec { name: lane.name.as_str().to_owned(), token_path: lane.token_path.clone(), credential: lane.credential.clone() }).collect();
        let pool = Arc::new(RestPool::new(specs, transport, clock, settings));
        pool.refresh_tokens();
        let follower = tokio::spawn({
            let pool = pool.clone();
            async move { pool.follow_token_files(TOKEN_FILE_POLL).await }
        });
        Serving { lanes, pool, follower }
    }

    fn lines(&self) -> Vec<LaneLine> {
        self.lanes
            .iter()
            .zip(self.pool.report())
            .map(|(lane, report)| LaneLine { name: lane.name.clone(), health: lane_health(report.health), in_flight: u32::try_from(report.in_flight).unwrap_or(u32::MAX) })
            .collect()
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.follower.abort();
    }
}

fn lane_health(health: Health) -> LaneHealth {
    match health {
        Health::Open => LaneHealth::Open,
        Health::Cooling { until } => LaneHealth::Cooling { until: until.unix() },
        Health::Probing => LaneHealth::Probing,
        Health::NoToken => LaneHealth::NoToken,
        Health::Halted => LaneHealth::Halted,
    }
}

fn lanes_event(serving: Option<&Serving>) -> Event {
    Event::Lanes { lanes: serving.map(Serving::lines).unwrap_or_default() }
}

pub async fn run_query(parts: QueryParts) {
    let QueryParts { transport, clock, settings, mut commands, events, mut shutdown } = parts;
    events.emit(Event::Hello { key: pool_name(), pid: std::process::id() });
    let mut heartbeat = interval_at(Instant::now() + HEARTBEAT_EVERY, HEARTBEAT_EVERY);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut serving: Option<Serving> = None;
    loop {
        tokio::select! {
            _ = shutdown.wait_for(|stop| *stop) => break,
            incoming = commands.recv() => match incoming {
                None | Some(Ok(Command::Shutdown)) => break,
                Some(Err(error)) => tracing::warn!(%error, "읽을 수 없는 명령을 건너뜁니다"),
                Some(Ok(Command::Lanes { lanes })) => {
                    if serving.as_ref().is_none_or(|serving| serving.lanes != lanes) {
                        serving = Some(Serving::start(lanes, transport.clone(), clock.clone(), settings));
                    }
                    events.emit(lanes_event(serving.as_ref()));
                }
                Some(Ok(Command::Token { .. } | Command::Assign { .. } | Command::Register(_) | Command::Unregister(_))) => {
                    tracing::warn!("조회 풀 자식은 차선 명령만 받습니다");
                }
            },
            _ = heartbeat.tick() => events.emit(lanes_event(serving.as_ref())),
        }
    }
}

const SPEC: ArgSpec = ArgSpec { value_options: &[], flag_options: &["child"] };

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("query: {message}");
    ExitCode::from(2)
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &SPEC) {
        Ok(arguments) => arguments,
        Err(error) => return fail(error),
    };
    if !arguments.flag("child") {
        return fail("query는 --child로만 뜹니다. 데몬이 띄웁니다");
    }
    init_logging();
    match die_with_parent() {
        Ok(ParentWatch::Armed) => {}
        Ok(ParentWatch::ParentGone) => {
            eprintln!("query: 데몬이 이미 끝났습니다. 시작하지 않고 끝납니다");
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("query: 부모 종료 신호를 걸지 못했습니다: {error}");
            return ExitCode::FAILURE;
        }
    }
    let rest_url = match rest_base_url(&process_variables()) {
        Ok(url) => url,
        Err(message) => return fail(message),
    };
    let transport = match ReqwestTransport::new(rest_url) {
        Ok(transport) => transport,
        Err(error) => return fail(format_args!("HTTP 클라이언트를 만들지 못했습니다: {error}")),
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return fail(format_args!("실행 환경을 만들지 못했습니다: {error}")),
    };
    let (event_sink, event_source) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || write_events(event_source, io::stdout().lock()));
    let events = Events::to(event_sink);
    let (command_sink, commands): (mpsc::UnboundedSender<Incoming>, Commands) = mpsc::unbounded_channel();
    std::thread::spawn(move || read_commands(io::stdin().lock(), &command_sink));
    let (stop, shutdown) = watch::channel(false);
    runtime.block_on(async {
        tokio::spawn(forward_termination_signals(stop));
        run_query(QueryParts { transport: Arc::new(transport), clock: Clock::system(), settings: PoolSettings::default(), commands, events: events.clone(), shutdown }).await;
    });
    drop(events);
    runtime.shutdown_background();
    let _ = writer.join();
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use futures::future::BoxFuture;
    use server::instance::InstanceLock;
    use server::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
    use server::kiwoom::transport::{HttpRequest, HttpResponse, TransportError};

    use super::*;

    struct NoKiwoom;

    impl Transport for NoKiwoom {
        fn send(&self, _: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            panic!("차선 상태 보고는 키움을 부르지 않는다")
        }
    }

    fn lane(root: &Path, name: &str) -> QueryLane {
        QueryLane { name: KeyName::parse(name).unwrap(), token_path: root.join(name).join("token.json"), credential: credential_id(&format!("FAKE-APPKEY-{name}")) }
    }

    fn write_token(lane: &QueryLane) {
        let lock = InstanceLock::acquire(&lane.token_path.with_file_name("collector.lock")).unwrap();
        let saved = Saved {
            credential: Some(lane.credential.clone()),
            token: Some(SavedToken { value: format!("FAKE-TOKEN-{}", lane.name), expires_dt: "20991231000000".to_owned(), issued_at: 1_796_000_000 }),
            last_request_at: 1_796_000_000,
            ..Saved::default()
        };
        TokenFile::new(lane.token_path.clone(), &lock).save(&saved).unwrap();
    }

    fn healths(event: &Event) -> Vec<(String, LaneHealth)> {
        let Event::Lanes { lanes } = event else { panic!("차선 보고가 아니다: {event:?}") };
        lanes.iter().map(|line| (line.name.to_string(), line.health)).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn the_child_says_hello_then_reports_each_lane_and_follows_new_token_files() {
        let root = tempfile::tempdir().unwrap();
        let (first, second) = (lane(root.path(), "collect-01"), lane(root.path(), "collect-02"));
        write_token(&first);
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(server::clock::kst(domain::KstDate::new(2026, 12, 2).unwrap(), 10, 0, 0));
        let child = tokio::spawn(run_query(QueryParts { transport: Arc::new(NoKiwoom), clock, settings: PoolSettings::default(), commands, events: Events::to(event_sink), shutdown }));
        tokio::time::sleep(Duration::from_millis(10)).await;
        assert!(matches!(event_source.try_recv().unwrap(), Event::Hello { key, .. } if key == pool_name()));
        command_sink.send(Ok(Command::Lanes { lanes: vec![first.clone(), second.clone()] })).unwrap();
        tokio::time::sleep(Duration::from_millis(10)).await;
        let open = LaneHealth::Open;
        assert_eq!(healths(&event_source.try_recv().unwrap()), [("collect-01".to_owned(), open), ("collect-02".to_owned(), LaneHealth::NoToken)]);
        write_token(&second);
        tokio::time::sleep(HEARTBEAT_EVERY).await;
        let latest = event_source.try_iter().last().unwrap();
        assert_eq!(healths(&latest), [("collect-01".to_owned(), open), ("collect-02".to_owned(), open)], "데몬이 새로 쓴 토큰 파일을 따라간다");
        stop.send(true).unwrap();
        child.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_child_reports_no_lanes_until_the_daemon_hands_them_over_and_ignores_other_commands() {
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (_stop, shutdown) = watch::channel(false);
        let child = tokio::spawn(run_query(QueryParts { transport: Arc::new(NoKiwoom), clock: Clock::system(), settings: PoolSettings::default(), commands, events: Events::to(event_sink), shutdown }));
        command_sink.send(Ok(Command::Assign { date: 20261202, jobs: Vec::new() })).unwrap();
        tokio::time::sleep(HEARTBEAT_EVERY + Duration::from_millis(10)).await;
        let events: Vec<Event> = event_source.try_iter().collect();
        assert!(matches!(events.as_slice(), [Event::Hello { .. }, Event::Lanes { lanes }] if lanes.is_empty()), "{events:?}");
        command_sink.send(Ok(Command::Shutdown)).unwrap();
        child.await.unwrap();
    }
}
