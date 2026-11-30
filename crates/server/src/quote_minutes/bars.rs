use std::collections::BTreeMap;

use domain::{KstDate, KstTime, Period};

use super::{QUOTE_BAND_PPM, QuoteDepthPoint, QuoteDepthSource, QuoteTotalPoint};
use crate::api::UnixSeconds;
use crate::clock::kst;
use crate::shared_data::{Ladder, MinuteVenue, QuoteDay, QuoteMinute};

pub fn total_points(date: KstDate, day: &QuoteDay, period: Period, venue: MinuteVenue, now: KstTime, after: Option<i64>) -> Vec<QuoteTotalPoint> {
    let mut points = Vec::new();
    walk_bars(date, day, period, now, |t, slice, prev, bar_end_sec| {
        if after.is_some_and(|limit| t < limit) {
            return;
        }
        let close = if slice.is_empty() {
            let Some(prev_minute) = prev else { return };
            if !is_valid_minute(prev_minute, venue) || has_gap(&day.gaps, prev_minute.close_sec, bar_end_sec) {
                return;
            }
            &prev_minute.venue(venue).close
        } else {
            let Some(last) = slice.iter().rev().find(|minute| is_valid_minute(minute, venue)) else {
                return;
            };
            &last.venue(venue).close
        };
        let band = close.band_totals(QUOTE_BAND_PPM);
        points.push(QuoteTotalPoint {
            t: UnixSeconds(t),
            ask: close.ask_total(),
            bid: close.bid_total(),
            ask_won: band.ask.won,
            bid_won: band.bid.won,
            ask_band_won: band.ask.band_won,
            bid_band_won: band.bid.band_won,
            ask_span_ppm: band.ask.span_ppm,
            bid_span_ppm: band.bid.span_ppm,
        });
    });
    points
}

pub fn depth_points(date: KstDate, day: &QuoteDay, period: Period, venue: MinuteVenue, source: QuoteDepthSource, now: KstTime, after: Option<i64>) -> Vec<QuoteDepthPoint> {
    let mut points = Vec::new();
    walk_bars(date, day, period, now, |t, slice, prev, bar_end_sec| {
        if after.is_some_and(|limit| t < limit) {
            return;
        }
        let point = if slice.is_empty() {
            let Some(prev_minute) = prev else { return };
            if !is_valid_minute(prev_minute, venue) || has_gap(&day.gaps, prev_minute.close_sec, bar_end_sec) {
                return;
            }
            Some(ladder_to_point(t, &prev_minute.venue(venue).close))
        } else {
            let Some(last) = slice.iter().rev().find(|minute| is_valid_minute(minute, venue)) else {
                return;
            };
            match source {
                QuoteDepthSource::Close => Some(ladder_to_point(t, &last.venue(venue).close)),
                QuoteDepthSource::Peak => pick_peak(slice, venue).map(|ladder| ladder_to_point(t, ladder)),
                QuoteDepthSource::PriceMax => merge_price_max(t, slice, venue),
            }
        };
        if let Some(point) = point {
            points.push(point);
        }
    });
    points
}

fn walk_bars(
    date: KstDate,
    day: &QuoteDay,
    period: Period,
    now: KstTime,
    on_bar: impl FnMut(i64, &[QuoteMinute], Option<&QuoteMinute>, u32),
) {
    if day.minutes.is_empty() {
        return;
    }
    if day.minutes.windows(2).all(|pair| pair[0].minute <= pair[1].minute) {
        walk_sorted_bars(date, day.closed, &day.minutes, period, now, on_bar);
    } else {
        let mut sorted = day.minutes.clone();
        sorted.sort_unstable_by_key(|minute| minute.minute);
        walk_sorted_bars(date, day.closed, &sorted, period, now, on_bar);
    }
}

fn walk_sorted_bars(
    date: KstDate,
    closed: bool,
    minutes: &[QuoteMinute],
    period: Period,
    now: KstTime,
    mut on_bar: impl FnMut(i64, &[QuoteMinute], Option<&QuoteMinute>, u32),
) {
    let day_start = kst(date, 0, 0, 0);
    let minute_time = |minute: u16| day_start.plus_secs(i64::from(minute) * 60);
    let session_close = kst(date, 20, 0, 0);
    let end_limit = if closed { session_close } else { session_close.min(period.bucket(now).end()) };
    let mut bucket = period.bucket(minute_time(minutes[0].minute));
    let mut cursor = 0usize;
    let mut prev: Option<&QuoteMinute> = None;
    while bucket.start() < end_limit {
        let bar_end_time = bucket.end();
        let bar_start = cursor;
        while cursor < minutes.len() && minute_time(minutes[cursor].minute) < bar_end_time {
            cursor += 1;
        }
        let slice = &minutes[bar_start..cursor];
        let bar_end_sec = (bar_end_time.unix() - day_start.unix()) as u32;
        on_bar(bucket.start().unix(), slice, prev, bar_end_sec);
        if let Some(last) = slice.last() {
            prev = Some(last);
        }
        bucket = bucket.next();
    }
}

