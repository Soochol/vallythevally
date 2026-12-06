mod daily_cache;
mod summary_store;
pub use daily_cache::DailyProgramCache;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::HeaderName;
use axum::response::{IntoResponse, Json, Response};
use axum::routing::get;
use axum::{Extension, Router};
use domain::{KstDate, KstTime, Period, StockCode, Symbol, TimeOfDay};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, ApiErrorCode, BrokerDaySource, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::collected::kind::{CollectedProgramRow, CollectedTradeTick};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::stream::TradeSide;
use crate::market_source::{DayRange, OverviewFeature, Priority, SourceError};
use crate::screener::store::DailyMicroProgramRow;
use crate::shared_data::CollectorPaths;
use crate::shared_data::micro_minutes::{DayBounds, StockMinuteFolder};
use daily_cache::DEFAULT_DAILY_LOOKBACK_DAYS;
use summary_store::{DaySummary, SummaryColumns, SummaryLoadError};

pub const MID_MIN_WON: u64 = 5_000_000;
pub const LARGE_MIN_WON: u64 = 30_000_000;
pub const WHALE_MIN_WON: u64 = 100_000_000;
pub const MAX_RANGE_DAYS: i64 = 31;
pub const MAX_WATCH_MICRO_SYMBOLS: usize = 200;
pub const MAX_UNIX_SECS: i64 = 253_402_300_799;

const WON_PER_MILLION: f64 = 1_000_000.0;
const TRADING_DAY_MINUTES: i64 = 720;
const CACHE_CAPACITY: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TickTier {
    Retail,
    Mid,
    Large,
    Whale,
}

