use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use domain::KstDate;
use rest_pool::{CoolingCause, Health, LaneReport, LaneSpec, PoolSettings, PooledSource, RestPool};
use broker_io::instance::InstanceLock;
use server::market_overview::KiwoomOverview;
use server::rankings::KiwoomRankings;
use server::shared_reads::OperatorMarket;
use shared_reads::{Reads, ReadsConfig};
use market_time::Clock;
use shared_data::Broker;
use broker_io::kiwoom::transport::{ReqwestTransport, Transport};
use axum::Router;
use axum::http::{HeaderName, HeaderValue};
use axum::response::Response;
use broker_io::market_source::health::HealthPhase;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tower::ServiceExt;
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use crate::args::{ArgSpec, Arguments};
use crate::collect::child::{Linked, guard_parent, run_linked};
use crate::collect::config::process_variables;
use crate::collect::link::{Commands, Events};
use crate::collect::start::init_logging;
use crate::protocol::{Command, Event, HEARTBEAT_EVERY, KeyName, LaneCooling, LaneHealth, LaneLine, QueryLane};
use health::{SOURCE_HEALTH_HEADER, SourceMonitor, header_value};
use crate::shared::{AssignedJob, JobLoop, JobName, LoopStats, Market, Slice};
use crate::supervise::{StatusSocket, rest_base_url};

mod health;
mod screener_answer;
pub mod screener_wire;

pub const QUERY_POOL_NAME: &str = "query-pool";
const TOKEN_FILE_POLL: Duration = Duration::from_secs(1);
const STATS_EVERY: Duration = Duration::from_secs(60);
const SOURCE_OBSERVE_EVERY: Duration = Duration::from_secs(1);
const SHARED_POLL: Duration = Duration::from_secs(1);
const SNAPSHOT_STALE_LIMIT: Duration = Duration::from_secs(120);
const LATEST_REUSE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone)]
pub struct Answer {
    pub socket: PathBuf,
    pub hoga_dir: Option<PathBuf>,
}

struct Prepared {
    reads: Arc<Reads>,
    config: ReadsConfig,
    pool: Arc<RestPool>,
}

impl Prepared {
    async fn read(answer: &Answer, pool: &Arc<RestPool>, shared_dir: &Path, clock: &Clock) -> Result<Prepared, String> {
        let config = ReadsConfig { shared_dir: shared_dir.to_owned(), poll: SHARED_POLL, financial_db: None, screener_db: None, snapshot_stale_limit: SNAPSHOT_STALE_LIMIT, etf: None, hoga_dir: answer.hoga_dir.clone(), archive_dir: None, query: None, latest_reuse: LATEST_REUSE };
        let market = OperatorMarket::Sources { market: Arc::new(PooledSource::new(pool.clone())), overview: Arc::new(KiwoomOverview::new(pool.clone())), themes: Some(Arc::new(pool.clone())), news: Some(Arc::new(pool.clone())), rankings: Some(Arc::new(KiwoomRankings::new(pool.clone()))) };
        let reads = Reads::with_market(&config, clock.clone(), Some(market)).map_err(|error| error.to_string())?;
        reads.refresh(shared_dir).await;
        Ok(Prepared { reads, config, pool: pool.clone() })
    }

    fn start(self) -> (Vec<JoinHandle<()>>, Router) {
        (self.reads.start(&self.config), self.reads.router(None).merge(screener_answer::router(self.pool.clone())).merge(crate::history::answer::router(self.pool)))
    }
}

struct Answering {
    socket: PathBuf,
    current: Arc<RwLock<Router>>,
    tasks: Vec<JoinHandle<()>>,
    server: JoinHandle<()>,
    _lock: InstanceLock,
}

impl Answering {
    fn open(answer: &Answer, prepared: Prepared, health: watch::Receiver<Option<HealthPhase>>) -> Result<Answering, String> {
        let socket = StatusSocket::bind(&answer.socket).map_err(|error| format!("조회 소켓 {}을 열지 못했습니다: {error}", answer.socket.display()))?;
        let (listener, socket, lock) = socket.into_parts();
        let (tasks, router) = prepared.start();
        let current = Arc::new(RwLock::new(router));
        let dispatch = Router::new().fallback({
            let current = current.clone();
            move |request: axum::extract::Request| {
                let router = current.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
                let health = health.clone();
                async move { with_source_health(router.oneshot(request).await.unwrap_or_else(|never| match never {}), &health) }
            }
        });
        let server = tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, dispatch).await {
                tracing::error!(%error, "조회 소켓 서빙이 멈췄습니다");
            }
        });
        tracing::info!(socket = %socket.display(), "조회 소켓에서 답합니다");
        Ok(Answering { socket, current, tasks, server, _lock: lock })
    }

    fn replace(&mut self, prepared: Prepared) {
        let (tasks, router) = prepared.start();
        *self.current.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = router;
        for task in std::mem::replace(&mut self.tasks, tasks) {
            task.abort();
        }
    }
}

