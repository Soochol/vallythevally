use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{BookLevel, BookState, ExpectedFill, FeedChannel, FeedVenue, MinuteBar, MinuteBars, PrintVenue, TradePrint, TradeSide};
use contract::ingest::{DemandKey, MarketData};
use domain::{KstTime, Period, Price, Symbol, TimeOfDay, Venue, Volume};
use server::market_source::stream::{self, BookSnapshot, DesiredFeeds, Exchange, MarketStream, StreamEvent, StreamKind};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::engine::{BlockReason, KeySession, SessionEvent};
use crate::expected::{ExpectedCarry, NxtListing};
use crate::pool::KeyName;

fn domain_venue(venue: FeedVenue) -> Venue {
    match venue {
        FeedVenue::Combined => Venue::Combined,
        FeedVenue::Krx => Venue::Krx,
        FeedVenue::Nxt => Venue::Nxt,
    }
}

fn feed_venue(venue: Venue) -> FeedVenue {
    match venue {
        Venue::Combined => FeedVenue::Combined,
        Venue::Krx => FeedVenue::Krx,
        Venue::Nxt => FeedVenue::Nxt,
    }
}

pub fn serves(broker: Broker, key: &DemandKey) -> bool {
    match (Symbol::parse(key.symbol.as_str()), key.channel) {
        (Ok(Symbol::Stock(_)), FeedChannel::Book) => true,
        (Ok(Symbol::Stock(_)), FeedChannel::Trades | FeedChannel::Bars) => key.venue == FeedVenue::Combined || broker == Broker::Kiwoom,
        (
            Ok(Symbol::Stock(_)),
            FeedChannel::Quote
            | FeedChannel::Index
            | FeedChannel::Program
            | FeedChannel::Brokers
            | FeedChannel::AfterHours
            | FeedChannel::Vi,
        )
        | (Ok(Symbol::Index(_)), _)
        | (Err(_), _) => false,
    }
}

pub fn desired_feeds(desired: &BTreeSet<DemandKey>) -> DesiredFeeds {
    let mut feeds = DesiredFeeds::new();
    for key in desired {
        let Ok(symbol) = Symbol::parse(key.symbol.as_str()) else { continue };
        let kind = match key.channel {
            FeedChannel::Book => StreamKind::Book(domain_venue(key.venue)),
            FeedChannel::Trades | FeedChannel::Bars => StreamKind::base(symbol),
            FeedChannel::Quote
            | FeedChannel::Index
            | FeedChannel::Program
            | FeedChannel::Brokers
            | FeedChannel::AfterHours
            | FeedChannel::Vi => continue,
        };
        if kind.serves(symbol) {
            feeds.entry(symbol).or_default().insert(kind);
        }
    }
    feeds
}

fn at_ms(received_at: KstTime, hhmmss: TimeOfDay) -> i64 {
    KstTime::from_kst_civil(received_at.kst_date(), hhmmss).unix().saturating_mul(1000)
}

fn won(price: Price) -> u32 {
    u32::try_from(price.centi() / 100).unwrap_or(u32::MAX)
}

fn shares(volume: Volume) -> u32 {
    u32::try_from(volume.0).unwrap_or(u32::MAX)
}

fn code(symbol: Symbol) -> Option<SymbolCode> {
    SymbolCode::parse(&symbol.as_wire()).ok()
}

fn levels(levels: &[Option<stream::BookLevel>]) -> Vec<BookLevel> {
    levels.iter().flatten().map(|level| BookLevel { price: won(level.price), quantity: level.qty.0 }).collect()
}

fn book_data(book: &BookSnapshot, received_at: KstTime) -> Option<MarketData> {
    let symbol = code(book.symbol)?;
    let state = BookState {
        at_ms: at_ms(received_at, book.hhmmss),
        asks: levels(&book.asks),
        bids: levels(&book.bids),
        total_ask_quantity: book.total_ask_qty.0,
        total_bid_quantity: book.total_bid_qty.0,
        expected: book.expected.map(|expected| ExpectedFill { price: won(expected.price), quantity: expected.qty.0 }),
    };
    Some(MarketData::Book { symbol, venue: feed_venue(book.venue), state })
}