pub fn classify_tick_tier(value_won: u64) -> TickTier {
    if value_won >= WHALE_MIN_WON {
        TickTier::Whale
    } else if value_won >= LARGE_MIN_WON {
        TickTier::Large
    } else if value_won >= MID_MIN_WON {
        TickTier::Mid
    } else {
        TickTier::Retail
    }
}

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BrokerMinuteBucket {
    pub minute_unix: i64,
    pub foreign_est_net_qty: Option<i64>,
    pub top5_foreign_net_qty: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TickMinuteBucket {
    pub minute_unix: i64,
    pub whale_won: i128,
    pub large_won: i128,
    pub mid_won: i128,
    pub retail_won: i128,
    pub total_traded_won: u128,
    pub tick_count: u64,
    pub buy_vol: u64,
    pub sell_vol: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramMinuteBucket {
    pub minute_unix: i64,
    pub net_buy_amount_million_won: i64,
    pub net_buy_qty: i64,
    pub buy_amount_million_won: u64,
    pub sell_amount_million_won: u64,
}

pub fn bucket_ticks_by_minute(date: KstDate, ticks: &[CollectedTradeTick]) -> Vec<TickMinuteBucket> {
    if ticks.is_empty() {
        return Vec::new();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    for tick in ticks {
        folder.add_tick(bounds.minute_from_hhmmss(tick.hhmmss), tick.price_won, tick.signed_qty.unsigned_abs(), tick.side());
    }
    folder.into_tick_buckets(bounds)
}

fn merge_tick_minutes(date: KstDate, existing: &[TickMinuteBucket], added: &[CollectedTradeTick]) -> Vec<TickMinuteBucket> {
    if added.is_empty() {
        return existing.to_vec();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    folder.seed_tick_buckets(bounds, existing);
    for tick in added {
        folder.add_tick(bounds.minute_from_hhmmss(tick.hhmmss), tick.price_won, tick.signed_qty.unsigned_abs(), tick.side());
    }
    folder.into_tick_buckets(bounds)
}

pub fn bucket_program_by_minute(date: KstDate, rows: &[CollectedProgramRow]) -> Vec<ProgramMinuteBucket> {
    if rows.is_empty() {
        return Vec::new();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    for row in rows {
        folder.set_program_raw(
            bounds.minute_from_hhmmss(row.hhmmss),
            row.net_buy_qty,
            row.net_buy_amount_million_won,
            row.buy_amount_million_won,
            row.sell_amount_million_won,
        );
    }
    folder.into_program_buckets(bounds)
}

fn merge_program_minutes(date: KstDate, existing: &[ProgramMinuteBucket], added: &[CollectedProgramRow]) -> Vec<ProgramMinuteBucket> {
    if added.is_empty() {
        return existing.to_vec();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    folder.seed_program_buckets(bounds, existing);
    for row in added {
        folder.set_program_raw(
            bounds.minute_from_hhmmss(row.hhmmss),
            row.net_buy_qty,
            row.net_buy_amount_million_won,
            row.buy_amount_million_won,
            row.sell_amount_million_won,
        );
    }
    folder.into_program_buckets(bounds)
}

const FOREIGN_BROKER_KEYWORDS: &[&str] = &[
    "모건",
    "모간",
    "JP모간",
    "제이피모간",
    "골드만",
    "메릴",
    "UBS",
    "유비에스",
    "씨티",
    "CLSA",
    "HSBC",
    "노무라",
    "맥쿼리",
    "다이와",
    "도이치",
    "BNP",
    "SG",
    "소시에테",
    "제프리스",
    "바클레이",
    "크레디트",
    "CS",
    "홍콩상하이",
    "미즈호",
    "스탠다드",
    "CIMB",
];

pub fn is_foreign_broker_name(name: &str) -> bool {
    let normalized: String = name
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '.')
        .collect::<String>()
        .to_uppercase();
    FOREIGN_BROKER_KEYWORDS.iter().any(|kw| normalized.contains(kw))
}

pub fn top5_foreign_net_qty(snapshot: &api::FeedBrokers) -> i64 {
    let buy: i128 = snapshot
        .buys
        .iter()
        .filter(|entry| is_foreign_broker_name(&entry.name))
        .map(|entry| i128::from(entry.qty))
        .sum();
    let sell: i128 = snapshot
        .sells
        .iter()
        .filter(|entry| is_foreign_broker_name(&entry.name))
        .map(|entry| i128::from(entry.qty))
        .sum();
    (buy - sell).clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

pub fn bucket_brokers_by_minute(date: KstDate, snapshots: &[api::FeedBrokers]) -> Vec<BrokerMinuteBucket> {
    if snapshots.is_empty() {
        return Vec::new();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    for snapshot in snapshots {
        if let Some(minute_idx) = bounds.minute_from_unix_sec(snapshot.t.0) {
            folder.add_broker(minute_idx, snapshot.foreign_est_net_qty, top5_foreign_net_qty(snapshot));
        }
    }
    folder.into_broker_buckets(bounds)
}

fn merge_broker_minutes(date: KstDate, existing: &[BrokerMinuteBucket], added: &[api::FeedBrokers]) -> Vec<BrokerMinuteBucket> {
    if added.is_empty() {
        return existing.to_vec();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    folder.seed_broker_buckets(bounds, existing);
    for snapshot in added {
        if let Some(minute_idx) = bounds.minute_from_unix_sec(snapshot.t.0) {
            folder.add_broker(minute_idx, snapshot.foreign_est_net_qty, top5_foreign_net_qty(snapshot));
        }
    }
    folder.into_broker_buckets(bounds)
}

pub fn rollup_foreign_broker_day(
    minutes: &[BrokerMinuteBucket],
    period_secs: i64,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<ForeignBrokerSeriesPoint> {
    if minutes.is_empty() || period_secs <= 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut idx = 0usize;
    while idx < minutes.len() {
        let bar_t = bucket_start(minutes[idx].minute_unix, period_secs);
        let mut last = minutes[idx];
        idx += 1;
        while idx < minutes.len() && bucket_start(minutes[idx].minute_unix, period_secs) == bar_t {
            let next = minutes[idx];
            last = BrokerMinuteBucket {
                minute_unix: next.minute_unix,
                foreign_est_net_qty: next.foreign_est_net_qty.or(last.foreign_est_net_qty),
                top5_foreign_net_qty: next.top5_foreign_net_qty,
            };
            idx += 1;
        }
        if in_requested_range(bar_t, from, to, period_secs) {
            out.push(ForeignBrokerSeriesPoint {
                t: UnixSeconds(bar_t),
                foreign_est_net_qty: last.foreign_est_net_qty,
                top5_foreign_net_qty: last.top5_foreign_net_qty,
            });
        }
    }
    out
}

pub fn aggregate_foreign_broker_day(
    date: KstDate,
    snapshots: &[api::FeedBrokers],
    period: Period,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<ForeignBrokerSeriesPoint> {
    let Some(period_secs) = period_seconds(period) else {
        return Vec::new();
    };
    let minutes = bucket_brokers_by_minute(date, snapshots);
    rollup_foreign_broker_day(&minutes, period_secs, from, to)
}

pub fn period_seconds(period: Period) -> Option<i64> {
    period.minutes().map(|minutes| minutes * 60)
}

fn bucket_start(unix_sec: i64, period_secs: i64) -> i64 {
    unix_sec.div_euclid(period_secs) * period_secs
}

fn in_requested_range(bucket_t: i64, from: Option<i64>, to: Option<i64>, period_secs: i64) -> bool {
    if let Some(start) = from
        && bucket_t < bucket_start(start, period_secs)
    {
        return false;
    }
    if let Some(end) = to
        && bucket_t > end
    {
        return false;
    }
    true
}

pub fn rollup_tick_cvd_day(minutes: &[TickMinuteBucket], period_secs: i64, from: Option<i64>, to: Option<i64>) -> Vec<TickCvdPoint> {
    if minutes.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut cum_whale: i128 = 0;
    let mut cum_large: i128 = 0;
    let mut cum_mid: i128 = 0;
    let mut cum_retail: i128 = 0;
    let mut idx = 0usize;
    while idx < minutes.len() {
        let bar_t = bucket_start(minutes[idx].minute_unix, period_secs);
        while idx < minutes.len() && bucket_start(minutes[idx].minute_unix, period_secs) == bar_t {
            let bucket = &minutes[idx];
            cum_whale += bucket.whale_won;
            cum_large += bucket.large_won;
            cum_mid += bucket.mid_won;
            cum_retail += bucket.retail_won;
            idx += 1;
        }
        if in_requested_range(bar_t, from, to, period_secs) {
            out.push(TickCvdPoint {
                t: UnixSeconds(bar_t),
                whale_net_million_won: cum_whale as f64 / WON_PER_MILLION,
                large_net_million_won: cum_large as f64 / WON_PER_MILLION,
                mid_net_million_won: cum_mid as f64 / WON_PER_MILLION,
                retail_net_million_won: cum_retail as f64 / WON_PER_MILLION,
            });
        }
    }
    out
}

pub fn aggregate_tick_cvd_day(
    date: KstDate,
    ticks: &[CollectedTradeTick],
    period: Period,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<TickCvdPoint> {
    let Some(period_secs) = period_seconds(period) else {
        return Vec::new();
    };
    let minutes = bucket_ticks_by_minute(date, ticks);
    rollup_tick_cvd_day(&minutes, period_secs, from, to)
}

pub fn rollup_program_day(
    program_minutes: &[ProgramMinuteBucket],
    tick_minutes: &[TickMinuteBucket],
    period_secs: i64,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<ProgramSeriesPoint> {
    if program_minutes.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut tick_idx = 0usize;
    let mut cum_traded_won: u128 = 0;
    let mut idx = 0usize;
    while idx < program_minutes.len() {
        let bar_t = bucket_start(program_minutes[idx].minute_unix, period_secs);
        let mut last = program_minutes[idx];
        idx += 1;
        while idx < program_minutes.len() && bucket_start(program_minutes[idx].minute_unix, period_secs) == bar_t {
            last = program_minutes[idx];
            idx += 1;
        }
        let bar_end_exclusive = bar_t + period_secs;
        while tick_idx < tick_minutes.len() && tick_minutes[tick_idx].minute_unix < bar_end_exclusive {
            cum_traded_won += tick_minutes[tick_idx].total_traded_won;
            tick_idx += 1;
        }
        if in_requested_range(bar_t, from, to, period_secs) {
            let buy_million = last.buy_amount_million_won as f64;
            let sell_million = last.sell_amount_million_won as f64;
            let (program_share_pct, day_traded_million_won) = if cum_traded_won > 0 {
                let total_million = cum_traded_won as f64 / WON_PER_MILLION;
                (Some((((buy_million + sell_million) / total_million) * 100.0).clamp(0.0, 100.0)), Some(total_million))
            } else {
                (None, None)
            };
            out.push(ProgramSeriesPoint {
                t: UnixSeconds(bar_t),
                net_buy_amount_million_won: last.net_buy_amount_million_won as f64,
                net_buy_qty: last.net_buy_qty,
                buy_amount_million_won: buy_million,
                sell_amount_million_won: sell_million,
                program_share_pct,
                day_traded_million_won,
            });
        }
    }
    out
}

pub fn aggregate_program_day(
    date: KstDate,
    rows: &[CollectedProgramRow],
    ticks: &[CollectedTradeTick],
    period: Period,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<ProgramSeriesPoint> {
    let Some(period_secs) = period_seconds(period) else {
        return Vec::new();
    };
    let program_minutes = bucket_program_by_minute(date, rows);
    let tick_minutes = bucket_ticks_by_minute(date, ticks);
    rollup_program_day(&program_minutes, &tick_minutes, period_secs, from, to)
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

#[derive(Default)]
struct DailyBucketAcc {
    net_buy_amount_million_won: f64,
    net_buy_qty: i64,
    buy_amount_million_won: f64,
    sell_amount_million_won: f64,
    share_pct_sum: f64,
    share_pct_count: u32,
    day_traded_sum: f64,
    has_day_traded: bool,
}

pub fn rollup_program_daily_bars(rows: &[DailyProgramInput], period: Period) -> Vec<ProgramSeriesPoint> {
    if rows.is_empty() || period.is_intraday() {
        return Vec::new();
    }
    let mut buckets: BTreeMap<i64, DailyBucketAcc> = BTreeMap::new();
    for row in rows {
        let bucket_t = period.bucket(KstTime::from_kst_civil(row.date, TimeOfDay::MIDNIGHT)).start().unix();
        let entry = buckets.entry(bucket_t).or_default();
        entry.net_buy_amount_million_won += row.net_buy_amount_million_won;
        entry.net_buy_qty += row.net_buy_qty;
        entry.buy_amount_million_won += row.buy_amount_million_won;
        entry.sell_amount_million_won += row.sell_amount_million_won;
        if let Some(pct) = row.program_share_pct {
            entry.share_pct_sum += pct;
            entry.share_pct_count += 1;
        }
        if let Some(traded) = row.day_traded_million_won {
            entry.day_traded_sum += traded;
            entry.has_day_traded = true;
        }
    }
    buckets
        .into_iter()
        .map(|(bucket_t, acc)| ProgramSeriesPoint {
            t: UnixSeconds(bucket_t),
            net_buy_amount_million_won: acc.net_buy_amount_million_won,
            net_buy_qty: acc.net_buy_qty,
            buy_amount_million_won: acc.buy_amount_million_won,
            sell_amount_million_won: acc.sell_amount_million_won,
            program_share_pct: (acc.share_pct_count > 0)
                .then(|| (acc.share_pct_sum / f64::from(acc.share_pct_count)).clamp(0.0, 100.0)),
            day_traded_million_won: acc.has_day_traded.then_some(acc.day_traded_sum),
        })
        .collect()
}

type CacheKey = (String, String);

struct CachedDay<V> {
    cursor: String,
    buckets: Arc<Vec<V>>,
}

struct DayLru<V> {
    entries: HashMap<CacheKey, CachedDay<V>>,
    order: VecDeque<CacheKey>,
}

impl<V> DayLru<V> {
    fn new() -> Self {
        Self { entries: HashMap::new(), order: VecDeque::new() }
    }

    fn peek(&self, key: &CacheKey) -> Option<(String, Arc<Vec<V>>)> {
        self.entries.get(key).map(|entry| (entry.cursor.clone(), Arc::clone(&entry.buckets)))
    }

    fn insert(&mut self, key: CacheKey, cursor: String, buckets: Arc<Vec<V>>) {
        if self.entries.contains_key(&key) {
            self.order.retain(|existing| existing != &key);
        } else if self.order.len() >= CACHE_CAPACITY
            && let Some(evicted) = self.order.pop_front()
        {
            self.entries.remove(&evicted);
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, CachedDay { cursor, buckets });
    }
}

pub struct MicroSeriesCache {
    ticks: Mutex<DayLru<TickMinuteBucket>>,
    program: Mutex<DayLru<ProgramMinuteBucket>>,
    brokers: Mutex<DayLru<BrokerMinuteBucket>>,
    summary_queries: AtomicU64,
}

impl Default for MicroSeriesCache {
    fn default() -> Self {
        Self::new()
    }
}

impl MicroSeriesCache {
    pub fn new() -> Self {
        Self {
            ticks: Mutex::new(DayLru::new()),
            program: Mutex::new(DayLru::new()),
            brokers: Mutex::new(DayLru::new()),
            summary_queries: AtomicU64::new(0),
        }
    }

    pub fn summary_query_count(&self) -> u64 {
        self.summary_queries.load(Ordering::Relaxed)
    }

    async fn load_closed_summaries(
        &self,
        st: &impl CollectedHost,
        paths: &CollectorPaths,
        stock: StockCode,
        dates: &[KstDate],
        today: KstDate,
        columns: SummaryColumns,
    ) -> Result<BTreeMap<KstDate, DaySummary>, ApiFailure> {
        let max_raw_days = st.source_budget().collected_days(MAX_RANGE_DAYS);
        let closed_dates: Vec<KstDate> = dates.iter().copied().filter(|&date| date < today).collect();
        summary_store::load_closed_summaries(
            st.services().collected.store(),
            paths.shared_dir(),
            stock,
            &closed_dates,
            columns,
            max_raw_days,
            &self.summary_queries,
        )
        .await
        .map_err(|err| match err {
            SummaryLoadError::RawLimitExceeded => {
                ApiFailure::bad_request(format!("요약이 없는 닫힌 날 조회는 {max_raw_days}일까지입니다"))
            }
            SummaryLoadError::Io(detail) => internal_error("분 요약 자료를 읽지 못했습니다", detail),
        })
    }

    async fn load_tick_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<TickMinuteBucket>>), String> {
        let key = (stock.as_str().to_owned(), date_str.to_owned());
        let cached = self.ticks.lock().expect("micro ticks cache").peek(&key);
        let after = cached.as_ref().map(|(cursor, _)| cursor.as_str());
        let slice = st.services().collected.ticks_day(paths, stock, date, date_str, after, now).await?;
        if slice.source == BrokerDaySource::None {
            return Ok((false, Arc::new(Vec::new())));
        }
        if !slice.reset
            && let Some((_, prev_buckets)) = cached
        {
            if slice.snapshots.is_empty() {
                return Ok((true, prev_buckets));
            }
            let merged = Arc::new(merge_tick_minutes(date, &prev_buckets, &slice.snapshots));
            self.ticks.lock().expect("micro ticks cache").insert(key, slice.cursor, Arc::clone(&merged));
            return Ok((true, merged));
        }
        let built = Arc::new(bucket_ticks_by_minute(date, &slice.snapshots));
        self.ticks.lock().expect("micro ticks cache").insert(key, slice.cursor, Arc::clone(&built));
        Ok((true, built))
    }

    async fn load_program_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<ProgramMinuteBucket>>), String> {
        let key = (stock.as_str().to_owned(), date_str.to_owned());
        let cached = self.program.lock().expect("micro program cache").peek(&key);
        let after = cached.as_ref().map(|(cursor, _)| cursor.as_str());
        let slice = st.services().collected.program_day(paths, stock, date, date_str, after, now).await?;
        if slice.source == BrokerDaySource::None {
            return Ok((false, Arc::new(Vec::new())));
        }
        if !slice.reset
            && let Some((_, prev_buckets)) = cached
        {
            if slice.snapshots.is_empty() {
                return Ok((true, prev_buckets));
            }
            let merged = Arc::new(merge_program_minutes(date, &prev_buckets, &slice.snapshots));
            self.program.lock().expect("micro program cache").insert(key, slice.cursor, Arc::clone(&merged));
            return Ok((true, merged));
        }
        let built = Arc::new(bucket_program_by_minute(date, &slice.snapshots));
        self.program.lock().expect("micro program cache").insert(key, slice.cursor, Arc::clone(&built));
        Ok((true, built))
    }

    async fn load_broker_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<BrokerMinuteBucket>>), String> {
        let key = (stock.as_str().to_owned(), date_str.to_owned());
        let cached = self.brokers.lock().expect("micro brokers cache").peek(&key);
        let after = cached.as_ref().map(|(cursor, _)| cursor.as_str());
        let slice = st.services().collected.broker_day(paths, stock, date, date_str, after, now).await?;
        if slice.source == BrokerDaySource::None {
            return Ok((false, Arc::new(Vec::new())));
        }
        if !slice.reset
            && let Some((_, prev_buckets)) = cached
        {
            if slice.snapshots.is_empty() {
                return Ok((true, prev_buckets));
            }
            let merged = Arc::new(merge_broker_minutes(date, &prev_buckets, &slice.snapshots));
            self.brokers.lock().expect("micro brokers cache").insert(key, slice.cursor, Arc::clone(&merged));
            return Ok((true, merged));
        }
        let built = Arc::new(bucket_brokers_by_minute(date, &slice.snapshots));
        self.brokers.lock().expect("micro brokers cache").insert(key, slice.cursor, Arc::clone(&built));
        Ok((true, built))
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    routes_with_cache(Arc::new(MicroSeriesCache::new()))
}

pub fn routes_with_cache<H: CollectedHost>(cache: Arc<MicroSeriesCache>) -> Router<Arc<H>> {
    routes_except_program_series::<H>().route("/api/symbols/{code}/program-series", get(program_series::<H>)).layer(Extension(cache))
}

pub struct SplitRoutes<H> {
    pub others: Router<Arc<H>>,
    pub program_series: Router<Arc<H>>,
}

pub fn routes_split_for<H: CollectedHost>() -> SplitRoutes<H> {
    let cache = Arc::new(MicroSeriesCache::new());
    SplitRoutes {
        others: routes_except_program_series::<H>().layer(Extension(cache.clone())),
        program_series: Router::new().route("/api/symbols/{code}/program-series", get(program_series::<H>)).layer(Extension(cache)),
    }
}

pub const ANSWERED_BY_KIWOOM: HeaderName = HeaderName::from_static("x-tikk-answered-by-kiwoom");

enum ProgramAnswer {
    FromKiwoom(ProgramSeriesPage),
    Local(ProgramSeriesPage),
}

impl IntoResponse for ProgramAnswer {
    fn into_response(self) -> Response {
        match self {
            ProgramAnswer::FromKiwoom(page) => ([(ANSWERED_BY_KIWOOM, "1")], Json(page)).into_response(),
            ProgramAnswer::Local(page) => Json(page).into_response(),
        }
    }
}

pub fn asks_for_daily_program(q: &HashMap<String, String>) -> bool {
    q.get("period").and_then(|raw| Period::parse(raw).ok()).is_some_and(|period| period_seconds(period).is_none())
}

fn routes_except_program_series<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/tick-cvd", get(tick_cvd::<H>))
        .route("/api/symbols/{code}/volume-profile", get(volume_profile::<H>))
        .route("/api/symbols/{code}/tape-velocity", get(tape_velocity::<H>))
        .route("/api/symbols/{code}/foreign-broker-series", get(foreign_broker_series::<H>))
        .route("/api/watch/micro", get(watch_micro::<H>))
}

struct MicroQuery {
    stock: StockCode,
    period: Period,
    period_secs: i64,
    from: Option<i64>,
    to: Option<i64>,
}

enum ProgramPeriod {
    Intraday { period: Period, period_secs: i64 },
    DailyOrHigher(Period),
}

struct ProgramQuery {
    stock: StockCode,
    period: ProgramPeriod,
    from: Option<i64>,
    to: Option<i64>,
}

fn parse_stock_and_period(code: &str, q: &HashMap<String, String>) -> Result<(StockCode, Period, Option<i64>, Option<i64>), ApiFailure> {
    let symbol = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(format!("{e}: {code}")))?;
    let Symbol::Stock(stock) = symbol else {
        return Err(ApiFailure::bad_request(format!("지수는 미세 수급 지표를 지원하지 않습니다: {code}")));
    };
    let period_raw = q.get("period").ok_or_else(|| ApiFailure::bad_request("period가 필요합니다"))?;
    let period = Period::parse(period_raw).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let from = parse_optional_unix(q, "from")?;
    let to = parse_optional_unix(q, "to")?;
    if let (Some(start), Some(end)) = (from, to)
        && start > end
    {
        return Err(ApiFailure::bad_request("from은 to보다 늦을 수 없습니다"));
    }
    Ok((stock, period, from, to))
}

fn estimated_intraday_points(span_days: i64, period_secs: i64) -> i64 {
    let period_minutes = (period_secs / 60).max(1);
    let points_per_day = (TRADING_DAY_MINUTES / period_minutes).max(1);
    span_days.saturating_mul(points_per_day)
}

fn validate_intraday_points(from: Option<i64>, to: Option<i64>, period_secs: i64, max_points: i64) -> Result<(), ApiFailure> {
    if let (Some(start), Some(end)) = (from, to) {
        let from_date = KstTime::from_unix(start).kst_date();
        let to_date = KstTime::from_unix(end).kst_date();
        let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
        if estimated_intraday_points(span, period_secs) > max_points {
            return Err(ApiFailure::bad_request(format!("조회 범위는 어림 {max_points}점까지입니다")));
        }
    }
    Ok(())
}

fn validate_intraday_span(from: Option<i64>, to: Option<i64>, max_days: i64) -> Result<(), ApiFailure> {
    if let (Some(start), Some(end)) = (from, to) {
        let from_date = KstTime::from_unix(start).kst_date();
        let to_date = KstTime::from_unix(end).kst_date();
        let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
        if span > max_days {
            return Err(ApiFailure::bad_request(format!("조회 범위는 {max_days}일까지입니다")));
        }
    }
    Ok(())
}

fn parse_query(code: &str, q: &HashMap<String, String>, max_points: i64) -> Result<MicroQuery, ApiFailure> {
    let (stock, period, from, to) = parse_stock_and_period(code, q)?;
    let Some(period_secs) = period_seconds(period) else {
        let period_raw = q.get("period").map(String::as_str).unwrap_or("");
        return Err(ApiFailure::bad_request(format!("분봉 주기만 지원합니다: {period_raw}")));
    };
    validate_intraday_points(from, to, period_secs, max_points)?;
    Ok(MicroQuery { stock, period, period_secs, from, to })
}

fn parse_program_query(code: &str, q: &HashMap<String, String>, max_points: i64) -> Result<ProgramQuery, ApiFailure> {
    let (stock, period, from, to) = parse_stock_and_period(code, q)?;
    let period = match period_seconds(period) {
        Some(period_secs) => {
            validate_intraday_points(from, to, period_secs, max_points)?;
            ProgramPeriod::Intraday { period, period_secs }
        }
        None => ProgramPeriod::DailyOrHigher(period),
    };
    Ok(ProgramQuery { stock, period, from, to })
}

fn daily_date_bounds(period: Period, from: Option<i64>, to: Option<i64>) -> (Option<KstDate>, Option<KstDate>) {
    let from_date = from.map(|s| period.bucket(KstTime::from_unix(s)).start().kst_date());
    let to_date = to.map(|s| period.bucket(KstTime::from_unix(s)).end().kst_date().add_days(-1));
    (from_date, to_date)
}

fn parse_optional_unix(q: &HashMap<String, String>, name: &str) -> Result<Option<i64>, ApiFailure> {
    q.get(name)
        .filter(|raw| !raw.is_empty())
        .map(|raw| {
            raw.parse::<i64>()
                .ok()
                .filter(|secs| (0..=MAX_UNIX_SECS).contains(secs))
                .ok_or_else(|| ApiFailure::bad_request(format!("{name}는 0~{MAX_UNIX_SECS} 사이 Unix 초여야 합니다: {raw}")))
        })
        .transpose()
}

fn paths_enabled(paths: &CollectorPaths) -> bool {
    paths.hoga_dir().is_some() || paths.shared_dir().is_some()
}

fn date_range(from: KstDate, to: KstDate) -> Vec<KstDate> {
    let span = to.days_since_epoch() - from.days_since_epoch() + 1;
    (0..span).map(|offset| from.add_days(offset)).collect()
}

fn explicit_dates_by_points(
    from: Option<i64>,
    to: Option<i64>,
    now: KstTime,
    period_secs: i64,
    max_points: i64,
) -> Result<Option<Vec<KstDate>>, ApiFailure> {
    match (from, to) {
        (Some(start), Some(end)) => Ok(Some(date_range(KstTime::from_unix(start).kst_date(), KstTime::from_unix(end).kst_date()))),
        (Some(start), None) => {
            let from_date = KstTime::from_unix(start).kst_date();
            let today = now.kst_date();
            let to_date = if from_date <= today { today } else { from_date };
            let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
            if estimated_intraday_points(span, period_secs) > max_points {
                return Err(ApiFailure::bad_request(format!("조회 범위는 어림 {max_points}점까지입니다")));
            }
            Ok(Some(date_range(from_date, to_date)))
        }
        (None, Some(end)) => Ok(Some(vec![KstTime::from_unix(end).kst_date()])),
        (None, None) => Ok(None),
    }
}

fn explicit_dates(from: Option<i64>, to: Option<i64>, now: KstTime, max_days: i64) -> Result<Option<Vec<KstDate>>, ApiFailure> {
    match (from, to) {
        (Some(start), Some(end)) => Ok(Some(date_range(KstTime::from_unix(start).kst_date(), KstTime::from_unix(end).kst_date()))),
        (Some(start), None) => {
            let from_date = KstTime::from_unix(start).kst_date();
            let today = now.kst_date();
            let to_date = if from_date <= today { today } else { from_date };
            let span = to_date.days_since_epoch() - from_date.days_since_epoch() + 1;
            if span > max_days {
                return Err(ApiFailure::bad_request(format!("조회 범위는 {max_days}일까지입니다")));
            }
            Ok(Some(date_range(from_date, to_date)))
        }
        (None, Some(end)) => Ok(Some(vec![KstTime::from_unix(end).kst_date()])),
        (None, None) => Ok(None),
    }
}

fn format_yyyymmdd(date: KstDate) -> String {
    format!("{:04}{:02}{:02}", date.year(), date.month(), date.day())
}

fn symbol_code(stock: StockCode) -> SymbolCode {
    SymbolCode(Symbol::Stock(stock).as_wire())
}

fn internal_error(context: &str, detail: impl std::fmt::Display) -> ApiFailure {
    tracing::error!(reason = %detail, "{context}");
    ApiFailure::new(ApiErrorCode::Internal, context)
}

async fn tick_cvd<H: CollectedHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<MicroSeriesCache>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<TickCvdPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let max_points = st.source_budget().micro_series_points();
        let query = parse_query(&code, &q, max_points)?;
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(TickCvdPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state: MicroSeriesState::Disabled,
                points: Vec::new(),
            }));
        }
        let now = st.clock().now();
        let dates = match explicit_dates_by_points(query.from, query.to, now, query.period_secs, max_points)? {
            Some(dates) => dates,
            None => {
                let available = st.services()
                    .collected
                    .ticks_days(paths.clone(), query.stock, now)
                    .await
                    .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
                let Some(latest_str) = available.last() else {
                    return Ok(Json(TickCvdPage {
                        symbol: symbol_code(query.stock),
                        period: query.period.into(),
                        state: MicroSeriesState::NotCollected,
                        points: Vec::new(),
                    }));
                };
                let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                    return Err(internal_error("체결 수집 날짜 형식이 잘못되었습니다", latest_str));
                };
                vec![latest]
            }
        };
        let summaries = cache
            .load_closed_summaries(st, &paths, query.stock, &dates, now.kst_date(), SummaryColumns::Ticks)
            .await?;
        let mut any_collected = false;
        let mut points = Vec::new();
        for date in dates {
            match summaries.get(&date) {
                Some(DaySummary::Ready(buckets)) => {
                    if !buckets.ticks.is_empty() {
                        any_collected = true;
                        points.extend(rollup_tick_cvd_day(&buckets.ticks, query.period_secs, query.from, query.to));
                    }
                }
                Some(DaySummary::NoSummary) | None => {
                    let date_str = format_yyyymmdd(date);
                    let (collected, minutes) = cache
                        .load_tick_minutes(st, paths.clone(), query.stock, date, &date_str, now)
                        .await
                        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
                    if collected {
                        any_collected = true;
                        points.extend(rollup_tick_cvd_day(&minutes, query.period_secs, query.from, query.to));
                    }
                }
            }
        }
        if !any_collected {
            let available = st.services()
                .collected
                .ticks_days(paths, query.stock, now)
                .await
                .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
            let state = if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
            return Ok(Json(TickCvdPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state,
                points: Vec::new(),
            }));
        }
        Ok(Json(TickCvdPage {
            symbol: symbol_code(query.stock),
            period: query.period.into(),
            state: MicroSeriesState::Ready,
            points,
        }))
    })
    .await
}

pub fn rollup_tape_velocity_day(
    minutes: &[TickMinuteBucket],
    period_secs: i64,
    from: Option<i64>,
    to: Option<i64>,
) -> Vec<TapeVelocityPoint> {
    if minutes.is_empty() || period_secs <= 0 {
        return Vec::new();
    }
    let mut grouped: BTreeMap<i64, (u64, u128, u64, u64)> = BTreeMap::new();
    for m in minutes {
        let bucket = bucket_start(m.minute_unix, period_secs);
        let entry = grouped.entry(bucket).or_insert((0, 0, 0, 0));
        entry.0 = entry.0.saturating_add(m.tick_count);
        entry.1 = entry.1.saturating_add(m.total_traded_won);
        entry.2 = entry.2.saturating_add(m.buy_vol);
        entry.3 = entry.3.saturating_add(m.sell_vol);
    }
    let mut cum_buy: u64 = 0;
    let mut cum_sell: u64 = 0;
    let mut out = Vec::new();
    for (bucket_t, (ticks, traded_won, buy_vol, sell_vol)) in grouped {
        cum_buy = cum_buy.saturating_add(buy_vol);
        cum_sell = cum_sell.saturating_add(sell_vol);
        if !in_requested_range(bucket_t, from, to, period_secs) {
            continue;
        }
        let total_vol = buy_vol.saturating_add(sell_vol);
        let buy_ratio_pct = if total_vol > 0 {
            (buy_vol as f64 / total_vol as f64) * 100.0
        } else {
            50.0
        };
        let strength = if cum_sell > 0 {
            Some(((cum_buy as f64 / cum_sell as f64) * 100.0).min(500.0))
        } else if cum_buy > 0 {
            Some(500.0)
        } else {
            None
        };
        out.push(TapeVelocityPoint {
            t: UnixSeconds(bucket_t),
            tps: ticks as f64 / period_secs as f64,
            turnover_million_won: traded_won as f64 / WON_PER_MILLION,
            buy_ratio_pct,
            strength,
        });
    }
    out
}

pub fn build_volume_profile(
    ticks: &[(u64, u64, u64)],
    bins_count: usize,
) -> (Vec<VolumeProfileBin>, Option<u64>, Option<u64>, Option<u64>) {
    if ticks.is_empty() || bins_count == 0 {
        return (Vec::new(), None, None, None);
    }
    let mut min_p = u64::MAX;
    let mut max_p = 0u64;
    for &(price, _, _) in ticks {
        if price == 0 {
            continue;
        }
        if price < min_p {
            min_p = price;
        }
        if price > max_p {
            max_p = price;
        }
    }
    if min_p == u64::MAX {
        return (Vec::new(), None, None, None);
    }
    let span = max_p.saturating_sub(min_p);
    let step = ((span as f64) / (bins_count as f64)).ceil().max(1.0) as u64;
    let actual_bins = ((span / step) as usize + 1).min(bins_count);
    let mut bins: Vec<VolumeProfileBin> = (0..actual_bins)
        .map(|i| VolumeProfileBin {
            price: min_p.saturating_add((i as u64).saturating_mul(step)),
            buy_vol: 0,
            sell_vol: 0,
            total_vol: 0,
        })
        .collect();
    for &(price, buy_vol, sell_vol) in ticks {
        if price == 0 {
            continue;
        }
        let idx = ((price.saturating_sub(min_p)) / step) as usize;
        let idx = idx.min(actual_bins - 1);
        bins[idx].buy_vol = bins[idx].buy_vol.saturating_add(buy_vol);
        bins[idx].sell_vol = bins[idx].sell_vol.saturating_add(sell_vol);
        bins[idx].total_vol = bins[idx].buy_vol.saturating_add(bins[idx].sell_vol);
    }
    let total_vol: u64 = bins.iter().map(|b| b.total_vol).sum();
    if total_vol == 0 {
        return (bins, None, None, None);
    }
    let poc_idx = bins
        .iter()
        .enumerate()
        .max_by_key(|(_, b)| b.total_vol)
        .map(|(i, _)| i)
        .unwrap_or(0);
    let target = (total_vol as f64 * 0.70).ceil() as u64;
    let mut va_vol = bins[poc_idx].total_vol;
    let mut va_lo = poc_idx;
    let mut va_hi = poc_idx;
    while va_vol < target && (va_lo > 0 || va_hi + 1 < actual_bins) {
        let down = if va_lo > 0 { bins[va_lo - 1].total_vol } else { 0 };
        let up = if va_hi + 1 < actual_bins { bins[va_hi + 1].total_vol } else { 0 };
        if up >= down && va_hi + 1 < actual_bins {
            va_hi += 1;
            va_vol = va_vol.saturating_add(bins[va_hi].total_vol);
        } else if va_lo > 0 {
            va_lo -= 1;
            va_vol = va_vol.saturating_add(bins[va_lo].total_vol);
        } else {
            break;
        }
    }
    let poc_price = Some(bins[poc_idx].price);
    let vah_price = Some(bins[va_hi].price);
    let val_price = Some(bins[va_lo].price);
    (bins, poc_price, vah_price, val_price)
}

async fn tape_velocity<H: CollectedHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<MicroSeriesCache>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<TapeVelocityPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let max_points = st.source_budget().micro_series_points();
        let query = parse_query(&code, &q, max_points)?;
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(TapeVelocityPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state: MicroSeriesState::Disabled,
                points: Vec::new(),
            }));
        }
        let now = st.clock().now();
        let dates = match explicit_dates_by_points(query.from, query.to, now, query.period_secs, max_points)? {
            Some(dates) => dates,
            None => {
                let available = st.services()
                    .collected
                    .ticks_days(paths.clone(), query.stock, now)
                    .await
                    .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
                let Some(latest_str) = available.last() else {
                    return Ok(Json(TapeVelocityPage {
                        symbol: symbol_code(query.stock),
                        period: query.period.into(),
                        state: MicroSeriesState::NotCollected,
                        points: Vec::new(),
                    }));
                };
                let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                    return Err(internal_error("체결 수집 날짜 형식이 잘못되었습니다", latest_str));
                };
                vec![latest]
            }
        };
        let summaries = cache
            .load_closed_summaries(st, &paths, query.stock, &dates, now.kst_date(), SummaryColumns::Ticks)
            .await?;
        let mut any_collected = false;
        let mut points = Vec::new();
        for date in dates {
            match summaries.get(&date) {
                Some(DaySummary::Ready(buckets)) => {
                    if !buckets.ticks.is_empty() {
                        any_collected = true;
                        points.extend(rollup_tape_velocity_day(&buckets.ticks, query.period_secs, query.from, query.to));
                    }
                }
                Some(DaySummary::NoSummary) | None => {
                    let date_str = format_yyyymmdd(date);
                    let (collected, minutes) = cache
                        .load_tick_minutes(st, paths.clone(), query.stock, date, &date_str, now)
                        .await
                        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
                    if collected {
                        any_collected = true;
                        points.extend(rollup_tape_velocity_day(&minutes, query.period_secs, query.from, query.to));
                    }
                }
            }
        }
        if !any_collected {
            let available = st.services()
                .collected
                .ticks_days(paths, query.stock, now)
                .await
                .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
            let state = if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
            return Ok(Json(TapeVelocityPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state,
                points: Vec::new(),
            }));
        }
        Ok(Json(TapeVelocityPage {
            symbol: symbol_code(query.stock),
            period: query.period.into(),
            state: MicroSeriesState::Ready,
            points,
        }))
    })
    .await
}

