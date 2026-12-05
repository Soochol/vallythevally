use std::collections::{BTreeMap, BTreeSet};

use contract::Broker;
use contract::feed::SourceState;
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use server::market_source::health::HealthPhase;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant, sleep_until};

use crate::demand::{DEMAND_LINGER, DemandBook};
use crate::pool::{KeyName, KeyPool, KeySpec, Plan};

pub const SESSION_EVENT_BUFFER: usize = 4096;
pub const COMMAND_BUFFER: usize = 256;
pub const HANDOVER_TIMEOUT: Duration = Duration::from_secs(10);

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
}

impl Default for IngestConfig {
    fn default() -> Self {
        IngestConfig { always: BTreeSet::from([DemandKey::vi()]), linger: DEMAND_LINGER, handover_timeout: HANDOVER_TIMEOUT, handover_outcomes: None }
    }
}

type ServesBox = Box<dyn Fn(&KeySpec, &DemandKey) -> bool + Send>;

struct Engine {
    book: DemandBook,
    pool: KeyPool,
    sessions: BTreeMap<KeyName, Box<dyn KeySession>>,
    sent: BTreeMap<KeyName, BTreeSet<DemandKey>>,
    interrupted: BTreeSet<DemandKey>,
    outlet: mpsc::Sender<IngestEvent>,
    serves: ServesBox,
    handover_timeout: Duration,
    handover_outcomes: Option<mpsc::Sender<HandoverOutcome>>,
    deadlines: BTreeMap<DemandKey, Instant>,
    failback: Option<Broker>,
}

pub fn spawn(config: IngestConfig, keys: Vec<KeySpec>, mut factory: impl SessionFactory, outlet: mpsc::Sender<IngestEvent>) -> (mpsc::Sender<IngestCommand>, JoinHandle<()>) {
    let (commands, command_rx) = mpsc::channel(COMMAND_BUFFER);
    let (events, event_rx) = mpsc::channel(SESSION_EVENT_BUFFER);
    let sessions = keys.iter().map(|key| (key.name.clone(), factory.open(key, events.clone()))).collect();
    let serves = Box::new(move |key: &KeySpec, demand: &DemandKey| factory.serves(key, demand));
    let engine = Engine {
        book: DemandBook::new(config.always, config.linger),
        pool: KeyPool::new(keys),
        sessions,
        sent: BTreeMap::new(),
        interrupted: BTreeSet::new(),
        outlet,
        serves,
        handover_timeout: config.handover_timeout,
        handover_outcomes: config.handover_outcomes,
        deadlines: BTreeMap::new(),
        failback: None,
    };
    (commands, tokio::spawn(engine.run(command_rx, event_rx)))
}

impl Engine {
    async fn run(mut self, mut commands: mpsc::Receiver<IngestCommand>, mut events: mpsc::Receiver<(KeyName, SessionEvent)>) {
        self.refresh().await;
        loop {
            let expiry = self.book.next_expiry();
            let handover_deadline = self.deadlines.values().min().copied();
            tokio::select! {
                command = commands.recv() => match command {
                    Some(IngestCommand::Demand(demand)) => {
                        self.book.set_hub(demand.hub, demand.keys.into_iter().collect(), Instant::now());
                        self.refresh().await;
                    }
                    Some(IngestCommand::HubGone(hub)) => {
                        self.book.drop_hub(hub, Instant::now());
                        self.refresh().await;
                    }
                    Some(IngestCommand::Health { broker, phase }) => self.on_health(broker, phase).await,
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

    async fn refresh(&mut self) {
        let desired = self.book.desired();
        let plan = self.pool.apply_desired(&desired, &*self.serves);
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
                let plan = self.pool.broker_down(broker, &*self.serves);
                self.apply(plan).await;
            }
            HealthPhase::Recovering => {
                tracing::info!(?broker, "증권사가 안정돼 먼저 이은 뒤 대기 키를 내린다");
                let plan = self.pool.begin_failback(broker, &*self.serves);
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

    async fn on_session(&mut self, name: KeyName, event: SessionEvent) {
        match event {
            SessionEvent::Live => {
                let plan = self.pool.key_recovered(&name, &*self.serves);
                self.apply(plan).await;
            }
            SessionEvent::Blocked(reason) => {
                tracing::warn!(key = %name.0, ?reason, "수집 키가 막혀 종목을 옮긴다");
                let plan = self.pool.key_failed(&name, &*self.serves);
                self.apply(plan).await;
            }
            SessionEvent::Data(data) => {
                let key = data.key();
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
                if restored {
                    let _ = self.outlet.send(IngestEvent::Source { key, state: SourceState::Restored }).await;
                }
                let _ = self.outlet.send(IngestEvent::Data { data }).await;
            }
        }
    }
}
