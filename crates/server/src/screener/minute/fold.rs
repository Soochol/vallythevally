use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, RwLock};

use domain::{KstDate, StockCode};
use indicators::{Folded, Memory};

use crate::api::{BarField, Extreme, MinuteBarMode, QuoteTotalsMode, QuoteWallBasis, QuoteWallSide, QuoteWallTest};
use crate::screener::exact::{Decimal, Exact};
use crate::screener::indicator::Indicator;
use crate::screener::line::{Cell, Kind, Line, PivotBreakoutOptions, PivotWindow, extreme_field, near, stored_exponent, surges, within};
use crate::screener::quote::{
    QuoteRatioSpec, QuoteRatioState, QuoteTotalsState, QuoteWallBar, QuoteWallPeak, kst_day_index, quote_ratio_bar, quote_wall_matches,
    totals_state,
};
use crate::screener::memory::fold::{KindKey, PreviewBuf, build_bar_input, max_positive_shift};
use crate::screener::minute::{
    ClosedPeakColumns, ClosedPeriodEdition, ClosedTotalColumns, CompactMinuteBar, MinuteContext, is_today_bar_confirmed_with_quotes, today_midnight_unix,
};
use crate::screener::period::MinutePeriod;
use crate::shared_data::{KrxStockQuoteCells, QuoteCell};

pub(in crate::screener) const DEFAULT_MINUTE_FOLD_CACHE_BYTES: usize = 128 * 1024 * 1024;

fn compact_field(bar: &CompactMinuteBar, field: BarField) -> u128 {
    match field {
        BarField::Open => u128::from(bar.open_won) * 100,
        BarField::High => u128::from(bar.high_won) * 100,
        BarField::Low => u128::from(bar.low_won) * 100,
        BarField::Close => u128::from(bar.close_won) * 100,
        BarField::Volume => u128::from(bar.volume),
        BarField::TradedValue => u128::from(bar.value_won),
    }
}

#[derive(Clone, Copy)]
pub(in crate::screener) struct MinuteBarsView<'a> {
    closed: Option<(&'a ClosedPeriodEdition, usize, usize)>,
    closed_peaks: Option<&'a ClosedPeakColumns>,
    closed_totals: Option<&'a ClosedTotalColumns>,
    today: &'a [CompactMinuteBar],
    today_quotes: Option<&'a KrxStockQuoteCells>,
    period_index: usize,
    include_current_quotes: bool,
    today_midnight: i64,
}

impl<'a> MinuteBarsView<'a> {
    pub(in crate::screener) fn len(&self) -> usize {
        self.closed_len() + self.today.len()
    }

    fn closed_len(&self) -> usize {
        self.closed.map_or(0, |(_, _, len)| len)
    }

    pub(in crate::screener) fn cell_at(&self, i: usize) -> Cell {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.bar_start_at(start + i)
        } else {
            self.today_midnight + i64::from(self.today[i - c_len].minute) * 60
        }
    }

    pub(in crate::screener) fn field_at(&self, i: usize, field: BarField) -> u128 {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.field_at(start + i, field)
        } else {
            compact_field(&self.today[i - c_len], field)
        }
    }

    fn open_won_at(&self, i: usize) -> u32 {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.open_won_at(start + i)
        } else {
            self.today[i - c_len].open_won
        }
    }

    fn high_won_at(&self, i: usize) -> u32 {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.high_won_at(start + i)
        } else {
            self.today[i - c_len].high_won
        }
    }

    fn low_won_at(&self, i: usize) -> u32 {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.low_won_at(start + i)
        } else {
            self.today[i - c_len].low_won
        }
    }

    fn close_won_at(&self, i: usize) -> u32 {
        let c_len = self.closed_len();
        if i < c_len {
            let (ed, start, _) = self.closed.unwrap();
            ed.close_won_at(start + i)
        } else {
            self.today[i - c_len].close_won
        }
    }

    fn peak_at(&self, i: usize, side: QuoteWallSide) -> (u32, u32) {
        let c_len = self.closed_len();
        if i < c_len {
            let Some((_, start, _)) = self.closed else { return (0, 0) };
            let Some(peaks) = self.closed_peaks else { return (0, 0) };
            let idx = start + i;
            match side {
                QuoteWallSide::Ask => (peaks.ask_price_won[idx], peaks.ask_qty[idx]),
                QuoteWallSide::Bid => (peaks.bid_price_won[idx], peaks.bid_qty[idx]),
            }
        } else {
            let Some(quotes) = self.today_quotes else { return (0, 0) };
            let cell = quotes.cell_at(self.period_index, self.today[i - c_len].minute, self.include_current_quotes);
            match side {
                QuoteWallSide::Ask => (cell.ask_price_won, cell.ask_qty),
                QuoteWallSide::Bid => (cell.bid_price_won, cell.bid_qty),
            }
        }
    }

    fn totals_at(&self, i: usize) -> (u32, u32) {
        let c_len = self.closed_len();
        if i < c_len {
            let Some((_, start, _)) = self.closed else { return (0, 0) };
            let Some(totals) = self.closed_totals else { return (0, 0) };
            let idx = start + i;
            (totals.tot_ask[idx], totals.tot_bid[idx])
        } else {
            let Some(quotes) = self.today_quotes else { return (0, 0) };
            let cell = quotes.cell_at(self.period_index, self.today[i - c_len].minute, self.include_current_quotes);
            (cell.tot_ask, cell.tot_bid)
        }
    }

    fn quote_cell_at_today_index(&self, today_idx: usize) -> QuoteCell {
        let Some(quotes) = self.today_quotes else { return QuoteCell::EMPTY };
        quotes.cell_at(self.period_index, self.today[today_idx].minute, self.include_current_quotes)
    }
}

#[derive(Clone, Copy)]
pub(in crate::screener) struct StockMinuteSlices<'a> {
    pub(in crate::screener) closed: Option<(&'a ClosedPeriodEdition, usize, usize)>,
    pub(in crate::screener) closed_peaks: Option<&'a ClosedPeakColumns>,
    pub(in crate::screener) closed_totals: Option<&'a ClosedTotalColumns>,
    pub(in crate::screener) today_confirmed: &'a [CompactMinuteBar],
    pub(in crate::screener) today_unconfirmed: &'a [CompactMinuteBar],
    pub(in crate::screener) today_all: &'a [CompactMinuteBar],
    pub(in crate::screener) today_quotes: Option<&'a KrxStockQuoteCells>,
    pub(in crate::screener) period_index: usize,
    pub(in crate::screener) today_midnight: i64,
    pub(in crate::screener) cutoff_unix: Option<i64>,
}

impl<'a> StockMinuteSlices<'a> {
    pub(in crate::screener) fn of(
        closed_edition: Option<&'a ClosedPeriodEdition>,
        ctx: &'a MinuteContext,
        period: MinutePeriod,
        code: &StockCode,
        cutoff_day: Option<KstDate>,
    ) -> StockMinuteSlices<'a> {
        let cutoff_unix = cutoff_day.map(today_midnight_unix);
        let today_midnight = today_midnight_unix(ctx.today);
        let closed = closed_edition.and_then(|ed| {
            let range = ed.range(code)?;
            let starts = ed.bar_starts(range.clone());
            let lo = cutoff_unix.map_or(0, |cut| starts.partition_point(|&s| s < cut));
            let hi = starts.partition_point(|&s| s < today_midnight);
            (lo < hi).then_some((ed, range.start + lo, hi - lo))
        });
        let closed_bundle = ctx.closed_quotes_for(period);
        let closed_peaks = closed_bundle.and_then(|b| b.peaks.as_deref());
        let closed_totals = closed_bundle.and_then(|b| b.totals.as_deref());
        let today_quotes = ctx
            .quote_live
            .as_ref()
            .filter(|q| q.day == Some(ctx.today))
            .and_then(|q| q.stocks.get(code).map(Arc::as_ref));
        let quote_watermark = ctx.quote_watermark_minute();
        let (today_confirmed, today_unconfirmed, today_all) = if ctx.include_today_bars() {
            let bars = ctx.live.bars(code, period.index());
            let start_lo = match cutoff_unix {
                Some(cut) if cut > today_midnight => {
                    bars.partition_point(|b| today_midnight + i64::from(b.minute) * 60 < cut)
                }
                _ => 0,
            };
            let eligible = &bars[start_lo..];
            let confirmed_end = eligible.partition_point(|b| {
                is_today_bar_confirmed_with_quotes(ctx.today, b.minute, period, ctx.now, quote_watermark, ctx.requires_quotes)
            });
            match ctx.mode {
                MinuteBarMode::Confirmed => (&eligible[..confirmed_end], &eligible[0..0], &eligible[..confirmed_end]),
                MinuteBarMode::Current => (&eligible[..confirmed_end], &eligible[confirmed_end..], eligible),
            }
        } else {
            (&[][..], &[][..], &[][..])
        };
        StockMinuteSlices {
            closed,
            closed_peaks,
            closed_totals,
            today_confirmed,
            today_unconfirmed,
            today_all,
            today_quotes,
            period_index: period.index(),
            today_midnight,
            cutoff_unix,
        }
    }

    pub(in crate::screener) fn total_len(&self) -> usize {
        self.closed_len() + self.today_all.len()
    }

    fn closed_len(&self) -> usize {
        self.closed.map_or(0, |(_, _, len)| len)
    }

    fn view(&self, today: &'a [CompactMinuteBar], include_current_quotes: bool) -> MinuteBarsView<'a> {
        MinuteBarsView {
            closed: self.closed,
            closed_peaks: self.closed_peaks,
            closed_totals: self.closed_totals,
            today,
            today_quotes: self.today_quotes,
            period_index: self.period_index,
            include_current_quotes,
            today_midnight: self.today_midnight,
        }
    }

    fn confirmed_view(&self) -> MinuteBarsView<'a> {
        self.view(self.today_confirmed, false)
    }

    pub(in crate::screener) fn full_view(&self) -> MinuteBarsView<'a> {
        self.view(self.today_all, true)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(in crate::screener) struct MinuteFoldKey {
    daily_generation: u64,
    today: KstDate,
    recent_scope: Option<u64>,
    quote_version_hash: u64,
    kind: KindKey,
}

