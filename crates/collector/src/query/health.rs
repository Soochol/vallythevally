use std::collections::BTreeSet;
use std::time::Instant;

use contract::Broker;
use rest_pool::{CoolingCause, Health, LaneReport};
use broker_io::market_source::health::{BrokerHealth, HealthPhase, HealthSignal, REST_POLICY, UpstreamFault, Witness};

use crate::protocol::{SourceLine, SourcePhase};

pub const SOURCE_HEALTH_HEADER: &str = "x-tikk-source-health";

pub fn header_value(phase: HealthPhase) -> String {
    format!("kiwoom={}", phase.label())
}

impl From<HealthPhase> for SourcePhase {
    fn from(phase: HealthPhase) -> SourcePhase {
        match phase {
            HealthPhase::Up => SourcePhase::Up,
            HealthPhase::Suspect => SourcePhase::Suspect,
            HealthPhase::Outage => SourcePhase::Outage,
            HealthPhase::Probing => SourcePhase::Probing,
            HealthPhase::Recovering => SourcePhase::Recovering,
        }
    }
}

pub struct SourceMonitor {
    health: BrokerHealth,
    previous: Vec<(Health, Option<CoolingCause>)>,
    cooled_this_episode: BTreeSet<usize>,
    informed: bool,
}

impl SourceMonitor {
    pub fn new(now: Instant) -> SourceMonitor {
        SourceMonitor { health: BrokerHealth::new(Broker::Kiwoom, &REST_POLICY, now), previous: Vec::new(), cooled_this_episode: BTreeSet::new(), informed: false }
    }

    pub fn observe(&mut self, lanes: &[LaneReport], now: Instant) {
        for (index, report) in lanes.iter().enumerate() {
            let witness = Witness(index as u64);
            let (before, before_cause) = self.previous.get(index).copied().unwrap_or((Health::NoToken, None));
            match (before, report.health) {
                (Health::Cooling { .. }, Health::Cooling { .. }) if before_cause == report.cooling_cause => {}
                (_, Health::Cooling { .. }) => self.cooled(index, witness, report.cooling_cause, now),
                (_, Health::Open) => {
                    self.informed = true;
                    if self.cooled_this_episode.contains(&index) {
                        self.health.observe(HealthSignal::Served { witness }, now);
                    }
                }
                _ => {}
            }
        }
        self.previous = lanes.iter().map(|report| (report.health, report.cooling_cause)).collect();
        self.health.tick(now);
        if self.health.phase() == HealthPhase::Up {
            self.cooled_this_episode.clear();
        }
    }

    fn cooled(&mut self, index: usize, witness: Witness, cause: Option<CoolingCause>, now: Instant) {
        let fault = match cause {
            Some(CoolingCause::UpstreamDown) => UpstreamFault::Down,
            Some(CoolingCause::RateLimited) => UpstreamFault::Limited,
            Some(CoolingCause::Failing) | None => UpstreamFault::Flaky,
        };
        if fault == UpstreamFault::Down {
            self.cooled_this_episode.insert(index);
        }
        self.health.observe(HealthSignal::Failed { witness, fault }, now);
    }

    pub fn phase(&self) -> Option<HealthPhase> {
        self.informed.then(|| self.health.phase())
    }

