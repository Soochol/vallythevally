use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{InvestorUnit, Period, Venue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum MarketQuery {
    Bars {
        symbol: String,
        venue: Option<Venue>,
        period: Period,
        #[ts(type = "number | null")]
        before: Option<i64>,
        limit: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(optional, as = "Option<bool>")]
        regular_hours: bool,
    },
    Trades {
        symbol: String,
        venue: Venue,
        limit: u32,
        pages: u32,
        #[ts(type = "number")]
        min_amount: u64,
    },
    OrderBook { symbol: String, venue: Venue },
    DaySummary { symbol: String, venue: Venue },
    KrxClose { symbol: String },
    Fundamentals { symbol: String },
    ProgramTrades {
        symbol: String,
        pages: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        cursor: Option<String>,
    },
    ForeignHoldings { symbol: String, from: String, to: String },
    InvestorNetShares { symbol: String, from: String, to: String },
    InvestorDays { symbol: String, from: String, to: String, unit: InvestorUnit },
    KiwoomThemes { period_days: u8, venue: Venue },
    KiwoomThemeMembers { code: String, period_days: u8, venue: Venue },
}
