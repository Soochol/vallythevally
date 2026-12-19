use std::cmp::Ordering;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::time::{Duration, Instant};

use domain::KstDate;
use indicators::{Folded, Memory};

use super::engine::change_rate;
use super::exact::Exact;
use super::line::{Cell, Kind, Line, PivotBreakoutState, extreme_field, near, stored_exponent, within};
use super::memory::fold::{build_bar_input, max_positive_shift};
use super::memory::{Edition, PeriodBars, StoredStock};
use super::period::CalendarPeriod;
use super::rules::{Invalid, RunnableScreen};
use super::store::{MicroSums, StoreError, exclusion_mask, price_of};
use crate::api::{
    self, BarField, Condition, ExcludeKind, Extreme, Screen, ScreenPeriod, ScreenerHistoryExcluded, ScreenerHistoryRefusal,
    ScreenerHistoryRefusalTarget, ScreenerHistoryResult, ScreenerHistoryRow, ScreenerHistorySort, SymbolCode,
};
use crate::compute_gate::Stop;

pub(crate) const DEFAULT_HISTORY_LIMIT: u32 = 5_000;
pub(crate) const MAX_HISTORY_LIMIT: u32 = 50_000;
pub(crate) const HISTORY_TIME_LIMIT: Duration = Duration::from_secs(5);
pub(crate) const MAX_HISTORY_CONCURRENCY: usize = 4;

const MAX_HISTORY_THREADS: usize = 8;
const PARALLEL_MIN_STOCKS: usize = 64;
const WORK_CHUNK_STOCKS: usize = 32;

const STATUS_EXCLUDE_REASON: &str = "오늘 지정 상태라 지난 날짜에는 알 수 없습니다";
const RANK_REASON: &str = "순위 조건은 지난 날짜에는 실행할 수 없습니다";
const QUOTE_REASON: &str = "호가 조건은 지난 날짜에는 실행할 수 없습니다";
const HIGHER_PERIOD_REASON: &str = "주봉·월봉 조건은 지난 날짜에는 실행할 수 없습니다";
const MINUTE_PERIOD_REASON: &str = "분봉 조건은 지난 날짜에는 실행할 수 없습니다";

#[derive(Debug)]
pub(crate) enum HistoryRunError {
    Stopped(Stop),
    Store(StoreError),
}

impl From<StoreError> for HistoryRunError {
    fn from(error: StoreError) -> Self {
        HistoryRunError::Store(error)
    }
}

pub(crate) fn add_years_clamped(date: KstDate, years: i32) -> KstDate {
    let target_year = date.year().saturating_add(years);
    KstDate::new(target_year, date.month(), date.day())
        .or_else(|| KstDate::new(target_year, date.month(), 28))
        .expect("유효한 날짜")
}

pub(crate) fn validate_range(from: KstDate, to: KstDate) -> Result<(), Invalid> {
    if from > to {
        return Err(Invalid::new(format!("시작일({from})은 종료일({to})보다 늦을 수 없습니다")));
    }
    let max_to = add_years_clamped(from, 2);
    if to > max_to {
        return Err(Invalid::new(format!("과거 실행 기간은 최대 2년입니다: {from} ~ {to}")));
    }
    Ok(())
}

pub(crate) fn resolve_limit(limit: Option<u32>) -> Result<u32, Invalid> {
    let resolved = limit.unwrap_or(DEFAULT_HISTORY_LIMIT);
    if (1..=MAX_HISTORY_LIMIT).contains(&resolved) {
        Ok(resolved)
    } else {
        Err(Invalid::new(format!("limit는 1~{MAX_HISTORY_LIMIT}여야 합니다: {resolved}")))
    }
}

fn is_status_exclude(kind: ExcludeKind) -> bool {
    match kind {
        ExcludeKind::Managed
        | ExcludeKind::InvestmentCautionAlert
        | ExcludeKind::InvestmentWarning
        | ExcludeKind::InvestmentDanger
        | ExcludeKind::InvestmentCaution
        | ExcludeKind::ShortTermOverheated
        | ExcludeKind::TradingHalted => true,
        ExcludeKind::Etf
        | ExcludeKind::Preferred
        | ExcludeKind::Reit
        | ExcludeKind::Spac
        | ExcludeKind::Etn
        | ExcludeKind::Infrastructure
        | ExcludeKind::MutualFund => false,
    }
}

fn period_refusal(period: ScreenPeriod) -> Option<&'static str> {
    match period {
        ScreenPeriod::Day => None,
        ScreenPeriod::Week | ScreenPeriod::Month => Some(HIGHER_PERIOD_REASON),
        ScreenPeriod::M1
        | ScreenPeriod::M3
        | ScreenPeriod::M5
        | ScreenPeriod::M10
        | ScreenPeriod::M15
        | ScreenPeriod::M30
        | ScreenPeriod::M60 => Some(MINUTE_PERIOD_REASON),
    }
}

fn condition_refusal(condition: &Condition) -> Option<&'static str> {
    match *condition {
        Condition::Rank { .. } => Some(RANK_REASON),
        Condition::QuoteWall { .. } | Condition::QuoteTotals { .. } => Some(QUOTE_REASON),
        Condition::NewHigh { period, .. }
        | Condition::NewLow { period, .. }
        | Condition::ValueRange { period, .. }
        | Condition::Change { period, .. }
        | Condition::NearExtreme { period, .. }
        | Condition::Surge { period, .. }
        | Condition::VolumePercent { period, .. }
        | Condition::VolumePivotBreakout { period, .. }
        | Condition::MaPosition { period, .. }
        | Condition::MaAlignment { period, .. }
        | Condition::MaCross { period, .. }
        | Condition::Rsi { period, .. }
        | Condition::Macd { period, .. }
        | Condition::Stochastic { period, .. }
        | Condition::Bollinger { period, .. }
        | Condition::Ichimoku { period, .. } => period_refusal(period),
        Condition::MarketCap { .. }
        | Condition::ProgramNetBuy { .. }
        | Condition::WhaleNetBuy { .. }
        | Condition::ViTriggered { .. } => None,
    }
}

