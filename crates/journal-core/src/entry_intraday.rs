use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use domain::StockCode;
use serde::{Deserialize, Serialize};

pub const SESSION_OPEN_MINUTE: u16 = 540;
const LAST_WINDOW_SECS: u32 = 600;
const PREVIOUS_WINDOW_SECS: u32 = 1800;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Minute {
    pub minute: u16,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramPoint {
    pub secs: u32,
    pub net_won: f64,
}

#[derive(Debug, Default)]
pub struct DayValues {
    cumulative: HashMap<StockCode, Vec<(u16, f64)>>,
    ranked: Mutex<HashMap<u16, Arc<Vec<f64>>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueRank {
    pub rank: u32,
    pub ranked: u32,
}

impl DayValues {
    pub fn from_minutes(minutes: HashMap<StockCode, BTreeMap<u16, f64>>) -> DayValues {
        let cumulative = minutes
            .into_iter()
            .map(|(code, by_minute)| {
                let mut total = 0.0;
                let points = by_minute.into_iter().filter(|(m, _)| *m >= SESSION_OPEN_MINUTE).map(|(m, v)| {
                    total += v;
                    (m, total)
                });
                (code, points.collect())
            })
            .collect();
        DayValues { cumulative, ranked: Mutex::default() }
    }

    fn before(points: &[(u16, f64)], minute: u16) -> f64 {
        points.partition_point(|(m, _)| *m < minute).checked_sub(1).map_or(0.0, |k| points[k].1)
    }

    pub fn has(&self, code: StockCode) -> bool {
        self.cumulative.contains_key(&code)
    }

    pub fn rank(&self, code: StockCode, minute: u16) -> Option<ValueRank> {
        let own = Self::before(self.cumulative.get(&code)?, minute);
        if own <= 0.0 {
            return None;
        }
        let sorted = self
            .ranked
            .lock()
            .expect("거래대금 순위 잠금")
            .entry(minute)
            .or_insert_with(|| {
                let mut values: Vec<f64> = self.cumulative.values().map(|points| Self::before(points, minute)).filter(|v| *v > 0.0).collect();
                values.sort_by(|a, b| b.total_cmp(a));
                Arc::new(values)
            })
            .clone();
        Some(ValueRank { rank: sorted.partition_point(|v| *v > own) as u32 + 1, ranked: sorted.len() as u32 })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToEntry {
    pub high: f64,
    pub low: f64,
    pub vwap: Option<f64>,
    pub value: f64,
    pub volume: f64,
}

pub fn entry_minute(secs: u32) -> u16 {
    u16::try_from(secs / 60).unwrap_or(u16::MAX)
}

fn session_before(minutes: &[Minute], entry_minute: u16) -> impl Iterator<Item = &Minute> {
    minutes.iter().filter(move |m| m.minute >= SESSION_OPEN_MINUTE && m.minute < entry_minute)
}

pub fn up_to_entry(minutes: &[Minute], entry_minute: u16, price: f64) -> ToEntry {
    let mut out = ToEntry { high: price, low: price, vwap: None, value: 0.0, volume: 0.0 };
    for m in session_before(minutes, entry_minute) {
        out.high = out.high.max(m.high);
        out.low = out.low.min(m.low);
        out.value += m.value;
        out.volume += m.volume;
    }
    out.vwap = (out.volume > 0.0).then(|| out.value / out.volume);
    out
}

pub fn volume_before(minutes: &[Minute], entry_minute: u16) -> f64 {
    session_before(minutes, entry_minute).map(|m| m.volume).sum()
}

pub fn index_change_pct(minutes: &[Minute], entry_minute: u16, prev_close: f64) -> Option<f64> {
    let last = session_before(minutes, entry_minute).max_by_key(|m| m.minute)?;
    (prev_close > 0.0 && last.close.is_finite()).then(|| (last.close / prev_close - 1.0) * 100.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramAtEntry {
    pub to_entry: f64,
    pub last_window: f64,
    pub previous_window: f64,
    pub day: Option<f64>,
}

fn cumulative_at(points: &[ProgramPoint], secs: u32) -> f64 {
    let at = points.partition_point(|p| p.secs < secs);
    at.checked_sub(1).map_or(0.0, |k| points[k].net_won)
}

pub fn program_at(points: &[ProgramPoint], entry_secs: u32) -> ProgramAtEntry {
    let sorted: Vec<ProgramPoint>;
    let ordered = if points.is_sorted_by_key(|p| p.secs) {
        points
    } else {
        sorted = {
            let mut copy = points.to_vec();
            copy.sort_by_key(|p| p.secs);
            copy
        };
        &sorted
    };
    let to_entry = cumulative_at(ordered, entry_secs);
    let window_start = entry_secs.saturating_sub(LAST_WINDOW_SECS);
    let before_window = cumulative_at(ordered, window_start);
    ProgramAtEntry {
        to_entry,
        last_window: to_entry - before_window,
        previous_window: before_window - cumulative_at(ordered, window_start.saturating_sub(PREVIOUS_WINDOW_SECS)),
        day: ordered.last().map(|p| p.net_won),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryIntradaySummary {
    pub to_entry: ToEntry,
    pub volume_before: f64,
    pub index_change_pct: Option<f64>,
    pub program: Option<ProgramAtEntry>,
}

pub fn compute_entry_intraday(
    minutes: &[Minute],
    entry_secs: u32,
    price: f64,
    index_minutes: Option<&[Minute]>,
    index_prev_close: Option<f64>,
    program_points: Option<&[ProgramPoint]>,
) -> EntryIntradaySummary {
    let minute = entry_minute(entry_secs);
    EntryIntradaySummary {
        to_entry: up_to_entry(minutes, minute, price),
        volume_before: volume_before(minutes, minute),
        index_change_pct: index_minutes.zip(index_prev_close).and_then(|(bars, prev)| index_change_pct(bars, minute, prev)),
        program: program_points.map(|points| program_at(points, entry_secs)),
    }
}
