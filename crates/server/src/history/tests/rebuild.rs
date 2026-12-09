use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::{Feed, Venue};
use tokio::sync::Barrier;

use super::super::codec::synthetic_tick_day;
use super::super::{
    AdjustmentRatio, AdjustmentState, DailyBar, DataKind, FillBound, HistoryError, MinuteDay, PendingAdjustment,
    RebuildPlan, SeriesRead, VenueRebuild,
};
use super::{code, d, minute_bar, ohlcv, open_temp_writer, sample_minute_day};

#[tokio::test]
async fn f2_adjustments_preserve_rebuilt_and_reject_unknown_or_duplicate() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let adj_day = d(2026, 5, 4);
    let found_on = d(2026, 5, 5);
    let rebuilt_on = d(2026, 5, 6);
    let ratio = AdjustmentRatio::new(1, 50).unwrap();

    let unknown_plan = RebuildPlan {
        code: stock,
        adjustment_day: adj_day,
        rebuilt_on,
        scale_minutes_before: None,
        venues: vec![],
    };
    assert!(matches!(
        writer.rebuild_series(unknown_plan).await,
        Err(HistoryError::UnknownAdjustment { code: c, day }) if c == stock && day == adj_day
    ));

    let state1 = writer.record_adjustment(stock, adj_day, ratio, found_on).await.unwrap();
    assert_eq!(state1, AdjustmentState::Pending { ratio, found_on });
    assert_eq!(
        reader.pending_adjustments().await.unwrap(),
        vec![PendingAdjustment { code: stock, day: adj_day, ratio, found_on }]
    );

    let other_ratio = AdjustmentRatio::new(1, 2).unwrap();
    let state2 = writer.record_adjustment(stock, adj_day, other_ratio, d(2026, 5, 9)).await.unwrap();
    assert_eq!(state2, AdjustmentState::Pending { ratio, found_on });

    let dup_plan = RebuildPlan {
        code: stock,
        adjustment_day: adj_day,
        rebuilt_on,
        scale_minutes_before: None,
        venues: vec![
            VenueRebuild {
                venue: Venue::Krx,
                minute_days: vec![],
                minute_fill: None,
                daily_bars: vec![],
                daily_fill: None,
            },
            VenueRebuild {
                venue: Venue::Krx,
                minute_days: vec![],
                minute_fill: None,
                daily_bars: vec![],
                daily_fill: None,
            },
        ],
    };
    assert!(matches!(writer.rebuild_series(dup_plan).await, Err(HistoryError::DuplicateVenue(Venue::Krx))));

    let valid_plan = RebuildPlan {
        code: stock,
        adjustment_day: adj_day,
        rebuilt_on,
        scale_minutes_before: None,
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![sample_minute_day(adj_day, 5_000_000)],
            minute_fill: Some(FillBound { filled_from: adj_day, earliest: None }),
            daily_bars: vec![DailyBar { day: adj_day, ohlcv: ohlcv(5_000_000, 5_100_000, 4_900_000, 5_050_000, 1_000), traded_won: Some(50_000_000) }],
            daily_fill: Some(FillBound { filled_from: adj_day, earliest: None }),
        }],
    };
    writer.rebuild_series(valid_plan.clone()).await.unwrap();
    writer.advance_seal(DataKind::Minute, adj_day).await.unwrap();
    assert!(reader.pending_adjustments().await.unwrap().is_empty());

    let state3 = writer.record_adjustment(stock, adj_day, other_ratio, d(2026, 5, 10)).await.unwrap();
    assert_eq!(state3, AdjustmentState::Rebuilt { ratio, found_on, rebuilt_on });
    assert!(reader.pending_adjustments().await.unwrap().is_empty());
    assert!(matches!(
        reader.minute_days_newest_first(feed, adj_day, 5).await.unwrap(),
        SeriesRead::History { .. }
    ));

    assert!(matches!(
        writer.rebuild_series(valid_plan).await,
        Err(HistoryError::AlreadyRebuilt { code: c, day, rebuilt_on: r })
            if c == stock && day == adj_day && r == rebuilt_on
    ));
}

