use std::collections::BTreeMap;

use domain::{KstDate, KstTime, Ohlcv, Period, Price, TimeOfDay, Volume};

use crate::market_source::PeriodBar;

use super::super::codec::{
    MAX_DECOMPRESSED_BYTES, compress_raw_for_test, decode_minute_day, encode_minute_day, synthetic_tick_day,
};
use super::super::{
    AdjustmentRatio, BasisPoints, HistoryError, MinuteBar, MinuteDay, MinuteOfDay, fold_minute_day,
};
use super::{d, minute_bar, price};

#[test]
fn f2_constructors_reject_invalid_values() {
    assert!(Price::from_centi(0).is_none());
    assert!(Ohlcv::try_new(price(100), price(90), price(80), price(95), Volume(1)).is_err());
    assert!(Ohlcv::try_new(price(100), price(110), price(105), price(108), Volume(1)).is_err());

    assert!(matches!(MinuteOfDay::new(1440), Err(HistoryError::InvalidMinute(1440))));
    let m0 = MinuteOfDay::new(0).unwrap();
    assert_eq!((m0.get(), m0.hour(), m0.minute()), (0, 0, 0));
    let m1439 = MinuteOfDay::new(1439).unwrap();
    assert_eq!((m1439.get(), m1439.hour(), m1439.minute()), (1439, 23, 59));

    let valid_day = d(2026, 11, 6);
    assert!(matches!(MinuteDay::new(valid_day, Vec::new()), Err(HistoryError::EmptyMinuteDay(_))));
    let b1 = minute_bar(540, 100, 110, 90, 105, 10, 10);
    let b2 = minute_bar(541, 105, 115, 95, 110, 10, 11);
    assert!(matches!(
        MinuteDay::new(valid_day, vec![b1, b1]),
        Err(HistoryError::MinutesNotAscending { prev, next }) if prev.get() == 540 && next.get() == 540
    ));
    assert!(matches!(
        MinuteDay::new(valid_day, vec![b2, b1]),
        Err(HistoryError::MinutesNotAscending { prev, next }) if prev.get() == 541 && next.get() == 540
    ));
    assert!(matches!(
        MinuteDay::new(d(1899, 12, 31), vec![b1]),
        Err(HistoryError::DayOutOfRange(_))
    ));

    assert_eq!(BasisPoints::new(0).unwrap().get(), 0);
    assert_eq!(BasisPoints::new(10_000).unwrap().get(), 10_000);
    assert!(matches!(BasisPoints::new(10_001), Err(HistoryError::BasisPointsOutOfRange(10_001))));

    assert!(matches!(
        AdjustmentRatio::new(0, 1),
        Err(HistoryError::InvalidAdjustmentRatio { num: 0, den: 1 })
    ));
    assert!(matches!(
        AdjustmentRatio::new(1, 0),
        Err(HistoryError::InvalidAdjustmentRatio { num: 1, den: 0 })
    ));
    assert!(matches!(
        AdjustmentRatio::new((i64::MAX as u64) + 1, 1),
        Err(HistoryError::InvalidAdjustmentRatio { .. })
    ));
    assert!(matches!(
        AdjustmentRatio::new(1, (i64::MAX as u64) + 1),
        Err(HistoryError::InvalidAdjustmentRatio { .. })
    ));
    let ratio = AdjustmentRatio::new(1, 50).unwrap();
    assert_eq!((ratio.num(), ratio.den()), (1, 50));
}

fn make_session_day(day: KstDate, start_minute: u16, end_minute_exclusive: u16) -> MinuteDay {
    let mut bars = Vec::new();
    for minute in start_minute..end_minute_exclusive {
        if minute % 7 == 0 && minute != 1199 && minute != 1200 {
            continue;
        }
        let base = 7_000_000 + u64::from(minute) * 1_000;
        let open = base;
        let close = if minute % 2 == 0 { base + 500 } else { base - 500 };
        let high = open.max(close) + 1_200;
        let low = open.min(close) - 800;
        let volume = 100 + u64::from(minute);
        bars.push(minute_bar(minute, open, high, low, close, volume, (close / 100) * volume));
    }
    MinuteDay::new(day, bars).unwrap()
}

