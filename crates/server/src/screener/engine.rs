use std::cell::OnceCell;
use std::collections::HashMap;
use std::num::NonZeroU64;
use std::path::Path;
use std::rc::Rc;

use domain::{Bucket, KstDate, KstTime, Period, Price, StockCode, TimeOfDay};
use script::calendar::day_number;
use super::clause::{Shortfall, Verdict};
use super::custom::{CollectedByStock, CustomClock, CustomLine, CustomTuning, Customs, MarketGrid, StockSeries};
use super::memory::fold::{ActiveBar, LineFold, PreviewBuf, closed_range_of};
use super::memory::{Bar, Edition, PeriodBars, StoredStock};
use super::micro::MicroRule;
use super::summary::{MissingSummary, SummaryBatch};
use super::Observation;
use crate::http::ApiFailure;
use crate::kiwoom::wire::KrxSummaryValues;
use super::line::{Cell, Kind, Line};
#[cfg(test)]
use super::line::Series;
use super::minute::fold::{StockMinuteSlices, evaluate_uncached};
use super::minute::{ClosedEditionVersion, MinuteContext};
#[cfg(test)]
use super::minute::{is_today_bar_confirmed_with_quotes, today_midnight_unix};
use super::period::{CalendarPeriod, MinutePeriod};
use super::rank::{DayFigures, RankRule, RankTable};
use super::rules::RunnableScreen;
use super::store::{MicroSums, RefetchRequest, Store, StoreError, base_moved_centi, exclusion_mask, price_of};
use crate::api::{self, BarField, ExcludeKind, ScreenerExcluded, ScreenerResult, ScreenerRow, ScreenerSignal, SymbolCode};
#[cfg(test)]
use crate::api::MinuteBarMode;
use crate::shared_data::{DailyMicroLive, kst_date_yyyymmdd};

const NON_COLLECTED_MINUTE_EXCLUDES: [ExcludeKind; 5] = [
    ExcludeKind::Etf,
    ExcludeKind::Etn,
    ExcludeKind::Reit,
    ExcludeKind::Infrastructure,
    ExcludeKind::MutualFund,
];

pub(super) struct Cells {
    start_days: Vec<KstDate>,
    end_days: Vec<KstDate>,
    first_observation_days: Vec<KstDate>,
    last_bucket: Option<Bucket>,
    pub(super) of_day: Vec<Cell>,
}

fn midnight(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::MIDNIGHT)
}

fn bar_time(first_observation_day: KstDate) -> f64 {
    midnight(first_observation_day).unix() as f64
}

impl Cells {
    pub(super) fn new(period: Period, days: &[KstDate]) -> Cells {
        let mut start_days = Vec::new();
        let mut end_days = Vec::new();
        let mut first_observation_days = Vec::new();
        let mut last_bucket: Option<Bucket> = None;
        let mut of_day = Vec::with_capacity(days.len());
        for &day in days {
            let bucket = period.bucket(midnight(day));
            if last_bucket != Some(bucket) {
                last_bucket = Some(bucket);
                start_days.push(bucket.start().kst_date());
                end_days.push(bucket.end().kst_date());
                first_observation_days.push(day);
            }
            of_day.push(start_days.len() as Cell - 1);
        }
        Cells { start_days, end_days, first_observation_days, last_bucket, of_day }
    }

    pub(super) fn last_cell_u32(&self) -> Option<u32> {
        self.start_days.len().checked_sub(1).map(|i| i as u32)
    }

    fn at_or_after(&self, day: KstDate) -> Cell {
        self.end_days.partition_point(|&end| end <= day) as Cell
    }

    pub(super) fn start_of_stored(&self, stock: &StoredStock) -> Option<Cell> {
        CalendarView { base: self, extra: None }.start_of_parts(stock.listed_on, stock.complete, stock.first_day)
    }

    pub(super) fn first_observation_day(&self, cell: Cell) -> Option<KstDate> {
        usize::try_from(cell).ok().and_then(|i| self.first_observation_days.get(i).copied())
    }

    pub(super) fn start_day(&self, cell: u32) -> KstDate {
        self.start_days[cell as usize]
    }

    pub(super) fn end_day(&self, cell: u32) -> KstDate {
        self.end_days[cell as usize]
    }

    pub(super) fn bar_times(&self) -> Vec<f64> {
        self.first_observation_days.iter().map(|&day| bar_time(day)).collect()
    }

    pub(super) fn day_numbers(&self) -> Vec<u32> {
        cell_days(&CalendarView { base: self, extra: None })
    }

    fn view<'a>(&'a self, period: Period, extra_day: Option<KstDate>) -> CalendarView<'a> {
        let extra = extra_day.and_then(|day| {
            let bucket = period.bucket(midnight(day));
            (self.last_bucket != Some(bucket)).then(|| (bucket.start().kst_date(), bucket.end().kst_date(), day))
        });
        CalendarView { base: self, extra }
    }
}

struct CalendarView<'a> {
    base: &'a Cells,
    extra: Option<(KstDate, KstDate, KstDate)>,
}

impl CalendarView<'_> {
    fn len(&self) -> usize {
        self.base.start_days.len() + usize::from(self.extra.is_some())
    }

    fn as_of(&self) -> Cell {
        self.len() as Cell - 1
    }

    fn first_start_day(&self) -> Option<KstDate> {
        self.base.start_days.first().copied().or_else(|| self.extra.map(|(start, _, _)| start))
    }

    fn at_or_after(&self, day: KstDate) -> Cell {
        if self.base.end_days.last().is_some_and(|&end| end <= day) {
            return if self.extra.is_some_and(|(_, end, _)| end <= day) {
                self.len() as Cell
            } else {
                self.base.end_days.len() as Cell
            };
        }
        self.base.at_or_after(day)
    }

    fn of_listing(&self, day: KstDate) -> Option<Cell> {
        self.first_start_day().filter(|&first| first <= day).map(|_| self.at_or_after(day))
    }

    fn start_of_parts(&self, listed_on: Option<KstDate>, complete: bool, first_day: Option<KstDate>) -> Option<Cell> {
        let listed = listed_on.and_then(|d| self.of_listing(d));
        if complete { listed.max(first_day.map(|d| self.at_or_after(d))) } else { listed }
    }

    fn start_of(&self, stock: &Stock<'_>) -> Option<Cell> {
        self.start_of_parts(stock.listed_on, stock.complete, stock.first_stored_day)
    }

    fn start_day(&self, cell: Cell) -> KstDate {
        let idx = cell as usize;
        if idx < self.base.start_days.len() {
            self.base.start_days[idx]
        } else {
            self.extra.expect("추가 달력 칸").0
        }
    }

    fn end_day(&self, cell: Cell) -> KstDate {
        self.base.end_days.get(cell as usize).copied().unwrap_or_else(|| self.extra.expect("추가 달력 칸").1)
    }

    fn first_observation_day(&self, cell: Cell) -> Option<KstDate> {
        let idx = usize::try_from(cell).ok()?;
        if let Some(obs) = self.base.first_observation_day(cell) {
            Some(obs)
        } else if idx == self.base.first_observation_days.len() {
            self.extra.map(|(_, _, obs)| obs)
        } else {
            None
        }
    }
}

struct Calendars<'a> {
    day: CalendarView<'a>,
    week: CalendarView<'a>,
    month: CalendarView<'a>,
}

impl<'a> Calendars<'a> {
    fn for_edition(edition: &'a Edition, extra_day: Option<KstDate>) -> Calendars<'a> {
        Calendars {
            day: edition.base_cells(CalendarPeriod::Day).view(Period::Day, extra_day),
            week: edition.base_cells(CalendarPeriod::Week).view(Period::Week, extra_day),
            month: edition.base_cells(CalendarPeriod::Month).view(Period::Month, extra_day),
        }
    }

    fn of(&self, period: CalendarPeriod) -> &CalendarView<'a> {
        match period {
            CalendarPeriod::Day => &self.day,
            CalendarPeriod::Week => &self.week,
            CalendarPeriod::Month => &self.month,
        }
    }
}

struct Stock<'e> {
    stored: usize,
    code: StockCode,
    name: &'e str,
    excludable_as: u16,
    listed_on: Option<KstDate>,
    listed_shares: Option<NonZeroU64>,
    complete: bool,
    first_stored_day: Option<KstDate>,
    on_last_day: bool,
    refetch: bool,
    today: Option<Bar>,
}

#[derive(Clone, Copy)]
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

#[cfg(test)]
fn standing(line: &Line, stock: &Stock<'_>, cells: &CalendarView<'_>, series: &Series) -> Standing {
    let start = cells.start_of(stock);
    if start.is_some_and(|s| cells.as_of() - s + 1 < line.needed_bars()) {
        return Standing::ListedTooShort;
    }
    let stored_from_listing = stock.first_stored_day.zip(stock.listed_on).is_some_and(|(stored, listed)| stored <= listed);
    if stock.complete || stored_from_listing {
        return if (series.len() as i64) < line.needed_bars() { Standing::ListedTooShort } else { Standing::Judged };
    }
    let needed = (u64::from(line.recent_bars) - 1) + line.needed_bars() as u64;
    let Some(first) = (series.len() as u64).checked_sub(needed).and_then(|i| series.cells_from(0).get(i as usize)) else {
        return Standing::HistoryShort;
    };
    let covered = stock.first_stored_day.zip(cells.first_observation_day(*first)).is_some_and(|(stored, needed)| stored <= needed);
    if covered { Standing::Judged } else { Standing::HistoryShort }
}

#[derive(Clone, Copy)]
pub(super) struct Lookback {
    pub(super) bars: i64,
    pub(super) recent: u64,
}

impl Lookback {
    pub(super) fn of_line(line: &Line) -> Lookback {
        Lookback { bars: line.needed_bars(), recent: u64::from(line.recent_bars) }
    }

    pub(super) fn of_custom(custom: &CustomLine) -> Lookback {
        Lookback { bars: i64::try_from(custom.judge.needed_bars()).unwrap_or(i64::MAX), recent: custom.recent_bars }
    }
}

fn standing_direct(
    lookback: Lookback,
    stock: &Stock<'_>,
    cells: &CalendarView<'_>,
    start: Option<Cell>,
    closed_cells: &[u32],
    active_cell: Option<Cell>,
) -> Standing {
    if start.is_some_and(|s| cells.as_of() - s + 1 < lookback.bars) {
        return Standing::ListedTooShort;
    }
    let total_len = closed_cells.len() + usize::from(active_cell.is_some());
    let stored_from_listing = stock.first_stored_day.zip(stock.listed_on).is_some_and(|(stored, listed)| stored <= listed);
    if stock.complete || stored_from_listing {
        return if (total_len as i64) < lookback.bars { Standing::ListedTooShort } else { Standing::Judged };
    }
    let needed = (lookback.recent - 1).saturating_add(lookback.bars as u64);
    let Some(first_idx) = (total_len as u64).checked_sub(needed) else {
        return Standing::HistoryShort;
    };
    let first_idx = first_idx as usize;
    let first_cell = if first_idx < closed_cells.len() {
        Some(Cell::from(closed_cells[first_idx]))
    } else if first_idx == closed_cells.len() {
        active_cell
    } else {
        None
    };
    let Some(first) = first_cell else {
        return Standing::HistoryShort;
    };
    let covered = stock.first_stored_day.zip(cells.first_observation_day(first)).is_some_and(|(stored, needed)| stored <= needed);
    if covered { Standing::Judged } else { Standing::HistoryShort }
}

fn active_bar_of(
    bars: &PeriodBars,
    last_bucket: Option<u32>,
    split_open_bucket: bool,
    stock: &Stock<'_>,
    today_cell: Option<Cell>,
) -> Option<(Cell, ActiveBar)> {
    let range = bars.range(stock.stored);
    let stored_cells = bars.cells(range.clone());
    let joined_stored = split_open_bucket && last_bucket.is_some() && stored_cells.last().copied() == last_bucket;
    let today_traded = today_cell.zip(stock.today.filter(|bar| bar.volume > 0));
    match (joined_stored, today_traded) {
        (true, Some((cell, today))) => Some((cell, ActiveBar::joined(bars, range.end - 1, today))),
        (true, None) => Some((Cell::from(last_bucket.unwrap()), ActiveBar::from_stored(bars, range.end - 1))),
        (false, Some((cell, today))) => Some((cell, ActiveBar::from_bar(today))),
        (false, None) => None,
    }
}

struct DailyClose {
    day: KstDate,
    provisional: bool,
    close: Price,
    previous: Option<Price>,
    volume: u64,
    traded_million_won: u64,
}

#[derive(Clone, Copy, Default)]
pub(super) struct MicroContext<'a> {
    pub(super) live: Option<&'a DailyMicroLive>,
    pub(super) shared_dir: Option<&'a Path>,
}
#[derive(Debug)]
pub(super) struct Judged {
    pub(super) result: ScreenerResult,
    pub(super) group_unjudged: Vec<(StockCode, Shortfall)>,
}

#[cfg(test)]
pub(super) fn screen(
    edition: &Edition,
    screen: &RunnableScreen,
    batch: &SummaryBatch,
    observation: Observation,
    store: &Store,
    minute: Option<&MinuteContext>,
    micro: MicroContext<'_>,
) -> Result<ScreenerResult, ApiFailure> {
    judge(edition, screen, batch, observation, store, minute, micro).map(|judged| judged.result)
}