#[tokio::test]
async fn f3_rebuild_scales_minutes_before_cutoff_and_clamps_to_one_centi() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let old_day = d(2026, 5, 1);
    let cutoff = d(2026, 5, 4);
    let after_day = d(2026, 5, 5);

    let tiny_and_normal = MinuteDay::new(
        old_day,
        vec![
            minute_bar(540, 1, 2, 1, 2, 100, 777),
            minute_bar(541, 10_000, 10_200, 9_800, 10_100, 50, 505_000),
        ],
    )
    .unwrap();
    let old_cutoff = sample_minute_day(cutoff, 10_000);
    writer
        .put_minute_days_and_extend(
            feed,
            &[tiny_and_normal, old_cutoff],
            FillBound { filled_from: old_day, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, after_day).await.unwrap();

    let ratio = AdjustmentRatio::new(1, 10).unwrap();
    writer.record_adjustment(stock, cutoff, ratio, after_day).await.unwrap();
    assert_eq!(reader.minute_days_newest_first(feed, after_day, 10).await.unwrap(), SeriesRead::CurrentPath);

    let replacement = sample_minute_day(cutoff, 1_000);
    let plan = RebuildPlan {
        code: stock,
        adjustment_day: cutoff,
        rebuilt_on: after_day,
        scale_minutes_before: Some(cutoff),
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![replacement.clone()],
            minute_fill: Some(FillBound { filled_from: old_day, earliest: None }),
            daily_bars: vec![],
            daily_fill: None,
        }],
    };
    writer.rebuild_series(plan).await.unwrap();

    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed, after_day, 10).await.unwrap() else {
        panic!("expected History after rebuild");
    };
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0], replacement);

    let scaled_old = &rows[1];
    assert_eq!(scaled_old.day(), old_day);
    let b0 = scaled_old.bars()[0];
    assert_eq!(b0.ohlcv().open().centi(), 1);
    assert_eq!(b0.ohlcv().high().centi(), 1);
    assert_eq!(b0.ohlcv().low().centi(), 1);
    assert_eq!(b0.ohlcv().close().centi(), 1);
    assert_eq!(b0.ohlcv().volume().0, 1_000);
    assert_eq!(b0.traded_won(), 777);

    let b1 = scaled_old.bars()[1];
    assert_eq!(b1.ohlcv().open().centi(), 1_000);
    assert_eq!(b1.ohlcv().high().centi(), 1_020);
    assert_eq!(b1.ohlcv().low().centi(), 980);
    assert_eq!(b1.ohlcv().close().centi(), 1_010);
    assert_eq!(b1.ohlcv().volume().0, 500);
    assert_eq!(b1.traded_won(), 505_000);
}

#[tokio::test]
async fn f3_rebuild_series_rolls_back_atomically_on_mid_tx_failure() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let day1 = d(2026, 5, 1);
    let day2 = d(2026, 5, 4);

    let old_min = sample_minute_day(day1, 10_000);
    let old_daily = DailyBar { day: day1, ohlcv: ohlcv(10_000, 10_500, 9_500, 10_200, 100), traded_won: Some(1_000) };
    writer
        .put_minute_days_and_extend(feed, std::slice::from_ref(&old_min), FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer
        .put_daily_bars_and_extend(feed, &[old_daily], FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, day2).await.unwrap();
    writer.advance_seal(DataKind::Daily, day2).await.unwrap();

    writer
        .record_adjustment(stock, day2, AdjustmentRatio::new(1, 2).unwrap(), day2)
        .await
        .unwrap();

    let new_min = sample_minute_day(day2, 5_000);
    let new_daily = DailyBar { day: day2, ohlcv: ohlcv(5_000, 5_200, 4_800, 5_100, 200), traded_won: Some(1_000) };
    let plan = RebuildPlan {
        code: stock,
        adjustment_day: day2,
        rebuilt_on: day2,
        scale_minutes_before: None,
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![new_min.clone()],
            minute_fill: Some(FillBound { filled_from: day2, earliest: None }),
            daily_bars: vec![new_daily],
            daily_fill: Some(FillBound { filled_from: day2, earliest: None }),
        }],
    };

    sqlx::query(
        "CREATE TRIGGER abort_rebuild_update BEFORE UPDATE ON adjustment_events
         BEGIN SELECT RAISE(ABORT, 'injected mid-transaction rebuild failure'); END",
    )
    .execute(&writer.write)
    .await
    .unwrap();
    assert!(matches!(writer.rebuild_series(plan.clone()).await, Err(HistoryError::Sqlx(_))));
    sqlx::query("DROP TRIGGER abort_rebuild_update").execute(&writer.write).await.unwrap();

    assert_eq!(reader.pending_adjustments().await.unwrap().len(), 1);
    let min_days_in_db: Vec<i64> = sqlx::query_scalar("SELECT day FROM minute_days WHERE symbol = '005930'")
        .fetch_all(&writer.write)
        .await
        .unwrap();
    assert_eq!(min_days_in_db, vec![20_260_501]);
    let daily_days_in_db: Vec<i64> = sqlx::query_scalar("SELECT day FROM daily_bars WHERE symbol = '005930'")
        .fetch_all(&writer.write)
        .await
        .unwrap();
    assert_eq!(daily_days_in_db, vec![20_260_501]);
    let fill_from_in_db: i64 = sqlx::query_scalar(
        "SELECT filled_from FROM fill_progress WHERE kind = 0 AND symbol = '005930' AND venue = 0",
    )
    .fetch_one(&writer.write)
    .await
    .unwrap();
    assert_eq!(fill_from_in_db, 20_260_501);

    writer.rebuild_series(plan).await.unwrap();
    assert_eq!(
        reader.minute_days_newest_first(feed, day2, 10).await.unwrap(),
        SeriesRead::History { from: day2, through: day2, rows: vec![new_min] }
    );
    assert_eq!(
        reader.daily_bars(feed, day1, day2).await.unwrap(),
        SeriesRead::History { from: day2, through: day2, rows: vec![new_daily] }
    );
}

