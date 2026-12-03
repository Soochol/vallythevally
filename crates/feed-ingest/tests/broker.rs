use std::collections::{BTreeSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{
    AfterHoursState, BookLevel, BookState, BrokerRow, ExpectedFill, FeedChannel, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, MinuteBar, MinuteBars,
    PrintVenue, ProgramRow, SourceState, TradePrint, TradeSide, ViDirection, ViMarket, ViRow,
};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use domain::{KstDate, KstTime, Price, StockCode, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer, StreamSession, desired_feeds, forward, serves};
use feed_ingest::expected::NxtListing;
use feed_ingest::{BlockReason, IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, SessionEvent, SessionFactory, spawn};
use server::clock::Clock;
use server::kiwoom::stream::KiwoomSeats;
use server::market_source::stream::{
    self, AfterHoursTotals, BookSnapshot, BrokerEntry, BrokerSnapshot, DayTotals, DesiredFeeds, Exchange, ExpectedQuote, ExpectedTrade, MarketStream, RealProgramTrade, RealTick, SeatRules,
    StreamEvent, StreamKind,
};
use server::market_source::vi::{ViAlert, ViDirection as SourceViDirection, ViHistory, ViMarket as SourceViMarket, ViSignal};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::{Duration, sleep};

fn received_at() -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(9, 30, 2).unwrap())
}

fn tick(code: &str, won: u64, exchange: Option<Exchange>) -> StreamEvent {
    tick_at(code, won, 12, (9, 30, 1), exchange)
}

fn tick_at(code: &str, won: u64, qty: u64, (h, m, sec): (u32, u32, u32), exchange: Option<Exchange>) -> StreamEvent {
    StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse(code).unwrap(),
            hhmmss: TimeOfDay::hms(h, m, sec).unwrap(),
            price: Price::from_centi(won * 100).unwrap(),
            qty: Volume(qty),
            exchange,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: Some(stream::TradeSide::Sell),
        },
        received_at: received_at(),
    }
}

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn demand(text: &str, channel: FeedChannel, venue: FeedVenue) -> DemandKey {
    DemandKey { symbol: code(text), channel, venue }
}

fn at_ms() -> i64 {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(9, 30, 1).unwrap()).unix() * 1000
}

#[test]
fn ticks_are_parsed_once_into_combined_and_exchange_prints_that_name_their_venue() {
    let print = TradePrint { at_ms: at_ms(), price: 71_500, quantity: 12, side: TradeSide::Sell, venue: PrintVenue::Nxt };
    let minute = at_ms() - 1_000;
    let bars = MinuteBars { covered_from_ms: at_ms() + 1, bars: vec![MinuteBar { start_ms: minute, open: 71_500, high: 71_500, low: 71_500, close: 71_500, volume: 12 }] };
    assert_eq!(
        wanting(&[("005930", FeedVenue::Combined), ("005930", FeedVenue::Nxt)]).1.push(tick("005930", 71_500, Some(Exchange::Nxt))),
        vec![
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Combined, prints: vec![print] }),
            SessionEvent::Data(MarketData::Bars { symbol: code("005930"), venue: FeedVenue::Combined, bars: bars.clone() }),
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Nxt, prints: vec![print] }),
            SessionEvent::Data(MarketData::Bars { symbol: code("005930"), venue: FeedVenue::Nxt, bars }),
        ]
    );
    let unknown = wanting(&[("005930", FeedVenue::Combined)]).1.push(tick("005930", 71_500, None));
    assert_eq!(unknown.len(), 2);
    assert_eq!(Normalizer::default().push(tick("005930", 71_500, None)).len(), 1, "분봉 수요가 없으면 분봉을 만들지 않는다");
    assert!(matches!(&unknown[0], SessionEvent::Data(MarketData::Trades { prints, .. }) if prints[0].venue == PrintVenue::Unknown));
}

fn wanting(keys: &[(&str, FeedVenue)]) -> (BarWants, Normalizer) {
    let wants = BarWants::default();
    wants.replace(&keys.iter().map(|(symbol, venue)| DemandKey { symbol: code(symbol), channel: FeedChannel::Bars, venue: *venue }).collect());
    (wants.clone(), Normalizer::new(wants, NxtListing::default()))
}

fn bar_of(events: &[SessionEvent], venue: FeedVenue) -> MinuteBars {
    events.iter().find_map(|event| match event {
        SessionEvent::Data(MarketData::Bars { venue: seen, bars, .. }) if *seen == venue => Some(bars.clone()),
        _ => None,
    }).unwrap()
}

#[test]
fn ticks_build_minute_bars_and_coverage_restarts_after_a_reconnect() {
    let (_wants, mut normalizer) = wanting(&[("005930", FeedVenue::Combined)]);
    let ms = |h: u32, m: u32, sec: u32| KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap()).unix() * 1000;
    let first = bar_of(&normalizer.push(tick_at("005930", 71_500, 10, (9, 30, 5), None)), FeedVenue::Combined);
    assert_eq!(first.covered_from_ms, ms(9, 30, 5) + 1);
    let same = bar_of(&normalizer.push(tick_at("005930", 71_500, 10, (9, 30, 5), None)), FeedVenue::Combined);
    assert_eq!(same.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_500, low: 71_500, close: 71_500, volume: 20 }]);
    normalizer.push(tick_at("005930", 71_900, 1, (9, 30, 30), None));
    let low = bar_of(&normalizer.push(tick_at("005930", 71_200, 2, (9, 30, 59), None)), FeedVenue::Combined);
    assert_eq!(low.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_900, low: 71_200, close: 71_200, volume: 23 }]);
    let next = bar_of(&normalizer.push(tick_at("005930", 71_300, 4, (9, 31, 0), None)), FeedVenue::Combined);
    assert_eq!((next.covered_from_ms, next.bars), (ms(9, 30, 5) + 1, vec![MinuteBar { start_ms: ms(9, 31, 0), open: 71_300, high: 71_300, low: 71_300, close: 71_300, volume: 4 }]));
    let late = bar_of(&normalizer.push(tick_at("005930", 70_000, 4, (9, 30, 59), None)), FeedVenue::Combined);
    assert_eq!(late.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_900, low: 70_000, close: 70_000, volume: 27 }], "늦게 온 체결은 직전 분봉에 더한다");
    assert!(normalizer.push(tick_at("005930", 70_000, 4, (9, 29, 50), None)).iter().all(|event| !matches!(event, SessionEvent::Data(MarketData::Bars { .. }))));
    normalizer.push(StreamEvent::Live { since: received_at() });
    let resumed = bar_of(&normalizer.push(tick_at("005930", 71_400, 1, (9, 33, 7), None)), FeedVenue::Combined);
    assert_eq!(resumed.covered_from_ms, ms(9, 33, 7) + 1);
}