async fn foreign_broker_series<H: CollectedHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<MicroSeriesCache>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<ForeignBrokerSeriesPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let max_points = st.source_budget().micro_series_points();
        let query = parse_query(&code, &q, max_points)?;
        let paths = st.collector_paths();
        if !paths_enabled(&paths) && paths.archive_dir().is_none() {
            return Ok(Json(ForeignBrokerSeriesPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state: MicroSeriesState::Disabled,
                points: Vec::new(),
            }));
        }
        let now = st.clock().now();
        let dates = match explicit_dates_by_points(query.from, query.to, now, query.period_secs, max_points)? {
            Some(dates) => dates,
            None => {
                let available = st.services()
                    .collected
                    .broker_days(paths.clone(), query.stock, now)
                    .await
                    .map_err(|e| internal_error("거래원 수집 날짜 목록을 읽지 못했습니다", e))?;
                let Some(latest_str) = available.days.last() else {
                    return Ok(Json(ForeignBrokerSeriesPage {
                        symbol: symbol_code(query.stock),
                        period: query.period.into(),
                        state: MicroSeriesState::NotCollected,
                        points: Vec::new(),
                    }));
                };
                let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                    return Err(internal_error("거래원 수집 날짜 형식이 잘못되었습니다", latest_str));
                };
                vec![latest]
            }
        };
        let summaries = cache
            .load_closed_summaries(st, &paths, query.stock, &dates, now.kst_date(), SummaryColumns::Brokers)
            .await?;
        let mut any_collected = false;
        let mut points = Vec::new();
        for date in dates {
            match summaries.get(&date) {
                Some(DaySummary::Ready(buckets)) => {
                    if !buckets.brokers.is_empty() {
                        any_collected = true;
                        points.extend(rollup_foreign_broker_day(&buckets.brokers, query.period_secs, query.from, query.to));
                    }
                }
                Some(DaySummary::NoSummary) | None => {
                    let date_str = format_yyyymmdd(date);
                    let (collected, minutes) = cache
                        .load_broker_minutes(st, paths.clone(), query.stock, date, &date_str, now)
                        .await
                        .map_err(|e| internal_error("수집 거래원 자료를 읽지 못했습니다", e))?;
                    if collected {
                        any_collected = true;
                        points.extend(rollup_foreign_broker_day(&minutes, query.period_secs, query.from, query.to));
                    }
                }
            }
        }
        if !any_collected {
            let available = st.services()
                .collected
                .broker_days(paths, query.stock, now)
                .await
                .map_err(|e| internal_error("거래원 수집 날짜 목록을 읽지 못했습니다", e))?;
            let state = if available.days.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
            return Ok(Json(ForeignBrokerSeriesPage {
                symbol: symbol_code(query.stock),
                period: query.period.into(),
                state,
                points: Vec::new(),
            }));
        }
        Ok(Json(ForeignBrokerSeriesPage {
            symbol: symbol_code(query.stock),
            period: query.period.into(),
            state: MicroSeriesState::Ready,
            points,
        }))
    })
    .await
}

