use browser_contract::market_overview::MarketBreadthSample;
use serde::{Deserialize, Serialize};

use super::minute::CELL_MINUTES;
use super::minute_closed::{KRX_REGULAR_CLOSE_MINUTE, KRX_REGULAR_OPEN_MINUTE};
use super::snapshot::SnapshotRow;

const CLOSING_PRICE_SETTLES_WITHIN_MINUTES: u16 = 10;

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketBreadthBody {
    pub samples: Vec<MarketBreadthSample>,
}

impl MarketBreadthBody {
    pub fn put(&mut self, sample: MarketBreadthSample) {
        match self.samples.binary_search_by_key(&sample.minute, |held| held.minute) {
            Ok(at) => self.samples[at] = sample,
            Err(at) => self.samples.insert(at, sample),
        }
    }
}

pub fn breadth_minute(minute_of_day: u16) -> Option<u16> {
    let settles_by = KRX_REGULAR_CLOSE_MINUTE + CLOSING_PRICE_SETTLES_WITHIN_MINUTES;
    (KRX_REGULAR_OPEN_MINUTE..settles_by).contains(&minute_of_day).then(|| (minute_of_day - minute_of_day % CELL_MINUTES).min(KRX_REGULAR_CLOSE_MINUTE))
}

pub fn day_rate(row: &SnapshotRow) -> Option<f64> {
    (row.base_won > 0 && row.current_won > 0).then(|| (row.current_won as f64 / row.base_won as f64 - 1.0) * 100.0)
}

pub fn count_rates(rates: impl IntoIterator<Item = f64>) -> [u32; 9] {
    let mut counts = [0; 9];
    for rate in rates {
        counts[rate_bucket(rate)] += 1;
    }
    counts
}

fn rate_bucket(rate: f64) -> usize {
    match rate {
        _ if rate <= -10.0 => 0,
        _ if rate <= -5.0 => 1,
        _ if rate <= -2.0 => 2,
        _ if rate < 0.0 => 3,
        _ if rate == 0.0 => 4,
        _ if rate < 2.0 => 5,
        _ if rate < 5.0 => 6,
        _ if rate < 10.0 => 7,
        _ => 8,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_unchanged_price_counts_as_flat_and_edges_belong_to_the_stronger_side() {
        assert_eq!(count_rates([-30.0, -10.0, -5.0, -2.0, -0.01, 0.0, 0.01, 2.0, 5.0, 10.0]), [2, 1, 1, 1, 1, 1, 1, 1, 1]);
    }

    #[test]
    fn samples_run_from_the_open_to_the_close_and_the_settled_close_lands_in_the_last_one() {
        assert_eq!(breadth_minute(539), None);
        assert_eq!(breadth_minute(544), Some(540));
        assert_eq!(breadth_minute(929), Some(925));
        assert_eq!(breadth_minute(939), Some(930));
        assert_eq!(breadth_minute(940), None);
    }

    #[test]
    fn a_later_count_of_the_same_five_minutes_replaces_the_earlier_one() {
        let sample = |minute, rising| MarketBreadthSample { minute, counts: [0, 0, 0, 0, 0, rising, 0, 0, 0] };
        let mut body = MarketBreadthBody::default();
        for each in [sample(545, 1), sample(540, 2), sample(545, 3)] {
            body.put(each);
        }
        assert_eq!(body.samples, vec![sample(540, 2), sample(545, 3)]);
    }
}