#[test]
fn coverage_starts_when_bar_demand_starts_and_close_grace_ticks_join_the_last_minute() {
    let (wants, mut normalizer) = wanting(&[]);
    let ms = |h: u32, m: u32, sec: u32| KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap()).unix() * 1000;
    normalizer.push(tick_at("005930", 71_500, 1, (9, 0, 0), None));
    let bars = DemandKey { symbol: code("005930"), channel: FeedChannel::Bars, venue: FeedVenue::Combined };
    wants.replace(&BTreeSet::from([bars.clone()]));
    let wanted = bar_of(&normalizer.push(tick_at("005930", 71_500, 1, (10, 31, 30), None)), FeedVenue::Combined);
    assert_eq!(wanted.covered_from_ms, ms(10, 31, 30) + 1);
    wants.replace(&BTreeSet::new());
    normalizer.push(tick_at("005930", 71_500, 1, (10, 40, 0), None));
    wants.replace(&BTreeSet::from([bars]));
    let again = bar_of(&normalizer.push(tick_at("005930", 71_500, 1, (19, 59, 30), None)), FeedVenue::Combined);
    assert_eq!(again.covered_from_ms, ms(19, 59, 30) + 1, "수요가 빠졌다 돌아오면 받기 시작 시각을 새로 잡는다");
    let grace = bar_of(&normalizer.push(tick_at("005930", 71_600, 3, (20, 0, 5), None)), FeedVenue::Combined);
    assert_eq!(grace.bars[0].start_ms, ms(19, 59, 0));
    assert_eq!(grace.bars[0].volume, 4);
}

#[test]
fn books_keep_their_venue_expected_fill_and_drop_empty_levels() {
    let level = |won: u64, qty: u64| Some(stream::BookLevel { price: Price::from_centi(won * 100).unwrap(), qty: Volume(qty) });
    let mut asks = [None; stream::BOOK_DEPTH];
    asks[0] = level(71_600, 300);
    asks[1] = level(71_700, 200);
    let mut bids = [None; stream::BOOK_DEPTH];
    bids[0] = level(71_500, 100);
    let book = BookSnapshot {
        symbol: Symbol::parse("005930").unwrap(),
        venue: Venue::Krx,
        hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
        asks,
        bids,
        total_ask_qty: Volume(500),
        total_bid_qty: Volume(100),
        expected: Some(ExpectedTrade { price: Price::from_centi(7_155_000).unwrap(), qty: Volume(321) }),
    };
    let state = BookState {
        at_ms: at_ms(),
        asks: vec![BookLevel { price: 71_600, quantity: 300 }, BookLevel { price: 71_700, quantity: 200 }],
        bids: vec![BookLevel { price: 71_500, quantity: 100 }],
        total_ask_quantity: 500,
        total_bid_quantity: 100,
        expected: Some(ExpectedFill { price: 71_550, quantity: 321 }),
    };
    assert_eq!(
        Normalizer::default().push(StreamEvent::Book { book: Box::new(book), received_at: received_at() }),
        vec![SessionEvent::Data(MarketData::Book { symbol: code("005930"), venue: FeedVenue::Krx, state })]
    );
}

#[test]
fn session_state_maps_to_live_and_block_reasons() {
    let mut normalizer = Normalizer::default();
    assert_eq!(normalizer.push(StreamEvent::Live { since: received_at() }), vec![SessionEvent::Live]);
    assert_eq!(normalizer.push(StreamEvent::Down { at: received_at() }), vec![SessionEvent::Blocked(BlockReason::Disconnected)]);
    assert_eq!(normalizer.push(StreamEvent::Halted), vec![SessionEvent::Blocked(BlockReason::AuthBlocked)]);
    assert_eq!(normalizer.push(StreamEvent::Idle), vec![]);
}

#[test]
fn demand_becomes_one_registration_per_symbol_and_kind() {
    let desired = BTreeSet::from([
        demand("005930", FeedChannel::Trades, FeedVenue::Combined),
        demand("005930", FeedChannel::Trades, FeedVenue::Krx),
        demand("005930", FeedChannel::Book, FeedVenue::Krx),
        demand("005930", FeedChannel::Program, FeedVenue::Combined),
        demand("005930", FeedChannel::Brokers, FeedVenue::Combined),
        demand("005930", FeedChannel::AfterHours, FeedVenue::Combined),
        demand("005930", FeedChannel::Quote, FeedVenue::Combined),
        demand("IDX:001", FeedChannel::Index, FeedVenue::Combined),
        DemandKey::vi(),
    ]);
    let samsung = Symbol::parse("005930").unwrap();
    let kospi = Symbol::parse("IDX:001").unwrap();
    let expected: DesiredFeeds = [
        (samsung, BTreeSet::from([StreamKind::Trades, StreamKind::Book(Venue::Krx), StreamKind::Program, StreamKind::Brokers, StreamKind::AfterHours])),
        (kospi, BTreeSet::from([StreamKind::Index])),
    ]
    .into_iter()
    .collect();
    assert_eq!(desired_feeds(&desired), expected);
}

struct Recording {
    desired: watch::Sender<DesiredFeeds>,
    histories: Mutex<VecDeque<Option<Vec<ViAlert>>>>,
    answered: AtomicBool,
    forgotten: AtomicUsize,
}

