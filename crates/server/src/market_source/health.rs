use std::collections::HashMap;
use std::time::Instant;

use tokio::sync::watch;

use contract::Broker;

pub use broker_core::health::{HealthPhase, HealthPolicy, HealthSignal, Mono, REST_POLICY, STREAM_POLICY, SourceHealthReport, UpstreamFault, Witness};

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
    use super::*;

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