#[tokio::test]
async fn f3_concurrent_reader_sees_only_old_current_path_or_new_deterministic_and_500_rounds() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader().clone();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let day1 = d(2026, 5, 1);
    let day2 = d(2026, 5, 4);
    let seal_day = d(2026, 12, 31);

    let init_price = 10_000u64;
    let init_minutes = vec![sample_minute_day(day1, init_price), sample_minute_day(day2, init_price)];
    let init_daily = vec![
        DailyBar { day: day1, ohlcv: ohlcv(init_price, init_price + 100, init_price - 100, init_price, 10), traded_won: Some(100) },
        DailyBar { day: day2, ohlcv: ohlcv(init_price, init_price + 100, init_price - 100, init_price, 10), traded_won: Some(100) },
    ];
    writer
        .put_minute_days_and_extend(feed, &init_minutes, FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer
        .put_daily_bars_and_extend(feed, &init_daily, FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, seal_day).await.unwrap();
    writer.advance_seal(DataKind::Daily, seal_day).await.unwrap();

    let barrier = Arc::new(Barrier::new(2));
    let reader_det = reader.clone();
    let barrier_det = barrier.clone();
    let det_reader = tokio::spawn(async move {
        let m_old = reader_det.minute_days_newest_first(feed, seal_day, 10).await.unwrap();
        assert!(matches!(m_old, SeriesRead::History { ref rows, .. } if rows.len() == 2 && rows.iter().all(|r| r.bars()[0].ohlcv().open().centi() == 10_000)));
        barrier_det.wait().await;

        barrier_det.wait().await;
        assert_eq!(reader_det.minute_days_newest_first(feed, seal_day, 10).await.unwrap(), SeriesRead::CurrentPath);
        assert_eq!(reader_det.daily_bars(feed, day1, seal_day).await.unwrap(), SeriesRead::CurrentPath);
        barrier_det.wait().await;

        barrier_det.wait().await;
        let m_new = reader_det.minute_days_newest_first(feed, seal_day, 10).await.unwrap();
        assert!(matches!(m_new, SeriesRead::History { ref rows, .. } if rows.len() == 2 && rows.iter().all(|r| r.bars()[0].ohlcv().open().centi() == 20_000)));
        let d_new = reader_det.daily_bars(feed, day1, seal_day).await.unwrap();
        assert!(matches!(d_new, SeriesRead::History { ref rows, .. } if rows.len() == 2 && rows.iter().all(|r| r.ohlcv.open().centi() == 20_000)));
    });

    barrier.wait().await;
    writer
        .record_adjustment(stock, d(2026, 6, 1), AdjustmentRatio::new(2, 1).unwrap(), d(2026, 6, 1))
        .await
        .unwrap();
    barrier.wait().await;
    barrier.wait().await;
    writer
        .rebuild_series(RebuildPlan {
            code: stock,
            adjustment_day: d(2026, 6, 1),
            rebuilt_on: d(2026, 6, 2),
            scale_minutes_before: None,
            venues: vec![VenueRebuild {
                venue: Venue::Krx,
                minute_days: vec![sample_minute_day(day1, 20_000), sample_minute_day(day2, 20_000)],
                minute_fill: Some(FillBound { filled_from: day1, earliest: None }),
                daily_bars: vec![
                    DailyBar { day: day1, ohlcv: ohlcv(20_000, 20_100, 19_900, 20_000, 10), traded_won: Some(100) },
                    DailyBar { day: day2, ohlcv: ohlcv(20_000, 20_100, 19_900, 20_000, 10), traded_won: Some(100) },
                ],
                daily_fill: Some(FillBound { filled_from: day1, earliest: None }),
            }],
        })
        .await
        .unwrap();
    barrier.wait().await;
    det_reader.await.unwrap();

    let done = Arc::new(AtomicBool::new(false));
    let done_r = done.clone();
    let reader_stress = reader.clone();
    let stress_reader = tokio::spawn(async move {
        let mut saw_history = 0usize;
        let mut saw_current_path = 0usize;
        while !done_r.load(Ordering::Relaxed) {
            match reader_stress.minute_days_newest_first(feed, seal_day, 10).await.unwrap() {
                SeriesRead::CurrentPath => saw_current_path += 1,
                SeriesRead::History { rows, .. } => {
                    saw_history += 1;
                    assert_eq!(rows.len(), 2);
                    let p0 = rows[0].bars()[0].ohlcv().open().centi();
                    let p1 = rows[1].bars()[0].ohlcv().open().centi();
                    assert_eq!(p0, p1, "mixed minute prices observed across days: {p0} vs {p1}");
                }
            }
            match reader_stress.daily_bars(feed, day1, seal_day).await.unwrap() {
                SeriesRead::CurrentPath => saw_current_path += 1,
                SeriesRead::History { rows, .. } => {
                    saw_history += 1;
                    assert_eq!(rows.len(), 2);
                    assert_eq!(rows[0].ohlcv.open(), rows[1].ohlcv.open());
                }
            }
        }
        (saw_history, saw_current_path)
    });

    let mut adj_cursor = d(2027, 1, 1);
    for round in 1..=500u64 {
        let price_gen = 30_000 + round * 1_000;
        writer
            .record_adjustment(stock, adj_cursor, AdjustmentRatio::new(1, 2).unwrap(), adj_cursor)
            .await
            .unwrap();
        writer
            .rebuild_series(RebuildPlan {
                code: stock,
                adjustment_day: adj_cursor,
                rebuilt_on: adj_cursor,
                scale_minutes_before: None,
                venues: vec![VenueRebuild {
                    venue: Venue::Krx,
                    minute_days: vec![sample_minute_day(day1, price_gen), sample_minute_day(day2, price_gen)],
                    minute_fill: Some(FillBound { filled_from: day1, earliest: None }),
                    daily_bars: vec![
                        DailyBar { day: day1, ohlcv: ohlcv(price_gen, price_gen + 100, price_gen - 100, price_gen, 10), traded_won: Some(100) },
                        DailyBar { day: day2, ohlcv: ohlcv(price_gen, price_gen + 100, price_gen - 100, price_gen, 10), traded_won: Some(100) },
                    ],
                    daily_fill: Some(FillBound { filled_from: day1, earliest: None }),
                }],
            })
            .await
            .unwrap();
        adj_cursor = adj_cursor.add_days(1);
    }

    done.store(true, Ordering::Relaxed);
    let (saw_history, saw_current_path) = stress_reader.await.unwrap();
    assert!(saw_history > 0);
    assert!(saw_current_path > 0);
}