impl Recording {
    fn new(desired: watch::Sender<DesiredFeeds>) -> Recording {
        Recording { desired, histories: Mutex::new(VecDeque::new()), answered: AtomicBool::new(false), forgotten: AtomicUsize::new(0) }
    }

    fn with_histories(desired: watch::Sender<DesiredFeeds>, histories: impl IntoIterator<Item = Option<Vec<ViAlert>>>) -> Recording {
        Recording { desired, histories: Mutex::new(histories.into_iter().collect()), answered: AtomicBool::new(false), forgotten: AtomicUsize::new(0) }
    }
}

impl MarketStream for Recording {
    fn seat_rules(&self) -> Arc<dyn SeatRules> {
        Arc::new(KiwoomSeats)
    }

    fn set_desired(&self, desired: DesiredFeeds) {
        self.desired.send_replace(desired);
    }

    fn watch_desired(&self) -> watch::Receiver<DesiredFeeds> {
        self.desired.subscribe()
    }

    fn vi_history(&self) -> Option<ViHistory> {
        if self.answered.swap(true, Ordering::SeqCst) {
            return None;
        }
        let next = self.histories.lock().unwrap().pop_front()?;
        Some(Box::pin(async move { next }))
    }

    fn forget_vi_history(&self) {
        self.answered.store(false, Ordering::SeqCst);
        self.forgotten.fetch_add(1, Ordering::SeqCst);
    }
}

type Lane = (KeyName, mpsc::Sender<StreamEvent>, watch::Receiver<DesiredFeeds>);

#[derive(Clone)]
struct BrokerFactory {
    lanes: Arc<Mutex<Vec<Lane>>>,
    clock: Clock,
}

impl Default for BrokerFactory {
    fn default() -> Self {
        BrokerFactory { lanes: Arc::new(Mutex::new(Vec::new())), clock: Clock::frozen(kst(9, 0, 0)) }
    }
}

impl BrokerFactory {
    fn with_clock(clock: Clock) -> BrokerFactory {
        BrokerFactory { lanes: Arc::new(Mutex::new(Vec::new())), clock }
    }
}

impl SessionFactory for BrokerFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let (stream_tx, stream_rx) = mpsc::channel(64);
        let desired = watch::channel(DesiredFeeds::new()).0;
        self.lanes.lock().unwrap().push((key.name.clone(), stream_tx, desired.subscribe()));
        let stream = Arc::new(Recording::new(desired));
        let wants = BarWants::default();
        let vi_snapshot = Arc::new(Notify::new());
        let normalizer = Normalizer::new(wants.clone(), NxtListing::default());
        forward(key.name.clone(), stream.clone(), stream_rx, events, normalizer, vi_snapshot.clone(), self.clock.clone());
        Box::new(StreamSession::new(stream, wants, vi_snapshot))
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        serves(key.broker, demand)
    }
}

impl BrokerFactory {
    fn lane(&self, name: &str) -> (mpsc::Sender<StreamEvent>, watch::Receiver<DesiredFeeds>) {
        let lanes = self.lanes.lock().unwrap();
        let (_, sender, desired) = lanes.iter().find(|(key, _, _)| key.0 == name).unwrap();
        (sender.clone(), desired.clone())
    }
}

#[tokio::test(start_paused = true)]
async fn a_halted_broker_stream_moves_its_symbols_to_the_spare_end_to_end() {
    let factory = BrokerFactory::default();
    let (outlet, mut out) = mpsc::channel(64);
    let keys = vec![KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 }, KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 }];
    let config = IngestConfig { always: BTreeSet::new(), ..IngestConfig::default() };
    let (commands, _task) = spawn(config, keys, factory.clone(), outlet);
    let samsung = demand("005930", FeedChannel::Trades, FeedVenue::Combined);
    commands.send(IngestCommand::Demand(HubDemand { hub: HubId(1), keys: vec![samsung.clone()] })).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    let (live, live_desired) = factory.lane("live");
    let (spare, spare_desired) = factory.lane("spare");
    let symbol = Symbol::parse("005930").unwrap();
    assert!(live_desired.borrow().contains_key(&symbol));
    assert!(spare_desired.borrow().is_empty());

    live.send(tick("005930", 71_500, None)).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert!(matches!(out.try_recv(), Ok(IngestEvent::Data { .. })));

    live.send(StreamEvent::Halted).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert!(live_desired.borrow().is_empty());
    assert!(spare_desired.borrow().contains_key(&symbol));
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Source { key: samsung.clone(), state: SourceState::Interrupted });

    spare.send(tick("005930", 71_600, None)).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Source { key: samsung, state: SourceState::Restored });
    assert!(matches!(out.try_recv(), Ok(IngestEvent::Data { data: MarketData::Trades { prints, .. } }) if prints[0].price == 71_600));
}

#[test]
fn brokers_serve_only_what_they_can_deliver() {
    let trades_krx = demand("005930", FeedChannel::Trades, FeedVenue::Krx);
    assert!(serves(Broker::Kiwoom, &trades_krx));
    assert!(!serves(Broker::Kis, &trades_krx), "한투 체결은 거래소별로 나뉘지 않는다");
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Trades, FeedVenue::Combined)));
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Book, FeedVenue::Nxt)));
    assert!(!serves(Broker::Kiwoom, &demand("005930", FeedChannel::Quote, FeedVenue::Combined)));
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Bars, FeedVenue::Combined)));
    assert!(!serves(Broker::Kis, &demand("005930", FeedChannel::Bars, FeedVenue::Krx)));
    assert!(serves(Broker::Kiwoom, &demand("005930", FeedChannel::Bars, FeedVenue::Nxt)));
    assert!(!serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Trades, FeedVenue::Combined)), "지수 가격은 계약 단위(원)에 담기지 않는다");
    assert!(!serves(Broker::Kiwoom, &demand("ABCDEFG", FeedChannel::Trades, FeedVenue::Combined)));

    assert!(serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Index, FeedVenue::Combined)));
    assert!(!serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Index, FeedVenue::Krx)));
    assert!(!serves(Broker::Kis, &demand("IDX:001", FeedChannel::Index, FeedVenue::Combined)));
    assert!(!serves(Broker::Kiwoom, &demand("005930", FeedChannel::Index, FeedVenue::Combined)));

    for channel in [FeedChannel::Program, FeedChannel::Brokers, FeedChannel::AfterHours] {
        assert!(serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Combined)));
        assert!(!serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Krx)));
        assert!(!serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Nxt)));
        assert!(!serves(Broker::Kis, &demand("005930", channel, FeedVenue::Combined)));
        assert!(!serves(Broker::Kiwoom, &demand("IDX:001", channel, FeedVenue::Combined)));
    }

    assert!(serves(Broker::Kiwoom, &DemandKey::vi()));
    assert!(!serves(Broker::Kis, &DemandKey::vi()));
    assert!(!serves(Broker::Kiwoom, &demand("VI:ALL", FeedChannel::Vi, FeedVenue::Krx)));
    assert!(!serves(Broker::Kiwoom, &demand("005930", FeedChannel::Vi, FeedVenue::Combined)));
}

