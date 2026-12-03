use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;
use crate::wire::{DecodeError, EncodeError, Reader, Writer};

pub const FEED_FRAME_VERSION: u8 = 2;
pub const FEED_HEADER_BYTES: usize = 16;
pub const MAX_BOOK_LEVELS: usize = 10;
pub const MAX_TRADES_PER_FRAME: usize = 4096;
pub const TRADE_PRINT_BYTES: usize = 18;
pub const BOOK_LEVEL_BYTES: usize = 12;
pub const QUOTE_BODY_BYTES: usize = 44;
pub const EXPECTED_FILL_BYTES: usize = 13;
pub const MAX_MINUTE_BARS: usize = 60;
pub const MINUTE_BAR_BYTES: usize = 32;
pub const MINUTE_MS: i64 = 60_000;
pub const INDEX_BODY_BYTES: usize = 25;
pub const MAX_PROGRAM_ROWS_PER_FRAME: usize = 4096;
pub const PROGRAM_ROW_BYTES: usize = 77;
pub const MAX_BROKER_ROWS: usize = 10;
pub const MAX_BROKER_CODE_BYTES: usize = 8;
pub const MAX_BROKER_NAME_BYTES: usize = 48;
pub const BROKER_TRAILER_BYTES: usize = 18;
pub const AFTER_HOURS_BODY_BYTES: usize = 24;
pub const MAX_VI_ROWS_PER_FRAME: usize = 4096;
pub const VI_CODE_BYTES: usize = 6;
pub const VI_ROW_BYTES: usize = 34;
pub const VI_STREAM_SYMBOL: &str = "VI:ALL";

const VI_FLAG_TRIGGER_PRICE: u8 = 1 << 0;
const VI_FLAG_BASE: u8 = 1 << 1;
const VI_FLAG_TRIGGERED_AT_MS: u8 = 1 << 2;
const VI_FLAG_RELEASED_AT_MS: u8 = 1 << 3;
const VI_FLAGS_MASK: u8 = 0x0f;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedChannel {
    Trades,
    Book,
    Quote,
    Bars,
    Index,
    Program,
    Brokers,
    AfterHours,
    Vi,
}

impl FeedChannel {
    pub const ALL: [FeedChannel; 9] = [
        FeedChannel::Trades,
        FeedChannel::Book,
        FeedChannel::Quote,
        FeedChannel::Bars,
        FeedChannel::Index,
        FeedChannel::Program,
        FeedChannel::Brokers,
        FeedChannel::AfterHours,
        FeedChannel::Vi,
    ];

    pub const fn wire(self) -> u8 {
        match self {
            FeedChannel::Trades => 1,
            FeedChannel::Book => 2,
            FeedChannel::Quote => 3,
            FeedChannel::Bars => 4,
            FeedChannel::Index => 5,
            FeedChannel::Program => 6,
            FeedChannel::Brokers => 7,
            FeedChannel::AfterHours => 8,
            FeedChannel::Vi => 9,
        }
    }

