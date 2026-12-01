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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum FeedChannel {
    Trades,
    Book,
    Quote,
    Bars,
}

impl FeedChannel {
    pub const ALL: [FeedChannel; 4] = [FeedChannel::Trades, FeedChannel::Book, FeedChannel::Quote, FeedChannel::Bars];

    pub const fn wire(self) -> u8 {
        match self {
            FeedChannel::Trades => 1,
            FeedChannel::Book => 2,
            FeedChannel::Quote => 3,
            FeedChannel::Bars => 4,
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
}

impl FeedBody {
    pub const fn channel(&self) -> FeedChannel {
        match self {
            FeedBody::Trades(_) => FeedChannel::Trades,
            FeedBody::Book(_) => FeedChannel::Book,
            FeedBody::Quote(_) => FeedChannel::Quote,
            FeedBody::Bars(_) => FeedChannel::Bars,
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
                let has_expected = match r.u8()? {
                    0 => false,
                    1 => true,
                    value => return Err(DecodeError::UnknownTag { field: "expected", value }),
                };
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
        };
        r.finish()?;
        Ok(FeedFrame { kind: header.kind, venue: header.key.venue, symbol: header.key.symbol, sequence: header.sequence, body })
    }

    fn check_limits(&self) -> Result<(), EncodeError> {
        let limits: &[(&'static str, usize, usize)] = match &self.body {
            FeedBody::Trades(prints) => &[("trades", prints.len(), MAX_TRADES_PER_FRAME)],
            FeedBody::Book(book) => &[("asks", book.asks.len(), MAX_BOOK_LEVELS), ("bids", book.bids.len(), MAX_BOOK_LEVELS)],
            FeedBody::Quote(_) => &[],
            FeedBody::Bars(bars) => &[("bars", bars.bars.len(), MAX_MINUTE_BARS)],
        };
        match limits.iter().find(|(_, count, max)| count > max) {
            Some(&(field, count, max)) => Err(EncodeError::TooMany { field, count, max }),
            None => Ok(()),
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