#[tokio::test(start_paused = true)]
async fn a_stream_that_ends_silently_is_treated_as_disconnected() {
    let (stream_tx, stream_rx) = mpsc::channel(4);
    let (events, mut received) = mpsc::channel(4);
    let stream = Arc::new(Recording::new(watch::channel(DesiredFeeds::new()).0));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), Clock::frozen(kst(9, 0, 0)));
    drop(stream_tx);
    task.await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("live".into()), SessionEvent::Blocked(BlockReason::Disconnected))));
}

fn kst(h: u32, m: u32, sec: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap())
}

fn won_price(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

fn plain_book(venue: Venue, (h, m, sec): (u32, u32, u32), expected: Option<(u64, u64)>) -> StreamEvent {
    let mut asks = [None; stream::BOOK_DEPTH];
    asks[0] = Some(stream::BookLevel { price: won_price(71_600), qty: Volume(10) });
    StreamEvent::Book {
        book: Box::new(BookSnapshot {
            symbol: Symbol::parse("005930").unwrap(),
            venue,
            hhmmss: TimeOfDay::hms(h, m, sec).unwrap(),
            asks,
            bids: [None; stream::BOOK_DEPTH],
            total_ask_qty: Volume(10),
            total_bid_qty: Volume(0),
            expected: expected.map(|(won, qty)| ExpectedTrade { price: won_price(won), qty: Volume(qty) }),
        }),
        received_at: kst(h, m, sec),
    }
}

fn expected_quote((h, m, sec): (u32, u32, u32), won: u64, qty: u64) -> StreamEvent {
    StreamEvent::Expected {
        quote: stream::ExpectedQuote { symbol: Symbol::parse("005930").unwrap(), hhmmss: TimeOfDay::hms(h, m, sec).unwrap(), price: won_price(won), change_centi: 0, expected_qty: Volume(qty) },
        received_at: kst(h, m, sec),
    }
}

fn books(events: &[SessionEvent]) -> Vec<(FeedVenue, i64, Option<ExpectedFill>)> {
    events
        .iter()
        .filter_map(|event| match event {
            SessionEvent::Data(MarketData::Book { venue, state, .. }) => Some((*venue, state.at_ms, state.expected)),
            _ => None,
        })
        .collect()
}

fn ms(h: u32, m: u32, sec: u32) -> i64 {
    kst(h, m, sec).unix() * 1000
}

#[test]
fn an_auction_expected_fill_refreshes_the_last_book_and_carries_into_later_books_until_the_auction_ends() {
    let mut normalizer = Normalizer::default();
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (8, 55, 0), None))), vec![(FeedVenue::Krx, ms(8, 55, 0), None)]);
    let fill = Some(ExpectedFill { price: 71_500, quantity: 40 });
    assert_eq!(books(&normalizer.push(expected_quote((8, 55, 5), 71_500, 40))), vec![(FeedVenue::Krx, ms(8, 55, 5), fill)], "책이 있는 칸만 다시 보낸다");
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (8, 55, 10), None))), vec![(FeedVenue::Krx, ms(8, 55, 10), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Combined, (8, 55, 11), None))), vec![(FeedVenue::Combined, ms(8, 55, 11), fill)], "NXT가 아니면 통합 칸도 같은 예상 체결을 쓴다");
    assert_eq!(books(&normalizer.push(plain_book(Venue::Nxt, (8, 55, 20), None))), vec![(FeedVenue::Nxt, ms(8, 55, 20), None)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (9, 0, 5), None))), vec![(FeedVenue::Krx, ms(9, 0, 5), None)], "동시호가가 끝나면 잇지 않는다");
}

#[test]
fn during_a_vi_the_book_expected_fill_carries_until_the_vi_is_released() {
    let mut normalizer = Normalizer::default();
    let alert = |released: Option<TimeOfDay>| server::market_source::vi::ViAlert {
        code: domain::StockCode::parse("005930").unwrap(),
        market: server::market_source::vi::ViMarket::Krx,
        direction: None,
        trigger_price: None,
        static_base: None,
        triggered: TimeOfDay::hms(10, 0, 0).unwrap(),
        released,
    };
    assert_eq!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(alert(None)), received_at: kst(10, 0, 1) }),
        vec![SessionEvent::Data(MarketData::Vi {
            reset: false,
            rows: vec![ViRow {
                code: "005930".into(),
                market: ViMarket::Krx,
                active: true,
                direction: None,
                trigger_price: None,
                base: None,
                triggered_at_ms: Some(ms(10, 0, 0)),
                released_at_ms: None,
            }],
        })]
    );
    let fill = Some(ExpectedFill { price: 72_000, quantity: 7 });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 2), Some((72_000, 7))))), vec![(FeedVenue::Krx, ms(10, 0, 2), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 3), None))), vec![(FeedVenue::Krx, ms(10, 0, 3), fill)]);
    normalizer.push(StreamEvent::Vi { signal: server::market_source::vi::ViSignal::Alert(alert(TimeOfDay::hms(10, 2, 0))), received_at: kst(10, 2, 0) });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 2, 1), None))), vec![(FeedVenue::Krx, ms(10, 2, 1), None)]);
}

