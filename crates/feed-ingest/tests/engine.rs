use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{FeedChannel, FeedVenue, SourceState, TradePrint, TradeSide, PrintVenue};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use feed_ingest::{BlockReason, DemandSample, HandoverOutcome, IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, LaneState, SessionEvent, SessionFactory, SessionSignal, spawn};
use server::market_source::health::HealthPhase;
use tokio::sync::mpsc;
use tokio::time::{Duration, sleep};

#[derive(Default)]
struct Log {
    desired: BTreeMap<KeyName, Vec<BTreeSet<DemandKey>>>,
    events: BTreeMap<KeyName, mpsc::Sender<(KeyName, SessionEvent)>>,
    opened: BTreeMap<KeyName, usize>,
}

#[derive(Clone, Default)]
struct Synthetic(Arc<Mutex<Log>>);

struct SyntheticSession {
    name: KeyName,
    log: Arc<Mutex<Log>>,
}

impl KeySession for SyntheticSession {
    fn set_desired(&mut self, desired: BTreeSet<DemandKey>) {
        self.log.lock().unwrap().desired.entry(self.name.clone()).or_default().push(desired);
    }
}

impl SessionFactory for Synthetic {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let mut log = self.0.lock().unwrap();
        log.events.insert(key.name.clone(), events);
        *log.opened.entry(key.name.clone()).or_default() += 1;
        drop(log);
        Box::new(SyntheticSession { name: key.name.clone(), log: self.0.clone() })
    }

    fn serves(&self, _: &KeySpec, demand: &DemandKey) -> bool {
        demand.channel != FeedChannel::Quote
    }
}

impl Synthetic {
    fn current(&self, name: &str) -> BTreeSet<DemandKey> {
        self.0.lock().unwrap().desired.get(&KeyName(name.into())).and_then(|history| history.last().cloned()).unwrap_or_default()
    }

    fn opened(&self, name: &str) -> usize {
        self.0.lock().unwrap().opened.get(&KeyName(name.into())).copied().unwrap_or(0)
    }

    fn holder(&self, key: &DemandKey) -> Option<String> {
        let log = self.0.lock().unwrap();
        log.desired.iter().find(|(_, history)| history.last().is_some_and(|set| set.contains(key))).map(|(name, _)| name.0.clone())
    }

    fn registrations(&self, key: &DemandKey) -> usize {
        let log = self.0.lock().unwrap();
        log.desired.values().map(|history| history.windows(2).filter(|pair| !pair[0].contains(key) && pair[1].contains(key)).count() + usize::from(history.first().is_some_and(|first| first.contains(key)))).sum()
    }

    async fn emit(&self, name: &str, event: SessionEvent) {
        let sender = self.0.lock().unwrap().events[&KeyName(name.into())].clone();
        sender.send((KeyName(name.into()), event)).await.unwrap();
        settle().await;
    }
}

fn key(code: &str, channel: FeedChannel) -> DemandKey {
    DemandKey { symbol: SymbolCode::parse(code).unwrap(), channel, venue: FeedVenue::Combined }
}

fn trades(code: &str) -> DemandKey {
    key(code, FeedChannel::Trades)
}

fn spec(name: &str, role: KeyRole, capacity: usize) -> KeySpec {
    KeySpec { name: KeyName(name.into()), broker: Broker::Kiwoom, role, capacity }
}

fn print(price: u32) -> MarketData {
    MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![TradePrint { at_ms: 1, price, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown }] }
}

async fn settle() {
    sleep(Duration::from_millis(1)).await;
}

struct Running {
    synthetic: Synthetic,
    commands: mpsc::Sender<IngestCommand>,
    out: mpsc::Receiver<IngestEvent>,
}

impl Running {
    async fn start(config: IngestConfig, keys: Vec<KeySpec>) -> Running {
        let synthetic = Synthetic::default();
        let (outlet, out) = mpsc::channel(1024);
        let (commands, _task) = spawn(config, keys, synthetic.clone(), outlet);
        settle().await;
        Running { synthetic, commands, out }
    }