#[tokio::test]
async fn f14_partial_venue_rebuild_rejects_omitted_stored_venues_without_leaking_unadjusted_prices() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let krx = Feed::Stock(stock, Venue::Krx);
    let nxt = Feed::Stock(stock, Venue::Nxt);
    let day = d(2026, 5, 4);

    writer
        .put_minute_days_and_extend(krx, &[sample_minute_day(day, 100_000)], FillBound { filled_from: day, earliest: None })
        .await
        .unwrap();
    writer
        .put_minute_days_and_extend(nxt, &[sample_minute_day(day, 100_000)], FillBound { filled_from: day, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, day).await.unwrap();

    writer
        .record_adjustment(stock, day, AdjustmentRatio::new(1, 2).unwrap(), day)
        .await
        .unwrap();

    let partial_plan = RebuildPlan {
        code: stock,
        adjustment_day: day,
        rebuilt_on: day,
        scale_minutes_before: None,
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![sample_minute_day(day, 50_000)],
            minute_fill: Some(FillBound { filled_from: day, earliest: None }),
            daily_bars: vec![],
            daily_fill: None,
        }],
    };
    assert!(matches!(
        writer.rebuild_series(partial_plan).await,
        Err(HistoryError::IncompleteRebuildVenues { code: c, ref missing })
            if c == stock && missing.as_slice() == [Venue::Nxt]
    ));
    assert_eq!(reader.pending_adjustments().await.unwrap().len(), 1);
    assert_eq!(reader.minute_days_newest_first(krx, day, 5).await.unwrap(), SeriesRead::CurrentPath);
    assert_eq!(reader.minute_days_newest_first(nxt, day, 5).await.unwrap(), SeriesRead::CurrentPath);

    let full_plan = RebuildPlan {
        code: stock,
        adjustment_day: day,
        rebuilt_on: day,
        scale_minutes_before: None,
        venues: vec![
            VenueRebuild {
                venue: Venue::Krx,
                minute_days: vec![sample_minute_day(day, 50_000)],
                minute_fill: Some(FillBound { filled_from: day, earliest: None }),
                daily_bars: vec![],
                daily_fill: None,
            },
            VenueRebuild {
                venue: Venue::Nxt,
                minute_days: vec![sample_minute_day(day, 50_000)],
                minute_fill: Some(FillBound { filled_from: day, earliest: None }),
                daily_bars: vec![],
                daily_fill: None,
            },
        ],
    };
    writer.rebuild_series(full_plan).await.unwrap();
    assert!(reader.pending_adjustments().await.unwrap().is_empty());
    let SeriesRead::History { rows: krx_rows, .. } = reader.minute_days_newest_first(krx, day, 5).await.unwrap() else {
        panic!("expected History for KRX");
    };
    let SeriesRead::History { rows: nxt_rows, .. } = reader.minute_days_newest_first(nxt, day, 5).await.unwrap() else {
        panic!("expected History for NXT");
    };
    assert_eq!(krx_rows[0].bars()[0].ohlcv().open().centi(), 50_000);
    assert_eq!(nxt_rows[0].bars()[0].ohlcv().open().centi(), 50_000);
}