impl MinuteFoldKey {
    pub(in crate::screener) fn of(daily_generation: u64, today: KstDate, quote_version_hash: u64, line: &Line) -> MinuteFoldKey {
        let recent_scope = match &line.kind {
            Kind::Indicator(ind) if !ind.all_bounded_memory() => None,
            _ => Some(u64::from(line.recent_bars)),
        };
        let effective_quote_hash = match &line.kind {
            Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => quote_version_hash,
            _ => 0,
        };
        MinuteFoldKey {
            daily_generation,
            today,
            recent_scope,
            quote_version_hash: effective_quote_hash,
            kind: KindKey::of(&line.kind),
        }
    }
}

enum StockKindState {
    Plain,
    Extreme(VecDeque<usize>),
    Surge(u128),
    Pivot(PivotWindow),
    Indicator(Vec<Folded>),
    QuoteTotals(QuoteTotalsState),
    QuoteRatio(QuoteRatioState),
}

impl StockKindState {
    fn heap_bytes(&self) -> usize {
        match self {
            StockKindState::Plain | StockKindState::Surge(_) | StockKindState::QuoteTotals(_) | StockKindState::QuoteRatio(_) => 0,
            StockKindState::Extreme(window) => window.capacity() * size_of::<usize>(),
            StockKindState::Pivot(window) => window.heap_bytes(),
            StockKindState::Indicator(folded) => {
                folded.iter().map(Folded::bytes).sum::<usize>()
                    + (folded.capacity() - folded.len()) * size_of::<Folded>()
            }
        }
    }
}

struct StockMinuteFold {
    cutoff_unix: Option<i64>,
    closed_len: usize,
    confirmed_today: usize,
    last_today_bar: Option<CompactMinuteBar>,
    last_today_quote: QuoteCell,
    last_hit: Option<(u32, Cell)>,
    state: StockKindState,
}

fn is_quote_line(line: &Line) -> bool {
    matches!(line.kind, Kind::QuoteWall { .. } | Kind::QuoteTotals { .. } | Kind::QuoteRatio(_))
}

fn last_confirmed_quote(line: &Line, slices: &StockMinuteSlices<'_>) -> QuoteCell {
    if !is_quote_line(line) || slices.today_confirmed.is_empty() {
        return QuoteCell::EMPTY;
    }
    let view = slices.confirmed_view();
    view.quote_cell_at_today_index(slices.today_confirmed.len() - 1)
}

impl StockMinuteFold {
    fn heap_bytes(&self) -> usize {
        self.state.heap_bytes()
    }

    fn is_up_to_date(&self, line: &Line, slices: &StockMinuteSlices<'_>) -> bool {
        self.cutoff_unix == slices.cutoff_unix
            && self.closed_len == slices.closed_len()
            && self.confirmed_today == slices.today_confirmed.len()
            && (self.confirmed_today == 0
                || (self.last_today_bar == Some(slices.today_confirmed[self.confirmed_today - 1])
                    && self.last_today_quote == last_confirmed_quote(line, slices)))
    }

    fn can_advance(&self, line: &Line, slices: &StockMinuteSlices<'_>) -> bool {
        self.cutoff_unix == slices.cutoff_unix
            && self.closed_len == slices.closed_len()
            && slices.today_confirmed.len() >= self.confirmed_today
            && (self.confirmed_today == 0
                || (self.last_today_bar == Some(slices.today_confirmed[self.confirmed_today - 1])
                    && self.last_today_quote == last_confirmed_quote_at(line, slices, self.confirmed_today - 1)))
    }

    fn build(line: &Line, slices: &StockMinuteSlices<'_>) -> StockMinuteFold {
        let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
        let view = slices.confirmed_view();
        let len = view.len();
        let closed_len = slices.closed_len();
        let confirmed_today = slices.today_confirmed.len();
        let last_today_bar = slices.today_confirmed.last().copied();
        let (last_hit, state) = match line.kind {
            Kind::NewExtreme { extreme, field, n } => build_extreme(&view, len, extreme, field, n as usize, None, recent_bars),
            Kind::NearExtreme { extreme, n, within_pct } => {
                build_extreme(&view, len, extreme, extreme_field(extreme), n as usize, Some(within_pct), recent_bars)
            }
            Kind::Surge { field, n, times } => build_surge(&view, len, field, n as usize, times, recent_bars),
            Kind::VolumePivotBreakout(options) => build_volume_pivot_breakout(&view, len, &options, recent_bars),
            Kind::ValueRange { field, min, max } => {
                let recent = len.saturating_sub(recent_bars);
                let exp = stored_exponent(line.period, field);
                let hit = (recent..len)
                    .rev()
                    .find(|&i| within(Exact::new(false, view.field_at(i, field), exp), min, max, 1))
                    .map(|i| (i as u32, view.cell_at(i)));
                (hit, StockKindState::Plain)
            }
            Kind::Change { back, min_pct, max_pct } => {
                let back = back as usize;
                let recent = len.saturating_sub(recent_bars);
                let hit = (recent.max(back)..len)
                    .rev()
                    .find(|&i| {
                        let (from, to) = (view.field_at(i - back, BarField::Close), view.field_at(i, BarField::Close));
                        within(Exact::new(to < from, to.abs_diff(from) * 100, 0), min_pct, max_pct, from)
                    })
                    .map(|i| (i as u32, view.cell_at(i)));
                (hit, StockKindState::Plain)
            }
            Kind::VolumePercent { min_pct } => {
                let recent = len.saturating_sub(recent_bars);
                let hit = (recent.max(1)..len)
                    .rev()
                    .find(|&i| {
                        let prev = view.field_at(i - 1, BarField::Volume);
                        prev > 0 && Exact::new(false, view.field_at(i, BarField::Volume), 2) >= min_pct.times(prev)
                    })
                    .map(|i| (i as u32, view.cell_at(i)));
                (hit, StockKindState::Plain)
            }
            Kind::Indicator(ref ind) => build_indicator(&view, len, ind, recent_bars),
            Kind::PriceCompare(rule) => {
                let hit = (len.saturating_sub(recent_bars)..len)
                    .rev()
                    .find(|&i| rule.holds_at(i, |j, field| view.field_at(j, field)))
                    .map(|i| (i as u32, view.cell_at(i)));
                (hit, StockKindState::Plain)
            }
            Kind::QuoteWall { side, basis, test, min_wall_won } => {
                let recent = len.saturating_sub(recent_bars);
                let start = match basis {
                    QuoteWallBasis::Same => recent,
                    QuoteWallBasis::Previous => recent.max(1),
                };
                let hit = (start..len)
                    .rev()
                    .find(|&i| quote_wall_at(&view, i, side, basis, test, min_wall_won))
                    .map(|i| (i as u32, view.cell_at(i)));
                (hit, StockKindState::Plain)
            }
            Kind::QuoteTotals { mode, min_ratio, min_total_won } => {
                build_quote_totals(&view, len, mode, min_ratio, min_total_won, recent_bars)
            }
            Kind::QuoteRatio(spec) => {
                build_quote_ratio(&view, len, spec, recent_bars)
            }
        };
        StockMinuteFold {
            cutoff_unix: slices.cutoff_unix,
            closed_len,
            confirmed_today,
            last_today_bar,
            last_today_quote: last_confirmed_quote(line, slices),
            last_hit,
            state,
        }
    }

