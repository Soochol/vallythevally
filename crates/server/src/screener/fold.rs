use std::collections::{HashMap, VecDeque};
use std::num::NonZeroU32;
use std::ops::Range;
use std::sync::{Arc, Mutex};

use indicators::{BarInput, Folded, Memory, PreviewScratch, StepValues, ValidSpec};

use crate::api::{BarField, Direction, Extreme, QuoteTotalsMode, QuoteWallBasis, QuoteWallSide, QuoteWallTest};
use crate::screener::exact::{Decimal, Exact};
use crate::screener::indicator::{INPUT_CLOSE, INPUT_HIGH, INPUT_LOW, INPUT_OPEN, INPUT_VOLUME, Indicator, IndicatorKey};
use crate::screener::line::{
    Cell, Kind, Line, PivotBreakoutOptions, PivotWindow, PriceTest, extreme_field, natural_value, near, stored_exponent, surges, within,
};
use crate::screener::quote::QuoteRatioRule;
use crate::screener::memory::{Bar, Edition, PeriodBars};
use crate::screener::period::CalendarPeriod;

pub(crate) const DEFAULT_FOLD_CACHE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct PreviewBuf {
    pub(crate) previews: Vec<StepValues>,
    pub(crate) scratch: PreviewScratch,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ActiveBar {
    values: [u128; 6],
}

impl ActiveBar {
    pub(crate) fn from_bar(bar: Bar) -> ActiveBar {
        ActiveBar {
            values: [
                u128::from(bar.open),
                u128::from(bar.high),
                u128::from(bar.low),
                u128::from(bar.close),
                u128::from(bar.volume),
                u128::from(bar.traded),
            ],
        }
    }

    pub(crate) fn from_stored(bars: &PeriodBars, idx: usize) -> ActiveBar {
        ActiveBar {
            values: [
                bars.column(BarField::Open).at(idx),
                bars.column(BarField::High).at(idx),
                bars.column(BarField::Low).at(idx),
                bars.column(BarField::Close).at(idx),
                bars.column(BarField::Volume).at(idx),
                bars.column(BarField::TradedValue).at(idx),
            ],
        }
    }

    pub(crate) fn joined(bars: &PeriodBars, idx: usize, today: Bar) -> ActiveBar {
        ActiveBar {
            values: [
                bars.column(BarField::Open).at(idx),
                bars.column(BarField::High).at(idx).max(u128::from(today.high)),
                bars.column(BarField::Low).at(idx).min(u128::from(today.low)),
                u128::from(today.close),
                bars.column(BarField::Volume).at(idx) + u128::from(today.volume),
                bars.column(BarField::TradedValue).at(idx) + u128::from(today.traded),
            ],
        }
    }

    pub(crate) fn joined_stored(&self, bars: &PeriodBars, idx: usize) -> ActiveBar {
        ActiveBar {
            values: [
                self.values[BarField::Open as usize],
                self.values[BarField::High as usize].max(bars.column(BarField::High).at(idx)),
                self.values[BarField::Low as usize].min(bars.column(BarField::Low).at(idx)),
                bars.column(BarField::Close).at(idx),
                self.values[BarField::Volume as usize] + bars.column(BarField::Volume).at(idx),
                self.values[BarField::TradedValue as usize] + bars.column(BarField::TradedValue).at(idx),
            ],
        }
    }

    pub(crate) fn field(&self, field: BarField) -> u128 {
        self.values[field as usize]
    }

    pub(crate) fn to_bar_input(self, t: Cell, mask: u8) -> BarInput {
        build_bar_input(t, mask, |field| self.field(field))
    }
}

pub(crate) fn build_bar_input(t: Cell, mask: u8, get: impl Fn(BarField) -> u128) -> BarInput {
    let read = |bit: u8, field: BarField| {
        if mask & bit != 0 { natural_value(field, get(field), false) } else { 0.0 }
    };
    BarInput {
        t,
        open: read(INPUT_OPEN, BarField::Open),
        high: read(INPUT_HIGH, BarField::High),
        low: read(INPUT_LOW, BarField::Low),
        close: read(INPUT_CLOSE, BarField::Close),
        volume: read(INPUT_VOLUME, BarField::Volume),
    }
}

fn period_key(period: CalendarPeriod) -> u8 {
    match period {
        CalendarPeriod::Day => 0,
        CalendarPeriod::Week => 1,
        CalendarPeriod::Month => 2,
    }
}

fn bar_field_key(field: BarField) -> u8 {
    field as u8
}

fn extreme_key(extreme: Extreme) -> u8 {
    match extreme {
        Extreme::High => 0,
        Extreme::Low => 1,
    }
}

fn decimal_key(d: Decimal) -> String {
    format!("{d:?}")
}

fn price_test_key(test: PriceTest) -> (u8, Option<String>) {
    match test {
        PriceTest::Above => (0, None),
        PriceTest::AtLeast => (1, None),
        PriceTest::Below => (2, None),
        PriceTest::AtMost => (3, None),
        PriceTest::Equal => (4, None),
        PriceTest::AboveBy(pct) => (5, Some(decimal_key(pct))),
        PriceTest::BelowBy(pct) => (6, Some(decimal_key(pct))),
    }
}

fn quote_wall_side_key(side: QuoteWallSide) -> u8 {
    match side {
        QuoteWallSide::Ask => 0,
        QuoteWallSide::Bid => 1,
    }
}

fn quote_wall_basis_key(basis: QuoteWallBasis) -> u8 {
    match basis {
        QuoteWallBasis::Same => 0,
        QuoteWallBasis::Previous => 1,
    }
}

fn quote_wall_test_key(test: QuoteWallTest) -> u8 {
    match test {
        QuoteWallTest::FreshReach => 0,
        QuoteWallTest::Reach => 1,
        QuoteWallTest::Break => 2,
    }
}

fn quote_totals_mode_key(mode: QuoteTotalsMode) -> u8 {
    match mode {
        QuoteTotalsMode::BuyDominant => 0,
        QuoteTotalsMode::SellDominant => 1,
        QuoteTotalsMode::ToBuy => 2,
        QuoteTotalsMode::ToSell => 3,
    }
}

fn direction_key(direction: Direction) -> u8 {
    match direction {
        Direction::Up => 0,
        Direction::Down => 1,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum QuoteRatioRuleKey {
    Range(Option<String>, Option<String>),
    Breakout(String, u8),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum KindKey {
    NewExtreme(u8, u8, u32),
    ValueRange(u8, Option<String>, Option<String>),
    Change(u32, Option<String>, Option<String>),
    NearExtreme(u8, u32, String),
    Surge(u8, u32, String),
    VolumePercent(String),
    VolumePivotBreakout(u32, Option<u32>, Option<u32>, Option<String>, Option<String>),
    Indicator(IndicatorKey),
    PriceCompare(u8, u8, u32, (u8, Option<String>)),
    QuoteWall(u8, u8, u8, Option<u64>),
    QuoteTotals(u8, Option<String>, Option<u64>),
    QuoteRatio(QuoteRatioRuleKey, Option<u64>, Option<u32>),
}

impl KindKey {
    pub(crate) fn of(kind: &Kind) -> KindKey {
        match *kind {
            Kind::NewExtreme { extreme, field, n } => KindKey::NewExtreme(extreme_key(extreme), bar_field_key(field), n),
            Kind::ValueRange { field, min, max } => KindKey::ValueRange(bar_field_key(field), min.map(decimal_key), max.map(decimal_key)),
            Kind::Change { back, min_pct, max_pct } => KindKey::Change(back, min_pct.map(decimal_key), max_pct.map(decimal_key)),
            Kind::NearExtreme { extreme, n, within_pct } => KindKey::NearExtreme(extreme_key(extreme), n, decimal_key(within_pct)),
            Kind::Surge { field, n, times } => KindKey::Surge(bar_field_key(field), n, decimal_key(times)),
            Kind::VolumePercent { min_pct } => KindKey::VolumePercent(decimal_key(min_pct)),
            Kind::VolumePivotBreakout(options) => KindKey::VolumePivotBreakout(
                options.n,
                options.streak,
                options.within,
                options.close_min_pct.map(decimal_key),
                options.close_max_pct.map(decimal_key),
            ),
            Kind::Indicator(ref indicator) => KindKey::Indicator(indicator.key()),
            Kind::PriceCompare(rule) => {
                KindKey::PriceCompare(bar_field_key(rule.left), bar_field_key(rule.right), rule.back, price_test_key(rule.test))
            }
            Kind::QuoteWall { side, basis, test, min_wall_won } => {
                KindKey::QuoteWall(quote_wall_side_key(side), quote_wall_basis_key(basis), quote_wall_test_key(test), min_wall_won)
            }
            Kind::QuoteTotals { mode, min_ratio, min_total_won } => {
                KindKey::QuoteTotals(quote_totals_mode_key(mode), min_ratio.map(decimal_key), min_total_won)
            }
            Kind::QuoteRatio(spec) => {
                let rule_key = match spec.rule {
                    QuoteRatioRule::Range { min, max } => QuoteRatioRuleKey::Range(min.map(decimal_key), max.map(decimal_key)),
                    QuoteRatioRule::Breakout { value, direction } => QuoteRatioRuleKey::Breakout(decimal_key(value), direction_key(direction)),
                };
                KindKey::QuoteRatio(rule_key, spec.min_total_won, spec.streak.map(NonZeroU32::get))
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct FoldKey {
    period: u8,
    split_open_bucket: bool,
    recent_scope: Option<u64>,
    kind: KindKey,
}

impl FoldKey {
    pub(crate) fn of(period: CalendarPeriod, split_open_bucket: bool, line: &Line) -> FoldKey {
        let recent_scope = match &line.kind {
            Kind::Indicator(ind) if !ind.all_bounded_memory() => None,
            _ => Some(u64::from(line.recent_bars)),
        };
        FoldKey {
            period: period_key(period),
            split_open_bucket,
            recent_scope,
            kind: KindKey::of(&line.kind),
        }
    }
}

pub(crate) enum LineFold {
    Plain {
        last_hits: Vec<Option<u32>>,
    },
    ExtremeTail {
        last_hits: Vec<Option<u32>>,
        tail_best: Vec<Option<u128>>,
    },
    SurgeTail {
        last_hits: Vec<Option<u32>>,
        tail_sum: Vec<Option<u128>>,
    },
    PivotTail {
        last_hits: Vec<Option<u32>>,
        tail_pivots: Vec<Option<u32>>,
    },
    Indicator {
        spec_count: usize,
        last_hits: Vec<Option<u32>>,
        states: Vec<Folded>,
    },
}

pub(crate) fn closed_range_of(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    stock: usize,
) -> Range<usize> {
    let bars = edition.bars(period);
    let range = bars.range(stock);
    if !split_open_bucket {
        return range;
    }
    let last_bucket = edition.last_bucket(period);
    if bars.cells(range.clone()).last().copied() == last_bucket && last_bucket.is_some() {
        range.start..range.end - 1
    } else {
        range
    }
}

fn bar_input_at(bars: &PeriodBars, abs: usize, t: Cell, mask: u8) -> BarInput {
    build_bar_input(t, mask, |field| bars.column(field).at(abs))
}

pub(crate) fn max_positive_shift(spec: &ValidSpec) -> usize {
    spec.lines()
        .into_iter()
        .filter_map(|id| spec.shift_of(id))
        .filter_map(|shift| usize::try_from(shift).ok())
        .max()
        .unwrap_or(0)
}

fn tail_extreme(col: &crate::screener::memory::Column, range: Range<usize>, n: usize, extreme: Extreme) -> Option<u128> {
    if n <= 1 || range.len() < n - 1 {
        return None;
    }
    let start = range.end - (n - 1);
    let mut best = col.at(start);
    for idx in start + 1..range.end {
        let v = col.at(idx);
        best = match extreme {
            Extreme::High => best.max(v),
            Extreme::Low => best.min(v),
        };
    }
    Some(best)
}

fn build_new_extreme(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    extreme: Extreme,
    field: BarField,
    n: u32,
    recent_bars: usize,
) -> LineFold {
    let bars = edition.bars(period);
    let col = bars.column(field);
    let n = n as usize;
    let stocks = edition.stocks.len();
    let mut last_hits = vec![None; stocks];
    let mut tail_best = vec![None; stocks];
    let mut window: VecDeque<usize> = VecDeque::new();
    let outlasts = |older: u128, newer: u128| match extreme {
        Extreme::High => older > newer,
        Extreme::Low => older < newer,
    };
    for s in 0..stocks {
        if edition.stocks[s].delisted_on.is_some() {
            continue;
        }
        let range = closed_range_of(edition, period, split_open_bucket, s);
        let len = range.len();
        tail_best[s] = tail_extreme(col, range.clone(), n, extreme);
        if len < n {
            continue;
        }
        let recent = len.saturating_sub(recent_bars);
        window.clear();
        let scan_start = recent.saturating_sub(n - 1);
        let mut last = None;
        for i in scan_start..len {
            let val = col.at(range.start + i);
            while window.back().is_some_and(|&j| !outlasts(col.at(range.start + j), val)) {
                window.pop_back();
            }
            window.push_back(i);
            while window.front().is_some_and(|&j| i - j >= n) {
                window.pop_front();
            }
            if i >= recent && i + 1 >= n && val == col.at(range.start + window[0]) {
                last = Some(i as u32);
            }
        }
        last_hits[s] = last;
    }
    LineFold::ExtremeTail { last_hits, tail_best }
}

fn build_near_extreme(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    extreme: Extreme,
    n: u32,
    within_pct: Decimal,
    recent_bars: usize,
) -> LineFold {
    let bars = edition.bars(period);
    let ext_col = bars.column(extreme_field(extreme));
    let close_col = bars.column(BarField::Close);
    let n = n as usize;
    let stocks = edition.stocks.len();
    let mut last_hits = vec![None; stocks];
    let mut tail_best = vec![None; stocks];
    let mut window: VecDeque<usize> = VecDeque::new();
    let outlasts = |older: u128, newer: u128| match extreme {
        Extreme::High => older > newer,
        Extreme::Low => older < newer,
    };
    for s in 0..stocks {
        if edition.stocks[s].delisted_on.is_some() {
            continue;
        }
        let range = closed_range_of(edition, period, split_open_bucket, s);
        let len = range.len();
        tail_best[s] = tail_extreme(ext_col, range.clone(), n, extreme);
        if len < n {
            continue;
        }
        let recent = len.saturating_sub(recent_bars);
        window.clear();
        let scan_start = recent.saturating_sub(n - 1);
        let mut last = None;
        for i in scan_start..len {
            let val = ext_col.at(range.start + i);
            while window.back().is_some_and(|&j| !outlasts(ext_col.at(range.start + j), val)) {
                window.pop_back();
            }
            window.push_back(i);
            while window.front().is_some_and(|&j| i - j >= n) {
                window.pop_front();
            }
            if i >= recent
                && i + 1 >= n
                && near(extreme, close_col.at(range.start + i), ext_col.at(range.start + window[0]), within_pct)
            {
                last = Some(i as u32);
            }
        }
        last_hits[s] = last;
    }
    LineFold::ExtremeTail { last_hits, tail_best }
}

fn build_surge(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    field: BarField,
    n: u32,
    times: Decimal,
    recent_bars: usize,
) -> LineFold {
    let bars = edition.bars(period);
    let col = bars.column(field);
    let n = n as usize;
    let stocks = edition.stocks.len();
    let mut last_hits = vec![None; stocks];
    let mut tail_sum = vec![None; stocks];
    for s in 0..stocks {
        if edition.stocks[s].delisted_on.is_some() {
            continue;
        }
        let range = closed_range_of(edition, period, split_open_bucket, s);
        let len = range.len();
        if len < n {
            continue;
        }
        let recent = len.saturating_sub(recent_bars);
        let first = recent.max(n);
        if first < len {
            let mut before: u128 = (first - n..first).map(|j| col.at(range.start + j)).sum();
            let mut last = None;
            for i in first..len {
                if i > first {
                    before = before + col.at(range.start + i - 1) - col.at(range.start + i - 1 - n);
                }
                let val = col.at(range.start + i);
                if surges(val, n, before, times) {
                    last = Some(i as u32);
                }
            }
            last_hits[s] = last;
            tail_sum[s] = Some(before + col.at(range.end - 1) - col.at(range.end - 1 - n));
        } else {
            let sum: u128 = (range.end - n..range.end).map(|idx| col.at(idx)).sum();
            tail_sum[s] = Some(sum);
        }
    }
    LineFold::SurgeTail { last_hits, tail_sum }
}

fn build_volume_pivot_breakout(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    options: PivotBreakoutOptions,
    recent_bars: usize,
) -> LineFold {
    let bars = edition.bars(period);
    let volume = bars.column(BarField::Volume);
    let high = bars.column(BarField::High);
    let close = bars.column(BarField::Close);
    let stocks = edition.stocks.len();
    let mut last_hits = vec![None; stocks];
    let mut tail_pivots = vec![None; stocks];
    for s in 0..stocks {
        if edition.stocks[s].delisted_on.is_some() {
            continue;
        }
        let range = closed_range_of(edition, period, split_open_bucket, s);
        let len = range.len();
        let recent = len.saturating_sub(recent_bars);
        let mut window = PivotWindow::default();
        for i in recent.saturating_sub(options.n as usize - 1)..=len {
            window.slide_to(&options, i, |j| volume.at(range.start + j));
            let pivot = window.pivot_for(&options, i);
            if i == len {
                tail_pivots[s] = pivot.map(|p| p as u32);
            } else if i >= recent
                && pivot.is_some_and(|p| options.breaks_out(i, p, |j| high.at(range.start + j), close.at(range.start + i)))
            {
                last_hits[s] = Some(i as u32);
            }
        }
    }
    LineFold::PivotTail { last_hits, tail_pivots }
}

fn build_indicator(
    edition: &Edition,
    period: CalendarPeriod,
    split_open_bucket: bool,
    ind: &Indicator,
    recent_bars: usize,
) -> LineFold {
    let bars = edition.bars(period);
    let specs = ind.specs();
    let spec_count = specs.len();
    let reads_before = ind.reads_the_bar_before();
    let checked_before = ind.bars_checked_before();
    let bounded = ind.all_bounded_memory();
    let mask = ind.input_mask();
    let keeps: Vec<usize> = specs.iter().map(|s| max_positive_shift(s) + usize::from(reads_before) + 1).collect();
    let stocks = edition.stocks.len();
    let mut last_hits = vec![None; stocks];
    let mut states = Vec::with_capacity(stocks * spec_count);
    let mut froms = vec![0usize; spec_count];
    for (s, hit_slot) in last_hits.iter_mut().enumerate() {
        if edition.stocks[s].delisted_on.is_some() {
            for (spec, &keep) in specs.iter().zip(&keeps) {
                states.push(Folded::new(spec, keep));
            }
            continue;
        }
        let range = closed_range_of(edition, period, split_open_bucket, s);
        let len = range.len();
        if len == 0 {
            for (spec, &keep) in specs.iter().zip(&keeps) {
                states.push(Folded::new(spec, keep));
            }
            continue;
        }
        let stored_cells = bars.cells(range.clone());
        let recent_closed = if bounded { len.saturating_sub(recent_bars) } else { 0 };
        let first_read = recent_closed.saturating_sub(checked_before);
        let mut min_from = len;
        for (k, spec) in specs.iter().enumerate() {
            let from = match spec.memory() {
                Memory::EveryBar => 0,
                Memory::LastBars(b) => first_read.saturating_sub(b - 1),
            };
            froms[k] = from;
            min_from = min_from.min(from);
        }
        let base = states.len();
        for (spec, &keep) in specs.iter().zip(&keeps) {
            states.push(Folded::new(spec, keep));
        }
        let stock_folded = &mut states[base..base + spec_count];
        let mut last = None;
        let mut ok = true;
        for (i, &cell) in stored_cells.iter().enumerate().skip(min_from) {
            let abs = range.start + i;
            let bar = bar_input_at(bars, abs, Cell::from(cell), mask);
            for (k, folded) in stock_folded.iter_mut().enumerate() {
                if i >= froms[k] && folded.push_confirmed_values(&bar).is_err() {
                    ok = false;
                    break;
                }
            }
            if !ok {
                break;
            }
            if i >= recent_closed && ind.eval_confirmed(stock_folded, bars, abs, i > 0) {
                last = Some(i as u32);
            }
        }
        if !ok {
            for (k, (spec, &keep)) in specs.iter().zip(&keeps).enumerate() {
                stock_folded[k] = Folded::new(spec, keep);
            }
            last = None;
        }
        *hit_slot = last;
    }
    LineFold::Indicator { spec_count, last_hits, states }
}

impl LineFold {
    pub(crate) fn build(edition: &Edition, period: CalendarPeriod, split_open_bucket: bool, line: &Line) -> LineFold {
        let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
        let bars = edition.bars(period);
        let stocks = edition.stocks.len();
        match line.kind {
            Kind::NewExtreme { extreme, field, n } => build_new_extreme(edition, period, split_open_bucket, extreme, field, n, recent_bars),
            Kind::NearExtreme { extreme, n, within_pct } => build_near_extreme(edition, period, split_open_bucket, extreme, n, within_pct, recent_bars),
            Kind::Surge { field, n, times } => build_surge(edition, period, split_open_bucket, field, n, times, recent_bars),
            Kind::VolumePivotBreakout(options) => build_volume_pivot_breakout(edition, period, split_open_bucket, options, recent_bars),
            Kind::ValueRange { field, min, max } => {
                let col = bars.column(field);
                let mut last_hits = vec![None; stocks];
                for (s, hit_slot) in last_hits.iter_mut().enumerate() {
                    if edition.stocks[s].delisted_on.is_some() {
                        continue;
                    }
                    let range = closed_range_of(edition, period, split_open_bucket, s);
                    let len = range.len();
                    let recent = len.saturating_sub(recent_bars);
                    *hit_slot = (recent..len)
                        .rev()
                        .find(|&i| within(Exact::new(false, col.at(range.start + i), stored_exponent(line.period, field)), min, max, 1))
                        .map(|i| i as u32);
                }
                LineFold::Plain { last_hits }
            }
            Kind::Change { back, min_pct, max_pct } => {
                let close = bars.column(BarField::Close);
                let back = back as usize;
                let mut last_hits = vec![None; stocks];
                for (s, hit_slot) in last_hits.iter_mut().enumerate() {
                    if edition.stocks[s].delisted_on.is_some() {
                        continue;
                    }
                    let range = closed_range_of(edition, period, split_open_bucket, s);
                    let len = range.len();
                    let recent = len.saturating_sub(recent_bars);
                    *hit_slot = (recent.max(back)..len)
                        .rev()
                        .find(|&i| {
                            let (from, to) = (close.at(range.start + i - back), close.at(range.start + i));
                            within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from)
                        })
                        .map(|i| i as u32);
                }
                LineFold::Plain { last_hits }
            }
            Kind::VolumePercent { min_pct } => {
                let volume = bars.column(BarField::Volume);
                let mut last_hits = vec![None; stocks];
                for (s, hit_slot) in last_hits.iter_mut().enumerate() {
                    if edition.stocks[s].delisted_on.is_some() {
                        continue;
                    }
                    let range = closed_range_of(edition, period, split_open_bucket, s);
                    let len = range.len();
                    let recent = len.saturating_sub(recent_bars);
                    *hit_slot = (recent.max(1)..len)
                        .rev()
                        .find(|&i| {
                            let prev = volume.at(range.start + i - 1);
                            prev > 0 && Exact::new(false, volume.at(range.start + i), 2) >= min_pct.times(prev)
                        })
                        .map(|i| i as u32);
                }
                LineFold::Plain { last_hits }
            }
            Kind::Indicator(ref indicator) => build_indicator(edition, period, split_open_bucket, indicator, recent_bars),
            Kind::PriceCompare(rule) => {
                let mut last_hits = vec![None; stocks];
                for (s, hit_slot) in last_hits.iter_mut().enumerate() {
                    if edition.stocks[s].delisted_on.is_some() {
                        continue;
                    }
                    let range = closed_range_of(edition, period, split_open_bucket, s);
                    let len = range.len();
                    *hit_slot = (len.saturating_sub(recent_bars)..len)
                        .rev()
                        .find(|&i| rule.holds_at(i, |j, field| bars.column(field).at(range.start + j)))
                        .map(|i| i as u32);
                }
                LineFold::Plain { last_hits }
            }
            Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => unreachable!("호가 조건은 분봉 주기에서만 실행한다"),
        }
    }

    pub(crate) fn last_candidate(
        &self,
        edition: &Edition,
        split_open_bucket: bool,
        line: &Line,
        stock: usize,
        active: Option<(Cell, ActiveBar)>,
        buf: &mut PreviewBuf,
    ) -> Option<Cell> {
        let period = CalendarPeriod::of(line.period).expect("달력 주기");
        let bars = edition.bars(period);
        let closed_range = closed_range_of(edition, period, split_open_bucket, stock);
        let closed_len = closed_range.len();
        let total_len = closed_len + usize::from(active.is_some());
        if total_len == 0 {
            return None;
        }
        let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
        let recent = total_len.saturating_sub(recent_bars);
        if let Some((active_cell, active_bar)) = active
            && self.active_matches(bars, &closed_range, line, stock, (active_cell, active_bar), buf)
        {
            return Some(active_cell);
        }
        let last_hit = match self {
            LineFold::Plain { last_hits }
            | LineFold::ExtremeTail { last_hits, .. }
            | LineFold::SurgeTail { last_hits, .. }
            | LineFold::PivotTail { last_hits, .. }
            | LineFold::Indicator { last_hits, .. } => last_hits[stock],
        };
        last_hit
            .filter(|&i| (i as usize) >= recent)
            .map(|i| Cell::from(bars.cells(closed_range)[i as usize]))
    }

    fn active_matches(
        &self,
        bars: &PeriodBars,
        closed_range: &Range<usize>,
        line: &Line,
        stock: usize,
        (active_cell, active_bar): (Cell, ActiveBar),
        buf: &mut PreviewBuf,
    ) -> bool {
        let closed_len = closed_range.len();
        match (&line.kind, self) {
            (Kind::NewExtreme { extreme, field, n }, LineFold::ExtremeTail { tail_best, .. }) => {
                let n = *n as usize;
                if closed_len + 1 < n {
                    return false;
                }
                if n <= 1 {
                    return true;
                }
                let Some(best) = tail_best[stock] else { return false };
                let val = active_bar.field(*field);
                match extreme {
                    Extreme::High => val >= best,
                    Extreme::Low => val <= best,
                }
            }
            (Kind::NearExtreme { extreme, n, within_pct }, LineFold::ExtremeTail { tail_best, .. }) => {
                let n = *n as usize;
                if closed_len + 1 < n {
                    return false;
                }
                let ext_val = active_bar.field(extreme_field(*extreme));
                let best = if n <= 1 {
                    ext_val
                } else {
                    let Some(prev_best) = tail_best[stock] else { return false };
                    match extreme {
                        Extreme::High => prev_best.max(ext_val),
                        Extreme::Low => prev_best.min(ext_val),
                    }
                };
                near(*extreme, active_bar.field(BarField::Close), best, *within_pct)
            }
            (Kind::ValueRange { field, min, max }, LineFold::Plain { .. }) => {
                within(Exact::new(false, active_bar.field(*field), stored_exponent(line.period, *field)), *min, *max, 1)
            }
            (Kind::Change { back, min_pct, max_pct }, LineFold::Plain { .. }) => {
                let back = *back as usize;
                if closed_len < back {
                    return false;
                }
                let to = active_bar.field(BarField::Close);
                let from = if back == 0 { to } else { bars.column(BarField::Close).at(closed_range.end - back) };
                within(Exact::new(to < from, to.abs_diff(from) * 100, 0), *min_pct, *max_pct, from)
            }
            (Kind::PriceCompare(rule), LineFold::Plain { .. }) => rule.holds_at(closed_len, |j, field| {
                if j == closed_len { active_bar.field(field) } else { bars.column(field).at(closed_range.start + j) }
            }),
            (Kind::Surge { field, n, times }, LineFold::SurgeTail { tail_sum, .. }) => {
                let n = *n as usize;
                if closed_len < n {
                    return false;
                }
                let Some(before) = tail_sum[stock] else { return false };
                surges(active_bar.field(*field), n, before, *times)
            }
            (Kind::VolumePercent { min_pct }, LineFold::Plain { .. }) => {
                if closed_len < 1 {
                    return false;
                }
                let prev = bars.column(BarField::Volume).at(closed_range.end - 1);
                prev > 0 && Exact::new(false, active_bar.field(BarField::Volume), 2) >= min_pct.times(prev)
            }
            (Kind::VolumePivotBreakout(options), LineFold::PivotTail { tail_pivots, .. }) => {
                let high = bars.column(BarField::High);
                let high_at = |i: usize| if i == closed_len { active_bar.field(BarField::High) } else { high.at(closed_range.start + i) };
                tail_pivots[stock].is_some_and(|pivot| options.breaks_out(closed_len, pivot as usize, high_at, active_bar.field(BarField::Close)))
            }
            (Kind::Indicator(indicator), LineFold::Indicator { spec_count, states, .. }) => {
                let folded_slice = &states[stock * spec_count..(stock + 1) * spec_count];
                let bar = active_bar.to_bar_input(active_cell, indicator.input_mask());
                buf.previews.clear();
                for folded in folded_slice {
                    match folded.preview_values_with(&bar, &mut buf.scratch) {
                        Ok(step) => buf.previews.push(step),
                        Err(e) => {
                            tracing::warn!(error = %e, "봉 열을 지표에 넣지 못해 이 종목의 지표 조건은 맞지 않는 것으로 봅니다");
                            return false;
                        }
                    }
                }
                indicator.eval_preview(folded_slice, &buf.previews, bars, closed_range.end, &active_bar, closed_len > 0)
            }
            _ => unreachable!(),
        }
    }

    pub(crate) fn bytes(&self) -> usize {
        match self {
            LineFold::Plain { last_hits } => size_of::<Self>() + last_hits.capacity() * size_of::<Option<u32>>(),
            LineFold::ExtremeTail { last_hits, tail_best } => {
                size_of::<Self>()
                    + last_hits.capacity() * size_of::<Option<u32>>()
                    + tail_best.capacity() * size_of::<Option<u128>>()
            }
            LineFold::SurgeTail { last_hits, tail_sum } => {
                size_of::<Self>()
                    + last_hits.capacity() * size_of::<Option<u32>>()
                    + tail_sum.capacity() * size_of::<Option<u128>>()
            }
            LineFold::PivotTail { last_hits, tail_pivots } => {
                size_of::<Self>()
                    + last_hits.capacity() * size_of::<Option<u32>>()
                    + tail_pivots.capacity() * size_of::<Option<u32>>()
            }
            LineFold::Indicator { last_hits, states, .. } => {
                let folded_bytes: usize = states.iter().map(Folded::bytes).sum();
                let spare = (states.capacity() - states.len()) * size_of::<Folded>();
                size_of::<Self>() + last_hits.capacity() * size_of::<Option<u32>>() + folded_bytes + spare
            }
        }
    }
}

struct CacheEntry {
    fold: Arc<LineFold>,
    bytes: usize,
    last_used: u64,
}

struct FoldCacheInner {
    max_bytes: usize,
    used_bytes: usize,
    tick: u64,
    entries: HashMap<FoldKey, CacheEntry>,
}

pub(crate) struct FoldCache {
    inner: Mutex<FoldCacheInner>,
}

impl Default for FoldCache {
    fn default() -> FoldCache {
        FoldCache::with_max_bytes(DEFAULT_FOLD_CACHE_BYTES)
    }
}

impl FoldCache {
    pub(crate) fn with_max_bytes(max_bytes: usize) -> FoldCache {
        FoldCache {
            inner: Mutex::new(FoldCacheInner {
                max_bytes,
                used_bytes: 0,
                tick: 0,
                entries: HashMap::new(),
            }),
        }
    }

    pub(crate) fn get_or_build(
        &self,
        edition: &Edition,
        period: CalendarPeriod,
        split_open_bucket: bool,
        line: &Line,
    ) -> Arc<LineFold> {
        let key = FoldKey::of(period, split_open_bucket, line);
        {
            let mut guard = self.inner.lock().expect("접기 캐시 잠금");
            guard.tick += 1;
            let tick = guard.tick;
            if let Some(entry) = guard.entries.get_mut(&key) {
                entry.last_used = tick;
                return entry.fold.clone();
            }
        }
        let built = Arc::new(LineFold::build(edition, period, split_open_bucket, line));
        let bytes = built.bytes();
        let mut guard = self.inner.lock().expect("접기 캐시 잠금");
        guard.tick += 1;
        let tick = guard.tick;
        if let Some(existing) = guard.entries.get_mut(&key) {
            existing.last_used = tick;
            return existing.fold.clone();
        }
        if bytes <= guard.max_bytes {
            while guard.used_bytes + bytes > guard.max_bytes {
                let Some(oldest_key) = guard
                    .entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_used)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                if let Some(removed) = guard.entries.remove(&oldest_key) {
                    guard.used_bytes -= removed.bytes;
                }
            }
            guard.used_bytes += bytes;
            guard.entries.insert(key, CacheEntry { fold: built.clone(), bytes, last_used: tick });
        }
        built
    }

    #[cfg(test)]
    pub(crate) fn entry_count(&self) -> usize {
        self.inner.lock().expect("접기 캐시 잠금").entries.len()
    }

    #[cfg(test)]
    pub(crate) fn used_bytes(&self) -> usize {
        self.inner.lock().expect("접기 캐시 잠금").used_bytes
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use domain::{KstDate, Ohlcv, Price, StockCode, Volume};

    use super::*;
    use crate::api::{Market, RecentBars, ScreenPeriod};
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::store::{DayBar, Store, Write};

    fn test_edition(stocks: usize, bars_per_stock: usize) -> (tempfile::TempDir, Edition) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let start = KstDate::new(2026, 1, 2).unwrap();
        let days: Vec<KstDate> = std::iter::successors(Some(start), |d| Some(d.add_days(1)))
            .filter(|d| !matches!(d.weekday(), domain::Weekday::Sat | domain::Weekday::Sun))
            .take(bars_per_stock)
            .collect();
        let listing: Vec<ScreenerListing> = (0..stocks)
            .map(|i| ScreenerListing {
                code: StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap(),
                name: format!("가상{i}"),
                listed_on: Some(days[0]),
                excludable_as: vec![],
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000),
            })
            .collect();
        store.replace_listing(&listing).unwrap();
        store.extend_calendar(&days).unwrap();
        let price = Price::from_centi(10_000).unwrap();
        let writes: Vec<Write> = listing
            .iter()
            .map(|s| Write::Replace {
                code: s.code,
                bars: days
                    .iter()
                    .map(|&day| DayBar {
                        day,
                        ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(),
                        traded: MillionWon(1),
                    })
                    .collect(),
            })
            .collect();
        store.write(&writes).unwrap();
        store.set_last_day(*days.last().unwrap()).unwrap();
        (dir, Edition::load(&store).unwrap())
    }

    fn pivot_edition(closed: &[(u64, u64)]) -> (tempfile::TempDir, Edition) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let days: Vec<KstDate> = std::iter::successors(Some(KstDate::new(2026, 1, 2).unwrap()), |d| Some(d.add_days(1)))
            .filter(|d| !matches!(d.weekday(), domain::Weekday::Sat | domain::Weekday::Sun))
            .take(closed.len())
            .collect();
        let code = StockCode::parse("100000").unwrap();
        store
            .replace_listing(&[ScreenerListing { code, name: "가상".to_owned(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000) }])
            .unwrap();
        store.extend_calendar(&days).unwrap();
        let bars = days
            .iter()
            .zip(closed)
            .map(|(&day, &(price_centi, volume))| {
                let price = Price::from_centi(price_centi).unwrap();
                DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(volume)).unwrap(), traded: MillionWon(1) }
            })
            .collect();
        store.write(&[Write::Replace { code, bars }]).unwrap();
        store.set_last_day(*days.last().unwrap()).unwrap();
        (dir, Edition::load(&store).unwrap())
    }

    fn pivot_breakout_with_active(closed: &[(u64, u64)], active_high: u64, recent_bars: u64) -> Option<Cell> {
        pivot_breakout_with_options(
            closed,
            active_high,
            active_high,
            recent_bars,
            PivotBreakoutOptions { n: 4, streak: None, within: None, close_min_pct: None, close_max_pct: None },
        )
    }

    fn pivot_breakout_with_options(
        closed: &[(u64, u64)],
        active_high: u64,
        active_close: u64,
        recent_bars: u64,
        options: PivotBreakoutOptions,
    ) -> Option<Cell> {
        let (_dir, edition) = pivot_edition(closed);
        let line = Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(recent_bars).unwrap(),
            kind: Kind::VolumePivotBreakout(options),
        };
        let fold = LineFold::build(&edition, CalendarPeriod::Day, false, &line);
        let active = ActiveBar::from_bar(Bar {
            open: active_close,
            high: active_high,
            low: active_close.min(active_high),
            close: active_close,
            volume: 1,
            traded: 1,
        });
        fold.last_candidate(&edition, false, &line, 0, Some((999, active)), &mut PreviewBuf::default())
    }

    #[test]
    fn active_bar_preview_respects_pivot_breakout_streak_within_and_close_range() {
        let closed = [(1_000, 1), (1_100, 2), (1_200, 3), (10_000, 10), (9_500, 4), (10_500, 20)];
        let options = PivotBreakoutOptions {
            n: 4,
            streak: Some(2),
            within: Some(2),
            close_min_pct: Decimal::of(2.0),
            close_max_pct: Decimal::of(10.0),
        };
        assert_eq!(pivot_breakout_with_options(&closed, 10_600, 10_500, 1, options), Some(999));
        assert_eq!(pivot_breakout_with_options(&closed, 10_600, 10_100, 1, options), None);
        assert_eq!(pivot_breakout_with_options(&closed, 10_600, 11_100, 1, options), None);
        assert_eq!(pivot_breakout_with_options(&closed, 10_000, 10_000, 1, options), None);
        let tight = PivotBreakoutOptions { within: Some(1), ..options };
        assert_eq!(pivot_breakout_with_options(&closed, 10_600, 10_500, 1, tight), None);
    }

    #[test]
    fn today_bar_is_a_breakout_only_when_its_running_high_passes_the_last_closed_pivot_high() {
        let closed = [(1_000, 1), (1_100, 2), (1_200, 3), (2_000, 10), (1_500, 4)];
        assert_eq!(pivot_breakout_with_active(&closed, 2_000, 1), None);
        assert_eq!(pivot_breakout_with_active(&closed, 2_001, 1), Some(999));
        assert_eq!(pivot_breakout_with_active(&closed, 1_900, 1), None);
    }

    #[test]
    fn today_bar_does_not_count_as_its_own_pivot_and_needs_a_closed_pivot() {
        let without_pivot = [(1_000, 1), (1_100, 2), (1_200, 10)];
        assert_eq!(pivot_breakout_with_active(&without_pivot, 1_300, 1), None);
    }

    #[test]
    fn closed_breakouts_stay_visible_only_within_the_recent_bars_counting_today() {
        let closed = [(1_000, 1), (1_100, 2), (1_200, 3), (2_000, 10), (2_500, 4), (1_900, 3)];
        let (_dir, edition) = pivot_edition(&closed);
        let breakout_cell = Cell::from(edition.bars(CalendarPeriod::Day).cells(closed_range_of(&edition, CalendarPeriod::Day, false, 0))[4]);
        assert_eq!(pivot_breakout_with_active(&closed, 1_800, 1), None);
        assert_eq!(pivot_breakout_with_active(&closed, 1_800, 2), None);
        assert_eq!(pivot_breakout_with_active(&closed, 1_800, 3), Some(breakout_cell));
        assert_eq!(pivot_breakout_with_active(&closed, 1_800, 6), Some(breakout_cell));
    }

    #[test]
    fn fold_cache_evicts_least_recently_used_entries_when_byte_cap_is_exceeded() {
        let (_dir, edition) = test_edition(100, 30);
        let line = |n: u32| Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(5).unwrap(),
            kind: Kind::NewExtreme { extreme: Extreme::High, field: BarField::High, n },
        };
        let one_size = LineFold::build(&edition, CalendarPeriod::Day, false, &line(5)).bytes();
        let cache = FoldCache::with_max_bytes(one_size * 2);

        let a = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(5));
        let b = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(10));
        assert_eq!(cache.entry_count(), 2);
        assert_eq!(cache.used_bytes(), one_size * 2);

        let a_again = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(5));
        assert!(Arc::ptr_eq(&a, &a_again));

        let _c = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(15));
        assert_eq!(cache.entry_count(), 2);
        assert!(cache.used_bytes() <= one_size * 2);

        let a_kept = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(5));
        assert!(Arc::ptr_eq(&a, &a_kept));

        let b_rebuilt = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line(10));
        assert!(!Arc::ptr_eq(&b, &b_rebuilt));
    }

    #[test]
    fn fold_cache_returns_entry_without_storing_when_single_entry_exceeds_cap() {
        let (_dir, edition) = test_edition(20, 10);
        let line = Line {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(3).unwrap(),
            kind: Kind::ValueRange { field: BarField::Close, min: None, max: None },
        };
        let cache = FoldCache::with_max_bytes(1);
        let first = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line);
        let second = cache.get_or_build(&edition, CalendarPeriod::Day, false, &line);
        assert_eq!(cache.entry_count(), 0);
        assert_eq!(cache.used_bytes(), 0);
        assert!(!Arc::ptr_eq(&first, &second));
    }
}