#[test]
fn outside_an_auction_or_vi_a_book_expected_fill_is_not_carried() {
    let mut normalizer = Normalizer::default();
    normalizer.push(plain_book(Venue::Krx, (10, 0, 2), Some((72_000, 7))));
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 3), None))), vec![(FeedVenue::Krx, ms(10, 0, 3), None)]);
    assert!(books(&normalizer.push(expected_quote((10, 0, 4), 72_000, 7))).is_empty(), "동시호가·VI가 아니면 지난 호가를 다시 보내지 않는다");
}

#[test]
fn a_reconnect_drops_the_cached_book_so_an_expected_fill_does_not_resend_old_levels() {
    let mut normalizer = Normalizer::default();
    normalizer.push(plain_book(Venue::Krx, (15, 20, 30), None));
    normalizer.push(expected_quote((15, 20, 40), 69_000, 2));
    normalizer.push(StreamEvent::Live { since: kst(15, 21, 0) });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (15, 21, 1), None))), vec![(FeedVenue::Krx, ms(15, 21, 1), None)], "재접속 전 예상 체결은 잊는다");
    normalizer.push(StreamEvent::Down { at: kst(15, 21, 2) });
    assert!(books(&normalizer.push(expected_quote((15, 21, 5), 70_000, 9))).is_empty(), "재접속 전 호가를 다시 보내지 않는다");
    let fill = Some(ExpectedFill { price: 70_000, quantity: 9 });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (15, 21, 15), None))), vec![(FeedVenue::Krx, ms(15, 21, 15), fill)]);
}

#[test]
fn an_expected_quote_during_a_vi_refreshes_the_book_and_the_vi_lapses_after_its_limit() {
    let mut normalizer = Normalizer::default();
    let alert = server::market_source::vi::ViAlert {
        code: domain::StockCode::parse("005930").unwrap(),
        market: server::market_source::vi::ViMarket::Krx,
        direction: None,
        trigger_price: None,
        static_base: None,
        triggered: TimeOfDay::hms(11, 0, 0).unwrap(),
        released: None,
    };
    normalizer.push(StreamEvent::Vi { signal: server::market_source::vi::ViSignal::Alert(alert), received_at: kst(11, 0, 1) });
    normalizer.push(plain_book(Venue::Krx, (11, 0, 2), None));
    let fill = Some(ExpectedFill { price: 73_000, quantity: 5 });
    assert_eq!(books(&normalizer.push(expected_quote((11, 0, 3), 73_000, 5))), vec![(FeedVenue::Krx, ms(11, 0, 3), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (11, 4, 0), None))), vec![(FeedVenue::Krx, ms(11, 4, 0), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (11, 5, 1), None))), vec![(FeedVenue::Krx, ms(11, 5, 1), None)], "5분이 지나면 VI가 끝난 것으로 본다");
}

#[test]
fn an_nxt_tick_marks_the_symbol_as_nxt_listed_but_an_empty_nxt_book_does_not() {
    let mut empty = Normalizer::default();
    let mut blank = plain_book(Venue::Nxt, (15, 32, 0), None);
    if let StreamEvent::Book { book, .. } = &mut blank {
        book.asks = [None; stream::BOOK_DEPTH];
    }
    empty.push(blank);
    empty.push(plain_book(Venue::Krx, (15, 32, 1), None));
    assert!(books(&empty.push(expected_quote((15, 32, 5), 70_900, 3))).is_empty(), "NXT 종목이 아니면 NXT 칸을 움직이지 않는다");

    let mut seen = Normalizer::default();
    let mut nxt_tick = tick_at("005930", 70_900, 1, (15, 31, 59), Some(Exchange::Nxt));
    if let StreamEvent::Tick { received_at, .. } = &mut nxt_tick {
        *received_at = kst(15, 32, 0);
    }
    seen.push(nxt_tick);
    seen.push(plain_book(Venue::Nxt, (15, 32, 1), None));
    seen.push(plain_book(Venue::Krx, (15, 32, 1), None));
    assert_eq!(books(&seen.push(expected_quote((15, 32, 5), 70_900, 3))).into_iter().map(|(venue, _, _)| venue).collect::<Vec<_>>(), vec![FeedVenue::Nxt]);
}

#[test]
fn an_nxt_listed_symbol_sends_the_after_market_expected_fill_to_its_nxt_book() {
    let listing = NxtListing::default();
    listing.replace([domain::StockCode::parse("005930").unwrap()]);
    let mut normalizer = Normalizer::new(BarWants::default(), listing);
    normalizer.push(plain_book(Venue::Nxt, (15, 32, 0), None));
    normalizer.push(plain_book(Venue::Krx, (15, 32, 0), None));
    let fill = Some(ExpectedFill { price: 70_900, quantity: 3 });
    assert_eq!(books(&normalizer.push(expected_quote((15, 32, 5), 70_900, 3))), vec![(FeedVenue::Nxt, ms(15, 32, 5), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Nxt, (15, 32, 9), None))), vec![(FeedVenue::Nxt, ms(15, 32, 9), fill)]);
}

fn vi_alert(symbol: &str, market: SourceViMarket, triggered: (u32, u32, u32), released: Option<(u32, u32, u32)>) -> ViAlert {
    ViAlert {
        code: StockCode::parse(symbol).unwrap(),
        market,
        direction: Some(SourceViDirection::Up),
        trigger_price: Some(won_price(88_100)),
        static_base: Some(won_price(80_000)),
        triggered: TimeOfDay::hms(triggered.0, triggered.1, triggered.2).unwrap(),
        released: released.map(|(h, m, s)| TimeOfDay::hms(h, m, s).unwrap()),
    }
}

