#[path = "history_eval.rs"]
mod eval;

use std::cmp::Ordering;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::time::{Duration, Instant};

use domain::KstDate;

use self::eval::{EvalTarget, PeriodScratch, PeriodSeries};
use super::custom::{CustomLine, Customs, StockSeries};
use super::engine::{Cells, Lookback, change_rate, last_traded_day_before};
use super::line::{BarRule, Cell, Kind, Line};
use super::memory::fold::PreviewBuf;
use super::memory::{Edition, StoredStock};
use super::period::CalendarPeriod;
use super::rules::{Invalid, RunnableScreen};
use super::store::{MicroSums, StoreError, exclusion_mask, price_of};
use crate::api::{
    self, BarField, Condition, ExcludeKind, Screen, ScreenPeriod, ScreenerHistoryExcluded, ScreenerHistoryRefusal,
    ScreenerHistoryRefusalTarget, ScreenerHistoryResult, ScreenerHistoryRow, ScreenerHistorySort, ScreenerSignal, SymbolCode,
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
const MINUTE_PERIOD_REASON: &str = "분봉 조건은 지난 날짜에는 실행할 수 없습니다";

#[derive(Debug)]
pub(crate) enum HistoryRunError {
    Stopped(Stop),
    Store(StoreError),
    Unbound,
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

fn condition_refusal(condition: &Condition) -> Option<&'static str> {
    match *condition {
        Condition::Rank { .. } => Some(RANK_REASON),
        Condition::QuoteWall { .. } | Condition::QuoteTotals { .. } | Condition::QuoteRatio { .. } => Some(QUOTE_REASON),
        Condition::CustomIndicator { period, .. }
        | Condition::NewHigh { period, .. }
        | Condition::NewLow { period, .. }
        | Condition::ValueRange { period, .. }
        | Condition::Change { period, .. }
        | Condition::PriceCompare { period, .. }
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
        | Condition::Ichimoku { period, .. } => super::period::is_minute(period).then_some(MINUTE_PERIOD_REASON),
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

fn standing_at_bar(
    lookback: Lookback,
    stock: &StoredStock,
    cal: &Cells,
    start: Option<Cell>,
    cells: &[u32],
    bar_idx: usize,
) -> Standing {
    let as_of_cell = Cell::from(cells[bar_idx]);
    if start.is_some_and(|s| as_of_cell - s + 1 < lookback.bars) {
        return Standing::ListedTooShort;
    }
    let total_len = bar_idx + 1;
    let stored_from_listing = stock.first_day.zip(stock.listed_on).is_some_and(|(stored, listed)| stored <= listed);
    if stock.complete || stored_from_listing {
        return if (total_len as i64) < lookback.bars {
            Standing::ListedTooShort
        } else {
            Standing::Judged
        };
    }
    let needed = (lookback.recent - 1).saturating_add(lookback.bars as u64);
    let Some(first_idx) = (total_len as u64).checked_sub(needed) else {
        return Standing::HistoryShort;
    };
    let first_cell = Cell::from(cells[first_idx as usize]);
    let covered = stock
        .first_day
        .zip(cal.first_observation_day(first_cell))
        .is_some_and(|(stored, needed_day)| stored <= needed_day);
    if covered { Standing::Judged } else { Standing::HistoryShort }
}

fn period_rank(period: ScreenPeriod) -> u8 {
    match period {
        ScreenPeriod::Day => 0,
        ScreenPeriod::Week => 1,
        ScreenPeriod::Month => 2,
        _ => 3,
    }
}

fn line_cost(line: &Line) -> u8 {
    match &line.kind {
        Kind::Bar(BarRule::ValueRange(_)) => 0,
        Kind::Bar(BarRule::Change(_) | BarRule::PriceCompare(_)) => 1,
        Kind::Bar(BarRule::VolumePercent(_)) => 2,
        Kind::Surge { .. } => 3,
        Kind::NewExtreme { .. } => 4,
        Kind::NearExtreme { .. } => 5,
        Kind::VolumePivotBreakout(_) => 6,
        Kind::Indicator(ind) if ind.all_bounded_memory() => 7,
        Kind::Indicator(_) => 8,
        Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => 9,
    }
}

fn micro_i128(value: f64) -> i128 {
    if value.is_finite() { value.round() as i128 } else { 0 }
}

fn micro_u64(value: f64) -> u64 {
    if value.is_finite() { value.round().max(0.0) as u64 } else { 0 }
}

#[derive(Clone, Copy)]
enum HigherPeriod {
    Week = 0,
    Month = 1,
}

impl HigherPeriod {
    const ALL: [HigherPeriod; 2] = [HigherPeriod::Week, HigherPeriod::Month];

    fn of(period: ScreenPeriod) -> Option<HigherPeriod> {
        match period {
            ScreenPeriod::Week => Some(HigherPeriod::Week),
            ScreenPeriod::Month => Some(HigherPeriod::Month),
            _ => None,
        }
    }

    fn calendar(self) -> CalendarPeriod {
        match self {
            HigherPeriod::Week => CalendarPeriod::Week,
            HigherPeriod::Month => CalendarPeriod::Month,
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

struct HigherSlot<'a> {
    cal: &'a Cells,
    series: PeriodSeries<'a>,
    start: Option<Cell>,
}

#[derive(Default)]
struct WorkerScratch {
    eligible: Vec<bool>,
    window: VecDeque<(usize, u128)>,
    higher: [PeriodScratch; 2],
    preview_buf: PreviewBuf,
    matched: Vec<Vec<u32>>,
}

#[derive(Default)]
struct WorkerOutput {
    rows: Vec<ScreenerHistoryRow>,
    symbols: u32,
    no_data: u32,
    listed_too_short: u32,
    history_short: u32,
}

struct HistoryPlan<'a> {
    edition: &'a Edition,
    screen: &'a RunnableScreen,
    lines: Vec<&'a Line>,
    customs: &'a [CustomLine],
    lookbacks: Vec<(ScreenPeriod, Lookback)>,
    day_numbers: Vec<u32>,
    bar_times: [Vec<f64>; 2],
    from: KstDate,
    to: KstDate,
}

fn eval_stock(
    plan: &HistoryPlan<'_>,
    stock_idx: usize,
    scratch: &mut WorkerScratch,
    out: &mut WorkerOutput,
) -> Result<(), StoreError> {
    let &HistoryPlan { edition, screen, from, to, .. } = plan;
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

    let mut need_higher = [false; 2];
    for &(period, _) in &plan.lookbacks {
        if let Some(hp) = HigherPeriod::of(period) {
            need_higher[hp.index()] = true;
        }
    }
    let day_cal = edition.base_cells(CalendarPeriod::Day);
    let higher_slots: [Option<HigherSlot<'_>>; 2] = std::array::from_fn(|idx| {
        if !need_higher[idx] {
            return None;
        }
        let cal_period = HigherPeriod::ALL[idx].calendar();
        let period_cal = edition.base_cells(cal_period);
        let period_bars = edition.bars(cal_period);
        let period_range = period_bars.range(stock_idx);
        let period_cells = period_bars.cells(period_range.clone());
        scratch.higher[idx].active_ready = false;
        eval::fill_period_indices(
            cells,
            check_start,
            hi_idx,
            period_cal,
            period_cells,
            &mut scratch.higher[idx].indices,
        );
        Some(HigherSlot {
            cal: period_cal,
            series: PeriodSeries { bars: period_bars, range: period_range, cells: period_cells },
            start: period_cal.start_of_stored(stock),
        })
    });

    let day_start = day_cal.start_of_stored(stock);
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
        let off = i - check_start;
        let mut st = Standing::Judged;
        for &(period, lookback) in &plan.lookbacks {
            let line_st = if period == ScreenPeriod::Day {
                standing_at_bar(lookback, stock, day_cal, day_start, cells, i)
            } else if let Some(hp) = HigherPeriod::of(period) {
                let idx = hp.index();
                let slot = higher_slots[idx].as_ref().unwrap();
                standing_at_bar(lookback, stock, slot.cal, slot.start, slot.series.cells, scratch.higher[idx].indices[off] as usize)
            } else {
                Standing::HistoryShort
            };
            st = merge_standing(st, line_st);
            if st == Standing::ListedTooShort {
                break;
            }
        }
        match st {
            Standing::Judged => {
                scratch.eligible[off] = true;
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

    let day_series = PeriodSeries { bars, range: range.clone(), cells };
    for &line in &plan.lines {
        let alive = if line.period == ScreenPeriod::Day {
            eval::apply_line(
                line,
                &day_series,
                EvalTarget::Daily { check_start },
                &mut scratch.eligible,
                &mut scratch.window,
                &mut scratch.preview_buf,
            )
        } else if let Some(hp) = HigherPeriod::of(line.period) {
            let idx = hp.index();
            let slot = higher_slots[idx].as_ref().unwrap();
            let period_scratch = &mut scratch.higher[idx];
            if !period_scratch.active_ready {
                eval::build_active_bars(bars, range.clone(), cells, slot.cal, check_start, hi_idx, period_scratch);
                period_scratch.active_ready = true;
            }
            eval::apply_line(
                line,
                &slot.series,
                EvalTarget::Higher { indices: &period_scratch.indices, active: &period_scratch.active },
                &mut scratch.eligible,
                &mut scratch.window,
                &mut scratch.preview_buf,
            )
        } else {
            scratch.eligible.fill(false);
            false
        };
        if !alive {
            return Ok(());
        }
    }

    let mut day_judged: Option<StockSeries> = None;
    scratch.matched.resize_with(plan.customs.len(), Vec::new);
    for (custom, matched) in plan.customs.iter().zip(&mut scratch.matched) {
        if let Some(pace) = &screen.tuning.pace {
            pace(&custom.indicator_id);
        }
        matched.clear();
        matched.resize(check_len, 0);
        let alive = if custom.period == ScreenPeriod::Day {
            let needed = check_start + scratch.eligible.iter().rposition(|&b| b).map_or(0, |last| last + 1);
            let series = day_judged.get_or_insert_with(|| {
                StockSeries::calendar(bars, range.start..range.start + needed, &plan.day_numbers, None)
            });
            eval::apply_custom_daily(custom, series, check_start, &mut scratch.eligible, matched)
        } else if let Some(hp) = HigherPeriod::of(custom.period) {
            let idx = hp.index();
            let slot = higher_slots[idx].as_ref().unwrap();
            let period_scratch = &mut scratch.higher[idx];
            if !period_scratch.active_ready {
                eval::build_active_bars(bars, range.clone(), cells, slot.cal, check_start, hi_idx, period_scratch);
                period_scratch.active_ready = true;
            }
            eval::apply_custom_higher(custom, &slot.series, &plan.bar_times[idx], period_scratch, &mut scratch.eligible, matched)
        } else {
            scratch.eligible.fill(false);
            false
        };
        if !alive {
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
            let signals = plan
                .customs
                .iter()
                .zip(&scratch.matched)
                .map(|(custom, matched)| {
                    let at = matched[i - check_start] as usize;
                    let (calendar, cell) = match HigherPeriod::of(custom.period) {
                        Some(hp) => {
                            let slot = higher_slots[hp.index()].as_ref().unwrap();
                            (slot.cal, slot.series.cells[at])
                        }
                        None => (day_cal, cells[at]),
                    };
                    let date = last_traded_day_before(calendar.end_day(cell), &cells[..=i], cal).unwrap_or_else(|| calendar.start_day(cell));
                    ScreenerSignal { name: custom.name.clone(), period: custom.period, date: api::KstDate(date), at: None }
                })
                .collect();
            out.rows.push(ScreenerHistoryRow {
                symbol: SymbolCode(stock.code.as_str().to_owned()),
                name: stock.name.clone(),
                day: api::KstDate(cal[cells[i] as usize]),
                close: close_price.to_f64(),
                change_rate: rate,
                traded_million_won,
                signals,
                matched_conditions: Vec::new(),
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

    let Customs::Bound { lines: customs, .. } = &screen.customs else {
        return Err(HistoryRunError::Unbound);
    };
    let mut ordered_lines: Vec<&Line> = screen.lines.iter().collect();
    ordered_lines.sort_by_key(|line| (line_cost(line), period_rank(line.period)));
    let lookbacks = ordered_lines
        .iter()
        .map(|&line| (line.period, Lookback::of_line(line)))
        .chain(customs.iter().map(|custom| (custom.period, Lookback::of_custom(custom))))
        .collect();
    let judges = |period: ScreenPeriod| customs.iter().any(|custom| custom.period == period);
    let times_of = |period: ScreenPeriod, calendar: CalendarPeriod| {
        if judges(period) { edition.base_cells(calendar).bar_times() } else { Vec::new() }
    };
    let plan = HistoryPlan {
        edition,
        screen,
        lines: ordered_lines,
        customs,
        lookbacks,
        day_numbers: if judges(ScreenPeriod::Day) { edition.base_cells(CalendarPeriod::Day).day_numbers() } else { Vec::new() },
        bar_times: [times_of(ScreenPeriod::Week, CalendarPeriod::Week), times_of(ScreenPeriod::Month, CalendarPeriod::Month)],
        from,
        to,
    };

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
        for &stock_idx in &candidates {
            if let Some(stop) = check_stop(cancel, deadline) {
                err = Some(HistoryRunError::Stopped(stop));
                break;
            }
            if let Err(e) = eval_stock(&plan, stock_idx, &mut scratch, &mut out) {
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
        let plan_ref = &plan;
        let candidates_ref = &candidates;
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..threads)
                .map(|_| {
                    scope.spawn(|| {
                        let mut scratch = WorkerScratch::default();
                        let mut out = WorkerOutput::default();
                        loop {
                            let start = next.fetch_add(WORK_CHUNK_STOCKS, AtomicOrdering::Relaxed);
                            if start >= candidates_ref.len() {
                                break;
                            }
                            let end = (start + WORK_CHUNK_STOCKS).min(candidates_ref.len());
                            for &stock_idx in &candidates_ref[start..end] {
                                if let Some(stop) = check_stop(cancel, deadline) {
                                    return Err(HistoryRunError::Stopped(stop));
                                }
                                eval_stock(plan_ref, stock_idx, &mut scratch, &mut out)?;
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
