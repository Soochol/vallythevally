use std::collections::BTreeMap;
use std::time::Duration;

use broker_core::health::{Admission, Evidence, HealthCapability, HealthScope, HealthState, Jitter, Mono, RetryPermit, ScheduledWindows, ScopeHealth, StreamEvent, TradeEvent, WallAnchor, Witness};
use broker_core::seats::{KeyId, KeyState};
use contract::Broker;
use contract::gateway::BrokerAccountNo;
use contract::health::{HealthCause, HealthSnapshot, HealthSource};
use contract::key_owner::KeyOwnerFingerprint;

use crate::call::Output;
use crate::event::EngineEvent;

use super::Engine;
use super::key::Entry;

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const STUCK_WAKE_MS: i64 = 250;

pub(super) fn mono_at(now_ms: i64) -> Mono {
    Mono::from_duration(Duration::from_millis(u64::try_from(now_ms).unwrap_or(0)))
}

fn millis_of(at: Mono) -> i64 {
    i64::try_from(at.since_origin().as_nanos().div_ceil(1_000_000)).unwrap_or(i64::MAX)
}

fn fnv(text: &str) -> u64 {
    text.bytes().fold(FNV_OFFSET, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME))
}

pub(super) fn kis_witness(tr_id: &str) -> Witness {
    Witness(fnv(tr_id))
}

struct SplitMix(u64);

impl Jitter for SplitMix {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mixed = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        let mixed = mixed ^ (mixed >> 31);
        (mixed >> 11) as f64 / (1u64 << 53) as f64
    }
}

struct KeyHealth {
    scope: ScopeHealth,
    owner: KeyOwnerFingerprint,
    windows: ScheduledWindows,
    jitter: SplitMix,
}

impl KeyHealth {
    fn wake_ms(&self, now_ms: i64) -> Option<i64> {
        let grace_ms = i64::try_from(self.windows.grace().as_millis()).unwrap_or(i64::MAX);
        [HealthCapability::Stream, HealthCapability::Query, HealthCapability::Trade]
            .into_iter()
            .filter_map(|capability| {
                let state = self.scope.state(capability);
                let retry_ms = millis_of(state.retry_at?);
                let paused = state.state == HealthState::Paused;
                match (retry_ms > now_ms, paused) {
                    (true, _) => Some(retry_ms),
                    (false, true) => Some(retry_ms.saturating_add(grace_ms)).filter(|due_ms| *due_ms > now_ms),
                    (false, false) => Some(now_ms.saturating_add(STUCK_WAKE_MS)),
                }
            })
            .min()
    }
}

pub(super) struct HealthBoard {
    keys: BTreeMap<KeyId, KeyHealth>,
    seq: u64,
    announced: bool,
    changed: bool,
    shown_sources: Vec<(KeyId, Option<BrokerAccountNo>)>,
    last_now_ms: i64,
}

impl HealthBoard {
    pub(super) fn new(now_ms: i64) -> HealthBoard {
        HealthBoard { keys: BTreeMap::new(), seq: 0, announced: false, changed: false, shown_sources: Vec::new(), last_now_ms: now_ms }
    }

    pub(super) fn touch_clock(&mut self, now_ms: i64) {
        self.last_now_ms = now_ms;
    }

    pub(super) fn add(&mut self, id: KeyId, broker: Broker, now_ms: i64) {
        let Ok(owner) = KeyOwnerFingerprint::parse(&id.owner_hex()) else { return };
        let now = mono_at(now_ms);
        let anchor = WallAnchor::new(Mono::ZERO, 0);
        let windows = if broker == Broker::Kiwoom { ScheduledWindows::kiwoom(anchor) } else { ScheduledWindows::none(anchor) };
        let mut scope = ScopeHealth::new(HealthScope::keyed(broker, owner.clone()), windows, now);
        scope.stream().observe(StreamEvent::TrafficExpected { expected: false, at: now });
        let jitter = SplitMix(fnv(owner.as_str()) ^ u64::try_from(now_ms).unwrap_or(0));
        self.keys.insert(id, KeyHealth { scope, owner, windows, jitter });
        self.changed = true;
    }

    pub(super) fn remove(&mut self, id: KeyId) {
        if self.keys.remove(&id).is_some() {
            self.changed = true;
        }
    }

