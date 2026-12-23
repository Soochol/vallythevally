use crate::wire::{DecodeError, EncodeError, Reader, Writer};

use super::{
    AFTER_HOURS_BODY_BYTES, AfterHoursState, BOOK_LEVEL_BYTES, BOOK_RANGE_FRAME_VERSION, BROKER_TRAILER_BYTES, BookLevel, BookRange, BookState, BrokerRow, BrokersState, EXPECTED_FILL_BYTES, EXPECTED_PRICE_BODY_BYTES, ExpectedFill, ExpectedState,
    FEED_FRAME_VERSION, FEED_HEADER_BYTES, FeedBody, FeedChannel, FeedFrame, FeedHeader, FeedVenue, FrameKind, INDEX_BODY_BYTES, IndexState, MAX_BOOK_LEVELS, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES,
    MAX_BROKER_ROWS, MAX_MINUTE_BARS, MAX_PROGRAM_ROWS_PER_FRAME, MAX_TRADES_PER_FRAME, MAX_VI_ROWS_PER_FRAME, MAX_WHALE_EVENTS_PER_FRAME, MAX_WHALE_SUMMARIES_PER_FRAME, MAX_WHALE_TIERS, MINUTE_BAR_BYTES,
    MinuteBar, MinuteBars, PROGRAM_ROW_BYTES, PrintVenue, ProgramRow, QUOTE_BODY_BYTES, QuoteState, Sequence, StreamKey, SymbolId, TRADE_PRINT_BYTES, TradePrint, TradeSide, VI_CODE_BYTES,
    VI_ROW_BYTES, ViDirection, ViFrame, ViMarket, ViRow, WHALE_CODE_BYTES, WHALE_FRAME_VERSION, WHALE_ROW_BYTES, WHALE_SUMMARY_ROW_BYTES, WHALE_TIER_BYTES, WhaleFrame, WhaleRow, WhaleSide, WhaleSummaryRow, WhaleTierRow,
};

const LEGACY_FEED_FRAME_VERSION: u8 = 2;
const LEGACY_TRADE_PRINT_BYTES: usize = 18;
const LEGACY_WHALE_SUMMARY_ROW_BYTES: usize = 58;
const TRADE_FLAG_STRENGTH: u8 = 1 << 0;
const TRADE_FLAG_SAME_TIME_RATIO: u8 = 1 << 1;
const TRADE_FLAGS_MASK: u8 = 0x03;

const VI_FLAG_TRIGGER_PRICE: u8 = 1 << 0;
const VI_FLAG_BASE: u8 = 1 << 1;
const VI_FLAG_TRIGGERED_AT_MS: u8 = 1 << 2;
const VI_FLAG_RELEASED_AT_MS: u8 = 1 << 3;
const VI_FLAGS_MASK: u8 = 0x0f;

const BOOK_RANGE_FLAG_MAX_ASK: u8 = 1 << 0;
const BOOK_RANGE_FLAG_MIN_BID: u8 = 1 << 1;
const BOOK_RANGE_FLAGS_MASK: u8 = 0x03;

fn book_range_flags(book: &BookState) -> u8 {
    match book.extracted_range {
        Some(range) => (u8::from(range.max_ask.is_some()) * BOOK_RANGE_FLAG_MAX_ASK) | (u8::from(range.min_bid.is_some()) * BOOK_RANGE_FLAG_MIN_BID),
        None => 0,
    }
}

fn read_bool(reader: &mut Reader<'_>, field: &'static str) -> Result<bool, DecodeError> {
    match reader.u8()? {
        0 => Ok(false),
        1 => Ok(true),
        value => Err(DecodeError::UnknownTag { field, value }),
    }
}

impl FeedHeader {
    pub fn decode(bytes: &[u8]) -> Result<FeedHeader, DecodeError> {
        let mut reader = Reader::new(bytes);
        let (header, _) = FeedHeader::read(&mut reader)?;
        Ok(header)
    }

