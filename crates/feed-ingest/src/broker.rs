use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use contract::{Broker, SymbolCode};
use contract::feed::{
    AfterHoursState, BookLevel, BookState, BrokerRow, BrokersState, ExpectedFill, FeedChannel, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, MinuteBar,
    MinuteBars, PrintVenue, ProgramRow, TradePrint, TradeSide, VI_STREAM_SYMBOL,
};
use contract::ingest::{DemandKey, MarketData};
use domain::{KstTime, Period, Price, Symbol, TimeOfDay, Venue, Volume};
use server::market_source::stream::{self, BookSnapshot, DesiredFeeds, Exchange, MarketStream, StreamEvent, StreamKind};
use server::market_source::vi::ViAlert;
use tokio::sync::{Notify, mpsc};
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
    match key.channel {
        FeedChannel::Vi => broker == Broker::Kiwoom && key.venue == FeedVenue::Combined && key.symbol.as_str() == VI_STREAM_SYMBOL,
        FeedChannel::Index => broker == Broker::Kiwoom && key.venue == FeedVenue::Combined && matches!(Symbol::parse(key.symbol.as_str()), Ok(Symbol::Index(_))),
        FeedChannel::Program | FeedChannel::Brokers | FeedChannel::AfterHours => {
            broker == Broker::Kiwoom && key.venue == FeedVenue::Combined && matches!(Symbol::parse(key.symbol.as_str()), Ok(Symbol::Stock(_)))
        }
        FeedChannel::Book => matches!(Symbol::parse(key.symbol.as_str()), Ok(Symbol::Stock(_))),
        FeedChannel::Trades | FeedChannel::Bars => {
            matches!(Symbol::parse(key.symbol.as_str()), Ok(Symbol::Stock(_))) && (key.venue == FeedVenue::Combined || broker == Broker::Kiwoom)
        }
        FeedChannel::Quote => false,
    }
}

