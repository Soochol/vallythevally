use std::collections::{BTreeMap, BTreeSet};

use domain::KstDate;

use super::{QuoteDepthSource, bars};
use crate::clock::kst;
use crate::shared_data::{
    ClosedMinutePeriod, Ladder, LevelQty, MinuteVenue, QuoteColumnGroup, QuoteDay, QuoteMinute, VenueQuote, aggregate_quote_cells,
    aggregate_quote_day, decode_quote_day_columns, encode_quote_day, extract_day_quote_cells,
};

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn range_usize(&mut self, upper: usize) -> usize {
        (self.next_u64() as usize) % upper
    }

    fn range_i64(&mut self, lo: i64, hi_inclusive: i64) -> i64 {
        let span = (hi_inclusive - lo + 1) as u64;
        lo + (self.next_u64() % span) as i64
    }

    fn chance(&mut self, numerator: u64, denominator: u64) -> bool {
        (self.next_u64() % denominator) < numerator
    }
}

fn chart_top_level_one(levels: &[(i64, i64)]) -> (u32, u32) {
    let mut indexed: Vec<((i64, i64), usize)> = levels.iter().copied().enumerate().map(|(index, level)| (level, index)).collect();
    indexed.sort_by(|a, b| b.0.1.cmp(&a.0.1).then_with(|| a.1.cmp(&b.1)));
    match indexed.first() {
        Some(&((price, qty), _)) => (u32::try_from(price).unwrap(), u32::try_from(qty).unwrap()),
        None => (0, 0),
    }
}

#[test]
fn equivalence_property_test_matches_depth_points_and_total_points_across_all_7_periods() {
    let date = KstDate::new(2026, 11, 23).unwrap();
    let day_start_unix = kst(date, 0, 0, 0).unix();
    let now = kst(date, 20, 0, 0);
    let mut rng = SplitMix64::new(0x51a7_c0de_2026_1203);

    for case in 0..250usize {
        let mut chosen_minutes: BTreeSet<u16> = BTreeSet::new();
        let count = 1 + rng.range_usize(45);
        for _ in 0..count {
            let minute = if rng.chance(1, 5) {
                (920 + rng.range_usize(40)) as u16
            } else {
                (480 + rng.range_usize(720)) as u16
            };
            chosen_minutes.insert(minute);
        }

        let mut minutes: Vec<QuoteMinute> = chosen_minutes
            .into_iter()
            .map(|minute| random_quote_minute(&mut rng, minute))
            .collect();

        for i in (1..minutes.len()).rev() {
            let j = rng.range_usize(i + 1);
            minutes.swap(i, j);
        }

        let day = QuoteDay { closed: true, minutes, gaps: Vec::new() };
        let extracted = extract_day_quote_cells(&day.minutes);
        let mut by_symbol = BTreeMap::new();
        by_symbol.insert("005930".to_owned(), extracted.clone());

        for period in ClosedMinutePeriod::ALL {
            let step = period.minutes();
            let occupied_buckets: BTreeSet<u16> = day.minutes.iter().map(|m| m.minute - (m.minute % step)).collect();

            let aggregated = aggregate_quote_cells(period, &extracted);
            let closed_day = aggregate_quote_day(date, period, &by_symbol, 1_795_400_000);
            let encoded = encode_quote_day(&closed_day);
            let decoded_peaks = decode_quote_day_columns(&encoded, QuoteColumnGroup::Peaks).unwrap();
            let decoded_totals = decode_quote_day_columns(&encoded, QuoteColumnGroup::Totals).unwrap();

            let expected_depth: BTreeMap<u16, (u32, u32, u32, u32)> = bars::depth_points(
                date,
                &day,
                period.to_domain(),
                MinuteVenue::Krx,
                QuoteDepthSource::PriceMax,
                now,
                None,
            )
            .into_iter()
            .filter_map(|point| {
                let bucket = ((point.t.0 - day_start_unix) / 60) as u16;
                if !occupied_buckets.contains(&bucket) {
                    return None;
                }
                let (ap, aq) = chart_top_level_one(&point.asks);
                let (bp, bq) = chart_top_level_one(&point.bids);
                Some((bucket, (ap, aq, bp, bq)))
            })
            .collect();

            let actual_agg_peaks: BTreeMap<u16, (u32, u32, u32, u32)> = aggregated
                .iter()
                .filter(|(_, cell)| cell.has_peak())
                .map(|&(bucket, cell)| (bucket, (cell.ask_price_won, cell.ask_qty, cell.bid_price_won, cell.bid_qty)))
                .collect();

            let actual_decoded_peaks: BTreeMap<u16, (u32, u32, u32, u32)> = decoded_peaks
                .stock_cells("005930")
                .filter(|(_, cell)| cell.has_peak())
                .map(|(bucket, cell)| (bucket, (cell.ask_price_won, cell.ask_qty, cell.bid_price_won, cell.bid_qty)))
                .collect();

            assert_eq!(actual_agg_peaks, expected_depth, "case={case} period={period:?} agg peaks mismatch");
            assert_eq!(actual_decoded_peaks, expected_depth, "case={case} period={period:?} decoded peaks mismatch");

            let expected_totals: BTreeMap<u16, (u32, u32)> = bars::total_points(
                date,
                &day,
                period.to_domain(),
                MinuteVenue::Krx,
                now,
                None,
            )
            .into_iter()
            .filter_map(|point| {
                let bucket = ((point.t.0 - day_start_unix) / 60) as u16;
                if !occupied_buckets.contains(&bucket) {
                    return None;
                }
                Some((bucket, (u32::try_from(point.ask).unwrap(), u32::try_from(point.bid).unwrap())))
            })
            .collect();

            let actual_agg_totals: BTreeMap<u16, (u32, u32)> = aggregated
                .iter()
                .filter(|(_, cell)| cell.has_totals())
                .map(|&(bucket, cell)| (bucket, (cell.tot_ask, cell.tot_bid)))
                .collect();

            let actual_decoded_totals: BTreeMap<u16, (u32, u32)> = decoded_totals
                .stock_cells("005930")
                .filter(|(_, cell)| cell.has_totals())
                .map(|(bucket, cell)| (bucket, (cell.tot_ask, cell.tot_bid)))
                .collect();

            assert_eq!(actual_agg_totals, expected_totals, "case={case} period={period:?} agg totals mismatch");
            assert_eq!(actual_decoded_totals, expected_totals, "case={case} period={period:?} decoded totals mismatch");
        }
    }
}

