use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{
    AfterHoursState, BookLevel, BookState, BrokerRow, BrokersState, ExpectedFill, FeedChannel, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, MinuteBar,
    MinuteBars, PrintVenue, ProgramRow, TradePrint, TradeSide, is_supported_stream,
};
use contract::ingest::{DemandKey, MarketData};
use domain::{KstTime, Period, Price, Symbol, TimeOfDay, Venue, Volume};
use server::market_source::stream::{self, BookSnapshot, Exchange, StreamEvent};
use server::market_source::vi::ViAlert;

use crate::engine::{BlockReason, SessionEvent};
use crate::expected::{ExpectedCarry, NxtListing};

fn feed_venue(venue: Venue) -> FeedVenue {
    match venue {
        Venue::Combined => FeedVenue::Combined,
        Venue::Krx => FeedVenue::Krx,
        Venue::Nxt => FeedVenue::Nxt,
    }
}

pub fn serves(broker: Broker, key: &DemandKey) -> bool {
    if !is_supported_stream(key.channel, key.venue, &key.symbol) {
        return false;
    }
    match key.channel {
        FeedChannel::Book => true,
        FeedChannel::Trades | FeedChannel::Bars => key.venue == FeedVenue::Combined || broker == Broker::Kiwoom,
        FeedChannel::Index | FeedChannel::Program | FeedChannel::Brokers | FeedChannel::AfterHours | FeedChannel::Vi => broker == Broker::Kiwoom,
        FeedChannel::Quote | FeedChannel::Whales => false,
    }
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

fn clamped_i32(value: i64) -> i32 {
    i32::try_from(value).unwrap_or(if value < 0 { i32::MIN } else { i32::MAX })
}

fn code(symbol: Symbol) -> Option<SymbolCode> {
    SymbolCode::parse(&symbol.as_wire()).ok()
}

fn levels(levels: &[Option<stream::BookLevel>]) -> Vec<BookLevel> {
    levels.iter().flatten().map(|level| BookLevel { price: won(level.price), quantity: level.qty.0 }).collect()
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn broker_rows(entries: &[stream::BrokerEntry]) -> Vec<BrokerRow> {
    entries
        .iter()
        .take(MAX_BROKER_ROWS)
        .map(|entry| BrokerRow {
            code: entry.member_code.chars().filter(char::is_ascii).take(MAX_BROKER_CODE_BYTES).collect(),
            name: truncate_utf8(&entry.member_name, MAX_BROKER_NAME_BYTES),
            cumulative_qty: entry.cumulative_qty.0,
            change_qty: entry.change_qty,
        })
        .collect()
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

    pub fn vi_snapshot(&mut self, now: KstTime) -> MarketData {
        self.carry.vi_snapshot(now)
    }

    pub fn settle(&mut self, now: KstTime) -> Option<MarketData> {
        self.carry.settle(now)
    }

    pub fn on_vi_history(&mut self, alerts: &[ViAlert], now: KstTime) -> MarketData {
        self.carry.on_vi_history(alerts, now)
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
        if data_time(&event).is_some_and(|at| self.carry.is_stale_day(at)) {
            return Vec::new();
        }
        let settled = settle_time(&event).and_then(|at| self.carry.settle(at));
        let mut out = Vec::new();
        if !matches!(event, StreamEvent::Live { .. })
            && let Some(vi) = settled.clone()
        {
            out.push(SessionEvent::Data(vi));
        }
        match event {
            StreamEvent::Tick { tick, received_at } => {
                let Some(symbol) = code(tick.symbol) else { return out };
                if matches!(tick.symbol, Symbol::Index(_)) {
                    let state = IndexState {
                        at_ms: at_ms(received_at, tick.hhmmss),
                        level_centi: u32::try_from(tick.price.centi()).unwrap_or(u32::MAX),
                        change_centi: tick.day.map(|day| clamped_i32(day.change_centi)),
                        cumulative_volume: tick.day.map_or(0, |day| day.cumulative.0),
                    };
                    out.push(SessionEvent::Data(MarketData::Index { symbol, state }));
                    return out;
                }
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
                if let Some(data) = book_data(&resolved, received_at) {
                    out.push(SessionEvent::Data(data));
                }
                out
            }
            StreamEvent::Expected { quote, received_at } => {
                let books = self.carry.on_expected(&quote, received_at);
                out.extend(books.iter().filter_map(|(book, at)| book_data(book, *at)).map(SessionEvent::Data));
                out
            }
            StreamEvent::Program { row, received_at } => {
                if matches!(row.symbol, Symbol::Stock(_))
                    && let Some(symbol) = code(row.symbol)
                {
                    let row = ProgramRow {
                        at_ms: at_ms(received_at, row.hhmmss),
                        price: row.price.map(won),
                        sell_qty: row.sell_qty.0,
                        sell_amount_mw: row.sell_amount_million_won,
                        buy_qty: row.buy_qty.0,
                        buy_amount_mw: row.buy_amount_million_won,
                        net_qty: row.net_buy_qty,
                        net_qty_change: row.net_buy_qty_change,
                        net_amount_mw: row.net_buy_amount_million_won,
                        net_amount_change_mw: row.net_buy_amount_change_million_won,
                    };
                    out.push(SessionEvent::Data(MarketData::Program { symbol, rows: vec![row] }));
                }
                out
            }
            StreamEvent::Broker { snapshot, received_at } => {
                if matches!(snapshot.symbol, Symbol::Stock(_))
                    && let Some(symbol) = code(snapshot.symbol)
                {
                    let state = BrokersState {
                        at_ms: received_at.unix().saturating_mul(1000),
                        sells: broker_rows(&snapshot.sells),
                        buys: broker_rows(&snapshot.buys),
                        foreign_net: snapshot.foreign_est_net_qty,
                        foreign_change: snapshot.foreign_est_net_change,
                    };
                    out.push(SessionEvent::Data(MarketData::Brokers { symbol, state }));
                }
                out
            }
            StreamEvent::AfterHours { totals, received_at } => {
                if matches!(totals.symbol, Symbol::Stock(_))
                    && let Some(symbol) = code(totals.symbol)
                {
                    let state = AfterHoursState {
                        at_ms: at_ms(received_at, totals.hhmmss),
                        total_ask: totals.total_ask_qty.0,
                        total_bid: totals.total_bid_qty.0,
                    };
                    out.push(SessionEvent::Data(MarketData::AfterHours { symbol, state }));
                }
                out
            }
            StreamEvent::Vi { signal, received_at } => {
                if let Some(vi) = self.carry.on_vi(&signal, received_at) {
                    out.push(SessionEvent::Data(vi));
                }
                out
            }
            StreamEvent::Live { .. } => {
                self.bars.clear();
                self.carry.reset_books();
                out.push(SessionEvent::Live);
                if let Some(vi) = settled {
                    out.push(SessionEvent::Data(vi));
                }
                out
            }
            StreamEvent::Down { .. } => {
                self.bars.clear();
                self.carry.reset_books();
                out.push(SessionEvent::Blocked(BlockReason::Disconnected));
                out
            }
            StreamEvent::Halted => {
                self.bars.clear();
                self.carry.reset_books();
                out.push(SessionEvent::Blocked(BlockReason::AuthBlocked));
                out
            }
            StreamEvent::SourceSwitched | StreamEvent::SeatsChanged | StreamEvent::Idle => out,
        }
    }
}

fn data_time(event: &StreamEvent) -> Option<KstTime> {
    match event {
        StreamEvent::Tick { received_at, .. }
        | StreamEvent::Expected { received_at, .. }
        | StreamEvent::Book { received_at, .. }
        | StreamEvent::Program { received_at, .. }
        | StreamEvent::Broker { received_at, .. }
        | StreamEvent::AfterHours { received_at, .. }
        | StreamEvent::Vi { received_at, .. } => Some(*received_at),
        StreamEvent::Live { .. } | StreamEvent::Down { .. } | StreamEvent::SourceSwitched | StreamEvent::SeatsChanged | StreamEvent::Idle | StreamEvent::Halted => None,
    }
}

fn settle_time(event: &StreamEvent) -> Option<KstTime> {
    data_time(event).or(match event {
        StreamEvent::Live { since } => Some(*since),
        _ => None,
    })
}
