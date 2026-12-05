use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant as StdInstant;

use contract::Broker;
use domain::{KstDate, KstTime, Weekday};
use serde::Serialize;
use server::clock::Clock;
use server::market_source::health::{BrokerHealth, HealthPhase, HealthSignal, Lane, STREAM_POLICY, SourceHealthReport, UpstreamFault};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Duration, MissedTickBehavior, interval};

use crate::engine::{DemandSample, HandoverOutcome, IngestCommand, LaneState, SessionSignal};
use crate::pool::KeyName;

pub const WIRE_TICK: Duration = Duration::from_secs(1);
pub const CANARY_SILENCE: Duration = Duration::from_secs(60);
pub const MINUTES_KEPT: usize = 60;
const OPEN_SECS: u32 = 7 * 3600 + 50 * 60;
const CLOSE_SECS: u32 = 20 * 3600;

pub type TradingDay = Arc<dyn Fn(KstDate) -> bool + Send + Sync>;

pub fn trading_days(shared_dir: Option<PathBuf>) -> TradingDay {
    match shared_dir {
        Some(dir) => {
            let paths = server::shared_data::CollectorPaths::shared_only(dir);
            Arc::new(move |date| server::calendar::is_trading_day(&paths, date))
        }
        None => Arc::new(|date| !matches!(date.weekday(), Weekday::Sat | Weekday::Sun)),
    }
}

