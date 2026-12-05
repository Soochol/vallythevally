use std::collections::{BTreeMap, BTreeSet};

use contract::Broker;
use contract::feed::SourceState;
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use server::kis::market_stream::KisSeats;
use server::market_source::health::HealthPhase;
use server::market_source::stream::SeatRules;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant, sleep_until};

use crate::broker::desired_feeds;
use crate::demand::{DEMAND_LINGER, DemandBook};
use crate::pool::{KeyName, KeyPool, KeyRole, KeySpec, Plan};

pub const SESSION_EVENT_BUFFER: usize = 4096;
pub const COMMAND_BUFFER: usize = 256;
pub const HANDOVER_TIMEOUT: Duration = Duration::from_secs(10);
pub const CANARY_REPORT_EVERY: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockReason {
    AuthBlocked,
    KeyInUse,
    Disconnected,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEvent {
    Live,
    Data(MarketData),
    Blocked(BlockReason),
}

pub trait KeySession: Send {
    fn set_desired(&mut self, desired: BTreeSet<DemandKey>);
}

pub trait SessionFactory: Send + 'static {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession>;

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IngestCommand {
    Demand(HubDemand),
    HubGone(HubId),
    Health { broker: Broker, phase: HealthPhase },
    StandbyHours { open: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaneState {
    Up,
    Down,
    Faulted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DemandSample {
    pub keys: usize,
    pub symbols: usize,
    pub kis_seats: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionSignal {
    Lane { broker: Broker, key: KeyName, standby: bool, state: LaneState },
    CanarySeen,
    Demand(DemandSample),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandoverOutcome {
    Completed(Broker),
    TimedOut(Broker),
}

#[derive(Debug, Clone)]
pub struct IngestConfig {
    pub always: BTreeSet<DemandKey>,
    pub linger: Duration,
    pub handover_timeout: Duration,
    pub handover_outcomes: Option<mpsc::Sender<HandoverOutcome>>,
    pub signals: Option<mpsc::Sender<SessionSignal>>,
    pub secondary_notice: bool,
    pub canary: Option<DemandKey>,
    pub standby_open: bool,
}

impl Default for IngestConfig {
    fn default() -> Self {
        IngestConfig {
            always: BTreeSet::from([DemandKey::vi()]),
            linger: DEMAND_LINGER,
            handover_timeout: HANDOVER_TIMEOUT,
            handover_outcomes: None,
            signals: None,
            secondary_notice: false,
            canary: None,
            standby_open: true,
        }
    }
}

struct Engine {
    book: DemandBook,
    pool: KeyPool,
    sessions: BTreeMap<KeyName, Box<dyn KeySession>>,
    sent: BTreeMap<KeyName, BTreeSet<DemandKey>>,
    interrupted: BTreeSet<DemandKey>,
    secondary: BTreeSet<DemandKey>,
    closed: BTreeSet<KeyName>,
    outlet: mpsc::Sender<IngestEvent>,
    factory: Box<dyn SessionFactory>,
    events: mpsc::Sender<(KeyName, SessionEvent)>,
    handover_timeout: Duration,
    handover_outcomes: Option<mpsc::Sender<HandoverOutcome>>,
    signals: Option<mpsc::Sender<SessionSignal>>,
    secondary_notice: bool,
    canary: Option<DemandKey>,
    canary_reported: Option<Instant>,
    deadlines: BTreeMap<DemandKey, Instant>,
    failback: Option<Broker>,
}

pub fn spawn(config: IngestConfig, keys: Vec<KeySpec>, factory: impl SessionFactory, outlet: mpsc::Sender<IngestEvent>) -> (mpsc::Sender<IngestCommand>, JoinHandle<()>) {
    let (commands, command_rx) = mpsc::channel(COMMAND_BUFFER);
    let (events, event_rx) = mpsc::channel(SESSION_EVENT_BUFFER);
    let mut factory: Box<dyn SessionFactory> = Box::new(factory);
    let closed: BTreeSet<KeyName> = keys.iter().filter(|key| key.role == KeyRole::Standby && !config.standby_open).map(|key| key.name.clone()).collect();
    let sessions = keys.iter().filter(|key| !closed.contains(&key.name)).map(|key| (key.name.clone(), factory.open(key, events.clone()))).collect();
    let engine = Engine {
        book: DemandBook::new(config.always, config.linger),
        pool: KeyPool::new(keys),
        sessions,
        sent: BTreeMap::new(),
        interrupted: BTreeSet::new(),
        secondary: BTreeSet::new(),
        closed,
        outlet,
        factory,
        events,
        handover_timeout: config.handover_timeout,
        handover_outcomes: config.handover_outcomes,
        signals: config.signals,
        secondary_notice: config.secondary_notice,
        canary: config.canary,
        canary_reported: None,
        deadlines: BTreeMap::new(),
        failback: None,
    };
    (commands, tokio::spawn(engine.run(command_rx, event_rx)))
}

impl Engine {
    async fn run(mut self, mut commands: mpsc::Receiver<IngestCommand>, mut events: mpsc::Receiver<(KeyName, SessionEvent)>) {
        self.start().await;
        loop {
            let expiry = self.book.next_expiry();
            let handover_deadline = self.deadlines.values().min().copied();
            tokio::select! {
                command = commands.recv() => match command {
                    Some(IngestCommand::Demand(demand)) => {
                        self.book.set_hub(demand.hub, demand.entries.iter().map(|entry| (entry.key(), entry.viewers)).collect(), Instant::now());
                        self.refresh().await;
                    }
                    Some(IngestCommand::HubGone(hub)) => {
                        self.book.drop_hub(hub, Instant::now());
                        self.refresh().await;
                    }
                    Some(IngestCommand::Health { broker, phase }) => self.on_health(broker, phase).await,
                    Some(IngestCommand::StandbyHours { open }) => self.on_standby_hours(open).await,
                    None => return,
                },
                Some((name, event)) = events.recv() => self.on_session(name, event).await,
                () = sleep_until(expiry.unwrap_or_else(Instant::now)), if expiry.is_some() => {
                    if self.book.expire(Instant::now()) {
                        self.refresh().await;
                    }
                }
                () = sleep_until(handover_deadline.unwrap_or_else(Instant::now)), if handover_deadline.is_some() => self.on_handover_timeout().await,
            }
        }
    }

    async fn start(&mut self) {
        let closed: Vec<KeyName> = self.closed.iter().cloned().collect();
        for name in closed {
            let factory = &self.factory;
            let plan = self.pool.key_failed(&name, &|key, demand| factory.serves(key, demand));
            self.apply(plan).await;
        }
        if let Some(canary) = self.canary.clone() {
            let holder = self.pool.keys().find(|spec| spec.role == KeyRole::Standby && self.factory.serves(spec, &canary)).map(|spec| spec.name.clone());
            if let Some(name) = holder {
                let plan = self.pool.set_canary(&name, canary);
                self.apply(plan).await;
            }
        }
        self.refresh().await;
    }

    fn signal(&self, signal: SessionSignal) {
        if let Some(signals) = &self.signals {
            let _ = signals.try_send(signal);
        }
    }

    fn sample_demand(&self, desired: &BTreeSet<DemandKey>) {
        if self.signals.is_none() {
            return;
        }
        let symbols: BTreeSet<&contract::SymbolCode> = desired.iter().map(|key| &key.symbol).collect();
        self.signal(SessionSignal::Demand(DemandSample { keys: desired.len(), symbols: symbols.len(), kis_seats: KisSeats::new(0).seats(&desired_feeds(desired)) }));
    }

    async fn refresh(&mut self) {
        let desired = self.book.desired();
        self.sample_demand(&desired);
        self.pool.set_viewers(self.book.viewers());
        let factory = &self.factory;
        let plan = self.pool.apply_desired(&desired, &|key, demand| factory.serves(key, demand));
        self.interrupted.retain(|key| desired.contains(key));
        self.apply(plan).await;
        let stranded: Vec<DemandKey> = self.pool.stranded().iter().filter(|key| !self.interrupted.contains(*key)).cloned().collect();
        for key in stranded {
            self.interrupt(key).await;
        }
    }

    async fn apply(&mut self, plan: Plan) {
        let deadline = Instant::now() + self.handover_timeout;
        for handover in &plan.handovers {
            self.deadlines.insert(handover.key.clone(), deadline);
        }
        for (name, desired) in plan.sessions {
            if self.sent.get(&name) == Some(&desired) {
                continue;
            }
            if let Some(session) = self.sessions.get_mut(&name) {
                session.set_desired(desired.clone());
            }
            self.sent.insert(name, desired);
        }
        for key in plan.interrupted {
            if !self.interrupted.contains(&key) {
                self.interrupt(key).await;
            }
        }
        self.deadlines.retain(|key, _| self.pool.pending_target(key).is_some());
        let pool = &self.pool;
        self.secondary.retain(|key| pool.owner_of(key).and_then(|name| pool.role_of(name)) == Some(KeyRole::Standby));
        if self.deadlines.is_empty()
            && let Some(broker) = self.failback.take()
        {
            self.report(HandoverOutcome::Completed(broker)).await;
        }
    }

    async fn report(&mut self, outcome: HandoverOutcome) {
        if let Some(outcomes) = &self.handover_outcomes {
            let _ = outcomes.send(outcome).await;
        }
    }

    async fn on_health(&mut self, broker: Broker, phase: HealthPhase) {
        match phase {
            HealthPhase::Outage => {
                tracing::warn!(?broker, "증권사 단위 장애라 대기 키로 수요를 넘긴다");
                self.failback = None;
                self.deadlines.clear();
                let factory = &self.factory;
                let plan = self.pool.broker_down(broker, &|key, demand| factory.serves(key, demand));
                self.apply(plan).await;
            }
            HealthPhase::Recovering => {
                tracing::info!(?broker, "증권사가 안정돼 먼저 이은 뒤 대기 키를 내린다");
                let factory = &self.factory;
                let plan = self.pool.begin_failback(broker, &|key, demand| factory.serves(key, demand));
                if plan.handovers.is_empty() {
                    self.apply(plan).await;
                    self.report(HandoverOutcome::Completed(broker)).await;
                } else {
                    self.failback = Some(broker);
                    self.apply(plan).await;
                }
            }
            HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Probing => {}
        }
    }

    async fn on_handover_timeout(&mut self) {
        let now = Instant::now();
        if !self.deadlines.values().any(|deadline| *deadline <= now) {
            return;
        }
        let broker = self.failback.take();
        self.deadlines.clear();
        tracing::warn!(?broker, "넘김 시간 안에 첫 자료가 없어 대기 키에 머무른다");
        let plan = self.pool.cancel_handovers();
        self.apply(plan).await;
        if let Some(broker) = broker {
            self.report(HandoverOutcome::TimedOut(broker)).await;
        }
    }

    async fn interrupt(&mut self, key: DemandKey) {
        self.interrupted.insert(key.clone());
        let _ = self.outlet.send(IngestEvent::Source { key, state: SourceState::Interrupted }).await;
    }

    async fn on_standby_hours(&mut self, open: bool) {
        let standby: Vec<KeySpec> = self.pool.keys().filter(|spec| spec.role == KeyRole::Standby).cloned().collect();
        for spec in standby {
            if open {
                if self.closed.remove(&spec.name) {
                    self.sent.remove(&spec.name);
                    self.sessions.insert(spec.name.clone(), self.factory.open(&spec, self.events.clone()));
                }
            } else if self.closed.insert(spec.name.clone()) {
                let factory = &self.factory;
                let plan = self.pool.key_failed(&spec.name, &|key, demand| factory.serves(key, demand));
                self.apply(plan).await;
                self.sessions.remove(&spec.name);
                self.sent.remove(&spec.name);
            }
        }
        tracing::info!(open, "대기 키 세션을 장 시간에 맞춘다");
    }

    fn lane(&self, name: &KeyName, state: LaneState) {
        if let (Some(broker), Some(role)) = (self.pool.broker_of(name), self.pool.role_of(name)) {
            self.signal(SessionSignal::Lane { broker, key: name.clone(), standby: role == KeyRole::Standby, state });
        }
    }

    fn canary_seen(&mut self) {
        let now = Instant::now();
        if self.canary_reported.is_none_or(|at| now.duration_since(at) >= CANARY_REPORT_EVERY) {
            self.canary_reported = Some(now);
            self.signal(SessionSignal::CanarySeen);
        }
    }

    async fn on_session(&mut self, name: KeyName, event: SessionEvent) {
        if self.closed.contains(&name) {
            return;
        }
        match event {
            SessionEvent::Live => {
                self.lane(&name, LaneState::Up);
                let factory = &self.factory;
                let plan = self.pool.key_recovered(&name, &|key, demand| factory.serves(key, demand));
                self.apply(plan).await;
            }
            SessionEvent::Blocked(reason) => {
                tracing::warn!(key = %name.0, ?reason, "수집 키가 막혀 종목을 옮긴다");
                self.lane(&name, if reason == BlockReason::Disconnected { LaneState::Down } else { LaneState::Faulted });
                let factory = &self.factory;
                let plan = self.pool.key_failed(&name, &|key, demand| factory.serves(key, demand));
                self.apply(plan).await;
            }
            SessionEvent::Data(data) => {
                let key = data.key();
                if self.pool.is_canary(&name, &key) {
                    self.canary_seen();
                }
                let was_secondary = self.secondary.contains(&key);
                let mut restored = false;
                if self.pool.pending_target(&key) == Some(&name) {
                    let plan = self.pool.handover_done(&key, &name);
                    self.apply(plan).await;
                    restored = true;
                }
                if self.pool.owner_of(&key) != Some(&name) {
                    return;
                }
                restored |= self.interrupted.remove(&key);
                if self.pool.role_of(&name) == Some(KeyRole::Standby) {
                    let announce = self.secondary.insert(key.clone());
                    let state = if self.secondary_notice { announce.then_some(SourceState::Secondary) } else { restored.then_some(SourceState::Restored) };
                    if let Some(state) = state {
                        let _ = self.outlet.send(IngestEvent::Source { key: key.clone(), state }).await;
                    }
                } else if restored || was_secondary {
                    let _ = self.outlet.send(IngestEvent::Source { key: key.clone(), state: SourceState::Restored }).await;
                }
                let _ = self.outlet.send(IngestEvent::Data { data }).await;
            }
        }
    }
}