    fn advance(&mut self, line: &Line, slices: &StockMinuteSlices<'_>) {
        let view = slices.confirmed_view();
        let old_len = self.closed_len + self.confirmed_today;
        let new_len = view.len();
        if new_len == old_len {
            return;
        }
        match (&line.kind, &mut self.state) {
            (Kind::NewExtreme { extreme, field, n }, StockKindState::Extreme(window)) => {
                let n = *n as usize;
                for i in old_len..new_len {
                    push_extreme_window(window, &view, i, *field, *extreme, n);
                    if i + 1 >= n && view.field_at(i, *field) == view.field_at(window[0], *field) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::NearExtreme { extreme, n, within_pct }, StockKindState::Extreme(window)) => {
                let n = *n as usize;
                let ext_field = extreme_field(*extreme);
                for i in old_len..new_len {
                    push_extreme_window(window, &view, i, ext_field, *extreme, n);
                    if i + 1 >= n
                        && near(*extreme, view.field_at(i, BarField::Close), view.field_at(window[0], ext_field), *within_pct)
                    {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::Surge { field, n, times }, StockKindState::Surge(tail_sum)) => {
                let n = *n as usize;
                for i in old_len..new_len {
                    let val = view.field_at(i, *field);
                    if i >= n {
                        if surges(val, n, *tail_sum, *times) {
                            self.last_hit = Some((i as u32, view.cell_at(i)));
                        }
                        *tail_sum = *tail_sum + val - view.field_at(i - n, *field);
                    } else {
                        *tail_sum += val;
                    }
                }
            }
            (Kind::VolumePivotBreakout(options), StockKindState::Pivot(window)) => {
                for i in old_len..new_len {
                    if pivot_breakout_at(&view, options, window, i) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                    window.slide_to(options, i + 1, |j| view.field_at(j, BarField::Volume));
                }
            }
            (Kind::ValueRange { field, min, max }, StockKindState::Plain) => {
                let exp = stored_exponent(line.period, *field);
                for i in old_len..new_len {
                    if within(Exact::new(false, view.field_at(i, *field), exp), *min, *max, 1) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::Change { back, min_pct, max_pct }, StockKindState::Plain) => {
                let back = *back as usize;
                for i in old_len.max(back)..new_len {
                    let (from, to) = (view.field_at(i - back, BarField::Close), view.field_at(i, BarField::Close));
                    if within(Exact::new(to < from, to.abs_diff(from) * 100, 0), *min_pct, *max_pct, from) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::PriceCompare(rule), StockKindState::Plain) => {
                for i in old_len..new_len {
                    if rule.holds_at(i, |j, field| view.field_at(j, field)) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::VolumePercent { min_pct }, StockKindState::Plain) => {
                for i in old_len.max(1)..new_len {
                    let prev = view.field_at(i - 1, BarField::Volume);
                    if prev > 0 && Exact::new(false, view.field_at(i, BarField::Volume), 2) >= min_pct.times(prev) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::Indicator(ind), StockKindState::Indicator(folded)) => {
                let mask = ind.input_mask();
                for i in old_len..new_len {
                    let bar = build_bar_input(view.cell_at(i), mask, |f| view.field_at(i, f));
                    let mut ok = true;
                    for f in folded.iter_mut() {
                        if let Err(e) = f.push_confirmed_values(&bar) {
                            tracing::warn!(error = %e, "봉 열을 지표에 넣지 못해 이 종목의 지표 조건은 맞지 않는 것으로 봅니다");
                            ok = false;
                            break;
                        }
                    }
                    if !ok {
                        let reads_before = ind.reads_the_bar_before();
                        *folded = ind.specs().iter().map(|s| Folded::new(s, max_positive_shift(s) + usize::from(reads_before) + 1)).collect();
                        self.last_hit = None;
                        break;
                    }
                    if ind.eval_confirmed_with(folded, i > 0, |bf, off| view.field_at(i - off, bf)) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::QuoteWall { side, basis, test, min_wall_won }, StockKindState::Plain) => {
                let start = match basis {
                    QuoteWallBasis::Same => old_len,
                    QuoteWallBasis::Previous => old_len.max(1),
                };
                for i in start..new_len {
                    if quote_wall_at(&view, i, *side, *basis, *test, *min_wall_won) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::QuoteTotals { mode, min_ratio, min_total_won }, StockKindState::QuoteTotals(state)) => {
                for i in old_len..new_len {
                    let (tot_ask, tot_bid) = view.totals_at(i);
                    let bar_state = totals_state(tot_ask, tot_bid, view.close_won_at(i), *min_ratio, *min_total_won);
                    if state.step(kst_day_index(view.cell_at(i)), bar_state, *mode) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            (Kind::QuoteRatio(spec), StockKindState::QuoteRatio(state)) => {
                for i in old_len..new_len {
                    let (tot_ask, tot_bid) = view.totals_at(i);
                    let bar = quote_ratio_bar(tot_ask, tot_bid, view.close_won_at(i), spec.min_total_won);
                    if state.step(kst_day_index(view.cell_at(i)), bar, *spec) {
                        self.last_hit = Some((i as u32, view.cell_at(i)));
                    }
                }
            }
            _ => unreachable!(),
        }
        self.confirmed_today = slices.today_confirmed.len();
        self.last_today_bar = slices.today_confirmed.last().copied();
        self.last_today_quote = last_confirmed_quote(line, slices);
    }

    fn evaluate(&self, line: &Line, slices: &StockMinuteSlices<'_>, buf: &mut PreviewBuf) -> Option<Cell> {
        let total_len = slices.total_len();
        if total_len == 0 {
            return None;
        }
        let recent_bars = usize::try_from(u64::from(line.recent_bars)).unwrap_or(usize::MAX);
        let recent = total_len.saturating_sub(recent_bars);
        let unconfirmed_len = slices.today_unconfirmed.len();
        if unconfirmed_len > 0 {
            let full = slices.full_view();
            let confirmed_len = self.closed_len + self.confirmed_today;
            if let Some(cell) = self.preview_unconfirmed(line, &full, confirmed_len, unconfirmed_len, recent, buf) {
                return Some(cell);
            }
        }
        self.last_hit.filter(|&(i, _)| (i as usize) >= recent).map(|(_, cell)| cell)
    }

    fn preview_unconfirmed(
        &self,
        line: &Line,
        full: &MinuteBarsView<'_>,
        confirmed_len: usize,
        unconfirmed_len: usize,
        recent: usize,
        buf: &mut PreviewBuf,
    ) -> Option<Cell> {
        match (&line.kind, &self.state) {
            (Kind::NewExtreme { extreme, field, n }, StockKindState::Extreme(window)) => {
                let n = *n as usize;
                if unconfirmed_len == 1 {
                    let i = confirmed_len;
                    if i + 1 < n {
                        return None;
                    }
                    if n <= 1 {
                        return Some(full.cell_at(i));
                    }
                    let prev_idx = window.iter().copied().find(|&j| i - j < n)?;
                    let prev_best = full.field_at(prev_idx, *field);
                    let val = full.field_at(i, *field);
                    let hits = match extreme {
                        Extreme::High => val >= prev_best,
                        Extreme::Low => val <= prev_best,
                    };
                    hits.then(|| full.cell_at(i))
                } else {
                    let mut tmp = window.clone();
                    let mut hit = None;
                    for i in confirmed_len..confirmed_len + unconfirmed_len {
                        push_extreme_window(&mut tmp, full, i, *field, *extreme, n);
                        if i >= recent && i + 1 >= n && full.field_at(i, *field) == full.field_at(tmp[0], *field) {
                            hit = Some(full.cell_at(i));
                        }
                    }
                    hit
                }
            }
            (Kind::NearExtreme { extreme, n, within_pct }, StockKindState::Extreme(window)) => {
                let n = *n as usize;
                let ext_field = extreme_field(*extreme);
                if unconfirmed_len == 1 {
                    let i = confirmed_len;
                    if i + 1 < n {
                        return None;
                    }
                    let ext_val = full.field_at(i, ext_field);
                    let best = if n <= 1 {
                        ext_val
                    } else {
                        let prev_idx = window.iter().copied().find(|&j| i - j < n)?;
                        let prev_best = full.field_at(prev_idx, ext_field);
                        match extreme {
                            Extreme::High => prev_best.max(ext_val),
                            Extreme::Low => prev_best.min(ext_val),
                        }
                    };
                    near(*extreme, full.field_at(i, BarField::Close), best, *within_pct).then(|| full.cell_at(i))
                } else {
                    let mut tmp = window.clone();
                    let mut hit = None;
                    for i in confirmed_len..confirmed_len + unconfirmed_len {
                        push_extreme_window(&mut tmp, full, i, ext_field, *extreme, n);
                        if i >= recent
                            && i + 1 >= n
                            && near(*extreme, full.field_at(i, BarField::Close), full.field_at(tmp[0], ext_field), *within_pct)
                        {
                            hit = Some(full.cell_at(i));
                        }
                    }
                    hit
                }
            }
            (Kind::Surge { field, n, times }, StockKindState::Surge(tail_sum)) => {
                let n = *n as usize;
                let mut sum = *tail_sum;
                let mut hit = None;
                for i in confirmed_len..confirmed_len + unconfirmed_len {
                    let val = full.field_at(i, *field);
                    if i >= n {
                        if i >= recent && surges(val, n, sum, *times) {
                            hit = Some(full.cell_at(i));
                        }
                        sum = sum + val - full.field_at(i - n, *field);
                    } else {
                        sum += val;
                    }
                }
                hit
            }
            (Kind::VolumePivotBreakout(options), StockKindState::Pivot(window)) => {
                if unconfirmed_len == 1 {
                    return pivot_breakout_at(full, options, window, confirmed_len).then(|| full.cell_at(confirmed_len));
                }
                let mut tmp = window.clone();
                let mut hit = None;
                for i in confirmed_len..confirmed_len + unconfirmed_len {
                    if i >= recent && pivot_breakout_at(full, options, &tmp, i) {
                        hit = Some(full.cell_at(i));
                    }
                    tmp.slide_to(options, i + 1, |j| full.field_at(j, BarField::Volume));
                }
                hit
            }
            (Kind::ValueRange { field, min, max }, StockKindState::Plain) => {
                let exp = stored_exponent(line.period, *field);
                (confirmed_len.max(recent)..confirmed_len + unconfirmed_len)
                    .rev()
                    .find(|&i| within(Exact::new(false, full.field_at(i, *field), exp), *min, *max, 1))
                    .map(|i| full.cell_at(i))
            }
            (Kind::Change { back, min_pct, max_pct }, StockKindState::Plain) => {
                let back = *back as usize;
                (confirmed_len.max(recent).max(back)..confirmed_len + unconfirmed_len)
                    .rev()
                    .find(|&i| {
                        let (from, to) = (full.field_at(i - back, BarField::Close), full.field_at(i, BarField::Close));
                        within(Exact::new(to < from, to.abs_diff(from) * 100, 0), *min_pct, *max_pct, from)
                    })
                    .map(|i| full.cell_at(i))
            }
            (Kind::PriceCompare(rule), StockKindState::Plain) => (confirmed_len.max(recent)..confirmed_len + unconfirmed_len)
                .rev()
                .find(|&i| rule.holds_at(i, |j, field| full.field_at(j, field)))
                .map(|i| full.cell_at(i)),
            (Kind::VolumePercent { min_pct }, StockKindState::Plain) => {
                (confirmed_len.max(recent).max(1)..confirmed_len + unconfirmed_len)
                    .rev()
                    .find(|&i| {
                        let prev = full.field_at(i - 1, BarField::Volume);
                        prev > 0 && Exact::new(false, full.field_at(i, BarField::Volume), 2) >= min_pct.times(prev)
                    })
                    .map(|i| full.cell_at(i))
            }
            (Kind::Indicator(ind), StockKindState::Indicator(folded)) => {
                let mask = ind.input_mask();
                if unconfirmed_len == 1 {
                    let i = confirmed_len;
                    let cell = full.cell_at(i);
                    let bar = build_bar_input(cell, mask, |f| full.field_at(i, f));
                    buf.previews.clear();
                    for f in folded {
                        match f.preview_values_with(&bar, &mut buf.scratch) {
                            Ok(step) => buf.previews.push(step),
                            Err(e) => {
                                tracing::warn!(error = %e, "봉 열을 지표에 넣지 못해 이 종목의 지표 조건은 맞지 않는 것으로 봅니다");
                                return None;
                            }
                        }
                    }
                    ind.eval_preview_with(folded, &buf.previews, i > 0, |bf, off| full.field_at(i - off, bf))
                        .then_some(cell)
                } else {
                    let mut tmp = folded.clone();
                    let mut hit = None;
                    let last_i = confirmed_len + unconfirmed_len - 1;
                    for i in confirmed_len..last_i {
                        let cell = full.cell_at(i);
                        let bar = build_bar_input(cell, mask, |f| full.field_at(i, f));
                        for f in &mut tmp {
                            if let Err(e) = f.push_confirmed_values(&bar) {
                                tracing::warn!(error = %e, "봉 열을 지표에 넣지 못해 이 종목의 지표 조건은 맞지 않는 것으로 봅니다");
                                return None;
                            }
                        }
                        if i >= recent && ind.eval_confirmed_with(&tmp, i > 0, |bf, off| full.field_at(i - off, bf)) {
                            hit = Some(cell);
                        }
                    }
                    let cell = full.cell_at(last_i);
                    let bar = build_bar_input(cell, mask, |f| full.field_at(last_i, f));
                    buf.previews.clear();
                    for f in &tmp {
                        match f.preview_values_with(&bar, &mut buf.scratch) {
                            Ok(step) => buf.previews.push(step),
                            Err(e) => {
                                tracing::warn!(error = %e, "봉 열을 지표에 넣지 못해 이 종목의 지표 조건은 맞지 않는 것으로 봅니다");
                                return None;
                            }
                        }
                    }
                    if ind.eval_preview_with(&tmp, &buf.previews, last_i > 0, |bf, off| full.field_at(last_i - off, bf)) {
                        hit = Some(cell);
                    }
                    hit
                }
            }
            (Kind::QuoteWall { side, basis, test, min_wall_won }, StockKindState::Plain) => {
                let start = match basis {
                    QuoteWallBasis::Same => confirmed_len.max(recent),
                    QuoteWallBasis::Previous => confirmed_len.max(recent).max(1),
                };
                (start..confirmed_len + unconfirmed_len)
                    .rev()
                    .find(|&i| quote_wall_at(full, i, *side, *basis, *test, *min_wall_won))
                    .map(|i| full.cell_at(i))
            }
            (Kind::QuoteTotals { mode, min_ratio, min_total_won }, StockKindState::QuoteTotals(state)) => {
                let mut tmp = *state;
                let mut hit = None;
                for i in confirmed_len..confirmed_len + unconfirmed_len {
                    let (tot_ask, tot_bid) = full.totals_at(i);
                    let bar_state = totals_state(tot_ask, tot_bid, full.close_won_at(i), *min_ratio, *min_total_won);
                    if tmp.step(kst_day_index(full.cell_at(i)), bar_state, *mode) && i >= recent {
                        hit = Some(full.cell_at(i));
                    }
                }
                hit
            }
            (Kind::QuoteRatio(spec), StockKindState::QuoteRatio(state)) => {
                let mut tmp = *state;
                let mut hit = None;
                for i in confirmed_len..confirmed_len + unconfirmed_len {
                    let (tot_ask, tot_bid) = full.totals_at(i);
                    let bar = quote_ratio_bar(tot_ask, tot_bid, full.close_won_at(i), spec.min_total_won);
                    if tmp.step(kst_day_index(full.cell_at(i)), bar, *spec) && i >= recent {
                        hit = Some(full.cell_at(i));
                    }
                }
                hit
            }
            _ => unreachable!(),
        }
    }
}

fn last_confirmed_quote_at(line: &Line, slices: &StockMinuteSlices<'_>, today_idx: usize) -> QuoteCell {
    if !is_quote_line(line) || today_idx >= slices.today_confirmed.len() {
        return QuoteCell::EMPTY;
    }
    let view = slices.confirmed_view();
    view.quote_cell_at_today_index(today_idx)
}

fn quote_wall_at(
    view: &MinuteBarsView<'_>,
    i: usize,
    side: QuoteWallSide,
    basis: QuoteWallBasis,
    test: QuoteWallTest,
    min_wall_won: Option<u64>,
) -> bool {
    let peak_idx = match basis {
        QuoteWallBasis::Same => i,
        QuoteWallBasis::Previous => i - 1,
    };
    let (peak_price_won, peak_qty) = view.peak_at(peak_idx, side);
    quote_wall_matches(
        side,
        test,
        min_wall_won,
        QuoteWallBar {
            open_won: view.open_won_at(i),
            high_won: view.high_won_at(i),
            low_won: view.low_won_at(i),
        },
        QuoteWallPeak { price_won: peak_price_won, qty: peak_qty },
    )
}

fn build_day_quote_fold(
    view: &MinuteBarsView<'_>,
    len: usize,
    recent_bars: usize,
    needs_day_prefix: bool,
    mut step: impl FnMut(i64, u32, u32, u32) -> bool,
) -> Option<(u32, Cell)> {
    if len == 0 {
        return None;
    }
    let recent = len.saturating_sub(recent_bars);
    let mut scan_start = recent;
    if needs_day_prefix && scan_start > 0 {
        let target_day = kst_day_index(view.cell_at(scan_start));
        while scan_start > 0 && kst_day_index(view.cell_at(scan_start - 1)) == target_day {
            scan_start -= 1;
        }
    }
    let mut last = None;
    for i in scan_start..len {
        let cell = view.cell_at(i);
        let (tot_ask, tot_bid) = view.totals_at(i);
        let matched = step(kst_day_index(cell), tot_ask, tot_bid, view.close_won_at(i));
        if i >= recent && matched {
            last = Some((i as u32, cell));
        }
    }
    last
}

fn build_quote_totals(
    view: &MinuteBarsView<'_>,
    len: usize,
    mode: QuoteTotalsMode,
    min_ratio: Option<Decimal>,
    min_total_won: Option<u64>,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    let mut state = QuoteTotalsState::default();
    let needs_day_prefix = matches!(mode, QuoteTotalsMode::ToBuy | QuoteTotalsMode::ToSell);
    let last = build_day_quote_fold(view, len, recent_bars, needs_day_prefix, |day, tot_ask, tot_bid, close_won| {
        let bar_state = totals_state(tot_ask, tot_bid, close_won, min_ratio, min_total_won);
        state.step(day, bar_state, mode)
    });
    (last, StockKindState::QuoteTotals(state))
}

fn build_quote_ratio(
    view: &MinuteBarsView<'_>,
    len: usize,
    spec: QuoteRatioSpec,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    let mut state = QuoteRatioState::default();
    let needs_day_prefix = spec.needs_day_prefix();
    let last = build_day_quote_fold(view, len, recent_bars, needs_day_prefix, |day, tot_ask, tot_bid, close_won| {
        let bar = quote_ratio_bar(tot_ask, tot_bid, close_won, spec.min_total_won);
        state.step(day, bar, spec)
    });
    (last, StockKindState::QuoteRatio(state))
}

fn push_extreme_window(
    window: &mut VecDeque<usize>,
    view: &MinuteBarsView<'_>,
    i: usize,
    field: BarField,
    extreme: Extreme,
    n: usize,
) {
    let val = view.field_at(i, field);
    let outlasts = |older: u128, newer: u128| match extreme {
        Extreme::High => older > newer,
        Extreme::Low => older < newer,
    };
    while window.back().is_some_and(|&j| !outlasts(view.field_at(j, field), val)) {
        window.pop_back();
    }
    window.push_back(i);
    while window.front().is_some_and(|&j| i - j >= n) {
        window.pop_front();
    }
}

fn build_extreme(
    view: &MinuteBarsView<'_>,
    len: usize,
    extreme: Extreme,
    field: BarField,
    n: usize,
    within_pct: Option<Decimal>,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    let mut window = VecDeque::new();
    let mut last = None;
    if len == 0 {
        return (None, StockKindState::Extreme(window));
    }
    let recent = len.saturating_sub(recent_bars);
    let scan_start = recent.saturating_sub(n.saturating_sub(1));
    for i in scan_start..len {
        push_extreme_window(&mut window, view, i, field, extreme, n);
        if i >= recent && i + 1 >= n {
            let best = view.field_at(window[0], field);
            let hits = match within_pct {
                Some(pct) => near(extreme, view.field_at(i, BarField::Close), best, pct),
                None => view.field_at(i, field) == best,
            };
            if hits {
                last = Some((i as u32, view.cell_at(i)));
            }
        }
    }
    (last, StockKindState::Extreme(window))
}

fn build_surge(
    view: &MinuteBarsView<'_>,
    len: usize,
    field: BarField,
    n: usize,
    times: Decimal,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    if len < n {
        let sum: u128 = (0..len).map(|i| view.field_at(i, field)).sum();
        return (None, StockKindState::Surge(sum));
    }
    let recent = len.saturating_sub(recent_bars);
    let first = recent.max(n);
    if first < len {
        let mut before: u128 = (first - n..first).map(|i| view.field_at(i, field)).sum();
        let mut last = None;
        for i in first..len {
            if i > first {
                before = before + view.field_at(i - 1, field) - view.field_at(i - 1 - n, field);
            }
            let val = view.field_at(i, field);
            if surges(val, n, before, times) {
                last = Some((i as u32, view.cell_at(i)));
            }
        }
        let tail_sum = before + view.field_at(len - 1, field) - view.field_at(len - 1 - n, field);
        (last, StockKindState::Surge(tail_sum))
    } else {
        let sum: u128 = (len - n..len).map(|i| view.field_at(i, field)).sum();
        (None, StockKindState::Surge(sum))
    }
}

fn pivot_breakout_at(view: &MinuteBarsView<'_>, options: &PivotBreakoutOptions, window: &PivotWindow, bar: usize) -> bool {
    window
        .pivot_for(options, bar)
        .is_some_and(|pivot| options.breaks_out(bar, pivot, |i| view.field_at(i, BarField::High), view.field_at(bar, BarField::Close)))
}

fn build_volume_pivot_breakout(
    view: &MinuteBarsView<'_>,
    len: usize,
    options: &PivotBreakoutOptions,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    let mut window = PivotWindow::default();
    let mut last = None;
    let recent = len.saturating_sub(recent_bars);
    for i in 0..len {
        if i >= recent && pivot_breakout_at(view, options, &window, i) {
            last = Some((i as u32, view.cell_at(i)));
        }
        window.slide_to(options, i + 1, |j| view.field_at(j, BarField::Volume));
    }
    (last, StockKindState::Pivot(window))
}

fn build_indicator(
    view: &MinuteBarsView<'_>,
    len: usize,
    ind: &Indicator,
    recent_bars: usize,
) -> (Option<(u32, Cell)>, StockKindState) {
    let specs = ind.specs();
    let reads_before = ind.reads_the_bar_before();
    let checked_before = ind.bars_checked_before();
    let bounded = ind.all_bounded_memory();
    let mask = ind.input_mask();
    let keeps: Vec<usize> = specs.iter().map(|s| max_positive_shift(s) + usize::from(reads_before) + 1).collect();
    let mut folded: Vec<Folded> = specs.iter().zip(&keeps).map(|(s, &k)| Folded::new(s, k)).collect();
    if len == 0 {
        return (None, StockKindState::Indicator(folded));
    }
    let recent_closed = if bounded { len.saturating_sub(recent_bars) } else { 0 };
    let first_read = recent_closed.saturating_sub(checked_before);
    let froms: Vec<usize> = specs
        .iter()
        .map(|spec| match spec.memory() {
            Memory::EveryBar => 0,
            Memory::LastBars(b) => first_read.saturating_sub(b - 1),
        })
        .collect();
    let min_from = froms.iter().copied().min().unwrap_or(0);
    let mut last = None;
    let mut ok = true;
    for i in min_from..len {
        let cell = view.cell_at(i);
        let bar = build_bar_input(cell, mask, |f| view.field_at(i, f));
        for (k, f) in folded.iter_mut().enumerate() {
            if i >= froms[k] && f.push_confirmed_values(&bar).is_err() {
                ok = false;
                break;
            }
        }
        if !ok {
            break;
        }
        if i >= recent_closed && ind.eval_confirmed_with(&folded, i > 0, |bf, off| view.field_at(i - off, bf)) {
            last = Some((i as u32, cell));
        }
    }
    if !ok {
        folded = specs.iter().zip(&keeps).map(|(s, &k)| Folded::new(s, k)).collect();
        last = None;
    }
    (last, StockKindState::Indicator(folded))
}

pub(in crate::screener) struct MinuteLineFold {
    stocks: RwLock<MinuteLineFoldInner>,
}

struct MinuteLineFoldInner {
    slots: Vec<Option<StockMinuteFold>>,
    bytes: usize,
}

impl MinuteLineFold {
    fn new(stock_count: usize) -> MinuteLineFold {
        let base_bytes = size_of::<Self>() + stock_count * size_of::<Option<StockMinuteFold>>();
        MinuteLineFold {
            stocks: RwLock::new(MinuteLineFoldInner {
                slots: (0..stock_count).map(|_| None).collect(),
                bytes: base_bytes,
            }),
        }
    }

    pub(in crate::screener) fn evaluate_batch(
        &self,
        line: &Line,
        requests: &[(usize, StockMinuteSlices<'_>)],
        buf: &mut PreviewBuf,
    ) -> Vec<Option<Cell>> {
        let mut results = vec![None; requests.len()];
        let mut stale = Vec::new();
        {
            let guard = self.stocks.read().expect("분봉 접기 읽기 잠금");
            for (pos, &(stock, slices)) in requests.iter().enumerate() {
                if let Some(fold) = guard.slots.get(stock).and_then(Option::as_ref)
                    && fold.is_up_to_date(line, &slices)
                {
                    results[pos] = fold.evaluate(line, &slices, buf);
                } else {
                    stale.push(pos);
                }
            }
            if stale.is_empty() {
                return results;
            }
        }
        let mut guard = self.stocks.write().expect("분봉 접기 쓰기 잠금");
        for pos in stale {
            let (stock, slices) = requests[pos];
            if stock >= guard.slots.len() {
                let extra = stock + 1 - guard.slots.len();
                guard.slots.resize_with(stock + 1, || None);
                guard.bytes += extra * size_of::<Option<StockMinuteFold>>();
            }
            let (old_bytes, new_bytes, result) = {
                let slot = &mut guard.slots[stock];
                let old_bytes = slot.as_ref().map_or(0, StockMinuteFold::heap_bytes);
                match slot {
                    Some(existing) if existing.can_advance(line, &slices) => {
                        existing.advance(line, &slices);
                    }
                    _ => {
                        *slot = Some(StockMinuteFold::build(line, &slices));
                    }
                }
                let new_bytes = slot.as_ref().map_or(0, StockMinuteFold::heap_bytes);
                let result = slot.as_ref().and_then(|fold| fold.evaluate(line, &slices, buf));
                (old_bytes, new_bytes, result)
            };
            guard.bytes = guard.bytes - old_bytes + new_bytes;
            results[pos] = result;
        }
        results
    }

    fn bytes(&self) -> usize {
        self.stocks.read().expect("분봉 접기 읽기 잠금").bytes
    }
}

pub(in crate::screener) fn evaluate_uncached(line: &Line, slices: &StockMinuteSlices<'_>, buf: &mut PreviewBuf) -> Option<Cell> {
    let fold = StockMinuteFold::build(line, slices);
    fold.evaluate(line, slices, buf)
}

struct MinuteCacheEntry {
    fold: Arc<MinuteLineFold>,
    bytes: usize,
    last_used: u64,
}

struct MinuteFoldCacheInner {
    max_bytes: usize,
    used_bytes: usize,
    tick: u64,
    entries: HashMap<MinuteFoldKey, MinuteCacheEntry>,
}

pub(in crate::screener) struct MinuteFoldCache {
    inner: Mutex<MinuteFoldCacheInner>,
}

impl Default for MinuteFoldCache {
    fn default() -> MinuteFoldCache {
        MinuteFoldCache::with_max_bytes(DEFAULT_MINUTE_FOLD_CACHE_BYTES)
    }
}

impl std::fmt::Debug for MinuteFoldCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MinuteFoldCache").finish_non_exhaustive()
    }
}

impl MinuteFoldCache {
    pub(in crate::screener) fn with_max_bytes(max_bytes: usize) -> MinuteFoldCache {
        MinuteFoldCache {
            inner: Mutex::new(MinuteFoldCacheInner {
                max_bytes,
                used_bytes: 0,
                tick: 0,
                entries: HashMap::new(),
            }),
        }
    }

    pub(in crate::screener) fn get_or_create(
        &self,
        daily_generation: u64,
        today: KstDate,
        quote_version_hash: u64,
        line: &Line,
        stock_count: usize,
    ) -> (MinuteFoldKey, Arc<MinuteLineFold>) {
        let key = MinuteFoldKey::of(daily_generation, today, quote_version_hash, line);
        let mut guard = self.inner.lock().expect("분봉 접기 캐시 잠금");
        guard.tick += 1;
        let tick = guard.tick;
        if let Some(entry) = guard.entries.get_mut(&key) {
            entry.last_used = tick;
            return (key, entry.fold.clone());
        }
        let fold = Arc::new(MinuteLineFold::new(stock_count));
        let bytes = size_of::<MinuteLineFold>() + stock_count * size_of::<Option<StockMinuteFold>>();
        if bytes <= guard.max_bytes {
            evict_to_fit(&mut guard, bytes, None);
            guard.used_bytes += bytes;
            guard.entries.insert(key.clone(), MinuteCacheEntry { fold: fold.clone(), bytes, last_used: tick });
        }
        (key, fold)
    }

    pub(in crate::screener) fn record_bytes(&self, key: &MinuteFoldKey, fold: &Arc<MinuteLineFold>) {
        let mut guard = self.inner.lock().expect("분봉 접기 캐시 잠금");
        let Some(old_bytes) = guard.entries.get(key).filter(|e| Arc::ptr_eq(&e.fold, fold)).map(|e| e.bytes) else {
            return;
        };
        let new_bytes = fold.bytes();
        if new_bytes == old_bytes {
            return;
        }
        if new_bytes > guard.max_bytes {
            if let Some(removed) = guard.entries.remove(key) {
                guard.used_bytes -= removed.bytes;
            }
            return;
        }
        guard.used_bytes = guard.used_bytes - old_bytes + new_bytes;
        if let Some(entry) = guard.entries.get_mut(key) {
            entry.bytes = new_bytes;
        }
        if guard.used_bytes > guard.max_bytes {
            evict_to_fit(&mut guard, 0, Some(key));
        }
    }

    #[cfg(test)]
    pub(in crate::screener) fn entry_count(&self) -> usize {
        self.inner.lock().expect("분봉 접기 캐시 잠금").entries.len()
    }

    #[cfg(test)]
    pub(in crate::screener) fn used_bytes(&self) -> usize {
        self.inner.lock().expect("분봉 접기 캐시 잠금").used_bytes
    }
}

fn evict_to_fit(guard: &mut MinuteFoldCacheInner, needed: usize, keep: Option<&MinuteFoldKey>) {
    while guard.used_bytes + needed > guard.max_bytes {
        let Some(oldest_key) = guard
            .entries
            .iter()
            .filter(|(k, _)| keep != Some(*k))
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        if let Some(removed) = guard.entries.remove(&oldest_key) {
            guard.used_bytes -= removed.bytes;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use domain::{KstDate, KstTime, StockCode, TimeOfDay};
    use indicators::MaMethod;

    use super::*;
    use crate::api::{MinuteSession, PriceField, RecentBars, ScreenPeriod, ScreenerMinuteBasis, Side};
    use crate::screener::indicator::Indicator;
    use crate::screener::line::{PriceCompareRule, PriceTest};
    use crate::screener::minute::{ClosedStockBars, KrxMinuteSnapshot};
    use crate::shared_data::{MinuteBar, MinuteBook, MinuteInstrument, MinuteVenue};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn time(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
    }

    fn closed_edition(code: StockCode, prev: KstDate, closes: &[u32]) -> ClosedPeriodEdition {
        let base = KstTime::from_kst_civil(prev, TimeOfDay::hms(9, 0, 0).unwrap()).unix();
        let n = closes.len();
        ClosedPeriodEdition::from_stocks(
            MinutePeriod::M5,
            Some(prev),
            [ClosedStockBars {
                code,
                bar_starts: (0..n).map(|i| base + (i as i64) * 300).collect(),
                open_won: closes.to_vec(),
                high_won: closes.iter().map(|&c| c + 10).collect(),
                low_won: closes.iter().map(|&c| c.saturating_sub(10)).collect(),
                close_won: closes.to_vec(),
                volume: vec![1_000; n],
                value_won: closes.iter().map(|&c| u64::from(c) * 1_000).collect(),
            }],
        )
    }

    fn live_snapshot(today: KstDate, code: StockCode, bars: &[(u16, f64, i64)]) -> KrxMinuteSnapshot {
        let book = MinuteBook::new();
        let mut mins = BTreeMap::new();
        for &(m, close, vol) in bars {
            mins.insert(
                m,
                MinuteBar {
                    symbol: code.as_str().to_owned(),
                    instrument: MinuteInstrument::Stock,
                    venue: Some(MinuteVenue::Krx),
                    minute: m,
                    open: close,
                    high: close + 10.0,
                    low: close - 10.0,
                    close,
                    volume: vol,
                    value: (close as i64) * vol,
                    trades: 1,
                    first_sec: u32::from(m) * 60,
                    last_sec: u32::from(m) * 60 + 30,
                },
            );
        }
        book.publish_krx_bars(today, [(code, mins)]);
        book.krx_snapshot()
    }

    fn make_ctx(today: KstDate, now: KstTime, mode: MinuteBarMode, live: KrxMinuteSnapshot, closed: Arc<ClosedPeriodEdition>) -> MinuteContext {
        MinuteContext {
            session: MinuteSession::Open,
            mode,
            now,
            today,
            live,
            closed: vec![(MinutePeriod::M5, closed)],
            requires_quotes: false,
            quote_live: None,
            closed_quotes: Vec::new(),
            basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
        }
    }

    #[test]
    fn incremental_push_confirmed_and_non_mutating_current_preview_track_minute_boundaries() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let closed = Arc::new(closed_edition(code, prev, &[10_000, 10_000, 10_000, 10_000, 10_000]));
        let line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Ema, 3, Side::Above).unwrap()),
        };
        let mut buf = PreviewBuf::default();
        let (_, entry) = closed.fold_cache().get_or_create(1, today, 0, &line, 1);

        let snap1 = live_snapshot(today, code, &[(540, 10_000.0, 1_000), (545, 11_000.0, 1_000)]);
        let ctx_conf = make_ctx(today, time(today, 9, 6, 0), MinuteBarMode::Confirmed, snap1.clone(), closed.clone());
        let slices_conf = StockMinuteSlices::of(Some(&closed), &ctx_conf, MinutePeriod::M5, &code, None);
        assert_eq!(slices_conf.today_confirmed.len(), 1);
        let res_conf = entry.evaluate_batch(&line, &[(0, slices_conf)], &mut buf);
        assert_eq!(res_conf, vec![None]);

        let ctx_curr = make_ctx(today, time(today, 9, 6, 0), MinuteBarMode::Current, snap1, closed.clone());
        let slices_curr = StockMinuteSlices::of(Some(&closed), &ctx_curr, MinutePeriod::M5, &code, None);
        assert_eq!((slices_curr.today_confirmed.len(), slices_curr.today_unconfirmed.len()), (1, 1));
        let res_curr = entry.evaluate_batch(&line, &[(0, slices_curr)], &mut buf);
        assert_eq!(res_curr, vec![Some(today_midnight_unix(today) + 545 * 60)]);

        let snap1_reverted = live_snapshot(today, code, &[(540, 10_000.0, 1_000), (545, 9_000.0, 1_000)]);
        let ctx_rev = make_ctx(today, time(today, 9, 6, 30), MinuteBarMode::Current, snap1_reverted, closed.clone());
        let slices_rev = StockMinuteSlices::of(Some(&closed), &ctx_rev, MinutePeriod::M5, &code, None);
        let res_rev = entry.evaluate_batch(&line, &[(0, slices_rev)], &mut buf);
        assert_eq!(res_rev, vec![None]);

        let snap2 = live_snapshot(today, code, &[(540, 10_000.0, 1_000), (545, 11_000.0, 1_000), (550, 11_500.0, 1_000)]);
        let ctx_next_conf = make_ctx(today, time(today, 9, 10, 15), MinuteBarMode::Confirmed, snap2, closed.clone());
        let slices_next = StockMinuteSlices::of(Some(&closed), &ctx_next_conf, MinutePeriod::M5, &code, None);
        assert_eq!(slices_next.today_confirmed.len(), 2);
        let res_next = entry.evaluate_batch(&line, &[(0, slices_next)], &mut buf);
        assert_eq!(res_next, vec![Some(today_midnight_unix(today) + 545 * 60)]);
    }

    #[test]
    fn minute_price_compare_reaches_back_across_the_day_boundary_through_advance_and_preview() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let closed = Arc::new(closed_edition(code, prev, &[10_000; 5]));
        let line = |recent: u64| Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(recent).unwrap(),
            kind: Kind::PriceCompare(PriceCompareRule { left: BarField::Close, right: BarField::High, back: 1, test: PriceTest::Above }),
        };
        let (last_bar, two_bars) = (line(1), line(2));
        let mut buf = PreviewBuf::default();
        let (_, one) = closed.fold_cache().get_or_create(1, today, 0, &last_bar, 1);
        let (_, two) = closed.fold_cache().get_or_create(1, today, 0, &two_bars, 1);
        let at = |minute: i64| Some(today_midnight_unix(today) + minute * 60);
        type Step<'a> = (&'a [(u16, f64, i64)], u32, u32, MinuteBarMode, Option<i64>, Option<i64>);
        let steps: [Step<'_>; 6] = [
            (&[(540, 10_000.0, 1)], 9, 5, MinuteBarMode::Confirmed, None, None),
            (&[(540, 10_000.0, 1), (545, 10_020.0, 1)], 9, 6, MinuteBarMode::Confirmed, None, None),
            (&[(540, 10_000.0, 1), (545, 10_020.0, 1)], 9, 6, MinuteBarMode::Current, at(545), at(545)),
            (&[(540, 10_000.0, 1), (545, 10_005.0, 1)], 9, 7, MinuteBarMode::Current, None, None),
            (&[(540, 10_000.0, 1), (545, 10_020.0, 1), (550, 10_025.0, 1)], 9, 10, MinuteBarMode::Confirmed, at(545), at(545)),
            (&[(540, 10_000.0, 1), (545, 10_020.0, 1), (550, 10_025.0, 1)], 9, 11, MinuteBarMode::Current, None, at(545)),
        ];
        for (bars, hour, minute, mode, only_last, last_two) in steps {
            let ctx = make_ctx(today, time(today, hour, minute, 15), mode, live_snapshot(today, code, bars), closed.clone());
            let slices = StockMinuteSlices::of(Some(&closed), &ctx, MinutePeriod::M5, &code, None);
            assert_eq!(one.evaluate_batch(&last_bar, &[(0, slices)], &mut buf), vec![only_last], "{hour}:{minute} {mode:?}");
            assert_eq!(two.evaluate_batch(&two_bars, &[(0, slices)], &mut buf), vec![last_two], "{hour}:{minute} {mode:?}");
        }
    }

    #[test]
    fn minute_fold_cache_evicts_lru_entries_when_byte_cap_is_exceeded() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let closed = Arc::new(closed_edition(code, prev, &[10_000; 30]));
        let snap = live_snapshot(today, code, &[(540, 10_100.0, 1_000)]);
        let ctx = make_ctx(today, time(today, 9, 6, 0), MinuteBarMode::Confirmed, snap, closed.clone());
        let slices = StockMinuteSlices::of(Some(&closed), &ctx, MinutePeriod::M5, &code, None);
        let make_line = |period: u16| Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(2).unwrap(),
            kind: Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Sma, period, Side::Above).unwrap()),
        };
        let mut buf = PreviewBuf::default();
        let probe = MinuteLineFold::new(10);
        let _ = probe.evaluate_batch(&make_line(10), &[(0, slices)], &mut buf);
        let one_bytes = probe.bytes();
        let cache = MinuteFoldCache::with_max_bytes(one_bytes * 2 + 64);

        let (k1, e1) = cache.get_or_create(1, today, 0, &make_line(10), 10);
        let _ = e1.evaluate_batch(&make_line(10), &[(0, slices)], &mut buf);
        cache.record_bytes(&k1, &e1);

        let (k2, e2) = cache.get_or_create(1, today, 0, &make_line(12), 10);
        let _ = e2.evaluate_batch(&make_line(12), &[(0, slices)], &mut buf);
        cache.record_bytes(&k2, &e2);
        assert_eq!(cache.entry_count(), 2);

        let (_, e1_again) = cache.get_or_create(1, today, 0, &make_line(10), 10);
        assert!(Arc::ptr_eq(&e1, &e1_again));

        let (k3, e3) = cache.get_or_create(1, today, 0, &make_line(14), 10);
        let _ = e3.evaluate_batch(&make_line(14), &[(0, slices)], &mut buf);
        cache.record_bytes(&k3, &e3);
        assert_eq!(cache.entry_count(), 2);
        assert!(cache.used_bytes() <= one_bytes * 2 + 64);

        let (_, e1_kept) = cache.get_or_create(1, today, 0, &make_line(10), 10);
        assert!(Arc::ptr_eq(&e1, &e1_kept));
        assert!(e1_kept.bytes() > 0);
        let (_, e2_rebuilt) = cache.get_or_create(1, today, 0, &make_line(12), 10);
        assert!(!Arc::ptr_eq(&e2, &e2_rebuilt));
    }

    #[test]
    fn cutoff_day_and_two_unconfirmed_grace_window_rebuilds_and_previews_correctly() {
        let d1 = day(2026, 12, 1);
        let d2 = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let d1_base = KstTime::from_kst_civil(d1, TimeOfDay::hms(9, 0, 0).unwrap()).unix();
        let d2_base = KstTime::from_kst_civil(d2, TimeOfDay::hms(9, 0, 0).unwrap()).unix();
        let closed = Arc::new(ClosedPeriodEdition::from_stocks(
            MinutePeriod::M1,
            Some(d2),
            [ClosedStockBars {
                code,
                bar_starts: vec![d1_base, d1_base + 60, d2_base, d2_base + 60, d2_base + 120],
                open_won: vec![50_000, 50_000, 10_000, 10_000, 10_000],
                high_won: vec![50_100, 50_100, 10_010, 10_010, 10_010],
                low_won: vec![49_900, 49_900, 9_990, 9_990, 9_990],
                close_won: vec![50_000, 50_000, 10_000, 10_000, 10_000],
                volume: vec![1_000; 5],
                value_won: vec![50_000_000, 50_000_000, 10_000_000, 10_000_000, 10_000_000],
            }],
        ));
        let line = Line {
            period: ScreenPeriod::M1,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Sma, 3, Side::Above).unwrap()),
        };
        let snap = live_snapshot(
            today,
            code,
            &[(540, 10_000.0, 1_000), (541, 10_000.0, 1_000), (542, 11_000.0, 1_000)],
        );
        let ctx = MinuteContext {
            session: MinuteSession::Open,
            mode: MinuteBarMode::Current,
            now: time(today, 9, 2, 5),
            today,
            live: snap,
            closed: vec![(MinutePeriod::M1, closed.clone())],
            requires_quotes: false,
            quote_live: None,
            closed_quotes: Vec::new(),
            basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
        };
        let mut buf = PreviewBuf::default();
        let (_, entry) = closed.fold_cache().get_or_create(1, today, 0, &line, 1);

        let no_cut = StockMinuteSlices::of(Some(&closed), &ctx, MinutePeriod::M1, &code, None);
        assert_eq!((no_cut.today_confirmed.len(), no_cut.today_unconfirmed.len()), (1, 2));
        let res_no_cut = entry.evaluate_batch(&line, &[(0, no_cut)], &mut buf);
        assert_eq!(res_no_cut, vec![Some(today_midnight_unix(today) + 542 * 60)]);

        let cut_d2 = StockMinuteSlices::of(Some(&closed), &ctx, MinutePeriod::M1, &code, Some(d2));
        assert_eq!(cut_d2.total_len(), 6);
        let res_cut_d2 = entry.evaluate_batch(&line, &[(0, cut_d2)], &mut buf);
        assert_eq!(res_cut_d2, vec![Some(today_midnight_unix(today) + 542 * 60)]);

        let cut_today = StockMinuteSlices::of(Some(&closed), &ctx, MinutePeriod::M1, &code, Some(today));
        assert_eq!(cut_today.total_len(), 3);
        let res_cut_today = entry.evaluate_batch(&line, &[(0, cut_today)], &mut buf);
        assert_eq!(res_cut_today, vec![Some(today_midnight_unix(today) + 542 * 60)]);

        let ema_line = Line {
            period: ScreenPeriod::M1,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::Indicator(Indicator::ma_position(PriceField::Close, MaMethod::Ema, 5, Side::Above).unwrap()),
        };
        let (_, ema_entry) = closed.fold_cache().get_or_create(1, today, 0, &ema_line, 1);
        let res_ema_no_cut = ema_entry.evaluate_batch(&ema_line, &[(0, no_cut)], &mut buf);
        assert_eq!(res_ema_no_cut, vec![None]);
        let res_ema_cut_d2 = ema_entry.evaluate_batch(&ema_line, &[(0, cut_d2)], &mut buf);
        assert_eq!(res_ema_cut_d2, vec![Some(today_midnight_unix(today) + 542 * 60)]);
    }