#[derive(Debug, Clone, Default)]
pub struct BarWants(Arc<Mutex<WantedBars>>);

#[derive(Debug, Default)]
struct WantedBars {
    keys: HashMap<(SymbolCode, FeedVenue), u64>,
    generations: u64,
}

impl BarWants {
    pub fn replace(&self, desired: &BTreeSet<DemandKey>) {
        let mut wants = self.0.lock().expect("분봉 수요 잠금");
        let wanted: BTreeSet<(SymbolCode, FeedVenue)> = desired.iter().filter(|key| key.channel == FeedChannel::Bars).map(|key| (key.symbol.clone(), key.venue)).collect();
        wants.keys.retain(|key, _| wanted.contains(key));
        for key in wanted {
            if !wants.keys.contains_key(&key) {
                wants.generations += 1;
                let generation = wants.generations;
                wants.keys.insert(key, generation);
            }
        }
    }

    fn generation(&self, key: &(SymbolCode, FeedVenue)) -> Option<u64> {
        self.0.lock().expect("분봉 수요 잠금").keys.get(key).copied()
    }
}

#[derive(Debug, Clone, Copy)]
struct BarCursor {
    generation: u64,
    covered_from_ms: i64,
    previous: Option<MinuteBar>,
    current: MinuteBar,
}

#[derive(Debug, Default)]
pub struct Normalizer {
    wants: BarWants,
    bars: HashMap<(SymbolCode, FeedVenue), BarCursor>,
    carry: ExpectedCarry,
}

fn add_print(bar: &mut MinuteBar, print: TradePrint) {
    bar.high = bar.high.max(print.price);
    bar.low = bar.low.min(print.price);
    bar.close = print.price;
    bar.volume = bar.volume.saturating_add(u64::from(print.quantity));
}

impl Normalizer {
    pub fn new(wants: BarWants, listing: NxtListing) -> Normalizer {
        Normalizer { wants, bars: HashMap::new(), carry: ExpectedCarry::new(listing) }
    }

    fn bar(&mut self, symbol: &SymbolCode, venue: FeedVenue, at: KstTime, print: TradePrint) -> Option<MarketData> {
        let key = (symbol.clone(), venue);
        let Some(generation) = self.wants.generation(&key) else {
            self.bars.remove(&key);
            return None;
        };
        let start_ms = Period::M1.trade_bucket(at).start().unix().saturating_mul(1000);
        let fresh = MinuteBar { start_ms, open: print.price, high: print.price, low: print.price, close: print.price, volume: u64::from(print.quantity) };
        let restart = BarCursor { generation, covered_from_ms: print.at_ms + 1, previous: None, current: fresh };
        match self.bars.get_mut(&key) {
            Some(cursor) if cursor.generation == generation => {
                if start_ms > cursor.current.start_ms {
                    cursor.previous = Some(cursor.current);
                    cursor.current = fresh;
                } else if start_ms == cursor.current.start_ms {
                    add_print(&mut cursor.current, print);
                } else {
                    let previous = cursor.previous.as_mut().filter(|bar| bar.start_ms == start_ms)?;
                    add_print(previous, print);
                    let changed = *previous;
                    return Some(MarketData::Bars { symbol: symbol.clone(), venue, bars: MinuteBars { covered_from_ms: cursor.covered_from_ms, bars: vec![changed] } });
                }
            }
            Some(cursor) => *cursor = restart,
            None => {
                self.bars.insert(key.clone(), restart);
            }
        }
        let cursor = self.bars.get(&key)?;
        Some(MarketData::Bars { symbol: symbol.clone(), venue, bars: MinuteBars { covered_from_ms: cursor.covered_from_ms, bars: vec![cursor.current] } })
    }