fn minute_uncovered(ctx: &MinuteContext, stock: &Stock<'_>) -> bool {
    stock.excludable_as & exclusion_mask(&NON_COLLECTED_MINUTE_EXCLUDES) != 0 && !ctx.has_any_bars_for(&stock.code)
}

pub(super) fn count_exclusion(excluded: &mut ScreenerExcluded, why: Shortfall, change: fn(u32) -> u32) {
    let count = match why {
        Shortfall::ListedTooShort => &mut excluded.listed_too_short,
        Shortfall::HistoryShort | Shortfall::NoData => &mut excluded.history_short,
        Shortfall::MinuteUncovered => &mut excluded.minute_uncovered,
    };
    *count = change(*count);
}

struct Passing {
    idx: usize,
    daily: DailyClose,
    matched_on: KstDate,
    dated_by: usize,
    matched_at: Option<api::UnixSeconds>,
    timed_by: usize,
    signals: Vec<(usize, ScreenerSignal)>,
    matched_in_groups: Vec<usize>,
    verdict: Verdict,
}

impl Passing {
    fn date_from(&mut self, at: usize, date: KstDate, time: Option<api::UnixSeconds>) {
        if at < self.dated_by {
            self.matched_on = date;
            self.dated_by = at;
        }
        if let Some(time) = time
            && at < self.timed_by
        {
            self.matched_at = Some(time);
            self.timed_by = at;
        }
    }
}

enum BarMember<'a> {
    Line(&'a Line),
    Custom(&'a CustomLine),
}

impl BarMember<'_> {
    fn period(&self) -> api::ScreenPeriod {
        match self {
            BarMember::Line(line) => line.period,
            BarMember::Custom(custom) => custom.period,
        }
    }
}

struct GroupJudging<'a, 'e> {
    edition: &'a Edition,
    calendars: &'a Calendars<'a>,
    screen: &'a RunnableScreen,
    customs: &'a [CustomLine],
    judged: &'a [&'a Stock<'e>],
    as_of: KstDate,
    with_today_bars: bool,
    minute: Option<&'a MinuteContext>,
    clock: Rc<OnceCell<CustomClock>>,
    collected: Rc<CollectedByStock<'a>>,
}

impl GroupJudging<'_, '_> {
    fn judge(&self, passing: &mut [Passing], rank_table: &RankTable<'_>, micro_windows: &HashMap<u32, HashMap<StockCode, MicroSums>>) -> Result<(), ApiFailure> {
        for group in self.screen.clauses.groups() {
            let candidates: Vec<usize> = (0..passing.len()).filter(|&i| passing[i].verdict != Verdict::Failed).collect();
            let mut verdicts = vec![Verdict::Failed; candidates.len()];
            let lines = self.screen.lines.iter().filter(|line| group.contains(&line.at)).map(|line| (line.at, BarMember::Line(&line.rule)));
            let customs = self.customs.iter().filter(|custom| group.contains(&custom.at)).map(|custom| (custom.at, BarMember::Custom(custom)));
            for (at, member) in lines.chain(customs) {
                self.judge_bars(at, member, &candidates, passing, &mut verdicts)?;
            }
            for (&i, verdict) in candidates.iter().zip(&mut verdicts) {
                let entry = &mut passing[i];
                let stock = self.judged[entry.idx];
                let close = entry.daily.close;
                let market_caps = self.screen.market_caps.iter().filter(|cap| group.contains(&cap.at)).map(|cap| (cap.at, cap.rule.admits(close, stock.listed_shares)));
                let ranks = self.screen.ranks.iter().filter(|rank| group.contains(&rank.at)).map(|rank| (rank.at, rank_table.holds(&rank.rule, &stock.code)));
                let micros = self.screen.micros.iter().filter(|micro| group.contains(&micro.at)).map(|micro| (micro.at, micro_admits(&micro.rule, micro_windows, &stock.code)));
                for (at, holds) in market_caps.chain(ranks).chain(micros) {
                    *verdict = verdict.or(Verdict::of(holds));
                    if holds {
                        entry.matched_in_groups.push(at);
                    }
                }
                entry.verdict = entry.verdict.and(*verdict);
            }
        }
        Ok(())
    }

    fn judge_bars(&self, at: usize, member: BarMember<'_>, candidates: &[usize], passing: &mut [Passing], verdicts: &mut [Verdict]) -> Result<(), ApiFailure> {
        let stocks: Vec<&Stock> = candidates.iter().map(|&i| self.judged[passing[i].idx]).collect();
        let minute_member = MinutePeriod::of(member.period()).is_some();
        let dates_match = match &member {
            BarMember::Line(_) => true,
            BarMember::Custom(custom) => custom.dates_matches(),
        };
        let (lines, customs) = match member {
            BarMember::Line(line) => (vec![(at, line)], Vec::new()),
            BarMember::Custom(custom) => (Vec::new(), vec![custom]),
        };
        let rules = BarRules { lines, customs, tuning: self.screen.tuning.clone(), clock: self.clock.clone(), collected: self.collected.clone() };
        let Matches { hits, standings, mut signals } = matched(self.edition, self.calendars, &rules, &stocks, self.as_of, self.with_today_bars, self.minute)?;
        for ((verdict, standing), stock) in verdicts.iter_mut().zip(standings).zip(&stocks) {
            let uncovered = minute_member && self.minute.is_some_and(|ctx| minute_uncovered(ctx, stock));
            let why = if uncovered { Some(Shortfall::MinuteUncovered) } else { standing.shortfall() };
            if let Some(why) = why {
                *verdict = verdict.or(Verdict::Unjudged(why));
            }
        }
        for (position, matched_on, matched_at) in hits {
            let entry = &mut passing[candidates[position]];
            verdicts[position] = Verdict::Matched;
            if dates_match {
                entry.date_from(at, matched_on, matched_at);
            }
            entry.matched_in_groups.push(at);
            entry.signals.extend(signals.remove(&position).into_iter().flatten().map(|signal| (at, signal)));
        }
        Ok(())
    }
}

fn micro_admits(rule: &MicroRule, micro_windows: &HashMap<u32, HashMap<StockCode, MicroSums>>, code: &StockCode) -> bool {
    rule.admits(micro_windows.get(&rule.days()).and_then(|map| map.get(code)))
}

pub(super) fn judge(
    edition: &Edition,
    screen: &RunnableScreen,
    batch: &SummaryBatch,
    observation: Observation,
    store: &Store,
    minute: Option<&MinuteContext>,
    micro: MicroContext<'_>,
) -> Result<Judged, ApiFailure> {
    let stored_day = edition.last_day.expect("확인한 저장소");
    let provisional = stored_day < batch.target;
    let today_traded = batch.stocks.values().any(|s| s.result.as_ref().is_ok_and(|q| matches!(q.values, KrxSummaryValues::Traded { .. })));
    if matches!(observation, Observation::PreviousOnly(_)) && today_traded {
        return Err(super::data_changed("오늘 거래 요약과 새 봉 부재의 근거가 다릅니다. 다시 실행하세요"));
    }
    let Customs::Bound { lines: customs, .. } = &screen.customs else {
        return Err(ApiFailure::new(api::ApiErrorCode::Internal, "내 지표 코드를 읽지 않아 조건식을 실행할 수 없습니다"));
    };
    let as_of = if provisional && (matches!(observation, Observation::Current) || today_traded) { batch.target } else { stored_day };
    if edition.calendar_days.last() != Some(&stored_day) {
        return Err(StoreError(format!("관측일 달력에 기준 관측일 {stored_day}이 없습니다")).into());
    }
    let extra_day = (as_of > stored_day).then_some(as_of);
    let calendars = Calendars::for_edition(edition, extra_day);
    let with_today_bars = provisional && as_of == batch.target;
    let unwanted = exclusion_mask(&screen.exclude);
    let mut universe: Vec<Stock> = Vec::with_capacity(edition.stocks.len());
    let mut excluded = ScreenerExcluded { listed_too_short: 0, history_short: 0, unconfirmed: 0, minute_uncovered: 0 };
    let mut missing_summary = 0;
    let minute_only_in_groups = screen.has_minute_lines_only_in_groups();
    let mut rank_pool: Vec<(StockCode, DayFigures)> = Vec::new();
    let mut judged_indices: Vec<usize> = Vec::with_capacity(edition.stocks.len());
    for (stored, s) in edition.stocks.iter().enumerate() {
        if !(s.delisted_on.is_none() && s.excludable_as & unwanted == 0 && screen.covers(s.market)) {
            continue;
        }
        let summary_entry = batch.stocks.get(&s.code);
        let today = if with_today_bars {
            summary_entry.and_then(|entry| match entry.result.as_ref().ok()?.values {
                KrxSummaryValues::Traded { ohlcv: o, traded } => {
                    Some(Bar { open: o.open().centi(), high: o.high().centi(), low: o.low().centi(), close: o.close().centi(), volume: o.volume().0, traded: traded.0 })
                }
                _ => None,
            })
        } else {
            None
        };
        let stock = Stock {
            stored,
            code: s.code,
            name: &s.name,
            excludable_as: s.excludable_as,
            listed_on: s.listed_on,
            listed_shares: s.listed_shares,
            complete: s.complete,
            first_stored_day: if today.is_some() { Some(s.first_day.map_or(as_of, |first| first.min(as_of))) } else { s.first_day },
            on_last_day: s.on_last_day,
            refetch: s.refetch,
            today,
        };
        let u_idx = universe.len();
        universe.push(stock);
        let stock = &universe[u_idx];
        if stock.listed_on.is_some_and(|listed| listed > as_of) {
            excluded.listed_too_short += 1;
            continue;
        }
        let available = summary_entry.is_some_and(|entry| match &entry.result {
            Ok(_) => true,
            Err(MissingSummary::OtherDate(day)) => matches!(observation, Observation::PreviousOnly(previous) if previous == *day && previous == stored_day),
            Err(_) => false,
        });
        if available && !screen.ranks.is_empty() {
            let quote_base = summary_entry.and_then(|entry| entry.result.as_ref().ok()).filter(|quote| quote.day == as_of).map(|quote| quote.base);
            if let Some(figures) = daily_close(edition, stock, as_of)?.and_then(|daily| rank_figures(daily, quote_base, as_of)) {
                rank_pool.push((stock.code, figures));
            }
        }
        let listed_by_stored_day = stock.listed_on.is_none_or(|listed| listed <= stored_day);
        if listed_by_stored_day && (!stock.on_last_day || stock.refetch) {
            excluded.unconfirmed += 1;
            continue;
        }
        if !available {
            missing_summary += 1;
            continue;
        }
        if let Some(ctx) = minute
            && !minute_only_in_groups
            && minute_uncovered(ctx, stock)
        {
            excluded.minute_uncovered += 1;
            continue;
        }
        judged_indices.push(u_idx);
    }
    let judged: Vec<&Stock> = judged_indices.iter().map(|&idx| &universe[idx]).collect();
    let alone = |at: usize| screen.clauses.stands_alone(at);
    let clock: Rc<OnceCell<CustomClock>> = Rc::default();
    let live_today = micro
        .live
        .filter(|live| as_of == batch.target && live.version.date == kst_date_yyyymmdd(as_of))
        .map(|live| &live.rows);
    let collected = Rc::new(if customs.iter().any(|custom| custom.judge.reads_collected()) {
        CollectedByStock::over(edition, as_of, store.micro_refresh(edition.micro_files(), as_of, live_today, micro.shared_dir)?)
    } else {
        CollectedByStock::default()
    });
    let rules = BarRules {
        lines: screen.lines.iter().filter(|line| alone(line.at)).map(|line| (line.at, &line.rule)).collect(),
        customs: customs.iter().filter(|custom| alone(custom.at)).collect(),
        tuning: screen.tuning.clone(),
        clock: clock.clone(),
        collected: collected.clone(),
    };
    let dated_by = rules.lines.iter().map(|&(at, _)| at).chain(rules.customs.iter().filter(|custom| custom.dates_matches()).map(|custom| custom.at)).min().unwrap_or(usize::MAX);
    let minute_lines = rules.lines.iter().filter(|(_, line)| MinutePeriod::of(line.period).is_some()).map(|&(at, _)| at);
    let minute_customs = rules.customs.iter().filter(|custom| MinutePeriod::of(custom.period).is_some()).map(|custom| custom.at);
    let timed_by = minute_lines.chain(minute_customs).min().unwrap_or(usize::MAX);
    let Matches { hits, standings, mut signals } = matched(edition, &calendars, &rules, &judged, as_of, with_today_bars, minute)?;
    for why in standings.into_iter().filter_map(Standing::shortfall) {
        count_exclusion(&mut excluded, why, |count| count + 1);
    }
    let program_days = screen.micros.iter().map(|micro| micro.rule).find_map(|rule| match rule {
        MicroRule::ProgramNetBuy { days, .. } => Some(days),
        _ => None,
    }).unwrap_or(1);
    let whale_days = screen.micros.iter().map(|micro| micro.rule).find_map(|rule| match rule {
        MicroRule::WhaleNetBuy { days, .. } => Some(days),
        _ => None,
    }).unwrap_or(1);
    let vi_days = screen.micros.iter().map(|micro| micro.rule).find_map(|rule| match rule {
        MicroRule::ViTriggered { days, .. } => Some(days),
        _ => None,
    }).unwrap_or(1);
    let micro_windows: HashMap<u32, HashMap<StockCode, MicroSums>> = if hits.is_empty()
        || (!edition.has_daily_micro() && live_today.is_none() && micro.shared_dir.is_none())
    {
        HashMap::new()
    } else {
        let mut days_list: Vec<u32> = screen.micros.iter().map(|micro| micro.rule.days()).chain([program_days, whale_days, vi_days]).collect();
        days_list.sort_unstable();
        days_list.dedup();
        store.micro_windows(as_of, &days_list, live_today, micro.shared_dir)?
    };
    let rank_rules: Vec<RankRule> = screen.ranks.iter().map(|rank| rank.rule).collect();
    let rank_table = RankTable::of_pool(&rank_pool, &rank_rules);
    let mut passing: Vec<Passing> = Vec::with_capacity(hits.len());
    for (idx, matched_on, matched_at) in hits {
        let stock = judged[idx];
        let Some(daily) = daily_close(edition, stock, as_of)? else {
            tracing::warn!(code = stock.code.as_str(), "맞은 종목의 일봉 종가가 없어 결과에서 뺍니다");
            continue;
        };
        if !screen.market_caps.iter().filter(|cap| alone(cap.at)).all(|cap| cap.rule.admits(daily.close, stock.listed_shares)) {
            continue;
        }
        if !screen.ranks.iter().filter(|rank| alone(rank.at)).all(|rank| rank_table.holds(&rank.rule, &stock.code)) {
            continue;
        }
        if !screen.micros.iter().filter(|micro| alone(micro.at)).all(|micro| micro_admits(&micro.rule, &micro_windows, &stock.code)) {
            continue;
        }
        let standalone_signals = signals.remove(&idx).unwrap_or_default();
        let signals = rules.customs.iter().map(|custom| custom.at).zip(standalone_signals).collect();
        passing.push(Passing { idx, daily, matched_on, dated_by, matched_at, timed_by, signals, matched_in_groups: Vec::new(), verdict: Verdict::Matched });
    }
    let grouped = GroupJudging { edition, calendars: &calendars, screen, customs, judged: &judged, as_of, with_today_bars, minute, clock, collected };
    grouped.judge(&mut passing, &rank_table, &micro_windows)?;
    let mut group_unjudged: Vec<(StockCode, Shortfall)> = Vec::new();
    let mut rows: Vec<ScreenerRow> = Vec::with_capacity(passing.len());
    for mut entry in passing {
        let stock = judged[entry.idx];
        match entry.verdict {
            Verdict::Matched => (),
            Verdict::Failed => continue,
            Verdict::Unjudged(why) => {
                count_exclusion(&mut excluded, why, |count| count + 1);
                group_unjudged.push((stock.code, why));
                continue;
            }
        }
        let daily = entry.daily;
        let program_net_million_won = micro_windows
            .get(&program_days)
            .and_then(|map| map.get(&stock.code))
            .map(|sums| won_to_million(sums.program_net_won));
        let whale_net_million_won = micro_windows
            .get(&whale_days)
            .and_then(|map| map.get(&stock.code))
            .map(|sums| won_to_million(sums.whale_net_won));
        let vi_count = micro_windows
            .get(&vi_days)
            .and_then(|map| map.get(&stock.code))
            .map(|sums| sums.vi_count);
        entry.signals.sort_by_key(|&(at, _)| at);
        rows.push(ScreenerRow {
            symbol: SymbolCode(stock.code.as_str().to_owned()),
            name: stock.name.to_owned(),
            close: daily.close.to_f64(),
            change_rate: daily.previous.map(|previous| change_rate(daily.close, previous)),
            matched_date: api::KstDate(entry.matched_on),
            matched_at: entry.matched_at,
            latest_bar_date: api::KstDate(daily.day),
            provisional: daily.provisional,
            traded_million_won: Some(daily.traded_million_won),
            program_net_million_won,
            whale_net_million_won,
            vi_count,
            ranks: rank_table.places_of(&stock.code),
            signals: entry.signals.into_iter().map(|(_, signal)| signal).collect(),
            matched_conditions: screen.clauses.matched_conditions(entry.matched_in_groups.into_iter()),
        });
    }
    let matched_day = |row: &ScreenerRow| row.matched_at.map_or(row.matched_date.0, |at| KstTime::from_unix(at.0).kst_date());
    rows.sort_by(|a, b| {
        matched_day(b)
            .cmp(&matched_day(a))
            .then_with(|| b.matched_at.map(|t| t.0).cmp(&a.matched_at.map(|t| t.0)))
            .then_with(|| b.matched_date.cmp(&a.matched_date))
            .then_with(|| a.symbol.0.cmp(&b.symbol.0))
    });
    let minute_basis = minute.map(|ctx| ctx.basis.clone());
    let result = ScreenerResult { as_of: api::KstDate(as_of), collection_started_at: api::UnixSeconds(batch.started_at.unix()), collection_completed_at: api::UnixSeconds(batch.completed_at.unix()), missing_summary, universe: universe.len() as u32, excluded, minute_basis, rows };
    Ok(Judged { result, group_unjudged })
}

