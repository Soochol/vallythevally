use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, Market, SymbolCode, UnixSeconds};
use crate::orders::OrderSide;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EntryContextState {
    Measured,
    Approximate,
    InsufficientHistory,
    PriceBasisMismatch,
    SymbolNotCollected,
    BeforeCollection,
    CollectionGap,
    OutOfRetention,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EntrySource {
    Collected,
    BrokerMinute,
    Daily,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MarketCapBasis {
    CurrentShares,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryDaily {
    pub state: EntryContextState,
    pub day_open: Option<f64>,
    pub prev_open: Option<f64>,
    pub prev_close: Option<f64>,
    pub recent_closes: Vec<f64>,
    pub ma5: Option<f64>,
    pub ma20: Option<f64>,
    pub ma60: Option<f64>,
    pub ma120: Option<f64>,
    pub prev_ma20: Option<f64>,
    pub prev_ma60: Option<f64>,
    pub prev_ma120: Option<f64>,
    pub vah: Option<f64>,
    pub poc: Option<f64>,
    pub val: Option<f64>,
    pub high52w: Option<f64>,
    pub low52w: Option<f64>,
    pub high60d: Option<f64>,
    pub low60d: Option<f64>,
    pub low5d: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntrySize {
    pub state: EntryContextState,
    pub market_cap_won: Option<f64>,
    pub cap_basis: MarketCapBasis,
    pub avg_value_won20d: Option<f64>,
    pub market: Option<Market>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryVolume {
    pub state: EntryContextState,
    #[ts(type = "number | null")]
    pub prev_volume: Option<u64>,
    pub avg_volume20d: Option<f64>,
    pub intraday_state: EntryContextState,
    pub source: Option<EntrySource>,
    pub volume_to_entry: Option<f64>,
    pub prev_volume_to_same_time: Option<f64>,
    pub rank_state: EntryContextState,
    pub value_rank_to_entry: Option<u32>,
    pub ranked_stocks: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryBook {
    pub state: EntryContextState,
    #[ts(type = "number | null")]
    pub ask_total: Option<u64>,
    #[ts(type = "number | null")]
    pub bid_total: Option<u64>,
    #[ts(type = "[number, number][]")]
    pub asks: Vec<[u64; 2]>,
    #[ts(type = "[number, number][]")]
    pub bids: Vec<[u64; 2]>,
    #[ts(type = "number | null")]
    pub snapshot_age_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryIntraday {
    pub state: EntryContextState,
    pub source: Option<EntrySource>,
    pub high_to_entry: Option<f64>,
    pub low_to_entry: Option<f64>,
    pub vwap_to_entry: Option<f64>,
    pub value_won_to_entry: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryFlow {
    pub state: EntryContextState,
    pub source: Option<EntrySource>,
    pub program_net_won_to_entry: Option<f64>,
    pub program_net_won_last10m: Option<f64>,
    pub program_net_won_prev30m: Option<f64>,
    pub program_net_won_day: Option<f64>,
    pub value_won_day: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryMarket {
    pub state: EntryContextState,
    pub index_code: Option<String>,
    pub index_prev_close: Option<f64>,
    pub index_ma20: Option<f64>,
    pub index_ma5: Option<f64>,
    pub index_ma5_prev: Option<f64>,
    pub intraday_state: EntryContextState,
    pub source: Option<EntrySource>,
    pub index_change_pct_at_entry: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryContext {
    pub day: KstDate,
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub time: String,
    #[ts(type = "number")]
    pub price: u64,
    pub daily: EntryDaily,
    pub size: EntrySize,
    pub volume: EntryVolume,
    pub market: EntryMarket,
    pub intraday: EntryIntraday,
    pub flow: EntryFlow,
    pub book: EntryBook,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EntryContexts {
    pub account_ref: String,
    pub from: KstDate,
    pub to: KstDate,
    pub items: Vec<EntryContext>,
    #[ts(type = "number")]
    pub pending_days: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum DiagnosisTag {
    IcebergSupport,
    WhaleDivergence,
    SpoofChaseTrap,
    EarlyStopBeforeProgram,
    Neutral,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExecutionForensic {
    pub order_no: String,
    pub code: SymbolCode,
    pub name: String,
    pub side: OrderSide,
    pub time: String,
    pub fill_at: UnixSeconds,
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    pub collected: bool,
    pub diagnosis: DiagnosisTag,
    pub mfe_pct: Option<f64>,
    pub mae_pct: Option<f64>,
    #[ts(type = "number | null")]
    pub slippage_ticks: Option<i64>,
    pub pre_entry_cancel_rate_pct: Option<f64>,
    pub program_delta_million_won: Option<f64>,
    pub whale_net_delta_million_won: Option<f64>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExecutionForensics {
    pub date: String,
    pub account: Option<String>,
    pub items: Vec<ExecutionForensic>,
}
