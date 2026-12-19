use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use broker_core::limit::{KIS_SENDS_PER_WINDOW, RateWindows};
use broker_core::seats::{BlockReason, KeyId, KeyState, PoolStatus, SeatPlan, SeatPool};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::BrokerKey;
use contract::gateway::{BrokerSessionState, GatewayErrorCode};
use domain::Symbol;
use kis_core::error::Category as KisCategory;
use kiwoom_core::error::{Category, CodeKey, Failure};

use crate::call::Output;
use crate::event::EngineEvent;
use crate::market::Market;

use super::key::{Drain, Entry, KeyPhase, ParkReason, PhaseTarget};
use super::origin::OriginShelf;
use super::{Engine, HostCapabilities};

enum Standing {
    Unsupported,
    Disabled,
    Blocked(BlockReason),
    IpRegistrationNeeded,
    Active,
}

impl From<KeyState> for Standing {
    fn from(state: KeyState) -> Standing {
        match state {
            KeyState::Active => Standing::Active,
            KeyState::Disabled => Standing::Disabled,
            KeyState::Blocked { reason, .. } => Standing::Blocked(reason),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Rejection {
    Ip,
    Key(BlockReason),
}

impl Rejection {
    pub(super) fn kiwoom_call(failure: &Failure) -> Option<Rejection> {
        match failure.category() {
            Category::AuthBlocked if failure.detail() == Some(CodeKey::Rest(8050)) => Some(Rejection::Ip),
            Category::AuthBlocked => Some(Rejection::Key(BlockReason::TokenRejected)),
            Category::TokenInvalid => Some(Rejection::Key(BlockReason::TokenLost)),
            _ => None,
        }
    }

    pub(super) fn kis_call(category: KisCategory) -> Option<Rejection> {
        match category {
            KisCategory::AuthBlocked => Some(Rejection::Key(BlockReason::TokenRejected)),
            KisCategory::TokenInvalid => Some(Rejection::Key(BlockReason::TokenLost)),
            _ => None,
        }
    }

    pub(super) fn error_code(self) -> GatewayErrorCode {
        match self {
            Rejection::Ip | Rejection::Key(BlockReason::TokenRejected | BlockReason::InUseElsewhere) => GatewayErrorCode::AuthBlocked,
            Rejection::Key(BlockReason::TokenLost) => GatewayErrorCode::TokenInvalid,
        }
    }
}

struct Toggle {
    plan: Option<SeatPlan>,
    reparks_unusable: bool,
}

pub(super) struct KeyStates {
    capabilities: HostCapabilities,
    pool: SeatPool,
    kis: BTreeMap<KeyId, KeyState>,
    pending_disabled: HashSet<KeyId>,
}

impl KeyStates {
    pub(super) fn new(capabilities: HostCapabilities) -> KeyStates {
        KeyStates { capabilities, pool: SeatPool::new(), kis: BTreeMap::new(), pending_disabled: HashSet::new() }
    }

    pub(super) fn capabilities(&self) -> HostCapabilities {
        self.capabilities
    }

    pub(super) fn pool(&self) -> &SeatPool {
        &self.pool
    }

    pub(super) fn want(&mut self, symbols: Vec<SymbolCode>, held: Vec<SymbolCode>) -> SeatPlan {
        self.pool.want(symbols, held)
    }

    pub(super) fn refuse(&mut self, id: KeyId, symbols: &BTreeSet<Symbol>, until_ms: i64) -> SeatPlan {
        let codes: Vec<SymbolCode> = self.pool.symbols_of(&id).filter(|code| Market::parse_symbol(code).is_some_and(|symbol| symbols.contains(&symbol))).cloned().collect();
        self.pool.refuse(codes, until_ms)
    }

    pub(super) fn readmit(&mut self, now_ms: i64) -> Option<SeatPlan> {
        self.pool.readmit(now_ms)
    }

    pub(super) fn state(&self, id: KeyId) -> Option<KeyState> {
        self.kis.get(&id).copied().or_else(|| self.pool.key_state(&id))
    }

    pub(super) fn supports(&self, broker: Broker) -> bool {
        broker != Broker::Kis || self.capabilities.kis
    }

    pub(super) fn awaits_ip_registration(&self, broker: Broker) -> bool {
        broker == Broker::Kiwoom && self.pool.status() != PoolStatus::Running
    }

    pub(super) fn ip_scoped(&self, id: KeyId) -> bool {
        !self.kis.contains_key(&id)
    }

    fn standing(&self, id: KeyId) -> Option<Standing> {
        match self.kis.get(&id) {
            Some(_) if !self.capabilities.kis => Some(Standing::Unsupported),
            Some(&state) => Some(state.into()),
            None => Some(match self.pool.key_state(&id)? {
                KeyState::Active if self.pool.status() != PoolStatus::Running => Standing::IpRegistrationNeeded,
                state => state.into(),
            }),
        }
    }

    fn set_kis_supported(&mut self, kis: bool) -> bool {
        std::mem::replace(&mut self.capabilities.kis, kis) != kis
    }

    fn add(&mut self, id: KeyId, broker: Broker) -> Option<SeatPlan> {
        let disabled = self.pending_disabled.remove(&id);
        match broker {
            Broker::Kiwoom => {
                if disabled {
                    let _ = self.pool.set_disabled(id, true);
                }
                Some(self.pool.add_key(id))
            }
            Broker::Kis => {
                self.kis.insert(id, if disabled { KeyState::Disabled } else { KeyState::Active });
                None
            }
        }
    }

    fn remove(&mut self, id: KeyId) -> Option<SeatPlan> {
        self.pending_disabled.remove(&id);
        if self.kis.remove(&id).is_some() {
            return None;
        }
        self.pool.key_state(&id).is_some().then(|| self.pool.remove_key(id))
    }

    fn hold_disabled(&mut self, id: KeyId, disabled: bool) {
        if disabled {
            self.pending_disabled.insert(id);
        } else {
            self.pending_disabled.remove(&id);
        }
    }

    fn set_disabled(&mut self, id: KeyId, disabled: bool) -> Toggle {
        match self.kis.get_mut(&id) {
            Some(state) => {
                *state = match *state {
                    _ if disabled => KeyState::Disabled,
                    KeyState::Disabled => KeyState::Active,
                    kept => kept,
                };
                Toggle { plan: None, reparks_unusable: true }
            }
            None => Toggle { plan: Some(self.pool.set_disabled(id, disabled)), reparks_unusable: false },
        }
    }

    fn block(&mut self, id: KeyId, reason: BlockReason, now_ms: i64) -> Option<SeatPlan> {
        match self.kis.get_mut(&id) {
            Some(state) => {
                if *state == KeyState::Active {
                    *state = KeyState::Blocked { reason, since_ms: now_ms };
                }
                None
            }
            None => Some(self.pool.block_key(id, reason, now_ms)),
        }
    }

    fn unblock(&mut self, id: KeyId) -> Option<SeatPlan> {
        match self.kis.get_mut(&id) {
            Some(state) => {
                if matches!(state, KeyState::Blocked { .. }) {
                    *state = KeyState::Active;
                }
                None
            }
            None => Some(self.pool.unblock_key(id)),
        }
    }

    fn reject_ip(&mut self, id: KeyId, now_ms: i64) -> Option<SeatPlan> {
        self.pool.key_state(&id).is_some().then(|| self.pool.ip_rejected(id, now_ms))
    }

    fn reconnect(&mut self) -> SeatPlan {
        self.pool.reconnect()
    }
}

impl Engine {
    pub(super) fn usable(&self, id: KeyId) -> bool {
        matches!(self.states.standing(id), Some(Standing::Active))
    }

    pub(super) fn park_reason_for(&self, id: KeyId) -> ParkReason {
        match self.states.standing(id) {
            Some(Standing::Unsupported) => ParkReason::Unsupported,
            Some(Standing::Disabled) => ParkReason::Disabled,
            Some(Standing::Blocked(BlockReason::InUseElsewhere)) => ParkReason::InUseElsewhere,
            Some(Standing::Blocked(BlockReason::TokenRejected)) => ParkReason::TokenRejected,
            Some(Standing::Blocked(BlockReason::TokenLost)) => ParkReason::TokenLost,
            Some(Standing::IpRegistrationNeeded) => ParkReason::IpRegistrationNeeded,
            Some(Standing::Active) | None => ParkReason::Idle,
        }
    }

    pub(super) fn apply_optional_plan(&mut self, now_ms: i64, plan: Option<SeatPlan>, out: &mut Vec<Output>) {
        if let Some(plan) = plan {
            self.apply_plan(now_ms, plan, out);
        }
    }

    fn ip_scoped_keys(&self) -> Vec<KeyId> {
        self.keys.keys().copied().filter(|id| self.states.ip_scoped(*id)).collect()
    }

    pub(super) fn set_host_capabilities(&mut self, now_ms: i64, kis: bool, out: &mut Vec<Output>) {
        if !self.states.set_kis_supported(kis) {
            return;
        }
        let kis_ids: Vec<KeyId> = self.keys.keys().copied().filter(|id| !self.states.ip_scoped(*id)).collect();
        for id in kis_ids {
            if self.usable(id) {
                self.enter(now_ms, id, PhaseTarget::Issue, out);
            } else {
                let reason = self.park_reason_for(id);
                self.enter(now_ms, id, PhaseTarget::Parked(reason), out);
            }
        }
    }

    pub(super) fn add_key(&mut self, now_ms: i64, id: KeyId, key: BrokerKey, out: &mut Vec<Output>) {
        if self.keys.contains_key(&id) {
            return;
        }
        let broker = key.broker;
        let windows = match broker {
            Broker::Kiwoom => RateWindows::kiwoom_real(),
            Broker::Kis => RateWindows::new(KIS_SENDS_PER_WINDOW),
        };
        self.keys.insert(id, Entry { key, phase: KeyPhase::Parked(ParkReason::Idle), shown: None, market: Market::default(), windows, origins: OriginShelf::default(), buying_powers: HashMap::new(), order_accept_seq: 0, credit_buying_powers: HashMap::new(), kis_credit_orders: HashSet::new(), kis_approval: None, kis_cipher: None });
        let plan = self.states.add(id, broker);
        self.apply_optional_plan(now_ms, plan, out);
        if self.usable(id) {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        } else {
            let reason = self.park_reason_for(id);
            if let Some(entry) = self.keys.get_mut(&id) {
                entry.phase = KeyPhase::Parked(reason);
            }
        }
    }

    pub(super) fn remove_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if self.keys.contains_key(&id) {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
            self.keys.remove(&id);
        }
        let plan = self.states.remove(id);
        self.apply_optional_plan(now_ms, plan, out);
    }

    pub(super) fn set_key_disabled(&mut self, now_ms: i64, id: KeyId, disabled: bool, out: &mut Vec<Output>) {
        if !self.keys.contains_key(&id) {
            return self.states.hold_disabled(id, disabled);
        }
        let toggle = self.states.set_disabled(id, disabled);
        if disabled {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::Disabled), out);
        } else if toggle.reparks_unusable && !self.usable(id) {
            let reason = self.park_reason_for(id);
            self.enter(now_ms, id, PhaseTarget::Parked(reason), out);
        } else if self.keys.get(&id).is_some_and(|entry| matches!(entry.phase, KeyPhase::Parked(_))) {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
        self.apply_optional_plan(now_ms, toggle.plan, out);
    }

    pub(super) fn retry_key(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let plan = self.states.unblock(id);
        self.apply_optional_plan(now_ms, plan, out);
        self.enter(now_ms, id, PhaseTarget::Issue, out);
    }

    pub(super) fn reconnect(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        let plan = self.states.reconnect();
        self.apply_plan(now_ms, plan, out);
        for id in self.ip_scoped_keys() {
            self.enter(now_ms, id, PhaseTarget::Issue, out);
        }
    }

    pub(super) fn halt(&mut self, now_ms: i64, out: &mut Vec<Output>) {
        for id in self.ip_scoped_keys() {
            self.enter(now_ms, id, PhaseTarget::Parked(ParkReason::IpRegistrationNeeded), out);
            out.push(Output::Event(EngineEvent::Session { key: id, state: BrokerSessionState::AuthBlocked }));
        }
        self.drain_queues(now_ms, Drain::IpScoped, GatewayErrorCode::AuthBlocked, out);
    }

    pub(super) fn block(&mut self, now_ms: i64, id: KeyId, reason: BlockReason, out: &mut Vec<Output>) {
        if !self.keys.contains_key(&id) {
            return;
        }
        let park = match reason {
            BlockReason::InUseElsewhere => ParkReason::InUseElsewhere,
            BlockReason::TokenRejected => ParkReason::TokenRejected,
            BlockReason::TokenLost => ParkReason::TokenLost,
        };
        let state = if reason == BlockReason::InUseElsewhere { BrokerSessionState::KeyInUseElsewhere } else { BrokerSessionState::AuthBlocked };
        let plan = self.states.block(id, reason, now_ms);
        self.enter(now_ms, id, PhaseTarget::Parked(park), out);
        out.push(Output::Event(EngineEvent::Session { key: id, state }));
        self.apply_optional_plan(now_ms, plan, out);
    }

    pub(super) fn reject_ip(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        let plan = self.states.reject_ip(id, now_ms);
        self.apply_optional_plan(now_ms, plan, out);
    }

    pub(super) fn reject(&mut self, now_ms: i64, id: KeyId, rejection: Rejection, out: &mut Vec<Output>) {
        match rejection {
            Rejection::Ip => self.reject_ip(now_ms, id, out),
            Rejection::Key(reason) => self.block(now_ms, id, reason, out),
        }
    }
}