pub(crate) fn refused_for_history(screen: &Screen) -> Vec<ScreenerHistoryRefusal> {
    let mut refused = Vec::new();
    for &exclude in &screen.exclude {
        if is_status_exclude(exclude) {
            refused.push(ScreenerHistoryRefusal {
                target: ScreenerHistoryRefusalTarget::Exclude { exclude },
                reason: STATUS_EXCLUDE_REASON.to_owned(),
            });
        }
    }
    for (index, condition) in screen.conditions.iter().enumerate() {
        if let Some(reason) = condition_refusal(condition) {
            refused.push(ScreenerHistoryRefusal {
                target: ScreenerHistoryRefusalTarget::Condition { index: index as u32 },
                reason: reason.to_owned(),
            });
        }
    }
    refused
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Standing {
    ListedTooShort,
    HistoryShort,
    Judged,
}

fn merge_standing(current: Standing, next: Standing) -> Standing {
    match (current, next) {
        (Standing::ListedTooShort, _) | (_, Standing::ListedTooShort) => Standing::ListedTooShort,
        (Standing::HistoryShort, _) | (_, Standing::HistoryShort) => Standing::HistoryShort,
        (Standing::Judged, Standing::Judged) => Standing::Judged,
    }
}

fn stock_start_cell(stock: &StoredStock, cal: &[KstDate]) -> Option<Cell> {
    let listed = stock.listed_on.and_then(|d| {
        cal.first().filter(|&&first| first <= d).map(|_| cal.partition_point(|&c| c < d) as Cell)
    });
    if stock.complete {
        let first_stored = stock.first_day.map(|d| cal.partition_point(|&c| c < d) as Cell);
        listed.max(first_stored)
    } else {
        listed
    }
}

fn standing_at_bar(
    line: &Line,
    stock: &StoredStock,
    cal: &[KstDate],
    start: Option<Cell>,
    cells: &[u32],
    bar_idx: usize,
) -> Standing {
    let as_of_cell = Cell::from(cells[bar_idx]);
    if start.is_some_and(|s| as_of_cell - s + 1 < line.needed_bars()) {
        return Standing::ListedTooShort;
    }
    let total_len = bar_idx + 1;
    let stored_from_listing = stock.first_day.zip(stock.listed_on).is_some_and(|(stored, listed)| stored <= listed);
    if stock.complete || stored_from_listing {
        return if (total_len as i64) < line.needed_bars() {
            Standing::ListedTooShort
        } else {
            Standing::Judged
        };
    }
    let needed = (u64::from(line.recent_bars) - 1) + line.needed_bars() as u64;
    let Some(first_idx) = (total_len as u64).checked_sub(needed) else {
        return Standing::HistoryShort;
    };
    let first_cell = cells[first_idx as usize] as usize;
    let covered = stock.first_day.is_some_and(|stored| stored <= cal[first_cell]);
    if covered { Standing::Judged } else { Standing::HistoryShort }
}

fn line_cost(line: &Line) -> u8 {
    match &line.kind {
        Kind::ValueRange { .. } => 0,
        Kind::Change { .. } => 1,
        Kind::VolumePercent { .. } => 2,
        Kind::Surge { .. } => 3,
        Kind::NewExtreme { .. } => 4,
        Kind::NearExtreme { .. } => 5,
        Kind::VolumePivotBreakout(_) => 6,
        Kind::Indicator(ind) if ind.all_bounded_memory() => 7,
        Kind::Indicator(_) => 8,
        Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } => 9,
    }
}

fn micro_i128(value: f64) -> i128 {
    if value.is_finite() { value.round() as i128 } else { 0 }
}

fn micro_u64(value: f64) -> u64 {
    if value.is_finite() { value.round().max(0.0) as u64 } else { 0 }
}

fn eligible_bounds(eligible: &[bool], check_start: usize) -> Option<(usize, usize)> {
    let first = eligible.iter().position(|&b| b)?;
    let last = eligible.iter().rposition(|&b| b)?;
    Some((check_start + first, check_start + last))
}

#[derive(Default)]
struct WorkerScratch {
    eligible: Vec<bool>,
    window: VecDeque<(usize, u128)>,
}

#[derive(Default)]
struct WorkerOutput {
    rows: Vec<ScreenerHistoryRow>,
    symbols: u32,
    no_data: u32,
    listed_too_short: u32,
    history_short: u32,
}