impl Drop for Answering {
    fn drop(&mut self) {
        self.server.abort();
        for task in &self.tasks {
            task.abort();
        }
        let _ = std::fs::remove_file(&self.socket);
    }
}

pub fn pool_name() -> KeyName {
    KeyName::parse(QUERY_POOL_NAME).expect("조회 풀 이름은 키 이름 규칙을 지킨다")
}

pub struct QueryParts {
    pub transport: Arc<dyn Transport>,
    pub clock: Clock,
    pub settings: PoolSettings,
    pub shared_dir: PathBuf,
    pub answer: Option<Answer>,
    pub commands: Commands,
    pub events: Events,
    pub shutdown: watch::Receiver<bool>,
}

fn with_source_health(mut response: Response, health: &watch::Receiver<Option<HealthPhase>>) -> Response {
    let phase = *health.borrow();
    if let Some(phase) = phase
        && let Ok(value) = HeaderValue::from_str(&header_value(phase))
    {
        response.headers_mut().insert(HeaderName::from_static(SOURCE_HEALTH_HEADER), value);
    }
    response
}

struct Serving {
    lanes: Vec<QueryLane>,
    pool: Arc<RestPool>,
    follower: JoinHandle<()>,
    monitor: SourceMonitor,
}

impl Serving {
    fn start(lanes: Vec<QueryLane>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> Serving {
        let specs = lanes.iter().map(|lane| LaneSpec { name: lane.name.as_str().to_owned(), token_path: lane.token_path.clone(), credential: lane.credential.clone() }).collect();
        let pool = Arc::new(RestPool::new(specs, transport, clock.clone(), settings));
        pool.refresh_tokens();
        let follower = tokio::spawn({
            let pool = pool.clone();
            async move { pool.follow_token_files(TOKEN_FILE_POLL).await }
        });
        Serving { lanes, pool, follower, monitor: SourceMonitor::new(Instant::now().into_std()) }
    }

    fn observe_source(&mut self) -> Option<HealthPhase> {
        self.monitor.observe(&self.pool.report(), Instant::now().into_std());
        self.monitor.phase()
    }

    fn source_event(&self, clock: &Clock) -> Option<Event> {
        self.monitor.line(Instant::now().into_std(), clock.now().unix()).map(Event::Source)
    }

    fn lines(&self) -> Vec<LaneLine> {
        self.lanes
            .iter()
            .zip(self.pool.report())
            .map(|(lane, report)| LaneLine {
                name: lane.name.clone(),
                health: lane_health(&report),
                in_flight: count(report.in_flight),
                stopped_paths: count(report.stopped_paths),
                path_gates: count(report.path_gates),
            })
            .collect()
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.follower.abort();
    }
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn lane_cooling(cause: Option<CoolingCause>) -> LaneCooling {
    match cause {
        Some(CoolingCause::RateLimited) => LaneCooling::RateLimited,
        Some(CoolingCause::UpstreamDown) => LaneCooling::UpstreamDown,
        Some(CoolingCause::Failing) | None => LaneCooling::Failing,
    }
}

fn lane_health(report: &LaneReport) -> LaneHealth {
    match report.health {
        Health::Open => LaneHealth::Open,
        Health::Cooling { until } => LaneHealth::Cooling { until: until.unix(), cause: lane_cooling(report.cooling_cause) },
        Health::Probing => LaneHealth::Probing,
        Health::NoToken => LaneHealth::NoToken,
        Health::Halted => LaneHealth::Halted,
    }
}

struct Jobs {
    date: u32,
    assigned: Vec<AssignedJob>,
    running: Vec<JoinHandle<()>>,
    stats: Vec<(JobName, Arc<LoopStats>)>,
}

impl Jobs {
    fn new(date: u32, assigned: Vec<AssignedJob>) -> Jobs {
        Jobs { date, assigned, running: Vec::new(), stats: Vec::new() }
    }

    fn stop(&mut self) {
        for task in self.running.drain(..) {
            task.abort();
        }
        self.stats.clear();
    }

    fn start(&mut self, pool: &Arc<RestPool>, shared_dir: &Path, clock: &Clock) {
        self.stop();
        let Some(day) = KstDate::parse_yyyymmdd(&self.date.to_string()) else {
            tracing::error!(date = self.date, "배정의 날짜를 읽지 못해 공용 일을 돌리지 않습니다");
            return;
        };
        for assigned in &self.assigned {
            let stats = Arc::new(LoopStats::default());
            self.stats.push((assigned.job, stats.clone()));
            let job_loop = JobLoop { job: assigned.job.job(), observation_date: day, period: Duration::from_secs(assigned.period_secs), slice: Slice::WHOLE, peers: vec![Broker::Kiwoom], options: assigned.options.clone() };
            let (pool, shared_dir, clock) = (pool.clone(), shared_dir.to_owned(), clock.clone());
            self.running.push(tokio::spawn(async move { job_loop.run(Market::Pool(&pool), &pool_name(), &shared_dir, &clock, &stats).await }));
        }
    }

    fn stats_event(&self) -> Option<Event> {
        (!self.stats.is_empty()).then(|| Event::JobStats { jobs: self.stats.iter().map(|(job, stats)| stats.report(*job)).collect() })
    }
}

impl Drop for Jobs {
    fn drop(&mut self) {
        self.stop();
    }
}

fn lanes_event(serving: Option<&Serving>) -> Event {
    Event::Lanes { lanes: serving.map(Serving::lines).unwrap_or_default() }
}

pub async fn run_query(parts: QueryParts) -> Result<(), String> {
    let QueryParts { transport, clock, settings, shared_dir, answer, mut commands, events, mut shutdown } = parts;
    events.emit(Event::Hello { key: pool_name(), pid: std::process::id() });
    let mut heartbeat = interval_at(Instant::now() + HEARTBEAT_EVERY, HEARTBEAT_EVERY);
    let mut stats_tick = interval_at(Instant::now() + STATS_EVERY, STATS_EVERY);
    let mut source_tick = interval_at(Instant::now() + SOURCE_OBSERVE_EVERY, SOURCE_OBSERVE_EVERY);
    for tick in [&mut heartbeat, &mut stats_tick, &mut source_tick] {
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    }
    let mut serving: Option<Serving> = None;
    let mut answering: Option<Answering> = None;
    let mut jobs: Option<Jobs> = None;
    let source_phase = watch::channel(None::<HealthPhase>).0;
    loop {
        let incoming = tokio::select! {
            _ = shutdown.wait_for(|stop| *stop) => break,
            incoming = commands.recv() => incoming,
            _ = heartbeat.tick() => {
                events.emit(lanes_event(serving.as_ref()));
                if let Some(event) = serving.as_ref().and_then(|serving| serving.source_event(&clock)) {
                    events.emit(event);
                }
                continue;
            }
            _ = source_tick.tick() => {
                if let Some(serving) = serving.as_mut() {
                    let phase = serving.observe_source();
                    if source_phase.send_replace(phase) != phase
                        && let Some(event) = serving.source_event(&clock)
                    {
                        events.emit(event);
                    }
                }
                continue;
            }
            _ = stats_tick.tick() => {
                if let Some(event) = jobs.as_ref().and_then(Jobs::stats_event) {
                    events.emit(event);
                }
                continue;
            }
        };
        match incoming {
            None | Some(Ok(Command::Shutdown)) => break,
            Some(Err(error)) => tracing::warn!(%error, "읽을 수 없는 명령을 건너뜁니다"),
            Some(Ok(Command::Lanes { lanes })) => {
                if serving.as_ref().is_none_or(|serving| serving.lanes != lanes) {
                    let started = Serving::start(lanes, transport.clone(), clock.clone(), settings);
                    if let Some(answer) = answer.as_ref() {
                        let prepared = Prepared::read(answer, &started.pool, &shared_dir, &clock).await?;
                        match answering.as_mut() {
                            Some(answering) => answering.replace(prepared),
                            None => answering = Some(Answering::open(answer, prepared, source_phase.subscribe())?),
                        }
                    }
                    if let Some(jobs) = jobs.as_mut() {
                        jobs.start(&started.pool, &shared_dir, &clock);
                    }
                    source_phase.send_replace(None);
                    serving = Some(started);
                }
                events.emit(lanes_event(serving.as_ref()));
            }
            Some(Ok(Command::Assign { date, jobs: assigned })) => {
                let mut assignment = Jobs::new(date, assigned);
                if let Some(serving) = serving.as_ref() {
                    assignment.start(&serving.pool, &shared_dir, &clock);
                }
                jobs = Some(assignment);
            }
            Some(Ok(Command::Token { .. } | Command::Register(_) | Command::Unregister(_) | Command::Renew)) => {
                tracing::warn!("조회 풀 자식은 차선과 배정 명령만 받습니다");
            }
        }
    }
    Ok(())
}

const SPEC: ArgSpec = ArgSpec { value_options: &["shared", "socket"], flag_options: &["child"] };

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
    let shared_dir = arguments.value("shared").map_or_else(|| arguments.data_dir().join("shared"), PathBuf::from);
    let answer = arguments.value("socket").map(|socket| Answer { socket: PathBuf::from(socket), hoga_dir: Some(arguments.data_dir()) });
    init_logging();
    if let Some(code) = guard_parent("query") {
        return code;
    }
    let rest_url = match rest_base_url(&process_variables()) {
        Ok(url) => url,
        Err(message) => return fail(message),
    };
    let transport = match ReqwestTransport::new(rest_url) {
        Ok(transport) => transport,
        Err(error) => return fail(format_args!("HTTP 클라이언트를 만들지 못했습니다: {error}")),
    };
    run_linked("query", |Linked { commands, events, shutdown }| async move {
        match run_query(QueryParts { transport: Arc::new(transport), clock: Clock::system(), settings: PoolSettings::default(), shared_dir, answer, commands, events, shutdown }).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                tracing::error!(%error, "조회 풀 자식을 끝냅니다");
                ExitCode::FAILURE
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use futures::future::BoxFuture;
    use crate::protocol::{SourceLine, SourcePhase};
    use broker_io::instance::InstanceLock;
    use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
    use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, TransportError};
    use shared_data::Broker;
    use tokio::sync::mpsc;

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
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 12, 2).unwrap(), 10, 0, 0));
        let child = tokio::spawn(run_query(QueryParts { transport: Arc::new(NoKiwoom), clock, settings: PoolSettings::default(), shared_dir: PathBuf::from("/nonexistent-shared"), answer: None, commands, events: Events::to(event_sink), shutdown }));
        tokio::time::sleep(Duration::from_millis(10)).await;
        assert!(matches!(event_source.try_recv().unwrap(), Event::Hello { key, .. } if key == pool_name()));
        command_sink.send(Ok(Command::Lanes { lanes: vec![first.clone(), second.clone()] })).unwrap();
        tokio::time::sleep(Duration::from_millis(10)).await;
        let open = LaneHealth::Open;
        assert_eq!(healths(&event_source.try_recv().unwrap()), [("collect-01".to_owned(), open), ("collect-02".to_owned(), LaneHealth::NoToken)]);
        write_token(&second);
        tokio::time::sleep(HEARTBEAT_EVERY).await;
        let latest = event_source.try_iter().filter(|event| matches!(event, Event::Lanes { .. })).last().unwrap();
        assert_eq!(healths(&latest), [("collect-01".to_owned(), open), ("collect-02".to_owned(), open)], "데몬이 새로 쓴 토큰 파일을 따라간다");
        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_child_reports_the_source_as_up_once_a_lane_is_open_and_never_before() {
        let root = tempfile::tempdir().unwrap();
        let only = lane(root.path(), "collect-01");
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 12, 2).unwrap(), 10, 0, 0));
        let child = tokio::spawn(run_query(QueryParts { transport: Arc::new(NoKiwoom), clock, settings: PoolSettings::default(), shared_dir: PathBuf::from("/nonexistent-shared"), answer: None, commands, events: Events::to(event_sink), shutdown }));
        command_sink.send(Ok(Command::Lanes { lanes: vec![only.clone()] })).unwrap();
        tokio::time::sleep(SOURCE_OBSERVE_EVERY * 2).await;
        assert!(event_source.try_iter().all(|event| !matches!(event, Event::Source(_))), "열린 차선이 없으면 원천 상태를 말하지 않는다");
        write_token(&only);
        tokio::time::sleep(HEARTBEAT_EVERY + SOURCE_OBSERVE_EVERY * 2).await;
        let sources: Vec<SourceLine> = event_source.try_iter().filter_map(|event| if let Event::Source(line) = event { Some(line) } else { None }).collect();
        assert!(!sources.is_empty() && sources.iter().all(|line| line.phase == SourcePhase::Up && line.lanes_down == 0), "{sources:?}");
        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
    }

    #[test]
    fn the_source_header_is_added_only_when_the_phase_is_known() {
        let (phase, health) = watch::channel(None::<HealthPhase>);
        let unknown = with_source_health(Response::new(axum::body::Body::empty()), &health);
        assert!(unknown.headers().get(SOURCE_HEALTH_HEADER).is_none());
        phase.send(Some(HealthPhase::Outage)).unwrap();
        let outage = with_source_health(Response::new(axum::body::Body::empty()), &health);
        assert_eq!(outage.headers().get(SOURCE_HEALTH_HEADER).unwrap(), "kiwoom=outage");
    }

    struct Answering(std::sync::Mutex<Vec<String>>);

    impl Transport for Answering {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            self.0.lock().unwrap().push(request.token.map(|token| token.expose().clone()).unwrap_or_default());
            Box::pin(async { Ok(HttpResponse { status: 200, next_key: None, body: r#"{"return_code":0,"return_msg":"정상"}"#.to_owned() }) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn assigned_jobs_wait_for_the_lanes_then_run_on_the_pool_and_report_their_stats() {
        let root = tempfile::tempdir().unwrap();
        let only = lane(root.path(), "collect-01");
        write_token(&only);
        let shared_dir = root.path().join("shared");
        let transport = Arc::new(Answering(std::sync::Mutex::default()));
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 12, 2).unwrap(), 10, 0, 0));
        let parts = QueryParts { transport: transport.clone(), clock, settings: PoolSettings::default(), shared_dir: shared_dir.clone(), answer: None, commands, events: Events::to(event_sink), shutdown };
        let child = tokio::spawn(run_query(parts));
        let probe = AssignedJob { job: JobName::Probe, slice_index: 0, slice_count: 1, period_secs: 30, options: serde_json::json!({"calls_per_tr": 1}), peers: vec![Broker::Kiwoom] };
        command_sink.send(Ok(Command::Assign { date: 20261202, jobs: vec![probe] })).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(transport.0.lock().unwrap().is_empty(), "차선이 오기 전에는 일을 돌리지 않는다");
        command_sink.send(Ok(Command::Lanes { lanes: vec![only.clone()] })).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let sent = transport.0.lock().unwrap().clone();
        assert_eq!(sent.len(), 2, "probe는 두 TR을 calls_per_tr번씩 부른다: {sent:?}");
        assert!(sent.iter().all(|token| token == "FAKE-TOKEN-collect-01"), "차선의 토큰으로 나간다");
        let written = shared_data::data_path(&shared_dir, shared_data::DataKind::Probe, "20261202", shared_data::SNAPSHOT_EXTENSION);
        assert!(written.exists(), "{}", written.display());
        tokio::time::sleep(STATS_EVERY).await;
        let stats = event_source.try_iter().find_map(|event| match event {
            Event::JobStats { jobs } => Some(jobs),
            _ => None,
        });
        assert!(stats.is_some_and(|jobs| jobs.iter().any(|stat| stat.job == JobName::Probe && stat.runs >= 1)));
        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
    }

    const NO_EVENT_LIMIT: Duration = Duration::from_secs(30);

    struct Charts(std::sync::Mutex<Vec<String>>);

    impl Transport for Charts {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            self.0.lock().unwrap().push(request.api_id.as_str().to_owned());
            let fixture = if request.api_id.as_str() == "ka90001" { "ka90001_synthetic" } else { "ka10081_005930_AL" };
            let path = format!("{}/../server/tests/fixtures/kiwoom/{fixture}.json", env!("CARGO_MANIFEST_DIR"));
            let mut body: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
            let fields = body.as_object_mut().unwrap();
            fields.remove("_headers");
            fields.remove("_source");
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(200)).await;
                Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() })
            })
        }
    }

    fn write_symbols(shared_dir: &Path) {
        use shared_data::{DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
        let row = ListedRow { code: "005930".into(), name: "삼성전자".into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() };
        let day = domain::KstDate::new(2026, 11, 9).unwrap();
        let header = Header::new(DataKind::Symbols, day, 1_794_000_000, 1_794_000_000, vec![SourceKey { key_name: "query-pool".into(), broker: Broker::Kiwoom }]);
        write_snapshot_at(data_path(shared_dir, DataKind::Symbols, "20261109", "json"), header, SymbolsBody { rows: vec![row] }).unwrap();
    }

    async fn get(socket: &Path, target: &str) -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::UnixStream::connect(socket).await.unwrap();
        stream.write_all(format!("GET {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.unwrap();
        reply.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0)
    }

    #[tokio::test]
    async fn a_hundred_requests_for_one_series_over_the_socket_reach_kiwoom_once() {
        let root = tempfile::Builder::new().prefix("vq").tempdir_in("/tmp").unwrap();
        let only = lane(root.path(), "collect-01");
        write_token(&only);
        let shared_dir = root.path().join("shared");
        write_symbols(&shared_dir);
        let socket = root.path().join("run").join("query.sock");
        let transport = Arc::new(Charts(std::sync::Mutex::default()));
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let events = Arc::new(std::sync::Mutex::new(event_source));
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let answer = Answer { socket: socket.clone(), hoga_dir: None };
        let parts = QueryParts { transport: transport.clone(), clock, settings: PoolSettings::default(), shared_dir, answer: Some(answer), commands, events: Events::to(event_sink), shutdown };
        let child = tokio::spawn(run_query(parts));
        command_sink.send(Ok(Command::Lanes { lanes: vec![only] })).unwrap();
        next_answering(&events).await;
        let asks: Vec<_> = (0..100).map(|_| {
            let socket = socket.clone();
            tokio::spawn(async move { get(&socket, "/api/bars?symbol=005930&period=D&limit=20").await })
        }).collect();
        for ask in asks {
            assert_eq!(ask.await.unwrap(), 200);
        }
        assert_eq!(*transport.0.lock().unwrap(), ["ka10081"], "같은 시리즈 100건이 키움 조회 한 번을 같이 쓴다");
        assert_eq!(get(&socket, "/api/kiwoom-themes?days=1").await, 200, "키움 테마도 풀이 답한다");
        assert_eq!(transport.0.lock().unwrap().last().map(String::as_str), Some("ka90001"));
        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
        assert!(!socket.exists(), "자식이 끝나면 소켓 파일을 지운다");
    }

    struct Started {
        released: tokio::sync::oneshot::Receiver<()>,
        events: Arc<std::sync::Mutex<std::sync::mpsc::Receiver<Event>>>,
        socket: PathBuf,
        commands: mpsc::UnboundedSender<crate::collect::link::Incoming>,
        stop: watch::Sender<bool>,
        child: JoinHandle<Result<(), String>>,
    }

    fn start_answering(root: &Path, socket: PathBuf) -> Started {
        let shared_dir = root.join("shared");
        write_symbols(&shared_dir);
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (commands, incoming) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let answer = Answer { socket: socket.clone(), hoga_dir: None };
        let (_released, released) = tokio::sync::oneshot::channel();
        let transport = Arc::new(Watched { inner: Arc::new(Charts(std::sync::Mutex::default())), _released });
        let parts = QueryParts { transport, clock, settings: PoolSettings::default(), shared_dir, answer: Some(answer), commands: incoming, events: Events::to(event_sink), shutdown };
        Started { released, events: Arc::new(std::sync::Mutex::new(event_source)), socket, commands, stop, child: tokio::spawn(run_query(parts)) }
    }

    async fn next_answering(events: &Arc<std::sync::Mutex<std::sync::mpsc::Receiver<Event>>>) {
        let events = events.clone();
        let opened = tokio::task::spawn_blocking(move || {
            let events = events.lock().unwrap();
            loop {
                match events.recv_timeout(NO_EVENT_LIMIT) {
                    Ok(Event::Lanes { lanes }) if !lanes.is_empty() => return Ok(()),
                    Ok(_) => {}
                    Err(error) => return Err(error),
                }
            }
        });
        opened.await.unwrap().unwrap_or_else(|error| panic!("조회 소켓이 열렸다는 소식이 오지 않았다: {error}"));
    }

    struct Watched {
        inner: Arc<Charts>,
        _released: tokio::sync::oneshot::Sender<()>,
    }

    impl Transport for Watched {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            self.inner.send(request)
        }
    }

    #[tokio::test]
    async fn the_socket_opens_once_the_shared_files_are_read_and_stays_open_while_the_lanes_change() {
        use std::os::unix::fs::MetadataExt;
        let root = tempfile::Builder::new().prefix("vq").tempdir_in("/tmp").unwrap();
        let (first, second) = (lane(root.path(), "collect-01"), lane(root.path(), "collect-02"));
        write_token(&first);
        write_token(&second);
        let started = start_answering(root.path(), root.path().join("run").join("query.sock"));
        started.commands.send(Ok(Command::Lanes { lanes: vec![first.clone()] })).unwrap();
        next_answering(&started.events).await;
        assert_eq!(get(&started.socket, "/api/symbols/005930").await, 200, "소켓이 열리면 종목 사전은 이미 읽혀 있다");
        let opened = std::fs::metadata(&started.socket).unwrap().ino();
        started.commands.send(Ok(Command::Lanes { lanes: vec![first, second] })).unwrap();
        next_answering(&started.events).await;
        assert_eq!(get(&started.socket, "/api/symbols/005930").await, 200);
        assert_eq!(std::fs::metadata(&started.socket).unwrap().ino(), opened, "차선이 바뀌어도 소켓을 다시 열지 않는다");
        started.stop.send(true).unwrap();
        started.child.await.unwrap().unwrap();
        assert!(!started.socket.exists());
    }

    #[tokio::test]
    async fn a_socket_that_cannot_be_opened_ends_the_child_with_the_reason() {
        let root = tempfile::Builder::new().prefix("vq").tempdir_in("/tmp").unwrap();
        let only = lane(root.path(), "collect-01");
        write_token(&only);
        std::fs::write(root.path().join("blocker"), "").unwrap();
        let started = start_answering(root.path(), root.path().join("blocker").join("query.sock"));
        started.commands.send(Ok(Command::Lanes { lanes: vec![only] })).unwrap();
        let ended = tokio::time::timeout(Duration::from_secs(10), started.child).await.expect("소켓을 못 열면 자식이 끝난다").unwrap();
        assert!(ended.is_err_and(|reason| reason.contains("조회 소켓")));
        let released = tokio::time::timeout(Duration::from_secs(30), started.released).await.expect("읽기 작업도 차선의 대기열 작업도 남지 않는다");
        assert!(released.is_err(), "전송을 쥔 마지막 작업이 놓으면 보내는 쪽이 사라진다");
    }

    #[tokio::test(start_paused = true)]
    async fn the_child_reports_no_lanes_until_the_daemon_hands_them_over_and_ignores_other_commands() {
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (_stop, shutdown) = watch::channel(false);
        let child = tokio::spawn(run_query(QueryParts { transport: Arc::new(NoKiwoom), clock: Clock::system(), settings: PoolSettings::default(), shared_dir: PathBuf::from("/nonexistent-shared"), answer: None, commands, events: Events::to(event_sink), shutdown }));
        command_sink.send(Ok(Command::Assign { date: 20261202, jobs: Vec::new() })).unwrap();
        tokio::time::sleep(HEARTBEAT_EVERY + Duration::from_millis(10)).await;
        let events: Vec<Event> = event_source.try_iter().collect();
        assert!(matches!(events.as_slice(), [Event::Hello { .. }, Event::Lanes { lanes }] if lanes.is_empty()), "{events:?}");
        command_sink.send(Ok(Command::Shutdown)).unwrap();
        child.await.unwrap().unwrap();
    }

    struct NewsTransport {
        list_calls: std::sync::atomic::AtomicUsize,
        article_calls: std::sync::atomic::AtomicUsize,
    }

    impl NewsTransport {
        fn new() -> Self {
            Self {
                list_calls: std::sync::atomic::AtomicUsize::new(0),
                article_calls: std::sync::atomic::AtomicUsize::new(0),
            }
        }
    }

    impl Transport for NewsTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let api = request.api_id.as_str().to_owned();
            let payload: serde_json::Value = serde_json::from_str(request.body.expose()).unwrap_or(serde_json::Value::Null);
            let cont = request.cont.as_ref().map(|c| c.as_str().to_owned());
            let (body, next_key) = match api.as_str() {
                "ka07020" => {
                    self.list_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let stk_cd = payload["stk_cd"].as_str().unwrap_or("");
                    match (stk_cd, cont.as_deref()) {
                        ("", None) => (
                            serde_json::json!({
                                "return_code": 0,
                                "return_msg": "",
                                "result_list": [{
                                    "ssil": "20261109",
                                    "ctim": "091530",
                                    "nwck": "0001",
                                    "nwgbcd": "24",
                                    "ngbcd": "02",
                                    "stk_cd": "005930_AL",
                                    "nwobj": "All news headline",
                                    "nwissr": "PressA",
                                    "hnam": "Alpha"
                                }]
                            })
                            .to_string(),
                            None,
                        ),
                        ("005930", None) => (
                            serde_json::json!({
                                "return_code": 0,
                                "return_msg": "",
                                "result_list": [{
                                    "ssil": "20261109",
                                    "ctim": "091400",
                                    "nwck": "0002",
                                    "nwgbcd": "24",
                                    "ngbcd": "02",
                                    "stk_cd": "005930",
                                    "nwobj": "Samsung page 1",
                                    "nwissr": "PressB",
                                    "hnam": "Alpha"
                                }]
                            })
                            .to_string(),
                            Some("NEXT-1".to_owned()),
                        ),
                        ("005930", Some("NEXT-1")) => (
                            serde_json::json!({
                                "return_code": 0,
                                "return_msg": "",
                                "result_list": [{
                                    "ssil": "20261109",
                                    "ctim": "091000",
                                    "nwck": "0003",
                                    "nwgbcd": "24",
                                    "ngbcd": "02",
                                    "stk_cd": "005930",
                                    "nwobj": "Samsung page 2",
                                    "nwissr": "PressB",
                                    "hnam": "Alpha"
                                }]
                            })
                            .to_string(),
                            None,
                        ),
                        other => panic!("unexpected ka07020 request: {other:?}"),
                    }
                }
                "ka07021" => {
                    self.article_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    assert_eq!(payload["ssil"], "20261109");
                    assert_eq!(payload["nwck"], "0001");
                    assert_eq!(payload["nwgbcd"], "24");
                    assert_eq!(payload["ngbcd"], "02");
                    (
                        serde_json::json!({
                            "return_code": 0,
                            "return_msg": "",
                            "nwissr": "PressA",
                            "nwobj": "All news headline",
                            "nwbdy": "<p>Synthetic article body</p>"
                        })
                        .to_string(),
                        None,
                    )
                }
                other => panic!("unexpected api_id: {other}"),
            };
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                Ok(HttpResponse { status: 200, next_key, body })
            })
        }
    }

    async fn get_json(socket: &Path, target: &str) -> (u16, serde_json::Value) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::UnixStream::connect(socket).await.unwrap();
        stream.write_all(format!("GET {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        let status = head.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0);
        (status, serde_json::from_str(body).unwrap())
    }

    #[derive(Default)]
    struct RankingTransport {
        asked: std::sync::Mutex<Vec<(String, String)>>,
    }

    impl Transport for RankingTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            let payload: serde_json::Value = serde_json::from_str(request.body.expose()).unwrap();
            self.asked.lock().unwrap().push((request.api_id.as_str().to_owned(), payload["stex_tp"].as_str().unwrap_or_default().to_owned()));
            let body = include_str!("../../server/tests/fixtures/kiwoom/rank_ka10032.json").to_owned();
            Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body }) })
        }
    }

    async fn post_json(socket: &Path, target: &str, body: &serde_json::Value) -> (u16, serde_json::Value) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let body = body.to_string();
        let mut stream = tokio::net::UnixStream::connect(socket).await.unwrap();
        stream.write_all(format!("POST {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        (head.split_whitespace().nth(1).unwrap().parse().unwrap(), serde_json::from_str(body).unwrap())
    }

    #[tokio::test]
    async fn a_ranking_of_one_exchange_is_asked_from_kiwoom_over_the_socket() {
        let root = tempfile::Builder::new().prefix("vq-rank").tempdir_in("/tmp").unwrap();
        let only = lane(root.path(), "collect-01");
        write_token(&only);
        let shared_dir = root.path().join("shared");
        write_symbols(&shared_dir);
        let socket = root.path().join("run").join("query.sock");
        let transport = Arc::new(RankingTransport::default());
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let events = Arc::new(std::sync::Mutex::new(event_source));
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let answer = Answer { socket: socket.clone(), hoga_dir: None };
        let child = tokio::spawn(run_query(QueryParts { transport: transport.clone(), clock, settings: PoolSettings::default(), shared_dir, answer: Some(answer), commands, events: Events::to(event_sink), shutdown }));
        command_sink.send(Ok(Command::Lanes { lanes: vec![only] })).unwrap();
        next_answering(&events).await;
        for (venue, trigger) in [("krx", "user"), ("nxt", "refresh")] {
            let ranking = serde_json::json!({"kind": "tradeAmount", "market": "all", "venue": venue, "excludes": {"etfEtn": false, "preferred": false}, "excludeManaged": false});
            let (status, page) = post_json(&socket, "/api/rankings", &serde_json::json!({"ranking": ranking, "pages": 1, "trigger": trigger})).await;
            assert_eq!(status, 200, "{venue}: {page}");
            assert_eq!((page["rows"][0]["code"].as_str(), page["source"].as_str()), (Some("005930"), Some("kiwoom")), "{venue}: {page}");
        }
        assert_eq!(*transport.asked.lock().unwrap(), [("ka10032".to_owned(), "1".to_owned()), ("ka10032".to_owned(), "2".to_owned())]);
        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn concurrent_news_list_pagination_and_article_requests_over_the_socket_reach_kiwoom_once_each() {
        let root = tempfile::Builder::new().prefix("vq-news").tempdir_in("/tmp").unwrap();
        let only = lane(root.path(), "collect-01");
        write_token(&only);
        let shared_dir = root.path().join("shared");
        write_symbols(&shared_dir);
        let socket = root.path().join("run").join("query.sock");
        let transport = Arc::new(NewsTransport::new());
        let (event_sink, event_source) = std::sync::mpsc::channel();
        let events = Arc::new(std::sync::Mutex::new(event_source));
        let (command_sink, commands) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(market_time::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let answer = Answer { socket: socket.clone(), hoga_dir: None };
        let parts = QueryParts { transport: transport.clone(), clock, settings: PoolSettings::default(), shared_dir, answer: Some(answer), commands, events: Events::to(event_sink), shutdown };
        let child = tokio::spawn(run_query(parts));
        command_sink.send(Ok(Command::Lanes { lanes: vec![only] })).unwrap();
        next_answering(&events).await;

        let all_tasks: Vec<_> = (0..50)
            .map(|_| {
                let socket = socket.clone();
                tokio::spawn(async move { get_json(&socket, "/api/news?date=2026-11-09").await })
            })
            .collect();
        for task in all_tasks {
            let (status, body) = task.await.unwrap();
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["items"].as_array().unwrap().len(), 1);
            assert_eq!(body["items"][0]["id"], "20261109:0001:24:02");
            assert_eq!(body["items"][0]["title"], "All news headline");
            assert_eq!(body["nextCursor"], serde_json::Value::Null);
        }
        assert_eq!(transport.list_calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        let page1_tasks: Vec<_> = (0..50)
            .map(|_| {
                let socket = socket.clone();
                tokio::spawn(async move { get_json(&socket, "/api/news?date=2026-11-09&symbol=005930").await })
            })
            .collect();
        let mut cursor = None;
        for task in page1_tasks {
            let (status, body) = task.await.unwrap();
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["items"][0]["id"], "20261109:0002:24:02");
            assert_eq!(body["items"][0]["title"], "Samsung page 1");
            let next = body["nextCursor"].as_str().expect("nextCursor").to_owned();
            if let Some(prev) = &cursor {
                assert_eq!(prev, &next);
            } else {
                cursor = Some(next);
            }
        }
        assert_eq!(transport.list_calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        let next_cursor = cursor.unwrap();
        assert!(next_cursor.ends_with(":NEXT-1"), "{next_cursor}");

        let page2_target = format!("/api/news?date=2026-11-09&symbol=005930&cursor={next_cursor}");
        let page2_tasks: Vec<_> = (0..50)
            .map(|_| {
                let socket = socket.clone();
                let target = page2_target.clone();
                tokio::spawn(async move { get_json(&socket, &target).await })
            })
            .collect();
        for task in page2_tasks {
            let (status, body) = task.await.unwrap();
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["items"][0]["id"], "20261109:0003:24:02");
            assert_eq!(body["items"][0]["title"], "Samsung page 2");
            assert_eq!(body["nextCursor"], serde_json::Value::Null);
        }
        assert_eq!(transport.list_calls.load(std::sync::atomic::Ordering::SeqCst), 3);

        let article_tasks: Vec<_> = (0..50)
            .map(|_| {
                let socket = socket.clone();
                tokio::spawn(async move { get_json(&socket, "/api/news/article?date=2026-11-09&seq=0001&pressCode=24&categoryCode=02").await })
            })
            .collect();
        for task in article_tasks {
            let (status, body) = task.await.unwrap();
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["id"], "20261109:0001:24:02");
            assert_eq!(body["pressName"], "PressA");
            assert_eq!(body["title"], "All news headline");
            assert_eq!(body["bodyHtml"], "<p>Synthetic article body</p>");
        }
        assert_eq!(transport.list_calls.load(std::sync::atomic::Ordering::SeqCst), 3);
        assert_eq!(transport.article_calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        stop.send(true).unwrap();
        child.await.unwrap().unwrap();
        assert!(!socket.exists());
    }
}
