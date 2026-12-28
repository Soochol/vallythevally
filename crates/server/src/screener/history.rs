#[path = "history_eval.rs"]
mod eval;

use std::cmp::Ordering;
use std::collections::VecDeque;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::time::{Duration, Instant};

use domain::KstDate;

use self::eval::{EvalTarget, PeriodScratch, PeriodSeries};
use super::clause::{Placed, Shortfall, Verdict};
use super::custom::{CollectedDay, CustomLine, Customs, MarketGrid, StockSeries};
use super::engine::{Cells, Lookback, change_rate, last_traded_day_before};
use super::line::{BarRule, Cell, Kind, Line};
use super::market_cap::MarketCapRange;
use super::memory::fold::PreviewBuf;
use super::memory::{Edition, PeriodBars, StoredStock};
use super::micro::MicroRule;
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

impl Standing {
    fn shortfall(self) -> Option<Shortfall> {
        match self {
            Standing::ListedTooShort => Some(Shortfall::ListedTooShort),
            Standing::HistoryShort => Some(Shortfall::HistoryShort),
            Standing::Judged => None,
        }
    }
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
    groups: GroupScratch,
}

#[derive(Default)]
struct GroupScratch {
    overall: Vec<Verdict>,
    group: Vec<Verdict>,
    member: Vec<bool>,
    member_hits: Vec<Vec<bool>>,
}