    async fn demand(&self, hub: u32, keys: &[DemandKey]) {
        self.commands.send(IngestCommand::Demand(HubDemand::unweighted(HubId(hub), keys.to_vec()))).await.unwrap();
        settle().await;
    }

    fn drain(&mut self) -> Vec<IngestEvent> {
        std::iter::from_fn(|| self.out.try_recv().ok()).collect()
    }
}

fn empty_config() -> IngestConfig {
    IngestConfig { always: BTreeSet::new(), ..IngestConfig::default() }
}

fn default_keys() -> Vec<KeySpec> {
    vec![spec("live-1", KeyRole::Live, 100), spec("live-2", KeyRole::Live, 100), spec("spare", KeyRole::Spare, 100)]
}

#[tokio::test(start_paused = true)]
async fn many_hubs_wanting_one_symbol_register_it_once() {
    let running = Running::start(empty_config(), default_keys()).await;
    let samsung = trades("005930");
    for hub in 1..=5 {
        running.demand(hub, &[samsung.clone(), trades(&format!("00000{hub}"))]).await;
    }
    running.demand(3, &[samsung.clone(), key("005930", FeedChannel::Book)]).await;
    assert_eq!(running.synthetic.registrations(&samsung), 1);
    assert!(running.synthetic.holder(&samsung).is_some_and(|holder| holder.starts_with("live")));
    assert!(running.synthetic.current("spare").is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_last_demand_lingers_thirty_seconds_before_release() {
    let running = Running::start(empty_config(), default_keys()).await;
    let samsung = trades("005930");
    running.demand(1, std::slice::from_ref(&samsung)).await;
    running.demand(2, std::slice::from_ref(&samsung)).await;
    running.demand(1, &[]).await;
    sleep(Duration::from_secs(60)).await;
    assert!(running.synthetic.holder(&samsung).is_some(), "다른 허브가 아직 원한다");
    running.demand(2, &[]).await;
    sleep(Duration::from_secs(29)).await;
    assert!(running.synthetic.holder(&samsung).is_some(), "30초 전에는 유지한다");
    running.demand(4, std::slice::from_ref(&samsung)).await;
    running.commands.send(IngestCommand::HubGone(HubId(4))).await.unwrap();
    sleep(Duration::from_millis(29_990)).await;
    assert!(running.synthetic.holder(&samsung).is_some());
    sleep(Duration::from_millis(20)).await;
    assert_eq!(running.synthetic.holder(&samsung), None, "마지막 수요가 빠지고 30초 뒤에 해제한다");
    assert_eq!(running.synthetic.registrations(&samsung), 1, "유예 안에서 다시 원해도 다시 등록하지 않는다");
}

#[tokio::test(start_paused = true)]
async fn the_always_on_list_is_held_without_demand() {
    let config = IngestConfig { always: BTreeSet::from([trades("069500")]), ..IngestConfig::default() };
    let running = Running::start(config, default_keys()).await;
    sleep(Duration::from_secs(120)).await;
    assert!(running.synthetic.holder(&trades("069500")).is_some());
}

#[tokio::test(start_paused = true)]
async fn a_blocked_key_hands_its_symbols_to_the_spare_and_signals_the_gap() {
    for reason in [BlockReason::AuthBlocked, BlockReason::KeyInUse, BlockReason::Disconnected] {
        let mut running = Running::start(empty_config(), default_keys()).await;
        let wanted: Vec<DemandKey> = (1..=6).map(|i| trades(&format!("00000{i}"))).chain([trades("005930")]).collect();
        running.demand(1, &wanted).await;
        let first = running.synthetic.holder(&trades("005930")).unwrap();
        let moved = running.synthetic.current(&first);
        running.synthetic.emit(&first, SessionEvent::Data(print(70_000))).await;
        assert_eq!(running.drain(), vec![IngestEvent::Data { data: print(70_000) }]);

        running.synthetic.emit(&first, SessionEvent::Blocked(reason)).await;
        assert_eq!(running.synthetic.current(&first), BTreeSet::new(), "{reason:?}: 막힌 키는 등록을 내려놓는다");
        assert_eq!(running.synthetic.current("spare"), moved, "{reason:?}: 막힌 키의 종목은 예비 키로 간다");
        let gaps: BTreeSet<DemandKey> = running.drain().into_iter().map(|event| match event {
            IngestEvent::Source { key, state: SourceState::Interrupted } => key,
            other => panic!("{other:?}"),
        }).collect();
        assert_eq!(gaps, moved);

        running.synthetic.emit(&first, SessionEvent::Data(print(1))).await;
        assert_eq!(running.drain(), vec![], "옛 키의 늦은 틱은 버린다");
        running.synthetic.emit("spare", SessionEvent::Data(print(70_100))).await;
        running.synthetic.emit("spare", SessionEvent::Data(print(70_200))).await;
        assert_eq!(
            running.drain(),
            vec![
                IngestEvent::Source { key: trades("005930"), state: SourceState::Restored },
                IngestEvent::Data { data: print(70_100) },
                IngestEvent::Data { data: print(70_200) },
            ]
        );
        assert_eq!(running.synthetic.registrations(&trades("005930")), 2, "옮긴 뒤 예비 키에 한 번 더 등록한다");
    }
}

#[tokio::test(start_paused = true)]
async fn symbols_without_room_wait_and_return_when_a_key_recovers() {
    let mut running = Running::start(empty_config(), vec![spec("live", KeyRole::Live, 2), spec("spare", KeyRole::Spare, 1)]).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    running.synthetic.emit("live", SessionEvent::Blocked(BlockReason::AuthBlocked)).await;
    assert_eq!(running.synthetic.current("spare").len(), 1);
    assert_eq!(running.drain().len(), 2);
    let waiting = if running.synthetic.current("spare").contains(&trades("000001")) { trades("000002") } else { trades("000001") };
    running.synthetic.emit("live", SessionEvent::Live).await;
    assert_eq!(running.synthetic.current("live"), BTreeSet::from([waiting.clone()]));
    let data = MarketData::Trades { symbol: waiting.symbol.clone(), venue: FeedVenue::Combined, prints: vec![] };
    running.synthetic.emit("live", SessionEvent::Data(data.clone())).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: waiting, state: SourceState::Restored }, IngestEvent::Data { data }]);
}