fn apply_line(
    line: &Line,
    bars: &PeriodBars,
    range: std::ops::Range<usize>,
    cells: &[u32],
    check_start: usize,
    eligible: &mut [bool],
    window: &mut VecDeque<(usize, u128)>,
) -> bool {
    let Some((first_elig, last_elig)) = eligible_bounds(eligible, check_start) else {
        return false;
    };
    let end = last_elig + 1;
    let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
    let hit_start = first_elig.saturating_sub(recent_bars - 1);

    match line.kind {
        Kind::ValueRange { field, min, max } => {
            let col = bars.column(field);
            let exp = stored_exponent(ScreenPeriod::Day, field);
            if recent_bars == 1 {
                for i in first_elig..end {
                    let slot = &mut eligible[i - check_start];
                    if *slot && !within(Exact::new(false, col.at(range.start + i), exp), min, max, 1) {
                        *slot = false;
                    }
                }
            } else {
                let mut last_hit = None;
                for i in hit_start..end {
                    if within(Exact::new(false, col.at(range.start + i), exp), min, max, 1) {
                        last_hit = Some(i);
                    }
                    if i >= first_elig {
                        eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                    }
                }
            }
        }
        Kind::Change { back, min_pct, max_pct } => {
            let col = bars.column(BarField::Close);
            let back = back as usize;
            if recent_bars == 1 {
                for i in first_elig..end {
                    let slot = &mut eligible[i - check_start];
                    if !*slot {
                        continue;
                    }
                    if i < back {
                        *slot = false;
                        continue;
                    }
                    let (from, to) = (col.at(range.start + i - back), col.at(range.start + i));
                    if !within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from) {
                        *slot = false;
                    }
                }
            } else {
                let scan_start = hit_start.max(back);
                for i in first_elig..scan_start.min(end) {
                    eligible[i - check_start] = false;
                }
                let mut last_hit = None;
                for i in scan_start..end {
                    let (from, to) = (col.at(range.start + i - back), col.at(range.start + i));
                    if within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from) {
                        last_hit = Some(i);
                    }
                    if i >= first_elig {
                        eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                    }
                }
            }
        }
        Kind::VolumePercent { min_pct } => {
            let col = bars.column(BarField::Volume);
            if recent_bars == 1 {
                for i in first_elig..end {
                    let slot = &mut eligible[i - check_start];
                    if !*slot {
                        continue;
                    }
                    if i < 1 {
                        *slot = false;
                        continue;
                    }
                    let prev = col.at(range.start + i - 1);
                    if !(prev > 0 && Exact::new(false, col.at(range.start + i), 2) >= min_pct.times(prev)) {
                        *slot = false;
                    }
                }
            } else {
                let scan_start = hit_start.max(1);
                for i in first_elig..scan_start.min(end) {
                    eligible[i - check_start] = false;
                }
                let mut last_hit = None;
                for i in scan_start..end {
                    let prev = col.at(range.start + i - 1);
                    if prev > 0 && Exact::new(false, col.at(range.start + i), 2) >= min_pct.times(prev) {
                        last_hit = Some(i);
                    }
                    if i >= first_elig {
                        eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                    }
                }
            }
        }
        Kind::Surge { field, n, times } => {
            let col = bars.column(field);
            let n = n as usize;
            let first = hit_start.max(n);
            for i in first_elig..first.min(end) {
                eligible[i - check_start] = false;
            }
            if first < end {
                let mut before: u128 = (first - n..first).map(|j| col.at(range.start + j)).sum();
                let mut last_hit = None;
                for i in first..end {
                    if i > first {
                        before = before + col.at(range.start + i - 1) - col.at(range.start + i - 1 - n);
                    }
                    let val = col.at(range.start + i);
                    if val > 0 && Exact::new(false, val * n as u128, 0) >= times.times(before) {
                        last_hit = Some(i);
                    }
                    if i >= first_elig {
                        eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                    }
                }
            }
        }
        Kind::NewExtreme { extreme, field, n } => {
            let col = bars.column(field);
            let n = n as usize;
            let scan_start = hit_start.saturating_sub(n - 1);
            let outlasts = |older: u128, newer: u128| match extreme {
                Extreme::High => older > newer,
                Extreme::Low => older < newer,
            };
            window.clear();
            let mut last_hit = None;
            for i in scan_start..end {
                let val = col.at(range.start + i);
                while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                    window.pop_back();
                }
                window.push_back((i, val));
                while window.front().is_some_and(|&(j, _)| i - j >= n) {
                    window.pop_front();
                }
                if i >= hit_start && i + 1 >= n && val == window[0].1 {
                    last_hit = Some(i);
                }
                if i >= first_elig {
                    eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                }
            }
        }
        Kind::NearExtreme { extreme, n, within_pct } => {
            let ext_col = bars.column(extreme_field(extreme));
            let close_col = bars.column(BarField::Close);
            let n = n as usize;
            let scan_start = hit_start.saturating_sub(n - 1);
            let outlasts = |older: u128, newer: u128| match extreme {
                Extreme::High => older > newer,
                Extreme::Low => older < newer,
            };
            window.clear();
            let mut last_hit = None;
            for i in scan_start..end {
                let val = ext_col.at(range.start + i);
                while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                    window.pop_back();
                }
                window.push_back((i, val));
                while window.front().is_some_and(|&(j, _)| i - j >= n) {
                    window.pop_front();
                }
                if i >= hit_start && i + 1 >= n && near(extreme, close_col.at(range.start + i), window[0].1, within_pct) {
                    last_hit = Some(i);
                }
                if i >= first_elig {
                    eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                }
            }
        }
        Kind::VolumePivotBreakout(options) => {
            let volume_col = bars.column(BarField::Volume);
            let high_col = bars.column(BarField::High);
            let close_col = bars.column(BarField::Close);
            let n = options.n as usize;
            window.clear();
            let mut state = PivotBreakoutState::default();
            let mut last_hit = None;
            for i in 0..end {
                let vol = volume_col.at(range.start + i);
                while window.back().is_some_and(|&(_, prev)| prev <= vol) {
                    window.pop_back();
                }
                window.push_back((i, vol));
                while window.front().is_some_and(|&(j, _)| i - j >= n) {
                    window.pop_front();
                }
                let is_new_vol_high = i + 1 >= n && window[0].0 == i;
                let high = high_col.at(range.start + i);
                let close = close_col.at(range.start + i);
                if state.step(&options, i, high, close, is_new_vol_high) {
                    last_hit = Some(i);
                }
                if i >= first_elig {
                    eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                }
            }
        }
        Kind::Indicator(ref ind) => {
            let specs = ind.specs();
            let reads_before = ind.reads_the_bar_before();
            let checked_before = ind.bars_checked_before();
            let mask = ind.input_mask();
            let first_read = hit_start.saturating_sub(checked_before);
            let mut froms = Vec::with_capacity(specs.len());
            let mut folded = Vec::with_capacity(specs.len());
            let mut min_from = end;
            for spec in specs {
                let from = match spec.memory() {
                    Memory::EveryBar => 0,
                    Memory::LastBars(b) => first_read.saturating_sub(b - 1),
                };
                froms.push(from);
                min_from = min_from.min(from);
                let keep = max_positive_shift(spec) + usize::from(reads_before) + 1;
                folded.push(Folded::new(spec, keep));
            }
            let mut last_hit = None;
            let mut ok = true;
            for i in min_from..end {
                let abs = range.start + i;
                let bar = build_bar_input(Cell::from(cells[i]), mask, |field| bars.column(field).at(abs));
                for (k, f) in folded.iter_mut().enumerate() {
                    if i >= froms[k] && f.push_confirmed_values(&bar).is_err() {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    break;
                }
                if i >= hit_start && ind.eval_confirmed(&folded, bars, abs, i > 0) {
                    last_hit = Some(i);
                }
                if i >= first_elig {
                    eligible[i - check_start] &= last_hit.is_some_and(|h| i - h < recent_bars);
                }
            }
            if !ok {
                eligible.fill(false);
                return false;
            }
        }
        Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } => {
            eligible.fill(false);
            return false;
        }
    }

    eligible.iter().any(|&b| b)
}