    pub fn line(&self, now: Instant, wall_unix: i64) -> Option<SourceLine> {
        self.informed.then(|| {
            let report = self.health.report(now, wall_unix.saturating_mul(1000));
            SourceLine { phase: report.phase.into(), since: report.since_ms.div_euclid(1000), lanes_down: report.witnesses_down, next_probe: report.next_probe_ms.map(|ms| ms.div_euclid(1000)) }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use domain::KstTime;
    use broker_io::market_source::health::HealthBoard;

    use super::*;

    fn secs(count: u64) -> Duration {
        Duration::from_secs(count)
    }

    fn lane(name: &str, health: Health) -> LaneReport {
        let cooling_cause = matches!(health, Health::Cooling { .. }).then_some(CoolingCause::UpstreamDown);
        LaneReport { name: name.to_owned(), health, cooling_cause, in_flight: 0, stopped_paths: 0, path_gates: 0 }
    }

    fn lane_cooling_for(name: &str, cause: CoolingCause) -> LaneReport {
        LaneReport { cooling_cause: Some(cause), ..lane(name, cooling()) }
    }

    fn cooling() -> Health {
        Health::Cooling { until: KstTime::from_unix(1_796_000_030) }
    }

    fn pool(first: Health, second: Health) -> [LaneReport; 2] {
        [lane("collect-01", first), lane("collect-02", second)]
    }

    fn open_monitor(t0: Instant) -> SourceMonitor {
        let mut monitor = SourceMonitor::new(t0);
        monitor.observe(&pool(Health::Open, Health::Open), t0);
        monitor
    }

    #[test]
    fn nothing_is_said_before_a_lane_has_been_usable() {
        let t0 = Instant::now();
        let mut monitor = SourceMonitor::new(t0);
        assert_eq!(monitor.phase(), None);
        monitor.observe(&pool(Health::NoToken, Health::NoToken), t0);
        assert_eq!(monitor.phase(), None);
        assert!(monitor.line(t0, 1_796_000_000).is_none());
        monitor.observe(&pool(Health::Open, Health::NoToken), t0 + secs(1));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn one_cooling_lane_is_suspect_and_two_are_an_outage() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), Health::Open), t0 + secs(1));
        assert_eq!(monitor.phase(), Some(HealthPhase::Suspect));
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(2));
        assert_eq!(monitor.phase(), Some(HealthPhase::Outage));
    }

    #[test]
    fn lanes_resting_for_a_rate_limit_are_never_an_outage() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        let limited = [lane_cooling_for("collect-01", CoolingCause::RateLimited), lane_cooling_for("collect-02", CoolingCause::RateLimited)];
        monitor.observe(&limited, t0 + secs(1));
        monitor.observe(&limited, t0 + secs(600));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn lanes_resting_for_other_failures_are_not_an_outage_either() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        let failing = [lane_cooling_for("collect-01", CoolingCause::Failing), lane_cooling_for("collect-02", CoolingCause::Failing)];
        monitor.observe(&failing, t0 + secs(1));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn a_lane_that_turns_from_a_rate_limit_to_no_answer_counts_from_then_on() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&[lane_cooling_for("collect-01", CoolingCause::RateLimited), lane_cooling_for("collect-02", CoolingCause::RateLimited)], t0 + secs(1));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(2));
        assert_eq!(monitor.phase(), Some(HealthPhase::Outage));
    }

    #[test]
    fn a_lone_lane_that_opens_again_clears_the_suspicion() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), Health::Open), t0 + secs(1));
        monitor.observe(&pool(Health::Probing, Health::Open), t0 + secs(10));
        assert_eq!(monitor.phase(), Some(HealthPhase::Suspect));
        monitor.observe(&pool(Health::Open, Health::Open), t0 + secs(11));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn lanes_without_a_usable_token_never_make_an_outage() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(Health::NoToken, Health::Halted), t0 + secs(1));
        monitor.observe(&pool(Health::NoToken, Health::Halted), t0 + secs(600));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn an_outage_heals_through_probing_and_two_clean_minutes() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(1));
        monitor.observe(&pool(Health::Probing, Health::Probing), t0 + secs(31));
        assert_eq!(monitor.phase(), Some(HealthPhase::Probing), "첫 확인 대기 30초가 지나면 확인 중이다");
        monitor.observe(&pool(Health::Open, Health::Probing), t0 + secs(32));
        assert_eq!(monitor.phase(), Some(HealthPhase::Recovering));
        monitor.observe(&pool(Health::Open, Health::Open), t0 + secs(100));
        assert_eq!(monitor.phase(), Some(HealthPhase::Recovering));
        monitor.observe(&pool(Health::Open, Health::Open), t0 + secs(153));
        assert_eq!(monitor.phase(), Some(HealthPhase::Up));
    }

    #[test]
    fn a_lane_that_opened_during_the_outage_still_counts_when_probing_starts() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(1));
        monitor.observe(&pool(Health::Open, Health::Probing), t0 + secs(5));
        assert_eq!(monitor.phase(), Some(HealthPhase::Outage));
        monitor.observe(&pool(Health::Open, Health::Probing), t0 + secs(32));
        assert_eq!(monitor.phase(), Some(HealthPhase::Recovering), "확인 중이 된 뒤에도 열려 있는 차선이 곧바로 복구로 센다");
    }

    #[test]
    fn a_failed_probe_goes_back_to_outage_and_waits_longer() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(1));
        monitor.observe(&pool(Health::Probing, Health::Probing), t0 + secs(31));
        assert_eq!(monitor.phase(), Some(HealthPhase::Probing));
        monitor.observe(&pool(cooling(), Health::Probing), t0 + secs(32));
        assert_eq!(monitor.phase(), Some(HealthPhase::Outage));
        let line = monitor.line(t0 + secs(32), 1_796_000_032).unwrap();
        assert_eq!(line.next_probe, Some(1_796_000_032 + 60));
    }

    #[test]
    fn the_line_carries_the_phase_since_and_the_next_probe_in_whole_seconds() {
        let t0 = Instant::now();
        let mut monitor = open_monitor(t0);
        monitor.observe(&pool(cooling(), cooling()), t0 + secs(10));
        let line = monitor.line(t0 + secs(15), 1_796_000_015).unwrap();
        assert_eq!(line, SourceLine { phase: SourcePhase::Outage, since: 1_796_000_010, lanes_down: 2, next_probe: Some(1_796_000_040) });
    }

    #[test]
    fn the_header_value_is_what_the_health_board_of_the_api_reads_and_touches_only_kiwoom() {
        let board = HealthBoard::new();
        board.absorb_header(&header_value(HealthPhase::Outage));
        assert_eq!(*board.subscribe(Broker::Kiwoom).borrow(), HealthPhase::Outage);
        assert_eq!(*board.subscribe(Broker::Kis).borrow(), HealthPhase::Up);
        assert_eq!(header_value(HealthPhase::Probing), "kiwoom=probing");
    }
}
