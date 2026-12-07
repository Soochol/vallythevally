use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use domain::{Feed, IndexCode, KstDate, Ohlcv, Price, Venue, Volume};

use super::super::codec::synthetic_tick_day;
use super::super::{
    AdjustmentRatio, BasisPoints, CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryError,
    IndexDailyBarSummary, IndexDailyLoad, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, MinuteDay,
    MinuteVenue, ProgramDay, Series, SeriesRead,
};
use super::{code, d, ohlcv, open_temp_writer, sample_minute_day};

#[tokio::test]
async fn f2_index_feed_and_six_tables_round_trip_order_overwrite_and_monotonic_seal() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();

    let kospi = Feed::Index(IndexCode::KOSPI);
    let stock = code("005930");
    let stock_krx = Feed::Stock(stock, Venue::Krx);
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let day3 = d(2026, 11, 9);

    let idx_m1 = sample_minute_day(day1, 505_969);
    let idx_m2 = sample_minute_day(day2, 507_100);
    writer
        .put_minute_days_and_extend(kospi, &[idx_m1.clone(), idx_m2.clone()], FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer
        .put_minute_days_and_extend(
            stock_krx,
            &[sample_minute_day(day1, 7_000_000), sample_minute_day(day2, 7_100_000)],
            FillBound { filled_from: day1, earliest: Some(day1) },
        )
        .await
        .unwrap();

    let stored_idx: (String, i64) = sqlx::query_as("SELECT symbol, venue FROM minute_days WHERE symbol = 'IDX:001' LIMIT 1")
        .fetch_one(&writer.write)
        .await
        .unwrap();
    assert_eq!(stored_idx, ("IDX:001".to_owned(), 3));

    assert_eq!(writer.advance_seal(DataKind::Minute, day2).await.unwrap(), day2);
    assert_eq!(writer.advance_seal(DataKind::Minute, day1).await.unwrap(), day2);

    assert_eq!(
        reader.minute_days_newest_first(kospi, day3, 10).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![idx_m2.clone(), idx_m1.clone()] }
    );
    assert_eq!(
        reader.minute_day_all(MinuteVenue::Index, day2).await.unwrap(),
        Some(vec![(kospi, idx_m2.clone())])
    );

    let idx_d1 = DailyBar { day: day1, ohlcv: ohlcv(505_000, 508_000, 504_000, 506_000, 100), traded_won: None };
    let idx_d2 = DailyBar { day: day2, ohlcv: ohlcv(506_000, 510_000, 505_500, 509_000, 120), traded_won: Some(1_000) };
    writer
        .put_daily_bars_and_extend(kospi, &[idx_d2, idx_d1], FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Daily, day2).await.unwrap();
    assert_eq!(
        reader.daily_bars(kospi, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![idx_d1, idx_d2] }
    );

    let idx_d2_replaced = DailyBar { day: day2, ohlcv: ohlcv(506_000, 512_000, 505_500, 511_000, 150), traded_won: Some(2_000) };
    writer.put_daily_bars(kospi, &[idx_d2_replaced]).await.unwrap();
    assert_eq!(
        reader.daily_bars(kospi, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![idx_d1, idx_d2_replaced] }
    );

    let inv_rows = vec![
        InvestorDay {
            day: day2,
            side: InvestorSide::Sell,
            unit: InvestorUnit::Quantity,
            flows: InvestorFlows { individual: Some(10), foreign: Some(20), ..InvestorFlows::default() },
        },
        InvestorDay {
            day: day1,
            side: InvestorSide::Buy,
            unit: InvestorUnit::Amount,
            flows: InvestorFlows { institution: Some(30), pension: Some(40), ..InvestorFlows::default() },
        },
    ];
    writer
        .put_investor_days_and_extend(stock, Venue::Krx, &inv_rows, FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Investor, day2).await.unwrap();
    assert_eq!(
        reader.investor_days(stock, Venue::Krx, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![inv_rows[1], inv_rows[0]] }
    );

    let prog_rows = vec![
        ProgramDay { day: day2, buy_qty: Some(1), sell_qty: Some(2), buy_won: Some(3), sell_won: Some(4) },
        ProgramDay { day: day1, buy_qty: Some(5), sell_qty: None, buy_won: Some(7), sell_won: None },
    ];
    writer
        .put_program_days_and_extend(stock, Venue::Combined, &prog_rows, FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Program, day2).await.unwrap();
    assert_eq!(
        reader.program_days(stock, Venue::Combined, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![prog_rows[1], prog_rows[0]] }
    );

    writer
        .extend_fill(Series::Daily(kospi), FillBound { filled_from: day2, earliest: None })
        .await
        .unwrap();
    assert_eq!(
        reader.daily_bars(kospi, day1, day2).await.unwrap(),
        SeriesRead::History { from: day1, through: day2, rows: vec![idx_d1, idx_d2_replaced] }
    );
}