#[allow(clippy::too_many_arguments)]
fn eval_stock(
    edition: &Edition,
    screen: &RunnableScreen,
    ordered_lines: &[&Line],
    stock_idx: usize,
    from: KstDate,
    to: KstDate,
    scratch: &mut WorkerScratch,
    out: &mut WorkerOutput,
) -> Result<(), StoreError> {
    let stock = &edition.stocks[stock_idx];
    let bars = edition.bars(CalendarPeriod::Day);
    let range = bars.range(stock_idx);
    let cells = bars.cells(range.clone());
    let cal = &edition.calendar_days;

    let lo_idx = cells.partition_point(|&c| cal[c as usize] < from);
    let hi_idx = cells.partition_point(|&c| cal[c as usize] <= to);
    if lo_idx >= hi_idx {
        return Ok(());
    }

    let check_start = lo_idx.saturating_sub(1);
    let check_len = hi_idx - check_start;
    scratch.eligible.clear();
    scratch.eligible.resize(check_len, false);

    let start = stock_start_cell(stock, cal);
    let mut any_eligible = false;
    for i in check_start..hi_idx {
        let day = cal[cells[i] as usize];
        if stock.listed_on.is_some_and(|l| l > day) {
            if i >= lo_idx {
                out.listed_too_short = out.listed_too_short.saturating_add(1);
            }
            continue;
        }
        if stock.delisted_on.is_some_and(|d| d <= day) {
            continue;
        }
        let mut st = Standing::Judged;
        for &line in ordered_lines {
            st = merge_standing(st, standing_at_bar(line, stock, cal, start, cells, i));
            if st == Standing::ListedTooShort {
                break;
            }
        }
        match st {
            Standing::Judged => {
                scratch.eligible[i - check_start] = true;
                any_eligible = true;
            }
            Standing::ListedTooShort => {
                if i >= lo_idx {
                    out.listed_too_short = out.listed_too_short.saturating_add(1);
                }
            }
            Standing::HistoryShort => {
                if i >= lo_idx {
                    out.history_short = out.history_short.saturating_add(1);
                }
            }
        }
    }

    if !any_eligible {
        return Ok(());
    }

    if !screen.micros.is_empty() {
        let micro_since = edition.micro_since();
        let mut still_any = false;
        for i in check_start..hi_idx {
            let slot = &mut scratch.eligible[i - check_start];
            if !*slot {
                continue;
            }
            let day = cal[cells[i] as usize];
            if micro_since.is_none_or(|since| day < since) {
                *slot = false;
                if i >= lo_idx {
                    out.no_data = out.no_data.saturating_add(1);
                }
            } else {
                still_any = true;
            }
        }
        if !still_any {
            return Ok(());
        }
    }

    let close_col = bars.column(BarField::Close);
    if !screen.market_caps.is_empty() {
        let mut still_any = false;
        for i in check_start..hi_idx {
            let slot = &mut scratch.eligible[i - check_start];
            if !*slot {
                continue;
            }
            let close = price_of(close_col.at(range.start + i) as u64)?;
            if screen.market_caps.iter().all(|mc| mc.admits(close, stock.listed_shares)) {
                still_any = true;
            } else {
                *slot = false;
            }
        }
        if !still_any {
            return Ok(());
        }
    }

    if !screen.micros.is_empty() {
        let micro_rows = edition.micro(stock_idx);
        for rule in &screen.micros {
            let days = rule.days() as usize;
            let mut left = 0usize;
            let mut right = 0usize;
            let mut prog_sum = 0i128;
            let mut whale_sum = 0i128;
            let mut vi_sum = 0u64;
            let mut still_any = false;
            for (offset, &cell) in cells[check_start..hi_idx].iter().enumerate() {
                let cal_idx = cell as usize;
                let day = cal[cal_idx];
                let window_start = cal[cal_idx.saturating_sub(days - 1)];
                while right < micro_rows.len() && micro_rows[right].0 <= day {
                    let vals = micro_rows[right].1;
                    prog_sum += micro_i128(vals[0]);
                    whale_sum += micro_i128(vals[1]);
                    vi_sum = vi_sum.saturating_add(micro_u64(vals[2]));
                    right += 1;
                }
                while left < right && micro_rows[left].0 < window_start {
                    let vals = micro_rows[left].1;
                    prog_sum -= micro_i128(vals[0]);
                    whale_sum -= micro_i128(vals[1]);
                    vi_sum = vi_sum.saturating_sub(micro_u64(vals[2]));
                    left += 1;
                }
                let slot = &mut scratch.eligible[offset];
                if !*slot {
                    continue;
                }
                if left == right {
                    *slot = false;
                    continue;
                }
                let sums = MicroSums {
                    program_net_won: prog_sum,
                    whale_net_won: whale_sum,
                    vi_count: vi_sum.min(u64::from(u32::MAX)) as u32,
                };
                if rule.admits(Some(&sums)) {
                    still_any = true;
                } else {
                    *slot = false;
                }
            }
            if !still_any {
                return Ok(());
            }
        }
    }

    for &line in ordered_lines {
        if !apply_line(line, bars, range.clone(), cells, check_start, &mut scratch.eligible, &mut scratch.window) {
            return Ok(());
        }
    }

    let traded_col = bars.column(BarField::TradedValue);
    let mut emitted_for_stock = false;
    for i in lo_idx..hi_idx {
        let cur = scratch.eligible[i - check_start];
        let prev = if i == 0 { false } else { scratch.eligible[i - 1 - check_start] };
        if cur && !prev {
            let close_price = price_of(close_col.at(range.start + i) as u64)?;
            let rate = if i > 0 {
                let prev_price = price_of(close_col.at(range.start + i - 1) as u64)?;
                Some(change_rate(close_price, prev_price))
            } else {
                None
            };
            let traded_million_won = Some(traded_col.at(range.start + i) as u64);
            out.rows.push(ScreenerHistoryRow {
                symbol: SymbolCode(stock.code.as_str().to_owned()),
                name: stock.name.clone(),
                day: api::KstDate(cal[cells[i] as usize]),
                close: close_price.to_f64(),
                change_rate: rate,
                traded_million_won,
            });
            emitted_for_stock = true;
        }
    }
    if emitted_for_stock {
        out.symbols = out.symbols.saturating_add(1);
    }
    Ok(())
}

