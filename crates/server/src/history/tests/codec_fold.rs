use std::collections::BTreeMap;
use std::io::Write;

use domain::{Feed, KstDate, KstTime, Ohlcv, Period, Price, TimeOfDay, Venue, Volume};

use crate::market_source::PeriodBar;

use super::super::codec::{
    MAX_DECOMPRESSED_BYTES, MinuteDecoder, compress_raw_for_test, decode_minute_day, encode_minute_day, synthetic_tick_day,
};
use super::super::{
    AdjustmentRatio, BasisPoints, DataKind, FillBound, HistoryError, MinuteBar, MinuteDay, MinuteOfDay, MinuteVenue,
    RebuildPlan, SeriesRead, VenueRebuild, fold_minute_day,
};
use super::{code, d, minute_bar, open_temp_writer, price};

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

fn dense_minute_day(day: KstDate, start_minute: u16, count: u16) -> MinuteDay {
    let mut bars = Vec::with_capacity(usize::from(count));
    let mut price_val = 80_000_000u64;
    for idx in 0..count {
        let idx_u64 = u64::from(idx);
        let minute = start_minute + idx;
        let gap = 1_200_000 + ((idx_u64 * 7_919) % 500_000);
        let open = if idx % 2 == 0 { price_val + gap } else { price_val - gap };
        let step = 1_500_000 + ((idx_u64 * 6_271) % 800_000);
        let close = if idx % 2 == 0 { open - step } else { open + step };
        let high_wick = 2_200_000 + ((idx_u64 * 4_219) % 500_000);
        let low_wick = 2_200_000 + ((idx_u64 * 3_571) % 500_000);
        let high = open.max(close) + high_wick;
        let low = open.min(close) - low_wick;
        let volume = 300_000_000 + idx_u64 * 100_000;
        let approx = ((u128::from(close) * u128::from(volume)) / 100) as u64;
        let traded_won = approx + 150_000_000 + idx_u64 * 50_000;
        bars.push(minute_bar(minute, open, high, low, close, volume, traded_won));
        price_val = close;
    }
    MinuteDay::new(day, bars).unwrap()
}

fn stream_compress_without_content_size(raw: &[u8]) -> Vec<u8> {
    let mut enc = zstd::stream::write::Encoder::new(Vec::new(), 9).unwrap();
    enc.write_all(raw).unwrap();
    let compressed = enc.finish().unwrap();
    assert!(matches!(zstd::zstd_safe::get_frame_content_size(&compressed), Ok(None)));
    let mut out = Vec::with_capacity(1 + compressed.len());
    out.push(1);
    out.extend_from_slice(&compressed);
    out
}

#[tokio::test]
async fn f13_decodes_over_16kib_nxt_721_bars_full_1440_bars_and_unknown_size_zstd_streams() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let nxt_721 = dense_minute_day(day1, 8 * 60, 721);
    let full_1440 = dense_minute_day(day2, 0, 1440);

    let enc_721 = encode_minute_day(&nxt_721).unwrap();
    let enc_1440 = encode_minute_day(&full_1440).unwrap();
    assert!(zstd::zstd_safe::get_frame_content_size(&enc_721[1..]).unwrap().unwrap() > 16 * 1024);
    assert!(zstd::zstd_safe::get_frame_content_size(&enc_1440[1..]).unwrap().unwrap() > 28 * 1024);
    assert_eq!(decode_minute_day(day1, &enc_721).unwrap(), nxt_721);
    assert_eq!(decode_minute_day(day2, &enc_1440).unwrap(), full_1440);

    let raw_1440 = zstd::stream::decode_all(&enc_1440[1..]).unwrap();
    let streamed_1440 = stream_compress_without_content_size(&raw_1440);
    assert_eq!(decode_minute_day(day2, &streamed_1440).unwrap(), full_1440);

    let mut near_limit_raw = vec![0u8; 520_000];
    near_limit_raw[0] = 0x80;
    let streamed_near_limit = stream_compress_without_content_size(&near_limit_raw);
    match decode_minute_day(day2, &streamed_near_limit) {
        Err(HistoryError::Corrupt(msg)) => {
            assert!(!msg.contains("Destination buffer is too small"), "unexpected buffer error: {msg}");
        }
        other => panic!("expected non-buffer Corrupt error, got {other:?}"),
    }

    let over_limit_raw = vec![0u8; MAX_DECOMPRESSED_BYTES + 1];
    let streamed_over_limit = stream_compress_without_content_size(&over_limit_raw);
    match decode_minute_day(day2, &streamed_over_limit) {
        Err(HistoryError::Corrupt(msg)) => assert!(msg.contains("exceeds limit"), "unexpected error: {msg}"),
        other => panic!("expected exceeds-limit Corrupt error, got {other:?}"),
    }

    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Nxt);
    writer
        .put_minute_days_and_extend(
            feed,
            &[nxt_721.clone(), full_1440.clone()],
            FillBound { filled_from: day1, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, day2).await.unwrap();

    assert_eq!(
        reader.minute_days_newest_first(feed, day2, 10).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![full_1440.clone(), nxt_721.clone()] }
    );
    assert_eq!(
        reader.minute_day_all(MinuteVenue::Nxt, day1).await.unwrap(),
        Some(vec![(feed, nxt_721)])
    );
    assert_eq!(
        reader.minute_day_all(MinuteVenue::Nxt, day2).await.unwrap(),
        Some(vec![(feed, full_1440.clone())])
    );

    writer
        .record_adjustment(stock, day2, AdjustmentRatio::new(1, 2).unwrap(), day2)
        .await
        .unwrap();
    writer
        .rebuild_series(RebuildPlan {
            code: stock,
            adjustment_day: day2,
            rebuilt_on: day2,
            scale_minutes_before: Some(day2),
            venues: vec![VenueRebuild {
                venue: Venue::Nxt,
                minute_days: vec![full_1440],
                minute_fill: Some(FillBound { filled_from: day1, earliest: None }),
                daily_bars: vec![],
                daily_fill: None,
            }],
        })
        .await
        .unwrap();
    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed, day2, 10).await.unwrap() else {
        panic!("expected History after scaling >16KiB day");
    };
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].bars().len(), 1440);
    assert_eq!(rows[1].bars().len(), 721);
}

