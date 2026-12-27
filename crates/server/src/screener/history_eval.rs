use std::collections::VecDeque;
use std::ops::Range;

use indicators::{Folded, Memory};
use script::stream::{self, Materials};

use super::super::custom::{CustomLine, StockSeries};
use super::super::engine::Cells;
use super::super::exact::Exact;
use super::super::line::{Cell, Kind, Line, PivotWindow, extreme_field, natural_value, near, stored_exponent, surges, within};
use super::super::memory::PeriodBars;
use super::super::memory::fold::{ActiveBar, PreviewBuf, build_bar_input, max_positive_shift};
use crate::api::{BarField, Extreme};

#[derive(Default)]
pub(super) struct PeriodScratch {
    pub(super) indices: Vec<u32>,
    pub(super) active: Vec<ActiveBar>,
    pub(super) active_ready: bool,
}

pub(super) struct PeriodSeries<'a> {
    pub(super) bars: &'a PeriodBars,
    pub(super) range: Range<usize>,
    pub(super) cells: &'a [u32],
}

pub(super) enum EvalTarget<'a> {
    Daily { check_start: usize },
    Higher { indices: &'a [u32], active: &'a [ActiveBar] },
}

#[derive(Clone, Copy)]
enum BarView<'a> {
    Stored(&'a PeriodBars, usize),
    Active(&'a ActiveBar),
}

impl BarView<'_> {
    #[inline]
    fn field(self, field: BarField) -> u128 {
        match self {
            BarView::Stored(bars, abs) => bars.column(field).at(abs),
            BarView::Active(active) => active.field(field),
        }
    }
}

enum CursorMode<'a> {
    Daily { check_start: usize },
    Higher { indices: &'a [u32], active: &'a [ActiveBar], cursor: usize, last_off: usize },
}

struct PeriodCursor<'a> {
    eligible: &'a mut [bool],
    first_bar: usize,
    last_bar: usize,
    hit_start: usize,
    recent_bars: usize,
    last_hit: Option<usize>,
    mode: CursorMode<'a>,
}

impl<'a> PeriodCursor<'a> {
    fn new(eligible: &'a mut [bool], target: EvalTarget<'a>, recent_bars: usize) -> Option<Self> {
        let first_off = eligible.iter().position(|&b| b)?;
        let last_off = eligible.iter().rposition(|&b| b).unwrap();
        let (first_bar, last_bar, mode) = match target {
            EvalTarget::Daily { check_start } => (
                check_start + first_off,
                check_start + last_off,
                CursorMode::Daily { check_start },
            ),
            EvalTarget::Higher { indices, active } => (
                indices[first_off] as usize,
                indices[last_off] as usize,
                CursorMode::Higher { indices, active, cursor: first_off, last_off },
            ),
        };
        Some(Self {
            eligible,
            first_bar,
            last_bar,
            hit_start: first_bar.saturating_sub(recent_bars - 1),
            recent_bars,
            last_hit: None,
            mode,
        })
    }

    #[inline]
    fn clear_before(&mut self, min_bar: usize) {
        match &mut self.mode {
            CursorMode::Daily { check_start } => {
                let end = min_bar.min(self.last_bar + 1);
                for i in self.first_bar..end {
                    self.eligible[i - *check_start] = false;
                }
            }
            CursorMode::Higher { indices, cursor, last_off, .. } => {
                while *cursor <= *last_off && (indices[*cursor] as usize) < min_bar {
                    self.eligible[*cursor] = false;
                    *cursor += 1;
                }
            }
        }
    }

    #[inline]
    fn recent_hit(&self, bar_idx: usize) -> Option<usize> {
        self.last_hit.filter(|&hit| bar_idx - hit < self.recent_bars)
    }

    #[inline]
    fn eval_active_bucket(&mut self, bar_idx: usize, mut preview: impl FnMut(&ActiveBar) -> bool) {
        let covered = self.recent_hit(bar_idx).is_some();
        if let CursorMode::Higher { indices, active, cursor, last_off } = &mut self.mode {
            while *cursor <= *last_off && indices[*cursor] as usize == bar_idx {
                if self.eligible[*cursor] && !covered && !preview(&active[*cursor]) {
                    self.eligible[*cursor] = false;
                }
                *cursor += 1;
            }
        }
    }

    fn match_active_bucket(&mut self, bar_idx: usize, matched: &mut [u32], mut preview: impl FnMut(&ActiveBar) -> bool) {
        let earlier = self.recent_hit(bar_idx);
        if let CursorMode::Higher { indices, active, cursor, last_off } = &mut self.mode {
            while *cursor <= *last_off && indices[*cursor] as usize == bar_idx {
                if self.eligible[*cursor] {
                    match preview(&active[*cursor]).then_some(bar_idx).or(earlier) {
                        Some(at) => matched[*cursor] = at as u32,
                        None => self.eligible[*cursor] = false,
                    }
                }
                *cursor += 1;
            }
        }
    }