    #[test]
    fn minute_pivot_breakout_options_match_across_advance_and_unconfirmed_preview() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let base = KstTime::from_kst_civil(prev, TimeOfDay::hms(9, 0, 0).unwrap()).unix();
        let closed = Arc::new(ClosedPeriodEdition::from_stocks(
            MinutePeriod::M5,
            Some(prev),
            [ClosedStockBars {
                code,
                bar_starts: vec![base, base + 300, base + 600, base + 900],
                open_won: vec![1_000, 1_100, 1_200, 10_000],
                high_won: vec![1_000, 1_100, 1_200, 10_000],
                low_won: vec![1_000, 1_100, 1_200, 9_900],
                close_won: vec![1_000, 1_100, 1_200, 9_950],
                volume: vec![10, 20, 30, 100],
                value_won: vec![10_000, 22_000, 36_000, 1_000_000],
            }],
        ));
        let line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::VolumePivotBreakout(PivotBreakoutOptions {
                n: 4,
                streak: Some(2),
                within: Some(2),
                close_min_pct: Decimal::of(1.0),
                close_max_pct: Decimal::of(10.0),
            }),
        };
        let mut buf = PreviewBuf::default();
        let (_, entry) = closed.fold_cache().get_or_create(1, today, 0, &line, 1);

        let snap1 = live_snapshot(today, code, &[(540, 10_200.0, 200), (545, 10_500.0, 50)]);
        let ctx_curr = make_ctx(today, time(today, 9, 6, 0), MinuteBarMode::Current, snap1.clone(), closed.clone());
        let slices_curr = StockMinuteSlices::of(Some(&closed), &ctx_curr, MinutePeriod::M5, &code, None);
        assert_eq!((slices_curr.today_confirmed.len(), slices_curr.today_unconfirmed.len()), (1, 1));
        assert_eq!(entry.evaluate_batch(&line, &[(0, slices_curr)], &mut buf), vec![Some(today_midnight_unix(today) + 545 * 60)]);

        let ctx_two_unconfirmed = make_ctx(today, time(today, 9, 5, 5), MinuteBarMode::Current, snap1.clone(), closed.clone());
        let slices_two = StockMinuteSlices::of(Some(&closed), &ctx_two_unconfirmed, MinutePeriod::M5, &code, None);
        assert_eq!((slices_two.today_confirmed.len(), slices_two.today_unconfirmed.len()), (0, 2));
        let (_, fresh_entry) = closed.fold_cache().get_or_create(2, today, 0, &line, 1);
        assert_eq!(fresh_entry.evaluate_batch(&line, &[(0, slices_two)], &mut buf), vec![Some(today_midnight_unix(today) + 545 * 60)]);

        let snap2 = live_snapshot(today, code, &[(540, 10_200.0, 200), (545, 10_500.0, 50), (550, 9_800.0, 30)]);
        let ctx_adv = make_ctx(today, time(today, 9, 11, 0), MinuteBarMode::Confirmed, snap2, closed.clone());
        let slices_adv = StockMinuteSlices::of(Some(&closed), &ctx_adv, MinutePeriod::M5, &code, None);
        assert_eq!(slices_adv.today_confirmed.len(), 2);
        assert_eq!(entry.evaluate_batch(&line, &[(0, slices_adv)], &mut buf), vec![Some(today_midnight_unix(today) + 545 * 60)]);
    }

    #[test]
    fn quote_ratio_incremental_fold_matches_full_evaluation_across_day_boundary_advance_and_preview() {
        use crate::api::Direction;
        use crate::screener::minute::{ClosedEditionVersion, ClosedQuoteBundle};
        use crate::shared_data::{CurrentQuoteCellEntry, QuoteCellBook};

        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let closed = Arc::new(closed_edition(code, prev, &[10_000, 10_000]));

        let closed_bundle = ClosedQuoteBundle {
            version: ClosedEditionVersion::default(),
            peaks: None,
            totals: Some(Arc::new(ClosedTotalColumns {
                tot_ask: vec![100, 100].into_boxed_slice(),
                tot_bid: vec![100, 100].into_boxed_slice(),
            })),
        };

        let make_quote_ctx = |now: KstTime, mode: MinuteBarMode, bars: &[(u16, f64, i64)], cells: &[(u16, u32, u32)], current: Option<(u16, u32, u32)>| {
            let live = live_snapshot(today, code, bars);
            let qbook = QuoteCellBook::new();
            let qmap: BTreeMap<u16, QuoteCell> = cells
                .iter()
                .map(|&(m, ask, bid)| (m, QuoteCell { tot_ask: ask, tot_bid: bid, ..QuoteCell::EMPTY }))
                .collect();
            let watermark = cells.iter().map(|&(m, _, _)| m + 1).max();
            let overrides: Vec<_> = current
                .into_iter()
                .map(|(m, ask, bid)| {
                    (
                        code,
                        CurrentQuoteCellEntry::new(
                            m,
                            u32::from(m) * 60 + 30,
                            QuoteCell { tot_ask: ask, tot_bid: bid, ..QuoteCell::EMPTY },
                        ),
                    )
                })
                .collect();
            qbook.publish_cells_with_current(today, watermark, [(code, qmap)], overrides);
            MinuteContext {
                session: MinuteSession::Open,
                mode,
                now,
                today,
                live,
                closed: vec![(MinutePeriod::M5, closed.clone())],
                requires_quotes: true,
                quote_live: Some(qbook.snapshot()),
                closed_quotes: vec![(MinutePeriod::M5, closed_bundle.clone())],
                basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
            }
        };

        let up_line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule: crate::screener::quote::QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up },
                min_total_won: Some(2_000_000),
                streak: None,
            }),
        };
        let range_line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule: crate::screener::quote::QuoteRatioRule::Range { min: Decimal::of(2.0), max: None },
                min_total_won: Some(2_000_000),
                streak: None,
            }),
        };

        let mut buf = PreviewBuf::default();
        let (_, up_fold) = closed.fold_cache().get_or_create(10, today, 1, &up_line, 1);
        let (_, range_fold) = closed.fold_cache().get_or_create(10, today, 1, &range_line, 1);

        let step1_ctx = make_quote_ctx(
            time(today, 9, 5, 15),
            MinuteBarMode::Confirmed,
            &[(540, 10_000.0, 100)],
            &[(544, 300, 100)],
            None,
        );
        let s1 = StockMinuteSlices::of(Some(&closed), &step1_ctx, MinutePeriod::M5, &code, None);
        assert_eq!(up_fold.evaluate_batch(&up_line, &[(0, s1)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&up_line, &s1, &mut buf), None);
        assert_eq!(range_fold.evaluate_batch(&range_line, &[(0, s1)], &mut buf), vec![Some(today_midnight_unix(today) + 540 * 60)]);

        let (_, up_day_prefix_fold) = closed.fold_cache().get_or_create(11, today, 1, &up_line, 1);
        let step2_bars = [(540, 10_000.0, 100), (545, 10_000.0, 100), (550, 10_000.0, 100)];
        let step2_cells_confirmed = [(544, 200, 100), (549, 0, 0)];
        let step2_preview_hit = make_quote_ctx(
            time(today, 9, 10, 15),
            MinuteBarMode::Current,
            &step2_bars,
            &step2_cells_confirmed,
            Some((550, 300, 100)),
        );
        let s2_hit = StockMinuteSlices::of(Some(&closed), &step2_preview_hit, MinutePeriod::M5, &code, None);
        assert_eq!((s2_hit.today_confirmed.len(), s2_hit.today_unconfirmed.len()), (2, 1));
        assert_eq!(
            up_day_prefix_fold.evaluate_batch(&up_line, &[(0, s2_hit)], &mut buf),
            vec![Some(today_midnight_unix(today) + 550 * 60)]
        );
        assert_eq!(evaluate_uncached(&up_line, &s2_hit, &mut buf), Some(today_midnight_unix(today) + 550 * 60));

        let step2_preview_reverted = make_quote_ctx(
            time(today, 9, 10, 20),
            MinuteBarMode::Current,
            &step2_bars,
            &step2_cells_confirmed,
            Some((550, 100, 100)),
        );
        let s2_rev = StockMinuteSlices::of(Some(&closed), &step2_preview_reverted, MinutePeriod::M5, &code, None);
        assert_eq!(up_day_prefix_fold.evaluate_batch(&up_line, &[(0, s2_rev)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&up_line, &s2_rev, &mut buf), None);

        let step3_confirmed = make_quote_ctx(
            time(today, 9, 15, 15),
            MinuteBarMode::Confirmed,
            &step2_bars,
            &[(544, 200, 100), (549, 0, 0), (554, 300, 100)],
            None,
        );
        let s3 = StockMinuteSlices::of(Some(&closed), &step3_confirmed, MinutePeriod::M5, &code, None);
        assert_eq!(s3.today_confirmed.len(), 3);
        assert_eq!(
            up_day_prefix_fold.evaluate_batch(&up_line, &[(0, s3)], &mut buf),
            vec![Some(today_midnight_unix(today) + 550 * 60)]
        );
        assert_eq!(evaluate_uncached(&up_line, &s3, &mut buf), Some(today_midnight_unix(today) + 550 * 60));

        let key_a = MinuteFoldKey::of(1, today, 11, &up_line);
        let key_b = MinuteFoldKey::of(1, today, 22, &up_line);
        assert_ne!(key_a, key_b);
    }

    #[test]
    fn quote_ratio_streak_incremental_fold_matches_uncached_across_build_advance_preview_and_keys() {
        use std::num::NonZeroU32;
        use crate::api::Direction;
        use crate::screener::minute::{ClosedEditionVersion, ClosedQuoteBundle};
        use crate::screener::quote::QuoteRatioRule;
        use crate::shared_data::{CurrentQuoteCellEntry, QuoteCellBook};

        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let closed = Arc::new(closed_edition(code, prev, &[10_000, 10_000, 10_000]));

        let closed_bundle = ClosedQuoteBundle {
            version: ClosedEditionVersion::default(),
            peaks: None,
            totals: Some(Arc::new(ClosedTotalColumns {
                tot_ask: vec![100, 300, 300].into_boxed_slice(),
                tot_bid: vec![100, 100, 100].into_boxed_slice(),
            })),
        };

        let make_quote_ctx = |now: KstTime, mode: MinuteBarMode, bars: &[(u16, f64, i64)], cells: &[(u16, u32, u32)], current: Option<(u16, u32, u32)>| {
            let live = live_snapshot(today, code, bars);
            let qbook = QuoteCellBook::new();
            let qmap: BTreeMap<u16, QuoteCell> = cells
                .iter()
                .map(|&(m, ask, bid)| (m, QuoteCell { tot_ask: ask, tot_bid: bid, ..QuoteCell::EMPTY }))
                .collect();
            let watermark = cells.iter().map(|&(m, _, _)| m + 1).max();
            let overrides: Vec<_> = current
                .into_iter()
                .map(|(m, ask, bid)| {
                    (
                        code,
                        CurrentQuoteCellEntry::new(
                            m,
                            u32::from(m) * 60 + 30,
                            QuoteCell { tot_ask: ask, tot_bid: bid, ..QuoteCell::EMPTY },
                        ),
                    )
                })
                .collect();
            qbook.publish_cells_with_current(today, watermark, [(code, qmap)], overrides);
            MinuteContext {
                session: MinuteSession::Open,
                mode,
                now,
                today,
                live,
                closed: vec![(MinutePeriod::M5, closed.clone())],
                requires_quotes: true,
                quote_live: Some(qbook.snapshot()),
                closed_quotes: vec![(MinutePeriod::M5, closed_bundle.clone())],
                basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
            }
        };

        let breakout_line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule: QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up },
                min_total_won: Some(2_000_000),
                streak: NonZeroU32::new(3),
            }),
        };
        let range_line = Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule: QuoteRatioRule::Range { min: Decimal::of(2.0), max: None },
                min_total_won: Some(2_000_000),
                streak: NonZeroU32::new(3),
            }),
        };

        let mut buf = PreviewBuf::default();
        let (_, breakout_fold) = closed.fold_cache().get_or_create(20, today, 1, &breakout_line, 1);
        let (_, range_fold) = closed.fold_cache().get_or_create(20, today, 1, &range_line, 1);

        let step1_ctx = make_quote_ctx(
            time(today, 9, 5, 15),
            MinuteBarMode::Confirmed,
            &[(540, 10_000.0, 100)],
            &[(544, 300, 100)],
            None,
        );
        let s1 = StockMinuteSlices::of(Some(&closed), &step1_ctx, MinutePeriod::M5, &code, None);
        assert_eq!(breakout_fold.evaluate_batch(&breakout_line, &[(0, s1)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&breakout_line, &s1, &mut buf), None);
        assert_eq!(range_fold.evaluate_batch(&range_line, &[(0, s1)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&range_line, &s1, &mut buf), None);

        let (_, breakout_seq) = closed.fold_cache().get_or_create(21, today, 1, &breakout_line, 1);
        let (_, range_seq) = closed.fold_cache().get_or_create(21, today, 1, &range_line, 1);

        let bars_build = [(540, 10_000.0, 100), (545, 10_000.0, 100), (550, 10_000.0, 100)];
        let cells_build = [(544, 100, 100), (549, 300, 100), (554, 0, 0)];
        let ctx_build = make_quote_ctx(time(today, 9, 15, 15), MinuteBarMode::Confirmed, &bars_build, &cells_build, None);
        let sb = StockMinuteSlices::of(Some(&closed), &ctx_build, MinutePeriod::M5, &code, None);
        assert_eq!(sb.today_confirmed.len(), 3);
        assert_eq!(breakout_seq.evaluate_batch(&breakout_line, &[(0, sb)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&breakout_line, &sb, &mut buf), None);
        assert_eq!(range_seq.evaluate_batch(&range_line, &[(0, sb)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&range_line, &sb, &mut buf), None);

        let bars_adv = [(540, 10_000.0, 100), (545, 10_000.0, 100), (550, 10_000.0, 100), (555, 10_000.0, 100), (560, 10_000.0, 100)];
        let cells_adv = [(544, 100, 100), (549, 300, 100), (554, 0, 0), (559, 300, 100)];

        let ctx_conf_in_progress = make_quote_ctx(
            time(today, 9, 20, 15),
            MinuteBarMode::Confirmed,
            &bars_adv,
            &cells_adv,
            Some((560, 300, 100)),
        );
        let sc = StockMinuteSlices::of(Some(&closed), &ctx_conf_in_progress, MinutePeriod::M5, &code, None);
        assert_eq!((sc.today_confirmed.len(), sc.today_unconfirmed.len()), (4, 0));
        assert_eq!(breakout_seq.evaluate_batch(&breakout_line, &[(0, sc)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&breakout_line, &sc, &mut buf), None);
        assert_eq!(range_seq.evaluate_batch(&range_line, &[(0, sc)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&range_line, &sc, &mut buf), None);

        let ctx_curr_hit = make_quote_ctx(
            time(today, 9, 20, 15),
            MinuteBarMode::Current,
            &bars_adv,
            &cells_adv,
            Some((560, 300, 100)),
        );
        let sp = StockMinuteSlices::of(Some(&closed), &ctx_curr_hit, MinutePeriod::M5, &code, None);
        assert_eq!((sp.today_confirmed.len(), sp.today_unconfirmed.len()), (4, 1));
        let expected_560 = Some(today_midnight_unix(today) + 560 * 60);
        assert_eq!(breakout_seq.evaluate_batch(&breakout_line, &[(0, sp)], &mut buf), vec![expected_560]);
        assert_eq!(evaluate_uncached(&breakout_line, &sp, &mut buf), expected_560);
        assert_eq!(range_seq.evaluate_batch(&range_line, &[(0, sp)], &mut buf), vec![expected_560]);
        assert_eq!(evaluate_uncached(&range_line, &sp, &mut buf), expected_560);

        let ctx_curr_reverted = make_quote_ctx(
            time(today, 9, 20, 30),
            MinuteBarMode::Current,
            &bars_adv,
            &cells_adv,
            Some((560, 150, 100)),
        );
        let sp_rev = StockMinuteSlices::of(Some(&closed), &ctx_curr_reverted, MinutePeriod::M5, &code, None);
        assert_eq!(breakout_seq.evaluate_batch(&breakout_line, &[(0, sp_rev)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&breakout_line, &sp_rev, &mut buf), None);
        assert_eq!(range_seq.evaluate_batch(&range_line, &[(0, sp_rev)], &mut buf), vec![None]);
        assert_eq!(evaluate_uncached(&range_line, &sp_rev, &mut buf), None);

        let cells_confirmed_hit = [(544, 100, 100), (549, 300, 100), (554, 0, 0), (559, 300, 100), (564, 300, 100)];
        let ctx_final = make_quote_ctx(
            time(today, 9, 25, 15),
            MinuteBarMode::Confirmed,
            &bars_adv,
            &cells_confirmed_hit,
            None,
        );
        let sf = StockMinuteSlices::of(Some(&closed), &ctx_final, MinutePeriod::M5, &code, None);
        assert_eq!(sf.today_confirmed.len(), 5);
        assert_eq!(breakout_seq.evaluate_batch(&breakout_line, &[(0, sf)], &mut buf), vec![expected_560]);
        assert_eq!(evaluate_uncached(&breakout_line, &sf, &mut buf), expected_560);
        assert_eq!(range_seq.evaluate_batch(&range_line, &[(0, sf)], &mut buf), vec![expected_560]);
        assert_eq!(evaluate_uncached(&range_line, &sf, &mut buf), expected_560);

        let line_streak = |streak: Option<u32>| Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule: QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up },
                min_total_won: None,
                streak: streak.and_then(NonZeroU32::new),
            }),
        };
        let key_none = MinuteFoldKey::of(1, today, 11, &line_streak(None));
        let key_two = MinuteFoldKey::of(1, today, 11, &line_streak(Some(2)));
        let key_three = MinuteFoldKey::of(1, today, 11, &line_streak(Some(3)));
        assert_ne!(key_none, key_two);
        assert_ne!(key_two, key_three);
        assert_ne!(key_none, key_three);
    }
}
