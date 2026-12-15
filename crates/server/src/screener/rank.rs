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

pub(super) struct RankTable {
    places: BTreeMap<ScreenRankBy, HashMap<StockCode, u32>>,
}

impl RankTable {
    pub(super) fn of_pool(pool: &[(StockCode, DayFigures)], rules: &[RankRule]) -> RankTable {
        let mut places = BTreeMap::new();
        for rule in rules {
            places.entry(rule.by).or_insert_with(|| places_by(pool, rule.by));
        }
        RankTable { places }
    }

    pub(super) fn admits(&self, rules: &[RankRule], code: &StockCode) -> bool {
        rules.iter().all(|rule| self.place(rule.by, code).is_some_and(|place| place <= rule.within))
    }

    pub(super) fn places_of(&self, rules: &[RankRule], code: &StockCode) -> BTreeMap<ScreenRankBy, u32> {
        rules.iter().filter_map(|rule| self.place(rule.by, code).map(|place| (rule.by, place))).collect()
    }

    fn place(&self, by: ScreenRankBy, code: &StockCode) -> Option<u32> {
        self.places.get(&by)?.get(code).copied()
    }
}

fn places_by(pool: &[(StockCode, DayFigures)], by: ScreenRankBy) -> HashMap<StockCode, u32> {
    let mut ranked: Vec<(StockCode, i64)> = pool.iter().filter_map(|(code, figures)| figures.strength(by).map(|strength| (*code, strength))).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1));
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