async fn volume_profile<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<VolumeProfilePage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let symbol = Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(format!("{e}: {code}")))?;
        let Symbol::Stock(stock) = symbol else {
            return Err(ApiFailure::bad_request(format!("지수는 매물대 지표를 지원하지 않습니다: {code}")));
        };
        let from = parse_optional_unix(&q, "from")?;
        let to = parse_optional_unix(&q, "to")?;
        if let (Some(start), Some(end)) = (from, to)
            && start > end
        {
            return Err(ApiFailure::bad_request("from은 to보다 늦을 수 없습니다"));
        }
        validate_intraday_span(from, to, st.source_budget().collected_days(MAX_RANGE_DAYS))?;
        let bins_count = q
            .get("bins")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(32)
            .clamp(8, 120);
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(VolumeProfilePage {
                symbol: symbol_code(stock),
                state: MicroSeriesState::Disabled,
                bins: Vec::new(),
                poc_price: None,
                vah_price: None,
                val_price: None,
            }));
        }
        let now = st.clock().now();
        let dates = match explicit_dates(from, to, now, st.source_budget().collected_days(MAX_RANGE_DAYS))? {
            Some(dates) => dates,
            None => {
                let available = st.services()
                    .collected
                    .ticks_days(paths.clone(), stock, now)
                    .await
                    .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
                let Some(latest_str) = available.last() else {
                    return Ok(Json(VolumeProfilePage {
                        symbol: symbol_code(stock),
                        state: MicroSeriesState::NotCollected,
                        bins: Vec::new(),
                        poc_price: None,
                        vah_price: None,
                        val_price: None,
                    }));
                };
                let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                    return Err(internal_error("체결 수집 날짜 형식이 잘못되었습니다", latest_str));
                };
                vec![latest]
            }
        };
        let mut any_collected = false;
        let mut raw_ticks: Vec<(u64, u64, u64)> = Vec::new();
        for date in dates {
            let date_str = format_yyyymmdd(date);
            let slice = st.services()
                .collected
                .ticks_day(paths.clone(), stock, date, &date_str, None, now)
                .await
                .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
            if slice.source == BrokerDaySource::None {
                continue;
            }
            any_collected = true;
            let day_start = KstTime::from_kst_civil(date, TimeOfDay::MIDNIGHT).unix();
            for tick in &slice.snapshots {
                let tick_unix = day_start + i64::from(tick.hhmmss.secs());
                if from.is_some_and(|start| tick_unix < start) || to.is_some_and(|end| tick_unix > end) {
                    continue;
                }
                let abs_qty = tick.signed_qty.unsigned_abs();
                let (buy_vol, sell_vol) = match tick.side() {
                    Some(TradeSide::Buy) => (abs_qty, 0),
                    Some(TradeSide::Sell) => (0, abs_qty),
                    None => (abs_qty / 2, abs_qty - abs_qty / 2),
                };
                raw_ticks.push((tick.price_won, buy_vol, sell_vol));
            }
        }
        if !any_collected {
            let available = st.services()
                .collected
                .ticks_days(paths, stock, now)
                .await
                .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
            let state = if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
            return Ok(Json(VolumeProfilePage {
                symbol: symbol_code(stock),
                state,
                bins: Vec::new(),
                poc_price: None,
                vah_price: None,
                val_price: None,
            }));
        }
        let (bins, poc_price, vah_price, val_price) = build_volume_profile(&raw_ticks, bins_count);
        Ok(Json(VolumeProfilePage {
            symbol: symbol_code(stock),
            state: MicroSeriesState::Ready,
            bins,
            poc_price,
            vah_price,
            val_price,
        }))
    })
    .await
}

