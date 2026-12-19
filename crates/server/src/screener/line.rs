#[cfg(test)]
use std::collections::VecDeque;

use super::exact::{Decimal, Exact};
use super::indicator::Indicator;
use super::period::is_minute;
use crate::api::{BarField, Extreme, QuoteTotalsMode, QuoteWallBasis, QuoteWallSide, QuoteWallTest, RecentBars, ScreenPeriod};
#[cfg(test)]
use crate::shared_data::QuoteCell;

pub(super) type Cell = i64;

const CENTI_EXPONENT: i32 = -2;
const MILLION_EXPONENT: i32 = 6;
const KST_OFFSET_SECS: i64 = 9 * 3600;
const DAY_SECS: i64 = 86_400;

pub(super) fn kst_day_index(unix_sec: i64) -> i64 {
    (unix_sec + KST_OFFSET_SECS).div_euclid(DAY_SECS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TotalsSide {
    Bid,
    Ask,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TotalsState {
    Bid,
    Ask,
    Neutral,
}

impl TotalsState {
    pub(super) const fn side(self) -> Option<TotalsSide> {
        match self {
            TotalsState::Bid => Some(TotalsSide::Bid),
            TotalsState::Ask => Some(TotalsSide::Ask),
            TotalsState::Neutral => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct QuoteTotalsState {
    last_day: Option<i64>,
    last_decidable: Option<TotalsSide>,
}

impl QuoteTotalsState {
    pub(super) fn step(&mut self, day: i64, state: TotalsState, mode: QuoteTotalsMode) -> bool {
        if self.last_day != Some(day) {
            self.last_day = Some(day);
            self.last_decidable = None;
        }
        let hit = match (mode, state) {
            (QuoteTotalsMode::BuyDominant, TotalsState::Bid) => true,
            (QuoteTotalsMode::SellDominant, TotalsState::Ask) => true,
            (QuoteTotalsMode::ToBuy, TotalsState::Bid) => self.last_decidable == Some(TotalsSide::Ask),
            (QuoteTotalsMode::ToSell, TotalsState::Ask) => self.last_decidable == Some(TotalsSide::Bid),
            _ => false,
        };
        if let Some(side) = state.side() {
            self.last_decidable = Some(side);
        }
        hit
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct QuoteWallBar {
    pub(super) open_won: u32,
    pub(super) high_won: u32,
    pub(super) low_won: u32,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct QuoteWallPeak {
    pub(super) price_won: u32,
    pub(super) qty: u32,
}

pub(super) fn quote_wall_matches(
    side: QuoteWallSide,
    test: QuoteWallTest,
    min_wall_won: Option<u64>,
    bar: QuoteWallBar,
    peak: QuoteWallPeak,
) -> bool {
    if peak.price_won == 0 || peak.qty == 0 {
        return false;
    }
    if let Some(min_won) = min_wall_won
        && u64::from(peak.price_won) * u64::from(peak.qty) < min_won
    {
        return false;
    }
    match (side, test) {
        (QuoteWallSide::Ask, QuoteWallTest::FreshReach) => bar.open_won < peak.price_won && bar.high_won >= peak.price_won,
        (QuoteWallSide::Ask, QuoteWallTest::Reach) => bar.high_won >= peak.price_won,
        (QuoteWallSide::Ask, QuoteWallTest::Break) => bar.high_won > peak.price_won,
        (QuoteWallSide::Bid, QuoteWallTest::FreshReach) => bar.open_won > peak.price_won && bar.low_won <= peak.price_won,
        (QuoteWallSide::Bid, QuoteWallTest::Reach) => bar.low_won <= peak.price_won,
        (QuoteWallSide::Bid, QuoteWallTest::Break) => bar.low_won < peak.price_won,
    }
}

pub(super) fn totals_state(
    tot_ask: u32,
    tot_bid: u32,
    close_won: u32,
    min_ratio: Option<Decimal>,
    min_total_won: Option<u64>,
) -> TotalsState {
    if tot_ask == 0 && tot_bid == 0 {
        return TotalsState::Neutral;
    }
    if let Some(min_won) = min_total_won {
        let approx_won = (u128::from(tot_ask) + u128::from(tot_bid)) * u128::from(close_won);
        if approx_won < u128::from(min_won) {
            return TotalsState::Neutral;
        }
    }
    if tot_bid > tot_ask {
        let enough = min_ratio.is_none_or(|ratio| Exact::new(false, u128::from(tot_bid), 0) >= ratio.times(u128::from(tot_ask)));
        if enough { TotalsState::Bid } else { TotalsState::Neutral }
    } else if tot_ask > tot_bid {
        let enough = min_ratio.is_none_or(|ratio| Exact::new(false, u128::from(tot_ask), 0) >= ratio.times(u128::from(tot_bid)));
        if enough { TotalsState::Ask } else { TotalsState::Neutral }
    } else {
        TotalsState::Neutral
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PivotBreakoutOptions {
    pub(super) n: u32,
    pub(super) streak: Option<u32>,
    pub(super) within: Option<u32>,
    pub(super) close_min_pct: Option<Decimal>,
    pub(super) close_max_pct: Option<Decimal>,
}

impl PivotBreakoutOptions {
    pub(super) const fn has_options(&self) -> bool {
        self.streak.is_some()
            || self.within.is_some()
            || self.close_min_pct.is_some()
            || self.close_max_pct.is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PivotPoint {
    pub(super) idx: usize,
    pub(super) high: u128,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct PivotBreakoutState {
    pub(super) pivot: Option<PivotPoint>,
    pub(super) pending_pivot: Option<PivotPoint>,
    pub(super) run_len: u32,
    pub(super) run_first_idx: Option<usize>,
}

impl PivotBreakoutState {
    pub(super) fn preview_matches(
        &self,
        options: &PivotBreakoutOptions,
        bar_idx: usize,
        high: u128,
        close: u128,
    ) -> bool {
        let Some(pivot) = self.pivot else {
            return false;
        };
        if high <= pivot.high {
            return false;
        }
        let next_run_len = self.run_len.saturating_add(1);
        let next_first_idx = self.run_first_idx.unwrap_or(bar_idx);
        let streak_ok = next_run_len >= options.streak.unwrap_or(1);
        let within_ok = options.within.is_none_or(|w| next_first_idx.saturating_sub(pivot.idx) <= w as usize);
        let close_ok = (options.close_min_pct.is_none() && options.close_max_pct.is_none())
            || (pivot.high > 0
                && within(
                    Exact::new(close < pivot.high, close.abs_diff(pivot.high) * 100, 0),
                    options.close_min_pct,
                    options.close_max_pct,
                    pivot.high,
                ));
        streak_ok && within_ok && close_ok
    }

    pub(super) fn step(
        &mut self,
        options: &PivotBreakoutOptions,
        bar_idx: usize,
        high: u128,
        close: u128,
        is_new_volume_high: bool,
    ) -> bool {
        let breaking_out = self.pivot.is_some_and(|p| high > p.high);
        let hit = if breaking_out {
            self.preview_matches(options, bar_idx, high, close)
        } else {
            false
        };
        let required_streak = options.streak.unwrap_or(1);
        if breaking_out {
            let next_run_len = self.run_len.saturating_add(1);
            let next_first_idx = self.run_first_idx.unwrap_or(bar_idx);
            if options.has_options() && next_run_len < required_streak {
                self.run_len = next_run_len;
                self.run_first_idx = Some(next_first_idx);
                if is_new_volume_high {
                    self.pending_pivot = Some(PivotPoint { idx: bar_idx, high });
                }
            } else if is_new_volume_high {
                self.pivot = Some(PivotPoint { idx: bar_idx, high });
                self.pending_pivot = None;
                self.run_len = 0;
                self.run_first_idx = None;
            } else if let Some(pending) = self.pending_pivot.take() {
                self.pivot = Some(pending);
                self.run_len = 0;
                self.run_first_idx = None;
            } else {
                self.run_len = next_run_len;
                self.run_first_idx = Some(next_first_idx);
            }
        } else {
            self.run_len = 0;
            self.run_first_idx = None;
            if is_new_volume_high {
                self.pivot = Some(PivotPoint { idx: bar_idx, high });
                self.pending_pivot = None;
            } else if let Some(pending) = self.pending_pivot.take() {
                self.pivot = Some(pending);
            }
        }
        hit
    }
}

#[derive(Debug, Clone)]
pub(super) enum Kind {
    NewExtreme { extreme: Extreme, field: BarField, n: u32 },
    ValueRange { field: BarField, min: Option<Decimal>, max: Option<Decimal> },
    Change { back: u32, min_pct: Option<Decimal>, max_pct: Option<Decimal> },
    NearExtreme { extreme: Extreme, n: u32, within_pct: Decimal },
    Surge { field: BarField, n: u32, times: Decimal },
    VolumePercent { min_pct: Decimal },
    VolumePivotBreakout(PivotBreakoutOptions),
    Indicator(Indicator),
    QuoteWall {
        side: QuoteWallSide,
        basis: QuoteWallBasis,
        test: QuoteWallTest,
        min_wall_won: Option<u64>,
    },
    QuoteTotals {
        mode: QuoteTotalsMode,
        min_ratio: Option<Decimal>,
        min_total_won: Option<u64>,
    },
}

impl Kind {
    fn needed_bars(&self) -> i64 {
        match *self {
            Kind::NewExtreme { n, .. } | Kind::NearExtreme { n, .. } => i64::from(n),
            Kind::ValueRange { .. } => 1,
            Kind::Change { back, .. } => i64::from(back) + 1,
            Kind::Surge { n, .. } => i64::from(n) + 1,
            Kind::VolumePercent { .. } => 2,
            Kind::VolumePivotBreakout(options) => i64::from(options.n) + i64::from(options.streak.unwrap_or(1)),
            Kind::Indicator(ref indicator) => indicator.needed_bars(),
            Kind::QuoteWall { basis, .. } => match basis {
                QuoteWallBasis::Same => 1,
                QuoteWallBasis::Previous => 2,
            },
            Kind::QuoteTotals { mode, .. } => match mode {
                QuoteTotalsMode::BuyDominant | QuoteTotalsMode::SellDominant => 1,
                QuoteTotalsMode::ToBuy | QuoteTotalsMode::ToSell => 2,
            },
        }
    }

    #[cfg(test)]
    pub(super) fn columns(&self) -> Vec<BarField> {
        match *self {
            Kind::NewExtreme { field, .. } | Kind::ValueRange { field, .. } | Kind::Surge { field, .. } => vec![field],
            Kind::Change { .. } => vec![BarField::Close],
            Kind::NearExtreme { extreme, .. } => vec![extreme_field(extreme), BarField::Close],
            Kind::VolumePercent { .. } => vec![BarField::Volume],
            Kind::VolumePivotBreakout(_) => vec![BarField::Volume, BarField::High, BarField::Close],
            Kind::Indicator(ref indicator) => indicator.columns(),
            Kind::QuoteWall { .. } => vec![BarField::Open, BarField::High, BarField::Low],
            Kind::QuoteTotals { .. } => vec![BarField::Close],
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct Line {
    pub(super) period: ScreenPeriod,
    pub(super) recent_bars: RecentBars,
    pub(super) kind: Kind,
}

impl Line {
    pub(super) fn needed_bars(&self) -> i64 {
        self.kind.needed_bars()
    }

    #[cfg(test)]
    pub(super) fn last_candidate(&self, series: &Series) -> Option<Cell> {
        let end = series.len();
        let recent = series.len().saturating_sub(usize::try_from(u64::from(self.recent_bars)).unwrap_or(usize::MAX));
        let cells = &series.cells[..end];
        let full_window = |i: usize, n: u32| i + 1 >= n as usize;
        let last = match self.kind {
            Kind::NewExtreme { extreme, field, n } => {
                let values = &series.column(field)[..end];
                let best = window_extremes(values, n as usize, recent, extreme);
                (recent..cells.len()).zip(best).filter(|&(i, best)| values[i] == best && full_window(i, n)).map(|(i, _)| i).next_back()
            }
            Kind::ValueRange { field, min, max } => {
                let values = &series.column(field)[..end];
                (recent..cells.len()).rev().find(|&i| within(Exact::new(false, values[i], stored_exponent(self.period, field)), min, max, 1))
            }
            Kind::Change { back, min_pct, max_pct } => {
                let close = &series.column(BarField::Close)[..end];
                let back = back as usize;
                (recent.max(back)..cells.len()).rev().find(|&i| {
                    let (from, to) = (close[i - back], close[i]);
                    within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from)
                })
            }
            Kind::NearExtreme { extreme, n, within_pct } => {
                let close = &series.column(BarField::Close)[..end];
                let best = window_extremes(&series.column(extreme_field(extreme))[..end], n as usize, recent, extreme);
                (recent..cells.len()).zip(best).filter(|&(i, best)| near(extreme, close[i], best, within_pct) && full_window(i, n)).map(|(i, _)| i).next_back()
            }
            Kind::Surge { field, n, times } => last_surge(&series.column(field)[..end], n as usize, recent, times),
            Kind::VolumePercent { min_pct } => {
                let volume = &series.column(BarField::Volume)[..end];
                (recent.max(1)..cells.len()).rev().find(|&i| {
                    let prev = volume[i - 1];
                    prev > 0 && Exact::new(false, volume[i], 2) >= min_pct.times(prev)
                })
            }
            Kind::VolumePivotBreakout(options) => {
                let volume = &series.column(BarField::Volume)[..end];
                let high = &series.column(BarField::High)[..end];
                let close = &series.column(BarField::Close)[..end];
                let mut state = PivotBreakoutState::default();
                let mut last = None;
                for i in 0..cells.len() {
                    let is_new_vol_high = full_window(i, options.n)
                        && volume[i + 1 - options.n as usize..i].iter().all(|&earlier| earlier <= volume[i]);
                    if state.step(&options, i, high[i], close[i], is_new_vol_high) && i >= recent {
                        last = Some(i);
                    }
                }
                last
            }
            Kind::Indicator(ref indicator) => indicator.last_candidate(series, recent, end),
            Kind::QuoteWall { side, basis, test, min_wall_won } => {
                let open = &series.column(BarField::Open)[..end];
                let high = &series.column(BarField::High)[..end];
                let low = &series.column(BarField::Low)[..end];
                let start = match basis {
                    QuoteWallBasis::Same => recent,
                    QuoteWallBasis::Previous => recent.max(1),
                };
                (start..cells.len()).rev().find(|&i| {
                    let peak_idx = match basis {
                        QuoteWallBasis::Same => i,
                        QuoteWallBasis::Previous => i - 1,
                    };
                    let quote = series.quote_cell_at(peak_idx);
                    let (peak_price_won, peak_qty) = match side {
                        QuoteWallSide::Ask => (quote.ask_price_won, quote.ask_qty),
                        QuoteWallSide::Bid => (quote.bid_price_won, quote.bid_qty),
                    };
                    quote_wall_matches(
                        side,
                        test,
                        min_wall_won,
                        QuoteWallBar {
                            open_won: (open[i] / 100) as u32,
                            high_won: (high[i] / 100) as u32,
                            low_won: (low[i] / 100) as u32,
                        },
                        QuoteWallPeak { price_won: peak_price_won, qty: peak_qty },
                    )
                })
            }
            Kind::QuoteTotals { mode, min_ratio, min_total_won } => {
                let close = &series.column(BarField::Close)[..end];
                let mut state = QuoteTotalsState::default();
                let mut hit = None;
                for i in 0..cells.len() {
                    let quote = series.quote_cell_at(i);
                    let bar_state = totals_state(quote.tot_ask, quote.tot_bid, (close[i] / 100) as u32, min_ratio, min_total_won);
                    let matched = state.step(kst_day_index(cells[i]), bar_state, mode);
                    if i >= recent && matched {
                        hit = Some(i);
                    }
                }
                hit
            }
        };
        last.map(|i| cells[i])
    }
}

#[cfg(test)]
#[derive(Debug, Default)]
pub(super) struct Series {
    cells: Vec<Cell>,
    columns: [Vec<u128>; 6],
    quote_cells: Vec<QuoteCell>,
    traded_in_won: bool,
}

#[cfg(test)]
impl Series {
    pub(super) fn clear(&mut self) {
        self.cells.clear();
        self.columns.iter_mut().for_each(Vec::clear);
        self.quote_cells.clear();
        self.traded_in_won = false;
    }

    pub(super) fn push_quote_cell(&mut self, cell: QuoteCell) {
        self.quote_cells.push(cell);
    }

    pub(super) fn quote_cell_at(&self, index: usize) -> QuoteCell {
        self.quote_cells.get(index).copied().unwrap_or(QuoteCell::EMPTY)
    }

    pub(super) fn set_traded_in_won(&mut self, in_won: bool) {
        self.traded_in_won = in_won;
    }

    pub(super) fn len(&self) -> usize {
        self.cells.len()
    }

    pub(super) fn cells_from(&self, from: usize) -> &[Cell] {
        &self.cells[from..]
    }

    pub(super) fn natural_at(&self, field: BarField, bar: usize) -> f64 {
        natural_value(field, self.column(field)[bar], self.traded_in_won)
    }

    pub(super) fn natural_range(&self, field: BarField, from: usize, end: usize) -> Vec<f64> {
        self.column(field)[from..end].iter().map(|&stored| natural_value(field, stored, self.traded_in_won)).collect()
    }

    pub(super) fn extend_cells(&mut self, cells: impl Iterator<Item = Cell>) {
        self.cells.extend(cells);
    }

    pub(super) fn last_cell(&self) -> Option<Cell> {
        self.cells.last().copied()
    }

    pub(super) fn column_mut(&mut self, field: BarField) -> &mut Vec<u128> {
        &mut self.columns[field as usize]
    }

    fn column(&self, field: BarField) -> &[u128] {
        &self.columns[field as usize]
    }
}

pub(super) fn extreme_field(extreme: Extreme) -> BarField {
    match extreme {
        Extreme::High => BarField::High,
        Extreme::Low => BarField::Low,
    }
}

#[cfg(test)]
fn window_extremes(values: &[u128], n: usize, recent: usize, extreme: Extreme) -> Vec<u128> {
    if recent >= values.len() {
        return Vec::new();
    }
    let outlasts = |older: u128, newer: u128| match extreme {
        Extreme::High => older > newer,
        Extreme::Low => older < newer,
    };
    let mut window: VecDeque<usize> = VecDeque::new();
    let mut best = Vec::with_capacity(values.len() - recent);
    for i in recent.saturating_sub(n - 1)..values.len() {
        while window.back().is_some_and(|&j| !outlasts(values[j], values[i])) {
            window.pop_back();
        }
        window.push_back(i);
        while window.front().is_some_and(|&j| i - j >= n) {
            window.pop_front();
        }
        if i >= recent {
            best.push(values[window[0]]);
        }
    }
    best
}

#[cfg(test)]
fn last_surge(values: &[u128], n: usize, recent: usize, times: Decimal) -> Option<usize> {
    let first = recent.max(n);
    if first >= values.len() {
        return None;
    }
    let mut before: u128 = values[first - n..first].iter().sum();
    let mut last = None;
    for i in first..values.len() {
        if i > first {
            before = before + values[i - 1] - values[i - 1 - n];
        }
        if values[i] > 0 && Exact::new(false, values[i] * n as u128, 0) >= times.times(before) {
            last = Some(i);
        }
    }
    last
}

pub(super) fn natural_value(field: BarField, stored: u128, traded_in_won: bool) -> f64 {
    match field {
        BarField::Open | BarField::High | BarField::Low | BarField::Close => stored as f64 / 100.0,
        BarField::Volume => stored as f64,
        BarField::TradedValue => if traded_in_won { stored as f64 } else { stored as f64 * 1e6 },
    }
}

pub(super) fn stored_exponent(period: ScreenPeriod, field: BarField) -> i32 {
    match field {
        BarField::Open | BarField::High | BarField::Low | BarField::Close => CENTI_EXPONENT,
        BarField::Volume => 0,
        BarField::TradedValue => if is_minute(period) { 0 } else { MILLION_EXPONENT },
    }
}

pub(super) fn near(extreme: Extreme, close: u128, extreme_value: u128, within_pct: Decimal) -> bool {
    let gap = match extreme {
        Extreme::High => extreme_value.saturating_sub(close),
        Extreme::Low => close.saturating_sub(extreme_value),
    };
    Exact::new(false, gap * 100, 0) <= within_pct.times(extreme_value)
}

pub(super) fn within(value: Exact, min: Option<Decimal>, max: Option<Decimal>, per: u128) -> bool {
    min.is_none_or(|lo| value >= lo.times(per)) && max.is_none_or(|hi| value <= hi.times(per))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn series(prices: &[u128]) -> Series {
        let mut series = Series::default();
        series.extend_cells((0..prices.len() as i64).map(|i| i * 10));
        for field in [BarField::Open, BarField::High, BarField::Low, BarField::Close] {
            series.column_mut(field).extend(prices.iter().map(|p| p * 100));
        }
        series.column_mut(BarField::Volume).extend(prices);
        series
    }

    #[test]
    fn zero_and_one_follow_new_bars_but_same_bar_updates_keep_positions() {
        let line = Line { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(2).unwrap(), kind: Kind::ValueRange { field: BarField::Close, min: Decimal::of(9.0), max: Decimal::of(9.0) } };
        let mut prices: Vec<u128> = (1..=10).collect();
        assert_eq!(line.last_candidate(&series(&prices)), Some(80));
        prices[9] = 99;
        assert_eq!(line.last_candidate(&series(&prices)), Some(80));
        prices.push(100);
        assert_eq!(line.last_candidate(&series(&prices)), None);
        let moved = Line { recent_bars: RecentBars::try_from(3).unwrap(), ..line };
        assert_eq!(moved.last_candidate(&series(&prices)), Some(80));
    }

    fn volume_series(volumes: &[u128]) -> Series {
        let mut series = Series::default();
        series.extend_cells((0..volumes.len() as i64).map(|i| i * 10));
        series.column_mut(BarField::Volume).extend(volumes);
        series
    }

    fn volume_percent_line(recent_bars: u64, min_pct: f64) -> Line {
        Line { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(recent_bars).unwrap(), kind: Kind::VolumePercent { min_pct: Decimal::of(min_pct).unwrap() } }
    }

    #[test]
    fn volume_percent_checks_exact_ratio_and_fractional_boundaries() {
        assert_eq!(volume_percent_line(1, 200.0).last_candidate(&volume_series(&[50, 100])), Some(10));
        assert_eq!(volume_percent_line(1, 200.0).last_candidate(&volume_series(&[50, 99])), None);
        assert_eq!(volume_percent_line(1, 110.0).last_candidate(&volume_series(&[50, 55])), Some(10));
        assert_eq!(volume_percent_line(1, 110.0f64.next_up()).last_candidate(&volume_series(&[50, 55])), None);
        assert_eq!(volume_percent_line(1, 110.0f64.next_down()).last_candidate(&volume_series(&[50, 55])), Some(10));
    }

    #[test]
    fn volume_percent_rejects_zero_volumes_and_single_bar_series() {
        assert_eq!(volume_percent_line(1, 1.0).last_candidate(&volume_series(&[0, 100])), None);
        assert_eq!(volume_percent_line(1, 1.0).last_candidate(&volume_series(&[50, 0])), None);
        assert_eq!(volume_percent_line(1, 1.0).last_candidate(&volume_series(&[0, 0])), None);
        assert_eq!(volume_percent_line(1, 100.0).last_candidate(&volume_series(&[100])), None);
        assert_eq!(volume_percent_line(5, 100.0).last_candidate(&volume_series(&[100])), None);
    }

    #[test]
    fn volume_percent_finds_latest_match_within_recent_bars_only() {
        let data = volume_series(&[100, 300, 100, 200, 100, 150]);
        assert_eq!(volume_percent_line(1, 200.0).last_candidate(&data), None);
        assert_eq!(volume_percent_line(2, 200.0).last_candidate(&data), None);
        assert_eq!(volume_percent_line(3, 200.0).last_candidate(&data), Some(30));
        assert_eq!(volume_percent_line(6, 200.0).last_candidate(&data), Some(30));
        let earlier_only = volume_series(&[100, 300, 100, 100, 100]);
        assert_eq!(volume_percent_line(3, 200.0).last_candidate(&earlier_only), None);
        assert_eq!(volume_percent_line(4, 200.0).last_candidate(&earlier_only), Some(10));
    }

    fn pivot_series(bars: &[(u128, u128)]) -> Series {
        let mut series = Series::default();
        series.extend_cells((0..bars.len() as i64).map(|i| i * 10));
        series.column_mut(BarField::High).extend(bars.iter().map(|&(high, _)| high * 100));
        series.column_mut(BarField::Close).extend(bars.iter().map(|&(high, _)| high * 100));
        series.column_mut(BarField::Volume).extend(bars.iter().map(|&(_, volume)| volume));
        series
    }

    fn pivot_series_with_close(bars: &[(u128, u128, u128)]) -> Series {
        let mut series = Series::default();
        series.extend_cells((0..bars.len() as i64).map(|i| i * 10));
        series.column_mut(BarField::High).extend(bars.iter().map(|&(high, _, _)| high * 100));
        series.column_mut(BarField::Close).extend(bars.iter().map(|&(_, close, _)| close * 100));
        series.column_mut(BarField::Volume).extend(bars.iter().map(|&(_, _, volume)| volume));
        series
    }

    fn pivot_line(recent_bars: u64, n: u32) -> Line {
        Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(recent_bars).unwrap(),
            kind: Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n,
                streak: None,
                within: None,
                close_min_pct: None,
                close_max_pct: None,
            }),
        }
    }

    fn pivot_line_with(recent_bars: u64, options: PivotBreakoutOptions) -> Line {
        Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(recent_bars).unwrap(),
            kind: Kind::VolumePivotBreakout(options),
        }
    }

    const PIVOT_THEN_BREAKOUT: [(u128, u128); 8] = [(10, 1), (11, 2), (12, 3), (20, 10), (15, 4), (19, 3), (21, 2), (18, 1)];

    #[test]
    fn volume_pivot_breakout_checks_only_the_recent_bars_against_the_last_pivot_high() {
        let data = pivot_series(&PIVOT_THEN_BREAKOUT);
        assert_eq!(pivot_line(1, 4).last_candidate(&data), None);
        assert_eq!(pivot_line(2, 4).last_candidate(&data), Some(60));
        assert_eq!(pivot_line(6, 4).last_candidate(&data), Some(60));
        assert_eq!(pivot_line(8, 4).last_candidate(&data), Some(60));
        let ends_on_breakout = pivot_series(&PIVOT_THEN_BREAKOUT[..7]);
        assert_eq!(pivot_line(1, 4).last_candidate(&ends_on_breakout), Some(60));
        let ends_at_pivot_high = pivot_series(&[(10, 1), (11, 2), (12, 3), (20, 10), (20, 1)]);
        assert_eq!(pivot_line(5, 4).last_candidate(&ends_at_pivot_high), None);
    }

    #[test]
    fn volume_pivot_breakout_accepts_equal_volume_as_a_new_pivot() {
        let data = pivot_series(&[(10, 1), (11, 2), (12, 3), (20, 10), (18, 10), (19, 3)]);
        assert_eq!(pivot_line(1, 4).last_candidate(&data), Some(50));
        let strictly_greater_would_keep_the_older_pivot = pivot_series(&[(10, 1), (11, 2), (12, 3), (20, 10), (18, 9), (19, 3)]);
        assert_eq!(pivot_line(1, 4).last_candidate(&strictly_greater_would_keep_the_older_pivot), None);
    }

    #[test]
    fn volume_pivot_breakout_needs_the_preceding_bars_and_a_pivot() {
        let too_few_before_the_peak = pivot_series(&[(10, 1), (11, 2), (12, 10), (13, 3)]);
        assert_eq!(pivot_line(4, 4).last_candidate(&too_few_before_the_peak), None);
        assert_eq!(pivot_line(4, 3).last_candidate(&too_few_before_the_peak), Some(30));
        let never_a_pivot = pivot_series(&[(1, 9), (2, 8), (3, 7), (4, 6), (5, 5), (6, 4)]);
        assert_eq!(pivot_line(6, 4).last_candidate(&never_a_pivot), None);
        assert_eq!(pivot_line(1, 4).last_candidate(&pivot_series(&[(10, 5)])), None);
    }

    #[test]
    fn volume_pivot_breakout_of_one_bar_compares_with_the_previous_bar_high() {
        let data = pivot_series(&[(5, 1), (6, 1), (6, 1), (7, 1)]);
        assert_eq!(pivot_line(1, 1).last_candidate(&data), Some(30));
        let flat_end = pivot_series(&[(5, 1), (6, 1), (6, 1)]);
        assert_eq!(pivot_line(1, 1).last_candidate(&flat_end), None);
        assert_eq!(pivot_line(2, 1).last_candidate(&flat_end), Some(10));
    }

    #[test]
    fn volume_pivot_breakout_options_enforce_streak_within_close_range_and_pivot_freeze() {
        let bars = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (95, 94, 4),
            (105, 102, 20),
            (110, 108, 5),
            (90, 88, 3),
        ];
        let data = pivot_series_with_close(&bars);

        let streak2 = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: None,
            close_min_pct: None,
            close_max_pct: None,
        };
        assert_eq!(pivot_line_with(1, streak2).last_candidate(&pivot_series_with_close(&bars[..6])), None);
        assert_eq!(pivot_line_with(1, streak2).last_candidate(&pivot_series_with_close(&bars[..7])), Some(60));
        assert_eq!(pivot_line_with(1, streak2).last_candidate(&data), None);
        assert_eq!(pivot_line_with(2, streak2).last_candidate(&data), Some(60));

        let within_ok = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: Some(2),
            close_min_pct: None,
            close_max_pct: None,
        };
        assert_eq!(pivot_line_with(1, within_ok).last_candidate(&pivot_series_with_close(&bars[..7])), Some(60));

        let within_tight = PivotBreakoutOptions { within: Some(1), ..within_ok };
        assert_eq!(pivot_line_with(1, within_tight).last_candidate(&pivot_series_with_close(&bars[..7])), None);

        let close_ok = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: Some(2),
            close_min_pct: Decimal::of(5.0),
            close_max_pct: Decimal::of(10.0),
        };
        assert_eq!(pivot_line_with(1, close_ok).last_candidate(&pivot_series_with_close(&bars[..7])), Some(60));

        let close_too_high = PivotBreakoutOptions { close_max_pct: Decimal::of(7.9), ..close_ok };
        assert_eq!(pivot_line_with(1, close_too_high).last_candidate(&pivot_series_with_close(&bars[..7])), None);

        let close_too_low = PivotBreakoutOptions { close_min_pct: Decimal::of(8.1), ..close_ok };
        assert_eq!(pivot_line_with(1, close_too_low).last_candidate(&pivot_series_with_close(&bars[..7])), None);

        let negative_close_bars = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (105, 95, 5),
        ];
        let neg_opts = PivotBreakoutOptions {
            n: 4,
            streak: None,
            within: None,
            close_min_pct: Decimal::of(-5.0),
            close_max_pct: Decimal::of(-5.0),
        };
        assert_eq!(pivot_line_with(1, neg_opts).last_candidate(&pivot_series_with_close(&negative_close_bars)), Some(40));

        let plain_breakout_updates_pivot = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (110, 108, 20),
            (105, 104, 5),
        ];
        assert_eq!(pivot_line(1, 4).last_candidate(&pivot_series_with_close(&plain_breakout_updates_pivot)), None);
        let frozen_during_breakout = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: None,
            close_min_pct: None,
            close_max_pct: None,
        };
        assert_eq!(pivot_line_with(1, frozen_during_breakout).last_candidate(&pivot_series_with_close(&plain_breakout_updates_pivot)), Some(50));
    }

    #[test]
    fn volume_pivot_breakout_state_preview_matches_step() {
        let options = PivotBreakoutOptions {
            n: 3,
            streak: Some(2),
            within: Some(3),
            close_min_pct: Decimal::of(-2.0),
            close_max_pct: Decimal::of(15.0),
        };
        let mut state = PivotBreakoutState::default();
        assert!(!state.step(&options, 0, 1_000, 1_000, false));
        assert!(!state.step(&options, 1, 1_100, 1_100, false));
        assert!(!state.step(&options, 2, 10_000, 9_800, true));
        assert!(!state.step(&options, 3, 9_500, 9_400, false));
        assert!(!state.preview_matches(&options, 4, 10_200, 10_100));
        assert!(!state.step(&options, 4, 10_200, 10_100, true));
        assert!(state.preview_matches(&options, 5, 10_500, 11_000));
        assert!(!state.preview_matches(&options, 5, 10_500, 11_600));
        assert!(!state.preview_matches(&options, 5, 10_000, 10_000));
        assert!(state.step(&options, 5, 10_500, 11_000, false));
    }

    #[test]
    fn volume_pivot_breakout_unfreezes_pivot_across_uptrending_cycles() {
        let options = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: Some(2),
            close_min_pct: Decimal::of(0.0),
            close_max_pct: Decimal::of(15.0),
        };
        let bars = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (105, 103, 5),
            (110, 108, 6),
            (200, 198, 30),
            (205, 203, 5),
            (210, 208, 6),
        ];
        assert_eq!(pivot_line_with(1, options).last_candidate(&pivot_series_with_close(&bars[..6])), Some(50));
        assert_eq!(pivot_line_with(1, options).last_candidate(&pivot_series_with_close(&bars[..8])), None);
        assert_eq!(pivot_line_with(1, options).last_candidate(&pivot_series_with_close(&bars)), Some(80));

        let mut state = PivotBreakoutState::default();
        assert!(!state.step(&options, 3, 10_000, 9_800, true));
        assert!(!state.step(&options, 4, 10_500, 10_300, false));
        assert!(state.step(&options, 5, 11_000, 10_800, false));
        assert!(!state.step(&options, 6, 20_000, 19_800, true));
        assert_eq!(state.pivot, Some(PivotPoint { idx: 6, high: 20_000 }));
        assert_eq!(state.pending_pivot, None);
        assert_eq!(state.run_len, 0);
        assert_eq!(state.run_first_idx, None);
        assert!(!state.step(&options, 7, 20_500, 20_300, false));
        assert!(state.step(&options, 8, 21_000, 20_800, false));
    }

    #[test]
    fn volume_pivot_breakout_promotes_pending_t1_pivot_on_streak_hit_or_break() {
        let options = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: None,
            close_min_pct: None,
            close_max_pct: None,
        };

        let mut on_hit = PivotBreakoutState::default();
        assert!(!on_hit.step(&options, 3, 10_000, 9_800, true));
        assert!(!on_hit.step(&options, 4, 11_000, 10_800, true));
        assert_eq!(on_hit.pivot, Some(PivotPoint { idx: 3, high: 10_000 }));
        assert_eq!(on_hit.pending_pivot, Some(PivotPoint { idx: 4, high: 11_000 }));
        assert!(on_hit.step(&options, 5, 10_500, 10_400, false));
        assert_eq!(on_hit.pivot, Some(PivotPoint { idx: 4, high: 11_000 }));
        assert_eq!(on_hit.pending_pivot, None);
        assert_eq!(on_hit.run_len, 0);
        assert_eq!(on_hit.run_first_idx, None);
        assert!(!on_hit.step(&options, 6, 10_800, 10_700, false));

        let mut on_fail = PivotBreakoutState::default();
        assert!(!on_fail.step(&options, 3, 10_000, 9_800, true));
        assert!(!on_fail.step(&options, 4, 11_000, 10_800, true));
        assert!(!on_fail.step(&options, 5, 9_500, 9_400, false));
        assert_eq!(on_fail.pivot, Some(PivotPoint { idx: 4, high: 11_000 }));
        assert_eq!(on_fail.pending_pivot, None);
        assert_eq!(on_fail.run_len, 0);
        assert_eq!(on_fail.run_first_idx, None);
        assert!(!on_fail.step(&options, 6, 10_500, 10_400, false));
        assert!(!on_fail.step(&options, 7, 11_500, 11_400, false));
        assert!(on_fail.step(&options, 8, 12_000, 11_900, false));

        let failed_t2_bars = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (110, 108, 20),
            (95, 94, 5),
            (105, 104, 4),
            (108, 107, 4),
        ];
        assert_eq!(pivot_line_with(1, options).last_candidate(&pivot_series_with_close(&failed_t2_bars)), None);
        let recovered_bars = [
            (10, 10, 1),
            (11, 11, 2),
            (12, 12, 3),
            (100, 98, 10),
            (110, 108, 20),
            (95, 94, 5),
            (115, 114, 4),
            (120, 119, 4),
        ];
        assert_eq!(pivot_line_with(1, options).last_candidate(&pivot_series_with_close(&recovered_bars)), Some(70));
    }

    #[test]
    fn minute_traded_value_compares_in_won_while_daily_uses_million_won() {
        let mut minute_series = Series::default();
        minute_series.extend_cells([100, 200].into_iter());
        minute_series.column_mut(BarField::TradedValue).extend([500_000_u128, 1_500_000]);
        let minute_line = Line {
            period: ScreenPeriod::M1,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::ValueRange { field: BarField::TradedValue, min: Decimal::of(1_000_000.0), max: None },
        };
        assert_eq!(minute_line.last_candidate(&minute_series), Some(200));

        let mut daily_series = Series::default();
        daily_series.extend_cells([1, 2].into_iter());
        daily_series.column_mut(BarField::TradedValue).extend([1_u128, 2]);
        let daily_line = Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::ValueRange { field: BarField::TradedValue, min: Decimal::of(1_500_000.0), max: None },
        };
        assert_eq!(daily_line.last_candidate(&daily_series), Some(2));
    }
}
