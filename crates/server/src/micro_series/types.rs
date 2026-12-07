use domain::KstDate;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, SymbolCode, UnixSeconds};
use crate::screener::store::DailyMicroProgramRow;
use crate::shared_data::micro_minutes::{ProgramMinuteBucket, TickMinuteBucket};

use super::WON_PER_MILLION;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MicroSeriesState {
    Ready,
    Disabled,
    NotCollected,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TickCvdPoint {
    pub t: UnixSeconds,
    pub whale_net_million_won: f64,
    pub large_net_million_won: f64,
    pub mid_net_million_won: f64,
    pub retail_net_million_won: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TickCvdPage {
    pub symbol: SymbolCode,
    pub period: api::Period,
    pub state: MicroSeriesState,
    pub points: Vec<TickCvdPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProgramSeriesPoint {
    pub t: UnixSeconds,
    pub net_buy_amount_million_won: f64,
    #[ts(type = "number")]
    pub net_buy_qty: i64,
    pub buy_amount_million_won: f64,
    pub sell_amount_million_won: f64,
    pub program_share_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub day_traded_million_won: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProgramSeriesPage {
    pub symbol: SymbolCode,
    pub period: api::Period,
    pub state: MicroSeriesState,
    pub points: Vec<ProgramSeriesPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchMicroRow {
    pub symbol: SymbolCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub program_net_million_won: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub whale_net_million_won: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchMicroPage {
    pub state: MicroSeriesState,
    pub rows: Vec<WatchMicroRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VolumeProfileBin {
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub buy_vol: u64,
    #[ts(type = "number")]
    pub sell_vol: u64,
    #[ts(type = "number")]
    pub total_vol: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VolumeProfilePage {
    pub symbol: SymbolCode,
    pub state: MicroSeriesState,
    pub bins: Vec<VolumeProfileBin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub poc_price: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub vah_price: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub val_price: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TapeVelocityPoint {
    pub t: UnixSeconds,
    pub tps: f64,
    pub turnover_million_won: f64,
    pub buy_ratio_pct: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub strength: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TapeVelocityPage {
    pub symbol: SymbolCode,
    pub period: api::Period,
    pub state: MicroSeriesState,
    pub points: Vec<TapeVelocityPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ForeignBrokerSeriesPoint {
    pub t: UnixSeconds,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub foreign_est_net_qty: Option<i64>,
    #[ts(type = "number")]
    pub top5_foreign_net_qty: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ForeignBrokerSeriesPage {
    pub symbol: SymbolCode,
    pub period: api::Period,
    pub state: MicroSeriesState,
    pub points: Vec<ForeignBrokerSeriesPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DailyProgramInput {
    pub date: KstDate,
    pub net_buy_amount_million_won: f64,
    pub net_buy_qty: i64,
    pub buy_amount_million_won: f64,
    pub sell_amount_million_won: f64,
    pub program_share_pct: Option<f64>,
    pub day_traded_million_won: Option<f64>,
}

impl DailyProgramInput {
    pub fn from_daily_micro(row: DailyMicroProgramRow) -> Self {
        let program_share_pct = (row.program_share_bps > 0)
            .then(|| (f64::from(row.program_share_bps) / 100.0).clamp(0.0, 100.0));
        Self {
            date: row.date,
            net_buy_amount_million_won: row.program_net_won as f64 / WON_PER_MILLION,
            net_buy_qty: 0,
            buy_amount_million_won: 0.0,
            sell_amount_million_won: 0.0,
            program_share_pct,
            day_traded_million_won: None,
        }
    }

    pub fn from_kiwoom_day(row: &api::StockProgramDailyDay) -> Self {
        let buy_million = row.buy_amount_million_won as f64;
        let sell_million = row.sell_amount_million_won as f64;
        let day_traded_won = u128::from(row.close_won).saturating_mul(u128::from(row.volume));
        let (program_share_pct, day_traded_million_won) = if day_traded_won > 0 {
            let total_million = day_traded_won as f64 / WON_PER_MILLION;
            let share = (((buy_million + sell_million) / total_million) * 100.0).clamp(0.0, 100.0);
            (Some(share), Some(total_million))
        } else {
            (None, None)
        };
        Self {
            date: row.day.0,
            net_buy_amount_million_won: row.net_buy_amount_million_won as f64,
            net_buy_qty: row.net_buy_qty,
            buy_amount_million_won: buy_million,
            sell_amount_million_won: sell_million,
            program_share_pct,
            day_traded_million_won,
        }
    }

    pub fn from_live_day(
        date: KstDate,
        program_minutes: &[ProgramMinuteBucket],
        tick_minutes: &[TickMinuteBucket],
    ) -> Option<Self> {
        let last = program_minutes.last()?;
        let buy_million = last.buy_amount_million_won as f64;
        let sell_million = last.sell_amount_million_won as f64;
        let total_traded_won: u128 = tick_minutes.iter().map(|bucket| bucket.total_traded_won).sum();
        let (program_share_pct, day_traded_million_won) = if total_traded_won > 0 {
            let total_million = total_traded_won as f64 / WON_PER_MILLION;
            let share = (((buy_million + sell_million) / total_million) * 100.0).clamp(0.0, 100.0);
            (Some(share), Some(total_million))
        } else {
            (None, None)
        };
        Some(Self {
            date,
            net_buy_amount_million_won: last.net_buy_amount_million_won as f64,
            net_buy_qty: last.net_buy_qty,
            buy_amount_million_won: buy_million,
            sell_amount_million_won: sell_million,
            program_share_pct,
            day_traded_million_won,
        })
    }
}