    fn read(reader: &mut Reader<'_>) -> Result<(FeedHeader, u8), DecodeError> {
        let version = reader.u8()?;
        if version != FEED_FRAME_VERSION && version != LEGACY_FEED_FRAME_VERSION && version != WHALE_FRAME_VERSION && version != BOOK_RANGE_FRAME_VERSION {
            return Err(DecodeError::UnknownVersion(version));
        }
        let kind = FrameKind::from_wire(reader.u8()?)?;
        let channel = FeedChannel::from_wire(reader.u8()?)?;
        if version == WHALE_FRAME_VERSION && channel != FeedChannel::Whales {
            return Err(DecodeError::UnknownVersion(version));
        }
        if version == BOOK_RANGE_FRAME_VERSION && channel != FeedChannel::Book {
            return Err(DecodeError::UnknownVersion(version));
        }
        let venue = FeedVenue::from_wire(reader.u8()?)?;
        let symbol = SymbolId(reader.u32()?);
        let sequence = Sequence(reader.u64()?);
        Ok((FeedHeader { kind, key: StreamKey { channel, venue, symbol }, sequence }, version))
    }
}

impl FeedFrame {
    pub fn encoded_len(&self) -> usize {
        FEED_HEADER_BYTES
            + match &self.body {
                FeedBody::Trades(prints) => 2 + prints.len() * TRADE_PRINT_BYTES,
                FeedBody::Book(book) => {
                    let flags = book_range_flags(book);
                    let range_bytes = if flags == 0 {
                        0
                    } else {
                        1 + usize::from(flags & BOOK_RANGE_FLAG_MAX_ASK != 0) * 4 + usize::from(flags & BOOK_RANGE_FLAG_MIN_BID != 0) * 4
                    };
                    8 + 8 + 8 + 2 + (book.asks.len() + book.bids.len()) * BOOK_LEVEL_BYTES + EXPECTED_FILL_BYTES + range_bytes
                }
                FeedBody::Quote(_) => QUOTE_BODY_BYTES,
                FeedBody::Bars(bars) => 8 + 1 + bars.bars.len() * MINUTE_BAR_BYTES,
                FeedBody::Index(_) => INDEX_BODY_BYTES,
                FeedBody::Program(rows) => 2 + rows.len() * PROGRAM_ROW_BYTES,
                FeedBody::Brokers(brokers) => {
                    8 + 2
                        + brokers.sells.iter().chain(&brokers.buys).map(|row| 1 + row.code.len() + 1 + row.name.len() + 8 + 8).sum::<usize>()
                        + BROKER_TRAILER_BYTES
                }
                FeedBody::AfterHours(_) => AFTER_HOURS_BODY_BYTES,
                FeedBody::Expected(_) => EXPECTED_PRICE_BODY_BYTES,
                FeedBody::Vi(vi) => 1 + 2 + vi.rows.len() * VI_ROW_BYTES,
                FeedBody::Whales(whales) => 1 + 4 + 2 + whales.events.len() * WHALE_ROW_BYTES + 2 + whales.summaries.iter().map(|summary| WHALE_SUMMARY_ROW_BYTES + summary.tiers.len() * WHALE_TIER_BYTES).sum::<usize>(),
            }
    }

