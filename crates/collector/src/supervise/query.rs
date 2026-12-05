use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

use super::child_slot::{ChildSlot, SlotTimer, shut_down_slot, sleep_until_option};
use super::process::{ChildMessage, Launcher};
use super::settings::Settings;
use crate::protocol::{Command, Event, LaneLine, QueryLane, SourceLine};
use crate::shared::AssignedJob;

pub(super) type PoolAssignment = (u32, Vec<AssignedJob>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueryState {
    #[default]
    Starting,
    Serving,
    Restarting,
    Stopped,
}

impl QueryState {
    pub fn label(self) -> &'static str {
        match self {
            QueryState::Starting => "뜨는 중",
            QueryState::Serving => "받는 중",
            QueryState::Restarting => "다시 띄우는 중",
            QueryState::Stopped => "멈춤",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct QueryReport {
    pub state: QueryState,
    pub restarts: u32,
    pub lanes: Vec<LaneLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceLine>,
}

pub(super) struct QuerySlot {
    lanes: Vec<QueryLane>,
    child: ChildSlot<()>,
    launcher: Arc<dyn Launcher>,
    settings: Settings,
    report: watch::Sender<QueryReport>,
    inbox: mpsc::UnboundedSender<(u64, ChildMessage)>,
    inbox_source: mpsc::UnboundedReceiver<(u64, ChildMessage)>,
    assign: mpsc::UnboundedSender<PoolAssignment>,
    assign_source: mpsc::UnboundedReceiver<PoolAssignment>,
    assigned: Option<Command>,
    source: Option<SourceLine>,
}

impl QuerySlot {
    pub(super) fn new(lanes: Vec<QueryLane>, launcher: Arc<dyn Launcher>, settings: &Settings) -> QuerySlot {
        let (inbox, inbox_source) = mpsc::unbounded_channel();
        let (assign, assign_source) = mpsc::unbounded_channel();
        QuerySlot { lanes, child: ChildSlot::new(Instant::now()), launcher, settings: settings.clone(), report: watch::channel(QueryReport::default()).0, inbox, inbox_source, assign, assign_source, assigned: None, source: None }
    }

    pub(super) fn assigner(&self) -> mpsc::UnboundedSender<PoolAssignment> {
        self.assign.clone()
    }

    pub(super) fn report(&self) -> watch::Receiver<QueryReport> {
        self.report.subscribe()
    }

    fn publish(&self, state: QueryState, lanes: Vec<LaneLine>) {
        let report = QueryReport { state, restarts: self.child.restarts(), lanes, source: self.source.clone() };
        self.report.send_if_modified(|current| std::mem::replace(current, report.clone()) != report);
    }

    pub(super) async fn run(mut self, mut shutdown: watch::Receiver<bool>) {
        loop {
            let deadline = self.child.next_deadline(self.settings.heartbeat_timeout);
            tokio::select! {
                biased;
                _ = shutdown.wait_for(|stop| *stop) => break,
                Some((incarnation, message)) = self.inbox_source.recv() => self.on_message(incarnation, message),
                Some((date, jobs)) = self.assign_source.recv() => {
                    let assigned = Command::Assign { date, jobs };
                    self.child.send_if_ready(&assigned);
                    self.assigned = Some(assigned);
                }
                () = sleep_until_option(deadline) => self.on_timer(),
            }
        }
        shut_down_slot(
            &mut self.child,
            &mut self.inbox_source,
            |(incarnation, message)| match message {
                ChildMessage::Exited(code) => Some((incarnation, code)),
                _ => None,
            },
            self.settings.shutdown_grace,
            "조회 풀 자식이 끝나지 않아 기다리기를 그만둡니다",
        )
        .await;
        self.publish(QueryState::Stopped, Vec::new());
    }

    fn on_timer(&mut self) {
        let now = Instant::now();
        match self.child.poll_timer(now, self.settings.heartbeat_timeout) {
            SlotTimer::Launch => match self.launcher.launch_query() {
                Ok(spawned) => {
                    self.child.attach_spawned(spawned, now, &self.inbox, |incarnation, message| (incarnation, message));
                    self.publish(QueryState::Starting, Vec::new());
                }
                Err(error) => {
                    tracing::error!(%error, "조회 풀 자식을 띄우지 못했습니다");
                    self.restart_later(now);
                }
            },
            SlotTimer::HeartbeatLost(silent) => {
                tracing::warn!(silent_secs = silent.as_secs(), "조회 풀 자식의 차선 보고가 끊겨 다시 띄웁니다");
                self.retire(now);
            }
            SlotTimer::Killed | SlotTimer::Nothing => {}
        }
    }

    fn on_message(&mut self, incarnation: u64, message: ChildMessage) {
        if !self.child.matches_incarnation(incarnation) {
            return;
        }
        let now = Instant::now();
        match message {
            ChildMessage::Event(Event::Hello { .. }) => {
                self.child.mark_hello(now);
                self.child.send_if_ready(&Command::Lanes { lanes: self.lanes.clone() });
                if let Some(assigned) = &self.assigned {
                    self.child.send_if_ready(assigned);
                }
            }
            ChildMessage::Event(Event::Lanes { lanes }) => {
                if self.child.is_ready() {
                    self.child.touch(now);
                    self.publish(QueryState::Serving, lanes);
                }
            }
            ChildMessage::Event(Event::Source(line)) => {
                if self.child.is_ready() {
                    self.child.touch(now);
                    self.source = Some(line);
                    let lanes = self.report.borrow().lanes.clone();
                    self.publish(QueryState::Serving, lanes);
                }
            }
            ChildMessage::Event(Event::JobStats { jobs }) => {
                for stat in jobs {
                    match &stat.last_error {
                        Some(error) => tracing::warn!(job = ?stat.job, runs = stat.runs, overruns = stat.overruns, %error, "조회 풀의 공용 일이 실패했습니다"),
                        None => tracing::info!(job = ?stat.job, runs = stat.runs, overruns = stat.overruns, "조회 풀의 공용 일"),
                    }
                }
            }
            ChildMessage::Event(_) => {}
            ChildMessage::BadLine(error) => {
                tracing::warn!(%error, "조회 풀 자식이 읽을 수 없는 줄을 보내 다시 띄웁니다");
                self.retire(now);
            }
            ChildMessage::Exited(code) => {
                self.child.take_exit();
                tracing::warn!(?code, "조회 풀 자식이 끝났습니다");
                self.restart_later(now);
            }
        }
    }

    fn retire(&mut self, now: Instant) {
        self.source = None;
        self.child.retire(None, now, self.settings.shutdown_grace);
        self.publish(QueryState::Restarting, Vec::new());
    }

    fn restart_later(&mut self, now: Instant) {
        self.source = None;
        let (restart, delay) = self.child.back_off(now, &self.settings);
        tracing::info!(restart, delay_ms = delay.as_millis() as u64, "조회 풀 자식을 잠시 뒤 다시 띄웁니다");
        self.publish(QueryState::Restarting, Vec::new());
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::time::Duration;

    use super::*;
    use crate::protocol::{KeyName, LaneHealth, ProtocolError, SessionState, SourceLine, SourcePhase};
    use crate::query::pool_name;
    use crate::supervise::process::{ChildProcess, Spawned};

    #[derive(Default)]
    struct Launches {
        sent: Vec<Command>,
        children: Vec<mpsc::UnboundedSender<ChildMessage>>,
        refuse: bool,
    }

    struct FakeProcess(Arc<Mutex<Launches>>);

    impl ChildProcess for FakeProcess {
        fn send(&mut self, command: &Command) {
            self.0.lock().unwrap().sent.push(command.clone());
        }

        fn terminate(&mut self) {}

        fn kill(&mut self) {}
    }

    struct FakeLauncher(Arc<Mutex<Launches>>);

    impl Launcher for FakeLauncher {
        fn launch(&self, _key: &KeyName) -> io::Result<Spawned> {
            Err(io::Error::other("수집 자식은 띄우지 않는다"))
        }

        fn launch_query(&self) -> io::Result<Spawned> {
            let mut launches = self.0.lock().unwrap();
            if launches.refuse {
                return Err(io::Error::other("합성 실패"));
            }
            let (child, messages) = mpsc::unbounded_channel();
            launches.children.push(child);
            Ok(Spawned { pid: Some(7), process: Box::new(FakeProcess(self.0.clone())), messages })
        }
    }

    fn lane(name: &str) -> QueryLane {
        QueryLane { name: KeyName::parse(name).unwrap(), token_path: PathBuf::from(format!("/state/{name}/token.json")), credential: format!("sha256:{name}") }
    }

    fn line(name: &str, health: LaneHealth) -> LaneLine {
        LaneLine { name: KeyName::parse(name).unwrap(), health, in_flight: 0, stopped_paths: 0, path_gates: 0 }
    }

    struct Harness {
        launches: Arc<Mutex<Launches>>,
        assign: mpsc::UnboundedSender<PoolAssignment>,
        report: watch::Receiver<QueryReport>,
        stop: watch::Sender<bool>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Harness {
        fn start() -> Harness {
            let launches = Arc::new(Mutex::new(Launches::default()));
            let slot = QuerySlot::new(vec![lane("collect-01"), lane("collect-02")], Arc::new(FakeLauncher(launches.clone())), &Settings::default());
            let report = slot.report();
            let assign = slot.assigner();
            let (stop, shutdown) = watch::channel(false);
            let task = tokio::spawn(slot.run(shutdown));
            Harness { launches, assign, report, stop, task }
        }

        fn child(&self, index: usize) -> mpsc::UnboundedSender<ChildMessage> {
            self.launches.lock().unwrap().children[index].clone()
        }

        fn launched(&self) -> usize {
            self.launches.lock().unwrap().children.len()
        }

        async fn settle(&self) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_slot_hands_the_lanes_to_the_child_after_hello_and_reports_what_the_child_says() {
        let harness = Harness::start();
        harness.settle().await;
        assert_eq!(harness.launched(), 1);
        assert!(harness.launches.lock().unwrap().sent.is_empty(), "인사 전에는 보내지 않는다");
        let child = harness.child(0);
        child.send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 7 })).unwrap();
        harness.settle().await;
        assert_eq!(harness.launches.lock().unwrap().sent, [Command::Lanes { lanes: vec![lane("collect-01"), lane("collect-02")] }]);
        let lanes = vec![line("collect-01", LaneHealth::Open), line("collect-02", LaneHealth::NoToken)];
        child.send(ChildMessage::Event(Event::Lanes { lanes: lanes.clone() })).unwrap();
        harness.settle().await;
        assert_eq!(*harness.report.borrow(), QueryReport { state: QueryState::Serving, restarts: 0, lanes, source: None });
        harness.stop.send(true).unwrap();
        child.send(ChildMessage::Exited(Some(0))).unwrap();
        harness.task.await.unwrap();
        assert_eq!(harness.report.borrow().state, QueryState::Stopped);
    }

    #[tokio::test(start_paused = true)]
    async fn a_child_that_dies_is_launched_again_and_gets_the_lanes_again() {
        let harness = Harness::start();
        harness.settle().await;
        let first = harness.child(0);
        first.send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 7 })).unwrap();
        first.send(ChildMessage::Exited(Some(1))).unwrap();
        harness.settle().await;
        assert_eq!(*harness.report.borrow(), QueryReport { state: QueryState::Restarting, restarts: 1, lanes: Vec::new(), source: None });
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(harness.launched(), 2);
        harness.child(1).send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 8 })).unwrap();
        harness.settle().await;
        assert_eq!(harness.launches.lock().unwrap().sent.len(), 2, "새 자식에도 차선을 보낸다");
        first.send(ChildMessage::Event(Event::Lanes { lanes: vec![line("collect-01", LaneHealth::Open)] })).unwrap();
        harness.settle().await;
        assert_eq!(*harness.report.borrow(), QueryReport { state: QueryState::Starting, restarts: 1, lanes: Vec::new(), source: None }, "끝난 자식의 늦은 소식은 버린다");
    }

    async fn serving(harness: &Harness) -> mpsc::UnboundedSender<ChildMessage> {
        harness.settle().await;
        let child = harness.child(0);
        child.send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 7 })).unwrap();
        child.send(ChildMessage::Event(Event::Lanes { lanes: vec![line("collect-01", LaneHealth::Open)] })).unwrap();
        harness.settle().await;
        assert_eq!(harness.report.borrow().state, QueryState::Serving);
        child
    }

    #[tokio::test(start_paused = true)]
    async fn the_source_line_of_the_child_joins_the_report_and_is_dropped_when_the_child_goes() {
        let harness = Harness::start();
        let child = serving(&harness).await;
        let outage = SourceLine { phase: SourcePhase::Outage, since: 1_796_173_200, lanes_down: 2, next_probe: Some(1_796_173_230) };
        child.send(ChildMessage::Event(Event::Source(outage.clone()))).unwrap();
        harness.settle().await;
        assert_eq!(harness.report.borrow().source, Some(outage.clone()));
        assert_eq!(harness.report.borrow().lanes, vec![line("collect-01", LaneHealth::Open)], "차선 보고는 그대로 남는다");
        child.send(ChildMessage::Event(Event::Lanes { lanes: vec![line("collect-01", LaneHealth::Open)] })).unwrap();
        harness.settle().await;
        assert_eq!(harness.report.borrow().source, Some(outage), "차선 보고가 와도 원천 상태는 유지된다");
        child.send(ChildMessage::Exited(Some(1))).unwrap();
        harness.settle().await;
        assert_eq!(harness.report.borrow().source, None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_child_that_stops_reporting_lanes_shows_restarting_at_once_even_while_it_sends_other_events() {
        let harness = Harness::start();
        let child = serving(&harness).await;
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            child.send(ChildMessage::Event(Event::Heartbeat { frames: 0, bytes: 0, state: SessionState::Live })).unwrap();
        }
        harness.settle().await;
        assert_eq!(*harness.report.borrow(), QueryReport { state: QueryState::Restarting, restarts: 0, lanes: Vec::new(), source: None }, "차선 보고만 하트비트로 친다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_child_that_sends_an_unreadable_line_is_retired_and_its_lanes_are_dropped() {
        let harness = Harness::start();
        let child = serving(&harness).await;
        child.send(ChildMessage::BadLine(ProtocolError::NotJson)).unwrap();
        child.send(ChildMessage::Event(Event::Lanes { lanes: vec![line("collect-01", LaneHealth::Open)] })).unwrap();
        harness.settle().await;
        assert_eq!(*harness.report.borrow(), QueryReport { state: QueryState::Restarting, restarts: 0, lanes: Vec::new(), source: None });
    }

    fn assigned(launches: &Arc<Mutex<Launches>>) -> Vec<u32> {
        launches.lock().unwrap().sent.iter().filter_map(|command| if let Command::Assign { date, .. } = command { Some(*date) } else { None }).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn the_days_pool_jobs_reach_the_child_after_its_lanes_and_again_after_a_restart() {
        let harness = Harness::start();
        harness.settle().await;
        let probe = AssignedJob { job: crate::shared::JobName::Probe, slice_index: 0, slice_count: 1, period_secs: 30, options: serde_json::Value::Null, peers: Vec::new() };
        harness.assign.send((20261202, vec![probe])).unwrap();
        harness.settle().await;
        assert!(assigned(&harness.launches).is_empty(), "인사 전에는 보내지 않는다");
        let first = harness.child(0);
        first.send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 7 })).unwrap();
        harness.settle().await;
        let sent = harness.launches.lock().unwrap().sent.clone();
        assert!(matches!(sent.as_slice(), [Command::Lanes { .. }, Command::Assign { date: 20261202, .. }]), "{sent:?}");
        first.send(ChildMessage::Exited(Some(1))).unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        harness.child(1).send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 8 })).unwrap();
        harness.settle().await;
        assert_eq!(assigned(&harness.launches), [20261202, 20261202], "다시 띄운 자식도 그날 일을 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_child_is_retired_and_a_failing_launch_keeps_retrying_without_a_limit() {
        let harness = Harness::start();
        harness.settle().await;
        harness.child(0).send(ChildMessage::Event(Event::Hello { key: pool_name(), pid: 7 })).unwrap();
        harness.launches.lock().unwrap().refuse = true;
        tokio::time::sleep(Settings::default().heartbeat_timeout + Settings::default().shutdown_grace + Duration::from_secs(1)).await;
        harness.child(0).send(ChildMessage::Exited(None)).unwrap();
        tokio::time::sleep(Duration::from_secs(600)).await;
        let report = harness.report.borrow().clone();
        assert_eq!(report.state, QueryState::Restarting);
        assert!(report.restarts > Settings::default().restart_limit, "{report:?}");
    }
}
