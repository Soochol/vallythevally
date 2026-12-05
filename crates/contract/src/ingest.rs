use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;
use crate::feed::{
    AfterHoursState, BookState, BrokersState, FeedChannel, FeedVenue, IndexState, MinuteBars, ProgramRow, QuoteState, SourceState, TradePrint, VI_STREAM_SYMBOL, ViRow, WHALE_STREAM_SYMBOL,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct DemandEntry {
    pub symbol: SymbolCode,
    pub channel: FeedChannel,
    pub venue: FeedVenue,
    pub viewers: u32,
}

impl DemandEntry {
    pub fn new(key: DemandKey, viewers: u32) -> DemandEntry {
        DemandEntry { symbol: key.symbol, channel: key.channel, venue: key.venue, viewers }
    }

    pub fn key(&self) -> DemandKey {
        DemandKey { symbol: self.symbol.clone(), channel: self.channel, venue: self.venue }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubDemand {
    pub hub: HubId,
    pub entries: Vec<DemandEntry>,
}

impl HubDemand {
    pub fn weighted(hub: HubId, viewers: impl IntoIterator<Item = (DemandKey, u32)>) -> HubDemand {
        HubDemand { hub, entries: viewers.into_iter().map(|(key, viewers)| DemandEntry::new(key, viewers)).collect() }
    }

    pub fn unweighted(hub: HubId, keys: impl IntoIterator<Item = DemandKey>) -> HubDemand {
        HubDemand::weighted(hub, keys.into_iter().map(|key| (key, 1)))
    }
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
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum IngestEvent {
    Data { data: MarketData },
    Source { key: DemandKey, state: SourceState },
}
