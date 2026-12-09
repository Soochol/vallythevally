use std::collections::BTreeMap;
use std::time::Duration;

use contract::Broker;
use contract::health::{HealthCause, HealthState};

use super::{BrokerHealth, CapState, Evidence, EvidenceOutcome, EvidenceStrength, HealthPhase, HealthPolicy, HealthSignal, Mono, ScheduledWindows, UpstreamFault, Witness};

const STREAK_CAP: usize = 4;

pub trait Jitter {
    fn unit(&mut self) -> f64;
}

impl<F: FnMut() -> f64> Jitter for F {
    fn unit(&mut self) -> f64 {
        self()
    }
}

#[derive(Debug, Clone, Copy)]
pub struct NoJitter;

impl Jitter for NoJitter {
    fn unit(&mut self) -> f64 {
        0.5
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdmissionMode {
    Gated,
    Open,
}

#[derive(Debug)]
pub struct RequestPolicy {
    pub evidence_window: Duration,
    pub weak_retry_delay: Option<(Duration, Duration)>,
    pub same_witness_faults: usize,
    pub path_waits: &'static [Duration],
    pub path_memory: Duration,
    pub distinct_witnesses_for_down: usize,
    pub wait_spread: f64,
    pub probe_lease: Duration,
    pub admission: AdmissionMode,
    pub outage: &'static HealthPolicy,
}

pub const QUERY_OUTAGE_POLICY: HealthPolicy = HealthPolicy {
    suspect_grace: Duration::from_secs(20),
    outage_witnesses: 2,
    lone_witness_outage_after: Duration::MAX,
    probe_waits: &[Duration::from_secs(30), Duration::from_secs(60), Duration::from_secs(120), Duration::from_secs(300)],
    clean_before_up: Duration::from_secs(120),
    clean_counted_in: HealthPhase::Recovering,
    min_dwell: Duration::ZERO,
    max_flips_per_hour: 0,
};

pub const QUERY_POLICY: RequestPolicy = RequestPolicy {
    evidence_window: Duration::from_secs(20),
    weak_retry_delay: Some((Duration::from_millis(300), Duration::from_millis(800))),
    same_witness_faults: 3,
    path_waits: &[Duration::from_secs(5), Duration::from_secs(15), Duration::from_secs(30)],
    path_memory: Duration::from_secs(120),
    distinct_witnesses_for_down: 2,
    wait_spread: 0.2,
    probe_lease: Duration::from_secs(30),
    admission: AdmissionMode::Gated,
    outage: &QUERY_OUTAGE_POLICY,
};

pub const TRADE_POLICY: RequestPolicy = RequestPolicy {
    weak_retry_delay: None,
    admission: AdmissionMode::Open,
    ..QUERY_POLICY
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    Allow,
    Probe,
    Hold { until: Option<Mono> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryPermit {
    Denied,
    Granted { after: Duration },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RequestVerdict {
    pub changed: Option<CapState>,
    pub retry: RetryPermit,
}

#[derive(Debug, Clone, Copy)]
struct PathRecord {
    faults: [Mono; STREAK_CAP],
    count: usize,
    last_fault: Mono,
    retry_spent: bool,
    gate_level: usize,
    gate_until: Mono,
}

impl PathRecord {
    fn new(at: Mono) -> PathRecord {
        PathRecord { faults: [Mono::ZERO; STREAK_CAP], count: 0, last_fault: at, retry_spent: false, gate_level: 0, gate_until: Mono::ZERO }
    }

    fn note_fault(&mut self, at: Mono, policy: &RequestPolicy) {
        let live_from = self.faults[..self.count].iter().position(|fault| at.saturating_duration_since(*fault) <= policy.evidence_window).unwrap_or(self.count);
        self.faults.copy_within(live_from..self.count, 0);
        self.count -= live_from;
        if self.count == 0 {
            self.retry_spent = false;
        }
        if self.gate_level > 0 && at.saturating_duration_since(self.gate_until) > policy.path_memory {
            self.gate_level = 0;
        }
        if self.count == STREAK_CAP {
            self.faults.copy_within(1.., 0);
            self.count -= 1;
        }
        self.faults[self.count] = at;
        self.count += 1;
        self.last_fault = at;
    }

    fn gated_at(&self, now: Mono) -> bool {
        self.gate_until > now
    }

    fn alive(&self, now: Mono, policy: &RequestPolicy) -> bool {
        self.gated_at(now) || now.saturating_duration_since(self.last_fault) <= policy.evidence_window.max(policy.path_memory)
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct Blocks(u8);

impl Blocks {
    const LIMITED: u8 = 1;
    const OURS: u8 = 2;
    const AUTH: u8 = 4;

    fn bit(cause: HealthCause) -> u8 {
        match cause {
            HealthCause::Limited => Blocks::LIMITED,
            HealthCause::Ours => Blocks::OURS,
            HealthCause::Auth => Blocks::AUTH,
            HealthCause::Upstream | HealthCause::Scheduled => 0,
        }
    }

    fn cause(self) -> Option<HealthCause> {
        [(Blocks::AUTH, HealthCause::Auth), (Blocks::OURS, HealthCause::Ours), (Blocks::LIMITED, HealthCause::Limited)].into_iter().find(|(bit, _)| self.0 & bit != 0).map(|(_, cause)| cause)
    }
}

#[derive(Debug)]
pub struct RequestHealth {
    policy: &'static RequestPolicy,
    windows: ScheduledWindows,
    inner: BrokerHealth,
    paths: BTreeMap<Witness, PathRecord>,
    probe_holder: Option<(Witness, Mono)>,
    scheduled_end: Option<Mono>,
    blocks: Blocks,
    known: bool,
    shown: CapState,
}

impl RequestHealth {
    pub fn new(broker: Broker, policy: &'static RequestPolicy, windows: ScheduledWindows, now: Mono) -> RequestHealth {
        RequestHealth {
            policy,
            windows,
            inner: BrokerHealth::new(broker, policy.outage, now),
            paths: BTreeMap::new(),
            probe_holder: None,
            scheduled_end: None,
            blocks: Blocks::default(),
            known: false,
            shown: CapState::unknown(now),
        }
    }

    pub fn state(&self) -> CapState {
        self.shown
    }

    pub fn phase(&self) -> HealthPhase {
        self.inner.phase()
    }

    pub fn next_probe_at(&self) -> Option<Mono> {
        self.inner.next_probe_at()
    }

    pub fn pinned(&self) -> bool {
        self.inner.pinned()
    }

    pub fn path_gate_until(&self, witness: Witness, now: Mono) -> Option<Mono> {
        self.paths.get(&witness).filter(|record| record.gated_at(now)).map(|record| record.gate_until)
    }

    pub fn reanchor(&mut self, windows: ScheduledWindows) {
        self.windows = windows;
    }

    pub fn mark_known(&mut self, now: Mono) -> Option<CapState> {
        self.known = true;
        self.refresh(now)
    }

    pub fn block(&mut self, cause: HealthCause, now: Mono) -> Option<CapState> {
        self.blocks.0 |= Blocks::bit(cause);
        self.refresh(now)
    }

    pub fn unblock(&mut self, cause: HealthCause, now: Mono) -> Option<CapState> {
        self.blocks.0 &= !Blocks::bit(cause);
        self.refresh(now)
    }

    pub fn release_pin(&mut self, now: Mono) -> Option<CapState> {
        self.inner.release_pin(now);
        self.refresh(now)
    }

    pub fn tick(&mut self, now: Mono) -> Option<CapState> {
        self.advance(now);
        self.refresh(now)
    }

    pub fn admit(&mut self, witness: Witness, now: Mono) -> Admission {
        self.advance(now);
        if self.policy.admission == AdmissionMode::Open {
            return Admission::Allow;
        }
        match self.inner.phase() {
            HealthPhase::Outage => Admission::Hold { until: self.inner.next_probe_at() },
            HealthPhase::Probing => match self.probe_holder {
                Some((_, leased_at)) if now.saturating_duration_since(leased_at) < self.policy.probe_lease => Admission::Hold { until: Some(leased_at + self.policy.probe_lease) },
                _ => {
                    self.probe_holder = Some((witness, now));
                    Admission::Probe
                }
            },
            HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Recovering => match self.path_gate_until(witness, now) {
                Some(until) => Admission::Hold { until: Some(until) },
                None => Admission::Allow,
            },
        }
    }

    pub fn observe(&mut self, evidence: Evidence, jitter: &mut dyn Jitter) -> RequestVerdict {
        let now = evidence.at;
        self.advance(now);
        let retry = match self.inner.phase() {
            HealthPhase::Outage => RetryPermit::Denied,
            HealthPhase::Probing => {
                self.observe_probe(evidence, jitter);
                RetryPermit::Denied
            }
            HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Recovering => self.observe_open(evidence, jitter),
        };
        RequestVerdict { changed: self.refresh(now), retry }
    }

    fn observe_open(&mut self, evidence: Evidence, jitter: &mut dyn Jitter) -> RetryPermit {
        let Evidence { witness, outcome, strength, at } = evidence;
        if outcome == EvidenceOutcome::Served {
            self.known = true;
            self.paths.remove(&witness);
            self.inner.observe(HealthSignal::Served { witness }, at);
            return RetryPermit::Denied;
        }
        let policy = self.policy;
        let record = self.paths.entry(witness).or_insert_with(|| PathRecord::new(at));
        record.note_fault(at, policy);
        let streak_reached = record.count >= policy.same_witness_faults.min(STREAK_CAP);
        let failed_after_gate = record.gate_level > 0 && !record.gated_at(at);
        let may_retry = !record.retry_spent && record.gate_level == 0;
        if strength == EvidenceStrength::Strong || self.recent_witnesses(at) >= policy.distinct_witnesses_for_down {
            self.go_down(witness, at, jitter);
            return RetryPermit::Denied;
        }
        if (streak_reached || failed_after_gate) && !policy.path_waits.is_empty() {
            self.gate_path(witness, at);
            return RetryPermit::Denied;
        }
        match policy.weak_retry_delay {
            Some((shortest, longest)) if may_retry => {
                if let Some(record) = self.paths.get_mut(&witness) {
                    record.retry_spent = true;
                }
                RetryPermit::Granted { after: shortest + (longest - shortest).mul_f64(jitter.unit().clamp(0.0, 1.0)) }
            }
            _ => RetryPermit::Denied,
        }
    }

    fn observe_probe(&mut self, evidence: Evidence, jitter: &mut dyn Jitter) {
        let Evidence { witness, outcome, at, .. } = evidence;
        match outcome {
            EvidenceOutcome::Served => {
                self.known = true;
                self.probe_holder = None;
                let change = self.inner.observe(HealthSignal::Served { witness }, at);
                self.after_phase(change, at, jitter);
            }
            EvidenceOutcome::Fault => {
                let answers_the_probe = self.policy.admission == AdmissionMode::Open || self.probe_holder.is_some_and(|(holder, _)| holder == witness);
                if answers_the_probe {
                    self.probe_holder = None;
                    let change = self.inner.observe(HealthSignal::Failed { witness, fault: UpstreamFault::Down }, at);
                    self.after_phase(change, at, jitter);
                }
            }
        }
    }

    fn recent_witnesses(&self, now: Mono) -> usize {
        self.paths.values().filter(|record| now.saturating_duration_since(record.last_fault) <= self.policy.evidence_window).count()
    }

    fn gate_path(&mut self, witness: Witness, now: Mono) {
        let waits = self.policy.path_waits;
        if let Some(record) = self.paths.get_mut(&witness) {
            let wait = waits[record.gate_level.min(waits.len() - 1)];
            record.gate_level += 1;
            record.gate_until = now + wait;
            record.count = 0;
            record.retry_spent = true;
        }
    }

    fn go_down(&mut self, witness: Witness, now: Mono, jitter: &mut dyn Jitter) {
        let change = self.inner.observe(HealthSignal::OnlyWitnessDown { witness }, now);
        self.after_phase(change, now, jitter);
    }

    fn after_phase(&mut self, change: Option<HealthPhase>, now: Mono, jitter: &mut dyn Jitter) {
        match change {
            Some(HealthPhase::Outage) => self.on_outage_scheduled(now, jitter),
            Some(HealthPhase::Up) => self.scheduled_end = None,
            Some(HealthPhase::Recovering | HealthPhase::Probing) => self.probe_holder = None,
            Some(HealthPhase::Suspect) | None => {}
        }
    }

    fn on_outage_scheduled(&mut self, now: Mono, jitter: &mut dyn Jitter) {
        self.paths.clear();
        self.probe_holder = None;
        let grace = self.windows.grace();
        self.scheduled_end = match self.windows.covering_end(now) {
            Some(end) => Some(end.max(self.scheduled_end.unwrap_or(end))),
            None => self.scheduled_end.filter(|end| now < *end + grace),
        };
        if let Some(end) = self.scheduled_end.filter(|end| now < *end) {
            self.inner.set_next_probe(end);
            return;
        }
        let Some(probe_at) = self.inner.next_probe_at() else { return };
        let wait = probe_at.saturating_duration_since(now);
        let longest = self.policy.outage.probe_waits.last().is_some_and(|last| wait >= *last);
        let signed = jitter.unit().clamp(0.0, 1.0) * 2.0 - 1.0;
        let spread = if longest { signed.abs() } else { signed };
        self.inner.set_next_probe(now + wait.mul_f64(1.0 + self.policy.wait_spread * spread));
    }

    fn advance(&mut self, now: Mono) {
        let change = self.inner.tick(now);
        self.after_phase(change, now, &mut NoJitter);
    }

    fn compute(&self, now: Mono) -> (HealthState, HealthCause, Option<Mono>) {
        if let Some(cause) = self.blocks.cause() {
            return (HealthState::Down, cause, None);
        }
        match self.inner.phase() {
            HealthPhase::Outage | HealthPhase::Probing => {
                let retry_at = (self.inner.phase() == HealthPhase::Outage).then(|| self.inner.next_probe_at()).flatten();
                let paused = self.scheduled_end.is_some_and(|end| now < end + self.windows.grace());
                if paused { (HealthState::Paused, HealthCause::Scheduled, retry_at) } else { (HealthState::Down, HealthCause::Upstream, retry_at) }
            }
            HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Recovering => {
                if self.paths.values().any(|record| record.gated_at(now)) {
                    (HealthState::Degraded, HealthCause::Upstream, None)
                } else if self.known {
                    (HealthState::Ok, HealthCause::Upstream, None)
                } else {
                    (HealthState::Unknown, HealthCause::Upstream, None)
                }
            }
        }
    }

    fn refresh(&mut self, now: Mono) -> Option<CapState> {
        let policy = self.policy;
        self.paths.retain(|_, record| record.alive(now, policy));
        let (state, cause, retry_at) = self.compute(now);
        let same_label = self.shown.state == state && self.shown.cause == cause;
        if same_label && self.shown.retry_at == retry_at {
            return None;
        }
        let since = if same_label { self.shown.since } else { now };
        self.shown = CapState { state, since, retry_at, cause };
        Some(self.shown)
    }
}
