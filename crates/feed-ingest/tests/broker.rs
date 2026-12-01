use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{BookLevel, BookState, ExpectedFill, FeedChannel, FeedVenue, MinuteBar, MinuteBars, PrintVenue, SourceState, TradePrint, TradeSide};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use domain::{KstDate, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer, StreamSession, desired_feeds, forward, serves};
use feed_ingest::expected::NxtListing;
use feed_ingest::{BlockReason, IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, SessionEvent, SessionFactory, spawn};
use server::kiwoom::stream::KiwoomSeats;
use server::market_source::stream::{self, BookSnapshot, DesiredFeeds, Exchange, ExpectedTrade, MarketStream, RealTick, SeatRules, StreamEvent, StreamKind};
use tokio::sync::{mpsc, watch};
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
        demand("005930", FeedChannel::Quote, FeedVenue::Combined),
        demand("IDX:001", FeedChannel::Trades, FeedVenue::Combined),
    ]);
    let samsung = Symbol::parse("005930").unwrap();
    let kospi = Symbol::parse("IDX:001").unwrap();
    let expected: DesiredFeeds = [(samsung, BTreeSet::from([StreamKind::Trades, StreamKind::Book(Venue::Krx)])), (kospi, BTreeSet::from([StreamKind::Index]))].into_iter().collect();
    assert_eq!(desired_feeds(&desired), expected);
}

struct Recording {
    desired: watch::Sender<DesiredFeeds>,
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
}

type Lane = (KeyName, mpsc::Sender<StreamEvent>, watch::Receiver<DesiredFeeds>);

#[derive(Clone, Default)]
struct BrokerFactory {
    lanes: Arc<Mutex<Vec<Lane>>>,
}

impl SessionFactory for BrokerFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let (stream_tx, stream_rx) = mpsc::channel(64);
        let desired = watch::channel(DesiredFeeds::new()).0;
        self.lanes.lock().unwrap().push((key.name.clone(), stream_tx, desired.subscribe()));
        let wants = BarWants::default();
        forward(key.name.clone(), stream_rx, events, wants.clone(), NxtListing::default());
        Box::new(StreamSession::new(Recording { desired }, wants))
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
    let (commands, _task) = spawn(IngestConfig::default(), keys, factory.clone(), outlet);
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
}

#[tokio::test(start_paused = true)]
async fn a_stream_that_ends_silently_is_treated_as_disconnected() {
    let (stream_tx, stream_rx) = mpsc::channel(4);
    let (events, mut received) = mpsc::channel(4);
    let task = forward(KeyName("live".into()), stream_rx, events, BarWants::default(), NxtListing::default());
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
    assert!(normalizer.push(StreamEvent::Vi { signal: server::market_source::vi::ViSignal::Alert(alert(None)), received_at: kst(10, 0, 1) }).is_empty());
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