    pub fn encode(&self, out: &mut Vec<u8>) -> Result<(), EncodeError> {
        self.check_limits()?;
        out.reserve(self.encoded_len());
        let mut w = Writer(out);
        let version = match &self.body {
            FeedBody::Whales(_) => WHALE_FRAME_VERSION,
            FeedBody::Book(book) if book_range_flags(book) != 0 => BOOK_RANGE_FRAME_VERSION,
            _ => FEED_FRAME_VERSION,
        };
        w.u8(version);
        w.u8(self.kind.wire());
        w.u8(self.body.channel().wire());
        w.u8(self.venue.wire());
        w.u32(self.symbol.0);
        w.u64(self.sequence.0);
        match &self.body {
            FeedBody::Trades(prints) => {
                w.u16(prints.len() as u16);
                for print in prints {
                    let flags = u8::from(print.strength_centi.is_some()) | (u8::from(print.same_time_ratio_centi.is_some()) << 1);
                    w.i64(print.at_ms);
                    w.u32(print.price);
                    w.u32(print.quantity);
                    w.u8(print.side.wire());
                    w.u8(print.venue.wire());
                    w.u8(flags);
                    w.u32(print.strength_centi.unwrap_or(0));
                    w.u32(print.same_time_ratio_centi.unwrap_or(0));
                }
            }
            FeedBody::Book(book) => {
                w.i64(book.at_ms);
                w.u64(book.total_ask_quantity);
                w.u64(book.total_bid_quantity);
                w.u8(book.asks.len() as u8);
                w.u8(book.bids.len() as u8);
                for level in book.asks.iter().chain(&book.bids) {
                    w.u32(level.price);
                    w.u64(level.quantity);
                }
                let expected = book.expected.unwrap_or(ExpectedFill { price: 0, quantity: 0 });
                w.u8(u8::from(book.expected.is_some()));
                w.u32(expected.price);
                w.u64(expected.quantity);
                let range_flags = book_range_flags(book);
                if range_flags != 0 {
                    let range = book.extracted_range.expect("book range flags set");
                    w.u8(range_flags);
                    if let Some(max_ask) = range.max_ask {
                        w.u32(max_ask);
                    }
                    if let Some(min_bid) = range.min_bid {
                        w.u32(min_bid);
                    }
                }
            }
            FeedBody::Bars(bars) => {
                w.i64(bars.covered_from_ms);
                w.u8(bars.bars.len() as u8);
                for bar in &bars.bars {
                    w.i64(bar.start_ms);
                    w.u32(bar.open);
                    w.u32(bar.high);
                    w.u32(bar.low);
                    w.u32(bar.close);
                    w.u64(bar.volume);
                }
            }
            FeedBody::Quote(quote) => {
                w.i64(quote.at_ms);
                w.u32(quote.price);
                w.u32(quote.previous_close);
                w.u32(quote.open);
                w.u32(quote.high);
                w.u32(quote.low);
                w.u64(quote.volume);
                w.u64(quote.traded_won);
            }
            FeedBody::Index(index) => {
                w.i64(index.at_ms);
                w.u32(index.level_centi);
                w.u8(u8::from(index.change_centi.is_some()));
                w.i32(index.change_centi.unwrap_or(0));
                w.u64(index.cumulative_volume);
            }
            FeedBody::Program(rows) => {
                w.u16(rows.len() as u16);
                for row in rows {
                    w.i64(row.at_ms);
                    w.u8(u8::from(row.price.is_some()));
                    w.u32(row.price.unwrap_or(0));
                    w.u64(row.sell_qty);
                    w.u64(row.sell_amount_mw);
                    w.u64(row.buy_qty);
                    w.u64(row.buy_amount_mw);
                    w.i64(row.net_qty);
                    w.i64(row.net_qty_change);
                    w.i64(row.net_amount_mw);
                    w.i64(row.net_amount_change_mw);
                }
            }
            FeedBody::Brokers(brokers) => {
                w.i64(brokers.at_ms);
                w.u8(brokers.sells.len() as u8);
                w.u8(brokers.buys.len() as u8);
                for row in brokers.sells.iter().chain(&brokers.buys) {
                    w.u8(row.code.len() as u8);
                    w.bytes(row.code.as_bytes());
                    w.u8(row.name.len() as u8);
                    w.bytes(row.name.as_bytes());
                    w.u64(row.cumulative_qty);
                    w.i64(row.change_qty);
                }
                w.u8(u8::from(brokers.foreign_net.is_some()));
                w.i64(brokers.foreign_net.unwrap_or(0));
                w.u8(u8::from(brokers.foreign_change.is_some()));
                w.i64(brokers.foreign_change.unwrap_or(0));
            }
            FeedBody::AfterHours(after_hours) => {
                w.i64(after_hours.at_ms);
                w.u64(after_hours.total_ask);
                w.u64(after_hours.total_bid);
            }
            FeedBody::Expected(expected) => {
                w.i64(expected.at_ms);
                w.u32(expected.price);
                w.u32(expected.previous_close);
            }
            FeedBody::Vi(vi) => {
                w.u8(u8::from(vi.reset));
                w.u16(vi.rows.len() as u16);
                for row in &vi.rows {
                    let flags = u8::from(row.trigger_price.is_some())
                        | (u8::from(row.base.is_some()) << 1)
                        | (u8::from(row.triggered_at_ms.is_some()) << 2)
                        | (u8::from(row.released_at_ms.is_some()) << 3);
                    w.bytes(row.code.as_bytes());
                    w.u8(row.market.wire());
                    w.u8(u8::from(row.active));
                    w.u8(ViDirection::wire_option(row.direction));
                    w.u8(flags);
                    w.u32(row.trigger_price.unwrap_or(0));
                    w.u32(row.base.unwrap_or(0));
                    w.i64(row.triggered_at_ms.unwrap_or(0));
                    w.i64(row.released_at_ms.unwrap_or(0));
                }
            }
            FeedBody::Whales(whales) => {
                w.u8(u8::from(whales.reset));
                w.u32(whales.watched_count);
                w.u16(whales.events.len() as u16);
                for event in &whales.events {
                    w.u64(event.id);
                    w.i64(event.at);
                    w.bytes(event.code.as_bytes());
                    w.u8(event.side.wire());
                    w.u32(event.price);
                    w.u64(event.quantity);
                    w.i64(event.amount_won);
                }
                w.u16(whales.summaries.len() as u16);
                for summary in &whales.summaries {
                    w.bytes(summary.code.as_bytes());
                    w.u32(summary.buy_count);
                    w.u32(summary.sell_count);
                    w.i64(summary.buy_won);
                    w.i64(summary.sell_won);
                    w.i64(summary.max_buy_won);
                    w.i64(summary.max_sell_won);
                    w.u32(summary.last_price);
                    w.i64(summary.last_at);
                    w.u8(summary.tiers.len() as u8);
                    for tier in &summary.tiers {
                        w.u32(tier.min_won);
                        w.u32(tier.buy_count);
                        w.u32(tier.sell_count);
                        w.i64(tier.buy_won);
                        w.i64(tier.sell_won);
                        w.i64(tier.last_at);
                    }
                }
            }
        }
        Ok(())
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>, EncodeError> {
        let mut out = Vec::with_capacity(self.encoded_len());
        self.encode(&mut out)?;
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<FeedFrame, DecodeError> {
        let mut r = Reader::new(bytes);
        let (header, version) = FeedHeader::read(&mut r)?;
        let body = match header.key.channel {
            FeedChannel::Trades => {
                let count = usize::from(r.u16()?);
                if count > MAX_TRADES_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "trades", count, max: MAX_TRADES_PER_FRAME });
                }
                let print_bytes = if version == LEGACY_FEED_FRAME_VERSION { LEGACY_TRADE_PRINT_BYTES } else { TRADE_PRINT_BYTES };
                if r.remaining() < count * print_bytes {
                    return Err(DecodeError::Truncated);
                }
                let mut prints = Vec::with_capacity(count);
                for _ in 0..count {
                    let at_ms = r.i64()?;
                    let price = r.u32()?;
                    let quantity = r.u32()?;
                    let side = TradeSide::from_wire(r.u8()?)?;
                    let venue = PrintVenue::from_wire(r.u8()?)?;
                    let (strength_centi, same_time_ratio_centi) = if version == LEGACY_FEED_FRAME_VERSION {
                        (None, None)
                    } else {
                        let flags = r.u8()?;
                        if flags & !TRADE_FLAGS_MASK != 0 {
                            return Err(DecodeError::UnknownTag { field: "tradeFlags", value: flags });
                        }
                        let strength = r.u32()?;
                        let same_time_ratio = r.u32()?;
                        ((flags & TRADE_FLAG_STRENGTH != 0).then_some(strength), (flags & TRADE_FLAG_SAME_TIME_RATIO != 0).then_some(same_time_ratio))
                    };
                    prints.push(TradePrint { at_ms, price, quantity, side, venue, strength_centi, same_time_ratio_centi });
                }
                FeedBody::Trades(prints)
            }
            FeedChannel::Book => {
                let at_ms = r.i64()?;
                let total_ask_quantity = r.u64()?;
                let total_bid_quantity = r.u64()?;
                let ask_count = usize::from(r.u8()?);
                let bid_count = usize::from(r.u8()?);
                for (field, count) in [("asks", ask_count), ("bids", bid_count)] {
                    if count > MAX_BOOK_LEVELS {
                        return Err(DecodeError::TooMany { field, count, max: MAX_BOOK_LEVELS });
                    }
                }
                let mut read_levels = |count: usize| -> Result<Vec<BookLevel>, DecodeError> {
                    (0..count).map(|_| Ok(BookLevel { price: r.u32()?, quantity: r.u64()? })).collect()
                };
                let asks = read_levels(ask_count)?;
                let bids = read_levels(bid_count)?;
                let has_expected = read_bool(&mut r, "expected")?;
                let expected = ExpectedFill { price: r.u32()?, quantity: r.u64()? };
                let extracted_range = if version == BOOK_RANGE_FRAME_VERSION {
                    let flags = r.u8()?;
                    if flags & !BOOK_RANGE_FLAGS_MASK != 0 {
                        return Err(DecodeError::UnknownTag { field: "bookRangeFlags", value: flags });
                    }
                    let max_ask = if flags & BOOK_RANGE_FLAG_MAX_ASK != 0 { Some(r.u32()?) } else { None };
                    let min_bid = if flags & BOOK_RANGE_FLAG_MIN_BID != 0 { Some(r.u32()?) } else { None };
                    (flags != 0).then_some(BookRange { max_ask, min_bid })
                } else {
                    None
                };
                FeedBody::Book(BookState { at_ms, asks, bids, total_ask_quantity, total_bid_quantity, expected: has_expected.then_some(expected), extracted_range })
            }
            FeedChannel::Bars => {
                let covered_from_ms = r.i64()?;
                let count = usize::from(r.u8()?);
                if count > MAX_MINUTE_BARS {
                    return Err(DecodeError::TooMany { field: "bars", count, max: MAX_MINUTE_BARS });
                }
                let mut bars = Vec::with_capacity(count);
                for _ in 0..count {
                    bars.push(MinuteBar { start_ms: r.i64()?, open: r.u32()?, high: r.u32()?, low: r.u32()?, close: r.u32()?, volume: r.u64()? });
                }
                FeedBody::Bars(MinuteBars { covered_from_ms, bars })
            }
            FeedChannel::Quote => FeedBody::Quote(QuoteState {
                at_ms: r.i64()?,
                price: r.u32()?,
                previous_close: r.u32()?,
                open: r.u32()?,
                high: r.u32()?,
                low: r.u32()?,
                volume: r.u64()?,
                traded_won: r.u64()?,
            }),
            FeedChannel::Index => {
                let at_ms = r.i64()?;
                let level_centi = r.u32()?;
                let has_change = read_bool(&mut r, "changeCenti")?;
                let change_centi = r.i32()?;
                let cumulative_volume = r.u64()?;
                FeedBody::Index(IndexState { at_ms, level_centi, change_centi: has_change.then_some(change_centi), cumulative_volume })
            }
            FeedChannel::Program => {
                let count = usize::from(r.u16()?);
                if count > MAX_PROGRAM_ROWS_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "program", count, max: MAX_PROGRAM_ROWS_PER_FRAME });
                }
                if r.remaining() < count * PROGRAM_ROW_BYTES {
                    return Err(DecodeError::Truncated);
                }
                let mut rows = Vec::with_capacity(count);
                for _ in 0..count {
                    let at_ms = r.i64()?;
                    let has_price = read_bool(&mut r, "price")?;
                    let price = r.u32()?;
                    rows.push(ProgramRow {
                        at_ms,
                        price: has_price.then_some(price),
                        sell_qty: r.u64()?,
                        sell_amount_mw: r.u64()?,
                        buy_qty: r.u64()?,
                        buy_amount_mw: r.u64()?,
                        net_qty: r.i64()?,
                        net_qty_change: r.i64()?,
                        net_amount_mw: r.i64()?,
                        net_amount_change_mw: r.i64()?,
                    });
                }
                FeedBody::Program(rows)
            }
            FeedChannel::Brokers => {
                let at_ms = r.i64()?;
                let sell_count = usize::from(r.u8()?);
                let buy_count = usize::from(r.u8()?);
                for (field, count) in [("sells", sell_count), ("buys", buy_count)] {
                    if count > MAX_BROKER_ROWS {
                        return Err(DecodeError::TooMany { field, count, max: MAX_BROKER_ROWS });
                    }
                }
                let mut read_rows = |count: usize| -> Result<Vec<BrokerRow>, DecodeError> {
                    let mut rows = Vec::with_capacity(count);
                    for _ in 0..count {
                        let code_len = usize::from(r.u8()?);
                        if code_len > MAX_BROKER_CODE_BYTES {
                            return Err(DecodeError::TooMany { field: "brokerCode", count: code_len, max: MAX_BROKER_CODE_BYTES });
                        }
                        let code_bytes = r.take(code_len)?;
                        if !code_bytes.is_ascii() {
                            return Err(DecodeError::BadText { field: "brokerCode" });
                        }
                        let code = std::str::from_utf8(code_bytes).map_err(|_| DecodeError::BadText { field: "brokerCode" })?.to_owned();
                        let name_len = usize::from(r.u8()?);
                        if name_len > MAX_BROKER_NAME_BYTES {
                            return Err(DecodeError::TooMany { field: "brokerName", count: name_len, max: MAX_BROKER_NAME_BYTES });
                        }
                        let name_bytes = r.take(name_len)?;
                        let name = std::str::from_utf8(name_bytes).map_err(|_| DecodeError::BadText { field: "brokerName" })?.to_owned();
                        rows.push(BrokerRow { code, name, cumulative_qty: r.u64()?, change_qty: r.i64()? });
                    }
                    Ok(rows)
                };
                let sells = read_rows(sell_count)?;
                let buys = read_rows(buy_count)?;
                let has_foreign = read_bool(&mut r, "foreignNet")?;
                let foreign_net = r.i64()?;
                let has_foreign_change = read_bool(&mut r, "foreignChange")?;
                let foreign_change = r.i64()?;
                FeedBody::Brokers(BrokersState {
                    at_ms,
                    sells,
                    buys,
                    foreign_net: has_foreign.then_some(foreign_net),
                    foreign_change: has_foreign_change.then_some(foreign_change),
                })
            }
            FeedChannel::AfterHours => FeedBody::AfterHours(AfterHoursState { at_ms: r.i64()?, total_ask: r.u64()?, total_bid: r.u64()? }),
            FeedChannel::Expected => FeedBody::Expected(ExpectedState { at_ms: r.i64()?, price: r.u32()?, previous_close: r.u32()? }),
            FeedChannel::Vi => {
                let reset = read_bool(&mut r, "reset")?;
                let count = usize::from(r.u16()?);
                if count > MAX_VI_ROWS_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "vi", count, max: MAX_VI_ROWS_PER_FRAME });
                }
                if r.remaining() < count * VI_ROW_BYTES {
                    return Err(DecodeError::Truncated);
                }
                let mut rows = Vec::with_capacity(count);
                for _ in 0..count {
                    let code_bytes = r.array::<VI_CODE_BYTES>()?;
                    if !code_bytes.is_ascii() {
                        return Err(DecodeError::BadText { field: "viCode" });
                    }
                    let code = std::str::from_utf8(&code_bytes).map_err(|_| DecodeError::BadText { field: "viCode" })?.to_owned();
                    let market = ViMarket::from_wire(r.u8()?)?;
                    let active = read_bool(&mut r, "active")?;
                    let direction = ViDirection::from_wire_option(r.u8()?)?;
                    let flags = r.u8()?;
                    if flags & !VI_FLAGS_MASK != 0 {
                        return Err(DecodeError::UnknownTag { field: "viFlags", value: flags });
                    }
                    let trigger_price = r.u32()?;
                    let base = r.u32()?;
                    let triggered_at_ms = r.i64()?;
                    let released_at_ms = r.i64()?;
                    rows.push(ViRow {
                        code,
                        market,
                        active,
                        direction,
                        trigger_price: (flags & VI_FLAG_TRIGGER_PRICE != 0).then_some(trigger_price),
                        base: (flags & VI_FLAG_BASE != 0).then_some(base),
                        triggered_at_ms: (flags & VI_FLAG_TRIGGERED_AT_MS != 0).then_some(triggered_at_ms),
                        released_at_ms: (flags & VI_FLAG_RELEASED_AT_MS != 0).then_some(released_at_ms),
                    });
                }
                FeedBody::Vi(ViFrame { reset, rows })
            }
            FeedChannel::Whales => {
                let reset = read_bool(&mut r, "reset")?;
                let watched_count = r.u32()?;
                let event_count = usize::from(r.u16()?);
                if event_count > MAX_WHALE_EVENTS_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "whaleEvents", count: event_count, max: MAX_WHALE_EVENTS_PER_FRAME });
                }
                if r.remaining() < event_count * WHALE_ROW_BYTES + 2 {
                    return Err(DecodeError::Truncated);
                }
                let mut events = Vec::with_capacity(event_count);
                for _ in 0..event_count {
                    let id = r.u64()?;
                    let at = r.i64()?;
                    let code_bytes = r.array::<WHALE_CODE_BYTES>()?;
                    if !code_bytes.is_ascii() {
                        return Err(DecodeError::BadText { field: "whaleCode" });
                    }
                    let code = std::str::from_utf8(&code_bytes).map_err(|_| DecodeError::BadText { field: "whaleCode" })?.to_owned();
                    let side = WhaleSide::from_wire(r.u8()?)?;
                    let price = r.u32()?;
                    let quantity = r.u64()?;
                    let amount_won = r.i64()?;
                    events.push(WhaleRow { id, at, code, side, price, quantity, amount_won });
                }
                let summary_count = usize::from(r.u16()?);
                if summary_count > MAX_WHALE_SUMMARIES_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "whaleSummaries", count: summary_count, max: MAX_WHALE_SUMMARIES_PER_FRAME });
                }
                let has_tiers = version == WHALE_FRAME_VERSION;
                let summary_bytes = if has_tiers { WHALE_SUMMARY_ROW_BYTES } else { LEGACY_WHALE_SUMMARY_ROW_BYTES };
                if r.remaining() < summary_count * summary_bytes {
                    return Err(DecodeError::Truncated);
                }
                let mut summaries = Vec::with_capacity(summary_count);
                for _ in 0..summary_count {
                    let code_bytes = r.array::<WHALE_CODE_BYTES>()?;
                    if !code_bytes.is_ascii() {
                        return Err(DecodeError::BadText { field: "whaleCode" });
                    }
                    let code = std::str::from_utf8(&code_bytes).map_err(|_| DecodeError::BadText { field: "whaleCode" })?.to_owned();
                    let buy_count = r.u32()?;
                    let sell_count = r.u32()?;
                    let buy_won = r.i64()?;
                    let sell_won = r.i64()?;
                    let max_buy_won = r.i64()?;
                    let max_sell_won = r.i64()?;
                    let last_price = r.u32()?;
                    let last_at = r.i64()?;
                    let tier_count = if has_tiers { usize::from(r.u8()?) } else { 0 };
                    if tier_count > MAX_WHALE_TIERS {
                        return Err(DecodeError::TooMany { field: "whaleTiers", count: tier_count, max: MAX_WHALE_TIERS });
                    }
                    let mut tiers = Vec::with_capacity(tier_count);
                    for _ in 0..tier_count {
                        tiers.push(WhaleTierRow { min_won: r.u32()?, buy_count: r.u32()?, sell_count: r.u32()?, buy_won: r.i64()?, sell_won: r.i64()?, last_at: r.i64()? });
                    }
                    summaries.push(WhaleSummaryRow { code, buy_count, sell_count, buy_won, sell_won, max_buy_won, max_sell_won, last_price, last_at, tiers });
                }
                FeedBody::Whales(WhaleFrame { reset, watched_count, events, summaries })
            }
        };
        r.finish()?;
        Ok(FeedFrame { kind: header.kind, venue: header.key.venue, symbol: header.key.symbol, sequence: header.sequence, body })
    }

    fn check_limits(&self) -> Result<(), EncodeError> {
        let check = |field: &'static str, count: usize, max: usize| {
            if count > max { Err(EncodeError::TooMany { field, count, max }) } else { Ok(()) }
        };
        match &self.body {
            FeedBody::Trades(prints) => check("trades", prints.len(), MAX_TRADES_PER_FRAME),
            FeedBody::Book(book) => {
                check("asks", book.asks.len(), MAX_BOOK_LEVELS)?;
                check("bids", book.bids.len(), MAX_BOOK_LEVELS)
            }
            FeedBody::Quote(_) | FeedBody::Index(_) | FeedBody::AfterHours(_) | FeedBody::Expected(_) => Ok(()),
            FeedBody::Bars(bars) => check("bars", bars.bars.len(), MAX_MINUTE_BARS),
            FeedBody::Program(rows) => check("program", rows.len(), MAX_PROGRAM_ROWS_PER_FRAME),
            FeedBody::Brokers(brokers) => {
                check("sells", brokers.sells.len(), MAX_BROKER_ROWS)?;
                check("buys", brokers.buys.len(), MAX_BROKER_ROWS)?;
                for row in brokers.sells.iter().chain(&brokers.buys) {
                    check("brokerCode", row.code.len(), MAX_BROKER_CODE_BYTES)?;
                    if !row.code.is_ascii() {
                        return Err(EncodeError::BadText { field: "brokerCode" });
                    }
                    check("brokerName", row.name.len(), MAX_BROKER_NAME_BYTES)?;
                }
                Ok(())
            }
            FeedBody::Vi(vi) => {
                check("vi", vi.rows.len(), MAX_VI_ROWS_PER_FRAME)?;
                for row in &vi.rows {
                    if row.code.len() != VI_CODE_BYTES || !row.code.is_ascii() {
                        return Err(EncodeError::BadText { field: "viCode" });
                    }
                }
                Ok(())
            }
            FeedBody::Whales(whales) => {
                check("whaleEvents", whales.events.len(), MAX_WHALE_EVENTS_PER_FRAME)?;
                check("whaleSummaries", whales.summaries.len(), MAX_WHALE_SUMMARIES_PER_FRAME)?;
                for event in &whales.events {
                    if event.code.len() != WHALE_CODE_BYTES || !event.code.is_ascii() {
                        return Err(EncodeError::BadText { field: "whaleCode" });
                    }
                }
                for summary in &whales.summaries {
                    check("whaleTiers", summary.tiers.len(), MAX_WHALE_TIERS)?;
                    if summary.code.len() != WHALE_CODE_BYTES || !summary.code.is_ascii() {
                        return Err(EncodeError::BadText { field: "whaleCode" });
                    }
                }
                Ok(())
            }
        }
    }
}
