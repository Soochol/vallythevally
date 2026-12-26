use contract::SymbolCode;
use contract::feed::{
    AfterHoursState, BookLevel as FeedBookLevel, BookRange as FeedBookRange, BookState, BrokerRow, BrokersState, ExpectedFill, ExpectedState, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, PrintVenue, ProgramRow, QuoteState, TradePrint,
    TradeSide as FeedTradeSide, ViDirection as FeedViDirection, ViMarket as FeedViMarket, ViRow,
};
use contract::ingest::MarketData;
use domain::{IndexCode, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};

use super::{AfterHoursTotals, BookFrame, BookLevel, BookSnapshot, BrokerEntry, BrokerSnapshot, Exchange, RealItem, RealProgramTrade, RealTick, TradeSide, ViAlert, ViDirection, ViMarket};

fn at_ms(received_at: KstTime, hhmmss: TimeOfDay) -> i64 {
    KstTime::from_kst_civil(received_at.kst_date(), hhmmss).unix().saturating_mul(1000)
}

fn won(price: Price) -> u32 {
    u32::try_from(price.centi() / 100).unwrap_or(u32::MAX)
}

fn shares(volume: Volume) -> u32 {
    u32::try_from(volume.0).unwrap_or(u32::MAX)
}

fn symbol_code(symbol: Symbol) -> Option<SymbolCode> {
    SymbolCode::parse(&symbol.as_wire()).ok()
}