fn is_valid_minute(minute: &QuoteMinute, venue: MinuteVenue) -> bool {
    !minute.single_price && !minute.venue(venue).close.is_empty()
}

fn has_gap(gaps: &[(u32, u32)], prev_close_sec: u32, bar_end_sec: u32) -> bool {
    gaps.iter().any(|&(start, end)| end > prev_close_sec && start < bar_end_sec)
}

fn ladder_to_point(t: i64, ladder: &Ladder) -> QuoteDepthPoint {
    QuoteDepthPoint {
        t: UnixSeconds(t),
        asks: ladder.asks.iter().map(|level| (level.0, level.1)).collect(),
        bids: ladder.bids.iter().map(|level| (level.0, level.1)).collect(),
    }
}

fn pick_peak<'a>(slice: &'a [QuoteMinute], venue: MinuteVenue) -> Option<&'a Ladder> {
    let mut best: Option<(i64, &'a Ladder)> = None;
    for minute in slice {
        if !is_valid_minute(minute, venue) {
            continue;
        }
        let ladder = &minute.venue(venue).peak;
        if ladder.is_empty() {
            continue;
        }
        let total = ladder.ask_total() + ladder.bid_total();
        if best.is_none_or(|(best_total, _)| total > best_total) {
            best = Some((total, ladder));
        }
    }
    best.map(|(_, ladder)| ladder)
}

