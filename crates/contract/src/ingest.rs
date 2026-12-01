use serde::{Deserialize, Serialize};

use crate::SymbolCode;
use crate::feed::{BookState, FeedChannel, FeedVenue, MinuteBars, QuoteState, SourceState, TradePrint};

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemandKey {
    pub symbol: SymbolCode,
    pub channel: FeedChannel,
    pub venue: FeedVenue,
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
}

impl MarketData {
    pub fn key(&self) -> DemandKey {
        let (symbol, channel, venue) = match self {
            MarketData::Trades { symbol, venue, .. } => (symbol, FeedChannel::Trades, venue),
            MarketData::Book { symbol, venue, .. } => (symbol, FeedChannel::Book, venue),
            MarketData::Quote { symbol, venue, .. } => (symbol, FeedChannel::Quote, venue),
            MarketData::Bars { symbol, venue, .. } => (symbol, FeedChannel::Bars, venue),
        };
        DemandKey { symbol: symbol.clone(), channel, venue: *venue }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum IngestEvent {
    Data { data: MarketData },
    Source { key: DemandKey, state: SourceState },
}