#[tokio::test]
async fn f4_out_of_range_years_fail_before_write_and_leave_tables_unchanged() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let good_day = d(2026, 11, 6);

    for bad_day in [d(1899, 12, 31), d(10_000, 1, 1), d(0, 6, 15)] {
        assert!(matches!(
            MinuteDay::new(bad_day, sample_minute_day(good_day, 7_000_000).into_bars()),
            Err(HistoryError::DayOutOfRange(day)) if day == bad_day
        ));

        let daily_mix = vec![
            DailyBar { day: good_day, ohlcv: ohlcv(100, 110, 90, 105, 10), traded_won: Some(100) },
            DailyBar { day: bad_day, ohlcv: ohlcv(100, 110, 90, 105, 10), traded_won: Some(100) },
        ];
        assert!(matches!(writer.put_daily_bars(feed, &daily_mix).await, Err(HistoryError::DayOutOfRange(_))));
        assert!(matches!(
            writer
                .put_daily_bars_and_extend(feed, &daily_mix[..1], FillBound { filled_from: bad_day, earliest: None })
                .await,
            Err(HistoryError::DayOutOfRange(_))
        ));

        let inv_mix = vec![
            InvestorDay { day: good_day, side: InvestorSide::Buy, unit: InvestorUnit::Amount, flows: InvestorFlows::default() },
            InvestorDay { day: bad_day, side: InvestorSide::Buy, unit: InvestorUnit::Amount, flows: InvestorFlows::default() },
        ];
        assert!(matches!(
            writer.put_investor_days(stock, Venue::Krx, &inv_mix).await,
            Err(HistoryError::DayOutOfRange(_))
        ));

        let prog_mix = vec![
            ProgramDay { day: good_day, buy_qty: Some(1), sell_qty: None, buy_won: None, sell_won: None },
            ProgramDay { day: bad_day, buy_qty: Some(1), sell_qty: None, buy_won: None, sell_won: None },
        ];
        assert!(matches!(
            writer.put_program_days(stock, Venue::Krx, &prog_mix).await,
            Err(HistoryError::DayOutOfRange(_))
        ));

        let foreign_mix = vec![
            ForeignHoldingDay { day: good_day, shares: 10, weight: BasisPoints::new(100).unwrap() },
            ForeignHoldingDay { day: bad_day, shares: 10, weight: BasisPoints::new(100).unwrap() },
        ];
        assert!(matches!(writer.put_foreign_days(stock, &foreign_mix).await, Err(HistoryError::DayOutOfRange(_))));

        let credit_mix = vec![
            CreditDay { day: good_day, balance_rate: BasisPoints::new(100).unwrap() },
            CreditDay { day: bad_day, balance_rate: BasisPoints::new(100).unwrap() },
        ];
        assert!(matches!(writer.put_credit_days(stock, &credit_mix).await, Err(HistoryError::DayOutOfRange(_))));

        assert!(matches!(
            writer.extend_fill(Series::Daily(feed), FillBound { filled_from: bad_day, earliest: None }).await,
            Err(HistoryError::DayOutOfRange(_))
        ));
        assert!(matches!(writer.advance_seal(DataKind::Daily, bad_day).await, Err(HistoryError::DayOutOfRange(_))));
        assert!(matches!(
            writer.record_adjustment(stock, bad_day, AdjustmentRatio::new(1, 2).unwrap(), good_day).await,
            Err(HistoryError::DayOutOfRange(_))
        ));
        assert!(matches!(
            writer.record_adjustment(stock, good_day, AdjustmentRatio::new(1, 2).unwrap(), bad_day).await,
            Err(HistoryError::DayOutOfRange(_))
        ));
    }

    for (table, query) in [
        ("minute_days", "SELECT COUNT(*) FROM minute_days"),
        ("daily_bars", "SELECT COUNT(*) FROM daily_bars"),
        ("investor_days", "SELECT COUNT(*) FROM investor_days"),
        ("program_days", "SELECT COUNT(*) FROM program_days"),
        ("foreign_days", "SELECT COUNT(*) FROM foreign_days"),
        ("credit_days", "SELECT COUNT(*) FROM credit_days"),
        ("seals", "SELECT COUNT(*) FROM seals"),
        ("fill_progress", "SELECT COUNT(*) FROM fill_progress"),
        ("adjustment_events", "SELECT COUNT(*) FROM adjustment_events"),
    ] {
        let count: i64 = sqlx::query_scalar(query)
            .fetch_one(&writer.write)
            .await
            .unwrap();
        assert_eq!(count, 0, "expected {table} to remain empty after DayOutOfRange failures");
    }

    let valid_bar = DailyBar { day: good_day, ohlcv: ohlcv(100, 110, 90, 105, 10), traded_won: Some(100) };
    writer
        .put_daily_bars_and_extend(feed, &[valid_bar], FillBound { filled_from: good_day, earliest: None })
        .await
        .unwrap();
    assert_eq!(writer.advance_seal(DataKind::Daily, good_day).await.unwrap(), good_day);
    assert_eq!(
        reader.daily_bars(feed, good_day, good_day).await.unwrap(),
        SeriesRead::History { from: good_day, through: good_day, rows: vec![valid_bar] }
    );
}