#[tokio::test]
async fn f15_cloned_writers_serialize_concurrent_rebuilds_and_concurrent_puts() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let old_day = d(2026, 5, 1);
    let adj_day_1 = d(2026, 5, 4);
    let adj_day_2 = d(2026, 5, 5);
    let seal_day = d(2026, 5, 20);

    writer
        .put_minute_days_and_extend(
            feed,
            &[sample_minute_day(old_day, 100_000)],
            FillBound { filled_from: old_day, earliest: None },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, seal_day).await.unwrap();

    writer
        .record_adjustment(stock, adj_day_1, AdjustmentRatio::new(1, 2).unwrap(), adj_day_1)
        .await
        .unwrap();
    writer
        .record_adjustment(stock, adj_day_2, AdjustmentRatio::new(1, 5).unwrap(), adj_day_2)
        .await
        .unwrap();

    let w1 = writer.clone();
    let w2 = writer.clone();
    let plan1 = RebuildPlan {
        code: stock,
        adjustment_day: adj_day_1,
        rebuilt_on: adj_day_1,
        scale_minutes_before: Some(adj_day_1),
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![],
            minute_fill: Some(FillBound { filled_from: old_day, earliest: None }),
            daily_bars: vec![],
            daily_fill: None,
        }],
    };
    let plan2 = RebuildPlan {
        code: stock,
        adjustment_day: adj_day_2,
        rebuilt_on: adj_day_2,
        scale_minutes_before: Some(adj_day_1),
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![],
            minute_fill: Some(FillBound { filled_from: old_day, earliest: None }),
            daily_bars: vec![],
            daily_fill: None,
        }],
    };
    let (r1, r2) = tokio::join!(w1.rebuild_series(plan1), w2.rebuild_series(plan2));
    r1.unwrap();
    r2.unwrap();

    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed, seal_day, 10).await.unwrap() else {
        panic!("expected History after both concurrent rebuilds");
    };
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].day(), old_day);
    assert_eq!(rows[0].bars()[0].ohlcv().open().centi(), 10_000);

    let stock2 = code("000660");
    let feed2 = Feed::Stock(stock2, Venue::Krx);
    let mut bulk_days = Vec::new();
    let mut cursor = d(2026, 4, 1);
    for idx in 0..24u64 {
        bulk_days.push(synthetic_tick_day(cursor, idx + 1, 280));
        cursor = cursor.add_days(1);
    }
    let first_bulk = bulk_days.first().unwrap().day();
    let cutoff = d(2026, 5, 1);
    let concurrent_day = d(2026, 5, 2);
    writer
        .put_minute_days_and_extend(feed2, &bulk_days, FillBound { filled_from: first_bulk, earliest: None })
        .await
        .unwrap();
    writer
        .record_adjustment(stock2, cutoff, AdjustmentRatio::new(1, 2).unwrap(), cutoff)
        .await
        .unwrap();

    let w_rebuild = writer.clone();
    let w_put = writer.clone();
    let concurrent_bar = sample_minute_day(concurrent_day, 42_000);
    let rebuild_plan = RebuildPlan {
        code: stock2,
        adjustment_day: cutoff,
        rebuilt_on: cutoff,
        scale_minutes_before: Some(cutoff),
        venues: vec![VenueRebuild {
            venue: Venue::Krx,
            minute_days: vec![sample_minute_day(cutoff, 25_000)],
            minute_fill: Some(FillBound { filled_from: first_bulk, earliest: None }),
            daily_bars: vec![],
            daily_fill: None,
        }],
    };
    let (rb_res, put_res) = tokio::join!(
        w_rebuild.rebuild_series(rebuild_plan),
        w_put.put_minute_days(feed2, std::slice::from_ref(&concurrent_bar))
    );
    rb_res.unwrap();
    put_res.unwrap();

    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed2, seal_day, 50).await.unwrap() else {
        panic!("expected History after concurrent rebuild and put");
    };
    assert!(
        rows.iter().any(|r| r.day() == concurrent_day && r == &concurrent_bar),
        "concurrently committed put_minute_days row must not be silently dropped"
    );
}