#[tokio::test(start_paused = true)]
async fn demand_beyond_every_key_is_reported_as_interrupted() {
    let mut running = Running::start(empty_config(), vec![spec("live", KeyRole::Live, 1)]).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    let events = running.drain();
    assert_eq!(events.len(), 1);
    assert!(matches!(&events[0], IngestEvent::Source { state: SourceState::Interrupted, .. }));
    running.demand(1, &[trades("000001")]).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    assert_eq!(running.drain().len(), 0, "이미 알린 끊김은 되풀이하지 않는다");
}

#[tokio::test(start_paused = true)]
async fn data_nobody_asked_for_is_dropped() {
    let mut running = Running::start(empty_config(), default_keys()).await;
    running.demand(1, &[trades("000001")]).await;
    let holder = running.synthetic.holder(&trades("000001")).unwrap();
    running.synthetic.emit(&holder, SessionEvent::Data(print(1))).await;
    assert_eq!(running.drain(), vec![]);
}

#[tokio::test(start_paused = true)]
async fn demand_no_key_can_serve_is_interrupted_without_taking_a_seat() {
    let mut running = Running::start(empty_config(), vec![spec("live", KeyRole::Live, 1)]).await;
    let quote = key("005930", FeedChannel::Quote);
    running.demand(1, &[quote.clone(), trades("000001")]).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: quote.clone(), state: SourceState::Interrupted }]);
    assert_eq!(running.synthetic.current("live"), BTreeSet::from([trades("000001")]));
    assert_eq!(running.synthetic.holder(&quote), None);
}

#[tokio::test(start_paused = true)]
async fn default_config_always_holds_vi_on_one_owner_key() {
    let mut running = Running::start(IngestConfig::default(), default_keys()).await;
    let vi = DemandKey::vi();
    let owner = running.synthetic.holder(&vi).unwrap();
    let other = if owner == "live-1" { "live-2" } else { "live-1" };
    let data = MarketData::Vi { reset: false, rows: Vec::new() };
    running.synthetic.emit(other, SessionEvent::Data(data.clone())).await;
    assert_eq!(running.drain(), vec![]);
    running.synthetic.emit(&owner, SessionEvent::Data(data.clone())).await;
    assert_eq!(running.drain(), vec![IngestEvent::Data { data }]);
}

