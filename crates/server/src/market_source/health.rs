use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::watch;

use broker_core::health::{Admission, CapState, Evidence, QUERY_POLICY, RequestHealth, RetryPermit, ScheduledWindows, StreamEvent, StreamHealth, WallAnchor};
use domain::KstTime;
use contract::Broker;
use contract::health::HealthCause;

pub use broker_core::health::{HealthPhase, HealthPolicy, HealthSignal, HealthState, Jitter as QueryJitter, Mono, REST_POLICY, STREAM_POLICY, SourceHealthReport, UpstreamFault, Witness};

const BOARD_ORDER: [Broker; 2] = [Broker::Kiwoom, Broker::Kis];

#[derive(Debug)]
pub struct BrokerHealth {
    core: broker_core::health::BrokerHealth,
    origin: Instant,
}

impl BrokerHealth {
    pub fn new(broker: Broker, policy: &'static HealthPolicy, now: Instant) -> Self {
        BrokerHealth { core: broker_core::health::BrokerHealth::new(broker, policy, Mono::ZERO), origin: now }
    }

    fn mono(&self, at: Instant) -> Mono {
        Mono::from_duration(at.saturating_duration_since(self.origin))
    }

    pub fn observe(&mut self, signal: HealthSignal, now: Instant) -> Option<HealthPhase> {
        let now = self.mono(now);
        self.core.observe(signal, now)
    }

    pub fn tick(&mut self, now: Instant) -> Option<HealthPhase> {
        let now = self.mono(now);
        self.core.tick(now)
    }

    pub fn release_pin(&mut self, now: Instant) {
        let now = self.mono(now);
        self.core.release_pin(now);
    }

    pub fn phase(&self) -> HealthPhase {
        self.core.phase()
    }

    pub fn next_probe_at(&self) -> Option<Instant> {
        self.core.next_probe_at().map(|at| self.origin + at.since_origin())
    }

    pub fn pinned(&self) -> bool {
        self.core.pinned()
    }