#[tokio::test]
async fn f8_reads_clamp_strictly_to_filled_from_through_seal() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let days: Vec<KstDate> = (1..=10).map(|day| d(2026, 11, day)).collect();
    let filled_from = d(2026, 11, 5);
    let sealed_through = d(2026, 11, 8);
    let bound = FillBound { filled_from, earliest: None };

    let minute_rows: Vec<MinuteDay> = days.iter().map(|&day| sample_minute_day(day, 7_000_000)).collect();
    writer.put_minute_days_and_extend(feed, &minute_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::Minute, sealed_through).await.unwrap();

    let daily_rows: Vec<DailyBar> = days
        .iter()
        .map(|&day| DailyBar { day, ohlcv: ohlcv(10_000, 10_500, 9_500, 10_200, 50), traded_won: Some(500) })
        .collect();
    writer.put_daily_bars_and_extend(feed, &daily_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::Daily, sealed_through).await.unwrap();

    let inv_rows: Vec<InvestorDay> = days
        .iter()
        .map(|&day| InvestorDay {
            day,
            side: InvestorSide::Buy,
            unit: InvestorUnit::Amount,
            flows: InvestorFlows { individual: Some(1), ..InvestorFlows::default() },
        })
        .collect();
    writer.put_investor_days_and_extend(stock, Venue::Krx, &inv_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::Investor, sealed_through).await.unwrap();

    let prog_rows: Vec<ProgramDay> = days
        .iter()
        .map(|&day| ProgramDay { day, buy_qty: Some(1), sell_qty: None, buy_won: None, sell_won: None })
        .collect();
    writer.put_program_days_and_extend(stock, Venue::Krx, &prog_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::Program, sealed_through).await.unwrap();

    let foreign_rows: Vec<ForeignHoldingDay> = days
        .iter()
        .map(|&day| ForeignHoldingDay { day, shares: 100, weight: BasisPoints::new(500).unwrap() })
        .collect();
    writer.put_foreign_days_and_extend(stock, &foreign_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::ForeignHolding, sealed_through).await.unwrap();

    let credit_rows: Vec<CreditDay> = days
        .iter()
        .map(|&day| CreditDay { day, balance_rate: BasisPoints::new(200).unwrap() })
        .collect();
    writer.put_credit_days_and_extend(stock, &credit_rows, bound).await.unwrap();
    writer.advance_seal(DataKind::Credit, sealed_through).await.unwrap();

    let expected_asc = vec![d(2026, 11, 5), d(2026, 11, 6), d(2026, 11, 7), d(2026, 11, 8)];
    let expected_desc = vec![d(2026, 11, 8), d(2026, 11, 7), d(2026, 11, 6), d(2026, 11, 5)];

    let SeriesRead::History { from, through, rows } =
        reader.minute_days_newest_first(feed, d(2026, 11, 10), 100).await.unwrap()
    else {
        panic!("expected History for minute_days");
    };
    assert_eq!((from, through), (filled_from, sealed_through));
    assert_eq!(rows.iter().map(MinuteDay::day).collect::<Vec<_>>(), expected_desc);

    let SeriesRead::History { rows, .. } = reader.daily_bars(feed, d(2026, 11, 1), d(2026, 11, 10)).await.unwrap()
    else {
        panic!("expected History for daily_bars");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), expected_asc);

    let SeriesRead::History { rows, .. } =
        reader.investor_days(stock, Venue::Krx, d(2026, 11, 1), d(2026, 11, 10)).await.unwrap()
    else {
        panic!("expected History for investor_days");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), expected_asc);

    let SeriesRead::History { rows, .. } =
        reader.program_days(stock, Venue::Krx, d(2026, 11, 1), d(2026, 11, 10)).await.unwrap()
    else {
        panic!("expected History for program_days");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), expected_asc);

    let SeriesRead::History { rows, .. } = reader.foreign_days(stock, d(2026, 11, 1), d(2026, 11, 10)).await.unwrap()
    else {
        panic!("expected History for foreign_days");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), expected_asc);

    let SeriesRead::History { rows, .. } = reader.credit_days(stock, d(2026, 11, 1), d(2026, 11, 10)).await.unwrap()
    else {
        panic!("expected History for credit_days");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), expected_asc);

    assert_eq!(reader.minute_day_all(MinuteVenue::Krx, d(2026, 11, 4)).await.unwrap(), Some(Vec::new()));
    assert_eq!(reader.minute_day_all(MinuteVenue::Krx, d(2026, 11, 5)).await.unwrap().unwrap().len(), 1);
    assert_eq!(reader.minute_day_all(MinuteVenue::Krx, d(2026, 11, 9)).await.unwrap(), None);
}