enum Member<'a> {
    Line(&'a Line),
    Custom(usize),
    MarketCap(&'a MarketCapRange),
    Micro(&'a MicroRule),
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
    market_caps: Vec<&'a MarketCapRange>,
    micros: Vec<&'a MicroRule>,
    customs: &'a [CustomLine],
    custom_members: Vec<Option<usize>>,
    market_days: Vec<Option<MarketGrid>>,
    reads_collected: bool,
    needs_collected_day: bool,
    members: Vec<Placed<Member<'a>>>,
    groups: Vec<Range<usize>>,
    needs_higher: [bool; 2],
    lookbacks: Vec<(ScreenPeriod, Lookback)>,
    day_numbers: Vec<u32>,
    bar_times: [Vec<f64>; 2],
    from: KstDate,
    to: KstDate,
}

struct StockDays<'a> {
    stock_idx: usize,
    stock: &'a StoredStock,
    bars: &'a PeriodBars,
    range: Range<usize>,
    cells: &'a [u32],
    check_start: usize,
    lo_idx: usize,
    hi_idx: usize,
    day_cal: &'a Cells,
    day_start: Option<Cell>,
    higher_slots: [Option<HigherSlot<'a>>; 2],
    collected: Vec<CollectedDay>,
}

impl StockDays<'_> {
    fn standing(&self, period: ScreenPeriod, lookback: Lookback, higher: &[PeriodScratch; 2], i: usize) -> Standing {
        if period == ScreenPeriod::Day {
            standing_at_bar(lookback, self.stock, self.day_cal, self.day_start, self.cells, i)
        } else if let Some(hp) = HigherPeriod::of(period) {
            let idx = hp.index();
            let slot = self.higher_slots[idx].as_ref().unwrap();
            standing_at_bar(lookback, self.stock, slot.cal, slot.start, slot.series.cells, higher[idx].indices[i - self.check_start] as usize)
        } else {
            Standing::HistoryShort
        }
    }

    fn apply_line(&self, line: &Line, scratch: &mut WorkerScratch, eligible: &mut [bool]) -> bool {
        if line.period == ScreenPeriod::Day {
            let day_series = PeriodSeries { bars: self.bars, range: self.range.clone(), cells: self.cells };
            eval::apply_line(line, &day_series, EvalTarget::Daily { check_start: self.check_start }, eligible, &mut scratch.window, &mut scratch.preview_buf)
        } else if let Some(hp) = HigherPeriod::of(line.period) {
            let idx = hp.index();
            let slot = self.higher_slots[idx].as_ref().unwrap();
            let period_scratch = &mut scratch.higher[idx];
            self.ready_active_bars(slot, period_scratch);
            eval::apply_line(
                line,
                &slot.series,
                EvalTarget::Higher { indices: &period_scratch.indices, active: &period_scratch.active },
                eligible,
                &mut scratch.window,
                &mut scratch.preview_buf,
            )
        } else {
            eligible.fill(false);
            false
        }
    }

    fn ready_active_bars(&self, slot: &HigherSlot<'_>, period_scratch: &mut PeriodScratch) {
        if !period_scratch.active_ready {
            eval::build_active_bars(self.bars, self.range.clone(), self.cells, slot.cal, self.check_start, self.hi_idx, period_scratch);
            period_scratch.active_ready = true;
        }
    }

    fn needed_days(&self, eligible: &[bool]) -> usize {
        self.check_start + eligible.iter().rposition(|&b| b).map_or(0, |last| last + 1)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_custom(
        &self,
        plan: &HistoryPlan<'_>,
        k: usize,
        day_judged: &mut Option<StockSeries>,
        needed: usize,
        higher: &mut [PeriodScratch; 2],
        eligible: &mut [bool],
        matched: &mut Vec<u32>,
    ) -> bool {
        let custom = &plan.customs[k];
        if let Some(pace) = &plan.screen.tuning.pace {
            pace(&custom.indicator_id);
        }
        matched.clear();
        matched.resize(eligible.len(), 0);
        if let Some(grid) = &plan.market_days[k] {
            let series = StockSeries::market_days(grid, &self.collected);
            eval::apply_custom_market_days(custom, &series, grid.padding(), &self.cells[self.check_start..self.hi_idx], eligible, matched)
        } else if custom.period == ScreenPeriod::Day {
            let series = day_judged.get_or_insert_with(|| {
                let series = StockSeries::calendar(self.bars, self.range.start..self.range.start + needed, &plan.day_numbers, None);
                if plan.reads_collected {
                    series.with_collected(|cell| plan.edition.base_cells(CalendarPeriod::Day).first_observation_day(cell), &self.collected)
                } else {
                    series
                }
            });
            eval::apply_custom_daily(custom, series, self.check_start, eligible, matched)
        } else if let Some(hp) = HigherPeriod::of(custom.period) {
            let idx = hp.index();
            let slot = self.higher_slots[idx].as_ref().unwrap();
            let period_scratch = &mut higher[idx];
            self.ready_active_bars(slot, period_scratch);
            eval::apply_custom_higher(custom, &slot.series, &plan.bar_times[idx], period_scratch, eligible, matched)
        } else {
            eligible.fill(false);
            false
        }
    }

    fn apply_market_caps(&self, market_caps: &[&MarketCapRange], eligible: &mut [bool]) -> Result<bool, StoreError> {
        let close_col = self.bars.column(BarField::Close);
        let mut still_any = false;
        for i in self.check_start..self.hi_idx {
            let slot = &mut eligible[i - self.check_start];
            if !*slot {
                continue;
            }
            let close = price_of(close_col.at(self.range.start + i) as u64)?;
            if market_caps.iter().all(|mc| mc.admits(close, self.stock.listed_shares)) {
                still_any = true;
            } else {
                *slot = false;
            }
        }
        Ok(still_any)
    }

    fn apply_micro(&self, edition: &Edition, rule: &MicroRule, eligible: &mut [bool]) -> bool {
        let cal = &edition.calendar_days;
        let micro_rows = edition.micro(self.stock_idx);
        let days = rule.days() as usize;
        let mut left = 0usize;
        let mut right = 0usize;
        let mut prog_sum = 0i128;
        let mut whale_sum = 0i128;
        let mut vi_sum = 0u64;
        let mut still_any = false;
        for (offset, &cell) in self.cells[self.check_start..self.hi_idx].iter().enumerate() {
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
            let slot = &mut eligible[offset];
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
        still_any
    }
}

fn judge_groups(
    plan: &HistoryPlan<'_>,
    days: &StockDays<'_>,
    day_judged: &mut Option<StockSeries>,
    scratch: &mut WorkerScratch,
    out: &mut WorkerOutput,
) -> Result<(), StoreError> {
    let edition = plan.edition;
    let cal = &edition.calendar_days;
    let check_start = days.check_start;
    let mut groups = std::mem::take(&mut scratch.groups);
    let GroupScratch { overall, group, member, member_hits } = &mut groups;
    let len = scratch.eligible.len();
    overall.clear();
    overall.resize(len, Verdict::Matched);
    member_hits.resize_with(plan.members.len(), Vec::new);
    for members in &plan.groups {
        group.clear();
        group.resize(len, Verdict::Failed);
        for index in members.clone() {
            member.clear();
            member.extend(scratch.eligible.iter().zip(overall.iter()).map(|(&eligible, &verdict)| eligible && verdict != Verdict::Failed));
            let rule = &plan.members[index].rule;
            let lookback = match *rule {
                Member::Line(line) => Some((line.period, Lookback::of_line(line))),
                Member::Custom(custom) => plan.market_days[custom].is_none().then(|| (plan.customs[custom].period, Lookback::of_custom(&plan.customs[custom]))),
                Member::MarketCap(_) | Member::Micro(_) => None,
            };
            let reads_collected = match *rule {
                Member::Micro(_) => true,
                Member::Custom(custom) => plan.customs[custom].judge.reads_collected(),
                Member::Line(_) | Member::MarketCap(_) => false,
            };
            let micro_since = reads_collected.then(|| edition.micro_since());
            for (off, slot) in member.iter_mut().enumerate() {
                if !*slot {
                    continue;
                }
                let i = check_start + off;
                let short = lookback.and_then(|(period, lookback)| days.standing(period, lookback, &scratch.higher, i).shortfall());
                let no_data = || micro_since.filter(|since| since.is_none_or(|since| cal[days.cells[i] as usize] < since)).map(|_| Shortfall::NoData);
                if let Some(why) = short.or_else(no_data) {
                    group[off] = group[off].or(Verdict::Unjudged(why));
                    *slot = false;
                }
            }
            match *rule {
                Member::Line(line) => {
                    days.apply_line(line, scratch, member);
                }
                Member::Custom(custom) => {
                    let needed = days.needed_days(&scratch.eligible);
                    days.apply_custom(plan, custom, day_judged, needed, &mut scratch.higher, member, &mut scratch.matched[custom]);
                }
                Member::MarketCap(range) => {
                    days.apply_market_caps(&[range], member)?;
                }
                Member::Micro(rule) => {
                    days.apply_micro(edition, rule, member);
                }
            }
            for (verdict, &holds) in group.iter_mut().zip(member.iter()) {
                *verdict = verdict.or(Verdict::of(holds));
            }
            member_hits[index].clone_from(member);
        }
        for (verdict, &any) in overall.iter_mut().zip(group.iter()) {
            *verdict = verdict.and(any);
        }
    }
    for (off, (slot, &verdict)) in scratch.eligible.iter_mut().zip(overall.iter()).enumerate() {
        if !*slot {
            continue;
        }
        *slot = verdict == Verdict::Matched;
        if let Verdict::Unjudged(why) = verdict
            && check_start + off >= days.lo_idx
        {
            out.count(why);
        }
    }
    scratch.groups = groups;
    Ok(())
}

impl WorkerOutput {
    fn count(&mut self, why: Shortfall) {
        let count = match why {
            Shortfall::NoData => &mut self.no_data,
            Shortfall::ListedTooShort => &mut self.listed_too_short,
            Shortfall::HistoryShort | Shortfall::MinuteUncovered => &mut self.history_short,
        };
        *count = count.saturating_add(1);
    }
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

    let day_cal = edition.base_cells(CalendarPeriod::Day);
    let higher_slots: [Option<HigherSlot<'_>>; 2] = std::array::from_fn(|idx| {
        if !plan.needs_higher[idx] {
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
    let collected = if plan.reads_collected {
        edition.micro(stock_idx).iter().map(|&(day, values)| CollectedDay::stored(day, values)).collect()
    } else {
        Vec::new()
    };
    let days = StockDays { stock_idx, stock, bars, range: range.clone(), cells, check_start, lo_idx, hi_idx, day_cal, day_start, higher_slots, collected };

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
            st = merge_standing(st, days.standing(period, lookback, &scratch.higher, i));
            if st == Standing::ListedTooShort {
                break;
            }
        }
        match st.shortfall() {
            None => {
                scratch.eligible[off] = true;
                any_eligible = true;
            }
            Some(why) => {
                if i >= lo_idx {
                    out.count(why);
                }
            }
        }
    }

    if !any_eligible {
        return Ok(());
    }

    if plan.needs_collected_day {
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

    if !plan.market_caps.is_empty() && !days.apply_market_caps(&plan.market_caps, &mut scratch.eligible)? {
        return Ok(());
    }

    for &rule in &plan.micros {
        if !days.apply_micro(edition, rule, &mut scratch.eligible) {
            return Ok(());
        }
    }

    let mut eligible = std::mem::take(&mut scratch.eligible);
    let mut alive = plan.lines.iter().all(|&line| days.apply_line(line, scratch, &mut eligible));
    let mut day_judged: Option<StockSeries> = None;
    scratch.matched.resize_with(plan.customs.len(), Vec::new);
    for k in 0..plan.customs.len() {
        if !alive {
            break;
        }
        if plan.custom_members[k].is_none() {
            let needed = days.needed_days(&eligible);
            alive = days.apply_custom(plan, k, &mut day_judged, needed, &mut scratch.higher, &mut eligible, &mut scratch.matched[k]);
        }
    }
    scratch.eligible = eligible;
    if !alive {
        return Ok(());
    }

    if !plan.groups.is_empty() {
        judge_groups(plan, &days, &mut day_judged, scratch, out)?;
    }

    let close_col = bars.column(BarField::Close);
    let traded_col = bars.column(BarField::TradedValue);
    let mut emitted_for_stock = false;
    for i in lo_idx..hi_idx {
        let off = i - check_start;
        let cur = scratch.eligible[off];
        let prev = if i == 0 { false } else { scratch.eligible[off - 1] };
        if cur && !prev {
            let close_price = price_of(close_col.at(range.start + i) as u64)?;
            let rate = if i > 0 {
                let prev_price = price_of(close_col.at(range.start + i - 1) as u64)?;
                Some(change_rate(close_price, prev_price))
            } else {
                None
            };
            let traded_million_won = Some(traded_col.at(range.start + i) as u64);
            let held = |member: usize| scratch.groups.member_hits[member][off];
            let signals = plan
                .customs
                .iter()
                .zip(&scratch.matched)
                .zip(&plan.custom_members)
                .zip(&plan.market_days)
                .filter(|&((_, &member), _)| member.is_none_or(held))
                .map(|(((custom, matched), _), market_days)| {
                    let at = matched[off] as usize;
                    let (calendar, cell) = match HigherPeriod::of(custom.period) {
                        Some(hp) => {
                            let slot = days.higher_slots[hp.index()].as_ref().unwrap();
                            (slot.cal, slot.series.cells[at])
                        }
                        None if market_days.is_some() => (day_cal, matched[off]),
                        None => (day_cal, cells[at]),
                    };
                    let date = last_traded_day_before(calendar.end_day(cell), &cells[..=i], cal).unwrap_or_else(|| calendar.start_day(cell));
                    ScreenerSignal { name: custom.name.clone(), period: custom.period, date: api::KstDate(date), at: None }
                })
                .collect();
            let held_positions = plan.members.iter().enumerate().filter(|&(member, _)| held(member)).map(|(_, placed)| placed.at);
            out.rows.push(ScreenerHistoryRow {
                symbol: SymbolCode(stock.code.as_str().to_owned()),
                name: stock.name.clone(),
                day: api::KstDate(cal[cells[i] as usize]),
                close: close_price.to_f64(),
                change_rate: rate,
                traded_million_won,
                signals,
                matched_conditions: screen.clauses.matched_conditions(held_positions),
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
    let alone = |at: usize| screen.clauses.stands_alone(at);
    let mut ordered_lines: Vec<&Line> = screen.lines.iter().filter(|line| alone(line.at)).map(|line| &line.rule).collect();
    ordered_lines.sort_by_key(|line| (line_cost(line), period_rank(line.period)));
    let lookbacks = ordered_lines
        .iter()
        .map(|&line| (line.period, Lookback::of_line(line)))
        .chain(customs.iter().filter(|custom| alone(custom.at) && !custom.judge.judged_on_market_days()).map(|custom| (custom.period, Lookback::of_custom(custom))))
        .collect();
    let mut members = Vec::new();
    let mut groups = Vec::new();
    let mut custom_members = vec![None; customs.len()];
    for group in screen.clauses.groups() {
        let first = members.len();
        let grouped = |at: usize| group.contains(&at);
        members.extend(screen.lines.iter().filter(|line| grouped(line.at)).map(|line| Placed { at: line.at, rule: Member::Line(&line.rule) }));
        for (k, custom) in customs.iter().enumerate().filter(|(_, custom)| grouped(custom.at)) {
            custom_members[k] = Some(members.len());
            members.push(Placed { at: custom.at, rule: Member::Custom(k) });
        }
        members.extend(screen.market_caps.iter().filter(|cap| grouped(cap.at)).map(|cap| Placed { at: cap.at, rule: Member::MarketCap(&cap.rule) }));
        members.extend(screen.micros.iter().filter(|micro| grouped(micro.at)).map(|micro| Placed { at: micro.at, rule: Member::Micro(&micro.rule) }));
        groups.push(first..members.len());
    }
    let mut needs_higher = [false; 2];
    let periods = screen.lines.iter().map(|line| line.rule.period).chain(customs.iter().map(|custom| custom.period));
    for higher in periods.filter_map(HigherPeriod::of) {
        needs_higher[higher.index()] = true;
    }
    let judges = |period: ScreenPeriod| customs.iter().any(|custom| custom.period == period);
    let times_of = |period: ScreenPeriod, calendar: CalendarPeriod| {
        if judges(period) { edition.base_cells(calendar).bar_times() } else { Vec::new() }
    };
    let market_days = customs
        .iter()
        .map(|custom| custom.judge.judged_on_market_days().then(|| MarketGrid::new(edition.calendar().to_vec(), edition.base_cells(CalendarPeriod::Day).day_numbers(), custom)))
        .collect();
    let needs_collected_day = screen.micros.iter().any(|micro| alone(micro.at)) || customs.iter().any(|custom| alone(custom.at) && custom.judge.reads_collected());
    let plan = HistoryPlan {
        edition,
        screen,
        market_days,
        reads_collected: screen.customs.reads_collected(),
        needs_collected_day,
        lines: ordered_lines,
        market_caps: screen.market_caps.iter().filter(|cap| alone(cap.at)).map(|cap| &cap.rule).collect(),
        micros: screen.micros.iter().filter(|micro| alone(micro.at)).map(|micro| &micro.rule).collect(),
        customs,
        custom_members,
        members,
        groups,
        needs_higher,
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
