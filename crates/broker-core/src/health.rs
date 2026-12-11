use std::collections::{BTreeMap, VecDeque};
use std::ops::{Add, AddAssign, Sub};
use std::time::Duration;

use serde::Serialize;

use contract::Broker;

mod evidence;
mod request;
mod scope;
mod state;
mod stream;
mod trade;
mod windows;

pub use contract::health::{HealthCause, HealthState};
pub use evidence::{Evidence, EvidenceOutcome, EvidenceStrength};
pub use request::{Admission, AdmissionMode, Jitter, NoJitter, QUERY_OUTAGE_POLICY, QUERY_POLICY, RequestHealth, RequestPolicy, RequestVerdict, RetryPermit, TRADE_POLICY};
pub use scope::{HealthCapability, HealthScope, ScopeHealth};
pub use state::CapState;
pub use stream::{STREAM_SILENCE_LIMIT, StreamEvent, StreamHealth};
pub use trade::{TradeEvent, TradeHealth};
pub use windows::{DailyWindow, KIWOOM_WINDOWS, ScheduledWindows, WallAnchor};

#[cfg(test)]
mod capability_tests;

const FLIP_WINDOW: Duration = Duration::from_secs(3600);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Mono(Duration);

impl Mono {
    pub const ZERO: Mono = Mono(Duration::ZERO);

    pub const fn from_duration(since_origin: Duration) -> Mono {
        Mono(since_origin)
    }

    pub const fn since_origin(self) -> Duration {
        self.0
    }

    pub fn saturating_duration_since(self, earlier: Mono) -> Duration {
        self.0.saturating_sub(earlier.0)
    }

    pub fn signed_millis_since(self, earlier: Mono) -> i64 {
        let millis = |span: Duration| i64::try_from(span.as_millis()).unwrap_or(i64::MAX);
        if self >= earlier { millis(self.0 - earlier.0) } else { -millis(earlier.0 - self.0) }
    }
}

impl Add<Duration> for Mono {
    type Output = Mono;

    fn add(self, span: Duration) -> Mono {
        Mono(self.0.saturating_add(span))
    }
}

impl Sub<Duration> for Mono {
    type Output = Mono;

    fn sub(self, span: Duration) -> Mono {
        Mono(self.0.saturating_sub(span))
    }
}