    pub fn report(&self, now: Instant, wall_now_ms: i64) -> SourceHealthReport {
        self.core.report(self.mono(now), wall_now_ms)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryReport {
    pub phase: HealthPhase,
    pub state: HealthState,
    pub cause: HealthCause,
    pub since_ms: i64,
    pub next_probe_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateScope {
    Open,
    Path,
    Shared,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueryDecision {
    pub gate: GateScope,
    pub resend_after: Option<Duration>,
}

#[derive(Debug, Clone, Copy)]
pub struct QueryVerdict {
    pub decision: QueryDecision,
    pub state: CapState,
    pub changed: Option<CapState>,
    pub gate_wait: Option<Duration>,
}

#[derive(Debug)]
pub struct QueryJudge {
    query: RequestHealth,
    origin: Instant,
}

fn whole_seconds_up(span: Duration) -> Duration {
    Duration::from_secs(span.as_secs() + u64::from(span.subsec_nanos() > 0))
}

impl QueryJudge {
    pub fn new(broker: Broker, origin: Instant, origin_unix_ms: i64) -> Self {
        let anchor = WallAnchor::new(Mono::ZERO, origin_unix_ms);
        let windows = if broker == Broker::Kiwoom { ScheduledWindows::kiwoom(anchor) } else { ScheduledWindows::none(anchor) };
        QueryJudge { query: RequestHealth::new(broker, &QUERY_POLICY, windows, Mono::ZERO), origin }
    }

    pub fn held_until(&self, witness: Witness, at: Instant) -> Option<Instant> {
        let at = self.mono(at);
        let until = match self.query.phase() {
            HealthPhase::Outage => self.query.next_probe_at(),
            HealthPhase::Probing => None,
            HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Recovering => self.query.path_gate_until(witness, at),
        };
        until.filter(|until| *until > at).map(|until| self.instant(until))
    }

    pub fn mono(&self, at: Instant) -> Mono {
        Mono::from_duration(at.saturating_duration_since(self.origin))
    }

    pub fn instant(&self, at: Mono) -> Instant {
        self.origin + at.since_origin()
    }

    pub fn hold_probe(&mut self, witness: Witness, at: Instant) -> Admission {
        let at = self.mono(at);
        self.query.admit(witness, at)
    }

    pub fn tick(&mut self, at: Instant) -> Option<CapState> {
        let at = self.mono(at);
        self.query.tick(at)
    }

    pub fn state(&self) -> CapState {
        self.query.state()
    }

    pub fn phase(&self) -> HealthPhase {
        self.query.phase()
    }

    pub fn next_probe_at(&self) -> Option<Mono> {
        self.query.next_probe_at()
    }

    pub fn observe(&mut self, evidence: Evidence, jitter: &mut dyn QueryJitter) -> QueryVerdict {
        let verdict = self.query.observe(evidence, jitter);
        let state = self.query.state();
        let (gate, gate_until) = match state.state {
            HealthState::Down | HealthState::Paused => (GateScope::Shared, state.retry_at),
            HealthState::Degraded => match self.query.path_gate_until(evidence.witness, evidence.at) {
                Some(until) => (GateScope::Path, Some(until)),
                None => (GateScope::Open, None),
            },
            _ => (GateScope::Open, None),
        };
        let resend_after = match verdict.retry {
            RetryPermit::Granted { after } => Some(after),
            RetryPermit::Denied => None,
        };
        let gate_wait = gate_until.map(|until| whole_seconds_up(until.saturating_duration_since(evidence.at)));
        QueryVerdict { decision: QueryDecision { gate, resend_after }, state, changed: verdict.changed, gate_wait }
    }
}

#[derive(Debug)]
pub struct StreamLedger {
    health: Mutex<StreamHealth>,
    origin_unix: i64,
    heard_second: AtomicI64,
}

impl StreamLedger {
    pub fn new(broker: Broker, origin: KstTime) -> Self {
        let anchor = WallAnchor::new(Mono::ZERO, origin.unix().saturating_mul(1000));
        let windows = if broker == Broker::Kiwoom { ScheduledWindows::kiwoom(anchor) } else { ScheduledWindows::none(anchor) };
        StreamLedger { health: Mutex::new(StreamHealth::new(windows, Mono::ZERO)), origin_unix: origin.unix(), heard_second: AtomicI64::new(i64::MIN) }
    }

    fn mono(&self, at: KstTime) -> Mono {
        Mono::from_duration(Duration::from_secs(u64::try_from(at.unix() - self.origin_unix).unwrap_or(0)))
    }

    fn observe(&self, event: impl FnOnce(Mono) -> StreamEvent, at: KstTime) -> Option<CapState> {
        let event = event(self.mono(at));
        self.health.lock().expect("실시간 상태 잠금").observe(event)
    }

    pub fn expect_traffic(&self, expected: bool, at: KstTime) -> Option<CapState> {
        self.observe(|mono| StreamEvent::TrafficExpected { expected, at: mono }, at)
    }

    pub fn connected(&self, at: KstTime) -> Option<CapState> {
        self.observe(StreamEvent::Connected, at)
    }

    pub fn heard(&self, at: KstTime) -> Option<CapState> {
        if self.heard_second.swap(at.unix(), Ordering::Relaxed) == at.unix() {
            return None;
        }
        self.observe(StreamEvent::Frame, at)
    }

    pub fn dropped(&self, at: KstTime) -> Option<CapState> {
        self.observe(StreamEvent::Dropped, at)
    }

    pub fn connect_failed(&self, at: KstTime) -> Option<CapState> {
        self.observe(StreamEvent::ConnectFailed, at)
    }

    pub fn tick(&self, at: KstTime) -> Option<CapState> {
        let at = self.mono(at);
        self.health.lock().expect("실시간 상태 잠금").tick(at)
    }

    pub fn state(&self) -> CapState {
        self.health.lock().expect("실시간 상태 잠금").state()
    }
}

#[derive(Debug)]
pub struct HealthBoard {
    senders: HashMap<Broker, watch::Sender<HealthPhase>>,
}

impl HealthBoard {
    pub fn new() -> Self {
        HealthBoard { senders: BOARD_ORDER.into_iter().map(|broker| (broker, watch::channel(HealthPhase::Up).0)).collect() }
    }

    pub fn subscribe(&self, broker: Broker) -> watch::Receiver<HealthPhase> {
        self.senders[&broker].subscribe()
    }

    pub fn publish(&self, broker: Broker, phase: HealthPhase) {
        self.senders[&broker].send_if_modified(|current| {
            let changed = *current != phase;
            *current = phase;
            changed
        });
    }

    pub fn header_value(&self) -> String {
        BOARD_ORDER.into_iter().map(|broker| format!("{}={}", broker.label(), self.senders[&broker].borrow().label())).collect::<Vec<_>>().join(";")
    }

    pub fn absorb_header(&self, value: &str) {
        for entry in value.split(';') {
            let Some((name, phase)) = entry.trim().split_once('=') else { continue };
            let (Some(broker), Some(phase)) = (BOARD_ORDER.into_iter().find(|broker| broker.label() == name), HealthPhase::from_label(phase)) else { continue };
            self.publish(broker, phase);
        }
    }
}

impl Default for HealthBoard {
    fn default() -> Self {
        HealthBoard::new()
    }
}

#[cfg(test)]
mod tests {
    use broker_core::health::NoJitter;

    use super::*;

    const ENDPOINT_A: Witness = Witness(1);
    const ENDPOINT_B: Witness = Witness(2);

    fn judge_at(origin: Instant) -> QueryJudge {
        QueryJudge::new(Broker::Kiwoom, origin, 1_800_000_000_000)
    }

    fn at(origin: Instant, secs: u64) -> Instant {
        origin + Duration::from_secs(secs)
    }

    fn observe(judge: &mut QueryJudge, evidence: impl FnOnce(Mono) -> Evidence, when: Instant) -> QueryVerdict {
        let evidence = evidence(judge.mono(when));
        judge.observe(evidence, &mut NoJitter)
    }

    #[test]
    fn a_lone_weak_fault_closes_nothing_and_asks_for_one_resend_inside_the_window() {
        let origin = Instant::now();
        let mut judge = judge_at(origin);
        let verdict = observe(&mut judge, |mono| Evidence::weak_fault(ENDPOINT_A, mono), at(origin, 100));
        assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Open, resend_after: Some(Duration::from_millis(550)) });
        assert_ne!(verdict.state.state, HealthState::Down);
    }

    #[test]
    fn a_strong_fault_is_down_at_once_without_a_resend() {
        let origin = Instant::now();
        let mut judge = judge_at(origin);
        let verdict = observe(&mut judge, |mono| Evidence::strong_fault(ENDPOINT_A, mono), at(origin, 100));
        assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Shared, resend_after: None });
        assert_eq!(verdict.state.state, HealthState::Down);
    }