    pub fn from_wire(value: u8) -> Result<Self, DecodeError> {
        FeedChannel::ALL.into_iter().find(|c| c.wire() == value).ok_or(DecodeError::UnknownTag { field: "channel", value })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedVenue {
    Combined,
    Krx,
    Nxt,
}

impl FeedVenue {
    pub const ALL: [FeedVenue; 3] = [FeedVenue::Combined, FeedVenue::Krx, FeedVenue::Nxt];

    pub const fn wire(self) -> u8 {
        match self {
            FeedVenue::Combined => 0,
            FeedVenue::Krx => 1,
            FeedVenue::Nxt => 2,
        }
    }

    pub fn from_wire(value: u8) -> Result<Self, DecodeError> {
        FeedVenue::ALL.into_iter().find(|v| v.wire() == value).ok_or(DecodeError::UnknownTag { field: "venue", value })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(transparent)]
#[ts(export, export_to = "contract/")]
pub struct SymbolId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(transparent)]
#[ts(export, export_to = "contract/", type = "number")]
pub struct Sequence(pub u64);

impl Sequence {
    pub const fn next(self) -> Option<Sequence> {
        match self.0.checked_add(1) {
            Some(value) => Some(Sequence(value)),
            None => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct StreamKey {
    pub channel: FeedChannel,
    pub venue: FeedVenue,
    pub symbol: SymbolId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum TradeSide {
    Unknown,
    Buy,
    Sell,
}

impl TradeSide {
    const ALL: [TradeSide; 3] = [TradeSide::Unknown, TradeSide::Buy, TradeSide::Sell];

    pub const fn wire(self) -> u8 {
        match self {
            TradeSide::Unknown => 0,
            TradeSide::Buy => 1,
            TradeSide::Sell => 2,
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        TradeSide::ALL.into_iter().find(|s| s.wire() == value).ok_or(DecodeError::UnknownTag { field: "side", value })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum PrintVenue {
    Unknown,
    Krx,
    Nxt,
}

impl PrintVenue {
    const ALL: [PrintVenue; 3] = [PrintVenue::Unknown, PrintVenue::Krx, PrintVenue::Nxt];

    pub const fn wire(self) -> u8 {
        match self {
            PrintVenue::Unknown => 0,
            PrintVenue::Krx => 1,
            PrintVenue::Nxt => 2,
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        PrintVenue::ALL.into_iter().find(|v| v.wire() == value).ok_or(DecodeError::UnknownTag { field: "printVenue", value })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct TradePrint {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub price: u32,
    pub quantity: u32,
    pub side: TradeSide,
    pub venue: PrintVenue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ExpectedFill {
    pub price: u32,
    #[ts(type = "number")]
    pub quantity: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct MinuteBar {
    #[ts(type = "number")]
    pub start_ms: i64,
    pub open: u32,
    pub high: u32,
    pub low: u32,
    pub close: u32,
    #[ts(type = "number")]
    pub volume: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct MinuteBars {
    #[ts(type = "number")]
    pub covered_from_ms: i64,
    pub bars: Vec<MinuteBar>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BookLevel {
    pub price: u32,
    #[ts(type = "number")]
    pub quantity: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BookState {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub asks: Vec<BookLevel>,
    pub bids: Vec<BookLevel>,
    #[ts(type = "number")]
    pub total_ask_quantity: u64,
    #[ts(type = "number")]
    pub total_bid_quantity: u64,
    pub expected: Option<ExpectedFill>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct QuoteState {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub price: u32,
    pub previous_close: u32,
    pub open: u32,
    pub high: u32,
    pub low: u32,
    #[ts(type = "number")]
    pub volume: u64,
    #[ts(type = "number")]
    pub traded_won: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct IndexState {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub level_centi: u32,
    pub change_centi: Option<i32>,
    #[ts(type = "number")]
    pub cumulative_volume: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ProgramRow {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub price: Option<u32>,
    #[ts(type = "number")]
    pub sell_qty: u64,
    #[ts(type = "number")]
    pub sell_amount_mw: u64,
    #[ts(type = "number")]
    pub buy_qty: u64,
    #[ts(type = "number")]
    pub buy_amount_mw: u64,
    #[ts(type = "number")]
    pub net_qty: i64,
    #[ts(type = "number")]
    pub net_qty_change: i64,
    #[ts(type = "number")]
    pub net_amount_mw: i64,
    #[ts(type = "number")]
    pub net_amount_change_mw: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BrokerRow {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub cumulative_qty: u64,
    #[ts(type = "number")]
    pub change_qty: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BrokersState {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub sells: Vec<BrokerRow>,
    pub buys: Vec<BrokerRow>,
    #[ts(type = "number | null")]
    pub foreign_net: Option<i64>,
    #[ts(type = "number | null")]
    pub foreign_change: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AfterHoursState {
    #[ts(type = "number")]
    pub at_ms: i64,
    #[ts(type = "number")]
    pub total_ask: u64,
    #[ts(type = "number")]
    pub total_bid: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum ViMarket {
    Krx,
    Nxt,
}

impl ViMarket {
    pub const fn wire(self) -> u8 {
        match self {
            ViMarket::Krx => 1,
            ViMarket::Nxt => 2,
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        match value {
            1 => Ok(ViMarket::Krx),
            2 => Ok(ViMarket::Nxt),
            _ => Err(DecodeError::UnknownTag { field: "viMarket", value }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum ViDirection {
    Up,
    Down,
}

impl ViDirection {
    pub const fn wire_option(direction: Option<ViDirection>) -> u8 {
        match direction {
            None => 0,
            Some(ViDirection::Up) => 1,
            Some(ViDirection::Down) => 2,
        }
    }

    fn from_wire_option(value: u8) -> Result<Option<Self>, DecodeError> {
        match value {
            0 => Ok(None),
            1 => Ok(Some(ViDirection::Up)),
            2 => Ok(Some(ViDirection::Down)),
            _ => Err(DecodeError::UnknownTag { field: "viDirection", value }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ViRow {
    pub code: String,
    pub market: ViMarket,
    pub active: bool,
    pub direction: Option<ViDirection>,
    pub trigger_price: Option<u32>,
    pub base: Option<u32>,
    #[ts(type = "number | null")]
    pub triggered_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub released_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ViFrame {
    pub reset: bool,
    pub rows: Vec<ViRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FrameKind {
    Snapshot,
    Delta,
}

impl FrameKind {
    pub const fn wire(self) -> u8 {
        match self {
            FrameKind::Snapshot => 1,
            FrameKind::Delta => 2,
        }
    }

    fn from_wire(value: u8) -> Result<Self, DecodeError> {
        match value {
            1 => Ok(FrameKind::Snapshot),
            2 => Ok(FrameKind::Delta),
            _ => Err(DecodeError::UnknownTag { field: "kind", value }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "channel", content = "data", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedBody {
    Trades(Vec<TradePrint>),
    Book(BookState),
    Quote(QuoteState),
    Bars(MinuteBars),
    Index(IndexState),
    Program(Vec<ProgramRow>),
    Brokers(BrokersState),
    AfterHours(AfterHoursState),
    Vi(ViFrame),
}

impl FeedBody {
    pub const fn channel(&self) -> FeedChannel {
        match self {
            FeedBody::Trades(_) => FeedChannel::Trades,
            FeedBody::Book(_) => FeedChannel::Book,
            FeedBody::Quote(_) => FeedChannel::Quote,
            FeedBody::Bars(_) => FeedChannel::Bars,
            FeedBody::Index(_) => FeedChannel::Index,
            FeedBody::Program(_) => FeedChannel::Program,
            FeedBody::Brokers(_) => FeedChannel::Brokers,
            FeedBody::AfterHours(_) => FeedChannel::AfterHours,
            FeedBody::Vi(_) => FeedChannel::Vi,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeedHeader {
    pub kind: FrameKind,
    pub key: StreamKey,
    pub sequence: Sequence,
}

impl FeedHeader {
    pub fn decode(bytes: &[u8]) -> Result<FeedHeader, DecodeError> {
        let mut reader = Reader::new(bytes);
        FeedHeader::read(&mut reader)
    }

    fn read(reader: &mut Reader<'_>) -> Result<FeedHeader, DecodeError> {
        let version = reader.u8()?;
        if version != FEED_FRAME_VERSION {
            return Err(DecodeError::UnknownVersion(version));
        }
        let kind = FrameKind::from_wire(reader.u8()?)?;
        let channel = FeedChannel::from_wire(reader.u8()?)?;
        let venue = FeedVenue::from_wire(reader.u8()?)?;
        let symbol = SymbolId(reader.u32()?);
        let sequence = Sequence(reader.u64()?);
        Ok(FeedHeader { kind, key: StreamKey { channel, venue, symbol }, sequence })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct FeedFrame {
    pub kind: FrameKind,
    pub venue: FeedVenue,
    pub symbol: SymbolId,
    pub sequence: Sequence,
    pub body: FeedBody,
}

fn read_bool(reader: &mut Reader<'_>, field: &'static str) -> Result<bool, DecodeError> {
    match reader.u8()? {
        0 => Ok(false),
        1 => Ok(true),
        value => Err(DecodeError::UnknownTag { field, value }),
    }
}

impl FeedFrame {
    pub const fn key(&self) -> StreamKey {
        StreamKey { channel: self.body.channel(), venue: self.venue, symbol: self.symbol }
    }

    pub fn encoded_len(&self) -> usize {
        FEED_HEADER_BYTES
            + match &self.body {
                FeedBody::Trades(prints) => 2 + prints.len() * TRADE_PRINT_BYTES,
                FeedBody::Book(book) => 8 + 8 + 8 + 2 + (book.asks.len() + book.bids.len()) * BOOK_LEVEL_BYTES + EXPECTED_FILL_BYTES,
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
                FeedBody::Vi(vi) => 1 + 2 + vi.rows.len() * VI_ROW_BYTES,
            }
    }

    pub fn encode(&self, out: &mut Vec<u8>) -> Result<(), EncodeError> {
        self.check_limits()?;
        out.reserve(self.encoded_len());
        let mut w = Writer(out);
        w.u8(FEED_FRAME_VERSION);
        w.u8(self.kind.wire());
        w.u8(self.body.channel().wire());
        w.u8(self.venue.wire());
        w.u32(self.symbol.0);
        w.u64(self.sequence.0);
        match &self.body {
            FeedBody::Trades(prints) => {
                w.u16(prints.len() as u16);
                for print in prints {
                    w.i64(print.at_ms);
                    w.u32(print.price);
                    w.u32(print.quantity);
                    w.u8(print.side.wire());
                    w.u8(print.venue.wire());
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
        let header = FeedHeader::read(&mut r)?;
        let body = match header.key.channel {
            FeedChannel::Trades => {
                let count = usize::from(r.u16()?);
                if count > MAX_TRADES_PER_FRAME {
                    return Err(DecodeError::TooMany { field: "trades", count, max: MAX_TRADES_PER_FRAME });
                }
                if r.remaining() < count * TRADE_PRINT_BYTES {
                    return Err(DecodeError::Truncated);
                }
                let mut prints = Vec::with_capacity(count);
                for _ in 0..count {
                    prints.push(TradePrint { at_ms: r.i64()?, price: r.u32()?, quantity: r.u32()?, side: TradeSide::from_wire(r.u8()?)?, venue: PrintVenue::from_wire(r.u8()?)? });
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
                FeedBody::Book(BookState { at_ms, asks, bids, total_ask_quantity, total_bid_quantity, expected: has_expected.then_some(expected) })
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
            FeedBody::Quote(_) | FeedBody::Index(_) | FeedBody::AfterHours(_) => Ok(()),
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
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum FeedClientMessage {
    Subscribe {
        channel: FeedChannel,
        venue: FeedVenue,
        symbol: SymbolCode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        resume_after: Option<Sequence>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "number")]
        resume_epoch: Option<u64>,
    },
    Unsubscribe {
        channel: FeedChannel,
        venue: FeedVenue,
        symbol: SymbolCode,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedRejectReason {
    SubscriptionLimit,
    UnknownSymbol,
    UnsupportedStream,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum SourceState {
    Interrupted,
    Restored,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedCloseReason {
    SlowConsumer,
    TicketExpired,
    ServerShutdown,
    ConnectionLimit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum FeedServerMessage {
    Subscribed {
        channel: FeedChannel,
        venue: FeedVenue,
        symbol: SymbolCode,
        symbol_id: SymbolId,
        #[ts(type = "number")]
        epoch: u64,
    },
    Rejected {
        channel: FeedChannel,
        venue: FeedVenue,
        symbol: SymbolCode,
        reason: FeedRejectReason,
    },
    Source {
        symbol_id: SymbolId,
        channel: FeedChannel,
        venue: FeedVenue,
        state: SourceState,
    },
    Closing {
        reason: FeedCloseReason,
    },
}