fn standby(name: &str, capacity: usize) -> KeySpec {
    KeySpec { name: KeyName(name.into()), broker: Broker::Kis, role: KeyRole::Standby, capacity }
}

fn failover_keys() -> Vec<KeySpec> {
    vec![spec("live-1", KeyRole::Live, 100), spec("live-2", KeyRole::Live, 100), spec("spare", KeyRole::Spare, 100), standby("kis-1", 100)]
}

fn watching_handovers() -> (IngestConfig, mpsc::Receiver<HandoverOutcome>) {
    let (outcomes, receiver) = mpsc::channel(8);
    (IngestConfig { handover_outcomes: Some(outcomes), ..empty_config() }, receiver)
}

fn primary_holds(running: &Running) -> BTreeSet<DemandKey> {
    ["live-1", "live-2", "spare"].into_iter().flat_map(|name| running.synthetic.current(name)).collect()
}

fn primary_holder(running: &Running, key: &DemandKey) -> String {
    ["live-1", "live-2", "spare"].into_iter().find(|name| running.synthetic.current(name).contains(key)).unwrap().to_owned()
}

impl Running {
    async fn health(&self, phase: HealthPhase) {
        self.commands.send(IngestCommand::Health { broker: Broker::Kiwoom, phase }).await.unwrap();
        settle().await;
    }
}

