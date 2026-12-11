use std::collections::HashMap;
use std::fmt;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use broker_core::health::{CapState, Evidence, QUERY_POLICY, RequestHealth, RetryPermit, ScheduledWindows, WallAnchor};
use contract::Broker;

pub use broker_core::health::{HealthPhase, HealthPolicy, HealthSignal, HealthState, Jitter as ShadowJitter, Mono, REST_POLICY, STREAM_POLICY, SourceHealthReport, UpstreamFault, Witness};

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

impl fmt::Display for QueryDecision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.gate {
            GateScope::Open => "닫지 않음",
            GateScope::Path => "경로 관문 닫음",
            GateScope::Shared => "공유 관문 닫음",
        })?;
        match self.resend_after {
            Some(after) => write!(f, "·재전송 1회({}ms 뒤)", after.as_millis()),
            None => f.write_str("·재전송 없음"),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ShadowVerdict {
    pub evidence: Evidence,
    pub decision: QueryDecision,
    pub state: CapState,
}

#[derive(Debug)]
pub struct QueryShadow {
    query: RequestHealth,
    origin: Instant,
}

impl QueryShadow {
    pub fn new(origin: Instant, origin_unix_ms: i64) -> Self {
        let windows = ScheduledWindows::kiwoom(WallAnchor::new(Mono::ZERO, origin_unix_ms));
        QueryShadow { query: RequestHealth::new(Broker::Kiwoom, &QUERY_POLICY, windows, Mono::ZERO), origin }
    }

    pub fn mono(&self, at: Instant) -> Mono {
        Mono::from_duration(at.saturating_duration_since(self.origin))
    }

    pub fn hold_probe(&mut self, witness: Witness, at: Instant) {
        let at = self.mono(at);
        self.query.admit(witness, at);
    }

    pub fn observe(&mut self, evidence: Evidence, jitter: &mut dyn ShadowJitter) -> ShadowVerdict {
        let verdict = self.query.observe(evidence, jitter);
        let state = self.query.state();
        let gate = match state.state {
            HealthState::Down | HealthState::Paused => GateScope::Shared,
            HealthState::Degraded if self.query.path_gate_until(evidence.witness, evidence.at).is_some() => GateScope::Path,
            _ => GateScope::Open,
        };
        let resend_after = match verdict.retry {
            RetryPermit::Granted { after } => Some(after),
            RetryPermit::Denied => None,
        };
        ShadowVerdict { evidence, decision: QueryDecision { gate, resend_after }, state }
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

    fn shadow_at(origin: Instant) -> QueryShadow {
        QueryShadow::new(origin, 1_800_000_000_000)
    }

    fn at(origin: Instant, secs: u64) -> Instant {
        origin + Duration::from_secs(secs)
    }

    fn observe(shadow: &mut QueryShadow, evidence: impl FnOnce(Mono) -> Evidence, when: Instant) -> ShadowVerdict {
        let evidence = evidence(shadow.mono(when));
        shadow.observe(evidence, &mut NoJitter)
    }

    #[test]
    fn a_lone_weak_fault_closes_nothing_and_asks_for_one_resend_inside_the_window() {
        let origin = Instant::now();
        let mut shadow = shadow_at(origin);
        let verdict = observe(&mut shadow, |mono| Evidence::weak_fault(ENDPOINT_A, mono), at(origin, 100));
        assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Open, resend_after: Some(Duration::from_millis(550)) });
        assert_ne!(verdict.state.state, HealthState::Down);
    }

    #[test]
    fn a_strong_fault_is_down_at_once_without_a_resend() {
        let origin = Instant::now();
        let mut shadow = shadow_at(origin);
        let verdict = observe(&mut shadow, |mono| Evidence::strong_fault(ENDPOINT_A, mono), at(origin, 100));
        assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Shared, resend_after: None });
        assert_eq!(verdict.state.state, HealthState::Down);
    }

    #[test]
    fn a_second_weak_fault_from_another_witness_inside_twenty_seconds_is_down() {
        let origin = Instant::now();
        let mut shadow = shadow_at(origin);
        observe(&mut shadow, |mono| Evidence::weak_fault(ENDPOINT_A, mono), at(origin, 100));
        let verdict = observe(&mut shadow, |mono| Evidence::weak_fault(ENDPOINT_B, mono), at(origin, 105));
        assert_eq!(verdict.decision.gate, GateScope::Shared);
        assert_eq!(verdict.decision.resend_after, None);
    }

    #[test]
    fn served_answers_alone_never_ask_for_a_resend_or_close_anything() {
        let origin = Instant::now();
        let mut shadow = shadow_at(origin);
        for secs in 0..5 {
            let verdict = observe(&mut shadow, |mono| Evidence::served(ENDPOINT_A, mono), at(origin, 100 + secs));
            assert_eq!(verdict.decision, QueryDecision { gate: GateScope::Open, resend_after: None });
            assert_eq!(verdict.state.state, HealthState::Ok);
        }
    }

    #[test]
    fn a_decision_reads_the_gate_and_the_resend_in_one_line() {
        let shared = QueryDecision { gate: GateScope::Shared, resend_after: None };
        let open = QueryDecision { gate: GateScope::Open, resend_after: Some(Duration::from_millis(500)) };
        assert_eq!(shared.to_string(), "공유 관문 닫음·재전송 없음");
        assert_eq!(open.to_string(), "닫지 않음·재전송 1회(500ms 뒤)");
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