    pub(super) fn admit_query(&mut self, id: KeyId, witness: Witness, now_ms: i64) -> Admission {
        let Some(health) = self.keys.get_mut(&id) else { return Admission::Allow };
        let now = mono_at(now_ms);
        self.changed |= health.scope.query().tick(now).is_some();
        health.scope.query().admit(witness, now)
    }

    pub(super) fn observe_query(&mut self, id: KeyId, evidence: Evidence) -> RetryPermit {
        let Some(health) = self.keys.get_mut(&id) else { return RetryPermit::Denied };
        let verdict = health.scope.query().observe(evidence, &mut health.jitter);
        self.changed |= verdict.changed.is_some();
        verdict.retry
    }

    pub(super) fn observe_trade(&mut self, id: KeyId, evidence: Evidence) {
        let Some(health) = self.keys.get_mut(&id) else { return };
        self.changed |= health.scope.trade().observe(TradeEvent::Order(evidence), &mut health.jitter).is_some();
    }

    pub(super) fn stream(&mut self, id: KeyId, event: StreamEvent) {
        let Some(health) = self.keys.get_mut(&id) else { return };
        self.changed |= health.scope.stream().observe(event).is_some();
    }

    pub(super) fn session(&mut self, id: KeyId, ready: bool, now_ms: i64) {
        let Some(health) = self.keys.get_mut(&id) else { return };
        let at = mono_at(now_ms);
        if ready {
            self.changed |= health.scope.query().mark_known(at).is_some();
            self.changed |= health.scope.trade().observe(TradeEvent::SessionReady(at), &mut health.jitter).is_some();
        } else {
            self.changed |= health.scope.trade().observe(TradeEvent::SessionLost(at), &mut health.jitter).is_some();
        }
    }

    pub(super) fn auth(&mut self, id: KeyId, rejected: bool, now_ms: i64) {
        let Some(health) = self.keys.get_mut(&id) else { return };
        let at = mono_at(now_ms);
        let (trade, query) = if rejected {
            (TradeEvent::AuthRejected(at), health.scope.query().block(HealthCause::Auth, at))
        } else {
            (TradeEvent::AuthRestored(at), health.scope.query().unblock(HealthCause::Auth, at))
        };
        self.changed |= query.is_some();
        self.changed |= health.scope.trade().observe(trade, &mut health.jitter).is_some();
    }

    pub(super) fn tick(&mut self, now_ms: i64) {
        let now = mono_at(now_ms);
        for health in self.keys.values_mut() {
            self.changed |= health.scope.tick(now).iter().any(Option::is_some);
        }
    }

    pub(super) fn next_wake_ms(&self) -> Option<i64> {
        self.keys.values().filter_map(|health| health.wake_ms(self.last_now_ms)).min()
    }
}

impl Engine {
    fn reports_health(&self, id: KeyId, entry: &Entry) -> bool {
        self.states.supports(entry.key.broker) && !matches!(self.states.state(id), Some(KeyState::Disabled))
    }

    pub(super) fn show_health(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let same_sources = self
            .keys
            .iter()
            .filter(|(id, entry)| self.reports_health(**id, entry))
            .map(|(id, entry)| (id, entry.key.account_no.as_ref()))
            .eq(self.health.shown_sources.iter().map(|(id, account)| (id, account.as_ref())));
        if self.health.announced && !self.health.changed && same_sources {
            return;
        }
        let now = mono_at(now_ms);
        let mut sources = Vec::new();
        let mut shown_sources = Vec::new();
        for (id, entry) in &self.keys {
            if !self.reports_health(*id, entry) {
                continue;
            }
            shown_sources.push((*id, entry.key.account_no.clone()));
            let Some(health) = self.health.keys.get(id) else { continue };
            let source = HealthSource::Own { key: health.owner.clone(), account: entry.key.account_no.clone() };
            sources.push(health.scope.to_wire(source, now, now_ms));
        }
        self.health.seq += 1;
        self.health.announced = true;
        self.health.changed = false;
        self.health.shown_sources = shown_sources;
        out.push(Output::Event(EngineEvent::Health { snapshot: HealthSnapshot { seq: self.health.seq, at: now_ms, sources } }));
    }
}
