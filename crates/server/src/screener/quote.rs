use std::cmp::Ordering;
use std::num::NonZeroU32;

use super::exact::{Decimal, Exact};
use crate::api::{Direction, QuoteTotalsMode, QuoteWallSide, QuoteWallTest};

const KST_OFFSET_SECS: i64 = 9 * 3600;
const DAY_SECS: i64 = 86_400;

pub(super) fn kst_day_index(unix_sec: i64) -> i64 {
    (unix_sec + KST_OFFSET_SECS).div_euclid(DAY_SECS)
}

fn meets_min_total_won(tot_ask: u32, tot_bid: u32, close_won: u32, min_total_won: Option<u64>) -> bool {
    min_total_won.is_none_or(|min_won| {
        let approx_won = (u128::from(tot_ask) + u128::from(tot_bid)) * u128::from(close_won);
        approx_won >= u128::from(min_won)
    })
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum QuoteRatioRule {
    Range { min: Option<Decimal>, max: Option<Decimal> },
    Breakout { value: Decimal, direction: Direction },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct QuoteRatioSpec {
    pub(super) rule: QuoteRatioRule,
    pub(super) min_total_won: Option<u64>,
    pub(super) streak: Option<NonZeroU32>,
}

impl QuoteRatioSpec {
    pub(super) const fn needed_bars(self) -> i64 {
        let streak = match self.streak {
            Some(n) => n.get() as i64,
            None => 1,
        };
        match self.rule {
            QuoteRatioRule::Range { .. } => streak,
            QuoteRatioRule::Breakout { .. } => streak + 1,
        }
    }

    pub(super) const fn needs_day_prefix(self) -> bool {
        matches!(self.rule, QuoteRatioRule::Breakout { .. }) || self.streak.is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum QuoteRatioBar {
    Unavailable,
    Zero,
    Positive { ask: u32, bid: u32 },
    Infinite,
}

pub(super) fn quote_ratio_bar(
    tot_ask: u32,
    tot_bid: u32,
    close_won: u32,
    min_total_won: Option<u64>,
) -> QuoteRatioBar {
    if (tot_ask == 0 && tot_bid == 0) || !meets_min_total_won(tot_ask, tot_bid, close_won, min_total_won) {
        return QuoteRatioBar::Unavailable;
    }
    if tot_bid == 0 {
        QuoteRatioBar::Infinite
    } else if tot_ask == 0 {
        QuoteRatioBar::Zero
    } else {
        QuoteRatioBar::Positive { ask: tot_ask, bid: tot_bid }
    }
}

pub(super) fn cmp_ratio_threshold(bar: QuoteRatioBar, threshold: Decimal) -> Option<Ordering> {
    match bar {
        QuoteRatioBar::Unavailable => None,
        QuoteRatioBar::Zero => Some(Ordering::Less),
        QuoteRatioBar::Infinite => Some(Ordering::Greater),
        QuoteRatioBar::Positive { ask, bid } => {
            Some(Exact::new(false, u128::from(ask), 0).cmp(&threshold.times(u128::from(bid))))
        }
    }
}

pub(super) fn quote_ratio_in_range(bar: QuoteRatioBar, min: Option<Decimal>, max: Option<Decimal>) -> bool {
    if bar == QuoteRatioBar::Unavailable {
        return false;
    }
    let above_min = min.is_none_or(|lo| matches!(cmp_ratio_threshold(bar, lo), Some(Ordering::Equal | Ordering::Greater)));
    let below_max = max.is_none_or(|hi| matches!(cmp_ratio_threshold(bar, hi), Some(Ordering::Less | Ordering::Equal)));
    above_min && below_max
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct QuoteRatioState {
    last_day: Option<i64>,
    last_decidable: Option<QuoteRatioBar>,
    streak_run: u32,
}

impl QuoteRatioState {
    pub(super) fn step(&mut self, day: i64, bar: QuoteRatioBar, spec: QuoteRatioSpec) -> bool {
        if self.last_day != Some(day) {
            self.last_day = Some(day);
            self.last_decidable = None;
            self.streak_run = 0;
        }
        if bar == QuoteRatioBar::Unavailable {
            return false;
        }
        match spec.rule {
            QuoteRatioRule::Range { min, max } => {
                if quote_ratio_in_range(bar, min, max) {
                    self.streak_run = self.streak_run.saturating_add(1);
                    self.streak_run >= spec.streak.map_or(1, NonZeroU32::get)
                } else {
                    self.streak_run = 0;
                    false
                }
            }
            QuoteRatioRule::Breakout { value, direction } => {
                let Some(cur) = cmp_ratio_threshold(bar, value) else {
                    return false;
                };
                let prev = self.last_decidable.and_then(|p| cmp_ratio_threshold(p, value));
                let crossed = match direction {
                    Direction::Up => matches!((prev, cur), (Some(Ordering::Less | Ordering::Equal), Ordering::Greater)),
                    Direction::Down => matches!((prev, cur), (Some(Ordering::Greater | Ordering::Equal), Ordering::Less)),
                };
                let beyond = match direction {
                    Direction::Up => cur == Ordering::Greater,
                    Direction::Down => cur == Ordering::Less,
                };
                self.streak_run = if crossed {
                    1
                } else if self.streak_run > 0 && beyond {
                    self.streak_run.saturating_add(1)
                } else {
                    0
                };
                self.last_decidable = Some(bar);
                match spec.streak {
                    None => crossed,
                    Some(required) => self.streak_run >= required.get(),
                }
            }
        }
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
    if (tot_ask == 0 && tot_bid == 0) || !meets_min_total_won(tot_ask, tot_bid, close_won, min_total_won) {
        return TotalsState::Neutral;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{BarField, RecentBars, ScreenPeriod};
    use crate::screener::line::{Kind, Line, Series};
    use crate::shared_data::QuoteCell;

    fn quote_ratio_series(bars: &[(i64, u32, u32, u32)]) -> Series {
        let mut series = Series::default();
        series.extend_cells(bars.iter().map(|&(t, _, _, _)| t));
        series.column_mut(BarField::Close).extend(bars.iter().map(|&(_, close, _, _)| u128::from(close) * 100));
        for &(_, _, tot_ask, tot_bid) in bars {
            series.push_quote_cell(QuoteCell { tot_ask, tot_bid, ..QuoteCell::EMPTY });
        }
        series
    }

    fn quote_ratio_line(recent_bars: u64, rule: QuoteRatioRule, min_total_won: Option<u64>) -> Line {
        quote_ratio_line_with_streak(recent_bars, rule, min_total_won, None)
    }

    fn quote_ratio_line_with_streak(
        recent_bars: u64,
        rule: QuoteRatioRule,
        min_total_won: Option<u64>,
        streak: Option<u32>,
    ) -> Line {
        Line {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(recent_bars).unwrap(),
            kind: Kind::QuoteRatio(QuoteRatioSpec {
                rule,
                min_total_won,
                streak: streak.map(|n| NonZeroU32::new(n).unwrap()),
            }),
        }
    }

    #[test]
    fn quote_ratio_compares_exact_fractions_without_float_division_rounding() {
        let one_third = quote_ratio_bar(1, 3, 10_000, None);
        assert_eq!(cmp_ratio_threshold(one_third, Decimal::of(0.3333333333333333).unwrap()), Some(Ordering::Greater));
        assert_eq!(cmp_ratio_threshold(one_third, Decimal::of(0.3333333333333334).unwrap()), Some(Ordering::Less));

        let three_halves = quote_ratio_bar(3, 2, 10_000, None);
        assert_eq!(cmp_ratio_threshold(three_halves, Decimal::of(1.5).unwrap()), Some(Ordering::Equal));
        assert_eq!(cmp_ratio_threshold(three_halves, Decimal::of(1.5_f64.next_up()).unwrap()), Some(Ordering::Less));
        assert_eq!(cmp_ratio_threshold(three_halves, Decimal::of(1.5_f64.next_down()).unwrap()), Some(Ordering::Greater));

        assert!(quote_ratio_in_range(three_halves, Decimal::of(1.5), None));
        assert!(quote_ratio_in_range(three_halves, None, Decimal::of(1.5)));
        assert!(quote_ratio_in_range(three_halves, Decimal::of(1.5), Decimal::of(1.5)));
        assert!(!quote_ratio_in_range(three_halves, Decimal::of(1.5_f64.next_up()), None));
        assert!(!quote_ratio_in_range(three_halves, None, Decimal::of(1.5_f64.next_down())));
    }

    #[test]
    fn quote_ratio_handles_zero_infinite_missing_and_min_total_won_edges() {
        let inf = quote_ratio_bar(10_000, 0, 10_000, None);
        assert_eq!(inf, QuoteRatioBar::Infinite);
        assert!(quote_ratio_in_range(inf, Decimal::of(2.0), None));
        assert!(!quote_ratio_in_range(inf, None, Decimal::of(100.0)));
        assert!(!quote_ratio_in_range(inf, Decimal::of(1.0), Decimal::of(100.0)));

        let zero = quote_ratio_bar(0, 10_000, 10_000, None);
        assert_eq!(zero, QuoteRatioBar::Zero);
        assert!(quote_ratio_in_range(zero, None, Decimal::of(0.5)));
        assert!(!quote_ratio_in_range(zero, Decimal::of(0.01), None));
        assert!(!quote_ratio_in_range(zero, Decimal::of(0.01), Decimal::of(0.5)));

        let empty = quote_ratio_bar(0, 0, 10_000, None);
        assert_eq!(empty, QuoteRatioBar::Unavailable);
        assert!(!quote_ratio_in_range(empty, Decimal::of(0.01), None));
        assert!(!quote_ratio_in_range(empty, None, Decimal::of(100.0)));

        assert_eq!(quote_ratio_bar(300, 200, 10_000, Some(5_000_000)), QuoteRatioBar::Positive { ask: 300, bid: 200 });
        assert_eq!(quote_ratio_bar(300, 200, 10_000, Some(5_000_001)), QuoteRatioBar::Unavailable);
        assert_eq!(quote_ratio_bar(500, 0, 10_000, Some(5_000_000)), QuoteRatioBar::Infinite);
        assert_eq!(quote_ratio_bar(500, 0, 10_000, Some(5_000_001)), QuoteRatioBar::Unavailable);
        assert_eq!(quote_ratio_bar(0, 500, 10_000, Some(5_000_000)), QuoteRatioBar::Zero);
        assert_eq!(quote_ratio_bar(0, 500, 10_000, Some(5_000_001)), QuoteRatioBar::Unavailable);
    }

    #[test]
    fn quote_ratio_breakout_enforces_strict_crossing_skips_unavailable_and_resets_across_kst_days() {
        let day1_open = 1_764_633_600_i64;
        let day2_open = day1_open + DAY_SECS;
        assert_ne!(kst_day_index(day1_open), kst_day_index(day2_open));

        let up_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up };
        let down_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Down };

        let exact_prev_up = quote_ratio_series(&[
            (day1_open, 10_000, 200, 100),
            (day1_open + 300, 10_000, 201, 100),
        ]);
        assert_eq!(quote_ratio_line(1, up_rule, None).last_candidate(&exact_prev_up), Some(day1_open + 300));

        let exact_cur_not_up = quote_ratio_series(&[
            (day1_open, 10_000, 100, 100),
            (day1_open + 300, 10_000, 200, 100),
        ]);
        assert_eq!(quote_ratio_line(1, up_rule, None).last_candidate(&exact_cur_not_up), None);

        let exact_prev_down = quote_ratio_series(&[
            (day1_open, 10_000, 200, 100),
            (day1_open + 300, 10_000, 199, 100),
        ]);
        assert_eq!(quote_ratio_line(1, down_rule, None).last_candidate(&exact_prev_down), Some(day1_open + 300));

        let exact_cur_not_down = quote_ratio_series(&[
            (day1_open, 10_000, 300, 100),
            (day1_open + 300, 10_000, 200, 100),
        ]);
        assert_eq!(quote_ratio_line(1, down_rule, None).last_candidate(&exact_cur_not_down), None);

        let skip_unavailable = quote_ratio_series(&[
            (day1_open, 10_000, 100, 100),
            (day1_open + 300, 10_000, 0, 0),
            (day1_open + 600, 10_000, 50, 10),
            (day1_open + 900, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line(1, up_rule, Some(1_000_000)).last_candidate(&skip_unavailable), Some(day1_open + 900));

        let cross_day = quote_ratio_series(&[
            (day1_open, 10_000, 100, 100),
            (day2_open, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line(1, up_rule, None).last_candidate(&cross_day), None);

        let zero_to_inf = quote_ratio_series(&[
            (day1_open, 10_000, 0, 100),
            (day1_open + 300, 10_000, 100, 0),
        ]);
        assert_eq!(quote_ratio_line(1, up_rule, None).last_candidate(&zero_to_inf), Some(day1_open + 300));

        let inf_to_zero = quote_ratio_series(&[
            (day1_open, 10_000, 100, 0),
            (day1_open + 300, 10_000, 0, 100),
        ]);
        assert_eq!(quote_ratio_line(1, down_rule, None).last_candidate(&inf_to_zero), Some(day1_open + 300));
    }

    #[test]
    fn quote_ratio_breakout_streak_up_and_down_and_streak_one_vs_none() {
        let day1 = 1_764_633_600_i64;
        let up_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up };
        let down_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Down };

        let up_bars = [
            (day1, 10_000, 150, 100),
            (day1 + 300, 10_000, 250, 100),
            (day1 + 600, 10_000, 300, 100),
            (day1 + 900, 10_000, 220, 100),
            (day1 + 1200, 10_000, 400, 100),
        ];
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&up_bars[..3])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&up_bars[..4])), Some(day1 + 900));
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&up_bars)), Some(day1 + 1200));

        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, None).last_candidate(&quote_ratio_series(&up_bars[..2])), Some(day1 + 300));
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, None).last_candidate(&quote_ratio_series(&up_bars[..3])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(1)).last_candidate(&quote_ratio_series(&up_bars[..2])), Some(day1 + 300));
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(1)).last_candidate(&quote_ratio_series(&up_bars[..3])), Some(day1 + 600));

        let down_bars = [
            (day1, 10_000, 200, 100),
            (day1 + 300, 10_000, 150, 100),
            (day1 + 600, 10_000, 100, 100),
            (day1 + 900, 10_000, 50, 100),
            (day1 + 1200, 10_000, 0, 100),
        ];
        assert_eq!(quote_ratio_line_with_streak(1, down_rule, None, Some(3)).last_candidate(&quote_ratio_series(&down_bars[..3])), None);
        assert_eq!(quote_ratio_line_with_streak(1, down_rule, None, Some(3)).last_candidate(&quote_ratio_series(&down_bars[..4])), Some(day1 + 900));
        assert_eq!(quote_ratio_line_with_streak(1, down_rule, None, Some(3)).last_candidate(&quote_ratio_series(&down_bars)), Some(day1 + 1200));
    }

    #[test]
    fn quote_ratio_breakout_streak_resets_on_threshold_touch_reversal_and_rejects_open_already_beyond() {
        let day1 = 1_764_633_600_i64;
        let up_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up };

        let open_beyond = quote_ratio_series(&[
            (day1, 10_000, 300, 100),
            (day1 + 300, 10_000, 350, 100),
            (day1 + 600, 10_000, 400, 100),
            (day1 + 900, 10_000, 500, 100),
        ]);
        assert_eq!(quote_ratio_line_with_streak(4, up_rule, None, Some(3)).last_candidate(&open_beyond), None);
        assert_eq!(quote_ratio_line_with_streak(4, up_rule, None, Some(1)).last_candidate(&open_beyond), None);

        let touch_breaks = [
            (day1, 10_000, 100, 100),
            (day1 + 300, 10_000, 300, 100),
            (day1 + 600, 10_000, 300, 100),
            (day1 + 900, 10_000, 200, 100),
            (day1 + 1200, 10_000, 300, 100),
            (day1 + 1500, 10_000, 300, 100),
            (day1 + 1800, 10_000, 300, 100),
        ];
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&touch_breaks[..4])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&touch_breaks[..5])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&touch_breaks[..6])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&touch_breaks)), Some(day1 + 1800));

        let reverse_breaks = [
            (day1, 10_000, 100, 100),
            (day1 + 300, 10_000, 300, 100),
            (day1 + 600, 10_000, 300, 100),
            (day1 + 900, 10_000, 150, 100),
            (day1 + 1200, 10_000, 300, 100),
            (day1 + 1500, 10_000, 300, 100),
        ];
        assert_eq!(quote_ratio_line_with_streak(6, up_rule, None, Some(3)).last_candidate(&quote_ratio_series(&reverse_breaks)), None);
    }

    #[test]
    fn quote_ratio_range_streak_starts_from_day_open_breaks_out_of_range_and_continues_past_n() {
        let day1 = 1_764_633_600_i64;
        let range_rule = QuoteRatioRule::Range { min: Decimal::of(1.5), max: Decimal::of(3.0) };
        let bars = [
            (day1, 10_000, 200, 100),
            (day1 + 300, 10_000, 150, 100),
            (day1 + 600, 10_000, 300, 100),
            (day1 + 900, 10_000, 250, 100),
            (day1 + 1200, 10_000, 400, 100),
            (day1 + 1500, 10_000, 200, 100),
            (day1 + 1800, 10_000, 200, 100),
        ];
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars[..2])), None);
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars[..3])), Some(day1 + 600));
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars[..4])), Some(day1 + 900));
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars[..5])), None);
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars)), None);
        assert_eq!(quote_ratio_line_with_streak(4, range_rule, None, Some(3)).last_candidate(&quote_ratio_series(&bars)), Some(day1 + 900));
    }

    #[test]
    fn quote_ratio_streak_skips_unavailable_without_counting_or_matching_and_resets_across_kst_days() {
        let day1 = 1_764_633_600_i64;
        let day2 = day1 + DAY_SECS;
        let up_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up };
        let range_rule = QuoteRatioRule::Range { min: Decimal::of(2.0), max: None };

        let with_gaps = [
            (day1, 10_000, 100, 100),
            (day1 + 300, 10_000, 300, 100),
            (day1 + 600, 10_000, 0, 0),
            (day1 + 900, 10_000, 40, 10),
            (day1 + 1200, 10_000, 300, 100),
            (day1 + 1500, 10_000, 300, 100),
            (day1 + 1800, 10_000, 0, 0),
            (day1 + 2100, 10_000, 40, 10),
        ];
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps[..5])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps[..6])), Some(day1 + 1500));
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps[..7])), None);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps)), None);
        assert_eq!(quote_ratio_line_with_streak(3, up_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps)), Some(day1 + 1500));

        assert_eq!(quote_ratio_line_with_streak(1, range_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps[..6])), Some(day1 + 1500));
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps[..7])), None);
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, Some(1_000_000), Some(3)).last_candidate(&quote_ratio_series(&with_gaps)), None);

        let mut missing_quote_series = Series::default();
        missing_quote_series.extend_cells([day1, day1 + 300, day1 + 600, day1 + 900].into_iter());
        missing_quote_series.column_mut(BarField::Close).extend([1_000_000_u128; 4]);
        missing_quote_series.push_quote_cell(QuoteCell { tot_ask: 300, tot_bid: 100, ..QuoteCell::EMPTY });
        missing_quote_series.push_quote_cell(QuoteCell::EMPTY);
        missing_quote_series.push_quote_cell(QuoteCell { tot_ask: 300, tot_bid: 100, ..QuoteCell::EMPTY });
        missing_quote_series.push_quote_cell(QuoteCell { tot_ask: 300, tot_bid: 100, ..QuoteCell::EMPTY });
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&missing_quote_series), Some(day1 + 900));

        let day_reset_normal = quote_ratio_series(&[
            (day1, 10_000, 300, 100),
            (day1 + 300, 10_000, 300, 100),
            (day2, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&day_reset_normal), None);

        let day_reset_with_unavailable_open = quote_ratio_series(&[
            (day1, 10_000, 300, 100),
            (day1 + 300, 10_000, 300, 100),
            (day2, 10_000, 0, 0),
            (day2 + 300, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(3)).last_candidate(&day_reset_with_unavailable_open), None);

        let day_reset_breakout_unavailable_open = quote_ratio_series(&[
            (day1, 10_000, 100, 100),
            (day1 + 300, 10_000, 300, 100),
            (day1 + 600, 10_000, 300, 100),
            (day2, 10_000, 0, 0),
            (day2 + 300, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(3)).last_candidate(&day_reset_breakout_unavailable_open), None);
    }

    #[test]
    fn quote_ratio_streak_counts_earlier_same_day_bars_when_recent_bars_is_smaller_than_streak() {
        let day1 = 1_764_633_600_i64;
        let up_rule = QuoteRatioRule::Breakout { value: Decimal::of(2.0).unwrap(), direction: Direction::Up };
        let range_rule = QuoteRatioRule::Range { min: Decimal::of(2.0), max: None };
        let series = quote_ratio_series(&[
            (day1, 10_000, 100, 100),
            (day1 + 300, 10_000, 300, 100),
            (day1 + 600, 10_000, 300, 100),
            (day1 + 900, 10_000, 300, 100),
            (day1 + 1200, 10_000, 300, 100),
        ]);
        assert_eq!(quote_ratio_line_with_streak(1, up_rule, None, Some(4)).last_candidate(&series), Some(day1 + 1200));
        assert_eq!(quote_ratio_line_with_streak(2, up_rule, None, Some(4)).last_candidate(&series), Some(day1 + 1200));
        assert_eq!(quote_ratio_line_with_streak(1, range_rule, None, Some(4)).last_candidate(&series), Some(day1 + 1200));
        assert_eq!(quote_ratio_line_with_streak(2, range_rule, None, Some(4)).last_candidate(&series), Some(day1 + 1200));
    }
}