pub(super) fn adjustments(edition: &Edition, batch: &SummaryBatch) -> Vec<RefetchRequest> {
    if edition.last_day >= Some(batch.target) { return Vec::new(); }
    let mut requests: Vec<RefetchRequest> = batch.stocks.iter().filter_map(|(code, stock)| {
        let quote = stock.result.as_ref().ok()?;
        let stored = edition.stock(code)?;
        let base_centi = quote.base.centi();
        if stored.refetch {
            let mismatch = edition.persistent_mismatch(code)?;
            if mismatch.observed_day == batch.target && mismatch.base_centi == base_centi {
                return None;
            }
        }
        let (last_bar, last_traded) = (stored.last_close?, stored.last_traded_close);
        (base_moved_centi(base_centi, last_bar) && last_traded.is_some_and(|close| base_moved_centi(base_centi, close))).then_some(RefetchRequest {
            code: *code,
            observed_day: Some(batch.target),
            base_centi: Some(base_centi),
        })
    }).collect();
    requests.sort_by_key(|req| req.code);
    requests
}

pub(super) fn resolved_mismatches(edition: &Edition, batch: &SummaryBatch) -> Vec<StockCode> {
    let mut resolved = Vec::new();
    for mismatch in &edition.persistent_mismatches {
        if edition.last_day >= Some(batch.target) {
            resolved.push(mismatch.code);
            continue;
        }
        let Some(quote) = batch.stocks.get(&mismatch.code).and_then(|s| s.result.as_ref().ok()) else {
            continue;
        };
        let base_centi = quote.base.centi();
        if mismatch.observed_day == batch.target && mismatch.base_centi == base_centi {
            continue;
        }
        let still_moved = edition.stock(&mismatch.code).is_some_and(|stored| {
            let Some(last_bar) = stored.last_close else { return false };
            base_moved_centi(base_centi, last_bar) && stored.last_traded_close.is_some_and(|close| base_moved_centi(base_centi, close))
        });
        if !still_moved {
            resolved.push(mismatch.code);
        }
    }
    resolved
}

struct Matches {
    hits: Vec<(usize, KstDate, Option<api::UnixSeconds>)>,
    standings: Vec<Standing>,
    signals: HashMap<usize, Vec<ScreenerSignal>>,
}

struct BarRules<'a> {
    lines: Vec<(usize, &'a Line)>,
    customs: Vec<&'a CustomLine>,
    tuning: CustomTuning,
    clock: Rc<OnceCell<CustomClock>>,
    collected: Rc<CollectedByStock<'a>>,
}