pub fn in_session_hours(now: KstTime, trading_day: &dyn Fn(KstDate) -> bool) -> bool {
    let secs = now.kst_time_of_day().secs();
    trading_day(now.kst_date()) && (OPEN_SECS..CLOSE_SECS).contains(&secs)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinuteDemand {
    pub minute_unix: i64,
    pub peak_keys: usize,
    pub peak_symbols: usize,
    pub peak_kis_seats: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WireReport {
    pub brokers: Vec<SourceHealthReport>,
    pub standby_open: bool,
    pub canary_quiet_secs: Option<u64>,
    pub demand: Vec<MinuteDemand>,
}

pub struct WireConfig {
    pub clock: Clock,
    pub trading_day: TradingDay,
    pub canary_silence: Duration,
    pub tick: Duration,
}

impl WireConfig {
    pub fn new(clock: Clock, trading_day: TradingDay) -> WireConfig {
        WireConfig { clock, trading_day, canary_silence: CANARY_SILENCE, tick: WIRE_TICK }
    }
}

struct LaneBook {
    broker: Broker,
    standby: bool,
    lane: Lane,
    state: LaneState,
}

struct Wire {
    config: WireConfig,
    healths: HashMap<Broker, BrokerHealth>,
    lanes: HashMap<KeyName, LaneBook>,
    lanes_made: u64,
    open: bool,
    canary_quiet_since: Option<StdInstant>,
    demand: VecDeque<MinuteDemand>,
    commands: mpsc::Sender<IngestCommand>,
    report: watch::Sender<WireReport>,
}

fn tracked(broker: Broker) -> server::api::Broker {
    match broker {
        Broker::Kiwoom => server::api::Broker::Kiwoom,
        Broker::Kis => server::api::Broker::Kis,
    }
}

fn now() -> StdInstant {
    tokio::time::Instant::now().into_std()
}

pub fn spawn(config: WireConfig, signals: mpsc::Receiver<SessionSignal>, outcomes: mpsc::Receiver<HandoverOutcome>, commands: mpsc::Sender<IngestCommand>) -> (watch::Receiver<WireReport>, JoinHandle<()>) {
    let open = in_session_hours(config.clock.now(), &*config.trading_day);
    let started = now();
    let healths = [Broker::Kiwoom, Broker::Kis].into_iter().map(|broker| (broker, BrokerHealth::new(tracked(broker), &STREAM_POLICY, started))).collect();
    let (report, report_rx) = watch::channel(WireReport { brokers: Vec::new(), standby_open: open, canary_quiet_secs: None, demand: Vec::new() });
    let wire = Wire { config, healths, lanes: HashMap::new(), lanes_made: 0, open, canary_quiet_since: None, demand: VecDeque::new(), commands, report };
    (report_rx, tokio::spawn(wire.run(signals, outcomes)))
}

impl Wire {
    async fn run(mut self, mut signals: mpsc::Receiver<SessionSignal>, mut outcomes: mpsc::Receiver<HandoverOutcome>) {
        let mut tick = interval(self.config.tick);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                signal = signals.recv() => match signal {
                    Some(signal) => self.on_signal(signal).await,
                    None => return,
                },
                Some(outcome) = outcomes.recv() => self.on_outcome(outcome).await,
                _ = tick.tick() => self.on_tick().await,
            }
        }
    }

    async fn observe(&mut self, broker: Broker, signal: HealthSignal) {
        let Some(health) = self.healths.get_mut(&broker) else { return };
        if let Some(phase) = health.observe(signal, now()) {
            self.announce(broker, phase).await;
        }
    }

    async fn announce(&mut self, broker: Broker, phase: HealthPhase) {
        match phase {
            HealthPhase::Outage => tracing::warn!(?broker, "증권사 단위 장애로 판정했다"),
            HealthPhase::Up => tracing::info!(?broker, "증권사가 정상으로 돌아왔다"),
            HealthPhase::Suspect | HealthPhase::Probing | HealthPhase::Recovering => tracing::info!(?broker, phase = phase.label(), "증권사 상태가 바뀌었다"),
        }
        let _ = self.commands.send(IngestCommand::Health { broker, phase }).await;
    }

    fn lane_for(&mut self, broker: Broker, key: KeyName, standby: bool) -> &mut LaneBook {
        let made = &mut self.lanes_made;
        self.lanes.entry(key).or_insert_with(|| {
            *made += 1;
            LaneBook { broker, standby, lane: Lane(*made), state: LaneState::Down }
        })
    }

    async fn on_signal(&mut self, signal: SessionSignal) {
        match signal {
            SessionSignal::Lane { broker, key, standby, state } => {
                if standby && !self.open {
                    return;
                }
                let book = self.lane_for(broker, key, standby);
                book.state = state;
                let lane = book.lane;
                if self.open {
                    self.observe_lane(broker, lane, state).await;
                }
                if standby && state == LaneState::Up && self.canary_quiet_since.is_none() {
                    self.canary_quiet_since = Some(now());
                }
            }
            SessionSignal::CanarySeen => {
                if self.open {
                    self.canary_quiet_since = Some(now());
                    self.observe(Broker::Kis, HealthSignal::Served { lane: Lane::CANARY }).await;
                }
            }
            SessionSignal::Demand(sample) => self.sample_demand(sample),
        }
    }

    async fn observe_lane(&mut self, broker: Broker, lane: Lane, state: LaneState) {
        let signal = match state {
            LaneState::Up => HealthSignal::Served { lane },
            LaneState::Down => HealthSignal::Failed { lane, fault: UpstreamFault::Down },
            LaneState::Faulted => HealthSignal::Failed { lane, fault: UpstreamFault::Auth },
        };
        self.observe(broker, signal).await;
    }

    async fn on_outcome(&mut self, outcome: HandoverOutcome) {
        let (broker, done) = match outcome {
            HandoverOutcome::Completed(broker) => (broker, true),
            HandoverOutcome::TimedOut(broker) => (broker, false),
        };
        self.observe(broker, HealthSignal::Handover { done }).await;
    }

    fn sample_demand(&mut self, sample: DemandSample) {
        let minute_unix = self.config.clock.now().unix().div_euclid(60) * 60;
        if self.demand.back().is_none_or(|last| last.minute_unix != minute_unix) {
            self.demand.push_back(MinuteDemand { minute_unix, peak_keys: 0, peak_symbols: 0, peak_kis_seats: 0 });
            while self.demand.len() > MINUTES_KEPT {
                self.demand.pop_front();
            }
        }
        if let Some(last) = self.demand.back_mut() {
            last.peak_keys = last.peak_keys.max(sample.keys);
            last.peak_symbols = last.peak_symbols.max(sample.symbols);
            last.peak_kis_seats = last.peak_kis_seats.max(sample.kis_seats);
        }
    }

    async fn on_tick(&mut self) {
        let open = in_session_hours(self.config.clock.now(), &*self.config.trading_day);
        if open != self.open {
            self.change_hours(open).await;
        }
        if self.open {
            self.reassert_probing_lanes().await;
            self.check_canary().await;
        }
        let at = now();
        let brokers: Vec<Broker> = self.healths.keys().copied().collect();
        for broker in brokers {
            if let Some(phase) = self.healths.get_mut(&broker).and_then(|health| health.tick(at)) {
                self.announce(broker, phase).await;
            }
        }
        self.publish(at);
    }

    async fn change_hours(&mut self, open: bool) {
        self.open = open;
        self.canary_quiet_since = None;
        let _ = self.commands.send(IngestCommand::StandbyHours { open }).await;
        if !open {
            self.lanes.retain(|_, book| !book.standby);
            return;
        }
        let down: Vec<(Broker, Lane)> = self.lanes.values().filter(|book| book.state == LaneState::Down).map(|book| (book.broker, book.lane)).collect();
        for (broker, lane) in down {
            self.observe_lane(broker, lane, LaneState::Down).await;
        }
    }

    async fn reassert_probing_lanes(&mut self) {
        let up: Vec<(Broker, Lane)> = self
            .lanes
            .values()
            .filter(|book| book.state == LaneState::Up && self.healths.get(&book.broker).is_some_and(|health| health.phase() == HealthPhase::Probing))
            .map(|book| (book.broker, book.lane))
            .collect();
        for (broker, lane) in up {
            self.observe_lane(broker, lane, LaneState::Up).await;
        }
    }

    async fn check_canary(&mut self) {
        let Some(since) = self.canary_quiet_since else { return };
        if now().saturating_duration_since(since) >= self.config.canary_silence {
            self.observe(Broker::Kis, HealthSignal::CanarySilent).await;
        }
    }

    fn publish(&self, at: StdInstant) {
        let wall_ms = self.config.clock.now().unix().saturating_mul(1000);
        let mut brokers: Vec<SourceHealthReport> = self.healths.values().map(|health| health.report(at, wall_ms)).collect();
        brokers.sort_by_key(|report| report.broker as u8);
        let canary_quiet_secs = self.canary_quiet_since.map(|since| at.saturating_duration_since(since).as_secs());
        self.report.send_replace(WireReport { brokers, standby_open: self.open, canary_quiet_secs, demand: self.demand.iter().copied().collect() });
    }
}