#[tokio::test(flavor = "current_thread")]
async fn f9_blocking_decode_and_encode_do_not_starve_current_thread_runtime() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader().clone();
    let feed = Feed::Stock(code("005930"), Venue::Krx);
    let mut days = Vec::with_capacity(180);
    let mut cursor = d(2026, 1, 2);
    while days.len() < 180 {
        days.push(synthetic_tick_day(cursor, days.len() as u64 + 1, 280));
        cursor = cursor.add_days(1);
    }
    let first_day = days.first().unwrap().day();
    let last_day = days.last().unwrap().day();

    let stop_encode = Arc::new(AtomicBool::new(false));
    let encode_ticks = Arc::new(AtomicUsize::new(0));
    let stop_clone = stop_encode.clone();
    let ticks_clone = encode_ticks.clone();
    let encode_ticker = tokio::spawn(async move {
        while !stop_clone.load(Ordering::Relaxed) {
            ticks_clone.fetch_add(1, Ordering::Relaxed);
            tokio::task::yield_now().await;
        }
    });

    writer
        .put_minute_days_and_extend(feed, &days, FillBound { filled_from: first_day, earliest: None })
        .await
        .unwrap();
    stop_encode.store(true, Ordering::Relaxed);
    encode_ticker.await.unwrap();
    assert!(encode_ticks.load(Ordering::Relaxed) > 0);

    writer.advance_seal(DataKind::Minute, last_day).await.unwrap();

    let stop_decode = Arc::new(AtomicBool::new(false));
    let decode_ticks = Arc::new(AtomicUsize::new(0));
    let stop_clone = stop_decode.clone();
    let ticks_clone = decode_ticks.clone();
    let decode_ticker = tokio::spawn(async move {
        while !stop_clone.load(Ordering::Relaxed) {
            ticks_clone.fetch_add(1, Ordering::Relaxed);
            tokio::task::yield_now().await;
        }
    });

    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed, last_day, 180).await.unwrap() else {
        panic!("expected History");
    };
    stop_decode.store(true, Ordering::Relaxed);
    decode_ticker.await.unwrap();
    assert_eq!(rows.len(), 180);
    assert!(decode_ticks.load(Ordering::Relaxed) > 0);

    let extra_symbols: Vec<(Feed, Vec<MinuteDay>)> = (1..=24usize)
        .map(|i| {
            let sym = code(&format!("{i:06}"));
            let f = Feed::Stock(sym, Venue::Krx);
            (f, vec![synthetic_tick_day(last_day, i as u64 + 500, 280)])
        })
        .collect();
    let batch: Vec<(Feed, &[MinuteDay])> = extra_symbols.iter().map(|(f, d)| (*f, d.as_slice())).collect();
    writer.put_minute_days_batch(&batch).await.unwrap();
    for (f, _) in &extra_symbols {
        writer
            .extend_fill(Series::Minute(*f), FillBound { filled_from: last_day, earliest: None })
            .await
            .unwrap();
    }

    let stop_all = Arc::new(AtomicBool::new(false));
    let all_ticks = Arc::new(AtomicUsize::new(0));
    let stop_clone = stop_all.clone();
    let ticks_clone = all_ticks.clone();
    let all_ticker = tokio::spawn(async move {
        while !stop_clone.load(Ordering::Relaxed) {
            ticks_clone.fetch_add(1, Ordering::Relaxed);
            tokio::task::yield_now().await;
        }
    });
    let all = reader.minute_day_all(MinuteVenue::Krx, last_day).await.unwrap().unwrap();
    stop_all.store(true, Ordering::Relaxed);
    all_ticker.await.unwrap();
    assert_eq!(all.len(), 25);
    assert!(all_ticks.load(Ordering::Relaxed) > 0);
}