fn merge_price_max(t: i64, slice: &[QuoteMinute], venue: MinuteVenue) -> Option<QuoteDepthPoint> {
    let mut asks = BTreeMap::<i64, i64>::new();
    let mut bids = BTreeMap::<i64, i64>::new();
    for minute in slice {
        if !is_valid_minute(minute, venue) {
            continue;
        }
        let ladder = &minute.venue(venue).price_max;
        for level in &ladder.asks {
            let entry = asks.entry(level.0).or_insert(0);
            if level.1 > *entry {
                *entry = level.1;
            }
        }
        for level in &ladder.bids {
            let entry = bids.entry(level.0).or_insert(0);
            if level.1 > *entry {
                *entry = level.1;
            }
        }
    }
    if asks.is_empty() && bids.is_empty() {
        return None;
    }
    Some(QuoteDepthPoint {
        t: UnixSeconds(t),
        asks: asks.into_iter().collect(),
        bids: bids.into_iter().rev().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_data::{LevelQty, VenueQuote};

    fn date() -> KstDate {
        KstDate::new(2026, 11, 23).unwrap()
    }

    fn ladder(asks: &[(i64, i64)], bids: &[(i64, i64)]) -> Ladder {
        Ladder {
            asks: asks.iter().map(|&(p, q)| LevelQty(p, q)).collect(),
            bids: bids.iter().map(|&(p, q)| LevelQty(p, q)).collect(),
        }
    }

    fn minute_quote(minute: u16, close_sec: u32, single_price: bool, close: Ladder, peak: Ladder, price_max: Ladder) -> QuoteMinute {
        let quote = VenueQuote { close, peak, price_max };
        QuoteMinute { minute, close_sec, single_price, combined: quote.clone(), krx: quote, nxt: VenueQuote::default() }
    }

    #[test]
    fn closing_and_vi_ending_bars_use_valid_minutes_for_totals_and_depth() {
        let m1500 = minute_quote(
            15 * 60,
            15 * 3600 + 50,
            false,
            ladder(&[(10_100, 10)], &[(9_900, 20)]),
            ladder(&[(10_100, 80)], &[(9_900, 90)]),
            ladder(&[(10_100, 80), (10_200, 15)], &[(9_900, 90)]),
        );
        let m1519 = minute_quote(
            15 * 60 + 19,
            15 * 3600 + 19 * 60 + 50,
            false,
            ladder(&[(10_100, 30)], &[(9_900, 40)]),
            ladder(&[(10_100, 35)], &[(9_900, 45)]),
            ladder(&[(10_100, 35), (10_300, 50)], &[(9_900, 45), (9_800, 25)]),
        );
        let m1520 = minute_quote(
            15 * 60 + 20,
            15 * 3600 + 20 * 60 + 10,
            true,
            ladder(&[(10_100, 9_999)], &[(9_900, 9_999)]),
            ladder(&[(10_100, 9_999)], &[(9_900, 9_999)]),
            ladder(&[(10_100, 9_999)], &[(9_900, 9_999)]),
        );
        let m1529 = minute_quote(
            15 * 60 + 29,
            15 * 3600 + 29 * 60 + 50,
            true,
            ladder(&[(10_100, 8_888)], &[(9_900, 8_888)]),
            ladder(&[(10_100, 8_888)], &[(9_900, 8_888)]),
            ladder(&[(10_100, 8_888)], &[(9_900, 8_888)]),
        );
        let day = QuoteDay { closed: true, minutes: vec![m1500, m1519, m1520, m1529], gaps: Vec::new() };
        let now = kst(date(), 20, 0, 0);
        let bar_t = UnixSeconds(kst(date(), 15, 0, 0).unix());

        for period in [Period::M30, Period::M60] {
            let totals = total_points(date(), &day, period, MinuteVenue::Combined, now, None);
            assert_eq!(totals.len(), 1);
            assert_eq!((totals[0].t, totals[0].ask, totals[0].bid), (bar_t, 30, 40));

            let close = depth_points(date(), &day, period, MinuteVenue::Combined, QuoteDepthSource::Close, now, None);
            assert_eq!(close, vec![QuoteDepthPoint { t: bar_t, asks: vec![(10_100, 30)], bids: vec![(9_900, 40)] }]);

            let peak = depth_points(date(), &day, period, MinuteVenue::Combined, QuoteDepthSource::Peak, now, None);
            assert_eq!(peak, vec![QuoteDepthPoint { t: bar_t, asks: vec![(10_100, 80)], bids: vec![(9_900, 90)] }]);

            let price_max = depth_points(date(), &day, period, MinuteVenue::Combined, QuoteDepthSource::PriceMax, now, None);
            assert_eq!(
                price_max,
                vec![QuoteDepthPoint { t: bar_t, asks: vec![(10_100, 80), (10_200, 15), (10_300, 50)], bids: vec![(9_900, 90), (9_800, 25)] }]
            );
        }

        let vi_only_bar = QuoteDay {
            closed: true,
            minutes: vec![
                minute_quote(9 * 60 + 5, 9 * 3600 + 5 * 60 + 50, false, ladder(&[(10_100, 12)], &[(9_900, 14)]), ladder(&[(10_100, 12)], &[(9_900, 14)]), ladder(&[(10_100, 12)], &[(9_900, 14)])),
                minute_quote(9 * 60 + 7, 9 * 3600 + 7 * 60 + 10, true, ladder(&[(10_100, 999)], &[(9_900, 999)]), ladder(&[(10_100, 999)], &[(9_900, 999)]), ladder(&[(10_100, 999)], &[(9_900, 999)])),
                minute_quote(9 * 60 + 10, 9 * 3600 + 10 * 60 + 10, true, ladder(&[(10_100, 777)], &[(9_900, 777)]), ladder(&[(10_100, 777)], &[(9_900, 777)]), ladder(&[(10_100, 777)], &[(9_900, 777)])),
            ],
            gaps: Vec::new(),
        };
        let vi_totals = total_points(date(), &vi_only_bar, Period::M5, MinuteVenue::Combined, now, None);
        assert_eq!(vi_totals.len(), 1);
        assert_eq!((vi_totals[0].t, vi_totals[0].ask, vi_totals[0].bid), (UnixSeconds(kst(date(), 9, 5, 0).unix()), 12, 14));
    }

    #[test]
    fn has_gap_detects_interval_overlap_across_prev_close_sec() {
        let prev = 9 * 3600 + 3 * 60 + 50;
        let end = 9 * 3600 + 5 * 60;
        assert!(has_gap(&[(9 * 3600 + 2 * 60, 9 * 3600 + 6 * 60)], prev, end));
        assert!(has_gap(&[(9 * 3600 + 2 * 60, prev + 1)], prev, end));
        assert!(!has_gap(&[(9 * 3600 + 2 * 60, prev)], prev, end));
        assert!(!has_gap(&[(end, end + 60)], prev, end));
        assert!(has_gap(&[(end - 1, end + 60)], prev, end));

        let m903 = minute_quote(
            9 * 60 + 3,
            prev,
            false,
            ladder(&[(10_100, 10)], &[(9_900, 20)]),
            ladder(&[(10_100, 10)], &[(9_900, 20)]),
            ladder(&[(10_100, 10)], &[(9_900, 20)]),
        );
        let m907 = minute_quote(
            9 * 60 + 7,
            9 * 3600 + 7 * 60 + 50,
            false,
            ladder(&[(10_100, 30)], &[(9_900, 40)]),
            ladder(&[(10_100, 30)], &[(9_900, 40)]),
            ladder(&[(10_100, 30)], &[(9_900, 40)]),
        );
        let day = QuoteDay {
            closed: true,
            minutes: vec![m903, m907],
            gaps: vec![(9 * 3600 + 2 * 60, 9 * 3600 + 6 * 60), (9 * 3600 + 8 * 60, 20 * 3600)],
        };
        let totals = total_points(date(), &day, Period::M1, MinuteVenue::Combined, kst(date(), 20, 0, 0), None);
        let times: Vec<UnixSeconds> = totals.iter().map(|p| p.t).collect();
        assert_eq!(times, vec![UnixSeconds(kst(date(), 9, 3, 0).unix()), UnixSeconds(kst(date(), 9, 7, 0).unix())]);
    }
}
