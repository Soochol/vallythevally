use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Market, SymbolCode, SymbolKind, Venue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayAccess {
    pub available: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReplayVenueScope {
    #[default]
    Combined,
    KrxArchive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayCatalogItem {
    pub symbol: SymbolCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub market: Option<Market>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<SymbolKind>,
    pub native_days: u32,
    pub archive_days: u32,
    pub total_days: u32,
    pub latest_date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayCatalog {
    pub items: Vec<BookReplayCatalogItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayDays {
    pub symbol: SymbolCode,
    pub days: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub archive_days: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BookReplayCoverage {
    Collected,
    SymbolNotCollected,
    DayNotCollected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayBook {
    pub minute: u32,
    #[ts(type = "[number, number][]")]
    pub asks: Vec<[u64; 2]>,
    #[ts(type = "[number, number][]")]
    pub bids: Vec<[u64; 2]>,
    #[ts(type = "number")]
    pub total_ask: u64,
    #[ts(type = "number")]
    pub total_bid: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BookReplayResolution {
    Tick,
    MinuteOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplaySpanSummary {
    pub start_minute: u32,
    pub book_rows: u32,
    pub trade_rows: u32,
    pub program_rows: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayMinuteCheckpoint {
    pub minute: u32,
    #[ts(type = "number | null")]
    pub open: Option<u64>,
    #[ts(type = "number | null")]
    pub high: Option<u64>,
    #[ts(type = "number | null")]
    pub low: Option<u64>,
    #[ts(type = "number | null")]
    pub close: Option<u64>,
    #[ts(type = "number")]
    pub volume: u64,
    #[ts(type = "number")]
    pub cum_vol: u64,
    #[ts(type = "number")]
    pub cum_val: u64,
    #[ts(type = "number")]
    pub cum_buy_qty: u64,
    #[ts(type = "number")]
    pub cum_sell_qty: u64,
    #[ts(type = "number | null")]
    pub day_open: Option<u64>,
    #[ts(type = "number | null")]
    pub day_high: Option<u64>,
    #[ts(type = "number | null")]
    pub day_low: Option<u64>,
    #[ts(type = "number | null")]
    pub total_ask: Option<u64>,
    #[ts(type = "number | null")]
    pub total_bid: Option<u64>,
    #[ts(type = "number | null")]
    pub program_net_qty: Option<i64>,
    #[ts(type = "number | null")]
    pub program_net_amt_million: Option<i64>,
    pub single_price: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayMeta {
    pub symbol: SymbolCode,
    pub date: String,
    pub coverage: BookReplayCoverage,
    pub resolution: BookReplayResolution,
    pub span_minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number | null")]
    pub previous_close: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    #[ts(type = "[number, number][]")]
    pub covered: Vec<[u32; 2]>,
    #[ts(type = "[number, number][]")]
    pub gaps_ms: Vec<[i64; 2]>,
    pub spans: Vec<BookReplaySpanSummary>,
    pub minutes: Vec<BookReplayMinuteCheckpoint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayDay {
    pub symbol: SymbolCode,
    pub date: String,
    pub coverage: BookReplayCoverage,
    #[ts(type = "number | null")]
    pub previous_close: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    #[ts(type = "[number, number][]")]
    pub covered: Vec<[u32; 2]>,
    pub books: Vec<BookReplayBook>,
    #[ts(type = "[number, number, number, number][]")]
    pub trades: Vec<(u32, u32, u64, i64)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayTradesDay {
    pub symbol: SymbolCode,
    pub date: String,
    pub coverage: BookReplayCoverage,
    #[ts(type = "number | null")]
    pub previous_close: Option<u64>,
    pub nxt_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    #[ts(type = "[number, number][]")]
    pub gaps: Vec<[i64; 2]>,
    #[ts(type = "[number, number, number, number, number][]")]
    pub trades: Vec<(u32, u64, u64, i8, u8)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BookReplayTradeSide {
    Buy,
    Sell,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayTradeRow {
    pub second_of_day: u32,
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    pub side: BookReplayTradeSide,
    pub venue: Option<Venue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayTrades {
    pub symbol: SymbolCode,
    pub date: String,
    pub coverage: BookReplayCoverage,
    #[ts(type = "number | null")]
    pub previous_close: Option<u64>,
    pub venue: Venue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    #[ts(type = "[number, number][]")]
    pub gaps: Vec<[i64; 2]>,
    #[ts(type = "number")]
    pub cum_volume: u64,
    #[ts(type = "number")]
    pub cum_buy_qty: u64,
    #[ts(type = "number")]
    pub cum_sell_qty: u64,
    pub strength: Option<f64>,
    pub trades: Vec<BookReplayTradeRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayProgramRow {
    pub second_of_day: u32,
    #[ts(type = "number | null")]
    pub price: Option<u64>,
    #[ts(type = "number")]
    pub buy_qty: u64,
    #[ts(type = "number")]
    pub sell_qty: u64,
    #[ts(type = "number")]
    pub net_qty: i64,
    #[ts(type = "number")]
    pub net_qty_change: i64,
    #[ts(type = "number")]
    pub net_amount_million_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BookReplayProgramDay {
    pub symbol: SymbolCode,
    pub date: String,
    pub coverage: BookReplayCoverage,
    #[ts(type = "number | null")]
    pub previous_close: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    #[ts(type = "[number, number][]")]
    pub gaps: Vec<[i64; 2]>,
    pub rows: Vec<BookReplayProgramRow>,
}
