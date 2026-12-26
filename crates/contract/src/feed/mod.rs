mod codec;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;
use crate::wire::DecodeError;

pub const FEED_FRAME_VERSION: u8 = 3;
pub const WHALE_FRAME_VERSION: u8 = 4;
pub const BOOK_RANGE_FRAME_VERSION: u8 = 5;
pub const FEED_HEADER_BYTES: usize = 16;
pub const MAX_BOOK_LEVELS: usize = 10;
pub const MAX_TRADES_PER_FRAME: usize = 4096;
pub const TRADE_PRINT_BYTES: usize = 27;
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
pub const EXPECTED_PRICE_BODY_BYTES: usize = 16;
pub const MAX_VI_ROWS_PER_FRAME: usize = 4096;
pub const VI_CODE_BYTES: usize = 6;
pub const VI_ROW_BYTES: usize = 34;
pub const VI_STREAM_SYMBOL: &str = "VI:ALL";
pub const MAX_WHALE_EVENTS_PER_FRAME: usize = 4096;
pub const MAX_WHALE_SUMMARIES_PER_FRAME: usize = 4096;
pub const WHALE_CODE_BYTES: usize = 6;
pub const WHALE_ROW_BYTES: usize = 43;
pub const WHALE_SUMMARY_ROW_BYTES: usize = 59;
pub const MAX_WHALE_TIERS: usize = 8;
pub const WHALE_TIER_BYTES: usize = 36;
pub const WHALE_STREAM_SYMBOL: &str = "WHALE:ALL";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SymbolShape {
    Stock,
    Index,
    ViAll,
    WhaleAll,
}

fn symbol_shape(symbol: &SymbolCode) -> Option<SymbolShape> {
    let text = symbol.as_str();
    if text == VI_STREAM_SYMBOL {
        return Some(SymbolShape::ViAll);
    }
    if text == WHALE_STREAM_SYMBOL {
        return Some(SymbolShape::WhaleAll);
    }
    if let Some(code) = text.strip_prefix("IDX:") {
        return (code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_digit())).then_some(SymbolShape::Index);
    }
    (text.len() == 6 && text.bytes().all(|byte| byte.is_ascii_digit() || byte.is_ascii_uppercase())).then_some(SymbolShape::Stock)
}

pub fn is_supported_stream(channel: FeedChannel, venue: FeedVenue, symbol: &SymbolCode) -> bool {
    let Some(shape) = symbol_shape(symbol) else { return false };
    match channel {
        FeedChannel::Trades | FeedChannel::Book | FeedChannel::Quote | FeedChannel::Bars => shape == SymbolShape::Stock,
        FeedChannel::Index => venue == FeedVenue::Combined && shape == SymbolShape::Index,
        FeedChannel::Program | FeedChannel::Brokers | FeedChannel::AfterHours | FeedChannel::Expected => venue == FeedVenue::Combined && shape == SymbolShape::Stock,
        FeedChannel::Vi => venue == FeedVenue::Combined && shape == SymbolShape::ViAll,
        FeedChannel::Whales => venue == FeedVenue::Combined && shape == SymbolShape::WhaleAll,
    }
}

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
    Whales,
    Expected,
}

impl FeedChannel {
    pub const ALL: [FeedChannel; 11] = [
        FeedChannel::Trades,
        FeedChannel::Book,
        FeedChannel::Quote,
        FeedChannel::Bars,
        FeedChannel::Index,
        FeedChannel::Program,
        FeedChannel::Brokers,
        FeedChannel::AfterHours,
        FeedChannel::Vi,
        FeedChannel::Whales,
        FeedChannel::Expected,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            FeedChannel::Trades => "trades",
            FeedChannel::Book => "book",
            FeedChannel::Quote => "quote",
            FeedChannel::Bars => "bars",
            FeedChannel::Index => "index",
            FeedChannel::Program => "program",
            FeedChannel::Brokers => "brokers",
            FeedChannel::AfterHours => "after_hours",
            FeedChannel::Vi => "vi",
            FeedChannel::Whales => "whales",
            FeedChannel::Expected => "expected",
        }
    }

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
            FeedChannel::Whales => 10,
            FeedChannel::Expected => 11,
        }
    }

    pub const fn is_stock(self) -> bool {
        match self {
            FeedChannel::Trades
            | FeedChannel::Book
            | FeedChannel::Quote
            | FeedChannel::Bars
            | FeedChannel::Program
            | FeedChannel::Brokers
            | FeedChannel::AfterHours
            | FeedChannel::Expected => true,
            FeedChannel::Index | FeedChannel::Vi | FeedChannel::Whales => false,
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

    pub(super) fn from_wire(value: u8) -> Result<Self, DecodeError> {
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

    pub(super) fn from_wire(value: u8) -> Result<Self, DecodeError> {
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub strength_centi: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub same_time_ratio_centi: Option<u32>,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BookRange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_ask: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min_bid: Option<u32>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extracted_range: Option<BookRange>,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ExpectedState {
    #[ts(type = "number")]
    pub at_ms: i64,
    pub price: u32,
    pub previous_close: u32,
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

    pub(super) fn from_wire(value: u8) -> Result<Self, DecodeError> {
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

    pub(super) fn from_wire_option(value: u8) -> Result<Option<Self>, DecodeError> {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum WhaleSide {
    Buy,
    Sell,
}

impl WhaleSide {
    pub const fn wire(self) -> u8 {
        match self {
            WhaleSide::Buy => 1,
            WhaleSide::Sell => 2,
        }
    }

    pub(super) fn from_wire(value: u8) -> Result<Self, DecodeError> {
        match value {
            1 => Ok(WhaleSide::Buy),
            2 => Ok(WhaleSide::Sell),
            _ => Err(DecodeError::UnknownTag { field: "whaleSide", value }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct WhaleRow {
    #[ts(type = "number")]
    pub id: u64,
    #[ts(type = "number")]
    pub at: i64,
    pub code: String,
    pub side: WhaleSide,
    pub price: u32,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub amount_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct WhaleTierRow {
    pub min_won: u32,
    pub buy_count: u32,
    pub sell_count: u32,
    #[ts(type = "number")]
    pub buy_won: i64,
    #[ts(type = "number")]
    pub sell_won: i64,
    #[ts(type = "number")]
    pub last_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct WhaleSummaryRow {
    pub code: String,
    pub buy_count: u32,
    pub sell_count: u32,
    #[ts(type = "number")]
    pub buy_won: i64,
    #[ts(type = "number")]
    pub sell_won: i64,
    #[ts(type = "number")]
    pub max_buy_won: i64,
    #[ts(type = "number")]
    pub max_sell_won: i64,
    pub last_price: u32,
    #[ts(type = "number")]
    pub last_at: i64,
    #[serde(default)]
    pub tiers: Vec<WhaleTierRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct WhaleFrame {
    pub reset: bool,
    pub watched_count: u32,
    pub events: Vec<WhaleRow>,
    pub summaries: Vec<WhaleSummaryRow>,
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

    pub(super) fn from_wire(value: u8) -> Result<Self, DecodeError> {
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
    Whales(WhaleFrame),
    Expected(ExpectedState),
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
            FeedBody::Whales(_) => FeedChannel::Whales,
            FeedBody::Expected(_) => FeedChannel::Expected,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeedHeader {
    pub kind: FrameKind,
    pub key: StreamKey,
    pub sequence: Sequence,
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
    NotCollected,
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
    SymbolLimit {
        symbols: u32,
    },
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