fn feed_levels(levels: &[Option<BookLevel>]) -> Vec<FeedBookLevel> {
    levels.iter().flatten().map(|level| FeedBookLevel { price: won(level.price), quantity: level.qty.0 }).collect()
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

fn broker_rows(entries: &[BrokerEntry]) -> Vec<BrokerRow> {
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

fn trade_centi(value: Option<u64>) -> Option<u32> {
    value.map(|centi| u32::try_from(centi).unwrap_or(u32::MAX))
}

fn trade_data(tick: &RealTick, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = tick.symbol else { return None };
    let side = match tick.side {
        Some(TradeSide::Buy) => FeedTradeSide::Buy,
        Some(TradeSide::Sell) => FeedTradeSide::Sell,
        None => FeedTradeSide::Unknown,
    };
    let print_venue = match tick.exchange {
        Some(Exchange::Krx) => PrintVenue::Krx,
        Some(Exchange::Nxt) => PrintVenue::Nxt,
        None => PrintVenue::Unknown,
    };
    let print = TradePrint {
        at_ms: at_ms(received_at, tick.hhmmss),
        price: won(tick.price),
        quantity: shares(tick.qty),
        side,
        venue: print_venue,
        strength_centi: trade_centi(tick.strength_centi),
        same_time_ratio_centi: trade_centi(tick.same_time_ratio_centi),
    };
    Some(MarketData::Trades { symbol: symbol_code(tick.symbol)?, venue: FeedVenue::Combined, prints: vec![print] })
}

fn index_data(index: IndexCode, hhmmss: TimeOfDay, price: Price, cumulative: u64, change_centi: Option<i64>, received_at: KstTime) -> Option<MarketData> {
    let state = IndexState {
        at_ms: at_ms(received_at, hhmmss),
        level_centi: u32::try_from(price.centi()).unwrap_or(u32::MAX),
        change_centi: change_centi.map(|change| i32::try_from(change).unwrap_or(if change < 0 { i32::MIN } else { i32::MAX })),
        cumulative_volume: cumulative,
    };
    Some(MarketData::Index { symbol: symbol_code(Symbol::Index(index))?, state })
}

fn after_hours_data(totals: &AfterHoursTotals, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = totals.symbol else { return None };
    let state = AfterHoursState { at_ms: at_ms(received_at, totals.hhmmss), total_ask: totals.total_ask_qty.0, total_bid: totals.total_bid_qty.0 };
    Some(MarketData::AfterHours { symbol: symbol_code(totals.symbol)?, state })
}

fn vi_data(alert: &ViAlert, received_at: KstTime) -> MarketData {
    let row = ViRow {
        code: alert.code.as_str().to_owned(),
        market: match alert.market {
            ViMarket::Krx => FeedViMarket::Krx,
            ViMarket::Nxt => FeedViMarket::Nxt,
        },
        active: alert.released.is_none(),
        direction: alert.direction.map(|direction| match direction {
            ViDirection::Up => FeedViDirection::Up,
            ViDirection::Down => FeedViDirection::Down,
        }),
        trigger_price: alert.trigger_price.map(won),
        base: alert.static_base.map(won),
        triggered_at_ms: Some(at_ms(received_at, alert.triggered)),
        released_at_ms: alert.released.map(|released| at_ms(received_at, released)),
    };
    MarketData::Vi { reset: false, rows: vec![row] }
}

fn feed_venue(venue: Venue) -> FeedVenue {
    match venue {
        Venue::Combined => FeedVenue::Combined,
        Venue::Krx => FeedVenue::Krx,
        Venue::Nxt => FeedVenue::Nxt,
    }
}

pub fn book_data(book: &BookSnapshot, received_at: KstTime) -> Option<MarketData> {
    let state = BookState {
        at_ms: at_ms(received_at, book.hhmmss),
        asks: feed_levels(&book.asks),
        bids: feed_levels(&book.bids),
        total_ask_quantity: book.total_ask_qty.0,
        total_bid_quantity: book.total_bid_qty.0,
        expected: book.expected.map(|expected| ExpectedFill { price: won(expected.price), quantity: expected.qty.0 }),
        extracted_range: book.extracted_range.map(|range| FeedBookRange {
            max_ask: range.max_ask.map(won),
            min_bid: range.min_bid.map(won),
        }),
    };
    Some(MarketData::Book { symbol: symbol_code(book.symbol)?, venue: feed_venue(book.venue), state })
}

pub fn book_expected_data(frame: &BookFrame, received_at: KstTime) -> Option<MarketData> {
    let book = &frame.registered;
    if book.venue != Venue::Combined {
        return None;
    }
    let expected = book.expected?;
    let state = ExpectedState { at_ms: at_ms(received_at, book.hhmmss), price: won(expected.price), previous_close: frame.expected_previous_close.map_or(0, won) };
    Some(MarketData::Expected { symbol: symbol_code(book.symbol)?, state })
}

fn program_data(trade: &RealProgramTrade, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = trade.symbol else { return None };
    let row = ProgramRow {
        at_ms: at_ms(received_at, trade.hhmmss),
        price: trade.price.map(won),
        sell_qty: trade.sell_qty.0,
        sell_amount_mw: trade.sell_amount_million_won,
        buy_qty: trade.buy_qty.0,
        buy_amount_mw: trade.buy_amount_million_won,
        net_qty: trade.net_buy_qty,
        net_qty_change: trade.net_buy_qty_change,
        net_amount_mw: trade.net_buy_amount_million_won,
        net_amount_change_mw: trade.net_buy_amount_change_million_won,
    };
    Some(MarketData::Program { symbol: symbol_code(trade.symbol)?, rows: vec![row] })
}

fn brokers_data(snapshot: &BrokerSnapshot, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = snapshot.symbol else { return None };
    let state = BrokersState {
        at_ms: received_at.unix().saturating_mul(1000),
        sells: broker_rows(&snapshot.sells),
        buys: broker_rows(&snapshot.buys),
        foreign_net: snapshot.foreign_est_net_qty,
        foreign_change: snapshot.foreign_est_net_change,
    };
    Some(MarketData::Brokers { symbol: symbol_code(snapshot.symbol)?, state })
}

pub fn quote_data(tick: &RealTick, received_at: KstTime) -> Vec<MarketData> {
    let Symbol::Stock(_) = tick.symbol else { return Vec::new() };
    let Some(day) = tick.day else { return Vec::new() };
    let Some(base_centi) = i64::try_from(tick.price.centi()).ok().and_then(|price| price.checked_sub(day.change_centi)) else {
        return Vec::new();
    };
    if base_centi <= 0 {
        return Vec::new();
    }
    let Some(symbol) = symbol_code(tick.symbol) else { return Vec::new() };
    let at_ms = at_ms(received_at, tick.hhmmss);
    let price = won(tick.price);
    let previous_close = u32::try_from(base_centi / 100).unwrap_or(u32::MAX);
    let combined_state = QuoteState {
        at_ms,
        price,
        previous_close,
        open: day.open.map_or(0, won),
        high: day.high.map_or(0, won),
        low: day.low.map_or(0, won),
        volume: day.cumulative.0,
        traded_won: day.traded_million_won.unwrap_or(0).saturating_mul(1_000_000),
    };
    let exchange_venue = match tick.exchange {
        Some(Exchange::Krx) => Some(FeedVenue::Krx),
        Some(Exchange::Nxt) => Some(FeedVenue::Nxt),
        None => None,
    };
    let mut out = Vec::with_capacity(1 + usize::from(exchange_venue.is_some()));
    out.push(MarketData::Quote { symbol: symbol.clone(), venue: FeedVenue::Combined, state: combined_state });
    if let Some(venue) = exchange_venue {
        let state = QuoteState { at_ms, price, previous_close, open: 0, high: 0, low: 0, volume: 0, traded_won: 0 };
        out.push(MarketData::Quote { symbol, venue, state });
    }
    out
}

pub fn to_market_data(item: &RealItem, received_at: KstTime) -> Vec<MarketData> {
    let data = match item {
        RealItem::Trade(tick) => trade_data(tick, received_at),
        RealItem::Book(frame) => return frame.books().filter_map(|book| book_data(book, received_at)).collect(),
        RealItem::Program(row) => program_data(row, received_at),
        RealItem::Broker(snapshot) => brokers_data(snapshot, received_at),
        RealItem::AfterHours(totals) => after_hours_data(totals, received_at),
        RealItem::Index { index, hhmmss, price, cumulative, change_centi } => index_data(*index, *hhmmss, *price, *cumulative, *change_centi, received_at),
        RealItem::Vi(alert) => Some(vi_data(alert, received_at)),
        _ => None,
    };
    data.into_iter().collect()
}
