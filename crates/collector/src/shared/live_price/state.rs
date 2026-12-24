use std::collections::HashMap;

use shared_data::{LiveCombinedPrice, LiveStockPrices, LiveVenuePrice};

use super::read::RawPrice;
use crate::shared::minute::read::Exchange;

pub(super) struct Day {
    date: u32,
    stocks: HashMap<String, LiveStockPrices>,
    changed: bool,
}

impl Day {
    pub(super) fn resumed(date: u32, stocks: Vec<LiveStockPrices>) -> Day {
        Day { date, stocks: stocks.into_iter().map(|stock| (stock.code.clone(), stock)).collect(), changed: false }
    }

    pub(super) fn date(&self) -> u32 {
        self.date
    }

    pub(super) fn apply(&mut self, price: &RawPrice<'_>, at: i64) -> bool {
        let trade = LiveVenuePrice { current_won: price.current_won, at, day_volume: price.day_volume };
        let combined = LiveCombinedPrice {
            trade,
            base_won: price.base_won,
            open_won: price.open_won,
            high_won: price.high_won,
            low_won: price.low_won,
            traded_million_won: price.traded_million_won,
        };
        let held = self.stocks.entry(price.code.to_owned()).or_insert_with(|| LiveStockPrices { code: price.code.to_owned(), combined, krx: None, nxt: None });
        let newest_combined = held.combined.trade.order() <= trade.order();
        if newest_combined {
            held.combined = combined;
        }
        let exchange = match price.exchange {
            Exchange::Krx => Some(&mut held.krx),
            Exchange::Nxt => Some(&mut held.nxt),
            Exchange::Unstated => None,
        };
        let newest_exchange = exchange.filter(|last| last.is_none_or(|last| last.order() <= trade.order()));
        let applied = newest_combined || newest_exchange.is_some();
        if let Some(last) = newest_exchange {
            *last = Some(trade);
        }
        self.changed |= applied;
        applied
    }

    pub(super) fn unsaved(&self) -> Option<Vec<LiveStockPrices>> {
        self.changed.then(|| {
            let mut stocks: Vec<LiveStockPrices> = self.stocks.values().cloned().collect();
            stocks.sort_by(|a, b| a.code.cmp(&b.code));
            stocks
        })
    }

    pub(super) fn saved(&mut self) {
        self.changed = false;
    }
}
