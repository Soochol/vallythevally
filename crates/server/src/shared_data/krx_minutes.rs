use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use domain::{KstDate, StockCode};

use super::minute::MinuteBar;
use super::minute_closed::is_krx_regular_minute;

pub const KRX_MINUTE_STEPS: [u16; 7] = [1, 3, 5, 10, 15, 30, 60];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompactMinuteBar {
    pub minute: u16,
    pub open_won: u32,
    pub high_won: u32,
    pub low_won: u32,
    pub close_won: u32,
    pub volume: u64,
    pub value_won: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KrxStockMinutes {
    pub last_sec: u32,
    periods: [Vec<CompactMinuteBar>; 7],
}

impl KrxStockMinutes {
    pub fn of_minutes(minutes: &BTreeMap<u16, MinuteBar>) -> Option<KrxStockMinutes> {
        let mut bars_1m = Vec::new();
        let mut last_sec = 0_u32;
        for (&minute, bar) in minutes {
            if !is_krx_regular_minute(minute) {
                continue;
            }
            let volume = u64::try_from(bar.volume).unwrap_or(0);
            if volume == 0 {
                continue;
            }
            let value_won = u64::try_from(bar.value).unwrap_or(0);
            let open_won = won_u32(bar.open);
            let high_won = won_u32(bar.high);
            let low_won = won_u32(bar.low);
            let close_won = won_u32(bar.close);
            if open_won == 0 || high_won == 0 || low_won == 0 || close_won == 0 {
                continue;
            }
            last_sec = last_sec.max(bar.last_sec);
            bars_1m.push(CompactMinuteBar { minute, open_won, high_won, low_won, close_won, volume, value_won });
        }
        if bars_1m.is_empty() {
            return None;
        }
        let periods = std::array::from_fn(|idx| {
            if idx == 0 {
                bars_1m.clone()
            } else {
                aggregate_compact_minutes(&bars_1m, KRX_MINUTE_STEPS[idx])
            }
        });
        Some(KrxStockMinutes { last_sec, periods })
    }

    pub fn bars(&self, period_index: usize) -> &[CompactMinuteBar] {
        &self.periods[period_index]
    }
}

#[derive(Debug, Clone)]
pub struct KrxMinuteSnapshot {
    pub day: Option<KstDate>,
    pub generation: u64,
    pub latest_sec: Option<u32>,
    pub stocks: Arc<HashMap<StockCode, Arc<KrxStockMinutes>>>,
}

impl KrxMinuteSnapshot {
    pub fn bars(&self, code: &StockCode, period_index: usize) -> &[CompactMinuteBar] {
        self.stocks.get(code).map_or(&[], |stock| stock.bars(period_index))
    }

    pub fn has_stock(&self, code: &StockCode) -> bool {
        self.stocks.contains_key(code)
    }
}

fn won_u32(price: f64) -> u32 {
    if !price.is_finite() || price <= 0.0 {
        return 0;
    }
    price.round().clamp(1.0, u32::MAX as f64) as u32
}

pub fn aggregate_compact_minutes(bars_1m: &[CompactMinuteBar], step: u16) -> Vec<CompactMinuteBar> {
    let mut out: Vec<CompactMinuteBar> = Vec::with_capacity(bars_1m.len().div_ceil(usize::from(step)));
    for &bar in bars_1m {
        let bucket = bar.minute - bar.minute % step;
        match out.last_mut() {
            Some(last) if last.minute == bucket => {
                last.high_won = last.high_won.max(bar.high_won);
                last.low_won = last.low_won.min(bar.low_won);
                last.close_won = bar.close_won;
                last.volume = last.volume.saturating_add(bar.volume);
                last.value_won = last.value_won.saturating_add(bar.value_won);
            }
            _ => out.push(CompactMinuteBar { minute: bucket, ..bar }),
        }
    }
    out
}