#[tokio::test]
async fn rebuild_with_scale_minutes_before_preserves_unreplaced_post_cutoff_minutes() {
    let (_dir, _path, writer) = open_temp_writer().await;
    let reader = writer.reader();
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let pre_day = d(2026, 5, 1);
    let adj_day = d(2026, 5, 4);
    let mid_post_day = d(2026, 5, 5);
    let fresh_day = d(2026, 5, 6);

    writer
        .put_minute_days_and_extend(
            feed,
            &[
                sample_minute_day(pre_day, 70_000),
                sample_minute_day(mid_post_day, 35_000),
                sample_minute_day(fresh_day, 36_000),
            ],
            FillBound { filled_from: pre_day, earliest: Some(pre_day) },
        )
        .await
        .unwrap();
    writer.advance_seal(DataKind::Minute, fresh_day).await.unwrap();
    writer
        .record_adjustment(stock, adj_day, AdjustmentRatio::new(1, 2).unwrap(), fresh_day)
        .await
        .unwrap();

    let refreshed = sample_minute_day(fresh_day, 36_500);
    writer
        .rebuild_series(RebuildPlan {
            code: stock,
            adjustment_day: adj_day,
            rebuilt_on: fresh_day,
            scale_minutes_before: Some(adj_day),
            venues: vec![VenueRebuild {
                venue: Venue::Krx,
                minute_days: vec![refreshed.clone()],
                minute_fill: Some(FillBound { filled_from: pre_day, earliest: Some(pre_day) }),
                daily_bars: vec![],
                daily_fill: None,
            }],
        })
        .await
        .unwrap();

    let SeriesRead::History { rows, .. } = reader.minute_days_newest_first(feed, fresh_day, 10).await.unwrap() else {
        panic!("expected History after rebuild");
    };
    let days: Vec<_> = rows.iter().map(MinuteDay::day).collect();
    assert_eq!(days, vec![fresh_day, mid_post_day, pre_day]);
    assert_eq!(rows[0], refreshed);
    assert_eq!(rows[1].bars()[0].ohlcv().open().centi(), 35_000);
    assert_eq!(rows[2].bars()[0].ohlcv().open().centi(), 35_000);
}
