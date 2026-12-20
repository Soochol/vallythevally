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
pub(crate) const MAX_HISTORY_WAITERS: usize = 16;

const MAX_HISTORY_THREADS: usize = 8;
const PARALLEL_MIN_STOCKS: usize = 64;
const WORK_CHUNK_STOCKS: usize = 32;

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

fn partition_excludes(excludes: &[ExcludeKind]) -> (Vec<ExcludeKind>, Vec<ExcludeKind>) {
    let mut applied = Vec::new();
    let mut skipped = Vec::new();
    for &exclude in excludes {
        if is_status_exclude(exclude) {
            if !skipped.contains(&exclude) {
                skipped.push(exclude);
            }
        } else {
            applied.push(exclude);
        }
    }
    (applied, skipped)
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

struct RecentWindow<'a> {
    eligible: &'a mut [bool],
    check_start: usize,
    first_elig: usize,
    recent_bars: usize,
    last_hit: Option<usize>,
}

impl<'a> RecentWindow<'a> {
    fn new(eligible: &'a mut [bool], check_start: usize, first_elig: usize, recent_bars: usize) -> Self {
        Self { eligible, check_start, first_elig, recent_bars, last_hit: None }
    }

    #[inline]
    fn step(&mut self, bar_idx: usize, hit: bool) {
        if hit {
            self.last_hit = Some(bar_idx);
        }
        if bar_idx >= self.first_elig {
            self.eligible[bar_idx - self.check_start] &=
                self.last_hit.is_some_and(|h| bar_idx - h < self.recent_bars);
        }
    }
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
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            for i in hit_start..end {
                let hit = within(Exact::new(false, col.at(range.start + i), exp), min, max, 1);
                recent.step(i, hit);
            }
        }
        Kind::Change { back, min_pct, max_pct } => {
            let col = bars.column(BarField::Close);
            let back = back as usize;
            let scan_start = hit_start.max(back);
            for i in first_elig..scan_start.min(end) {
                eligible[i - check_start] = false;
            }
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            for i in scan_start..end {
                let (from, to) = (col.at(range.start + i - back), col.at(range.start + i));
                let hit = within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from);
                recent.step(i, hit);
            }
        }
        Kind::VolumePercent { min_pct } => {
            let col = bars.column(BarField::Volume);
            let scan_start = hit_start.max(1);
            for i in first_elig..scan_start.min(end) {
                eligible[i - check_start] = false;
            }
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            for i in scan_start..end {
                let prev = col.at(range.start + i - 1);
                let hit = prev > 0 && Exact::new(false, col.at(range.start + i), 2) >= min_pct.times(prev);
                recent.step(i, hit);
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
                let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
                for i in first..end {
                    if i > first {
                        before = before + col.at(range.start + i - 1) - col.at(range.start + i - 1 - n);
                    }
                    let val = col.at(range.start + i);
                    let hit = val > 0 && Exact::new(false, val * n as u128, 0) >= times.times(before);
                    recent.step(i, hit);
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
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            for i in scan_start..end {
                let val = col.at(range.start + i);
                while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                    window.pop_back();
                }
                window.push_back((i, val));
                while window.front().is_some_and(|&(j, _)| i - j >= n) {
                    window.pop_front();
                }
                let hit = i >= hit_start && i + 1 >= n && val == window[0].1;
                recent.step(i, hit);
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
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            for i in scan_start..end {
                let val = ext_col.at(range.start + i);
                while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                    window.pop_back();
                }
                window.push_back((i, val));
                while window.front().is_some_and(|&(j, _)| i - j >= n) {
                    window.pop_front();
                }
                let hit = i >= hit_start && i + 1 >= n && near(extreme, close_col.at(range.start + i), window[0].1, within_pct);
                recent.step(i, hit);
            }
        }
        Kind::VolumePivotBreakout(options) => {
            let volume_col = bars.column(BarField::Volume);
            let high_col = bars.column(BarField::High);
            let close_col = bars.column(BarField::Close);
            let n = options.n as usize;
            window.clear();
            let mut state = PivotBreakoutState::default();
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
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
                let hit = state.step(&options, i, high, close, is_new_vol_high);
                recent.step(i, hit);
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
            let mut recent = RecentWindow::new(eligible, check_start, first_elig, recent_bars);
            let mut ok = true;
            for (i, &cell) in cells.iter().enumerate().take(end).skip(min_from) {
                let abs = range.start + i;
                let bar = build_bar_input(Cell::from(cell), mask, |field| bars.column(field).at(abs));
                for (k, f) in folded.iter_mut().enumerate() {
                    if i >= froms[k] && f.push_confirmed_values(&bar).is_err() {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    break;
                }
                let hit = i >= hit_start && ind.eval_confirmed(&folded, bars, abs, i > 0);
                recent.step(i, hit);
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

fn cmp_opt<T>(a: Option<T>, b: Option<T>, cmp: impl FnOnce(&T, &T) -> Ordering) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => cmp(&x, &y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn sort_rows(rows: &mut [ScreenerHistoryRow], sort: ScreenerHistorySort) {
    rows.sort_by(|a, b| {
        let primary = match sort {
            ScreenerHistorySort::DayDesc => b
                .day
                .cmp(&a.day)
                .then_with(|| cmp_opt(a.traded_million_won, b.traded_million_won, |x, y| y.cmp(x))),
            ScreenerHistorySort::DayAsc => a
                .day
                .cmp(&b.day)
                .then_with(|| cmp_opt(a.traded_million_won, b.traded_million_won, |x, y| y.cmp(x))),
            ScreenerHistorySort::ChangeRateDesc => cmp_opt(a.change_rate, b.change_rate, |x, y| y.total_cmp(x)),
            ScreenerHistorySort::ChangeRateAsc => cmp_opt(a.change_rate, b.change_rate, |x, y| x.total_cmp(y)),
            ScreenerHistorySort::CloseDesc => b.close.total_cmp(&a.close),
            ScreenerHistorySort::CloseAsc => a.close.total_cmp(&b.close),
            ScreenerHistorySort::TradedDesc => cmp_opt(a.traded_million_won, b.traded_million_won, |x, y| y.cmp(x)),
            ScreenerHistorySort::TradedAsc => cmp_opt(a.traded_million_won, b.traded_million_won, |x, y| x.cmp(y)),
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

    let (applied_excludes, skipped_excludes) = partition_excludes(&screen.exclude);
    let unwanted = exclusion_mask(&applied_excludes);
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
        skipped_excludes,
    })
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
