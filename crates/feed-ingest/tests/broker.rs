use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use contract::SymbolCode;
use contract::feed::{BookLevel, BookState, FeedChannel, FeedVenue, SourceState, TradePrint, TradeSide};
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use domain::{KstDate, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{StreamSession, desired_feeds, forward, normalize};
use feed_ingest::{BlockReason, IngestCommand, IngestConfig, KeyName, KeyRole, KeySession, KeySpec, SessionEvent, SessionFactory, spawn};
use server::kiwoom::stream::KiwoomSeats;
use server::market_source::stream::{self, BookSnapshot, DesiredFeeds, Exchange, MarketStream, RealTick, SeatRules, StreamEvent, StreamKind};
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, sleep};

fn received_at() -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(9, 30, 2).unwrap())
}

fn tick(code: &str, won: u64, exchange: Option<Exchange>) -> StreamEvent {
    StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse(code).unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Price::from_centi(won * 100).unwrap(),
            qty: Volume(12),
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
fn ticks_are_parsed_once_into_combined_and_exchange_prints() {
    let print = TradePrint { at_ms: at_ms(), price: 71_500, quantity: 12, side: TradeSide::Sell };
    assert_eq!(
        normalize(tick("005930", 71_500, Some(Exchange::Nxt))),
        vec![
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Combined, prints: vec![print] }),
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Nxt, prints: vec![print] }),
        ]
    );
    assert_eq!(normalize(tick("005930", 71_500, None)).len(), 1);
}

#[test]
fn books_keep_their_venue_and_drop_empty_levels() {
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
        expected: None,
    };
    let state = BookState {
        at_ms: at_ms(),
        asks: vec![BookLevel { price: 71_600, quantity: 300 }, BookLevel { price: 71_700, quantity: 200 }],
        bids: vec![BookLevel { price: 71_500, quantity: 100 }],
        total_ask_quantity: 500,
        total_bid_quantity: 100,
    };
    assert_eq!(
        normalize(StreamEvent::Book { book: Box::new(book), received_at: received_at() }),
        vec![SessionEvent::Data(MarketData::Book { symbol: code("005930"), venue: FeedVenue::Krx, state })]
    );
}

#[test]
fn session_state_maps_to_live_and_block_reasons() {
    assert_eq!(normalize(StreamEvent::Live { since: received_at() }), vec![SessionEvent::Live]);
    assert_eq!(normalize(StreamEvent::Down { at: received_at() }), vec![SessionEvent::Blocked(BlockReason::Disconnected)]);
    assert_eq!(normalize(StreamEvent::Halted), vec![SessionEvent::Blocked(BlockReason::AuthBlocked)]);
    assert_eq!(normalize(StreamEvent::Idle), vec![]);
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
        forward(key.name.clone(), stream_rx, events);
        Box::new(StreamSession(Recording { desired }))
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
    let keys = vec![KeySpec { name: KeyName("live".into()), role: KeyRole::Live, capacity: 200 }, KeySpec { name: KeyName("spare".into()), role: KeyRole::Spare, capacity: 200 }];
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