async fn program_series<H: CollectedHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<MicroSeriesCache>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<ProgramAnswer, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let query = parse_program_query(&code, &q, st.source_budget().micro_series_points())?;
        match query.period {
            ProgramPeriod::Intraday { period, period_secs } => {
                program_series_intraday(st, &cache, MicroQuery { stock: query.stock, period, period_secs, from: query.from, to: query.to }).await.map(|Json(page)| ProgramAnswer::Local(page))
            }
            ProgramPeriod::DailyOrHigher(period) => {
                program_series_daily(st, &cache, query.stock, period, query.from, query.to).await
            }
        }
    })
    .await
}

async fn program_series_intraday<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    query: MicroQuery,
) -> Result<Json<ProgramSeriesPage>, ApiFailure> {
    let paths = st.collector_paths();
    if !paths_enabled(&paths) {
        return Ok(Json(ProgramSeriesPage {
            symbol: symbol_code(query.stock),
            period: query.period.into(),
            state: MicroSeriesState::Disabled,
            points: Vec::new(),
        }));
    }
    let now = st.clock().now();
    let max_points = st.source_budget().micro_series_points();
    let dates = match explicit_dates_by_points(query.from, query.to, now, query.period_secs, max_points)? {
        Some(dates) => dates,
        None => {
            let available = st.services()
                .collected
                .program_days(paths.clone(), query.stock, now)
                .await
                .map_err(|e| internal_error("프로그램 수집 날짜 목록을 읽지 못했습니다", e))?;
            let Some(latest_str) = available.last() else {
                return Ok(Json(ProgramSeriesPage {
                    symbol: symbol_code(query.stock),
                    period: query.period.into(),
                    state: MicroSeriesState::NotCollected,
                    points: Vec::new(),
                }));
            };
            let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
                return Err(internal_error("프로그램 수집 날짜 형식이 잘못되었습니다", latest_str));
            };
            vec![latest]
        }
    };
    let summaries = cache
        .load_closed_summaries(st, &paths, query.stock, &dates, now.kst_date(), SummaryColumns::ProgramWithTicks)
        .await?;
    let mut any_collected = false;
    let mut points = Vec::new();
    for date in dates {
        match summaries.get(&date) {
            Some(DaySummary::Ready(buckets)) => {
                if !buckets.program.is_empty() {
                    any_collected = true;
                    points.extend(rollup_program_day(&buckets.program, &buckets.ticks, query.period_secs, query.from, query.to));
                }
            }
            Some(DaySummary::NoSummary) | None => {
                let date_str = format_yyyymmdd(date);
                let (collected, program_minutes) = cache
                    .load_program_minutes(st, paths.clone(), query.stock, date, &date_str, now)
                    .await
                    .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
                if collected {
                    any_collected = true;
                    let (_, tick_minutes) = cache
                        .load_tick_minutes(st, paths.clone(), query.stock, date, &date_str, now)
                        .await
                        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
                    points.extend(rollup_program_day(&program_minutes, &tick_minutes, query.period_secs, query.from, query.to));
                }
            }
        }
    }
    if !any_collected {
        let available = st.services()
            .collected
            .program_days(paths, query.stock, now)
            .await
            .map_err(|e| internal_error("프로그램 수집 날짜 목록을 읽지 못했습니다", e))?;
        let state = if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready };
        return Ok(Json(ProgramSeriesPage {
            symbol: symbol_code(query.stock),
            period: query.period.into(),
            state,
            points: Vec::new(),
        }));
    }
    Ok(Json(ProgramSeriesPage {
        symbol: symbol_code(query.stock),
        period: query.period.into(),
        state: MicroSeriesState::Ready,
        points,
    }))
}