fn random_quote_minute(rng: &mut SplitMix64, minute: u16) -> QuoteMinute {
    let single_price = if (920..=930).contains(&minute) {
        rng.chance(3, 5)
    } else {
        rng.chance(1, 6)
    };
    let empty_close = rng.chance(1, 8);
    let krx_close = if empty_close {
        Ladder::default()
    } else {
        random_ladder(rng, true)
    };
    let empty_price_max = rng.chance(1, 10);
    let krx_price_max = if empty_price_max {
        Ladder::default()
    } else {
        random_ladder(rng, false)
    };
    let noise_ladder = Ladder {
        asks: vec![LevelQty(500_000, 999_999_999), LevelQty(500_500, 888_888_888)],
        bids: vec![LevelQty(499_500, 999_999_999), LevelQty(499_000, 888_888_888)],
    };
    QuoteMinute {
        minute,
        close_sec: u32::from(minute) * 60 + (rng.range_usize(60) as u32),
        single_price,
        combined: VenueQuote {
            close: noise_ladder.clone(),
            peak: noise_ladder.clone(),
            price_max: noise_ladder.clone(),
        },
        krx: VenueQuote {
            close: krx_close,
            peak: Ladder::default(),
            price_max: krx_price_max,
        },
        nxt: VenueQuote {
            close: noise_ladder.clone(),
            peak: noise_ladder.clone(),
            price_max: noise_ladder,
        },
    }
}

fn random_ladder(rng: &mut SplitMix64, guarantee_non_empty: bool) -> Ladder {
    let mode = rng.range_usize(10);
    let include_asks = mode != 0;
    let include_bids = mode != 1;
    let mut asks = if include_asks {
        random_side_levels(rng, 10_100, true)
    } else {
        Vec::new()
    };
    let bids = if include_bids {
        random_side_levels(rng, 10_000, false)
    } else {
        Vec::new()
    };
    if guarantee_non_empty && asks.is_empty() && bids.is_empty() {
        asks.push(LevelQty(10_100, 100));
    }
    Ladder { asks, bids }
}

fn random_side_levels(rng: &mut SplitMix64, base_price: i64, ascending: bool) -> Vec<LevelQty> {
    let tied_qtys = [500i64, 1_000, 2_500, 5_000];
    let level_count = 1 + rng.range_usize(6);
    let mut prices: BTreeSet<i64> = BTreeSet::new();
    for _ in 0..level_count {
        let offset = rng.range_i64(0, 9) * 100;
        let price = if ascending { base_price + offset } else { base_price - offset };
        prices.insert(price);
    }
    let mut levels: Vec<LevelQty> = prices
        .into_iter()
        .map(|price| {
            let qty = if rng.chance(1, 2) {
                tied_qtys[rng.range_usize(tied_qtys.len())]
            } else {
                rng.range_i64(1, 50_000)
            };
            LevelQty(price, qty)
        })
        .collect();
    if !ascending {
        levels.reverse();
    }
    levels
}
