use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{FeedChannel, FeedVenue, SourceState, TradePrint, TradeSide, PrintVenue};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use feed_ingest::{BlockReason, IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, SessionEvent, SessionFactory, spawn};
use tokio::sync::mpsc;
use tokio::time::{Duration, sleep};

#[derive(Default)]
struct Log {
    desired: BTreeMap<KeyName, Vec<BTreeSet<DemandKey>>>,
    events: BTreeMap<KeyName, mpsc::Sender<(KeyName, SessionEvent)>>,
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
        self.0.lock().unwrap().events.insert(key.name.clone(), events);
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
    MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![TradePrint { at_ms: 1, price, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None }] }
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
        self.commands.send(IngestCommand::Demand(HubDemand { hub: HubId(hub), keys: keys.to_vec() })).await.unwrap();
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