fn is_fallback_source_error(err: &SourceError) -> bool {
    matches!(
        err,
        SourceError::Failed(failure)
            if failure.kiwoom_unusable() || failure.reason == api::ApiErrorReason::UnsupportedBySource
    )
}

fn listed_for_source<H: CollectedHost>(st: &H, stock: StockCode) -> Result<bool, ApiFailure> {
    Ok(st.source_reads().listing()?.is_none_or(|directory| directory.get(Symbol::Stock(stock)).is_some()))
}

struct DailyFallbackQuery {
    paths: CollectorPaths,
    stock: StockCode,
    period: Period,
    from_date: Option<KstDate>,
    to_date: Option<KstDate>,
    now: KstTime,
}

async fn program_series_daily<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    stock: StockCode,
    period: Period,
    from: Option<i64>,
    to: Option<i64>,
) -> Result<ProgramAnswer, ApiFailure> {
    let paths = st.collector_paths();
    let paths_active = paths_enabled(&paths);
    let (from_date, to_date) = daily_date_bounds(period, from, to);
    let now = st.clock().now();
    let today = now.kst_date();
    let overview = st.overview_source().filter(|overview| overview.source.is_open() && overview.source.features().contains(OverviewFeature::StockProgramDaily));
    let overview = match overview {
        Some(overview) if listed_for_source(st, stock)? => Some(overview),
        _ => None,
    };
    if let Some(overview) = overview {
        let req_to = to_date.unwrap_or(today);
        let req_from = from_date.unwrap_or_else(|| {
            let lookback = req_to.add_days(-DEFAULT_DAILY_LOOKBACK_DAYS);
            period.bucket(KstTime::from_kst_civil(lookback, TimeOfDay::MIDNIGHT)).start().kst_date()
        });
        let req_from = st.source_budget().earliest_history(today).map_or(req_from, |earliest| req_from.max(earliest));
        let mut by_day: BTreeMap<KstDate, DailyProgramInput> = BTreeMap::new();
        if let Some(range) = DayRange::new(req_from, req_to) {
            let snapshot = st.services().daily_program.snapshot(stock, range, today, now);
            for row in snapshot.rows {
                by_day.insert(row.day.0, DailyProgramInput::from_kiwoom_day(&row));
            }
            for fetch_range in snapshot.missing {
                match overview.source.stock_program_daily(stock, fetch_range, now, Priority::Background).await {
                    Ok(history) => {
                        for row in &history.days {
                            if range.contains(row.day.0) {
                                by_day.insert(row.day.0, DailyProgramInput::from_kiwoom_day(row));
                            }
                        }
                        st.services().daily_program.insert_history(snapshot.ticket, stock, fetch_range, history, today, now);
                    }
                    Err(SourceError::UnknownSymbol) => {
                        st.services().daily_program.mark_exhausted(snapshot.ticket, stock, fetch_range, today, now);
                    }
                    Err(err) if is_fallback_source_error(&err) => {
                        return program_series_daily_fallback(st, cache, DailyFallbackQuery { paths, stock, period, from_date, to_date, now }).await.map(|Json(page)| ProgramAnswer::Local(page));
                    }
                    Err(err) => {
                        return Err(Lookup::ProgramDaily.failure(BarError::from(err), now));
                    }
                }
            }
        }
        let today_in_range = today >= req_from && today <= req_to;
        if paths_active && today_in_range {
            let today_str = format_yyyymmdd(today);
            let (collected, program_minutes) = cache
                .load_program_minutes(st, paths.clone(), stock, today, &today_str, now)
                .await
                .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
            if collected && !program_minutes.is_empty() {
                let (_, tick_minutes) = cache
                    .load_tick_minutes(st, paths, stock, today, &today_str, now)
                    .await
                    .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
                if let Some(live_today) = DailyProgramInput::from_live_day(today, &program_minutes, &tick_minutes) {
                    by_day.insert(today, live_today);
                }
            }
        }
        let inputs: Vec<DailyProgramInput> = by_day.into_values().collect();
        let points = rollup_program_daily_bars(&inputs, period);
        return Ok(ProgramAnswer::FromKiwoom(ProgramSeriesPage {
            symbol: symbol_code(stock),
            period: period.into(),
            state: MicroSeriesState::Ready,
            points,
        }));
    }
    program_series_daily_fallback(st, cache, DailyFallbackQuery { paths, stock, period, from_date, to_date, now }).await.map(|Json(page)| ProgramAnswer::Local(page))
}

async fn program_series_daily_fallback<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    query: DailyFallbackQuery,
) -> Result<Json<ProgramSeriesPage>, ApiFailure> {
    let DailyFallbackQuery { paths, stock, period, from_date, to_date, now } = query;
    let paths_active = paths_enabled(&paths);
    let today = now.kst_date();
    let daily_micro_configured = st.screener().is_some_and(crate::screener::Screener::has_daily_micro_dir);
    let (has_any_daily_micro, micro_rows) = match st.screener() {
        Some(screener) => screener.daily_micro_program_series(stock, from_date, to_date).await.map_err(|e| internal_error("일별 프로그램 자료를 읽지 못했습니다", e))?,
        None => (false, Vec::new()),
    };
    if !paths_active && !daily_micro_configured && !has_any_daily_micro {
        return Ok(Json(ProgramSeriesPage {
            symbol: symbol_code(stock),
            period: period.into(),
            state: MicroSeriesState::Disabled,
            points: Vec::new(),
        }));
    }
    let today_in_range = from_date.is_none_or(|start| today >= start) && to_date.is_none_or(|end| today <= end);
    let has_today_in_micro = micro_rows.iter().any(|row| row.date == today);
    let mut inputs: Vec<DailyProgramInput> = micro_rows.into_iter().map(DailyProgramInput::from_daily_micro).collect();
    if paths_active && today_in_range && !has_today_in_micro {
        let today_str = format_yyyymmdd(today);
        let (collected, program_minutes) = cache
            .load_program_minutes(st, paths.clone(), stock, today, &today_str, now)
            .await
            .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
        if collected && !program_minutes.is_empty() {
            let (_, tick_minutes) = cache
                .load_tick_minutes(st, paths.clone(), stock, today, &today_str, now)
                .await
                .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
            if let Some(today_input) = DailyProgramInput::from_live_day(today, &program_minutes, &tick_minutes) {
                inputs.push(today_input);
            }
        }
    }
    let points = rollup_program_daily_bars(&inputs, period);
    let state = if !points.is_empty() || has_any_daily_micro {
        MicroSeriesState::Ready
    } else if paths_active {
        let available = st.services()
            .collected
            .program_days(paths, stock, now)
            .await
            .map_err(|e| internal_error("프로그램 수집 날짜 목록을 읽지 못했습니다", e))?;
        if available.is_empty() { MicroSeriesState::NotCollected } else { MicroSeriesState::Ready }
    } else {
        MicroSeriesState::NotCollected
    };
    Ok(Json(ProgramSeriesPage {
        symbol: symbol_code(stock),
        period: period.into(),
        state,
        points,
    }))
}

fn parse_watch_symbols(q: &HashMap<String, String>, max_symbols: usize) -> Result<Vec<StockCode>, ApiFailure> {
    let raw = q.get("symbols").map(String::as_str).unwrap_or("");
    let tokens: Vec<&str> = raw.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    if tokens.len() > max_symbols {
        return Err(ApiFailure::bad_request(format!("종목은 한 번에 {max_symbols}개까지입니다")));
    }
    let mut stocks = Vec::with_capacity(tokens.len());
    for token in tokens {
        let symbol = Symbol::parse(token).map_err(|e| ApiFailure::bad_request(format!("{e}: {token}")))?;
        if let Symbol::Stock(stock) = symbol
            && !stocks.contains(&stock)
        {
            stocks.push(stock);
        }
    }
    Ok(stocks)
}

async fn latest_program_net<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: CollectorPaths,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Result<Option<f64>, ApiFailure> {
    let (collected, minutes) = cache
        .load_program_minutes(st, paths.clone(), stock, today, today_str, now)
        .await
        .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
    if collected {
        return Ok(minutes.last().map(|bucket| bucket.net_buy_amount_million_won as f64));
    }
    let available = st.services()
        .collected
        .program_days(paths.clone(), stock, now)
        .await
        .map_err(|e| internal_error("프로그램 수집 날짜 목록을 읽지 못했습니다", e))?;
    let Some(latest_str) = available.last() else {
        return Ok(None);
    };
    let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
        return Err(internal_error("프로그램 수집 날짜 형식이 잘못되었습니다", latest_str));
    };
    let latest_fmt = format_yyyymmdd(latest);
    let (_, latest_minutes) = cache
        .load_program_minutes(st, paths, stock, latest, &latest_fmt, now)
        .await
        .map_err(|e| internal_error("수집 프로그램 자료를 읽지 못했습니다", e))?;
    Ok(latest_minutes.last().map(|bucket| bucket.net_buy_amount_million_won as f64))
}

async fn latest_whale_net<H: CollectedHost>(
    st: &H,
    cache: &MicroSeriesCache,
    paths: CollectorPaths,
    stock: StockCode,
    today: KstDate,
    today_str: &str,
    now: KstTime,
) -> Result<Option<f64>, ApiFailure> {
    let (collected, minutes) = cache
        .load_tick_minutes(st, paths.clone(), stock, today, today_str, now)
        .await
        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
    if collected {
        return Ok((!minutes.is_empty()).then(|| minutes.iter().map(|bucket| bucket.whale_won).sum::<i128>() as f64 / WON_PER_MILLION));
    }
    let available = st.services()
        .collected
        .ticks_days(paths.clone(), stock, now)
        .await
        .map_err(|e| internal_error("체결 수집 날짜 목록을 읽지 못했습니다", e))?;
    let Some(latest_str) = available.last() else {
        return Ok(None);
    };
    let Some(latest) = KstDate::parse_yyyymmdd(latest_str) else {
        return Err(internal_error("체결 수집 날짜 형식이 잘못되었습니다", latest_str));
    };
    let latest_fmt = format_yyyymmdd(latest);
    let (_, latest_minutes) = cache
        .load_tick_minutes(st, paths, stock, latest, &latest_fmt, now)
        .await
        .map_err(|e| internal_error("수집 체결 자료를 읽지 못했습니다", e))?;
    Ok((!latest_minutes.is_empty()).then(|| latest_minutes.iter().map(|bucket| bucket.whale_won).sum::<i128>() as f64 / WON_PER_MILLION))
}