fn reference_fold_with_bucket(period: Period, minute_day: &MinuteDay) -> Vec<PeriodBar> {
    let day = minute_day.day();
    let mut grouped: BTreeMap<domain::Bucket, Vec<MinuteBar>> = BTreeMap::new();
    for &bar in minute_day.bars() {
        let start = TimeOfDay::hms(u32::from(bar.minute().hour()), u32::from(bar.minute().minute()), 0).unwrap();
        let bucket = period.bucket(KstTime::from_kst_civil(day, start));
        grouped.entry(bucket).or_default().push(bar);
    }
    grouped
        .into_iter()
        .map(|(bucket, group)| {
            let open = group.first().unwrap().ohlcv().open();
            let close = group.last().unwrap().ohlcv().close();
            let high = group.iter().map(|b| b.ohlcv().high()).max().unwrap();
            let low = group.iter().map(|b| b.ohlcv().low()).min().unwrap();
            let volume = Volume(group.iter().fold(0u64, |acc, b| acc.saturating_add(b.ohlcv().volume().0)));
            PeriodBar {
                bucket,
                ohlcv: Ohlcv::try_new(open, high, low, close, volume).unwrap(),
            }
        })
        .collect()
}

#[test]
fn f7_fold_uses_period_bucket_for_1199_1200_and_krx_nxt_sessions() {
    let day = d(2026, 11, 6);
    let close_pair = MinuteDay::new(
        day,
        vec![
            minute_bar(1199, 10_000, 10_200, 9_900, 10_100, 100, 10_100),
            minute_bar(1200, 10_100, 10_400, 10_050, 10_300, 200, 20_600),
        ],
    )
    .unwrap();

    let m1 = fold_minute_day(Period::M1, &close_pair).unwrap();
    assert_eq!(m1.len(), 2);
    assert_eq!(m1[0].bucket.start().kst_time_of_day(), TimeOfDay::hms(19, 59, 0).unwrap());
    assert_eq!(m1[1].bucket.start().kst_time_of_day(), TimeOfDay::hms(20, 0, 0).unwrap());

    let m5 = fold_minute_day(Period::M5, &close_pair).unwrap();
    assert_eq!(m5.len(), 2);
    assert_eq!(m5[0].bucket.start().kst_time_of_day(), TimeOfDay::hms(19, 55, 0).unwrap());
    assert_eq!(m5[1].bucket.start().kst_time_of_day(), TimeOfDay::hms(20, 0, 0).unwrap());

    let m60 = fold_minute_day(Period::M60, &close_pair).unwrap();
    assert_eq!(m60.len(), 2);
    assert_eq!(m60[0].bucket.start().kst_time_of_day(), TimeOfDay::hms(19, 0, 0).unwrap());
    assert_eq!(m60[1].bucket.start().kst_time_of_day(), TimeOfDay::hms(20, 0, 0).unwrap());

    let krx = make_session_day(day, 9 * 60, 15 * 60 + 31);
    let nxt = make_session_day(day, 8 * 60, 20 * 60 + 1);
    let periods = [Period::M1, Period::M3, Period::M5, Period::M10, Period::M15, Period::M30, Period::M60];
    for (label, session) in [("krx", &krx), ("nxt", &nxt)] {
        for period in periods {
            let got = fold_minute_day(period, session).unwrap();
            let expected = reference_fold_with_bucket(period, session);
            assert_eq!(got, expected, "{label} {period:?}");
            for row in &got {
                assert_eq!(row.bucket.start().kst_date(), day);
            }
        }
    }

    for non_minute in [Period::Day, Period::Week, Period::Month, Period::Quarter, Period::Year] {
        assert!(matches!(
            fold_minute_day(non_minute, &close_pair),
            Err(HistoryError::NotMinutePeriod(p)) if p == non_minute
        ));
    }
}