#[tokio::test]
async fn fill_progress_all_and_fill_bound_cover_all_series_kinds() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();

    let stock = code("005930");
    let stock_krx = Feed::Stock(stock, Venue::Krx);
    let kospi = Feed::Index(IndexCode::KOSPI);
    let d1 = d(2026, 10, 1);
    let d2 = d(2026, 10, 2);
    let d3 = d(2026, 10, 5);

    assert!(reader.fill_progress_all().await.unwrap().is_empty());
    assert_eq!(reader.fill_bound(Series::Daily(stock_krx)).await.unwrap(), None);

    let entries = [
        (Series::Minute(stock_krx), FillBound { filled_from: d2, earliest: Some(d1) }),
        (Series::Minute(kospi), FillBound { filled_from: d3, earliest: None }),
        (Series::Daily(stock_krx), FillBound { filled_from: d1, earliest: Some(d1) }),
        (Series::Daily(kospi), FillBound { filled_from: d2, earliest: None }),
        (Series::Investor(stock, Venue::Combined), FillBound { filled_from: d2, earliest: Some(d2) }),
        (Series::Program(stock, Venue::Nxt), FillBound { filled_from: d3, earliest: None }),
        (Series::ForeignHolding(stock), FillBound { filled_from: d1, earliest: None }),
        (Series::Credit(stock), FillBound { filled_from: d2, earliest: Some(d1) }),
    ];
    writer.extend_fill_batch(&entries).await.unwrap();

    let all = reader.fill_progress_all().await.unwrap();
    assert_eq!(all.len(), entries.len());
    for (series, bound) in entries {
        assert_eq!(all.get(&series), Some(&bound));
        assert_eq!(reader.fill_bound(series).await.unwrap(), Some(bound));
    }
    assert_eq!(reader.fill_bound(Series::Credit(code("000660"))).await.unwrap(), None);
}