    pub fn push(&mut self, event: StreamEvent) -> Vec<SessionEvent> {
        match event {
            StreamEvent::Tick { tick, received_at } => {
                let Some(symbol) = code(tick.symbol) else { return Vec::new() };
                let side = match tick.side {
                    Some(stream::TradeSide::Buy) => TradeSide::Buy,
                    Some(stream::TradeSide::Sell) => TradeSide::Sell,
                    None => TradeSide::Unknown,
                };
                let (exchange, print_venue) = match tick.exchange {
                    Some(Exchange::Krx) => (Some(FeedVenue::Krx), PrintVenue::Krx),
                    Some(Exchange::Nxt) => (Some(FeedVenue::Nxt), PrintVenue::Nxt),
                    None => (None, PrintVenue::Unknown),
                };
                let print = TradePrint { at_ms: at_ms(received_at, tick.hhmmss), price: won(tick.price), quantity: shares(tick.qty), side, venue: print_venue };
                if let Symbol::Stock(stock) = tick.symbol {
                    self.carry.on_tick(stock, tick.exchange, tick.hhmmss, received_at);
                }
                let mut out = Vec::new();
                for venue in std::iter::once(FeedVenue::Combined).chain(exchange) {
                    out.push(SessionEvent::Data(MarketData::Trades { symbol: symbol.clone(), venue, prints: vec![print] }));
                    if let Some(bars) = self.bar(&symbol, venue, KstTime::from_kst_civil(received_at.kst_date(), tick.hhmmss), print) {
                        out.push(SessionEvent::Data(bars));
                    }
                }
                out
            }
            StreamEvent::Book { book, received_at } => {
                let resolved = self.carry.on_book(&book, received_at);
                book_data(&resolved, received_at).map(SessionEvent::Data).into_iter().collect()
            }
            StreamEvent::Expected { quote, received_at } => self.carry.on_expected(&quote, received_at).iter().filter_map(|(book, at)| book_data(book, *at)).map(SessionEvent::Data).collect(),
            StreamEvent::Vi { signal, received_at } => {
                self.carry.on_vi(&signal, received_at);
                Vec::new()
            }
            StreamEvent::Live { .. } => {
                self.bars.clear();
                self.carry.reset_books();
                vec![SessionEvent::Live]
            }
            StreamEvent::Down { .. } => {
                self.bars.clear();
                self.carry.reset_books();
                vec![SessionEvent::Blocked(BlockReason::Disconnected)]
            }
            StreamEvent::Halted => {
                self.bars.clear();
                self.carry.reset_books();
                vec![SessionEvent::Blocked(BlockReason::AuthBlocked)]
            }
            _ => Vec::new(),
        }
    }
}

pub struct StreamSession<S: MarketStream> {
    stream: S,
    wants: BarWants,
}

impl<S: MarketStream> StreamSession<S> {
    pub fn new(stream: S, wants: BarWants) -> StreamSession<S> {
        StreamSession { stream, wants }
    }
}

impl<S: MarketStream> KeySession for StreamSession<S> {
    fn set_desired(&mut self, desired: BTreeSet<DemandKey>) {
        self.wants.replace(&desired);
        self.stream.set_desired(desired_feeds(&desired));
    }
}

pub fn forward(name: KeyName, mut stream_events: mpsc::Receiver<StreamEvent>, events: mpsc::Sender<(KeyName, SessionEvent)>, wants: BarWants, listing: NxtListing) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut normalizer = Normalizer::new(wants, listing);
        while let Some(event) = stream_events.recv().await {
            for normalized in normalizer.push(event) {
                if events.send((name.clone(), normalized)).await.is_err() {
                    return;
                }
            }
        }
        let _ = events.send((name, SessionEvent::Blocked(BlockReason::Disconnected))).await;
    })
}
