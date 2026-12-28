use std::collections::{BTreeMap, HashMap};

use domain::{Price, StockCode};

use super::engine::change_rate;
use crate::api::ScreenRankBy;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct RankRule {
    pub(super) by: ScreenRankBy,
    pub(super) within: u32,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct DayFigures {
    pub(super) volume: u64,
    pub(super) traded: u64,
    pub(super) close: Price,
    pub(super) previous: Option<Price>,
}

impl DayFigures {
    fn strength(&self, by: ScreenRankBy) -> Option<i64> {
        let hundredths = |price: Price, base: Price| (change_rate(price, base) * 100.0).round() as i64;
        match by {
            ScreenRankBy::TradedValue => i64::try_from(self.traded).ok(),
            ScreenRankBy::Volume => i64::try_from(self.volume).ok(),
            ScreenRankBy::Gain => self.previous.filter(|&previous| self.close > previous).map(|previous| hundredths(self.close, previous)),
            ScreenRankBy::Loss => self.previous.filter(|&previous| self.close < previous).map(|previous| -hundredths(self.close, previous)),
        }
    }
}

pub(super) struct RankTable<'a> {
    rules: &'a [RankRule],
    places: BTreeMap<ScreenRankBy, HashMap<StockCode, u32>>,
}

impl<'a> RankTable<'a> {
    pub(super) fn of_pool(pool: &[(StockCode, DayFigures)], rules: &'a [RankRule]) -> RankTable<'a> {
        let mut places = BTreeMap::new();
        for rule in rules {
            places.entry(rule.by).or_insert_with(|| places_by(pool, rule.by));
        }
        RankTable { rules, places }
    }

    pub(super) fn holds(&self, rule: &RankRule, code: &StockCode) -> bool {
        self.place(rule.by, code).is_some_and(|place| place <= rule.within)
    }

    pub(super) fn places_of(&self, code: &StockCode) -> BTreeMap<ScreenRankBy, u32> {
        self.rules.iter().filter_map(|rule| self.place(rule.by, code).map(|place| (rule.by, place))).collect()
    }

    fn place(&self, by: ScreenRankBy, code: &StockCode) -> Option<u32> {
        self.places.get(&by)?.get(code).copied()
    }
}

fn places_by(pool: &[(StockCode, DayFigures)], by: ScreenRankBy) -> HashMap<StockCode, u32> {
    let mut ranked: Vec<(StockCode, i64)> = pool.iter().filter_map(|(code, figures)| figures.strength(by).map(|strength| (*code, strength))).collect();
    ranked.sort_by_key(|&(_, strength)| std::cmp::Reverse(strength));
    let mut places = HashMap::with_capacity(ranked.len());
    let mut place = 0;
    for (index, &(code, strength)) in ranked.iter().enumerate() {
        if index == 0 || ranked[index - 1].1 != strength {
            place = u32::try_from(index + 1).unwrap_or(u32::MAX);
        }
        places.insert(code, place);
    }
    places
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(n: u32) -> StockCode {
        StockCode::parse(&format!("{:06}", 100_000 + n)).unwrap()
    }

    fn price(centi: u64) -> Price {
        Price::from_centi(centi).unwrap()
    }

    fn figures(volume: u64, traded: u64, close: u64, previous: Option<u64>) -> DayFigures {
        DayFigures { volume, traded, close: price(close), previous: previous.map(price) }
    }

    fn places(pool: &[(StockCode, DayFigures)], by: ScreenRankBy) -> Vec<Option<u32>> {
        let rules = [RankRule { by, within: u32::MAX }];
        let table = RankTable::of_pool(pool, &rules);
        pool.iter().map(|(code, _)| table.places_of(code).get(&by).copied()).collect()
    }

    fn admitted(pool: &[(StockCode, DayFigures)], rules: &[RankRule]) -> Vec<bool> {
        let table = RankTable::of_pool(pool, rules);
        pool.iter().map(|(code, _)| rules.iter().all(|rule| table.holds(rule, code))).collect()
    }

    #[test]
    fn equal_values_share_a_place_and_the_next_place_skips_that_many() {
        let pool: Vec<_> = [50, 40, 40, 30, 20].iter().enumerate().map(|(n, &traded)| (code(n as u32), figures(1, traded, 100, None))).collect();
        assert_eq!(places(&pool, ScreenRankBy::TradedValue), [Some(1), Some(2), Some(2), Some(4), Some(5)]);
        assert_eq!(admitted(&pool, &[RankRule { by: ScreenRankBy::TradedValue, within: 3 }]), [true, true, true, false, false]);
    }

    #[test]
    fn gain_counts_only_risers_and_loss_only_fallers_and_neither_counts_a_stock_without_a_previous_close() {
        let pool = vec![
            (code(0), figures(1, 1, 11_000, Some(10_000))),
            (code(1), figures(1, 1, 10_000, Some(10_000))),
            (code(2), figures(1, 1, 9_000, Some(10_000))),
            (code(3), figures(1, 1, 10_500, Some(10_000))),
            (code(4), figures(1, 1, 20_000, None)),
        ];
        assert_eq!(places(&pool, ScreenRankBy::Gain), [Some(1), None, None, Some(2), None]);
        assert_eq!(places(&pool, ScreenRankBy::Loss), [None, None, Some(1), None, None]);
    }

    #[test]
    fn changes_that_show_the_same_two_decimals_tie() {
        let pool = vec![
            (code(0), figures(1, 1, 1_000_501, Some(1_000_000))),
            (code(1), figures(1, 1, 1_000_502, Some(1_000_000))),
            (code(2), figures(1, 1, 1_000_400, Some(1_000_000))),
        ];
        assert_eq!(places(&pool, ScreenRankBy::Gain), [Some(1), Some(1), Some(3)]);
    }

    #[test]
    fn a_stock_must_hold_a_place_within_every_rule() {
        let pool = vec![(code(0), figures(5, 5, 100, None)), (code(1), figures(4, 4, 110, Some(100)))];
        let volume = RankRule { by: ScreenRankBy::Volume, within: 1 };
        let gain = RankRule { by: ScreenRankBy::Gain, within: 10 };
        assert_eq!(admitted(&pool, &[volume]), [true, false]);
        assert_eq!(admitted(&pool, &[gain]), [false, true]);
        assert_eq!(admitted(&pool, &[volume, gain]), [false, false]);
        assert_eq!(admitted(&pool, &[]), [true, true]);
    }
}