#[tokio::test]
async fn reader_raw_inspection_helpers_bypass_seals_and_pending_adjustments() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();

    let stock = code("005930");
    let krx = Feed::Stock(stock, Venue::Krx);
    let nxt = Feed::Stock(stock, Venue::Nxt);
    let combined = Feed::Stock(stock, Venue::Combined);
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let day3 = d(2026, 11, 9);

    let bar1 = DailyBar { day: day1, ohlcv: ohlcv(10_000, 10_500, 9_500, 10_200, 50), traded_won: Some(500) };
    let bar2 = DailyBar { day: day2, ohlcv: ohlcv(10_200, 10_800, 10_000, 10_600, 70), traded_won: None };
    writer.put_daily_bars(krx, &[bar2, bar1]).await.unwrap();

    let min_day = sample_minute_day(day2, 7_000_000);
    writer.put_minute_days(nxt, std::slice::from_ref(&min_day)).await.unwrap();
    writer
        .extend_fill(Series::Daily(combined), FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer
        .extend_fill(Series::ForeignHolding(stock), FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer
        .extend_fill(Series::Credit(stock), FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();

    writer
        .record_adjustment(stock, day2, AdjustmentRatio::new(1, 2).unwrap(), day3)
        .await
        .unwrap();

    assert_eq!(reader.daily_bars(krx, day1, day3).await.unwrap(), SeriesRead::CurrentPath);
    assert_eq!(reader.minute_days_newest_first(nxt, day3, 5).await.unwrap(), SeriesRead::CurrentPath);

    assert_eq!(reader.stored_daily_bars(krx, day1, day3).await.unwrap(), vec![bar1, bar2]);
    assert_eq!(reader.stored_daily_bars(krx, day2, day2).await.unwrap(), vec![bar2]);
    assert_eq!(reader.stored_daily_bars(krx, day3, day1).await.unwrap(), Vec::new());

    assert_eq!(reader.stored_minute_day(nxt, day2).await.unwrap(), Some(min_day));
    assert_eq!(reader.stored_minute_day(nxt, day1).await.unwrap(), None);

    assert_eq!(
        reader.stored_venues(stock).await.unwrap(),
        vec![Venue::Combined, Venue::Krx, Venue::Nxt]
    );
    assert_eq!(reader.stored_venues(code("000660")).await.unwrap(), Vec::new());
}

#[tokio::test]
async fn index_daily_closes_if_changed_returns_domain_prices_named_summary_and_detects_in_place_updates() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();

    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let sector = IndexCode::parse("013").unwrap();
    let codes = [IndexCode::KOSPI, sector];

    let bar = |day: KstDate, centi: u64| DailyBar {
        day,
        ohlcv: Ohlcv::try_new(
            Price::from_centi(centi).unwrap(),
            Price::from_centi(centi).unwrap(),
            Price::from_centi(centi).unwrap(),
            Price::from_centi(centi).unwrap(),
            Volume(1_000),
        )
        .unwrap(),
        traded_won: None,
    };
    writer
        .put_daily_bars_and_extend(
            Feed::Index(IndexCode::KOSPI),
            &[bar(day1, 250_000), bar(day2, 251_000)],
            FillBound { filled_from: day1, earliest: None },
        )
        .await
        .unwrap();
    writer
        .put_daily_bars_and_extend(
            Feed::Index(sector),
            &[bar(day1, 100_000), bar(day2, 102_500)],
            FillBound { filled_from: day1, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Daily, day2).await.unwrap();

    let IndexDailyLoad::Loaded { fingerprint: fp1, by_code } = reader
        .index_daily_closes_if_changed(&codes, 30, None)
        .await
        .unwrap()
    else {
        panic!("cold read must load closes");
    };
    assert_eq!(fp1.sealed_through, Some(day2));
    assert_eq!(
        by_code.get(&sector).unwrap(),
        &vec![(day1, Price::from_centi(100_000).unwrap()), (day2, Price::from_centi(102_500).unwrap())]
    );
    assert_eq!(
        fp1.bar_summary,
        vec![
            IndexDailyBarSummary { code: IndexCode::KOSPI, count: 2, latest_day: Some(day2), close_centi_sum: 501_000 },
            IndexDailyBarSummary { code: sector, count: 2, latest_day: Some(day2), close_centi_sum: 202_500 },
        ]
    );

    let unchanged = reader
        .index_daily_closes_if_changed(&codes, 30, Some(&fp1))
        .await
        .unwrap();
    assert!(matches!(unchanged, IndexDailyLoad::Unchanged));

    writer
        .put_daily_bars_and_extend(
            Feed::Index(sector),
            &[bar(day2, 103_000)],
            FillBound { filled_from: day1, earliest: None },
        )
        .await
        .unwrap();

    let IndexDailyLoad::Loaded { fingerprint: fp2, by_code: updated } = reader
        .index_daily_closes_if_changed(&codes, 30, Some(&fp1))
        .await
        .unwrap()
    else {
        panic!("in-place bar update must reload");
    };
    assert_eq!(updated.get(&sector).unwrap()[1], (day2, Price::from_centi(103_000).unwrap()));
    assert_eq!(fp2.bar_summary[1].close_centi_sum, 203_000);
}
