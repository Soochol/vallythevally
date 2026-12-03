use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedVenue};
use contract::ingest::DemandKey;
use domain::{KstDate, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer, StreamSession, forward, serves};
use feed_ingest::expected::NxtListing;
use feed_ingest::{KeyName, KeySession, KeySpec, SessionEvent, SessionFactory};
use server::clock::Clock;
use server::kiwoom::stream::KiwoomSeats;
use server::market_source::stream::{self, BookSnapshot, DesiredFeeds, ExpectedTrade, MarketStream, SeatRules, StreamEvent};
use server::market_source::vi::{ViAlert, ViHistory};
use tokio::sync::{Notify, mpsc, watch};

pub fn kst(h: u32, m: u32, sec: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap())
}

pub fn ms(h: u32, m: u32, sec: u32) -> i64 {
    kst(h, m, sec).unix() * 1000
}

pub fn won_price(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

pub fn plain_book(venue: Venue, (h, m, sec): (u32, u32, u32), expected: Option<(u64, u64)>) -> StreamEvent {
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

pub fn wanting(keys: &[(&str, FeedVenue)]) -> (BarWants, Normalizer) {
    let wants = BarWants::default();
    wants.replace(&keys.iter().map(|(symbol, venue)| DemandKey { symbol: SymbolCode::parse(symbol).unwrap(), channel: FeedChannel::Bars, venue: *venue }).collect());
    (wants.clone(), Normalizer::new(wants, NxtListing::default()))
}

pub fn empty_desired() -> watch::Sender<DesiredFeeds> {
    watch::channel(DesiredFeeds::new()).0
}

pub struct Recording {
    desired: watch::Sender<DesiredFeeds>,
    histories: Mutex<VecDeque<Option<Vec<ViAlert>>>>,
    answered: AtomicBool,
    forgotten: AtomicUsize,
}

impl Recording {
    pub fn with_histories(desired: watch::Sender<DesiredFeeds>, histories: impl IntoIterator<Item = Option<Vec<ViAlert>>>) -> Recording {
        Recording { desired, histories: Mutex::new(histories.into_iter().collect()), answered: AtomicBool::new(false), forgotten: AtomicUsize::new(0) }
    }

    pub fn forgotten_count(&self) -> usize {
        self.forgotten.load(Ordering::SeqCst)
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
pub struct BrokerFactory {
    lanes: Arc<Mutex<Vec<Lane>>>,
    clock: Clock,
}

impl BrokerFactory {
    pub fn with_clock(clock: Clock) -> BrokerFactory {
        BrokerFactory { lanes: Arc::new(Mutex::new(Vec::new())), clock }
    }

    pub fn lane(&self, name: &str) -> (mpsc::Sender<StreamEvent>, watch::Receiver<DesiredFeeds>) {
        let lanes = self.lanes.lock().unwrap();
        let (_, sender, desired) = lanes.iter().find(|(key, _, _)| key.0 == name).unwrap();
        (sender.clone(), desired.clone())
    }
}

impl SessionFactory for BrokerFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let (stream_tx, stream_rx) = mpsc::channel(64);
        let desired = watch::channel(DesiredFeeds::new()).0;
        self.lanes.lock().unwrap().push((key.name.clone(), stream_tx, desired.subscribe()));
        let stream = Arc::new(Recording::with_histories(desired, []));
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