    #[inline]
    fn needs_closed_step(&self, bar_idx: usize) -> bool {
        match self.mode {
            CursorMode::Daily { .. } => true,
            CursorMode::Higher { .. } => bar_idx < self.last_bar,
        }
    }

    #[inline]
    fn needs_closed_hit(&self, bar_idx: usize) -> bool {
        match self.mode {
            CursorMode::Daily { .. } => bar_idx >= self.hit_start,
            CursorMode::Higher { .. } => self.recent_bars > 1 && bar_idx >= self.hit_start,
        }
    }

    #[inline]
    fn record_closed_step(&mut self, bar_idx: usize, hit: bool) {
        match self.mode {
            CursorMode::Daily { check_start } => {
                if hit {
                    self.last_hit = Some(bar_idx);
                }
                if bar_idx >= self.first_bar {
                    self.eligible[bar_idx - check_start] &= self.recent_hit(bar_idx).is_some();
                }
            }
            CursorMode::Higher { .. } => {
                if self.recent_bars > 1 && bar_idx >= self.hit_start && hit {
                    self.last_hit = Some(bar_idx);
                }
            }
        }
    }

    #[inline]
    fn eval_bar(
        &mut self,
        bar_idx: usize,
        bars: &PeriodBars,
        range_start: usize,
        mut pred: impl FnMut(BarView<'_>) -> bool,
    ) {
        self.eval_active_bucket(bar_idx, |active| pred(BarView::Active(active)));
        if self.needs_closed_step(bar_idx) && self.needs_closed_hit(bar_idx) {
            let hit = pred(BarView::Stored(bars, range_start + bar_idx));
            self.record_closed_step(bar_idx, hit);
        }
    }
}

pub(super) fn fill_period_indices(
    day_cells: &[u32],
    check_start: usize,
    hi_idx: usize,
    period_cal: &Cells,
    period_cells: &[u32],
    out: &mut Vec<u32>,
) {
    out.clear();
    if check_start >= hi_idx {
        return;
    }
    let first_bucket = period_cal.of_day[day_cells[check_start] as usize] as u32;
    let mut cursor = period_cells.partition_point(|&c| c < first_bucket);
    for &day_cell in &day_cells[check_start..hi_idx] {
        let bucket = period_cal.of_day[day_cell as usize] as u32;
        while period_cells[cursor] < bucket {
            cursor += 1;
        }
        debug_assert_eq!(period_cells[cursor], bucket);
        out.push(cursor as u32);
    }
}

pub(super) fn build_active_bars(
    day_bars: &PeriodBars,
    day_range: Range<usize>,
    day_cells: &[u32],
    period_cal: &Cells,
    check_start: usize,
    hi_idx: usize,
    period: &mut PeriodScratch,
) {
    period.active.clear();
    if check_start >= hi_idx {
        return;
    }
    let start_bucket = period_cal.of_day[day_cells[check_start] as usize];
    let mut prefix_start = check_start;
    while prefix_start > 0 && period_cal.of_day[day_cells[prefix_start - 1] as usize] == start_bucket {
        prefix_start -= 1;
    }
    let mut cur = ActiveBar::from_stored(day_bars, day_range.start + prefix_start);
    for i in (prefix_start + 1)..=check_start {
        cur = cur.joined_stored(day_bars, day_range.start + i);
    }
    period.active.push(cur);
    let mut cur_w = period.indices[0];
    for (off, &w) in period.indices.iter().enumerate().skip(1) {
        let abs = day_range.start + check_start + off;
        if w == cur_w {
            cur = cur.joined_stored(day_bars, abs);
        } else {
            cur = ActiveBar::from_stored(day_bars, abs);
            cur_w = w;
        }
        period.active.push(cur);
    }
}

pub(super) fn apply_line(
    line: &Line,
    series: &PeriodSeries<'_>,
    target: EvalTarget<'_>,
    eligible: &mut [bool],
    window: &mut VecDeque<(usize, u128)>,
    preview_buf: &mut PreviewBuf,
) -> bool {
    let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
    let Some(mut cursor) = PeriodCursor::new(eligible, target, recent_bars) else {
        return false;
    };
    let last_bar = cursor.last_bar;
    let bars = series.bars;
    let range = series.range.clone();
    let cells = series.cells;

    match line.kind {
        Kind::ValueRange { field, min, max } => {
            let exp = stored_exponent(line.period, field);
            for w in cursor.hit_start..=last_bar {
                cursor.eval_bar(w, bars, range.start, |bar| within(Exact::new(false, bar.field(field), exp), min, max, 1));
            }
        }
        Kind::Change { back, min_pct, max_pct } => {
            let col = bars.column(BarField::Close);
            let back = back as usize;
            cursor.clear_before(back);
            let first = cursor.hit_start.max(back);
            for w in first..=last_bar {
                let from = col.at(range.start + w - back);
                cursor.eval_bar(w, bars, range.start, |bar| {
                    let to = bar.field(BarField::Close);
                    within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from)
                });
            }
        }
        Kind::PriceCompare(rule) => {
            let back = rule.back as usize;
            cursor.clear_before(back);
            let first = cursor.hit_start.max(back);
            for w in first..=last_bar {
                cursor.eval_bar(w, bars, range.start, |bar| {
                    rule.holds_at(w, |j, field| if j == w { bar.field(field) } else { bars.column(field).at(range.start + j) })
                });
            }
        }
        Kind::VolumePercent { min_pct } => {
            let col = bars.column(BarField::Volume);
            cursor.clear_before(1);
            let first = cursor.hit_start.max(1);
            for w in first..=last_bar {
                let prev = col.at(range.start + w - 1);
                cursor.eval_bar(w, bars, range.start, |bar| {
                    prev > 0 && Exact::new(false, bar.field(BarField::Volume), 2) >= min_pct.times(prev)
                });
            }
        }
        Kind::Surge { field, n, times } => {
            let col = bars.column(field);
            let n = n as usize;
            cursor.clear_before(n);
            let first = cursor.hit_start.max(n);
            if first <= last_bar {
                let mut before: u128 = (first - n..first).map(|j| col.at(range.start + j)).sum();
                for w in first..=last_bar {
                    if w > first {
                        before = before + col.at(range.start + w - 1) - col.at(range.start + w - 1 - n);
                    }
                    cursor.eval_bar(w, bars, range.start, |bar| {
                        surges(bar.field(field), n, before, times)
                    });
                }
            }
        }
        Kind::NewExtreme { extreme, field, n } => {
            let col = bars.column(field);
            let n = n as usize;
            let scan_start = cursor.hit_start.saturating_sub(n - 1);
            let outlasts = |older: u128, newer: u128| match extreme {
                Extreme::High => older > newer,
                Extreme::Low => older < newer,
            };
            window.clear();
            for w in scan_start..=last_bar {
                while window.front().is_some_and(|&(j, _)| w - j >= n) {
                    window.pop_front();
                }
                cursor.eval_bar(w, bars, range.start, |bar| {
                    if w + 1 < n {
                        return false;
                    }
                    if n <= 1 {
                        return true;
                    }
                    let val = bar.field(field);
                    match extreme {
                        Extreme::High => val >= window[0].1,
                        Extreme::Low => val <= window[0].1,
                    }
                });
                if w < last_bar {
                    let val = col.at(range.start + w);
                    while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                        window.pop_back();
                    }
                    window.push_back((w, val));
                }
            }
        }
        Kind::NearExtreme { extreme, n, within_pct } => {
            let ext_field = extreme_field(extreme);
            let ext_col = bars.column(ext_field);
            let n = n as usize;
            let scan_start = cursor.hit_start.saturating_sub(n - 1);
            let outlasts = |older: u128, newer: u128| match extreme {
                Extreme::High => older > newer,
                Extreme::Low => older < newer,
            };
            window.clear();
            for w in scan_start..=last_bar {
                while window.front().is_some_and(|&(j, _)| w - j >= n) {
                    window.pop_front();
                }
                cursor.eval_bar(w, bars, range.start, |bar| {
                    if w + 1 < n {
                        return false;
                    }
                    let ext_val = bar.field(ext_field);
                    let best = if n <= 1 {
                        ext_val
                    } else {
                        match extreme {
                            Extreme::High => window[0].1.max(ext_val),
                            Extreme::Low => window[0].1.min(ext_val),
                        }
                    };
                    near(extreme, bar.field(BarField::Close), best, within_pct)
                });
                if w < last_bar {
                    let val = ext_col.at(range.start + w);
                    while window.back().is_some_and(|&(_, prev)| !outlasts(prev, val)) {
                        window.pop_back();
                    }
                    window.push_back((w, val));
                }
            }
        }
        Kind::VolumePivotBreakout(options) => {
            let volume_col = bars.column(BarField::Volume);
            let high_col = bars.column(BarField::High);
            let mut pivots = PivotWindow::default();
            for w in cursor.hit_start.saturating_sub(options.n as usize - 1)..=last_bar {
                pivots.slide_to(&options, w, |j| volume_col.at(range.start + j));
                let pivot = pivots.pivot_for(&options, w);
                cursor.eval_bar(w, bars, range.start, |bar| {
                    let high_at = |j: usize| if j == w { bar.field(BarField::High) } else { high_col.at(range.start + j) };
                    pivot.is_some_and(|p| options.breaks_out(w, p, high_at, bar.field(BarField::Close)))
                });
            }
        }
        Kind::Indicator(ref ind) => {
            let specs = ind.specs();
            let reads_before = ind.reads_the_bar_before();
            let checked_before = ind.bars_checked_before();
            let mask = ind.input_mask();
            let first_read = cursor.hit_start.saturating_sub(checked_before);
            let mut froms = Vec::with_capacity(specs.len());
            let mut folded = Vec::with_capacity(specs.len());
            let mut min_from = cursor.first_bar;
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
            let mut ok = true;
            for (w, &cell) in cells.iter().enumerate().take(last_bar + 1).skip(min_from) {
                let t = Cell::from(cell);
                cursor.eval_active_bucket(w, |active| {
                    let bar = active.to_bar_input(t, mask);
                    preview_buf.previews.clear();
                    for f in &folded {
                        match f.preview_values_with(&bar, &mut preview_buf.scratch) {
                            Ok(step) => preview_buf.previews.push(step),
                            Err(_) => return false,
                        }
                    }
                    ind.eval_preview(&folded, &preview_buf.previews, bars, range.start + w, active, w > 0)
                });
                if cursor.needs_closed_step(w) {
                    let abs = range.start + w;
                    let bar = build_bar_input(t, mask, |field| bars.column(field).at(abs));
                    for (k, f) in folded.iter_mut().enumerate() {
                        if w >= froms[k] && f.push_confirmed_values(&bar).is_err() {
                            ok = false;
                            break;
                        }
                    }
                    if !ok {
                        break;
                    }
                    if cursor.needs_closed_hit(w) {
                        cursor.record_closed_step(w, ind.eval_confirmed(&folded, bars, abs, w > 0));
                    }
                }
            }
            if !ok {
                eligible.fill(false);
                return false;
            }
        }
        Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => {
            eligible.fill(false);
            return false;
        }
    }

    eligible.iter().any(|&b| b)
}