fn interrupted_keys(events: Vec<IngestEvent>) -> BTreeSet<DemandKey> {
    events
        .into_iter()
        .map(|event| match event {
            IngestEvent::Source { key, state: SourceState::Interrupted } => key,
            other => panic!("{other:?}"),
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn standby_registers_nothing_until_the_broker_is_declared_down() {
    let mut running = Running::start(empty_config(), failover_keys()).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    running.synthetic.emit("live-1", SessionEvent::Blocked(BlockReason::Disconnected)).await;
    running.synthetic.emit("live-2", SessionEvent::Blocked(BlockReason::Disconnected)).await;
    assert!(running.synthetic.current("kis-1").is_empty());
    running.health(HealthPhase::Suspect).await;
    assert!(running.synthetic.current("kis-1").is_empty());
    running.drain();
}

#[tokio::test(start_paused = true)]
async fn an_outage_moves_demand_to_standby_and_a_failback_connects_before_it_disconnects() {
    let (config, mut outcomes) = watching_handovers();
    let mut running = Running::start(config, failover_keys()).await;
    let wanted = [trades("000001"), trades("000002"), trades("000003")];
    running.demand(1, &wanted).await;
    running.health(HealthPhase::Outage).await;
    assert_eq!(primary_holds(&running), BTreeSet::new());
    assert_eq!(running.synthetic.current("kis-1"), wanted.iter().cloned().collect());
    assert_eq!(interrupted_keys(running.drain()), wanted.iter().cloned().collect());

    let data = |code: &str, price: u32| MarketData::Trades { symbol: SymbolCode::parse(code).unwrap(), venue: FeedVenue::Combined, prints: vec![TradePrint { at_ms: 1, price, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown }] };
    running.synthetic.emit("kis-1", SessionEvent::Data(data("000001", 100))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000001"), state: SourceState::Restored }, IngestEvent::Data { data: data("000001", 100) }]);

    running.health(HealthPhase::Probing).await;
    assert_eq!(primary_holds(&running), BTreeSet::new(), "안정되기 전에는 옮기지 않는다");
    running.health(HealthPhase::Recovering).await;
    assert_eq!(primary_holds(&running), wanted.iter().cloned().collect(), "복귀는 먼저 주 원천에 등록한다");
    assert_eq!(running.synthetic.current("kis-1").len(), 3, "첫 자료 전에는 대기 키를 내리지 않는다");
    running.synthetic.emit("kis-1", SessionEvent::Data(data("000002", 200))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000002"), state: SourceState::Restored }, IngestEvent::Data { data: data("000002", 200) }]);
    assert!(outcomes.try_recv().is_err());

    let first = primary_holder(&running, &trades("000001"));
    running.synthetic.emit(&first, SessionEvent::Data(data("000001", 101))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000001"), state: SourceState::Restored }, IngestEvent::Data { data: data("000001", 101) }]);
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([trades("000002"), trades("000003")]));
    running.synthetic.emit("kis-1", SessionEvent::Data(data("000001", 999))).await;
    assert_eq!(running.drain(), vec![], "넘어간 키의 대기 키 자료는 버린다");

    for code in ["000002", "000003"] {
        let holder = primary_holder(&running, &trades(code));
        running.synthetic.emit(&holder, SessionEvent::Data(data(code, 300))).await;
    }
    assert_eq!(running.drain().len(), 4);
    assert!(running.synthetic.current("kis-1").is_empty());
    assert_eq!(outcomes.try_recv(), Ok(HandoverOutcome::Completed(Broker::Kiwoom)));
}

#[tokio::test(start_paused = true)]
async fn a_handover_with_no_first_data_in_ten_seconds_stays_on_standby_and_reports_it() {
    let (config, mut outcomes) = watching_handovers();
    let mut running = Running::start(config, failover_keys()).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    running.health(HealthPhase::Outage).await;
    running.drain();
    running.health(HealthPhase::Recovering).await;
    sleep(Duration::from_millis(9_900)).await;
    assert!(outcomes.try_recv().is_err());
    assert_eq!(primary_holds(&running).len(), 2);
    sleep(Duration::from_millis(200)).await;
    assert_eq!(outcomes.try_recv(), Ok(HandoverOutcome::TimedOut(Broker::Kiwoom)));
    assert_eq!(primary_holds(&running), BTreeSet::new(), "시간이 지나면 주 원천 등록을 거둔다");
    assert_eq!(running.synthetic.current("kis-1").len(), 2);
    running.synthetic.emit("live-1", SessionEvent::Data(print(1))).await;
    assert_eq!(running.drain(), vec![], "늦게 온 주 원천 자료는 버린다");

    running.health(HealthPhase::Outage).await;
    running.health(HealthPhase::Recovering).await;
    assert_eq!(primary_holds(&running).len(), 2, "다시 시도한다");
    running.drain();
}

#[tokio::test(start_paused = true)]
async fn a_new_outage_during_the_failback_cancels_it_without_a_report() {
    let (config, mut outcomes) = watching_handovers();
    let mut running = Running::start(config, failover_keys()).await;
    running.demand(1, &[trades("000001")]).await;
    running.health(HealthPhase::Outage).await;
    running.health(HealthPhase::Recovering).await;
    assert_eq!(primary_holds(&running).len(), 1);
    running.health(HealthPhase::Outage).await;
    assert_eq!(primary_holds(&running), BTreeSet::new());
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([trades("000001")]));
    sleep(Duration::from_secs(30)).await;
    assert!(outcomes.try_recv().is_err());
    running.drain();
}

#[tokio::test(start_paused = true)]
async fn a_failback_with_nothing_on_standby_completes_at_once() {
    let (config, mut outcomes) = watching_handovers();
    let running = Running::start(config, failover_keys()).await;
    running.health(HealthPhase::Outage).await;
    running.health(HealthPhase::Recovering).await;
    assert_eq!(outcomes.try_recv(), Ok(HandoverOutcome::Completed(Broker::Kiwoom)));
}

#[tokio::test(start_paused = true)]
async fn standby_seats_cap_what_a_broker_outage_can_carry_and_the_rest_waits_for_the_failback() {
    let (config, _outcomes) = watching_handovers();
    let mut running = Running::start(config, failover_keys()).await;
    let wanted: Vec<DemandKey> = (1..=50).map(|number| trades(&format!("{number:06}"))).collect();
    running.demand(1, &wanted).await;
    running.health(HealthPhase::Outage).await;
    assert_eq!(running.synthetic.current("kis-1").len(), 40, "한투 자리는 40이다");
    assert_eq!(interrupted_keys(running.drain()), wanted.iter().cloned().collect());
    running.health(HealthPhase::Recovering).await;
    assert_eq!(primary_holds(&running).len(), 50);
    assert_eq!(running.synthetic.current("kis-1").len(), 40);
}

fn canary() -> DemandKey {
    key("IDX:001", FeedChannel::Index)
}

fn signalling(config: IngestConfig) -> (IngestConfig, mpsc::Receiver<SessionSignal>) {
    let (signals, receiver) = mpsc::channel(64);
    (IngestConfig { signals: Some(signals), ..config }, receiver)
}

fn drained<T>(receiver: &mut mpsc::Receiver<T>) -> Vec<T> {
    std::iter::from_fn(|| receiver.try_recv().ok()).collect()
}

fn data_of(code: &str, price: u32) -> MarketData {
    MarketData::Trades { symbol: SymbolCode::parse(code).unwrap(), venue: FeedVenue::Combined, prints: vec![TradePrint { at_ms: 1, price, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown }] }
}

#[tokio::test(start_paused = true)]
async fn with_the_notice_on_a_standby_owner_announces_secondary_once_and_the_failback_restores() {
    let (config, _outcomes) = watching_handovers();
    let mut running = Running::start(IngestConfig { secondary_notice: true, ..config }, failover_keys()).await;
    running.demand(1, &[trades("000001"), trades("000002")]).await;
    running.health(HealthPhase::Outage).await;
    running.drain();
    running.synthetic.emit("kis-1", SessionEvent::Data(data_of("000001", 100))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000001"), state: SourceState::Secondary }, IngestEvent::Data { data: data_of("000001", 100) }]);
    running.synthetic.emit("kis-1", SessionEvent::Data(data_of("000001", 101))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Data { data: data_of("000001", 101) }], "이미 알린 키는 다시 알리지 않는다");

    running.health(HealthPhase::Recovering).await;
    let holder = primary_holder(&running, &trades("000001"));
    running.synthetic.emit(&holder, SessionEvent::Data(data_of("000001", 102))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000001"), state: SourceState::Restored }, IngestEvent::Data { data: data_of("000001", 102) }]);
}

#[tokio::test(start_paused = true)]
async fn with_the_notice_off_a_standby_owner_never_says_secondary() {
    let mut running = Running::start(empty_config(), failover_keys()).await;
    running.demand(1, &[trades("000001")]).await;
    running.health(HealthPhase::Outage).await;
    running.drain();
    running.synthetic.emit("kis-1", SessionEvent::Data(data_of("000001", 100))).await;
    assert_eq!(running.drain(), vec![IngestEvent::Source { key: trades("000001"), state: SourceState::Restored }, IngestEvent::Data { data: data_of("000001", 100) }]);
}

#[tokio::test(start_paused = true)]
async fn the_canary_holds_one_standby_seat_and_its_data_is_reported_but_never_forwarded() {
    let (config, mut signals) = signalling(IngestConfig { canary: Some(canary()), ..empty_config() });
    let mut running = Running::start(config, failover_keys()).await;
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([canary()]));
    drained(&mut signals);
    let index = MarketData::Index { symbol: SymbolCode::parse("IDX:001").unwrap(), state: contract::feed::IndexState { at_ms: 1, level_centi: 265_012, change_centi: None, cumulative_volume: 0 } };
    running.synthetic.emit("kis-1", SessionEvent::Data(index.clone())).await;
    running.synthetic.emit("kis-1", SessionEvent::Data(index.clone())).await;
    assert_eq!(drained(&mut signals), vec![SessionSignal::CanarySeen], "5초 안에는 한 번만 알린다");
    assert_eq!(running.drain(), vec![]);
    sleep(Duration::from_secs(6)).await;
    running.synthetic.emit("kis-1", SessionEvent::Data(index)).await;
    assert_eq!(drained(&mut signals), vec![SessionSignal::CanarySeen]);

    running.demand(1, &[trades("000001")]).await;
    running.health(HealthPhase::Outage).await;
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([canary(), trades("000001")]));
}

#[tokio::test(start_paused = true)]
async fn session_events_become_lane_signals_and_demand_changes_become_samples() {
    let (config, mut signals) = signalling(empty_config());
    let running = Running::start(config, failover_keys()).await;
    drained(&mut signals);
    running.synthetic.emit("live-1", SessionEvent::Live).await;
    running.synthetic.emit("live-1", SessionEvent::Blocked(BlockReason::Disconnected)).await;
    running.synthetic.emit("live-2", SessionEvent::Blocked(BlockReason::KeyInUse)).await;
    running.synthetic.emit("kis-1", SessionEvent::Live).await;
    let lane = |broker, name: &str, standby, state| SessionSignal::Lane { broker, key: KeyName(name.into()), standby, state };
    assert_eq!(
        drained(&mut signals),
        vec![
            lane(Broker::Kiwoom, "live-1", false, LaneState::Up),
            lane(Broker::Kiwoom, "live-1", false, LaneState::Down),
            lane(Broker::Kiwoom, "live-2", false, LaneState::Faulted),
            lane(Broker::Kis, "kis-1", true, LaneState::Up),
        ]
    );
    running.demand(1, &[trades("000001"), key("000001", FeedChannel::Book), trades("000002")]).await;
    assert_eq!(drained(&mut signals), vec![SessionSignal::Demand(DemandSample { keys: 3, symbols: 2, kis_seats: 3 })]);
}

#[tokio::test(start_paused = true)]
async fn standby_keys_follow_the_session_hours_and_a_closed_standby_takes_no_demand() {
    let mut running = Running::start(IngestConfig { standby_open: false, ..empty_config() }, failover_keys()).await;
    assert_eq!(running.synthetic.opened("kis-1"), 0);
    assert_eq!(running.synthetic.opened("live-1"), 1);
    running.demand(1, &[trades("000001")]).await;
    running.health(HealthPhase::Outage).await;
    assert_eq!(interrupted_keys(running.drain()), BTreeSet::from([trades("000001")]), "닫힌 대기 키로는 옮기지 않는다");

    running.commands.send(IngestCommand::StandbyHours { open: true }).await.unwrap();
    settle().await;
    assert_eq!(running.synthetic.opened("kis-1"), 1);
    assert!(running.synthetic.current("kis-1").is_empty(), "연결되기 전에는 받지 않는다");
    running.synthetic.emit("kis-1", SessionEvent::Live).await;
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([trades("000001")]));

    running.commands.send(IngestCommand::StandbyHours { open: false }).await.unwrap();
    settle().await;
    running.synthetic.emit("kis-1", SessionEvent::Blocked(BlockReason::Disconnected)).await;
    assert!(running.synthetic.current("kis-1").is_empty());
    assert_eq!(running.drain(), vec![], "자료를 받은 적 없는 키는 이미 끊김으로 알렸다");
    running.commands.send(IngestCommand::StandbyHours { open: true }).await.unwrap();
    settle().await;
    assert_eq!(running.synthetic.opened("kis-1"), 2, "열릴 때마다 세션을 새로 연다");
    running.synthetic.emit("kis-1", SessionEvent::Live).await;
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([trades("000001")]));
}

#[tokio::test(start_paused = true)]
async fn viewers_from_every_hub_add_up_to_pick_who_gets_the_scarce_standby_seat() {
    let keys = vec![spec("live-1", KeyRole::Live, 100), standby("kis-1", 1)];
    let mut running = Running::start(empty_config(), keys).await;
    let (a, b) = (trades("000001"), trades("000002"));
    running.commands.send(IngestCommand::Demand(HubDemand::weighted(HubId(1), [(a.clone(), 1), (b.clone(), 5)]))).await.unwrap();
    running.commands.send(IngestCommand::Demand(HubDemand::weighted(HubId(2), [(a.clone(), 5)]))).await.unwrap();
    settle().await;
    running.health(HealthPhase::Outage).await;
    assert_eq!(running.synthetic.current("kis-1"), BTreeSet::from([a.clone()]));
    assert_eq!(interrupted_keys(running.drain()), BTreeSet::from([a, b]));
}
