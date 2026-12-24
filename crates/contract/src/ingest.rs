use serde::{Deserialize, Serialize};

use crate::SymbolCode;
use crate::feed::{
    AfterHoursState, BookState, BrokersState, ExpectedState, FeedChannel, FeedVenue, IndexState, MinuteBars, ProgramRow, QuoteState, SourceState, TradePrint, VI_STREAM_SYMBOL, ViRow, WHALE_STREAM_SYMBOL,
    WhaleRow, WhaleSummaryRow,
};

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemandKey {
    pub symbol: SymbolCode,
    pub channel: FeedChannel,
    pub venue: FeedVenue,
}

impl DemandKey {
    pub fn vi() -> DemandKey {
        DemandKey { symbol: SymbolCode::parse(VI_STREAM_SYMBOL).expect("VI:ALL은 유효한 기호다"), channel: FeedChannel::Vi, venue: FeedVenue::Combined }
    }

    pub fn whales() -> DemandKey {
        DemandKey { symbol: SymbolCode::parse(WHALE_STREAM_SYMBOL).expect("WHALE:ALL은 유효한 기호다"), channel: FeedChannel::Whales, venue: FeedVenue::Combined }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct HubId(pub u32);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubDemand {
    pub hub: HubId,
    pub keys: Vec<DemandKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum MarketData {
    Trades { symbol: SymbolCode, venue: FeedVenue, prints: Vec<TradePrint> },
    Book { symbol: SymbolCode, venue: FeedVenue, state: BookState },
    Quote { symbol: SymbolCode, venue: FeedVenue, state: QuoteState },
    Bars { symbol: SymbolCode, venue: FeedVenue, bars: MinuteBars },
    Index { symbol: SymbolCode, state: IndexState },
    Program { symbol: SymbolCode, rows: Vec<ProgramRow> },
    Brokers { symbol: SymbolCode, state: BrokersState },
    AfterHours { symbol: SymbolCode, state: AfterHoursState },
    Vi { reset: bool, rows: Vec<ViRow> },
    Whales { reset: bool, watched_count: u32, events: Vec<WhaleRow>, summaries: Vec<WhaleSummaryRow> },
    Expected { symbol: SymbolCode, state: ExpectedState },
}

impl MarketData {
    pub fn key(&self) -> DemandKey {
        match self {
            MarketData::Trades { symbol, venue, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Trades, venue: *venue },
            MarketData::Book { symbol, venue, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Book, venue: *venue },
            MarketData::Quote { symbol, venue, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Quote, venue: *venue },
            MarketData::Bars { symbol, venue, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Bars, venue: *venue },
            MarketData::Index { symbol, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Index, venue: FeedVenue::Combined },
            MarketData::Program { symbol, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Program, venue: FeedVenue::Combined },
            MarketData::Brokers { symbol, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Brokers, venue: FeedVenue::Combined },
            MarketData::AfterHours { symbol, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::AfterHours, venue: FeedVenue::Combined },
            MarketData::Vi { .. } => DemandKey::vi(),
            MarketData::Whales { .. } => DemandKey::whales(),
            MarketData::Expected { symbol, .. } => DemandKey { symbol: symbol.clone(), channel: FeedChannel::Expected, venue: FeedVenue::Combined },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum IngestEvent {
    Data { data: MarketData },
    FrameEnd { received_at_ms: i64 },
    Source { key: DemandKey, state: SourceState },
}