impl AddAssign<Duration> for Mono {
    fn add_assign(&mut self, span: Duration) {
        *self = *self + span;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthPhase {
    Up,
    Suspect,
    Outage,
    Probing,
    Recovering,
}

impl HealthPhase {
    pub const fn label(self) -> &'static str {
        match self {
            HealthPhase::Up => "up",
            HealthPhase::Suspect => "suspect",
            HealthPhase::Outage => "outage",
            HealthPhase::Probing => "probing",
            HealthPhase::Recovering => "recovering",
        }
    }

    pub fn from_label(text: &str) -> Option<HealthPhase> {
        [HealthPhase::Up, HealthPhase::Suspect, HealthPhase::Outage, HealthPhase::Probing, HealthPhase::Recovering].into_iter().find(|phase| phase.label() == text)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpstreamFault {
    Down,
    Flaky,
    Schema,
    Auth,
    Limited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Witness(pub u64);

impl Witness {
    pub const CANARY: Witness = Witness(u64::MAX);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HealthSignal {
    Failed { witness: Witness, fault: UpstreamFault },
    OnlyWitnessDown { witness: Witness },
    Refused { witness: Witness },
    Served { witness: Witness },
    CanarySilent,
    Handover { done: bool },
}

#[derive(Debug)]
pub struct HealthPolicy {
    pub suspect_grace: Duration,
    pub outage_witnesses: u8,
    pub lone_witness_outage_after: Duration,
    pub probe_waits: &'static [Duration],
    pub clean_before_up: Duration,
    pub clean_counted_in: HealthPhase,
    pub min_dwell: Duration,
    pub max_flips_per_hour: u8,
}

pub const REST_POLICY: HealthPolicy = HealthPolicy {
    suspect_grace: Duration::from_secs(45),
    outage_witnesses: 2,
    lone_witness_outage_after: Duration::MAX,
    probe_waits: &[Duration::from_secs(30), Duration::from_secs(60), Duration::from_secs(120), Duration::from_secs(300)],
    clean_before_up: Duration::from_secs(120),
    clean_counted_in: HealthPhase::Recovering,
    min_dwell: Duration::ZERO,
    max_flips_per_hour: 0,
};

pub const STREAM_POLICY: HealthPolicy = HealthPolicy {
    suspect_grace: Duration::from_secs(20),
    outage_witnesses: 2,
    lone_witness_outage_after: Duration::from_secs(20),
    probe_waits: &[Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(5), Duration::from_secs(10), Duration::from_secs(30)],
    clean_before_up: Duration::from_secs(120),
    clean_counted_in: HealthPhase::Probing,
    min_dwell: Duration::from_secs(300),
    max_flips_per_hour: 3,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealthReport {
    pub broker: Broker,
    pub phase: HealthPhase,
    pub since_ms: i64,
    pub next_probe_ms: Option<i64>,
    pub pinned: bool,
    pub witnesses_down: u16,
}

#[derive(Debug)]
pub struct BrokerHealth {
    broker: Broker,
    policy: &'static HealthPolicy,
    phase: HealthPhase,
    since: Mono,
    witnesses_down: BTreeMap<Witness, Mono>,
    waits_index: usize,
    next_probe: Option<Mono>,
    episode_since: Option<Mono>,
    clean_since: Option<Mono>,
    handover_done: bool,
    flips: VecDeque<Mono>,
    pinned: bool,
}

impl BrokerHealth {
    pub fn new(broker: Broker, policy: &'static HealthPolicy, now: Mono) -> Self {
        BrokerHealth {
            broker,
            policy,
            phase: HealthPhase::Up,
            since: now,
            witnesses_down: BTreeMap::new(),
            waits_index: 0,
            next_probe: None,
            episode_since: None,
            clean_since: None,
            handover_done: false,
            flips: VecDeque::new(),
            pinned: false,
        }
    }

    pub fn observe(&mut self, signal: HealthSignal, now: Mono) -> Option<HealthPhase> {
        let before = self.phase;
        self.advance(now);
        match signal {
            HealthSignal::Failed { witness, fault: UpstreamFault::Down } | HealthSignal::Refused { witness } => self.on_down(witness, now),
            HealthSignal::OnlyWitnessDown { witness } => {
                self.on_down(witness, now);
                if self.phase == HealthPhase::Suspect {
                    self.enter_outage(now);
                }
            }
            HealthSignal::Failed { .. } => {}
            HealthSignal::CanarySilent => self.on_down(Witness::CANARY, now),
            HealthSignal::Served { witness } => self.on_served(witness, now),
            HealthSignal::Handover { done } => self.on_handover(done, now),
        }
        self.advance(now);
        self.changed_from(before)
    }

    pub fn tick(&mut self, now: Mono) -> Option<HealthPhase> {
        let before = self.phase;
        self.advance(now);
        self.changed_from(before)
    }

    pub fn set_next_probe(&mut self, at: Mono) {
        if self.phase == HealthPhase::Outage && !self.pinned {
            self.next_probe = Some(at);
        }
    }

    pub fn release_pin(&mut self, now: Mono) {
        if !self.pinned {
            return;
        }
        self.pinned = false;
        self.flips.clear();
        if self.phase == HealthPhase::Outage {
            self.waits_index = 0;
            self.schedule_probe(now);
        }
    }

    pub fn phase(&self) -> HealthPhase {
        self.phase
    }

    pub fn next_probe_at(&self) -> Option<Mono> {
        self.next_probe
    }

    pub fn pinned(&self) -> bool {
        self.pinned
    }

    pub fn report(&self, now: Mono, wall_now_ms: i64) -> SourceHealthReport {
        let millis = |span: Duration| i64::try_from(span.as_millis()).unwrap_or(i64::MAX);
        SourceHealthReport {
            broker: self.broker,
            phase: self.phase,
            since_ms: wall_now_ms.saturating_sub(millis(now.saturating_duration_since(self.since))),
            next_probe_ms: self.next_probe.map(|at| wall_now_ms.saturating_add(millis(at.saturating_duration_since(now)))),
            pinned: self.pinned,
            witnesses_down: u16::try_from(self.witnesses_down.len()).unwrap_or(u16::MAX),
        }
    }

    fn changed_from(&self, before: HealthPhase) -> Option<HealthPhase> {
        (self.phase != before).then_some(self.phase)
    }

    fn since_elapsed(now: Mono, then: Mono) -> Duration {
        now.saturating_duration_since(then)
    }

    fn advance(&mut self, now: Mono) {
        loop {
            let moved = match self.phase {
                HealthPhase::Up => false,
                HealthPhase::Suspect => self.advance_suspect(now),
                HealthPhase::Outage => self.advance_outage(now),
                HealthPhase::Probing => self.advance_probing(now),
                HealthPhase::Recovering => self.advance_recovering(now),
            };
            if !moved {
                break;
            }
        }
    }

    fn advance_suspect(&mut self, now: Mono) -> bool {
        let lone_witness_stuck = self.witnesses_down.values().any(|down_since| Self::since_elapsed(now, *down_since) >= self.policy.lone_witness_outage_after);
        if lone_witness_stuck {
            self.enter_outage(now);
            return true;
        }
        let grace = self.policy.suspect_grace;
        self.witnesses_down.retain(|_, down_since| Self::since_elapsed(now, *down_since) < grace);
        if self.witnesses_down.is_empty() {
            self.go_up(now);
            return true;
        }
        false
    }

    fn advance_outage(&mut self, now: Mono) -> bool {
        match self.next_probe {
            Some(at) if now >= at => {
                self.set_phase(HealthPhase::Probing, now);
                self.next_probe = None;
                self.clean_since = None;
                true
            }
            _ => false,
        }
    }

    fn advance_probing(&mut self, now: Mono) -> bool {
        let clean_long_enough = self.policy.clean_counted_in == HealthPhase::Probing && self.clean_since.is_some_and(|since| Self::since_elapsed(now, since) >= self.policy.clean_before_up);
        if !clean_long_enough {
            return false;
        }
        self.set_phase(HealthPhase::Recovering, now);
        self.handover_done = false;
        true
    }

    fn advance_recovering(&mut self, now: Mono) -> bool {
        let clean = match self.policy.clean_counted_in {
            HealthPhase::Probing => self.handover_done,
            _ => self.clean_since.is_some_and(|since| Self::since_elapsed(now, since) >= self.policy.clean_before_up),
        };
        let dwelled = self.episode_since.is_none_or(|since| Self::since_elapsed(now, since) >= self.policy.min_dwell);
        if clean && dwelled && !self.pinned {
            self.go_up(now);
            return true;
        }
        false
    }

    fn on_down(&mut self, witness: Witness, now: Mono) {
        match self.phase {
            HealthPhase::Up | HealthPhase::Suspect => {
                self.witnesses_down.entry(witness).or_insert(now);
                if self.phase == HealthPhase::Up {
                    self.set_phase(HealthPhase::Suspect, now);
                }
                if self.witnesses_down.len() >= usize::from(self.policy.outage_witnesses) {
                    self.enter_outage(now);
                }
            }
            HealthPhase::Outage => {}
            HealthPhase::Probing => self.probe_failed(now),
            HealthPhase::Recovering => self.enter_outage(now),
        }
    }

    fn on_served(&mut self, witness: Witness, now: Mono) {
        match self.phase {
            HealthPhase::Suspect => {
                self.witnesses_down.remove(&witness);
                if self.witnesses_down.is_empty() {
                    self.go_up(now);
                }
            }
            HealthPhase::Probing => {
                if self.policy.clean_counted_in == HealthPhase::Probing {
                    self.clean_since.get_or_insert(now);
                } else {
                    self.set_phase(HealthPhase::Recovering, now);
                    self.clean_since = Some(now);
                }
            }
            HealthPhase::Up | HealthPhase::Outage | HealthPhase::Recovering => {}
        }
    }

    fn on_handover(&mut self, done: bool, now: Mono) {
        let handing_over = self.phase == HealthPhase::Recovering && self.policy.clean_counted_in == HealthPhase::Probing;
        if !handing_over {
            return;
        }
        if done {
            self.handover_done = true;
        } else {
            self.enter_outage(now);
        }
    }

    fn enter_outage(&mut self, now: Mono) {
        self.waits_index = 0;
        self.episode_since.get_or_insert(now);
        self.clean_since = None;
        self.handover_done = false;
        self.record_flip(now);
        self.set_phase(HealthPhase::Outage, now);
        self.schedule_probe(now);
    }

    fn probe_failed(&mut self, now: Mono) {
        self.waits_index = (self.waits_index + 1).min(self.policy.probe_waits.len().saturating_sub(1));
        self.clean_since = None;
        self.set_phase(HealthPhase::Outage, now);
        self.schedule_probe(now);
    }

    fn record_flip(&mut self, now: Mono) {
        self.flips.push_back(now);
        while self.flips.front().is_some_and(|at| Self::since_elapsed(now, *at) >= FLIP_WINDOW) {
            self.flips.pop_front();
        }
        let limit = usize::from(self.policy.max_flips_per_hour);
        if limit > 0 && self.flips.len() > limit {
            self.pinned = true;
        }
    }

    fn schedule_probe(&mut self, now: Mono) {
        self.next_probe = if self.pinned { None } else { self.policy.probe_waits.get(self.waits_index).map(|wait| now + *wait) };
    }

    fn go_up(&mut self, now: Mono) {
        self.witnesses_down.clear();
        self.waits_index = 0;
        self.next_probe = None;
        self.episode_since = None;
        self.clean_since = None;
        self.handover_done = false;
        self.set_phase(HealthPhase::Up, now);
    }

    fn set_phase(&mut self, phase: HealthPhase, now: Mono) {
        self.phase = phase;
        self.since = now;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Witness = Witness(1);
    const B: Witness = Witness(2);
    const C: Witness = Witness(3);

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    fn down(witness: Witness) -> HealthSignal {
        HealthSignal::Failed { witness, fault: UpstreamFault::Down }
    }

    fn served(witness: Witness) -> HealthSignal {
        HealthSignal::Served { witness }
    }

    fn rest(t0: Mono) -> BrokerHealth {
        BrokerHealth::new(Broker::Kiwoom, &REST_POLICY, t0)
    }

    fn stream(t0: Mono) -> BrokerHealth {
        BrokerHealth::new(Broker::Kis, &STREAM_POLICY, t0)
    }

    fn rest_in_outage(t0: Mono) -> BrokerHealth {
        let mut health = rest(t0);
        health.observe(down(A), t0);
        health.observe(down(B), t0);
        assert_eq!(health.phase(), HealthPhase::Outage);
        health
    }

    fn stream_in_outage(t0: Mono) -> BrokerHealth {
        let mut health = stream(t0);
        health.observe(down(A), t0);
        health.observe(down(B), t0);
        assert_eq!(health.phase(), HealthPhase::Outage);
        health
    }

    #[test]
    fn one_down_witness_makes_suspect_and_a_second_makes_outage() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        assert_eq!(health.observe(down(A), t0), Some(HealthPhase::Suspect));
        assert_eq!(health.observe(down(A), t0 + secs(1)), None);
        assert_eq!(health.observe(down(B), t0 + secs(2)), Some(HealthPhase::Outage));
    }

    #[test]
    fn only_down_counts_towards_an_outage() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        for (index, fault) in [UpstreamFault::Flaky, UpstreamFault::Schema, UpstreamFault::Auth, UpstreamFault::Limited].into_iter().enumerate() {
            let witness = Witness(index as u64);
            assert_eq!(health.observe(HealthSignal::Failed { witness, fault }, t0), None);
        }
        assert_eq!(health.phase(), HealthPhase::Up);
        assert_eq!(health.report(t0, 0).witnesses_down, 0);
    }

    #[test]
    fn a_lone_failure_is_forgiven_after_the_grace() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        health.observe(down(A), t0);
        assert_eq!(health.tick(t0 + secs(44)), None);
        assert_eq!(health.tick(t0 + secs(45)), Some(HealthPhase::Up));
    }

    #[test]
    fn failures_on_different_witnesses_further_apart_than_the_grace_do_not_add_up() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        health.observe(down(A), t0);
        assert_eq!(health.observe(down(B), t0 + secs(50)), None);
        assert_eq!(health.phase(), HealthPhase::Suspect);
        assert_eq!(health.report(t0 + secs(50), 0).witnesses_down, 1);
    }

    #[test]
    fn a_served_witness_clears_its_suspicion() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        health.observe(down(A), t0);
        assert_eq!(health.observe(served(A), t0 + secs(1)), Some(HealthPhase::Up));
    }

    #[test]
    fn refusal_and_canary_silence_count_as_down_witnesses() {
        let t0 = Mono::ZERO;
        let mut health = stream(t0);
        health.observe(HealthSignal::Refused { witness: A }, t0);
        assert_eq!(health.observe(HealthSignal::CanarySilent, t0), Some(HealthPhase::Outage));
    }

    #[test]
    fn a_lone_witness_that_stays_down_makes_a_stream_outage_but_never_a_rest_one() {
        let t0 = Mono::ZERO;
        let mut stream_health = stream(t0);
        stream_health.observe(down(A), t0);
        assert_eq!(stream_health.tick(t0 + secs(19)), None);
        assert_eq!(stream_health.tick(t0 + secs(20)), Some(HealthPhase::Outage));

        let mut rest_health = rest(t0);
        rest_health.observe(down(A), t0);
        assert_eq!(rest_health.tick(t0 + secs(44)), None);
        assert_eq!(rest_health.tick(t0 + secs(45)), Some(HealthPhase::Up));
    }

    #[test]
    fn a_witness_that_is_the_only_one_able_to_answer_makes_an_outage_alone() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        assert_eq!(health.observe(HealthSignal::OnlyWitnessDown { witness: A }, t0), Some(HealthPhase::Outage));
        assert_eq!(health.next_probe_at(), Some(t0 + secs(30)));
        assert_eq!(health.tick(t0 + secs(30)), Some(HealthPhase::Probing));
        assert_eq!(health.observe(HealthSignal::OnlyWitnessDown { witness: A }, t0 + secs(31)), Some(HealthPhase::Outage));
        assert_eq!(health.next_probe_at(), Some(t0 + secs(31 + 60)));
    }

    #[test]
    fn a_late_served_before_the_probe_time_does_not_move_an_outage() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        let probe_at = health.next_probe_at().unwrap();
        assert_eq!(probe_at, t0 + secs(30));
        assert_eq!(health.observe(served(A), probe_at - secs(1)), None);
        assert_eq!(health.observe(down(C), probe_at - secs(1)), None);
        assert_eq!(health.phase(), HealthPhase::Outage);
        assert_eq!(health.next_probe_at(), Some(probe_at));
    }