#[test]
fn f11_rejects_non_canonical_uleb_overlong_uleb_and_oversized_payload() {
    let day = d(2026, 11, 6);

    assert!(matches!(decode_minute_day(day, &[]), Err(HistoryError::Corrupt(_))));
    assert!(matches!(decode_minute_day(day, &[2, 0, 1]), Err(HistoryError::Corrupt(_))));

    let non_canonical_zero = compress_raw_for_test(&[0x80, 0x00]);
    assert!(matches!(decode_minute_day(day, &non_canonical_zero), Err(HistoryError::Corrupt(_))));

    let non_canonical_one = compress_raw_for_test(&[0x81, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00]);
    assert!(matches!(decode_minute_day(day, &non_canonical_one), Err(HistoryError::Corrupt(_))));

    let overlong_11_bytes = compress_raw_for_test(&[0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]);
    assert!(matches!(decode_minute_day(day, &overlong_11_bytes), Err(HistoryError::Corrupt(_))));

    let overlong_10th_byte = compress_raw_for_test(&[0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]);
    assert!(matches!(decode_minute_day(day, &overlong_10th_byte), Err(HistoryError::Corrupt(_))));

    let non_canonical_delta = compress_raw_for_test(&[0x01, 0x01, 0x82, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    assert!(matches!(decode_minute_day(day, &non_canonical_delta), Err(HistoryError::Corrupt(_))));

    let overlong_delta = compress_raw_for_test(&[
        0x01, 0x01, 0x82, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x04,
    ]);
    assert!(matches!(decode_minute_day(day, &overlong_delta), Err(HistoryError::Corrupt(_))));

    let zero_price = compress_raw_for_test(&[0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    assert!(matches!(decode_minute_day(day, &zero_price), Err(HistoryError::Corrupt(_))));

    let just_over_limit = compress_raw_for_test(&vec![0u8; MAX_DECOMPRESSED_BYTES + 1]);
    assert!(matches!(decode_minute_day(day, &just_over_limit), Err(HistoryError::Corrupt(_))));

    let way_over_limit = compress_raw_for_test(&vec![0u8; MAX_DECOMPRESSED_BYTES + 65_536]);
    assert!(matches!(decode_minute_day(day, &way_over_limit), Err(HistoryError::Corrupt(_))));
}

#[test]
fn codec_round_trips_and_compresses_within_eight_bytes_per_bar() {
    let day = d(2026, 11, 6);
    let single = MinuteDay::new(day, vec![minute_bar(540, 7_500_000, 7_520_000, 7_490_000, 7_510_000, 12_345, 927_109_500)]).unwrap();
    assert_eq!(decode_minute_day(day, &encode_minute_day(&single).unwrap()).unwrap(), single);

    let index_day = MinuteDay::new(
        day,
        vec![
            minute_bar(540, 505_969, 506_120, 505_801, 506_045, 0, 0),
            minute_bar(541, 506_045, 506_500, 506_000, 506_412, 0, 0),
        ],
    )
    .unwrap();
    assert_eq!(decode_minute_day(day, &encode_minute_day(&index_day).unwrap()).unwrap(), index_day);

    let huge = MinuteDay::new(
        day,
        vec![
            minute_bar(540, 100_000_000_000, 100_000_000_500, 99_999_999_500, 100_000_000_000, 500_000_000_000, 500_000_000_000_000_000),
            minute_bar(541, u64::MAX - 10, u64::MAX, u64::MAX - 20, u64::MAX - 5, u64::MAX, u64::MAX),
        ],
    )
    .unwrap();
    assert_eq!(decode_minute_day(day, &encode_minute_day(&huge).unwrap()).unwrap(), huge);

    let mut total_bytes = 0usize;
    let mut total_bars = 0usize;
    for seed in 1..=20u64 {
        let synthetic = synthetic_tick_day(day, seed, 280);
        assert!(synthetic.bars().len() >= 250);
        let encoded = encode_minute_day(&synthetic).unwrap();
        assert_eq!(decode_minute_day(day, &encoded).unwrap(), synthetic);
        total_bytes += encoded.len();
        total_bars += synthetic.bars().len();
    }
    let bytes_per_bar = total_bytes as f64 / total_bars as f64;
    assert!(bytes_per_bar <= 8.0, "expected <= 8.0 bytes/bar, got {bytes_per_bar:.2}");
}