#[cfg(test)]
impl<'a> BarRules<'a> {
    fn of_lines(lines: &'a [Line]) -> BarRules<'a> {
        BarRules { lines: lines.iter().enumerate().collect(), customs: Vec::new(), tuning: CustomTuning::default(), clock: Rc::default(), collected: Rc::default() }
    }
}

struct Survivor {
    idx: usize,
    first_cell: Option<Cell>,
    first_minute_cell: Option<Cell>,
}

fn cell_days(cells: &CalendarView<'_>) -> Vec<u32> {
    (0..cells.len() as Cell)
        .map(|cell| day_number(bar_time(cells.first_observation_day(cell).expect("달력 칸의 첫 관측일"))))
        .collect()
}

fn calendar_series(edition: &Edition, period: CalendarPeriod, cells: &CalendarView<'_>, cell_days: &[u32], with_today_bars: bool, stock: &Stock<'_>) -> StockSeries {
    let bars = edition.bars(period);
    let today_cell = with_today_bars.then(|| cells.as_of());
    let split_open_bucket = today_cell.is_some_and(|c| Some(c as u32) == edition.last_bucket(period));
    let active = active_bar_of(bars, edition.last_bucket(period), split_open_bucket, stock, today_cell);
    StockSeries::calendar(bars, closed_range_of(edition, period, split_open_bucket, stock.stored), cell_days, active)
}

fn minute_series(edition: &Edition, ctx: &MinuteContext, period: MinutePeriod, stock: &Stock<'_>) -> StockSeries {
    let slices = StockMinuteSlices::of(ctx.closed_for(period), ctx, period, &stock.code, edition.minute_cutoff(&stock.code));
    StockSeries::minute(&slices.full_view())
}

fn retain_custom(survivors: &mut Vec<Survivor>, matched: &[Option<Cell>], found: &mut [Option<Cell>]) {
    let mut position = 0;
    survivors.retain(|survivor| {
        let cell = matched[position];
        position += 1;
        found[survivor.idx] = cell;
        cell.is_some()
    });
}

pub(super) fn last_traded_day_before(end: KstDate, day_cells: &[u32], calendar: &[KstDate]) -> Option<KstDate> {
    let traded = day_cells.partition_point(|&cell| calendar[cell as usize] < end);
    traded.checked_sub(1).map(|last| calendar[day_cells[last] as usize])
}

fn custom_signal(custom: &CustomLine, edition: &Edition, calendars: &Calendars<'_>, stock: &Stock<'_>, today: Option<KstDate>, cell: Cell) -> ScreenerSignal {
    let (date, at) = match CalendarPeriod::of(custom.period) {
        Some(period) => {
            let cells = calendars.of(period);
            let end = cells.end_day(cell);
            let traded_today = today.filter(|&today| today < end && stock.today.is_some_and(|bar| bar.volume > 0));
            let days = edition.bars(CalendarPeriod::Day);
            let stored = || last_traded_day_before(end, days.cells(days.range(stock.stored)), &edition.calendar_days);
            (traded_today.or_else(stored).unwrap_or_else(|| cells.start_day(cell)), None)
        }
        None => (KstTime::from_unix(cell).kst_date(), Some(api::UnixSeconds(cell))),
    };
    ScreenerSignal { name: custom.name.clone(), period: custom.period, date: api::KstDate(date), at }
}

fn line_eval_cost(line: &Line) -> u8 {
    match &line.kind {
        Kind::Indicator(ind) if ind.all_bounded_memory() => 2,
        Kind::Indicator(_) => 1,
        _ => 0,
    }
}

fn matched(
    edition: &Edition,
    calendars: &Calendars<'_>,
    rules: &BarRules<'_>,
    judged: &[&Stock],
    as_of: KstDate,
    with_today_bars: bool,
    minute: Option<&MinuteContext>,
) -> Result<Matches, ApiFailure> {
    let BarRules { lines, customs, tuning, clock, collected } = rules;
    let collected: &CollectedByStock<'_> = collected;
    if lines.is_empty() && customs.is_empty() {
        let standings: Vec<Standing> = judged
            .iter()
            .map(|stock| if stock.first_stored_day.is_none() { Standing::ListedTooShort } else { Standing::Judged })
            .collect();
        let hits = standings
            .iter()
            .enumerate()
            .filter(|(_, s)| matches!(s, Standing::Judged))
            .map(|(idx, _)| (idx, as_of, None))
            .collect();
        return Ok(Matches { hits, standings, signals: HashMap::new() });
    }
    let mut standings: Vec<Standing> = judged
        .iter()
        .map(|stock| if stock.first_stored_day.is_none() { Standing::ListedTooShort } else { Standing::Judged })
        .collect();
    let calendar_lines: Vec<(usize, CalendarPeriod, &Line)> = lines
        .iter()
        .enumerate()
        .filter_map(|(k, &(_, line))| CalendarPeriod::of(line.period).map(|p| (k, p, line)))
        .collect();
    let minute_lines: Vec<(usize, MinutePeriod, &Line)> = lines
        .iter()
        .enumerate()
        .filter_map(|(k, &(_, line))| MinutePeriod::of(line.period).map(|p| (k, p, line)))
        .collect();
    let first_minute_line = minute_lines.first().map(|&(k, _, _)| k);
    let mut found: Vec<Vec<Option<Cell>>> = vec![vec![None; judged.len()]; customs.len()];

    let mut calendar_folds: Vec<(usize, CalendarPeriod, bool, std::sync::Arc<LineFold>)> = Vec::with_capacity(calendar_lines.len());
    for &(k, period, line) in &calendar_lines {
        let cells = calendars.of(period);
        let today_cell = with_today_bars.then(|| cells.as_of());
        let last_bucket = edition.last_bucket(period);
        let split_open_bucket = today_cell.is_some_and(|c| Some(c as u32) == last_bucket);
        let fold = edition.fold_cache().get_or_build(edition, period, split_open_bucket, line);
        calendar_folds.push((k, period, split_open_bucket, fold));
    }
    for period in CalendarPeriod::ALL {
        let screen_period = period.screen_period();
        let of_period: Vec<Lookback> = calendar_lines
            .iter()
            .filter(|&&(_, _, l)| l.period == screen_period)
            .map(|&(_, _, l)| Lookback::of_line(l))
            .chain(customs.iter().copied().filter(|c| c.period == screen_period && !c.judge.judged_on_market_days()).map(Lookback::of_custom))
            .collect();
        if of_period.is_empty() {
            continue;
        }
        let cells = calendars.of(period);
        let bars = edition.bars(period);
        let today_cell = with_today_bars.then(|| cells.as_of());
        let last_bucket = edition.last_bucket(period);
        let split_open_bucket = today_cell.is_some_and(|c| Some(c as u32) == last_bucket);
        for (idx, stock) in judged.iter().enumerate() {
            let start = cells.start_of(stock);
            let range = bars.range(stock.stored);
            let stored_cells = bars.cells(range.clone());
            let joined_stored = split_open_bucket && last_bucket.is_some() && stored_cells.last().copied() == last_bucket;
            let closed_len = if joined_stored { range.len() - 1 } else { range.len() };
            let closed_cells = &stored_cells[..closed_len];
            let has_today_trade = today_cell.is_some() && stock.today.is_some_and(|bar| bar.volume > 0);
            let active_cell = if joined_stored || has_today_trade { today_cell } else { None };
            let total_len = closed_len + usize::from(active_cell.is_some());
            for &lookback in &of_period {
                let line_standing = if total_len == 0 {
                    if stock.complete || start.is_some_and(|s| cells.as_of() - s + 1 < lookback.bars) {
                        Standing::ListedTooShort
                    } else {
                        Standing::HistoryShort
                    }
                } else {
                    standing_direct(lookback, stock, cells, start, closed_cells, active_cell)
                };
                standings[idx] = merge_standing(standings[idx], line_standing);
            }
        }
    }

    let mut survivors: Vec<Survivor> = standings
        .iter()
        .enumerate()
        .filter(|(_, s)| matches!(s, Standing::Judged))
        .map(|(idx, _)| Survivor { idx, first_cell: None, first_minute_cell: None })
        .collect();
    let mut cal_order: Vec<usize> = (0..calendar_folds.len()).collect();
    cal_order.sort_by_key(|&i| line_eval_cost(lines[calendar_folds[i].0].1));
    let mut preview_buf = PreviewBuf::default();
    for pos in cal_order {
        let (k, period, split_open_bucket, ref fold) = calendar_folds[pos];
        let line = lines[k].1;
        let cells = calendars.of(period);
        let bars = edition.bars(period);
        let today_cell = with_today_bars.then(|| cells.as_of());
        let last_bucket = edition.last_bucket(period);
        survivors.retain_mut(|survivor| {
            let stock = judged[survivor.idx];
            let active = active_bar_of(bars, last_bucket, split_open_bucket, stock, today_cell);
            let candidate = fold.last_candidate(edition, split_open_bucket, line, stock.stored, active, &mut preview_buf);
            match candidate {
                Some(cell) => {
                    if k == 0 {
                        survivor.first_cell = Some(cell);
                    }
                    true
                }
                None => false,
            }
        });
        if survivors.is_empty() {
            break;
        }
    }

    let judge_calendar_custom = |custom: &CustomLine, period: CalendarPeriod, survivors: &mut Vec<Survivor>, found: &mut [Option<Cell>]| -> Result<(), ApiFailure> {
        let cells = calendars.of(period);
        let cell_days = cell_days(cells);
        let market_days = custom.judge.judged_on_market_days().then(|| {
            let days = (0..cells.len() as Cell).map(|cell| cells.first_observation_day(cell).expect("달력 칸의 첫 관측일")).collect();
            MarketGrid::new(days, cell_days.clone(), custom)
        });
        let series_of = |idx: usize| {
            let stock: &Stock = judged[idx];
            if let Some(grid) = &market_days {
                return StockSeries::market_days(grid, &collected.of(stock.stored, &stock.code));
            }
            let series = calendar_series(edition, period, cells, &cell_days, with_today_bars, stock);
            if custom.judge.reads_collected() {
                series.with_collected(|cell| cells.first_observation_day(cell), &collected.of(stock.stored, &stock.code))
            } else {
                series
            }
        };
        let positions: Vec<usize> = survivors.iter().map(|survivor| survivor.idx).collect();
        let matches = clock.get_or_init(|| CustomClock::start(tuning)).last_matches(custom, &positions, series_of)?;
        retain_custom(survivors, &matches, found);
        Ok(())
    };
    let calendar_customs = |on_market_days: bool| {
        customs.iter().enumerate().filter_map(move |(k, custom)| CalendarPeriod::of(custom.period).filter(|_| custom.judge.judged_on_market_days() == on_market_days).map(|period| (k, *custom, period)))
    };
    for (k, custom, period) in calendar_customs(false) {
        if survivors.is_empty() {
            break;
        }
        judge_calendar_custom(custom, period, &mut survivors, &mut found[k])?;
    }

    if !minute_lines.is_empty() || customs.iter().any(|c| MinutePeriod::of(c.period).is_some()) {
        match minute {
            Some(ctx) => {
                for period in MinutePeriod::ALL {
                    let of_period: Vec<Lookback> = minute_lines
                        .iter()
                        .filter(|&&(_, p, _)| p == period)
                        .map(|&(_, _, l)| Lookback::of_line(l))
                        .chain(customs.iter().copied().filter(|c| MinutePeriod::of(c.period) == Some(period)).map(Lookback::of_custom))
                        .collect();
                    if of_period.is_empty() {
                        continue;
                    }
                    let closed = ctx.closed_for(period);
                    for &Survivor { idx, .. } in &survivors {
                        let stock = judged[idx];
                        let slices = StockMinuteSlices::of(closed, ctx, period, &stock.code, edition.minute_cutoff(&stock.code));
                        let total_len = slices.total_len();
                        for &lookback in &of_period {
                            if total_len == 0 || (total_len as i64) < lookback.bars {
                                standings[idx] = merge_standing(standings[idx], Standing::HistoryShort);
                            }
                        }
                    }
                }
                survivors.retain(|survivor| matches!(standings[survivor.idx], Standing::Judged));
                let mut min_order: Vec<usize> = (0..minute_lines.len()).collect();
                min_order.sort_by_key(|&i| line_eval_cost(minute_lines[i].2));
                for pos in min_order {
                    if survivors.is_empty() {
                        break;
                    }
                    let (k, period, line) = minute_lines[pos];
                    let closed = ctx.closed_for(period);
                    let requests: Vec<(usize, StockMinuteSlices<'_>)> = survivors
                        .iter()
                        .map(|&Survivor { idx, .. }| {
                            let stock = judged[idx];
                            (stock.stored, StockMinuteSlices::of(closed, ctx, period, &stock.code, edition.minute_cutoff(&stock.code)))
                        })
                        .collect();
                    let candidates: Vec<Option<Cell>> = match closed {
                        Some(ed) => {
                            let quote_hash = ctx
                                .closed_quotes_for(period)
                                .map_or(0, |bundle| closed_version_hash(&bundle.version));
                            let (key, fold) = ed.fold_cache().get_or_create(edition.generation(), ctx.today, quote_hash, line, edition.stocks.len());
                            let res = fold.evaluate_batch(line, &requests, &mut preview_buf);
                            ed.fold_cache().record_bytes(&key, &fold);
                            res
                        }
                        None => requests.iter().map(|(_, slices)| evaluate_uncached(line, slices, &mut preview_buf)).collect(),
                    };
                    let mut keep_idx = 0usize;
                    survivors.retain_mut(|survivor| {
                        let candidate = candidates[keep_idx];
                        keep_idx += 1;
                        match candidate {
                            Some(cell) => {
                                if k == 0 {
                                    survivor.first_cell = Some(cell);
                                }
                                if Some(k) == first_minute_line {
                                    survivor.first_minute_cell = Some(cell);
                                }
                                true
                            }
                            None => false,
                        }
                    });
                }
                for (custom, found) in customs.iter().zip(&mut found) {
                    let Some(period) = MinutePeriod::of(custom.period) else { continue };
                    if survivors.is_empty() {
                        break;
                    }
                    let positions: Vec<usize> = survivors.iter().map(|survivor| survivor.idx).collect();
                    let matches = clock
                        .get_or_init(|| CustomClock::start(tuning))
                        .last_matches(custom, &positions, |idx| minute_series(edition, ctx, period, judged[idx]))?;
                    retain_custom(&mut survivors, &matches, found);
                }
            }
            None => {
                for &Survivor { idx, .. } in &survivors {
                    standings[idx] = merge_standing(standings[idx], Standing::HistoryShort);
                }
                survivors.clear();
            }
        }
    }

    for (k, custom, period) in calendar_customs(true) {
        if survivors.is_empty() {
            break;
        }
        judge_calendar_custom(custom, period, &mut survivors, &mut found[k])?;
    }

    let custom_first = customs.iter().position(|custom| custom.dates_matches()).filter(|&k| lines.first().is_none_or(|&(at, _)| customs[k].at < at));
    let first_period = custom_first.map(|k| customs[k].period).or_else(|| lines.first().map(|&(_, line)| line.period));
    let first_calendar = first_period.and_then(CalendarPeriod::of);
    let custom_first_minute = customs
        .iter()
        .position(|custom| MinutePeriod::of(custom.period).is_some() && first_minute_line.is_none_or(|k| custom.at < lines[k].0));
    let mut signals = HashMap::new();
    let hits = survivors
        .into_iter()
        .map(|Survivor { idx, first_cell, first_minute_cell }| {
            let first_cell = custom_first.map_or(first_cell, |k| found[k][idx]);
            let matched_on = match (first_calendar, first_cell) {
                (Some(period), Some(cell)) => calendars.of(period).start_day(cell),
                (None, Some(cell)) => KstTime::from_unix(cell).kst_date(),
                _ => as_of,
            };
            let matched_at = custom_first_minute.map_or(first_minute_cell, |c| found[c][idx]);
            if !customs.is_empty() {
                signals.insert(idx, customs.iter().zip(&found).filter_map(|(&custom, found)| found[idx].map(|cell| custom_signal(custom, edition, calendars, judged[idx], with_today_bars.then_some(as_of), cell))).collect());
            }
            (idx, matched_on, matched_at.map(api::UnixSeconds))
        })
        .collect();
    Ok(Matches { hits, standings, signals })
}

fn closed_version_hash(version: &ClosedEditionVersion) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mix = |h: &mut u64, bytes: &[u8]| {
        for &b in bytes {
            *h ^= u64::from(b);
            *h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    mix(&mut hash, &(version.days.len() as u64).to_le_bytes());
    for stamp in &version.days {
        mix(&mut hash, stamp.date.yyyymmdd().as_bytes());
        mix(&mut hash, &stamp.written_at.to_le_bytes());
        mix(&mut hash, &stamp.stock_count.to_le_bytes());
        mix(&mut hash, &stamp.bar_count.to_le_bytes());
    }
    hash
}

fn merge_standing(current: Standing, next: Standing) -> Standing {
    match (current, next) {
        (Standing::ListedTooShort, _) | (_, Standing::ListedTooShort) => Standing::ListedTooShort,
        (Standing::HistoryShort, _) | (_, Standing::HistoryShort) => Standing::HistoryShort,
        (Standing::Judged, Standing::Judged) => Standing::Judged,
    }
}

#[cfg(test)]
type OracleSeriesMap = std::collections::HashMap<api::ScreenPeriod, Vec<Option<Series>>>;

#[cfg(test)]
fn oracle_matched(
    edition: &Edition,
    calendars: &Calendars<'_>,
    lines: &[Line],
    judged: &[&Stock],
    as_of_today: (KstDate, bool),
    minute: Option<&MinuteContext>,
    cache: Option<&OracleSeriesMap>,
) -> Result<Matches, StoreError> {
    let (as_of, with_today_bars) = as_of_today;
    let mut standings: Vec<Vec<Standing>> = judged.iter().map(|stock| lines.iter().map(|line| {
        let Some(period) = CalendarPeriod::of(line.period) else {
            return Standing::HistoryShort;
        };
        let cells = calendars.of(period);
        if stock.complete || cells.start_of(stock).is_some_and(|start| cells.as_of() - start + 1 < line.needed_bars()) { Standing::ListedTooShort } else { Standing::HistoryShort }
    }).collect()).collect();
    let mut last_candidates: Vec<Vec<Option<Cell>>> = vec![vec![None; lines.len()]; judged.len()];
    let mut series = Series::default();
    for period in CalendarPeriod::ALL {
        let screen_period = period.screen_period();
        let of_period: Vec<(usize, &Line)> = lines.iter().enumerate().filter(|(_, line)| line.period == screen_period).collect();
        if of_period.is_empty() {
            continue;
        }
        let cells = calendars.of(period);
        let cached = cache.and_then(|map| map.get(&screen_period));
        let mut columns = Vec::new();
        if cached.is_none() {
            columns = of_period.iter().flat_map(|(_, line)| line.kind.columns()).collect();
            columns.sort_by_key(|field| *field as usize);
            columns.dedup();
        }
        let today_cell = with_today_bars.then(|| cells.as_of());
        for (idx, stock) in judged.iter().enumerate() {
            let active: &Series = match cached {
                Some(per_stock) => match per_stock[idx].as_ref() {
                    Some(s) => s,
                    None => continue,
                },
                None => {
                    if !fill_series(edition, period, stock, &columns, today_cell, &mut series) {
                        continue;
                    }
                    &series
                }
            };
            for &(k, line) in &of_period {
                standings[idx][k] = standing(line, stock, cells, active);
                last_candidates[idx][k] = line.last_candidate(active);
            }
        }
    }
    if let Some(ctx) = minute {
        let calendar_indices: Vec<usize> = lines.iter().enumerate().filter(|(_, line)| CalendarPeriod::of(line.period).is_some()).map(|(k, _)| k).collect();
        let calendar_passed: Vec<bool> = (0..judged.len())
            .map(|idx| calendar_indices.iter().all(|&k| matches!(standings[idx][k], Standing::Judged) && last_candidates[idx][k].is_some()))
            .collect();
        for period in MinutePeriod::ALL {
            let screen_period = period.screen_period();
            let of_period: Vec<(usize, &Line)> = lines.iter().enumerate().filter(|(_, line)| line.period == screen_period).collect();
            if of_period.is_empty() {
                continue;
            }
            let cached = cache.and_then(|map| map.get(&screen_period));
            let mut columns = Vec::new();
            if cached.is_none() {
                columns = of_period.iter().flat_map(|(_, line)| line.kind.columns()).collect();
                columns.sort_by_key(|field| *field as usize);
                columns.dedup();
            }
            for (idx, stock) in judged.iter().enumerate() {
                if !calendar_passed[idx] {
                    for &(k, _) in &of_period {
                        standings[idx][k] = Standing::Judged;
                    }
                    continue;
                }
                let active: &Series = match cached {
                    Some(per_stock) => match per_stock[idx].as_ref() {
                        Some(s) => s,
                        None => continue,
                    },
                    None => {
                        if !fill_minute_series(edition, ctx, period, stock, &columns, &mut series) {
                            continue;
                        }
                        &series
                    }
                };
                for &(k, line) in &of_period {
                    if (active.len() as i64) < line.needed_bars() {
                        standings[idx][k] = Standing::HistoryShort;
                    } else {
                        standings[idx][k] = Standing::Judged;
                        last_candidates[idx][k] = line.last_candidate(active);
                    }
                }
            }
        }
    }
    let matched_on = |candidates: &[Option<Cell>]| match (lines.first(), candidates.first()) {
        (Some(line), Some(Some(cell))) => match CalendarPeriod::of(line.period) {
            Some(period) => calendars.of(period).start_day(*cell),
            None => KstTime::from_unix(*cell).kst_date(),
        },
        _ => as_of,
    };
    let first_minute_line = lines.iter().position(|line| MinutePeriod::of(line.period).is_some());
    let matched_at_of = |candidates: &[Option<Cell>]| first_minute_line.and_then(|k| candidates[k]).map(api::UnixSeconds);
    let standings: Vec<Standing> = standings.into_iter().enumerate().map(|(idx, lines)| {
        if lines.iter().any(|s| matches!(s, Standing::ListedTooShort)) {
            Standing::ListedTooShort
        } else if lines.iter().any(|s| matches!(s, Standing::HistoryShort)) {
            Standing::HistoryShort
        } else if judged[idx].first_stored_day.is_none() {
            Standing::ListedTooShort
        } else {
            Standing::Judged
        }
    }).collect();
    let hits = last_candidates
        .iter()
        .enumerate()
        .filter(|(idx, candidates)| matches!(standings[*idx], Standing::Judged) && candidates.iter().all(Option::is_some))
        .map(|(idx, candidates)| (idx, matched_on(candidates), matched_at_of(candidates)))
        .collect();
    Ok(Matches { hits, standings, signals: HashMap::new() })
}

#[cfg(test)]
fn fill_minute_series(edition: &Edition, ctx: &MinuteContext, period: MinutePeriod, stock: &Stock<'_>, columns: &[BarField], series: &mut Series) -> bool {
    series.clear();
    series.set_traded_in_won(true);
    let cutoff_unix = edition.minute_cutoff(&stock.code).map(today_midnight_unix);
    let today_midnight = today_midnight_unix(ctx.today);
    let closed_quotes = ctx.closed_quotes_for(period);
    if let Some(closed) = ctx.closed_for(period)
        && let Some(range) = closed.range(&stock.code)
    {
        let starts = closed.bar_starts(range.clone());
        let lo = cutoff_unix.map_or(0, |cut| starts.partition_point(|&s| s < cut));
        let hi = starts.partition_point(|&s| s < today_midnight);
        if lo < hi {
            let sub = range.start + lo..range.start + hi;
            series.extend_cells(closed.bar_starts(sub.clone()).iter().copied());
            for &field in columns {
                closed.append_column(field, sub.clone(), series.column_mut(field));
            }
            if ctx.requires_quotes {
                let peaks = closed_quotes.and_then(|q| q.peaks.as_deref());
                let totals = closed_quotes.and_then(|q| q.totals.as_deref());
                for idx in sub {
                    let (ask_price_won, ask_qty, bid_price_won, bid_qty) = match peaks {
                        Some(p) => (p.ask_price_won[idx], p.ask_qty[idx], p.bid_price_won[idx], p.bid_qty[idx]),
                        None => (0, 0, 0, 0),
                    };
                    let (tot_ask, tot_bid) = match totals {
                        Some(t) => (t.tot_ask[idx], t.tot_bid[idx]),
                        None => (0, 0),
                    };
                    series.push_quote_cell(crate::shared_data::QuoteCell {
                        ask_price_won,
                        ask_qty,
                        bid_price_won,
                        bid_qty,
                        tot_ask,
                        tot_bid,
                    });
                }
            }
        }
    }
    if ctx.include_today_bars() {
        let bars = ctx.live.bars(&stock.code, period.index());
        let quote_watermark = ctx.quote_watermark_minute();
        let today_quotes = ctx
            .quote_live
            .as_ref()
            .filter(|q| q.day == Some(ctx.today))
            .and_then(|q| q.stocks.get(&stock.code));
        let include_current = ctx.mode == MinuteBarMode::Current;
        for bar in bars {
            if ctx.mode == MinuteBarMode::Confirmed
                && !is_today_bar_confirmed_with_quotes(ctx.today, bar.minute, period, ctx.now, quote_watermark, ctx.requires_quotes)
            {
                break;
            }
            let start = today_midnight + i64::from(bar.minute) * 60;
            if cutoff_unix.is_some_and(|cut| start < cut) {
                continue;
            }
            series.extend_cells(std::iter::once(start));
            for &field in columns {
                let value = match field {
                    BarField::Open => u128::from(bar.open_won) * 100,
                    BarField::High => u128::from(bar.high_won) * 100,
                    BarField::Low => u128::from(bar.low_won) * 100,
                    BarField::Close => u128::from(bar.close_won) * 100,
                    BarField::Volume => u128::from(bar.volume),
                    BarField::TradedValue => u128::from(bar.value_won),
                };
                series.column_mut(field).push(value);
            }
            if ctx.requires_quotes {
                let cell = today_quotes.map_or(crate::shared_data::QuoteCell::EMPTY, |q| {
                    q.cell_at(period.index(), bar.minute, include_current)
                });
                series.push_quote_cell(cell);
            }
        }
    }
    series.len() > 0
}

#[cfg(test)]
fn fill_series(edition: &Edition, period: CalendarPeriod, stock: &Stock<'_>, columns: &[BarField], today_cell: Option<Cell>, series: &mut Series) -> bool {
    series.clear();
    let bars = edition.bars(period);
    let range = bars.range(stock.stored);
    series.extend_cells(bars.cells(range.clone()).iter().map(|&cell| Cell::from(cell)));
    for &field in columns {
        bars.column(field).append_to(range.clone(), series.column_mut(field));
    }
    if let Some((cell, bar)) = today_cell.zip(stock.today.filter(|bar| bar.volume > 0)) {
        let joins_last_bar = series.last_cell() == Some(cell);
        if !joins_last_bar {
            series.extend_cells(std::iter::once(cell));
        }
        for &field in columns {
            let (column, value) = (series.column_mut(field), u128::from(bar.field(field)));
            match (joins_last_bar, column.last_mut()) {
                (true, Some(last)) => *last = match field {
                    BarField::Open => *last,
                    BarField::High => (*last).max(value),
                    BarField::Low => (*last).min(value),
                    BarField::Close => value,
                    BarField::Volume | BarField::TradedValue => *last + value,
                },
                _ => column.push(value),
            }
        }
    }
    series.len() > 0
}

fn daily_close(edition: &Edition, stock: &Stock<'_>, as_of: KstDate) -> Result<Option<DailyClose>, StoreError> {
    let bars = edition.bars(CalendarPeriod::Day);
    let range = bars.range(stock.stored);
    let close = bars.column(BarField::Close);
    let traded = bars.column(BarField::TradedValue);
    let stored_close = |from_end: usize| (range.len() > from_end).then(|| close.at(range.end - 1 - from_end) as u64).map(price_of).transpose();
    if let Some(today) = stock.today.filter(|bar| bar.volume > 0) {
        return Ok(Some(DailyClose { day: as_of, provisional: true, close: price_of(today.close)?, previous: stored_close(0)?, volume: today.volume, traded_million_won: today.traded }));
    }
    let Some(&cell) = bars.cells(range.clone()).last() else { return Ok(None) };
    Ok(Some(DailyClose { day: edition.calendar_days[cell as usize], provisional: false, close: price_of(close.at(range.end - 1) as u64)?, previous: stored_close(1)?, volume: bars.column(BarField::Volume).at(range.end - 1) as u64, traded_million_won: traded.at(range.end - 1) as u64 }))
}

fn rank_figures(daily: DailyClose, quote_base: Option<Price>, as_of: KstDate) -> Option<DayFigures> {
    (daily.day == as_of && daily.volume > 0).then(|| DayFigures { volume: daily.volume, traded: daily.traded_million_won, close: daily.close, previous: quote_base.or(daily.previous) })
}

pub(super) fn change_rate(close: Price, previous: Price) -> f64 {
    let (close, previous) = (close.centi() as f64, previous.centi() as f64);
    ((close - previous) / previous * 10_000.0).round() / 100.0
}

fn won_to_million(won: i128) -> i64 {
    (won as f64 / 1_000_000.0).round().clamp(i64::MIN as f64, i64::MAX as f64) as i64
}

#[cfg(test)]
#[path = "custom_tests.rs"]
mod custom_tests;

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::num::NonZeroU32;
    use std::sync::Arc;

    use domain::{Ohlcv, Volume, Weekday};
    use indicators::MaMethod;

    use super::*;
    use crate::api::{
        BollingerBand, BollingerTest, Direction, Extreme, IchimokuTest, MaOrder, MacdTest, Market, MinuteSession, PriceField,
        QuoteTotalsMode, QuoteWallBasis, QuoteWallSide, QuoteWallTest, RecentBars, RsiTest, ScreenPeriod, ScreenerMinuteBasis,
        Side, StochasticTest,
    };
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::exact::Decimal;
    use crate::screener::indicator::Indicator;
    use crate::screener::line::{BarRule, ChangeRule, Kind, PivotBreakoutOptions, PriceCompareRule, PriceTest, ValueRangeRule, VolumePercentRule};
    use crate::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MemoryClosedProvider, QuoteColumnNeeds};
    use crate::screener::quote::{QuoteRatioRule, QuoteRatioSpec};
    use crate::screener::store::{DayBar, Write};
    use crate::shared_data::{
        ClosedMinutePeriod, CurrentQuoteCellEntry, MinuteBar, MinuteBook, MinuteInstrument, MinuteVenue, QuoteCell, QuoteCellBook,
        aggregate_quote_day,
    };

    struct Rng(u64);

    impl Rng {
        fn new(seed: u64) -> Rng {
            Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
        }

        fn next_u64(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            self.0 >> 33
        }

        fn below(&mut self, bound: u64) -> u64 {
            self.next_u64() % bound
        }
    }

    fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
        std::iter::successors(Some(from), |d| Some(d.add_days(1)))
            .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
            .take(count)
            .collect()
    }