    #[test]
    fn rest_outage_probes_then_recovers_after_a_clean_stretch() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        assert_eq!(health.tick(t0 + secs(30)), Some(HealthPhase::Probing));
        assert_eq!(health.next_probe_at(), None);
        assert_eq!(health.observe(served(A), t0 + secs(31)), Some(HealthPhase::Recovering));
        assert_eq!(health.tick(t0 + secs(31 + 119)), None);
        assert_eq!(health.tick(t0 + secs(31 + 120)), Some(HealthPhase::Up));
        assert!(!health.pinned());
    }

    #[test]
    fn a_failed_probe_waits_longer_each_time_and_stops_at_the_last_wait() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        let mut now = t0;
        for expected in [60, 120, 300, 300, 300] {
            now = health.next_probe_at().unwrap();
            assert_eq!(health.tick(now), Some(HealthPhase::Probing));
            assert_eq!(health.observe(down(A), now), Some(HealthPhase::Outage));
            assert_eq!(health.next_probe_at(), Some(now + secs(expected)));
        }
        assert!(now > t0);
    }

    #[test]
    fn one_failure_while_recovering_is_an_outage_and_the_waits_start_over() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        health.tick(t0 + secs(30));
        health.observe(down(A), t0 + secs(30));
        let second_probe = health.next_probe_at().unwrap();
        health.tick(second_probe);
        health.observe(served(A), second_probe);
        assert_eq!(health.phase(), HealthPhase::Recovering);
        let failed_at = second_probe + secs(10);
        assert_eq!(health.observe(down(A), failed_at), Some(HealthPhase::Outage));
        assert_eq!(health.next_probe_at(), Some(failed_at + secs(30)));
    }

    #[test]
    fn failures_that_are_not_down_do_not_disturb_recovering() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        health.tick(t0 + secs(30));
        health.observe(served(A), t0 + secs(30));
        for fault in [UpstreamFault::Flaky, UpstreamFault::Schema, UpstreamFault::Auth, UpstreamFault::Limited] {
            assert_eq!(health.observe(HealthSignal::Failed { witness: A, fault }, t0 + secs(40)), None);
        }
        assert_eq!(health.phase(), HealthPhase::Recovering);
    }

    #[test]
    fn stream_counts_the_clean_stretch_in_probing_and_then_hands_over() {
        let t0 = Mono::ZERO;
        let mut health = stream_in_outage(t0);
        assert_eq!(health.tick(t0 + secs(1)), Some(HealthPhase::Probing));
        health.observe(served(A), t0 + secs(2));
        assert_eq!(health.tick(t0 + secs(2 + 119)), None);
        assert_eq!(health.tick(t0 + secs(2 + 120)), Some(HealthPhase::Recovering));
        assert_eq!(health.observe(HealthSignal::Handover { done: true }, t0 + secs(2 + 121)), None);
        assert_eq!(health.phase(), HealthPhase::Recovering);
        assert_eq!(health.tick(t0 + secs(300)), Some(HealthPhase::Up));
    }

    #[test]
    fn stream_stays_on_the_secondary_until_the_minimum_dwell_has_passed() {
        let t0 = Mono::ZERO;
        let mut health = stream_in_outage(t0);
        health.tick(t0 + secs(1));
        health.observe(served(A), t0 + secs(1));
        health.tick(t0 + secs(121));
        assert_eq!(health.phase(), HealthPhase::Recovering);
        health.observe(HealthSignal::Handover { done: true }, t0 + secs(122));
        assert_eq!(health.phase(), HealthPhase::Recovering);
        assert_eq!(health.tick(t0 + secs(299)), None);
        assert_eq!(health.tick(t0 + secs(300)), Some(HealthPhase::Up));
    }

    #[test]
    fn a_failed_handover_is_an_outage() {
        let t0 = Mono::ZERO;
        let mut health = stream_in_outage(t0);
        health.tick(t0 + secs(1));
        health.observe(served(A), t0 + secs(1));
        health.tick(t0 + secs(121));
        assert_eq!(health.observe(HealthSignal::Handover { done: false }, t0 + secs(125)), Some(HealthPhase::Outage));
        assert_eq!(health.next_probe_at(), Some(t0 + secs(126)));
    }

    #[test]
    fn handover_signals_mean_nothing_to_a_rest_machine() {
        let t0 = Mono::ZERO;
        let mut health = rest_in_outage(t0);
        health.tick(t0 + secs(30));
        health.observe(served(A), t0 + secs(30));
        assert_eq!(health.observe(HealthSignal::Handover { done: false }, t0 + secs(31)), None);
        assert_eq!(health.phase(), HealthPhase::Recovering);
    }

    #[test]
    fn a_stream_that_flips_too_often_is_pinned_and_stops_probing() {
        let t0 = Mono::ZERO;
        let mut health = stream(t0);
        let mut now = t0;
        for round in 0..4 {
            health.observe(down(A), now);
            health.observe(down(B), now);
            assert_eq!(health.phase(), HealthPhase::Outage);
            assert_eq!(health.pinned(), round == 3);
            if health.pinned() {
                break;
            }
            now = health.next_probe_at().unwrap();
            health.tick(now);
            health.observe(served(A), now);
            now += secs(120);
            health.tick(now);
            health.observe(HealthSignal::Handover { done: true }, now);
            now += secs(300);
            assert_eq!(health.tick(now), Some(HealthPhase::Up));
        }
        assert!(health.pinned());
        assert_eq!(health.next_probe_at(), None);
        assert_eq!(health.tick(now + secs(100_000)), None);
        assert_eq!(health.phase(), HealthPhase::Outage);
    }

    #[test]
    fn releasing_a_pin_resumes_probing_from_the_first_wait() {
        let t0 = Mono::ZERO;
        let mut health = stream(t0);
        let mut now = t0;
        for _ in 0..4 {
            health.observe(down(A), now);
            health.observe(down(B), now);
            if health.pinned() {
                break;
            }
            now = health.next_probe_at().unwrap();
            health.tick(now);
            health.observe(served(A), now);
            now += secs(120);
            health.tick(now);
            health.observe(HealthSignal::Handover { done: true }, now);
            now += secs(300);
            health.tick(now);
        }
        assert!(health.pinned());
        health.release_pin(now);
        assert!(!health.pinned());
        assert_eq!(health.next_probe_at(), Some(now + secs(1)));
    }

    #[test]
    fn flips_older_than_an_hour_do_not_count_towards_the_pin() {
        let t0 = Mono::ZERO;
        let mut health = stream(t0);
        let mut now = t0;
        for _ in 0..6 {
            health.observe(down(A), now);
            health.observe(down(B), now);
            assert!(!health.pinned());
            now = health.next_probe_at().unwrap();
            health.tick(now);
            health.observe(served(A), now);
            now += secs(120);
            health.tick(now);
            health.observe(HealthSignal::Handover { done: true }, now);
            now += secs(300);
            assert_eq!(health.tick(now), Some(HealthPhase::Up));
            now += secs(1300);
        }
    }

    #[test]
    fn rest_never_pins() {
        let t0 = Mono::ZERO;
        let mut health = rest(t0);
        let mut now = t0;
        for _ in 0..10 {
            health.observe(down(A), now);
            health.observe(down(B), now);
            now = health.next_probe_at().unwrap();
            health.tick(now);
            health.observe(served(A), now);
            now += secs(120);
            assert_eq!(health.tick(now), Some(HealthPhase::Up));
        }
        assert!(!health.pinned());
    }

    #[test]
    fn the_report_shows_wall_clock_times() {
        let t0 = Mono::ZERO;
        let health = rest_in_outage(t0);
        let report = health.report(t0 + secs(10), 1_000_000);
        assert_eq!(report.broker, Broker::Kiwoom);
        assert_eq!(report.phase, HealthPhase::Outage);
        assert_eq!(report.since_ms, 990_000);
        assert_eq!(report.next_probe_ms, Some(1_020_000));
        assert_eq!(report.witnesses_down, 2);
        assert!(!report.pinned);
    }
}