#[test]
fn index_ticks_normalize_to_index_state_without_trades_or_bars() {
    let (_wants, mut normalizer) = wanting(&[("IDX:001", FeedVenue::Combined)]);
    let with_day = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("IDX:001").unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Price::from_centi(260_155).unwrap(),
            qty: Volume(120),
            exchange: None,
            day: Some(DayTotals { change_centi: -1_234, cumulative: Volume(45_678), traded_million_won: None }),
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(with_day),
        vec![SessionEvent::Data(MarketData::Index {
            symbol: code("IDX:001"),
            state: IndexState { at_ms: at_ms(), level_centi: 260_155, change_centi: Some(-1_234), cumulative_volume: 45_678 },
        })]
    );

    let without_day = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("IDX:101").unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Price::from_centi(85_010).unwrap(),
            qty: Volume(5),
            exchange: None,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(without_day),
        vec![SessionEvent::Data(MarketData::Index {
            symbol: code("IDX:101"),
            state: IndexState { at_ms: at_ms(), level_centi: 85_010, change_centi: None, cumulative_volume: 0 },
        })]
    );
}

#[test]
fn program_broker_and_after_hours_events_normalize_to_their_channels() {
    let mut normalizer = Normalizer::default();
    let samsung = Symbol::parse("005930").unwrap();
    let program = StreamEvent::Program {
        row: RealProgramTrade {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Some(won_price(71_500)),
            sell_qty: Volume(1_000),
            sell_amount_million_won: 71,
            buy_qty: Volume(2_500),
            buy_amount_million_won: 178,
            net_buy_qty: 1_500,
            net_buy_qty_change: 250,
            net_buy_amount_million_won: 107,
            net_buy_amount_change_million_won: 18,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(program),
        vec![SessionEvent::Data(MarketData::Program {
            symbol: code("005930"),
            rows: vec![ProgramRow {
                at_ms: at_ms(),
                price: Some(71_500),
                sell_qty: 1_000,
                sell_amount_mw: 71,
                buy_qty: 2_500,
                buy_amount_mw: 178,
                net_qty: 1_500,
                net_qty_change: 250,
                net_amount_mw: 107,
                net_amount_change_mw: 18,
            }],
        })]
    );

    let many_sells: Vec<BrokerEntry> = (0..12)
        .map(|i| BrokerEntry {
            member_code: format!("가{i:010}"),
            member_name: "미래에셋증권".repeat(5),
            cumulative_qty: Volume(100 + i),
            change_qty: -(i as i64),
        })
        .collect();
    let broker_event = StreamEvent::Broker {
        snapshot: BrokerSnapshot {
            symbol: samsung,
            sells: many_sells,
            buys: vec![BrokerEntry { member_code: "001".into(), member_name: "키움".into(), cumulative_qty: Volume(500), change_qty: 50 }],
            foreign_est_net_qty: Some(-300),
            foreign_est_net_change: Some(15),
        },
        received_at: received_at(),
    };
    let emitted = normalizer.push(broker_event);
    assert_eq!(emitted.len(), 1);
    let SessionEvent::Data(MarketData::Brokers { symbol, state }) = &emitted[0] else {
        panic!("expected Brokers");
    };
    assert_eq!(symbol, &code("005930"));
    assert_eq!(state.at_ms, received_at().unix() * 1000);
    assert_eq!(state.sells.len(), MAX_BROKER_ROWS);
    assert!(state.sells.iter().all(|row| row.code.is_ascii() && row.code.len() <= MAX_BROKER_CODE_BYTES && row.name.len() <= MAX_BROKER_NAME_BYTES));
    assert_eq!(
        state.buys,
        vec![BrokerRow { code: "001".into(), name: "키움".into(), cumulative_qty: 500, change_qty: 50 }]
    );
    assert_eq!(state.foreign_net, Some(-300));
    assert_eq!(state.foreign_change, Some(15));

    let after_hours = StreamEvent::AfterHours {
        totals: AfterHoursTotals {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(15, 45, 0).unwrap(),
            total_ask_qty: Volume(12_345),
            total_bid_qty: Volume(67_890),
        },
        received_at: kst(15, 45, 1),
    };
    assert_eq!(
        normalizer.push(after_hours),
        vec![SessionEvent::Data(MarketData::AfterHours {
            symbol: code("005930"),
            state: AfterHoursState { at_ms: ms(15, 45, 0), total_ask: 12_345, total_bid: 67_890 },
        })]
    );
}

#[test]
fn vi_alerts_expiry_and_day_rollover_emit_updates_and_reset() {
    let mut normalizer = Normalizer::default();
    let trigger = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    let expected_active = ViRow {
        code: "005930".into(),
        market: ViMarket::Krx,
        active: true,
        direction: Some(ViDirection::Up),
        trigger_price: Some(88_100),
        base: Some(80_000),
        triggered_at_ms: Some(ms(10, 0, 0)),
        released_at_ms: None,
    };
    assert_eq!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(trigger), received_at: kst(10, 0, 1) }),
        vec![SessionEvent::Data(MarketData::Vi { reset: false, rows: vec![expected_active] })]
    );
    assert!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(trigger), received_at: kst(10, 0, 2) }).is_empty(),
        "중복 발동 알림은 다시 보내지 않는다"
    );

    let expired_events = normalizer.push(StreamEvent::AfterHours {
        totals: AfterHoursTotals {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(10, 5, 1).unwrap(),
            total_ask_qty: Volume(1),
            total_bid_qty: Volume(2),
        },
        received_at: kst(10, 5, 1),
    });
    assert_eq!(
        expired_events[0],
        SessionEvent::Data(MarketData::Vi {
            reset: false,
            rows: vec![ViRow {
                code: "005930".into(),
                market: ViMarket::Krx,
                active: false,
                direction: Some(ViDirection::Up),
                trigger_price: Some(88_100),
                base: None,
                triggered_at_ms: Some(ms(10, 0, 0)),
                released_at_ms: None,
            }],
        })
    );

    let next_day = KstTime::from_kst_civil(KstDate::new(2026, 12, 1).unwrap(), TimeOfDay::hms(9, 0, 1).unwrap());
    let rollover = normalizer.push(StreamEvent::Live { since: next_day });
    assert_eq!(
        rollover,
        vec![
            SessionEvent::Live,
            SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() }),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn live_triggers_vi_history_backfill_and_emits_reset_snapshot() {
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let backfill_alert = vi_alert("005930", SourceViMarket::Krx, (9, 10, 0), Some((9, 12, 0)));
    let stream = Arc::new(Recording::with_histories(
        watch::channel(DesiredFeeds::new()).0,
        [Some(vec![backfill_alert])],
    ));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), Clock::frozen(kst(9, 30, 0)));

    stream_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("live".into()), SessionEvent::Live)));
    assert_eq!(
        received.recv().await,
        Some((
            KeyName("live".into()),
            SessionEvent::Data(MarketData::Vi {
                reset: true,
                rows: vec![ViRow {
                    code: "005930".into(),
                    market: ViMarket::Krx,
                    active: false,
                    direction: Some(ViDirection::Up),
                    trigger_price: Some(88_100),
                    base: None,
                    triggered_at_ms: Some(ms(9, 10, 0)),
                    released_at_ms: Some(ms(9, 12, 0)),
                }],
            }),
        ))
    );

    drop(stream_tx);
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn vi_failover_moves_ownership_to_spare_and_emits_reset_snapshot_immediately() {
    let factory = BrokerFactory::default();
    let (outlet, mut out) = mpsc::channel(64);
    let keys = vec![
        KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 },
        KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 },
    ];
    let (_commands, _task) = spawn(IngestConfig::default(), keys, factory.clone(), outlet);
    sleep(Duration::from_millis(1)).await;

    assert_eq!(
        out.try_recv().unwrap(),
        IngestEvent::Data { data: MarketData::Vi { reset: true, rows: Vec::new() } }
    );
    assert!(out.try_recv().is_err());

    let (live, _) = factory.lane("live");
    let (spare, _) = factory.lane("spare");
    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    let expected_row = ViRow {
        code: "005930".into(),
        market: ViMarket::Krx,
        active: true,
        direction: Some(ViDirection::Up),
        trigger_price: Some(88_100),
        base: Some(80_000),
        triggered_at_ms: Some(ms(10, 0, 0)),
        released_at_ms: None,
    };

    spare.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert!(out.try_recv().is_err(), "VI 소유 키가 아니면 VI 이벤트를 통과시키지 않는다");

    live.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(
        out.try_recv().unwrap(),
        IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![expected_row.clone()] } }
    );

    live.send(StreamEvent::Halted).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(
        out.try_recv().unwrap(),
        IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Interrupted }
    );
    assert_eq!(
        out.try_recv().unwrap(),
        IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Restored }
    );
    assert_eq!(
        out.try_recv().unwrap(),
        IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![expected_row] } }
    );
}