async fn watch_micro<H: CollectedHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<MicroSeriesCache>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<WatchMicroPage>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let stocks = parse_watch_symbols(&q, st.source_budget().watch_symbols(MAX_WATCH_MICRO_SYMBOLS))?;
        let paths = st.collector_paths();
        if !paths_enabled(&paths) {
            return Ok(Json(WatchMicroPage { state: MicroSeriesState::Disabled, rows: Vec::new() }));
        }
        if stocks.is_empty() {
            return Ok(Json(WatchMicroPage { state: MicroSeriesState::Ready, rows: Vec::new() }));
        }
        let now = st.clock().now();
        let today = now.kst_date();
        let today_str = format_yyyymmdd(today);
        let mut rows = Vec::with_capacity(stocks.len());
        for stock in stocks {
            let program_net_million_won = latest_program_net(st, &cache, paths.clone(), stock, today, &today_str, now).await?;
            let whale_net_million_won = latest_whale_net(st, &cache, paths.clone(), stock, today, &today_str, now).await?;
            if program_net_million_won.is_some() || whale_net_million_won.is_some() {
                rows.push(WatchMicroRow {
                    symbol: symbol_code(stock),
                    program_net_million_won,
                    whale_net_million_won,
                });
            }
        }
        Ok(Json(WatchMicroPage { state: MicroSeriesState::Ready, rows }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(day: u8) -> KstDate {
        KstDate::new(2026, 11, day).unwrap()
    }

    fn tick(hh: u32, mm: u32, ss: u32, price_won: u64, signed_qty: i64) -> CollectedTradeTick {
        let side = if signed_qty > 0 {
            Some(TradeSide::Buy)
        } else if signed_qty < 0 {
            Some(TradeSide::Sell)
        } else {
            None
        };
        CollectedTradeTick {
            recv_ms: 0,
            hhmmss: TimeOfDay::hms(hh, mm, ss).unwrap(),
            price_won,
            signed_qty,
            side,
            instant_value_thousand_won: None,
            exchange: None,
        }
    }

    fn program(hh: u32, mm: u32, ss: u32, net_amt: i64, net_qty: i64, buy_amt: u64, sell_amt: u64) -> CollectedProgramRow {
        CollectedProgramRow {
            recv_ms: 0,
            hhmmss: TimeOfDay::hms(hh, mm, ss).unwrap(),
            price_won: Some(70_000),
            sell_qty: 0,
            sell_amount_million_won: sell_amt,
            buy_qty: 0,
            buy_amount_million_won: buy_amt,
            net_buy_qty: net_qty,
            net_buy_qty_change: 0,
            net_buy_amount_million_won: net_amt,
            net_buy_amount_change_million_won: 0,
        }
    }

    #[test]
    fn tick_tier_boundaries_are_exact() {
        assert_eq!(classify_tick_tier(0), TickTier::Retail);
        assert_eq!(classify_tick_tier(4_999_999), TickTier::Retail);
        assert_eq!(classify_tick_tier(5_000_000), TickTier::Mid);
        assert_eq!(classify_tick_tier(29_999_999), TickTier::Mid);
        assert_eq!(classify_tick_tier(30_000_000), TickTier::Large);
        assert_eq!(classify_tick_tier(99_999_999), TickTier::Large);
        assert_eq!(classify_tick_tier(100_000_000), TickTier::Whale);
        assert_eq!(classify_tick_tier(500_000_000), TickTier::Whale);
    }

    #[test]
    fn tick_cvd_accumulates_signed_values_by_tier_and_resets_daily() {
        let day1 = date(23);
        let day2 = date(24);
        let d1_ticks = vec![
            tick(9, 0, 5, 100_000, 1_500),
            tick(9, 0, 10, 10_000, -400),
            tick(9, 1, 20, 50_000, 700),
            tick(9, 1, 45, 10_000, 600),
        ];
        let d2_ticks = vec![
            tick(9, 0, 1, 100_000, -1_200),
        ];

        let p1 = aggregate_tick_cvd_day(day1, &d1_ticks, Period::M1, None, None);
        let p2 = aggregate_tick_cvd_day(day2, &d2_ticks, Period::M1, None, None);

        assert_eq!(p1.len(), 2);
        assert_eq!(p1[0].t.0, KstTime::from_kst_civil(day1, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        assert!((p1[0].whale_net_million_won - 150.0).abs() < 1e-9);
        assert!((p1[0].retail_net_million_won - (-4.0)).abs() < 1e-9);
        assert!((p1[0].large_net_million_won - 0.0).abs() < 1e-9);
        assert!((p1[0].mid_net_million_won - 0.0).abs() < 1e-9);

        assert_eq!(p1[1].t.0, KstTime::from_kst_civil(day1, TimeOfDay::hms(9, 1, 0).unwrap()).unix());
        assert!((p1[1].whale_net_million_won - 150.0).abs() < 1e-9);
        assert!((p1[1].large_net_million_won - 35.0).abs() < 1e-9);
        assert!((p1[1].mid_net_million_won - 6.0).abs() < 1e-9);
        assert!((p1[1].retail_net_million_won - (-4.0)).abs() < 1e-9);

        assert_eq!(p2.len(), 1);
        assert!((p2[0].whale_net_million_won - (-120.0)).abs() < 1e-9);
        assert!((p2[0].large_net_million_won - 0.0).abs() < 1e-9);
        assert!((p2[0].mid_net_million_won - 0.0).abs() < 1e-9);
        assert!((p2[0].retail_net_million_won - 0.0).abs() < 1e-9);
    }

    #[test]
    fn program_series_buckets_last_row_and_computes_clamped_share_pct() {
        let day = date(23);
        let rows = vec![
            program(9, 0, 10, 10, 100, 15, 5),
            program(9, 0, 50, 25, 250, 35, 10),
            program(9, 4, 30, 40, 400, 60, 20),
            program(9, 5, 10, 150, 1500, 200, 100),
        ];
        let ticks = vec![
            tick(9, 0, 5, 100_000, 2_000),
            tick(9, 5, 5, 100_000, 500),
        ];
        let points = aggregate_program_day(day, &rows, &ticks, Period::M5, None, None);
        assert_eq!(points.len(), 2);

        assert_eq!(points[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        assert!((points[0].net_buy_amount_million_won - 40.0).abs() < 1e-9);
        assert_eq!(points[0].net_buy_qty, 400);
        assert!((points[0].buy_amount_million_won - 60.0).abs() < 1e-9);
        assert!((points[0].sell_amount_million_won - 20.0).abs() < 1e-9);
        assert!((points[0].program_share_pct.unwrap() - 40.0).abs() < 1e-9);

        assert_eq!(points[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 5, 0).unwrap()).unix());
        assert!((points[1].net_buy_amount_million_won - 150.0).abs() < 1e-9);
        assert!((points[1].program_share_pct.unwrap() - 100.0).abs() < 1e-9);
    }

    #[test]
    fn program_share_is_none_without_ticks() {
        let day = date(23);
        let rows = vec![program(9, 0, 10, 10, 100, 15, 5)];
        let points = aggregate_program_day(day, &rows, &[], Period::M1, None, None);
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].program_share_pct, None);
        assert_eq!(points[0].day_traded_million_won, None);
    }

    #[test]
    fn close_grace_ticks_and_program_rows_fold_into_closing_bar() {
        let day = date(23);
        let ticks = vec![
            tick(19, 59, 45, 100_000, 1_000),
            tick(20, 0, 0, 100_000, 1_200),
            tick(20, 0, 9, 10_000, -300),
            tick(20, 0, 10, 100_000, 1_500),
        ];
        let rows = vec![
            program(19, 59, 30, 50, 500, 80, 30),
            program(20, 0, 3, 75, 750, 110, 35),
            program(20, 0, 9, 90, 900, 130, 40),
        ];

        let m1_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M1, None, None);
        assert_eq!(m1_cvd.len(), 1);
        assert_eq!(m1_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
        assert!((m1_cvd[0].whale_net_million_won - 220.0).abs() < 1e-9);
        assert!((m1_cvd[0].retail_net_million_won - (-3.0)).abs() < 1e-9);

        let m5_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M5, None, None);
        assert_eq!(m5_cvd.len(), 1);
        assert_eq!(m5_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 55, 0).unwrap()).unix());

        let m60_cvd = aggregate_tick_cvd_day(day, &ticks[..3], Period::M60, None, None);
        assert_eq!(m60_cvd.len(), 1);
        assert_eq!(m60_cvd[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 0, 0).unwrap()).unix());

        let with_after_grace = aggregate_tick_cvd_day(day, &ticks, Period::M1, None, None);
        assert_eq!(with_after_grace.len(), 2);
        assert_eq!(with_after_grace[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(20, 0, 0).unwrap()).unix());

        let merged_ticks = merge_tick_minutes(day, &bucket_ticks_by_minute(day, &ticks[..1]), &ticks[1..3]);
        assert_eq!(merged_ticks.len(), 1);
        assert_eq!(merged_ticks[0].minute_unix, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
        assert_eq!(merged_ticks[0].whale_won, 220_000_000);
        assert_eq!(merged_ticks[0].retail_won, -3_000_000);

        let m1_prog = aggregate_program_day(day, &rows, &ticks[..3], Period::M1, None, None);
        assert_eq!(m1_prog.len(), 1);
        assert_eq!(m1_prog[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
        assert!((m1_prog[0].net_buy_amount_million_won - 90.0).abs() < 1e-9);
        assert!((m1_prog[0].day_traded_million_won.unwrap() - 223.0).abs() < 1e-9);

        let merged_prog = merge_program_minutes(day, &bucket_program_by_minute(day, &rows[..1]), &rows[1..]);
        assert_eq!(merged_prog.len(), 1);
        assert_eq!(merged_prog[0].minute_unix, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 59, 0).unwrap()).unix());
        assert_eq!(merged_prog[0].net_buy_amount_million_won, 90);
    }

    #[test]
    fn rollup_program_daily_bars_aligns_buckets_and_averages_share_pct() {
        let d_oct30 = KstDate::new(2026, 10, 30).unwrap();
        let d_nov02 = KstDate::new(2026, 11, 2).unwrap();
        let d_nov04 = KstDate::new(2026, 11, 4).unwrap();
        let d_nov09 = KstDate::new(2026, 11, 9).unwrap();

        let rows = vec![
            DailyProgramInput::from_daily_micro(DailyMicroProgramRow {
                date: d_oct30,
                program_net_won: -50_000_000,
                program_share_bps: 0,
            }),
            DailyProgramInput::from_daily_micro(DailyMicroProgramRow {
                date: d_nov02,
                program_net_won: 120_000_000,
                program_share_bps: 1_000,
            }),
            DailyProgramInput::from_daily_micro(DailyMicroProgramRow {
                date: d_nov04,
                program_net_won: 80_000_000,
                program_share_bps: 12_500,
            }),
            DailyProgramInput::from_daily_micro(DailyMicroProgramRow {
                date: d_nov09,
                program_net_won: -25_000_000,
                program_share_bps: 0,
            }),
        ];

        let daily = rollup_program_daily_bars(&rows, Period::Day);
        assert_eq!(daily.len(), 4);
        assert_eq!(daily[0].t.0, KstTime::from_kst_civil(d_oct30, TimeOfDay::MIDNIGHT).unix());
        assert!((daily[0].net_buy_amount_million_won - (-50.0)).abs() < 1e-9);
        assert_eq!(daily[0].program_share_pct, None);
        assert_eq!(daily[1].t.0, KstTime::from_kst_civil(d_nov02, TimeOfDay::MIDNIGHT).unix());
        assert!((daily[1].program_share_pct.unwrap() - 10.0).abs() < 1e-9);
        assert!((daily[2].program_share_pct.unwrap() - 100.0).abs() < 1e-9);

        let weekly = rollup_program_daily_bars(&rows, Period::Week);
        assert_eq!(weekly.len(), 3);
        assert_eq!(weekly[0].t.0, KstTime::from_kst_civil(KstDate::new(2026, 10, 26).unwrap(), TimeOfDay::MIDNIGHT).unix());
        assert!((weekly[0].net_buy_amount_million_won - (-50.0)).abs() < 1e-9);
        assert_eq!(weekly[0].program_share_pct, None);
        assert_eq!(weekly[1].t.0, KstTime::from_kst_civil(d_nov02, TimeOfDay::MIDNIGHT).unix());
        assert!((weekly[1].net_buy_amount_million_won - 200.0).abs() < 1e-9);
        assert!((weekly[1].program_share_pct.unwrap() - 55.0).abs() < 1e-9);
        assert_eq!(weekly[2].t.0, KstTime::from_kst_civil(d_nov09, TimeOfDay::MIDNIGHT).unix());
        assert!((weekly[2].net_buy_amount_million_won - (-25.0)).abs() < 1e-9);
        assert_eq!(weekly[2].program_share_pct, None);

        let monthly = rollup_program_daily_bars(&rows, Period::Month);
        assert_eq!(monthly.len(), 2);
        assert_eq!(monthly[0].t.0, KstTime::from_kst_civil(KstDate::new(2026, 10, 1).unwrap(), TimeOfDay::MIDNIGHT).unix());
        assert!((monthly[0].net_buy_amount_million_won - (-50.0)).abs() < 1e-9);
        assert_eq!(monthly[0].program_share_pct, None);
        assert_eq!(monthly[1].t.0, KstTime::from_kst_civil(KstDate::new(2026, 11, 1).unwrap(), TimeOfDay::MIDNIGHT).unix());
        assert!((monthly[1].net_buy_amount_million_won - 175.0).abs() < 1e-9);
        assert!((monthly[1].program_share_pct.unwrap() - 55.0).abs() < 1e-9);

        let quarterly = rollup_program_daily_bars(&rows, Period::Quarter);
        assert_eq!(quarterly.len(), 1);
        assert_eq!(quarterly[0].t.0, KstTime::from_kst_civil(KstDate::new(2026, 10, 1).unwrap(), TimeOfDay::MIDNIGHT).unix());
        assert!((quarterly[0].net_buy_amount_million_won - 125.0).abs() < 1e-9);

        let yearly = rollup_program_daily_bars(&rows, Period::Year);
        assert_eq!(yearly.len(), 1);
        assert_eq!(yearly[0].t.0, KstTime::from_kst_civil(KstDate::new(2026, 1, 1).unwrap(), TimeOfDay::MIDNIGHT).unix());
        assert!((yearly[0].net_buy_amount_million_won - 125.0).abs() < 1e-9);

        assert!(rollup_program_daily_bars(&rows, Period::M5).is_empty());
    }

    #[test]
    fn rollup_program_daily_bars_merges_live_day_fields() {
        let mon = KstDate::new(2026, 11, 23).unwrap();
        let tue = KstDate::new(2026, 11, 24).unwrap();
        let prog_rows = vec![program(9, 10, 0, 60, 600, 90, 30)];
        let tick_rows = vec![tick(9, 10, 0, 100_000, 3_000)];
        let live = DailyProgramInput::from_live_day(
            tue,
            &bucket_program_by_minute(tue, &prog_rows),
            &bucket_ticks_by_minute(tue, &tick_rows),
        )
        .unwrap();
        let inputs = vec![
            DailyProgramInput::from_daily_micro(DailyMicroProgramRow {
                date: mon,
                program_net_won: 40_000_000,
                program_share_bps: 2_000,
            }),
            live,
        ];

        let daily = rollup_program_daily_bars(&inputs, Period::Day);
        assert_eq!(daily.len(), 2);
        assert_eq!(daily[1].net_buy_qty, 600);
        assert!((daily[1].buy_amount_million_won - 90.0).abs() < 1e-9);
        assert!((daily[1].sell_amount_million_won - 30.0).abs() < 1e-9);
        assert!((daily[1].program_share_pct.unwrap() - 40.0).abs() < 1e-9);
        assert!((daily[1].day_traded_million_won.unwrap() - 300.0).abs() < 1e-9);

        let weekly = rollup_program_daily_bars(&inputs, Period::Week);
        assert_eq!(weekly.len(), 1);
        assert_eq!(weekly[0].t.0, KstTime::from_kst_civil(mon, TimeOfDay::MIDNIGHT).unix());
        assert!((weekly[0].net_buy_amount_million_won - 100.0).abs() < 1e-9);
        assert_eq!(weekly[0].net_buy_qty, 600);
        assert!((weekly[0].buy_amount_million_won - 90.0).abs() < 1e-9);
        assert!((weekly[0].sell_amount_million_won - 30.0).abs() < 1e-9);
        assert!((weekly[0].program_share_pct.unwrap() - 30.0).abs() < 1e-9);
        assert!((weekly[0].day_traded_million_won.unwrap() - 300.0).abs() < 1e-9);
    }

    #[test]
    fn tape_velocity_rolls_up_metrics_and_aligns_mid_bucket_from() {
        let day = date(23);
        let ticks = vec![
            tick(9, 0, 10, 100_000, 100),
            tick(9, 1, 20, 100_000, 200),
            tick(9, 2, 30, 100_000, -100),
            tick(9, 5, 10, 100_000, 300),
        ];
        let minutes = bucket_ticks_by_minute(day, &ticks);
        let mid_from = KstTime::from_kst_civil(day, TimeOfDay::hms(9, 2, 0).unwrap()).unix();
        let points = rollup_tape_velocity_day(&minutes, 300, Some(mid_from), None);
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        assert!((points[0].tps - (3.0 / 300.0)).abs() < 1e-9);
        assert!((points[0].turnover_million_won - 40.0).abs() < 1e-9);
        assert!((points[0].buy_ratio_pct - 75.0).abs() < 1e-9);
        assert!((points[0].strength.unwrap() - 300.0).abs() < 1e-9);
        assert_eq!(points[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 5, 0).unwrap()).unix());
        assert!((points[1].strength.unwrap() - 500.0).abs() < 1e-9);
    }

    #[test]
    fn foreign_broker_aggregates_fid267_top5_aliases_and_close_grace() {
        assert!(is_foreign_broker_name("모간스탠리"));
        assert!(is_foreign_broker_name("유비에스증권"));
        assert!(is_foreign_broker_name("H S B C"));
        assert!(is_foreign_broker_name("C.L.S.A 증권"));
        assert!(is_foreign_broker_name("소시에테제네랄"));
        assert!(!is_foreign_broker_name("키움증권"));

        let day = date(23);
        let snap = |hh: u32, mm: u32, ss: u32, est: Option<i64>, buy_qty: u64, sell_qty: u64| api::FeedBrokers {
            t: UnixSeconds(KstTime::from_kst_civil(day, TimeOfDay::hms(hh, mm, ss).unwrap()).unix()),
            buys: vec![
                api::FeedBroker { code: "044".into(), name: "모간스탠리".into(), qty: buy_qty, qty_change: 0 },
                api::FeedBroker { code: "050".into(), name: "키움증권".into(), qty: 9999, qty_change: 0 },
            ],
            sells: vec![
                api::FeedBroker { code: "045".into(), name: "유비에스증권".into(), qty: sell_qty, qty_change: 0 },
            ],
            foreign_est_net_qty: est,
            foreign_est_net_change: None,
        };
        let snapshots = vec![
            snap(9, 0, 10, Some(5_000), 3_000, 1_000),
            snap(9, 3, 20, None, 4_500, 1_500),
            snap(19, 59, 40, Some(8_000), 6_000, 2_000),
            snap(20, 0, 5, Some(9_200), 7_200, 2_000),
        ];
        let points = aggregate_foreign_broker_day(day, &snapshots, Period::M5, None, None);
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        assert_eq!(points[0].foreign_est_net_qty, Some(5_000));
        assert_eq!(points[0].top5_foreign_net_qty, 3_000);
        assert_eq!(points[1].t.0, KstTime::from_kst_civil(day, TimeOfDay::hms(19, 55, 0).unwrap()).unix());
        assert_eq!(points[1].foreign_est_net_qty, Some(9_200));
        assert_eq!(points[1].top5_foreign_net_qty, 5_200);
    }
}
