use std::collections::{BTreeSet, HashMap};

use contract::{Broker, SymbolCode};
use contract::feed::{BookLevel, BookState, ExpectedFill, FeedChannel, FeedVenue, MINUTE_MS, MinuteBar, MinuteBars, PrintVenue, TradePrint, TradeSide};
use contract::ingest::{DemandKey, MarketData};
use domain::{KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use server::market_source::stream::{self, DesiredFeeds, Exchange, MarketStream, StreamEvent, StreamKind};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::engine::{BlockReason, KeySession, SessionEvent};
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
        (Ok(Symbol::Stock(_)), FeedChannel::Quote) | (Ok(Symbol::Index(_)), _) | (Err(_), _) => false,
    }
}

pub fn desired_feeds(desired: &BTreeSet<DemandKey>) -> DesiredFeeds {
    let mut feeds = DesiredFeeds::new();
    for key in desired {
        let Ok(symbol) = Symbol::parse(key.symbol.as_str()) else { continue };
        let kind = match key.channel {
            FeedChannel::Book => StreamKind::Book(domain_venue(key.venue)),
            FeedChannel::Trades | FeedChannel::Bars => StreamKind::base(symbol),
            FeedChannel::Quote => continue,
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

#[derive(Debug, Clone, Copy)]
struct BarCursor {
    covered_from_ms: i64,
    bar: MinuteBar,
}

#[derive(Debug, Default)]
pub struct Normalizer {
    bars: HashMap<(SymbolCode, FeedVenue), BarCursor>,
}

impl Normalizer {
    fn bar(&mut self, symbol: &SymbolCode, venue: FeedVenue, print: TradePrint) -> Option<MarketData> {
        let start_ms = print.at_ms - print.at_ms.rem_euclid(MINUTE_MS);
        let fresh = MinuteBar { start_ms, open: print.price, high: print.price, low: print.price, close: print.price, volume: u64::from(print.quantity) };
        let cursor = match self.bars.entry((symbol.clone(), venue)) {
            std::collections::hash_map::Entry::Vacant(slot) => slot.insert(BarCursor { covered_from_ms: print.at_ms, bar: fresh }),
            std::collections::hash_map::Entry::Occupied(slot) => {
                let cursor = slot.into_mut();
                if start_ms < cursor.bar.start_ms {
                    return None;
                }
                if start_ms > cursor.bar.start_ms {
                    cursor.bar = fresh;
                } else {
                    let bar = &mut cursor.bar;
                    bar.high = bar.high.max(print.price);
                    bar.low = bar.low.min(print.price);
                    bar.close = print.price;
                    bar.volume = bar.volume.saturating_add(u64::from(print.quantity));
                }
                cursor
            }
        };
        Some(MarketData::Bars { symbol: symbol.clone(), venue, bars: MinuteBars { covered_from_ms: cursor.covered_from_ms, bars: vec![cursor.bar] } })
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
                let mut out = Vec::new();
                for venue in std::iter::once(FeedVenue::Combined).chain(exchange) {
                    out.push(SessionEvent::Data(MarketData::Trades { symbol: symbol.clone(), venue, prints: vec![print] }));
                    if let Some(bars) = self.bar(&symbol, venue, print) {
                        out.push(SessionEvent::Data(bars));
                    }
                }
                out
            }
            StreamEvent::Book { book, received_at } => {
                let Some(symbol) = code(book.symbol) else { return Vec::new() };
                let state = BookState {
                    at_ms: at_ms(received_at, book.hhmmss),
                    asks: levels(&book.asks),
                    bids: levels(&book.bids),
                    total_ask_quantity: book.total_ask_qty.0,
                    total_bid_quantity: book.total_bid_qty.0,
                    expected: book.expected.map(|expected| ExpectedFill { price: won(expected.price), quantity: expected.qty.0 }),
                };
                vec![SessionEvent::Data(MarketData::Book { symbol, venue: feed_venue(book.venue), state })]
            }
            StreamEvent::Live { .. } => {
                self.bars.clear();
                vec![SessionEvent::Live]
            }
            StreamEvent::Down { .. } => {
                self.bars.clear();
                vec![SessionEvent::Blocked(BlockReason::Disconnected)]
            }
            StreamEvent::Halted => {
                self.bars.clear();
                vec![SessionEvent::Blocked(BlockReason::AuthBlocked)]
            }
            _ => Vec::new(),
        }
    }
}

pub struct StreamSession<S: MarketStream>(pub S);

impl<S: MarketStream> KeySession for StreamSession<S> {
    fn set_desired(&mut self, desired: BTreeSet<DemandKey>) {
        self.0.set_desired(desired_feeds(&desired));
    }
}

pub fn forward(name: KeyName, mut stream_events: mpsc::Receiver<StreamEvent>, events: mpsc::Sender<(KeyName, SessionEvent)>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut normalizer = Normalizer::default();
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