#[test]
fn a_bundle_of_two_zstd_frames_is_corrupt_whether_the_decoder_is_new_or_reused() {
    let day = d(2026, 11, 6);
    let small = synthetic_tick_day(day, 7, 280);
    let encoded = encode_minute_day(&small).unwrap();
    let raw = zstd::stream::decode_all(&encoded[1..]).unwrap();
    let (head, tail) = raw.split_at(raw.len() / 2);
    let mut two_frames = compress_raw_for_test(head);
    two_frames.extend_from_slice(&compress_raw_for_test(tail)[1..]);
    let mut reused = MinuteDecoder::new().unwrap();
    let large = encode_minute_day(&dense_minute_day(day, 0, 1440)).unwrap();
    reused.decode(day, &large).unwrap();
    for decoder in [&mut MinuteDecoder::new().unwrap(), &mut reused] {
        match decoder.decode(day, &two_frames) {
            Err(HistoryError::Corrupt(message)) => assert!(message.contains("exactly one zstd frame"), "{message}"),
            other => panic!("expected a corrupt bundle, got {other:?}"),
        }
    }
    assert_eq!(reused.decode(day, &encoded).unwrap(), small);
}

#[test]
fn every_integer_width_round_trips_in_every_column() {
    let day = d(2026, 11, 6);
    let edges: Vec<u64> = (0..64).flat_map(|bit| [(1u64 << bit) - 1, 1u64 << bit, (1u64 << bit) + 1]).chain([u64::MAX]).collect();
    let pick = |idx: usize, step: usize| edges[(idx * step) % edges.len()];
    let bars: Vec<MinuteBar> = (0..1440usize)
        .map(|idx| {
            let (open, close) = (pick(idx, 1).max(1), pick(idx, 7).max(1));
            let high = open.max(close).saturating_add(pick(idx, 11));
            let low = open.min(close).saturating_sub(pick(idx, 13)).max(1);
            minute_bar(idx as u16, open, high, low, close, pick(idx, 17), pick(idx, 19))
        })
        .collect();

    for bar in &bars {
        let single = MinuteDay::new(day, vec![*bar]).unwrap();
        assert_eq!(decode_minute_day(day, &encode_minute_day(&single).unwrap()).unwrap(), single);
    }
    let full = MinuteDay::new(day, bars).unwrap();
    assert_eq!(decode_minute_day(day, &encode_minute_day(&full).unwrap()).unwrap(), full);
}

#[test]
fn a_broken_integer_of_any_width_is_reported_with_its_cause_in_every_column() {
    let day = d(2026, 11, 6);
    let expect_cause = |raw: &[u8], cause: &str| match decode_minute_day(day, &compress_raw_for_test(raw)) {
        Err(HistoryError::Corrupt(message)) => assert!(message.contains(cause), "{raw:?}: {message}"),
        other => panic!("{raw:?}: expected a corrupt bundle, got {other:?}"),
    };
    let one_bar = [1u8, 1, 2, 0, 0, 0, 1, 0];
    for column in 0..one_bar.len() {
        for width in 2..=9 {
            let mut truncated = one_bar[..column].to_vec();
            truncated.extend(std::iter::repeat_n(0x81, width - 1));
            expect_cause(&truncated, "truncated");

            let mut padded_with_zero = truncated;
            padded_with_zero.push(0);
            expect_cause(&padded_with_zero, "non-canonical");
            padded_with_zero.extend([1; 16]);
            expect_cause(&padded_with_zero, "non-canonical");
        }
    }
}
