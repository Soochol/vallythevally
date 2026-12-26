use std::borrow::Borrow;
use std::collections::{BTreeMap, HashMap};

use script::program::FillAt;

use crate::input::{Date, PriceBars};
use crate::sim::{Market, Trade, highest_after, period_ends};
use crate::strategy::{Rules, Signals, TimeStop};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timing {
    pub buy: FillAt,
    pub bars: usize,
    pub sell: FillAt,
}

pub const TIMINGS: [Timing; 5] = [
    Timing { buy: FillAt::Open, bars: 0, sell: FillAt::Close },
    Timing { buy: FillAt::Open, bars: 1, sell: FillAt::Open },
    Timing { buy: FillAt::Open, bars: 1, sell: FillAt::Close },
    Timing { buy: FillAt::Close, bars: 1, sell: FillAt::Open },
    Timing { buy: FillAt::Close, bars: 1, sell: FillAt::Close },
];

impl Rules {
    pub fn timings(&self) -> Option<impl Iterator<Item = (Timing, Rules)> + '_> {
        if self.time_stop.is_none() || self.period.is_minute() || self.rebalance.is_some() {
            return None;
        }
        Some(TIMINGS.iter().map(|&timing| (timing, Rules { buy_at: timing.buy, time_stop: Some(TimeStop { bars: timing.bars, at: timing.sell }), ..self.clone() })))
    }
}

pub fn reach<B: PriceBars, S: Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &[Market<B, S>], trades: &[Trade], should_stop: &dyn Fn() -> bool) -> Option<Vec<f64>> {
    let rules = Rules { take_profit: Vec::new(), ..rules.clone() };
    let ends = period_ends(&rules, calendar);
    let by_code: HashMap<&str, &Market<B, S>> = markets.iter().map(|market| (market.bars.code(), market)).collect();
    let mut positions: BTreeMap<(&str, Date), (u64, bool)> = BTreeMap::new();
    for trade in trades {
        let position = positions.entry((trade.code.as_str(), trade.entry_date)).or_insert((trade.first_quantity, true));
        position.1 &= trade.is_closed();
    }
    let mut highest = Vec::with_capacity(positions.len());
    for (n, ((code, entry_date), (quantity, closed))) in positions.into_iter().enumerate() {
        if n.is_multiple_of(64) && should_stop() {
            return None;
        }
        let Some(market) = by_code.get(code).filter(|_| closed) else { continue };
        let days = market.bars.days();
        let entry = days.partition_point(|&day| calendar[day as usize] < entry_date);
        if days.get(entry).is_some_and(|&day| calendar[day as usize] == entry_date) {
            highest.extend(highest_after(&rules, calendar, &ends, market, entry, quantity));
        }
    }
    Some(highest)
}