#[tokio::test(start_paused = true)]
async fn forward_periodic_tick_expires_vi_and_resets_at_midnight_without_events() {
    let clock = Clock::frozen(kst(10, 0, 0));
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let stream = Arc::new(Recording::new(watch::channel(DesiredFeeds::new()).0));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), clock.clone());

    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    stream_tx.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    let first = received.recv().await.unwrap();
    assert!(matches!(first, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && rows[0].active));

    clock.jump(301);
    let expired = received.recv().await.unwrap();
    assert!(matches!(expired, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && !rows[0].active));

    clock.jump(14 * 3600);
    let midnight = received.recv().await.unwrap();
    assert_eq!(midnight, (KeyName("live".into()), SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() })));

    drop(stream_tx);
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn vi_failover_settles_expired_and_previous_day_rows_before_snapshot() {
    let clock = Clock::frozen(kst(10, 0, 0));
    let factory = BrokerFactory::with_clock(clock.clone());
    let (outlet, mut out) = mpsc::channel(64);
    let keys = vec![
        KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 },
        KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 },
    ];
    let (_commands, _task) = spawn(IngestConfig::default(), keys, factory.clone(), outlet);
    sleep(Duration::from_millis(1)).await;
    let _ = out.try_recv().unwrap();

    let (live, _) = factory.lane("live");
    let (spare, _) = factory.lane("spare");
    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    spare.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;

    clock.jump(301);
    live.send(StreamEvent::Halted).await.unwrap();
    sleep(Duration::from_millis(1)).await;

    let mut snapshots = Vec::new();
    while let Ok(event) = out.try_recv() {
        if let IngestEvent::Data { data: MarketData::Vi { reset: true, rows } } = event {
            snapshots.push(rows);
        }
    }
    let last = snapshots.last().expect("예비 키 승계 스냅샷이 와야 한다");
    assert_eq!(last.len(), 1);
    assert!(!last[0].active, "만료된 VI가 active:true로 되살아나면 안 된다");
}

#[test]
fn kst_day_rollover_clears_nxt_seen_so_delisted_stock_stops_routing_to_nxt() {
    let listing = NxtListing::default();
    let mut normalizer = Normalizer::new(BarWants::default(), listing.clone());

    let day1_nxt_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(10, 0, 0).unwrap(),
            price: won_price(71_500),
            qty: Volume(1),
            side: Some(stream::TradeSide::Buy),
            exchange: Some(Exchange::Nxt),
            strength_centi: None,
            same_time_ratio_centi: None,
            day: None,
        },
        received_at: kst(10, 0, 1),
    };
    let _ = normalizer.push(day1_nxt_tick);

    listing.replace(Vec::new());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());
    let mut nxt_book = plain_book(Venue::Nxt, (15, 31, 0), None);
    if let StreamEvent::Book { ref mut received_at, ref mut book } = nxt_book {
        *received_at = day2_at(15, 31, 0);
        book.asks = [None; stream::BOOK_DEPTH];
    }
    let _ = normalizer.push(nxt_book);

    let expected = StreamEvent::Expected {
        quote: ExpectedQuote {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(15, 32, 0).unwrap(),
            price: won_price(71_600),
            change_centi: 0,
            expected_qty: Volume(50),
        },
        received_at: day2_at(15, 32, 0),
    };
    let events = normalizer.push(expected);
    assert!(
        !events.iter().any(|event| matches!(event, SessionEvent::Data(MarketData::Book { venue: FeedVenue::Nxt, .. }))),
        "전날 nxt_seen이 다음 날까지 남아 NXT로 라우팅되면 안 된다: {events:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn forward_periodic_tick_clamps_clock_to_last_at_and_never_reverts_day_or_wipes_vi() {
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 50).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_open = KstTime::from_kst_civil(day2, TimeOfDay::hms(9, 5, 1).unwrap());
    let clock = Clock::frozen(day1_late);
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let vi_snapshot = Arc::new(Notify::new());
    let stream = Arc::new(Recording::new(watch::channel(DesiredFeeds::new()).0));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), vi_snapshot.clone(), clock.clone());

    let alert = vi_alert("005930", SourceViMarket::Krx, (9, 5, 0), None);
    stream_tx.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: day2_open }).await.unwrap();
    let first = received.recv().await.unwrap();
    assert!(matches!(first, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && rows[0].active));

    clock.jump(5);
    sleep(Duration::from_millis(10)).await;
    assert!(received.try_recv().is_err(), "시계가 전날이어도 5초 정산이 전날로 되돌리며 VI reset을 내면 안 된다");

    vi_snapshot.notify_one();
    let snap = received.recv().await.unwrap();
    assert!(matches!(snap, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.len() == 1 && rows[0].code == "005930" && rows[0].active));

    drop(stream_tx);
    task.await.unwrap();
}