    fn make_bar(rng: &mut Rng, prev_close: &mut u64, allow_zero: bool) -> Bar {
        let open = *prev_close;
        *prev_close = (*prev_close * (9_200 + rng.below(1_601)) / 10_000).max(500);
        let close = *prev_close;
        let high = open.max(close) + rng.below(open.max(close) / 30 + 1);
        let low = open.min(close).saturating_sub(rng.below(open.min(close) / 30 + 1)).max(100);
        let volume = if allow_zero && rng.below(6) == 0 { 0 } else { 100 + rng.below(200_000) };
        let traded = volume * close / 100_000_000;
        Bar { open, high, low, close, volume, traded }
    }

    fn build_market_edition(days: &[KstDate], seed: u64) -> (tempfile::TempDir, Edition, Vec<u64>) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_with_threads(&dir.path().join("screener.duckdb"), 1).unwrap();
        let mut rng = Rng::new(seed);
        let stock_count = 36;
        let mut listing = Vec::with_capacity(stock_count);
        let mut writes = Vec::with_capacity(stock_count);
        let mut last_closes = Vec::with_capacity(stock_count);
        for i in 0..stock_count {
            let code = StockCode::parse(&format!("{:06}", 200_000 + i)).unwrap();
            let start_idx = match i % 6 {
                0 => 0,
                1 => days.len().saturating_sub(40),
                2 => days.len().saturating_sub(12),
                3 => days.len().saturating_sub(3),
                4 => days.len().saturating_sub(1),
                _ => days.len(),
            };
            let listed_on = if start_idx < days.len() { Some(days[start_idx]) } else { Some(*days.last().unwrap()) };
            let complete = i % 3 != 0;
            listing.push(ScreenerListing {
                code,
                name: format!("종목{i}"),
                listed_on,
                excludable_as: vec![],
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            });
            let mut close = 50_000 + rng.below(500_000);
            let bars: Vec<DayBar> = days[start_idx..]
                .iter()
                .map(|&day| {
                    let b = make_bar(&mut rng, &mut close, true);
                    DayBar {
                        day,
                        ohlcv: Ohlcv::try_new(
                            Price::from_centi(b.open).unwrap(),
                            Price::from_centi(b.high).unwrap(),
                            Price::from_centi(b.low).unwrap(),
                            Price::from_centi(b.close).unwrap(),
                            Volume(b.volume),
                        )
                        .unwrap(),
                        traded: MillionWon(b.traded),
                    }
                })
                .collect();
            last_closes.push(close);
            if !bars.is_empty() {
                writes.push(Write::Replace { code, bars });
            }
            if complete {
                let _ = store.write(&[Write::Extend { code, bars: vec![], reached_origin: true }]);
            }
        }
        store.replace_listing(&listing).unwrap();
        store.extend_calendar(days).unwrap();
        store.write(&writes).unwrap();
        store.set_last_day(*days.last().unwrap()).unwrap();
        (dir, Edition::load(&store).unwrap(), last_closes)
    }

    fn all_test_lines(period: ScreenPeriod, recent: u64) -> Vec<Line> {
        let recent_bars = RecentBars::try_from(recent).unwrap();
        let line = |kind: Kind| Line { period, recent_bars, kind };
        let dec = |v: f64| Decimal::of(v).unwrap();
        vec![
            line(Kind::NewExtreme { extreme: Extreme::High, field: BarField::High, n: 1 }),
            line(Kind::NewExtreme { extreme: Extreme::High, field: BarField::High, n: 10 }),
            line(Kind::NewExtreme { extreme: Extreme::Low, field: BarField::Low, n: 7 }),
            line(Kind::NewExtreme { extreme: Extreme::High, field: BarField::Volume, n: 5 }),
            line(Kind::NearExtreme { extreme: Extreme::High, n: 1, within_pct: dec(5.0) }),
            line(Kind::NearExtreme { extreme: Extreme::High, n: 12, within_pct: dec(15.0) }),
            line(Kind::NearExtreme { extreme: Extreme::Low, n: 8, within_pct: dec(10.0) }),
            line(Kind::Bar(BarRule::ValueRange(ValueRangeRule { field: BarField::Close, min: Some(dec(1_000.0)), max: Some(dec(5_000.0)) }))),
            line(Kind::Bar(BarRule::ValueRange(ValueRangeRule { field: BarField::TradedValue, min: Some(dec(1_000_000.0)), max: None }))),
            line(Kind::Bar(BarRule::Change(ChangeRule { back: 1, min_pct: Some(dec(-2.0)), max_pct: Some(dec(5.0)) }))),
            line(Kind::Bar(BarRule::Change(ChangeRule { back: 5, min_pct: Some(dec(1.0)), max_pct: None }))),
            line(Kind::Surge { field: BarField::Volume, n: 5, times: dec(1.5) }),
            line(Kind::Surge { field: BarField::TradedValue, n: 3, times: dec(1.2) }),
            line(Kind::Bar(BarRule::VolumePercent(VolumePercentRule { min_pct: dec(120.0) }))),
            line(Kind::Bar(BarRule::PriceCompare(PriceCompareRule { left: BarField::Close, right: BarField::Open, back: 0, test: PriceTest::Above }))),
            line(Kind::Bar(BarRule::PriceCompare(PriceCompareRule { left: BarField::Open, right: BarField::Close, back: 1, test: PriceTest::AboveBy(dec(0.5)) }))),
            line(Kind::Bar(BarRule::PriceCompare(PriceCompareRule { left: BarField::Close, right: BarField::High, back: 3, test: PriceTest::Above }))),
            line(Kind::Bar(BarRule::PriceCompare(PriceCompareRule { left: BarField::Low, right: BarField::Low, back: 12, test: PriceTest::BelowBy(dec(1.0)) }))),
            line(Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n: 1,
                streak: None,
                within: None,
                close_min_pct: None,
                close_max_pct: None,
            })),
            line(Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n: 4,
                streak: None,
                within: None,
                close_min_pct: None,
                close_max_pct: None,
            })),
            line(Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n: 12,
                streak: None,
                within: None,
                close_min_pct: None,
                close_max_pct: None,
            })),
            line(Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n: 4,
                streak: Some(2),
                within: Some(5),
                close_min_pct: Some(dec(-5.0)),
                close_max_pct: Some(dec(15.0)),
            })),
            line(Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Sma, 5, Side::Above).unwrap())),
            line(Kind::Indicator(Indicator::ma_position(PriceField::Low, MaMethod::Ema, 8, Side::Below).unwrap())),
            line(Kind::Indicator(Indicator::ma_alignment(MaMethod::Sma, &[3, 7, 15], MaOrder::Bullish).unwrap())),
            line(Kind::Indicator(Indicator::ma_alignment(MaMethod::Ema, &[4, 9], MaOrder::Bearish).unwrap())),
            line(Kind::Indicator(Indicator::ma_cross(MaMethod::Sma, Some(3), 8, Direction::Up).unwrap())),
            line(Kind::Indicator(Indicator::ma_cross(MaMethod::Ema, None, 6, Direction::Down).unwrap())),
            line(Kind::Indicator(Indicator::rsi(6, RsiTest::Range { min: crate::api::Bound(Some(45.0)), max: crate::api::Bound(None) }).unwrap())),
            line(Kind::Indicator(Indicator::rsi(6, RsiTest::Breakout { value: 50.0, direction: Direction::Up }).unwrap())),
            line(Kind::Indicator(Indicator::macd(4, 9, 3, MacdTest::SignalCross { direction: Direction::Up }).unwrap())),
            line(Kind::Indicator(Indicator::macd(4, 9, 3, MacdTest::ZeroBreakout { direction: Direction::Down }).unwrap())),
            line(Kind::Indicator(Indicator::macd(4, 9, 3, MacdTest::VsSignal { side: Side::Above }).unwrap())),
            line(Kind::Indicator(Indicator::stochastic(5, 3, 3, StochasticTest::Cross { direction: Direction::Up }).unwrap())),
            line(Kind::Indicator(Indicator::stochastic(5, 3, 3, StochasticTest::Range { min: crate::api::Bound(None), max: crate::api::Bound(Some(60.0)) }).unwrap())),
            line(Kind::Indicator(Indicator::bollinger(6, 1.5, BollingerTest::Outside { side: Side::Above }).unwrap())),
            line(Kind::Indicator(Indicator::bollinger(6, 1.5, BollingerTest::Cross { band: BollingerBand::Lower, direction: Direction::Up }).unwrap())),
            line(Kind::Indicator(Indicator::ichimoku(3, 6, 10, 5, IchimokuTest::Cloud { side: Side::Above }).unwrap())),
            line(Kind::Indicator(Indicator::ichimoku(3, 6, 10, 5, IchimokuTest::Cross { direction: Direction::Up }).unwrap())),
        ]
    }

    fn standing_tag(s: Standing) -> u8 {
        match s {
            Standing::ListedTooShort => 0,
            Standing::HistoryShort => 1,
            Standing::Judged => 2,
        }
    }

    const ALL_BAR_FIELDS: [BarField; 6] = [
        BarField::Open,
        BarField::High,
        BarField::Low,
        BarField::Close,
        BarField::Volume,
        BarField::TradedValue,
    ];

    struct OracleSeriesCache<'a> {
        edition: &'a Edition,
        calendars: &'a Calendars<'a>,
        judged: &'a [&'a Stock<'a>],
        as_of: KstDate,
        with_today_bars: bool,
        minute: Option<&'a MinuteContext>,
        series: std::collections::HashMap<ScreenPeriod, Vec<Option<Series>>>,
    }

    impl<'a> OracleSeriesCache<'a> {
        fn build(
            edition: &'a Edition,
            calendars: &'a Calendars<'a>,
            judged: &'a [&'a Stock<'a>],
            as_of_today: (KstDate, bool),
            minute: Option<&'a MinuteContext>,
            periods: &[ScreenPeriod],
        ) -> Self {
            let (as_of, with_today_bars) = as_of_today;
            let mut series = std::collections::HashMap::with_capacity(periods.len());
            for &period in periods {
                if let Some(cal_period) = CalendarPeriod::of(period) {
                    let today_cell = with_today_bars.then(|| calendars.of(cal_period).as_of());
                    let per_stock = judged
                        .iter()
                        .map(|stock| {
                            let mut s = Series::default();
                            fill_series(edition, cal_period, stock, &ALL_BAR_FIELDS, today_cell, &mut s).then_some(s)
                        })
                        .collect();
                    series.insert(period, per_stock);
                } else if let (Some(min_period), Some(ctx)) = (MinutePeriod::of(period), minute) {
                    let per_stock = judged
                        .iter()
                        .map(|stock| {
                            let mut s = Series::default();
                            fill_minute_series(edition, ctx, min_period, stock, &ALL_BAR_FIELDS, &mut s).then_some(s)
                        })
                        .collect();
                    series.insert(period, per_stock);
                }
            }
            Self { edition, calendars, judged, as_of, with_today_bars, minute, series }
        }
    }

    fn assert_same_matches(actual: Matches, expected: Matches, label: &str) {
        let actual_standings: Vec<u8> = actual.standings.into_iter().map(standing_tag).collect();
        let expected_standings: Vec<u8> = expected.standings.into_iter().map(standing_tag).collect();
        assert_eq!(actual_standings, expected_standings, "standings mismatch: {label}");
        assert_eq!(actual.hits, expected.hits, "hits mismatch: {label}");
    }

    impl OracleSeriesCache<'_> {
        fn assert_matches(&self, lines: &[Line], label: &str) {
            let actual = matched(self.edition, self.calendars, &BarRules::of_lines(lines), self.judged, self.as_of, self.with_today_bars, self.minute).unwrap();
            let expected = oracle_matched(self.edition, self.calendars, lines, self.judged, (self.as_of, self.with_today_bars), self.minute, Some(&self.series)).unwrap();
            assert_same_matches(actual, expected, label);
        }
    }

    fn assert_matches_oracle(
        edition: &Edition,
        calendars: &Calendars<'_>,
        lines: &[Line],
        judged: &[&Stock],
        as_of_today: (KstDate, bool),
        minute: Option<&MinuteContext>,
        label: &str,
    ) {
        let (as_of, with_today_bars) = as_of_today;
        let actual = matched(edition, calendars, &BarRules::of_lines(lines), judged, as_of, with_today_bars, minute).unwrap();
        let expected = oracle_matched(edition, calendars, lines, judged, as_of_today, minute, None).unwrap();
        assert_same_matches(actual, expected, label);
    }

    #[test]
    fn folded_engine_matches_full_series_oracle_across_periods_boundaries_and_snapshots() {
        let all_days = open_days(KstDate::new(2025, 11, 3).unwrap(), 180);
        let stored_day_pos = all_days.iter().position(|d| d.weekday() == Weekday::Wed && d.day() >= 15 && d.day() <= 22 && d.month() >= 4).unwrap();
        let stored_days = &all_days[..=stored_day_pos];
        let stored_day = *stored_days.last().unwrap();
        let same_week_day = all_days[stored_day_pos + 1];
        let next_week_same_month = all_days[stored_day_pos + 1..]
            .iter()
            .copied()
            .find(|d| d.month() == stored_day.month() && Period::Week.bucket(midnight(*d)) != Period::Week.bucket(midnight(stored_day)))
            .unwrap();
        let next_month_day = all_days[stored_day_pos + 1..]
            .iter()
            .copied()
            .find(|d| d.month() != stored_day.month())
            .unwrap();

        let (_dir, edition, base_closes) = build_market_edition(stored_days, 42);

        for (case_idx, (as_of, with_today_bars)) in [
            (stored_day, false),
            (same_week_day, true),
            (next_week_same_month, true),
            (next_month_day, true),
        ]
        .into_iter()
        .enumerate()
        {
            let extra_day = (as_of > stored_day).then_some(as_of);
            let calendars = Calendars::for_edition(&edition, extra_day);
            for snap in 0..3 {
                let mut rng = Rng::new(1000 + case_idx as u64 * 17 + snap as u64);
                let stocks: Vec<Stock<'_>> = edition
                    .stocks
                    .iter()
                    .enumerate()
                    .map(|(stored, s)| {
                        let today = if with_today_bars && rng.below(5) != 0 {
                            let mut c = base_closes[stored];
                            Some(make_bar(&mut rng, &mut c, true))
                        } else {
                            None
                        };
                        Stock {
                            stored,
                            code: s.code,
                            name: &s.name,
                            excludable_as: s.excludable_as,
                            listed_on: s.listed_on,
                            listed_shares: s.listed_shares,
                            complete: s.complete,
                            first_stored_day: if today.is_some() { Some(s.first_day.map_or(as_of, |f| f.min(as_of))) } else { s.first_day },
                            on_last_day: s.on_last_day,
                            refetch: s.refetch,
                            today,
                        }
                    })
                    .collect();
                let judged: Vec<&Stock<'_>> = stocks.iter().collect();
                let cal_periods = [ScreenPeriod::Day, ScreenPeriod::Week, ScreenPeriod::Month];
                let cache = OracleSeriesCache::build(&edition, &calendars, &judged, (as_of, with_today_bars), None, &cal_periods);

                for period in CalendarPeriod::ALL {
                    for recent in [1, 2, 5, 25] {
                        for (line_idx, line) in all_test_lines(period.screen_period(), recent).into_iter().enumerate() {
                            cache.assert_matches(
                                &[line],
                                &format!("case={case_idx} snap={snap} period={period:?} recent={recent} line={line_idx}"),
                            );
                        }
                    }
                }

                let combined = vec![
                    Line { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(3).unwrap(), kind: Kind::NewExtreme { extreme: Extreme::High, field: BarField::High, n: 10 } },
                    Line { period: ScreenPeriod::Week, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::Indicator(Indicator::rsi(6, RsiTest::Range { min: crate::api::Bound(Some(40.0)), max: crate::api::Bound(None) }).unwrap()) },
                    Line { period: ScreenPeriod::Month, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Ema, 3, Side::Above).unwrap()) },
                ];
                cache.assert_matches(&combined, &format!("combined case={case_idx} snap={snap}"));
            }
        }
    }

    #[test]
    fn folded_minute_engine_matches_full_series_oracle_across_modes_boundaries_and_cutoffs() {
        let all_days = open_days(KstDate::new(2026, 2, 2).unwrap(), 60);
        let stored_days = &all_days[..59];
        let prev = *stored_days.last().unwrap();
        let today = all_days[59];
        let (_dir, edition, _) = build_market_edition(stored_days, 77);
        let calendars = Calendars::for_edition(&edition, Some(today));

        let stocks: Vec<Stock<'_>> = edition
            .stocks
            .iter()
            .enumerate()
            .map(|(stored, s)| Stock {
                stored,
                code: s.code,
                name: &s.name,
                excludable_as: s.excludable_as,
                listed_on: s.listed_on,
                listed_shares: s.listed_shares,
                complete: s.complete,
                first_stored_day: s.first_day,
                on_last_day: s.on_last_day,
                refetch: s.refetch,
                today: None,
            })
            .collect();
        let judged: Vec<&Stock<'_>> = stocks.iter().collect();

        let test_periods = [MinutePeriod::M1, MinutePeriod::M5, MinutePeriod::M15];
        let closed_editions: Vec<(MinutePeriod, Arc<ClosedPeriodEdition>)> = test_periods
            .into_iter()
            .map(|period| {
                let mut rng = Rng::new(900 + period.index() as u64);
                let step_secs = i64::from(period.step()) * 60;
                let end_prev = KstTime::from_kst_civil(prev, TimeOfDay::hms(15, 30, 0).unwrap()).unix();
                let stock_bars = edition.stocks.iter().enumerate().filter_map(|(idx, s)| {
                    let count = match idx % 6 {
                        0 => 0,
                        1 => 3,
                        2 => 18,
                        _ => 45,
                    };
                    if count == 0 {
                        return None;
                    }
                    let base = end_prev - (count as i64) * step_secs;
                    let mut price = 15_000_u32 + (rng.below(40_000) as u32);
                    let mut bar_starts = Vec::with_capacity(count);
                    let mut open_won = Vec::with_capacity(count);
                    let mut high_won = Vec::with_capacity(count);
                    let mut low_won = Vec::with_capacity(count);
                    let mut close_won = Vec::with_capacity(count);
                    let mut volume = Vec::with_capacity(count);
                    let mut value_won = Vec::with_capacity(count);
                    for b in 0..count {
                        let o = price;
                        let delta = (rng.below(401) as i32) - 200;
                        let c = (i32::try_from(o).unwrap() + delta).max(1_000) as u32;
                        let h = o.max(c) + (rng.below(150) as u32);
                        let l = o.min(c).saturating_sub(rng.below(150) as u32).max(500);
                        let v = 200 + rng.below(50_000);
                        bar_starts.push(base + (b as i64) * step_secs);
                        open_won.push(o);
                        high_won.push(h);
                        low_won.push(l);
                        close_won.push(c);
                        volume.push(v);
                        value_won.push(v * u64::from(c));
                        price = c;
                    }
                    Some(ClosedStockBars { code: s.code, bar_starts, open_won, high_won, low_won, close_won, volume, value_won })
                });
                (period, Arc::new(ClosedPeriodEdition::from_stocks(period, Some(prev), stock_bars)))
            })
            .collect();

        let make_live = |max_minute: u16, tail_jitter: i32, rewrite_all: bool| {
            let book = MinuteBook::new();
            let entries: Vec<_> = edition
                .stocks
                .iter()
                .enumerate()
                .filter_map(|(idx, s)| {
                    if idx % 7 == 0 {
                        return None;
                    }
                    let mut rng = Rng::new(if rewrite_all { 50_000 + idx as u64 } else { 10_000 + idx as u64 });
                    let mut mins = BTreeMap::new();
                    let mut price = 20_000.0 + (rng.below(30_000) as f64);
                    for m in 540..=max_minute {
                        let skip = rng.below(5) == 0 && m < max_minute;
                        let delta = (rng.below(401) as f64) - 200.0;
                        let up = rng.below(100) as f64;
                        let down = rng.below(100) as f64;
                        let vol = 100 + (rng.below(40_000) as i64);
                        if skip {
                            continue;
                        }
                        let jitter = if m == max_minute { f64::from(tail_jitter) } else { 0.0 };
                        let o = price;
                        let c = (o + delta + jitter).max(1_000.0);
                        let h = o.max(c) + up;
                        let l = (o.min(c) - down).max(500.0);
                        mins.insert(
                            m,
                            MinuteBar {
                                symbol: s.code.as_str().to_owned(),
                                instrument: MinuteInstrument::Stock,
                                venue: Some(MinuteVenue::Krx),
                                minute: m,
                                open: o,
                                high: h,
                                low: l,
                                close: c,
                                volume: vol,
                                value: (c as i64) * vol,
                                trades: 5,
                                first_sec: u32::from(m) * 60,
                                last_sec: u32::from(m) * 60 + 40,
                            },
                        );
                        price = (o + delta).max(1_000.0);
                    }
                    Some((s.code, mins))
                })
                .collect();
            book.publish_krx_bars(today, entries);
            book.krx_snapshot()
        };

        let steps = [
            (545, TimeOfDay::hms(9, 5, 5).unwrap(), 0, false),
            (545, TimeOfDay::hms(9, 5, 5).unwrap(), 150, false),
            (546, TimeOfDay::hms(9, 6, 15).unwrap(), 0, false),
            (552, TimeOfDay::hms(9, 12, 5).unwrap(), -120, false),
            (560, TimeOfDay::hms(9, 20, 15).unwrap(), 80, false),
            (550, TimeOfDay::hms(9, 10, 15).unwrap(), 0, true),
        ];

        for (step_idx, &(max_min, tod, jitter, rewrite_all)) in steps.iter().enumerate() {
            let live = make_live(max_min, jitter, rewrite_all);
            let now = KstTime::from_kst_civil(today, tod);
            for mode in [MinuteBarMode::Confirmed, MinuteBarMode::Current] {
                let ctx = MinuteContext {
                    session: MinuteSession::Open,
                    mode,
                    now,
                    today,
                    live: live.clone(),
                    closed: closed_editions.clone(),
                    requires_quotes: false,
                    quote_live: None,
                    closed_quotes: Vec::new(),
                    basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
                };
                let cache = OracleSeriesCache::build(
                    &edition,
                    &calendars,
                    &judged,
                    (today, true),
                    Some(&ctx),
                    &[ScreenPeriod::Day, ScreenPeriod::M1, ScreenPeriod::M5, ScreenPeriod::M15],
                );
                for period in test_periods {
                    for recent in [1, 2, 5, 20] {
                        for (line_idx, line) in all_test_lines(period.screen_period(), recent).into_iter().enumerate() {
                            cache.assert_matches(
                                &[line],
                                &format!("step={step_idx} mode={mode:?} period={period:?} recent={recent} line={line_idx}"),
                            );
                        }
                    }
                }
                let day_first = vec![
                    Line { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(3).unwrap(), kind: Kind::NewExtreme { extreme: Extreme::High, field: BarField::High, n: 10 } },
                    Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::Indicator(Indicator::rsi(6, RsiTest::Range { min: crate::api::Bound(Some(40.0)), max: crate::api::Bound(None) }).unwrap()) },
                    Line { period: ScreenPeriod::M15, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::Surge { field: BarField::Volume, n: 5, times: Decimal::of(1.2).unwrap() } },
                ];
                let min_first = vec![day_first[1].clone(), day_first[0].clone(), day_first[2].clone()];
                cache.assert_matches(&day_first, &format!("day_first step={step_idx} mode={mode:?}"));
                cache.assert_matches(&min_first, &format!("min_first step={step_idx} mode={mode:?}"));
            }
        }
    }

    #[test]
    fn folded_minute_quote_wall_and_totals_match_full_series_oracle_and_edge_cases() {
        let all_days = open_days(KstDate::new(2026, 2, 2).unwrap(), 10);
        let stored_days = &all_days[..9];
        let prev = *stored_days.last().unwrap();
        let today = all_days[9];
        let (_dir, edition, _) = build_market_edition(stored_days, 123);
        let calendars = Calendars::for_edition(&edition, Some(today));

        let stocks: Vec<Stock<'_>> = edition
            .stocks
            .iter()
            .enumerate()
            .map(|(stored, s)| Stock {
                stored,
                code: s.code,
                name: &s.name,
                excludable_as: s.excludable_as,
                listed_on: s.listed_on,
                listed_shares: s.listed_shares,
                complete: s.complete,
                first_stored_day: s.first_day,
                on_last_day: s.on_last_day,
                refetch: s.refetch,
                today: None,
            })
            .collect();
        let judged: Vec<&Stock<'_>> = stocks.iter().collect();

        let prev_midnight = KstTime::from_kst_civil(prev, TimeOfDay::MIDNIGHT).unix();
        let closed_bars: Vec<ClosedStockBars> = edition
            .stocks
            .iter()
            .enumerate()
            .map(|(idx, s)| {
                let starts = vec![prev_midnight + 15 * 3600 + 10 * 60, prev_midnight + 15 * 3600 + 15 * 60];
                let base = 10_000_u32 + (idx as u32) * 100;
                ClosedStockBars {
                    code: s.code,
                    bar_starts: starts,
                    open_won: vec![base, base],
                    high_won: vec![base + 300, base + 400],
                    low_won: vec![base - 300, base - 200],
                    close_won: vec![base + 100, base + 200],
                    volume: vec![1_000, 1_000],
                    value_won: vec![u64::from(base + 100) * 1_000, u64::from(base + 200) * 1_000],
                }
            })
            .collect();
        let closed_ed = Arc::new(ClosedPeriodEdition::from_stocks(MinutePeriod::M5, Some(prev), closed_bars));

        let mut prev_quote_map = BTreeMap::new();
        for (idx, s) in edition.stocks.iter().enumerate() {
            let mut m = BTreeMap::new();
            let base = 10_000_u32 + (idx as u32) * 100;
            m.insert(
                15 * 60 + 10,
                QuoteCell {
                    ask_price_won: base + 250,
                    ask_qty: 20_000,
                    bid_price_won: base - 250,
                    bid_qty: 20_000,
                    tot_ask: 80_000,
                    tot_bid: 20_000,
                },
            );
            m.insert(
                15 * 60 + 15,
                QuoteCell {
                    ask_price_won: base + 350,
                    ask_qty: 20_000,
                    bid_price_won: base - 150,
                    bid_qty: 20_000,
                    tot_ask: 90_000,
                    tot_bid: 20_000,
                },
            );
            prev_quote_map.insert(s.code.as_str().to_owned(), m);
        }
        let qday = aggregate_quote_day(prev, ClosedMinutePeriod::M5, &prev_quote_map, 1_700_000_001);
        let qprovider = MemoryClosedProvider::default().with_quote_days(MinutePeriod::M5, vec![qday]);
        let closed_bundle = closed_ed
            .load_quote_columns(&qprovider, today, QuoteColumnNeeds { peaks: true, totals: true })
            .unwrap();

        let mk_bar = |sym: &str, m: u16, o: f64, h: f64, l: f64, c: f64| MinuteBar {
            symbol: sym.to_owned(),
            instrument: MinuteInstrument::Stock,
            venue: Some(MinuteVenue::Krx),
            minute: m,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: 500,
            value: (c as i64) * 500,
            trades: 5,
            first_sec: u32::from(m) * 60,
            last_sec: u32::from(m) * 60 + 40,
        };

        let mut bar_entries = Vec::new();
        let mut quote_entries = Vec::new();
        let mut current_overrides = Vec::new();
        for (idx, s) in edition.stocks.iter().enumerate() {
            let sym = s.code.as_str();
            let base = 10_000_u32 + (idx as u32) * 100;
            let mut bm = BTreeMap::new();
            let mut qm = BTreeMap::new();

            match idx % 5 {
                0 => {
                    bm.insert(9 * 60, mk_bar(sym, 9 * 60, f64::from(base), f64::from(base + 500), f64::from(base - 100), f64::from(base + 200)));
                    bm.insert(9 * 60 + 5, mk_bar(sym, 9 * 60 + 5, f64::from(base + 200), f64::from(base + 300), f64::from(base + 100), f64::from(base + 250)));
                    bm.insert(9 * 60 + 10, mk_bar(sym, 9 * 60 + 10, f64::from(base + 250), f64::from(base + 600), f64::from(base + 200), f64::from(base + 550)));
                    bm.insert(9 * 60 + 15, mk_bar(sym, 9 * 60 + 15, f64::from(base + 550), f64::from(base + 700), f64::from(base + 500), f64::from(base + 650)));
                    qm.insert(9 * 60, QuoteCell { ask_price_won: base + 400, ask_qty: 20_000, bid_price_won: base - 200, bid_qty: 20_000, tot_ask: 100_000, tot_bid: 30_000 });
                    qm.insert(9 * 60 + 5, QuoteCell { ask_price_won: 0, ask_qty: 0, bid_price_won: 0, bid_qty: 0, tot_ask: 50_000, tot_bid: 50_000 });
                    qm.insert(9 * 60 + 10, QuoteCell { ask_price_won: base + 550, ask_qty: 5_000, bid_price_won: base + 150, bid_qty: 20_000, tot_ask: 30_000, tot_bid: 90_000 });
                    current_overrides.push((
                        s.code,
                        CurrentQuoteCellEntry::new(
                            9 * 60 + 15,
                            9 * 3600 + 15 * 60 + 30,
                            QuoteCell {
                                ask_price_won: base + 600,
                                ask_qty: 30_000,
                                bid_price_won: base + 450,
                                bid_qty: 30_000,
                                tot_ask: 120_000,
                                tot_bid: 20_000,
                            },
                        ),
                    ));
                }
                1 => {
                    bm.insert(9 * 60, mk_bar(sym, 9 * 60, f64::from(base + 400), f64::from(base + 500), f64::from(base + 300), f64::from(base + 350)));
                    bm.insert(9 * 60 + 5, mk_bar(sym, 9 * 60 + 5, f64::from(base + 350), f64::from(base + 400), f64::from(base - 300), f64::from(base - 200)));
                    bm.insert(9 * 60 + 10, mk_bar(sym, 9 * 60 + 10, f64::from(base - 200), f64::from(base - 100), f64::from(base - 400), f64::from(base - 350)));
                    qm.insert(9 * 60, QuoteCell { ask_price_won: base + 400, ask_qty: 30_000, bid_price_won: base - 200, bid_qty: 30_000, tot_ask: 0, tot_bid: 100_000 });
                    qm.insert(9 * 60 + 5, QuoteCell { ask_price_won: base + 500, ask_qty: 30_000, bid_price_won: base - 250, bid_qty: 30_000, tot_ask: 0, tot_bid: 0 });
                    qm.insert(9 * 60 + 10, QuoteCell { ask_price_won: base + 100, ask_qty: 30_000, bid_price_won: base - 350, bid_qty: 30_000, tot_ask: 80_000, tot_bid: 20_000 });
                }
                2 => {
                    bm.insert(9 * 60, mk_bar(sym, 9 * 60, f64::from(base), f64::from(base + 100), f64::from(base - 100), f64::from(base)));
                    bm.insert(15 * 60 + 30, mk_bar(sym, 15 * 60 + 30, f64::from(base), f64::from(base + 500), f64::from(base - 500), f64::from(base + 100)));
                    qm.insert(9 * 60, QuoteCell::EMPTY);
                }
                3 => {
                    bm.insert(9 * 60, mk_bar(sym, 9 * 60, f64::from(base), f64::from(base + 200), f64::from(base - 200), f64::from(base + 50)));
                    bm.insert(9 * 60 + 5, mk_bar(sym, 9 * 60 + 5, f64::from(base + 50), f64::from(base + 250), f64::from(base - 100), f64::from(base + 100)));
                    qm.insert(9 * 60, QuoteCell { ask_price_won: base + 150, ask_qty: 500, bid_price_won: base - 150, bid_qty: 500, tot_ask: 10_000, tot_bid: 12_000 });
                    qm.insert(9 * 60 + 5, QuoteCell { ask_price_won: base + 200, ask_qty: 20_000, bid_price_won: base - 150, bid_qty: 20_000, tot_ask: 30_000, tot_bid: 10_000 });
                }
                _ => {
                    bm.insert(9 * 60, mk_bar(sym, 9 * 60, f64::from(base), f64::from(base + 100), f64::from(base - 100), f64::from(base)));
                    qm.insert(9 * 60, QuoteCell { ask_price_won: base + 300, ask_qty: 30_000, bid_price_won: base - 300, bid_qty: 30_000, tot_ask: 10_000, tot_bid: 50_000 });
                }
            }
            bar_entries.push((s.code, bm));
            quote_entries.push((s.code, qm));
        }

        let bar_book = MinuteBook::new();
        bar_book.publish_krx_bars(today, bar_entries);
        let live_bars = bar_book.krx_snapshot();

        let quote_book = QuoteCellBook::new();
        quote_book.publish_cells_with_current(today, Some(9 * 60 + 15), quote_entries, current_overrides);
        let live_quotes = quote_book.snapshot();

        let quote_lines = vec![
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteWall { side: QuoteWallSide::Ask, basis: QuoteWallBasis::Same, test: QuoteWallTest::FreshReach, min_wall_won: Some(100_000_000) } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteWall { side: QuoteWallSide::Ask, basis: QuoteWallBasis::Same, test: QuoteWallTest::Reach, min_wall_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteWall { side: QuoteWallSide::Ask, basis: QuoteWallBasis::Previous, test: QuoteWallTest::Break, min_wall_won: Some(100_000_000) } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::QuoteWall { side: QuoteWallSide::Bid, basis: QuoteWallBasis::Same, test: QuoteWallTest::FreshReach, min_wall_won: Some(100_000_000) } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(3).unwrap(), kind: Kind::QuoteWall { side: QuoteWallSide::Bid, basis: QuoteWallBasis::Previous, test: QuoteWallTest::Reach, min_wall_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteTotals { mode: QuoteTotalsMode::BuyDominant, min_ratio: None, min_total_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteTotals { mode: QuoteTotalsMode::BuyDominant, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: Some(1_000_000_000) } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteTotals { mode: QuoteTotalsMode::SellDominant, min_ratio: Some(Decimal::of(2.0).unwrap()), min_total_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteTotals { mode: QuoteTotalsMode::ToBuy, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::QuoteTotals { mode: QuoteTotalsMode::ToSell, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: None } },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Range { min: Decimal::of(2.0), max: None }, min_total_won: None, streak: None }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Range { min: None, max: Decimal::of(0.5) }, min_total_won: Some(500_000_000), streak: None }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up }, min_total_won: None, streak: None }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Breakout { value: Decimal::of(1.0).unwrap(), direction: Direction::Down }, min_total_won: Some(500_000_000), streak: None }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Range { min: Decimal::of(0.3), max: None }, min_total_won: None, streak: NonZeroU32::new(3) }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Down }, min_total_won: None, streak: NonZeroU32::new(2) }) },
            Line { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::QuoteRatio(QuoteRatioSpec { rule: QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up }, min_total_won: Some(500_000_000), streak: NonZeroU32::new(1) }) },
        ];

        for (step_idx, tod) in [
            TimeOfDay::hms(9, 5, 15).unwrap(),
            TimeOfDay::hms(9, 10, 15).unwrap(),
            TimeOfDay::hms(9, 15, 15).unwrap(),
            TimeOfDay::hms(15, 35, 0).unwrap(),
        ]
        .into_iter()
        .enumerate()
        {
            let now = KstTime::from_kst_civil(today, tod);
            for mode in [MinuteBarMode::Confirmed, MinuteBarMode::Current] {
                let ctx = MinuteContext {
                    session: MinuteSession::Open,
                    mode,
                    now,
                    today,
                    live: live_bars.clone(),
                    closed: vec![(MinutePeriod::M5, closed_ed.clone())],
                    requires_quotes: true,
                    quote_live: Some(live_quotes.clone()),
                    closed_quotes: vec![(MinutePeriod::M5, closed_bundle.clone())],
                    basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
                };
                for (line_idx, line) in quote_lines.iter().enumerate() {
                    assert_matches_oracle(
                        &edition,
                        &calendars,
                        std::slice::from_ref(line),
                        &judged,
                        (today, true),
                        Some(&ctx),
                        &format!("quote step={step_idx} mode={mode:?} line={line_idx}"),
                    );
                }
            }
        }

        let ctx_first_bar = MinuteContext {
            session: MinuteSession::Open,
            mode: MinuteBarMode::Confirmed,
            now: KstTime::from_kst_civil(today, TimeOfDay::hms(9, 5, 15).unwrap()),
            today,
            live: live_bars.clone(),
            closed: vec![(MinutePeriod::M5, closed_ed.clone())],
            requires_quotes: true,
            quote_live: Some(live_quotes.clone()),
            closed_quotes: vec![(MinutePeriod::M5, closed_bundle.clone())],
            basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
        };
        let to_buy = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteTotals { mode: QuoteTotalsMode::ToBuy, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: None },
        };
        let same_day_only = matched(&edition, &calendars, &BarRules::of_lines(&[to_buy]), &judged, today, true, Some(&ctx_first_bar)).unwrap();
        assert!(same_day_only.hits.is_empty(), "전일 매도 우위에서 당일 첫 봉 매수 우위로 바뀌어도 당일 전환으로 치지 않는다");

        let upper_limit_buy = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteTotals { mode: QuoteTotalsMode::BuyDominant, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: None },
        };
        let upper_res = matched(&edition, &calendars, &BarRules::of_lines(&[upper_limit_buy]), &judged, today, true, Some(&ctx_first_bar)).unwrap();
        assert!(upper_res.hits.iter().any(|(idx, _, _)| idx % 5 == 1), "tot_ask=0이고 tot_bid>0인 상한가 봉도 배수 필터를 통과한다");

        let wall_same = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteWall { side: QuoteWallSide::Ask, basis: QuoteWallBasis::Same, test: QuoteWallTest::FreshReach, min_wall_won: Some(100_000_000) },
        };
        let wall_res = matched(&edition, &calendars, &BarRules::of_lines(&[wall_same]), &judged, today, true, Some(&ctx_first_bar)).unwrap();
        assert!(!matches!(wall_res.standings[2], Standing::HistoryShort), "피크 없는 봉(P=0)은 HistoryShort가 아니라 거짓이다");

        let ctx_915 = MinuteContext {
            session: MinuteSession::Open,
            mode: MinuteBarMode::Confirmed,
            now: KstTime::from_kst_civil(today, TimeOfDay::hms(9, 15, 15).unwrap()),
            today,
            live: live_bars,
            closed: vec![(MinutePeriod::M5, closed_ed)],
            requires_quotes: true,
            quote_live: Some(live_quotes),
            closed_quotes: vec![(MinutePeriod::M5, closed_bundle)],
            basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
        };
        let flip_skip = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteTotals { mode: QuoteTotalsMode::ToBuy, min_ratio: Some(Decimal::of(1.5).unwrap()), min_total_won: None },
        };
        let flip_res = matched(&edition, &calendars, &BarRules::of_lines(&[flip_skip]), &judged, today, true, Some(&ctx_915)).unwrap();
        assert!(flip_res.hits.iter().any(|(idx, _, _)| idx % 5 == 0), "중간 동률 중립 봉을 건너뛰어 09:00 매도 우위 -> 09:10 매수 우위 전환을 인정한다");
    }
}