    #[test]
    fn a_second_weak_fault_from_another_witness_inside_twenty_seconds_is_down() {
        let origin = Instant::now();
        let mut judge = judge_at(origin);
        observe(&mut judge, |mono| Evidence::weak_fault(ENDPOINT_A, mono), at(origin, 100));
        let verdict = observe(&mut judge, |mono| Evidence::weak_fault(ENDPOINT_B, mono), at(origin, 105));
        assert_eq!(verdict.decision.gate, GateScope::Shared);
        assert_eq!(verdict.decision.resend_after, None);
    }

    #[test]
    fn served_answers_alone_never_ask_for_a_resend_or_close_anything() {
        let origin = Instant::now();
        let mut judge = judge_at(origin);
        for secs in 0..5 {
            let verdict = observe(&mut judge, |mono| Evidence::served(ENDPOINT_A, mono), at(origin, 100 + secs));
            assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Open, resend_after: None });
            assert_eq!(verdict.state.state, HealthState::Ok);
        }
    }

    fn ledger_at(secs: i64) -> (StreamLedger, KstTime) {
        let start = KstTime::from_unix(1_797_202_320 + 3600 + secs);
        (StreamLedger::new(Broker::Kiwoom, start), start)
    }

    #[test]
    fn a_connected_socket_is_ok_until_thirty_silent_seconds_and_down_when_it_drops() {
        let (ledger, start) = ledger_at(0);
        assert_eq!(ledger.state().state, HealthState::Unknown);
        ledger.connected(start);
        assert_eq!(ledger.state().state, HealthState::Ok);
        ledger.heard(start.plus_secs(20));
        assert_eq!(ledger.tick(start.plus_secs(49)), None);
        assert_eq!(ledger.tick(start.plus_secs(51)).map(|state| state.state), Some(HealthState::Down));
        ledger.heard(start.plus_secs(52));
        assert_eq!(ledger.state().state, HealthState::Ok);
        ledger.dropped(start.plus_secs(53));
        assert_eq!(ledger.state().state, HealthState::Down);
    }

    #[test]
    fn frames_inside_one_second_are_counted_once() {
        let (ledger, start) = ledger_at(0);
        ledger.connected(start);
        assert!(ledger.heard(start.plus_secs(1)).is_none());
        assert!(ledger.heard(start.plus_secs(1)).is_none());
        assert_eq!(ledger.state().state, HealthState::Ok);
    }

    #[test]
    fn a_drop_inside_a_scheduled_window_is_paused_not_down() {
        let monday_0752 = KstTime::from_unix(1_797_202_320);
        let ledger = StreamLedger::new(Broker::Kiwoom, monday_0752.plus_secs(-3600));
        ledger.connected(monday_0752.plus_secs(-3600));
        ledger.dropped(monday_0752);
        assert_eq!(ledger.state().state, HealthState::Paused);
        let after_grace = monday_0752.plus_secs(5 * 60 + 130);
        assert_eq!(ledger.tick(after_grace).map(|state| state.state), Some(HealthState::Down));
    }

    #[test]
    fn the_board_starts_up_and_publishes_changes_to_subscribers() {
        let board = HealthBoard::new();
        let mut receiver = board.subscribe(Broker::Kiwoom);
        assert_eq!(*receiver.borrow(), HealthPhase::Up);
        board.publish(Broker::Kiwoom, HealthPhase::Outage);
        assert!(receiver.has_changed().unwrap());
        assert_eq!(*receiver.borrow_and_update(), HealthPhase::Outage);
        board.publish(Broker::Kiwoom, HealthPhase::Outage);
        assert!(!receiver.has_changed().unwrap());
        assert_eq!(*board.subscribe(Broker::Kis).borrow(), HealthPhase::Up);
    }

    #[test]
    fn the_header_round_trips_between_boards() {
        let source = HealthBoard::new();
        source.publish(Broker::Kiwoom, HealthPhase::Outage);
        source.publish(Broker::Kis, HealthPhase::Recovering);
        let header = source.header_value();
        assert_eq!(header, "kiwoom=outage;kis=recovering");

        let mirror = HealthBoard::new();
        mirror.absorb_header(&header);
        assert_eq!(mirror.header_value(), header);
        assert_eq!(*mirror.subscribe(Broker::Kiwoom).borrow(), HealthPhase::Outage);
    }

    #[test]
    fn the_header_drops_unknown_brokers_and_unknown_phases() {
        let board = HealthBoard::new();
        board.absorb_header("toss=outage;kiwoom=melting;kis=outage;nonsense;=;kiwoom");
        assert_eq!(board.header_value(), "kiwoom=up;kis=outage");
        board.absorb_header("");
        assert_eq!(board.header_value(), "kiwoom=up;kis=outage");
    }
}