#[test]
fn settle_monotonic_day_rollover_ignores_delayed_previous_day_events_and_keeps_day2_vi() {
    let mut normalizer = Normalizer::default();
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 59).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());

    assert_eq!(normalizer.settle(day2_at(9, 0, 1)), None);
    let day2_alert = vi_alert("005930", SourceViMarket::Krx, (9, 5, 0), None);
    let emitted = normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(day2_alert), received_at: day2_at(9, 5, 1) });
    assert!(matches!(&emitted[..], [SessionEvent::Data(MarketData::Vi { reset: false, rows })] if rows.len() == 1 && rows[0].active));

    let delayed_day1_alert = vi_alert("000660", SourceViMarket::Krx, (15, 20, 0), None);
    assert!(normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(delayed_day1_alert), received_at: day1_late }).is_empty());
    assert_eq!(normalizer.settle(day1_late), None);
    assert_eq!(normalizer.settle(day2_at(9, 5, 5)), None);

    let snapshot = normalizer.vi_snapshot(day2_at(9, 5, 6));
    assert!(
        matches!(snapshot, MarketData::Vi { reset: true, ref rows } if rows.len() == 1 && rows[0].code == "005930" && rows[0].active),
        "전날 지연 이벤트 뒤에도 2일차 VI 보드가 보존되어야 한다: {snapshot:?}"
    );
}

#[test]
fn delayed_previous_day_nxt_tick_after_rollover_does_not_leak_nxt_seen_into_day2() {
    let listing = NxtListing::default();
    let mut normalizer = Normalizer::new(BarWants::default(), listing);
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 59).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());

    assert_eq!(normalizer.settle(day2_at(0, 0, 1)), None);

    let delayed_nxt_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(23, 59, 59).unwrap(),
            price: won_price(71_500),
            qty: Volume(1),
            side: Some(stream::TradeSide::Buy),
            exchange: Some(Exchange::Nxt),
            strength_centi: None,
            same_time_ratio_centi: None,
            day: None,
        },
        received_at: day1_late,
    };
    let _ = normalizer.push(delayed_nxt_tick);

    let mut nxt_book = plain_book(Venue::Nxt, (15, 31, 0), None);
    if let StreamEvent::Book { ref mut received_at, ref mut book } = nxt_book {
        *received_at = day2_at(15, 31, 0);
        book.asks = [None; stream::BOOK_DEPTH];
    }
    let _ = normalizer.push(nxt_book);

    let expected = StreamEvent::Expected {
        quote: ExpectedQuote {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(15, 32, 0).unwrap(),
            price: won_price(71_600),
            change_centi: 0,
            expected_qty: Volume(50),
        },
        received_at: day2_at(15, 32, 0),
    };
    let events = normalizer.push(expected);
    assert!(
        !events.iter().any(|event| matches!(event, SessionEvent::Data(MarketData::Book { venue: FeedVenue::Nxt, .. }))),
        "자정 롤오버 뒤 도착한 전날 NXT 체결이 2일차 nxt_seen으로 누수되면 안 된다: {events:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn down_and_halted_forget_vi_history_so_reconnect_backfills_missed_vi() {
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let missed_during_down = vi_alert("005930", SourceViMarket::Krx, (10, 5, 0), None);
    let missed_during_halted = vi_alert("000660", SourceViMarket::Krx, (10, 8, 0), None);
    let stream = Arc::new(Recording::with_histories(
        watch::channel(DesiredFeeds::new()).0,
        [Some(Vec::new()), Some(vec![missed_during_down]), Some(vec![missed_during_down, missed_during_halted])],
    ));
    let clock = Clock::frozen(kst(9, 30, 0));
    let task = forward(KeyName("spare".into()), stream.clone(), stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), clock.clone());

    stream_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() }))));

    stream_tx.send(StreamEvent::Down { at: kst(10, 0, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Blocked(BlockReason::Disconnected))));
    assert_eq!(stream.forgotten.load(Ordering::SeqCst), 1);

    clock.jump(2160);
    stream_tx.send(StreamEvent::Live { since: kst(10, 6, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    let after_down = received.recv().await.unwrap();
    assert!(matches!(after_down, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.len() == 1 && rows[0].code == "005930"));

    stream_tx.send(StreamEvent::Halted).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Blocked(BlockReason::AuthBlocked))));
    assert_eq!(stream.forgotten.load(Ordering::SeqCst), 2);

    clock.jump(180);
    stream_tx.send(StreamEvent::Live { since: kst(10, 9, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    let after_halted = received.recv().await.unwrap();
    assert!(matches!(after_halted, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.iter().any(|row| row.code == "000660")));

    drop(stream_tx);
    task.await.unwrap();
}