fn stream_bar(t: f64, stored: impl Fn(BarField) -> u128) -> stream::Bar {
    let natural = |field: BarField| natural_value(field, stored(field), false);
    stream::Bar {
        t,
        open: natural(BarField::Open),
        high: natural(BarField::High),
        low: natural(BarField::Low),
        close: natural(BarField::Close),
        volume: natural(BarField::Volume),
        value: natural(BarField::TradedValue),
        materials: Materials::default(),
    }
}

pub(super) fn apply_custom_daily(
    custom: &CustomLine,
    series: &StockSeries,
    check_start: usize,
    eligible: &mut [bool],
    matched: &mut [u32],
) -> bool {
    let recent_bars = usize::try_from(custom.recent_bars).unwrap_or(usize::MAX);
    let Some(mut cursor) = PeriodCursor::new(eligible, EvalTarget::Daily { check_start }, recent_bars) else {
        return false;
    };
    let column = custom.judge.column(series.bars());
    for (w, &hit) in column.iter().enumerate().take(cursor.last_bar + 1).skip(cursor.hit_start) {
        cursor.record_closed_step(w, hit);
        if w >= cursor.first_bar
            && let Some(at) = cursor.recent_hit(w)
        {
            matched[w - check_start] = at as u32;
        }
    }
    eligible.iter().any(|&b| b)
}

pub(super) fn apply_custom_higher(
    custom: &CustomLine,
    series: &PeriodSeries<'_>,
    bar_times: &[f64],
    period: &PeriodScratch,
    eligible: &mut [bool],
    matched: &mut [u32],
) -> bool {
    let recent_bars = usize::try_from(custom.recent_bars).unwrap_or(usize::MAX);
    let target = EvalTarget::Higher { indices: &period.indices, active: &period.active };
    let Some(mut cursor) = PeriodCursor::new(eligible, target, recent_bars) else {
        return false;
    };
    let mut run = custom.judge.start();
    for (w, &cell) in series.cells.iter().enumerate().take(cursor.last_bar + 1) {
        let t = bar_times[cell as usize];
        cursor.match_active_bucket(w, matched, |active| run.preview(stream_bar(t, |field| active.field(field))));
        if w < cursor.last_bar && run.push(stream_bar(t, |field| series.bars.column(field).at(series.range.start + w))) {
            cursor.last_hit = Some(w);
        }
    }
    eligible.iter().any(|&b| b)
}
