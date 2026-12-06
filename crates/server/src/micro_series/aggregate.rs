use std::collections::BTreeMap;

use domain::{KstDate, KstTime, Period, TimeOfDay};

use crate::api::{self, UnixSeconds};
use crate::collected::kind::{CollectedProgramRow, CollectedTradeTick};
use crate::shared_data::micro_minutes::{
    BrokerMinuteBucket, DayBounds, ProgramMinuteBucket, StockMinuteFolder, TickMinuteBucket,
};

use super::WON_PER_MILLION;
use super::types::{
    DailyProgramInput, ForeignBrokerSeriesPoint, ProgramSeriesPoint, TapeVelocityPoint, TickCvdPoint, VolumeProfileBin,
};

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

pub(super) fn merge_tick_minutes(date: KstDate, existing: &[TickMinuteBucket], added: &[CollectedTradeTick]) -> Vec<TickMinuteBucket> {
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
        folder.set_program(
            bounds.minute_from_hhmmss(row.hhmmss),
            row.net_buy_qty,
            row.net_buy_amount_million_won,
            row.buy_amount_million_won,
            row.sell_amount_million_won,
        );
    }
    folder.into_program_buckets(bounds)
}

pub(super) fn merge_program_minutes(date: KstDate, existing: &[ProgramMinuteBucket], added: &[CollectedProgramRow]) -> Vec<ProgramMinuteBucket> {
    if added.is_empty() {
        return existing.to_vec();
    }
    let bounds = DayBounds::from_date(date);
    let mut folder = StockMinuteFolder::new();
    folder.seed_program_buckets(bounds, existing);
    for row in added {
        folder.set_program(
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

pub(super) fn merge_broker_minutes(date: KstDate, existing: &[BrokerMinuteBucket], added: &[api::FeedBrokers]) -> Vec<BrokerMinuteBucket> {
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