pub fn desired_feeds(desired: &BTreeSet<DemandKey>) -> DesiredFeeds {
    let mut feeds = DesiredFeeds::new();
    for key in desired {
        let Ok(symbol) = Symbol::parse(key.symbol.as_str()) else { continue };
        let kind = match key.channel {
            FeedChannel::Book => StreamKind::Book(domain_venue(key.venue)),
            FeedChannel::Trades | FeedChannel::Bars => StreamKind::Trades,
            FeedChannel::Index => StreamKind::Index,
            FeedChannel::Program => StreamKind::Program,
            FeedChannel::Brokers => StreamKind::Brokers,
            FeedChannel::AfterHours => StreamKind::AfterHours,
            FeedChannel::Quote | FeedChannel::Vi => continue,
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

#[derive(Debug, Default)]
struct ViOwnership {
    owned: bool,
    snapshot_needed: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ViWants {
    state: Arc<Mutex<ViOwnership>>,
    notify: Arc<Notify>,
}

impl ViWants {
    pub fn replace(&self, desired: &BTreeSet<DemandKey>) {
        let now_owned = desired.contains(&DemandKey::vi());
        let newly_owned = {
            let mut state = self.state.lock().expect("VI 수요 잠금");
            let newly_owned = now_owned && !state.owned;
            state.owned = now_owned;
            if newly_owned {
                state.snapshot_needed = true;
            }
            newly_owned
        };
        if newly_owned {
            self.notify.notify_one();
        }
    }

    fn take_snapshot_request(&self) -> bool {
        let mut state = self.state.lock().expect("VI 수요 잠금");
        std::mem::take(&mut state.snapshot_needed)
    }

    async fn notified(&self) {
        self.notify.notified().await;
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

    pub fn vi_snapshot(&self) -> MarketData {
        self.carry.vi_snapshot()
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
        match event {
            StreamEvent::Tick { tick, received_at } => {
                let mut out = Vec::new();
                let Some(symbol) = code(tick.symbol) else {
                    if let Some(vi) = self.carry.settle(received_at) {
                        out.push(SessionEvent::Data(vi));
                    }
                    return out;
                };
                if matches!(tick.symbol, Symbol::Index(_)) {
                    if let Some(vi) = self.carry.settle(received_at) {
                        out.push(SessionEvent::Data(vi));
                    }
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
                if let Symbol::Stock(stock) = tick.symbol
                    && let Some(vi) = self.carry.on_tick(stock, tick.exchange, tick.hhmmss, received_at)
                {
                    out.push(SessionEvent::Data(vi));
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
                let (resolved, vi) = self.carry.on_book(&book, received_at);
                let mut out: Vec<SessionEvent> = vi.map(SessionEvent::Data).into_iter().collect();
                if let Some(data) = book_data(&resolved, received_at) {
                    out.push(SessionEvent::Data(data));
                }
                out
            }
            StreamEvent::Expected { quote, received_at } => {
                let (books, vi) = self.carry.on_expected(&quote, received_at);
                let mut out: Vec<SessionEvent> = vi.map(SessionEvent::Data).into_iter().collect();
                out.extend(books.iter().filter_map(|(book, at)| book_data(book, *at)).map(SessionEvent::Data));
                out
            }
            StreamEvent::Program { row, received_at } => {
                let mut out: Vec<SessionEvent> = self.carry.settle(received_at).map(SessionEvent::Data).into_iter().collect();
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
                let mut out: Vec<SessionEvent> = self.carry.settle(received_at).map(SessionEvent::Data).into_iter().collect();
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
                let mut out: Vec<SessionEvent> = self.carry.settle(received_at).map(SessionEvent::Data).into_iter().collect();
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
            StreamEvent::Vi { signal, received_at } => self.carry.on_vi(&signal, received_at).into_iter().map(SessionEvent::Data).collect(),
            StreamEvent::Live { since } => {
                self.bars.clear();
                self.carry.reset_books();
                let mut out = vec![SessionEvent::Live];
                if let Some(vi) = self.carry.settle(since) {
                    out.push(SessionEvent::Data(vi));
                }
                out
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
            StreamEvent::SourceSwitched | StreamEvent::SeatsChanged | StreamEvent::Idle => Vec::new(),
        }
    }
}

pub struct StreamSession<S: MarketStream> {
    stream: Arc<S>,
    wants: BarWants,
    vi_wants: ViWants,
}

impl<S: MarketStream> StreamSession<S> {
    pub fn new(stream: Arc<S>, wants: BarWants, vi_wants: ViWants) -> StreamSession<S> {
        StreamSession { stream, wants, vi_wants }
    }
}

impl<S: MarketStream> KeySession for StreamSession<S> {
    fn set_desired(&mut self, desired: BTreeSet<DemandKey>) {
        self.wants.replace(&desired);
        self.vi_wants.replace(&desired);
        self.stream.set_desired(desired_feeds(&desired));
    }
}

fn event_time(event: &StreamEvent) -> Option<KstTime> {
    match event {
        StreamEvent::Tick { received_at, .. }
        | StreamEvent::Expected { received_at, .. }
        | StreamEvent::Book { received_at, .. }
        | StreamEvent::Program { received_at, .. }
        | StreamEvent::Broker { received_at, .. }
        | StreamEvent::AfterHours { received_at, .. }
        | StreamEvent::Vi { received_at, .. } => Some(*received_at),
        StreamEvent::Live { since } => Some(*since),
        StreamEvent::Down { at } => Some(*at),
        StreamEvent::SourceSwitched | StreamEvent::SeatsChanged | StreamEvent::Idle | StreamEvent::Halted => None,
    }
}

pub fn forward<S: MarketStream>(
    name: KeyName,
    stream: Arc<S>,
    mut stream_events: mpsc::Receiver<StreamEvent>,
    events: mpsc::Sender<(KeyName, SessionEvent)>,
    wants: BarWants,
    vi_wants: ViWants,
    listing: NxtListing,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut normalizer = Normalizer::new(wants, listing);
        let (vi_tx, mut vi_rx) = mpsc::channel::<(Vec<ViAlert>, KstTime)>(4);
        let mut last_at: Option<KstTime> = None;
        loop {
            if vi_wants.take_snapshot_request()
                && events.send((name.clone(), SessionEvent::Data(normalizer.vi_snapshot()))).await.is_err()
            {
                return;
            }
            tokio::select! {
                event = stream_events.recv() => {
                    let Some(event) = event else { break };
                    if let Some(at) = event_time(&event) {
                        last_at = Some(last_at.map_or(at, |seen| seen.max(at)));
                    }
                    let live_since = match &event {
                        StreamEvent::Live { since } => Some(*since),
                        _ => None,
                    };
                    for normalized in normalizer.push(event) {
                        if events.send((name.clone(), normalized)).await.is_err() {
                            return;
                        }
                    }
                    if let Some(since) = live_since
                        && let Some(history) = stream.vi_history()
                    {
                        let vi_tx = vi_tx.clone();
                        tokio::spawn(async move {
                            if let Some(alerts) = history.await {
                                let _ = vi_tx.send((alerts, since)).await;
                            }
                        });
                    }
                }
                Some((alerts, since)) = vi_rx.recv() => {
                    if last_at.is_some_and(|seen| seen.kst_date() != since.kst_date()) {
                        continue;
                    }
                    let now = last_at.map_or(since, |seen| seen.max(since));
                    let snapshot = normalizer.on_vi_history(&alerts, now);
                    if events.send((name.clone(), SessionEvent::Data(snapshot))).await.is_err() {
                        return;
                    }
                }
                () = vi_wants.notified() => {}
            }
        }
        let _ = events.send((name, SessionEvent::Blocked(BlockReason::Disconnected))).await;
    })
}