fn check_stop(cancel: &AtomicBool, deadline: Option<Instant>) -> Option<Stop> {
    if cancel.load(AtomicOrdering::Relaxed) {
        Some(Stop::Cancelled)
    } else if deadline.is_some_and(|end| Instant::now() >= end) {
        Some(Stop::TimeLimit)
    } else {
        None
    }
}

fn cmp_opt_f64_desc(a: Option<f64>, b: Option<f64>) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => y.total_cmp(&x),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn cmp_opt_f64_asc(a: Option<f64>, b: Option<f64>) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => x.total_cmp(&y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn cmp_opt_u64_asc(a: Option<u64>, b: Option<u64>) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn sort_rows(rows: &mut [ScreenerHistoryRow], sort: ScreenerHistorySort) {
    rows.sort_by(|a, b| {
        let primary = match sort {
            ScreenerHistorySort::DayDesc => b.day.cmp(&a.day),
            ScreenerHistorySort::DayAsc => a.day.cmp(&b.day),
            ScreenerHistorySort::ChangeRateDesc => cmp_opt_f64_desc(a.change_rate, b.change_rate),
            ScreenerHistorySort::ChangeRateAsc => cmp_opt_f64_asc(a.change_rate, b.change_rate),
            ScreenerHistorySort::CloseDesc => b.close.total_cmp(&a.close),
            ScreenerHistorySort::CloseAsc => a.close.total_cmp(&b.close),
            ScreenerHistorySort::TradedDesc => b.traded_million_won.cmp(&a.traded_million_won),
            ScreenerHistorySort::TradedAsc => cmp_opt_u64_asc(a.traded_million_won, b.traded_million_won),
            ScreenerHistorySort::NameAsc => a.name.cmp(&b.name),
            ScreenerHistorySort::NameDesc => b.name.cmp(&a.name),
        };
        primary
            .then_with(|| b.day.cmp(&a.day))
            .then_with(|| a.symbol.0.cmp(&b.symbol.0))
    });
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_history(
    edition: &Edition,
    screen: &RunnableScreen,
    from: KstDate,
    to: KstDate,
    sort: ScreenerHistorySort,
    limit: u32,
    cancel: &AtomicBool,
    deadline: Option<Instant>,
) -> Result<ScreenerHistoryResult, HistoryRunError> {
    if let Some(stop) = check_stop(cancel, deadline) {
        return Err(HistoryRunError::Stopped(stop));
    }

    let unwanted = exclusion_mask(&screen.exclude);
    let candidates: Vec<usize> = edition
        .stocks
        .iter()
        .enumerate()
        .filter(|(_, s)| screen.covers(s.market) && s.excludable_as & unwanted == 0)
        .map(|(idx, _)| idx)
        .collect();

    let mut ordered_lines: Vec<&Line> = screen.lines.iter().collect();
    ordered_lines.sort_by_key(|line| line_cost(line));

    let threads = if candidates.len() < PARALLEL_MIN_STOCKS {
        1
    } else {
        std::thread::available_parallelism()
            .map(usize::from)
            .unwrap_or(4)
            .clamp(1, MAX_HISTORY_THREADS)
    };

    let worker_results: Vec<Result<WorkerOutput, HistoryRunError>> = if threads <= 1 {
        let mut scratch = WorkerScratch::default();
        let mut out = WorkerOutput::default();
        let mut err = None;
        for (pos, &stock_idx) in candidates.iter().enumerate() {
            if pos % WORK_CHUNK_STOCKS == 0
                && let Some(stop) = check_stop(cancel, deadline)
            {
                err = Some(HistoryRunError::Stopped(stop));
                break;
            }
            if let Err(e) = eval_stock(edition, screen, &ordered_lines, stock_idx, from, to, &mut scratch, &mut out) {
                err = Some(HistoryRunError::Store(e));
                break;
            }
        }
        vec![match err {
            Some(e) => Err(e),
            None => Ok(out),
        }]
    } else {
        let next = AtomicUsize::new(0);
        let ordered_ref = &ordered_lines;
        let candidates_ref = &candidates;
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..threads)
                .map(|_| {
                    scope.spawn(|| {
                        let mut scratch = WorkerScratch::default();
                        let mut out = WorkerOutput::default();
                        loop {
                            if let Some(stop) = check_stop(cancel, deadline) {
                                return Err(HistoryRunError::Stopped(stop));
                            }
                            let start = next.fetch_add(WORK_CHUNK_STOCKS, AtomicOrdering::Relaxed);
                            if start >= candidates_ref.len() {
                                break;
                            }
                            let end = (start + WORK_CHUNK_STOCKS).min(candidates_ref.len());
                            for &stock_idx in &candidates_ref[start..end] {
                                eval_stock(edition, screen, ordered_ref, stock_idx, from, to, &mut scratch, &mut out)?;
                            }
                        }
                        Ok(out)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().expect("과거 실행 작업 스레드"))
                .collect()
        })
    };

    let mut all_rows = Vec::new();
    let mut symbols = 0u32;
    let mut excluded = ScreenerHistoryExcluded::default();
    for res in worker_results {
        let out = res?;
        all_rows.extend(out.rows);
        symbols = symbols.saturating_add(out.symbols);
        excluded.no_data = excluded.no_data.saturating_add(out.no_data);
        excluded.listed_too_short = excluded.listed_too_short.saturating_add(out.listed_too_short);
        excluded.history_short = excluded.history_short.saturating_add(out.history_short);
    }

    let total = all_rows.len() as u32;
    sort_rows(&mut all_rows, sort);
    let truncated = all_rows.len() > limit as usize;
    all_rows.truncate(limit as usize);

    Ok(ScreenerHistoryResult {
        from: api::KstDate(from),
        to: api::KstDate(to),
        total,
        symbols,
        rows: all_rows,
        truncated,
        excluded,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};
    use std::num::NonZeroU64;

    use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Venue, Volume, Weekday};
    use indicators::MaMethod;
    use serde_json::json;

    use super::*;
    use crate::api::{
        BollingerTest, Bound, Broker, Direction, IchimokuTest, MaOrder, MacdTest, Market, MinuteBarMode,
        PriceField, RecentBars, RsiTest, Side, StochasticTest, SurgeField,
    };
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::Observation;
    use crate::screener::engine;
    use crate::screener::rules::parse_screen;
    use crate::screener::store::{DayBar, Store, Write};
    use crate::screener::summary::{CollectionBasis, CollectionId, MissingSummary, StockSummary, SummaryBatch};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
        std::iter::successors(Some(from), |d| Some(d.add_days(1)))
            .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
            .take(count)
            .collect()
    }

    #[test]
    fn validate_range_accepts_up_to_two_years_including_leap_year_clamp_and_rejects_over() {
        assert!(validate_range(day(2024, 1, 2), day(2026, 1, 2)).is_ok());
        assert!(validate_range(day(2024, 1, 2), day(2026, 1, 3)).is_err());
        assert!(validate_range(day(2024, 2, 29), day(2026, 2, 28)).is_ok());
        assert!(validate_range(day(2024, 2, 29), day(2026, 3, 1)).is_err());
        assert!(validate_range(day(2026, 5, 10), day(2026, 5, 9)).is_err());
        assert!(validate_range(day(2026, 5, 10), day(2026, 5, 10)).is_ok());
    }

    #[test]
    fn refused_for_history_separates_status_excludes_and_unsupported_conditions_from_allowed() {
        let screen: Screen = serde_json::from_value(json!({
            "id": "S1",
            "name": "검증",
            "markets": ["kospi"],
            "exclude": ["etf", "preferred", "managed", "trading_halted"],
            "conditions": [
                {"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 20},
                {"kind": "rank", "by": "gain", "within": 10},
                {"kind": "new_high", "period": "W", "recentBars": 1, "field": "high", "n": 5},
                {"kind": "surge", "period": "5m", "recentBars": 1, "field": "volume", "n": 10, "times": 2.0},
                {"kind": "quote_wall", "period": "5m", "recentBars": 1, "side": "ask", "basis": "same", "test": "reach", "minWallWon": null},
                {"kind": "market_cap", "min": 100_000_000_000.0, "max": null},
                {"kind": "program_net_buy", "days": 3, "minMillionWon": 100.0, "maxMillionWon": null}
            ]
        }))
        .unwrap();
        let refused = refused_for_history(&screen);
        assert_eq!(refused.len(), 6);
        assert_eq!(refused[0].target, ScreenerHistoryRefusalTarget::Exclude { exclude: ExcludeKind::Managed });
        assert_eq!(refused[1].target, ScreenerHistoryRefusalTarget::Exclude { exclude: ExcludeKind::TradingHalted });
        assert_eq!(refused[2].target, ScreenerHistoryRefusalTarget::Condition { index: 1 });
        assert_eq!(refused[3].target, ScreenerHistoryRefusalTarget::Condition { index: 2 });
        assert_eq!(refused[4].target, ScreenerHistoryRefusalTarget::Condition { index: 3 });
        assert_eq!(refused[5].target, ScreenerHistoryRefusalTarget::Condition { index: 4 });
    }

    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0
        }

        fn range(&mut self, lo: u64, hi: u64) -> u64 {
            lo + (self.next() % (hi - lo + 1))
        }
    }

    struct SyntheticStock {
        code: StockCode,
        name: String,
        listed_on: Option<KstDate>,
        complete: bool,
        listed_shares: Option<NonZeroU64>,
        bars: Vec<DayBar>,
        micro: Vec<(KstDate, i64, i64, i32)>,
    }

    fn build_store_up_to(
        stocks: &[SyntheticStock],
        calendar: &[KstDate],
        cutoff: KstDate,
    ) -> (tempfile::TempDir, Store, Edition) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let listings: Vec<ScreenerListing> = stocks
            .iter()
            .map(|s| ScreenerListing {
                code: s.code,
                name: s.name.clone(),
                listed_on: s.listed_on,
                excludable_as: vec![],
                market: Market::Kospi,
                listed_shares: s.listed_shares,
            })
            .collect();
        store.replace_listing(&listings).unwrap();
        let cal_cut: Vec<KstDate> = calendar.iter().copied().filter(|&d| d <= cutoff).collect();
        store.extend_calendar(&cal_cut).unwrap();
        let writes: Vec<Write> = stocks
            .iter()
            .map(|s| {
                let mut bars: Vec<DayBar> = s.bars.iter().filter(|b| b.day <= cutoff).cloned().collect();
                if bars.last().is_some_and(|b| b.day < cutoff) {
                    let last_close = bars.last().unwrap().ohlcv.close();
                    bars.push(DayBar {
                        day: cutoff,
                        ohlcv: Ohlcv::try_new(last_close, last_close, last_close, last_close, Volume(0)).unwrap(),
                        traded: MillionWon(0),
                    });
                }
                Write::Extend { code: s.code, bars, reached_origin: s.complete }
            })
            .collect();
        store.write(&writes).unwrap();
        store.set_last_day(cutoff).unwrap();

        let (_, conn) = store.reader_at_generation().unwrap();
        for s in stocks {
            for &(d, prog, whale, vi) in &s.micro {
                if d <= cutoff {
                    let ymd = d.year() * 10_000 + i32::from(d.month()) * 100 + i32::from(d.day());
                    conn.execute(
                        "INSERT INTO daily_micro (symbol, date, program_net_won, whale_net_won, vi_count) VALUES (?, ?, ?, ?, ?)",
                        duckdb::params![s.code.as_str(), ymd, prog, whale, vi],
                    )
                    .unwrap();
                }
            }
        }
        let edition = Edition::load(&store).unwrap();
        (dir, store, edition)
    }

    fn today_picks(edition: &Edition, store: &Store, screen: &RunnableScreen) -> BTreeSet<StockCode> {
        let stored_day = edition.last_day().unwrap();
        let at = KstTime::from_kst_civil(stored_day, TimeOfDay::MIDNIGHT);
        let stocks: BTreeMap<_, _> = edition
            .stock_codes()
            .map(|code| (*code, StockSummary { received_at: at, result: Err(MissingSummary::OtherDate(stored_day)) }))
            .collect();
        let batch = SummaryBatch {
            id: CollectionId::next(),
            basis: CollectionBasis { generation: edition.generation(), update_epoch: 1 },
            target: stored_day.add_days(1),
            broker: Broker::Kiwoom,
            venue: Venue::Krx,
            started_at: at,
            completed_at: at,
            stocks,
        };
        let result = engine::screen(edition, screen, &batch, Observation::PreviousOnly(stored_day), store, None, engine::MicroContext::default()).unwrap();
        result.rows.iter().map(|r| StockCode::parse(&r.symbol.0).unwrap()).collect()
    }

    fn build_synthetic_market(seed: u64, with_halts: bool) -> (Vec<KstDate>, Vec<SyntheticStock>) {
        let mut rng = Lcg(seed);
        let days = open_days(day(2025, 1, 2), 90);
        let mut stocks = Vec::new();
        for i in 0..10 {
            let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
            let start_idx = if i < 6 { 0 } else { (rng.next() % 25) as usize };
            let complete = i % 3 != 0;
            let listed_on = Some(days[start_idx]);
            let listed_shares = if i == 9 { None } else { NonZeroU64::new(rng.range(500_000, 5_000_000)) };
            let mut price = rng.range(5_000, 30_000) * 100;
            let mut bars = Vec::new();
            let mut micro = Vec::new();
            for (d_idx, &d) in days.iter().enumerate().skip(start_idx) {
                if with_halts && d_idx > start_idx + 2 && d_idx % 17 == (i % 7) {
                    continue;
                }
                let step = rng.range(0, 12) as i64 - 6;
                price = ((price as i64) * (100 + step) / 100).max(500 * 100) as u64;
                let high = price + rng.range(0, 4) * 100;
                let low = price.saturating_sub(rng.range(0, 4) * 100).max(100);
                let open = rng.range(low, high);
                let vol = rng.range(100, 50_000);
                let traded = (price / 100) * vol / 1_000_000;
                let ohlcv = Ohlcv::try_new(
                    Price::from_centi(open).unwrap(),
                    Price::from_centi(high).unwrap(),
                    Price::from_centi(low).unwrap(),
                    Price::from_centi(price).unwrap(),
                    Volume(vol),
                )
                .unwrap();
                bars.push(DayBar { day: d, ohlcv, traded: MillionWon(traded.max(1)) });
                if d_idx >= 30 && rng.range(0, 2) > 0 {
                    let prog = (rng.range(0, 400) as i64 - 150) * 10_000_000;
                    let whale = (rng.range(0, 400) as i64 - 150) * 10_000_000;
                    let vi = if rng.range(0, 5) == 0 { 1 } else { 0 };
                    micro.push((d, prog, whale, vi));
                }
            }
            stocks.push(SyntheticStock {
                code,
                name: format!("종목{i}"),
                listed_on,
                complete,
                listed_shares,
                bars,
                micro,
            });
        }
        (days, stocks)
    }

    fn random_screen(rng: &mut Lcg) -> Screen {
        let rb = |n| RecentBars::try_from(n).unwrap();
        let pool: Vec<Condition> = vec![
            Condition::NewHigh { period: ScreenPeriod::Day, recent_bars: rb(rng.range(1, 3)), field: BarField::High, n: rng.range(3, 12) as u32 },
            Condition::ValueRange { period: ScreenPeriod::Day, recent_bars: rb(rng.range(1, 2)), field: BarField::Close, min: Bound(Some(6_000.0)), max: Bound(Some(25_000.0)) },
            Condition::Change { period: ScreenPeriod::Day, recent_bars: rb(rng.range(1, 3)), back: rng.range(1, 4) as u32, min_pct: Bound(Some(-3.0)), max_pct: Bound(Some(8.0)) },
            Condition::NearExtreme { period: ScreenPeriod::Day, recent_bars: rb(1), extreme: Extreme::High, n: 8, within_pct: 12.0 },
            Condition::Surge { period: ScreenPeriod::Day, recent_bars: rb(rng.range(1, 2)), field: SurgeField::Volume, n: 5, times: 1.2 },
            Condition::VolumePercent { period: ScreenPeriod::Day, recent_bars: rb(rng.range(1, 2)), min_pct: 110.0 },
            Condition::VolumePivotBreakout {
                period: ScreenPeriod::Day,
                recent_bars: rb(rng.range(1, 2)),
                n: 4,
                streak: None,
                within: None,
                close_vs_pivot_min_pct: None,
                close_vs_pivot_max_pct: None,
            },
            Condition::VolumePivotBreakout {
                period: ScreenPeriod::Day,
                recent_bars: rb(rng.range(1, 2)),
                n: 4,
                streak: Some(2),
                within: Some(5),
                close_vs_pivot_min_pct: Some(-10.0),
                close_vs_pivot_max_pct: Some(20.0),
            },
            Condition::MaPosition { period: ScreenPeriod::Day, recent_bars: rb(1), field: PriceField::Close, method: MaMethod::Sma, length: 5, side: Side::Above },
            Condition::MaAlignment { period: ScreenPeriod::Day, recent_bars: rb(1), method: MaMethod::Ema, lengths: vec![3, 7], order: MaOrder::Bullish },
            Condition::MaCross { period: ScreenPeriod::Day, recent_bars: rb(3), method: MaMethod::Sma, fast: Some(3), slow: 7, direction: Direction::Up },
            Condition::Rsi { period: ScreenPeriod::Day, recent_bars: rb(2), length: 6, test: RsiTest::Range { min: Bound(Some(35.0)), max: Bound(None) } },
            Condition::Macd { period: ScreenPeriod::Day, recent_bars: rb(2), fast: 4, slow: 9, signal: 3, test: MacdTest::VsSignal { side: Side::Above } },
            Condition::Stochastic { period: ScreenPeriod::Day, recent_bars: rb(2), k: 5, d: 3, smooth: 3, test: StochasticTest::Range { min: Bound(Some(20.0)), max: Bound(Some(85.0)) } },
            Condition::Bollinger { period: ScreenPeriod::Day, recent_bars: rb(2), length: 6, k: 1.0, test: BollingerTest::Outside { side: Side::Above } },
            Condition::Ichimoku { period: ScreenPeriod::Day, recent_bars: rb(1), conversion: 3, base: 6, span_b: 10, displacement: 5, test: IchimokuTest::Cloud { side: Side::Above } },
            Condition::MarketCap { min: Bound(Some(1_000_000_000.0)), max: Bound(None) },
            Condition::ProgramNetBuy { days: 3, min_million_won: Bound(Some(-500.0)), max_million_won: Bound(None) },
        ];
        let count = rng.range(1, 3) as usize;
        let mut conditions = Vec::with_capacity(count);
        for _ in 0..count {
            let pick = (rng.next() as usize) % pool.len();
            conditions.push(pool[pick].clone());
        }
        Screen {
            id: "P1".into(),
            name: "속성검증".into(),
            markets: vec![],
            exclude: vec![],
            conditions,
            minute_bars: MinuteBarMode::Confirmed,
        }
    }

    #[test]
    fn property_history_matches_today_run_difference_on_contiguous_and_halted_markets() {
        for &(seed, with_halts) in &[(11u64, false), (29u64, false), (47u64, true)] {
            let (days, stocks) = build_synthetic_market(seed, with_halts);
            let last_day = *days.last().unwrap();
            let (_full_dir, _full_store, full_edition) = build_store_up_to(&stocks, &days, last_day);
            let mut rng = Lcg(seed ^ 0x9e37_79b9_7f4a_7c15);
            let target_indices = [48usize, 62, 76, days.len() - 1];
            let mut store_cache: BTreeMap<KstDate, (tempfile::TempDir, Store, Edition)> = BTreeMap::new();

            for trial in 0..24 {
                let screen = random_screen(&mut rng);
                let runnable = parse_screen(&screen).unwrap();
                let target_idx = target_indices[trial % target_indices.len()];
                let target_day = days[target_idx];

                let cancel = AtomicBool::new(false);
                let hist = run_history(
                    &full_edition,
                    &runnable,
                    target_day,
                    target_day,
                    ScreenerHistorySort::DayDesc,
                    DEFAULT_HISTORY_LIMIT,
                    &cancel,
                    None,
                )
                .unwrap();
                let hist_syms: BTreeSet<StockCode> = hist.rows.iter().map(|r| StockCode::parse(&r.symbol.0).unwrap()).collect();

                let at_d = {
                    let (_, store, edition) = store_cache
                        .entry(target_day)
                        .or_insert_with(|| build_store_up_to(&stocks, &days, target_day));
                    today_picks(edition, store, &runnable)
                };

                if !with_halts {
                    let prev_day = days[target_idx - 1];
                    let at_prev = {
                        let (_, store, edition) = store_cache
                            .entry(prev_day)
                            .or_insert_with(|| build_store_up_to(&stocks, &days, prev_day));
                        today_picks(edition, store, &runnable)
                    };
                    let expected: BTreeSet<StockCode> = at_d.difference(&at_prev).copied().collect();
                    assert_eq!(
                        hist_syms, expected,
                        "seed={seed} trial={trial} day={target_day} conditions={:?}",
                        screen.conditions
                    );
                } else {
                    let mut expected = BTreeSet::new();
                    let mut prev_picks: BTreeMap<KstDate, BTreeSet<StockCode>> = BTreeMap::new();
                    for s in &stocks {
                        let Some(pos) = s.bars.iter().position(|b| b.day == target_day) else {
                            continue;
                        };
                        if !at_d.contains(&s.code) {
                            continue;
                        }
                        if pos == 0 {
                            expected.insert(s.code);
                            continue;
                        }
                        let prev_bar_day = s.bars[pos - 1].day;
                        let at_prev = prev_picks.entry(prev_bar_day).or_insert_with(|| {
                            let (_, store, edition) = store_cache
                                .entry(prev_bar_day)
                                .or_insert_with(|| build_store_up_to(&stocks, &days, prev_bar_day));
                            today_picks(edition, store, &runnable)
                        });
                        if !at_prev.contains(&s.code) {
                            expected.insert(s.code);
                        }
                    }
                    assert_eq!(
                        hist_syms, expected,
                        "halted seed={seed} trial={trial} day={target_day} conditions={:?}",
                        screen.conditions
                    );
                }
            }
        }
    }
}
