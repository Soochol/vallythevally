use std::collections::HashMap;

use collector::history::adjust::{
    MorningCheckOutcome, RebuildTarget, detect_daily_mismatch, process_pending_adjustments, rebuild_stock, record_detected_adjustment,
    run_morning_check,
};
use collector::history::client::HistoryClient;
use collector::history::run::FetchContext;
use collector::history::schedule::observation_days_back;
use domain::{Feed, KstDate, Ohlcv, Price, Venue, Volume};
use server::clock::{Clock, kst};
use server::history::{
    AdjustmentRatio, AdjustmentState, DailyBar, DataKind, FillBound, HistoryWriter, MinuteBar, MinuteDay, MinuteOfDay, SeriesRead,
};
use server::kiwoom::wire::WON_PER_MILLION_U64;
use server::shared_data::SnapshotRow;
use tokio::sync::watch;

use crate::support::{SyntheticState, TestRig, base_price_won, code, d, load_test_calendar, write_test_snapshot};

#[tokio::test]
async fn adjustment_detection_atomic_rebuild_no_double_scale_and_crash_recovery() {
    let pre_250 = d(2025, 1, 6);
    let day1 = d(2026, 11, 4);
    let day2 = d(2026, 11, 5);
    let day3 = d(2026, 11, 6);
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![day1, day2, day3],
        split_stocks: HashMap::from([("005930".to_owned(), (1, 2))]),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day3, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    let pre_price = Price::from_centi(70_000 * 100).unwrap();
    let pre_bar = MinuteBar::new(
        MinuteOfDay::new(541).unwrap(),
        Ohlcv::try_new(pre_price, pre_price, pre_price, pre_price, Volume(100)).unwrap(),
        7_000_000,
    );
    let d2_price = Price::from_centi(base_price_won("005930", day2, None) * 100).unwrap();
    let d2_bar = MinuteBar::new(
        MinuteOfDay::new(930).unwrap(),
        Ohlcv::try_new(d2_price, d2_price, d2_price, d2_price, Volume(120)).unwrap(),
        8_000_000,
    );
    writer
        .put_minute_days_and_extend(
            feed,
            &[MinuteDay::new(pre_250, vec![pre_bar]).unwrap(), MinuteDay::new(day2, vec![d2_bar]).unwrap()],
            FillBound { filled_from: pre_250, earliest: Some(pre_250) },
        )
        .await
        .unwrap();

    let stored_daily = vec![
        DailyBar {
            day: day1,
            ohlcv: Ohlcv::try_new(
                Price::from_centi((base_price_won("005930", day1, None) - 200) * 100).unwrap(),
                Price::from_centi((base_price_won("005930", day1, None) + 300) * 100).unwrap(),
                Price::from_centi((base_price_won("005930", day1, None) - 400) * 100).unwrap(),
                Price::from_centi(base_price_won("005930", day1, None) * 100).unwrap(),
                Volume(1000),
            )
            .unwrap(),
            traded_won: Some(15 * WON_PER_MILLION_U64),
        },
        DailyBar {
            day: day2,
            ohlcv: Ohlcv::try_new(
                Price::from_centi((base_price_won("005930", day2, None) - 200) * 100).unwrap(),
                Price::from_centi((base_price_won("005930", day2, None) + 300) * 100).unwrap(),
                Price::from_centi((base_price_won("005930", day2, None) - 400) * 100).unwrap(),
                Price::from_centi(base_price_won("005930", day2, None) * 100).unwrap(),
                Volume(1000),
            )
            .unwrap(),
            traded_won: Some(15 * WON_PER_MILLION_U64),
        },
    ];
    writer
        .put_daily_bars_and_extend(feed, &stored_daily, FillBound { filled_from: day1, earliest: None })
        .await
        .unwrap();
    writer.advance_seal(DataKind::Daily, day2).await.unwrap();
    writer.advance_seal(DataKind::Minute, day2).await.unwrap();

    let fetched_split_day2_close = base_price_won("005930", day2, Some((1, 2)));
    let fetched_split = vec![
        DailyBar {
            day: day3,
            ohlcv: Ohlcv::try_new(
                Price::from_centi(base_price_won("005930", day3, Some((1, 2))) * 100).unwrap(),
                Price::from_centi(base_price_won("005930", day3, Some((1, 2))) * 100).unwrap(),
                Price::from_centi(base_price_won("005930", day3, Some((1, 2))) * 100).unwrap(),
                Price::from_centi(base_price_won("005930", day3, Some((1, 2))) * 100).unwrap(),
                Volume(2000),
            )
            .unwrap(),
            traded_won: None,
        },
        DailyBar {
            day: day2,
            ohlcv: Ohlcv::try_new(
                Price::from_centi(fetched_split_day2_close * 100).unwrap(),
                Price::from_centi(fetched_split_day2_close * 100).unwrap(),
                Price::from_centi(fetched_split_day2_close * 100).unwrap(),
                Price::from_centi(fetched_split_day2_close * 100).unwrap(),
                Volume(2000),
            )
            .unwrap(),
            traded_won: None,
        },
    ];
    let (adj_day, ratio) = detect_daily_mismatch(&stored_daily, &fetched_split, day3).unwrap();
    assert_eq!(adj_day, day3);

    let recorded = record_detected_adjustment(&writer, stock, adj_day, ratio, day3).await.unwrap();
    assert!(matches!(recorded, AdjustmentState::Pending { .. }));
    assert_eq!(writer.reader().pending_adjustments().await.unwrap().len(), 1);
    assert_eq!(writer.reader().daily_bars(feed, day1, day2).await.unwrap(), SeriesRead::CurrentPath);
    assert_eq!(writer.reader().minute_days_newest_first(feed, day2, 5).await.unwrap(), SeriesRead::CurrentPath);

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let nxt_map = HashMap::from([(stock, false)]);
    let (_tx, mut shutdown) = watch::channel(false);
    let rebuilt_count = process_pending_adjustments(&writer, &ctx, &calendar, &nxt_map, day3, day3, &mut shutdown)
        .await
        .unwrap();
    assert_eq!(rebuilt_count, 1);
    assert!(writer.reader().pending_adjustments().await.unwrap().is_empty());

    writer.advance_seal(DataKind::Daily, day3).await.unwrap();
    writer.advance_seal(DataKind::Minute, day3).await.unwrap();

    let SeriesRead::History { rows: rebuilt_daily, .. } = writer.reader().daily_bars(feed, day1, day3).await.unwrap() else {
        panic!("expected history after rebuild");
    };
    assert_eq!(rebuilt_daily.len(), 3);
    assert_eq!(rebuilt_daily[1].ohlcv.close().centi(), fetched_split_day2_close * 100);

    let SeriesRead::History { rows: rebuilt_mins, .. } = writer.reader().minute_days_newest_first(feed, day3, 10).await.unwrap() else {
        panic!("expected minute history after rebuild");
    };
    let scaled_old = rebuilt_mins.iter().find(|m| m.day() == pre_250).expect("pre-250d minute preserved and scaled");
    assert_eq!(scaled_old.bars()[0].ohlcv().close().centi(), 35_000 * 100);
    assert_eq!(scaled_old.bars()[0].ohlcv().volume().0, 200);

    let again = record_detected_adjustment(&writer, stock, adj_day, ratio, day3).await.unwrap();
    assert!(matches!(again, AdjustmentState::Rebuilt { .. }));
    assert_eq!(process_pending_adjustments(&writer, &ctx, &calendar, &nxt_map, day3, day3, &mut shutdown).await.unwrap(), 0);
    let after_recheck = writer.reader().stored_minute_day(feed, pre_250).await.unwrap().unwrap();
    assert_eq!(after_recheck.bars()[0].ohlcv().close().centi(), 35_000 * 100);
    assert_eq!(after_recheck.bars()[0].ohlcv().volume().0, 200);
}

#[tokio::test]
async fn morning_candidate_check_queries_only_mismatched_stocks() {
    let prev_day = d(2026, 11, 5);
    let today = d(2026, 11, 6);
    let s1 = code("005930");
    let s2 = code("000660");

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned(), "000660".to_owned()],
        trading_days: vec![prev_day, today],
        split_stocks: HashMap::from([("000660".to_owned(), (1, 2))]),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(today, 8, 5, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    for st_code in [s1, s2] {
        let feed = Feed::Stock(st_code, Venue::Krx);
        let close_won = base_price_won(st_code.as_str(), prev_day, None);
        let p = Price::from_centi(close_won * 100).unwrap();
        let ohlcv = Ohlcv::try_new(p, p, p, p, Volume(500)).unwrap();
        let mday = MinuteDay::new(prev_day, vec![MinuteBar::new(MinuteOfDay::new(930).unwrap(), ohlcv, 1_000)]).unwrap();
        writer.put_minute_days_and_extend(feed, &[mday], FillBound { filled_from: prev_day, earliest: None }).await.unwrap();
        writer
            .put_daily_bars_and_extend(feed, &[DailyBar { day: prev_day, ohlcv, traded_won: None }], FillBound { filled_from: prev_day, earliest: None })
            .await
            .unwrap();
    }
    writer.advance_seal(DataKind::Daily, prev_day).await.unwrap();
    writer.advance_seal(DataKind::Minute, prev_day).await.unwrap();

    let s1_prev = base_price_won("005930", prev_day, None);
    let s2_prev = base_price_won("000660", prev_day, None);
    let mk_row = |c: &str, base_won: u64| SnapshotRow {
        code: c.to_owned(),
        day: today.yyyymmdd(),
        current_won: base_won,
        base_won,
        open_won: base_won,
        high_won: base_won,
        low_won: base_won,
        volume: 100,
        traded_million_won: 10,
        traded_at: None,
    };

    write_test_snapshot(&rig.shared_dir, today, vec![mk_row("005930", s1_prev), mk_row("000660", s2_prev)]);
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let nxt_map = HashMap::from([(s1, false), (s2, false)]);
    let (_tx, mut shutdown) = watch::channel(false);

    let clean = run_morning_check(&writer, &ctx, &calendar, &rig.shared_dir, &nxt_map, today, &mut shutdown).await.unwrap();
    assert_eq!(clean, MorningCheckOutcome::Checked { candidates: 0, rebuilt: 0, daily_limit_reached: false });
    assert_eq!(rig.transport.call_count(), 0);

    write_test_snapshot(&rig.shared_dir, today, vec![mk_row("005930", s1_prev), mk_row("000660", s2_prev / 2)]);
    let mismatch = run_morning_check(&writer, &ctx, &calendar, &rig.shared_dir, &nxt_map, today, &mut shutdown).await.unwrap();
    assert_eq!(mismatch, MorningCheckOutcome::Checked { candidates: 1, rebuilt: 1, daily_limit_reached: false });
    let calls = rig.transport.calls();
    assert!(!calls.is_empty());
    assert!(calls.iter().all(|c| c.body["stk_cd"] == "000660"));
    assert!(writer.reader().pending_adjustments().await.unwrap().is_empty());

    let rebuilt = writer.reader().stored_daily_bars(Feed::Stock(s2, Venue::Krx), prev_day, prev_day).await.unwrap();
    assert_eq!(rebuilt[0].ohlcv.close().centi(), (s2_prev / 2) * 100);
}

#[tokio::test]
async fn rebuild_drops_boundary_split_minute_day_and_preserves_minutes_between_adjustment_and_cutoff() {
    let today = d(2026, 11, 6);
    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    let clock = Clock::frozen(kst(today, 21, 0, 0));

    let setup_rig = TestRig::new(SyntheticState::default(), clock.clone(), 1);
    let calendar = load_test_calendar(&setup_rig.data_dir).await;
    let minute_cutoff = observation_days_back(&calendar, today, 250);
    let mid_day = observation_days_back(&calendar, today, 255);
    let adj_day = observation_days_back(&calendar, today, 260);
    let boundary_day = observation_days_back(&calendar, today, 262);
    let pre_adj_day = observation_days_back(&calendar, today, 265);
    drop(setup_rig);

    let mut overrides = HashMap::new();
    overrides.insert(
        "005930".to_owned(),
        vec![
            (
                vec![
                    (today, "153000", 35_300),
                    (today, "090100", 35_200),
                    (minute_cutoff, "153000", 35_100),
                    (minute_cutoff, "090100", 35_000),
                    (boundary_day, "153000", 34_900),
                ],
                Some("p2".to_owned()),
            ),
            (vec![(boundary_day, "090100", 34_800)], None),
        ],
    );

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![pre_adj_day, boundary_day, adj_day, mid_day, minute_cutoff, today],
        split_stocks: HashMap::from([("005930".to_owned(), (1, 2))]),
        minute_pages_override: overrides,
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    let mk_two_bar_day = |day: KstDate, won: u64| {
        let p = Price::from_centi(won * 100).unwrap();
        let ohlcv = Ohlcv::try_new(p, p, p, p, Volume(100)).unwrap();
        MinuteDay::new(
            day,
            vec![
                MinuteBar::new(MinuteOfDay::new(541).unwrap(), ohlcv, 1_000),
                MinuteBar::new(MinuteOfDay::new(930).unwrap(), ohlcv, 1_000),
            ],
        )
        .unwrap()
    };

    writer
        .put_minute_days_and_extend(
            feed,
            &[
                mk_two_bar_day(pre_adj_day, 60_000),
                mk_two_bar_day(boundary_day, 68_000),
                mk_two_bar_day(mid_day, 32_000),
            ],
            FillBound { filled_from: pre_adj_day, earliest: Some(pre_adj_day) },
        )
        .await
        .unwrap();

    let ratio = AdjustmentRatio::new(1, 2).unwrap();
    record_detected_adjustment(&writer, stock, adj_day, ratio, today).await.unwrap();

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let (_tx, mut shutdown) = watch::channel(false);
    let target = RebuildTarget {
        code: stock,
        nxt_enabled: false,
        adjustment_day: adj_day,
        cutoff_day: today,
        rebuilt_on: today,
    };
    rebuild_stock(&writer, &ctx, &calendar, target, &mut shutdown).await.unwrap();

    let kept_pre = writer.reader().stored_minute_day(feed, pre_adj_day).await.unwrap().expect("pre_adj preserved");
    assert_eq!(kept_pre.bars().len(), 2);
    assert_eq!(kept_pre.bars()[0].ohlcv().close().centi(), 30_000 * 100);

    let kept_boundary = writer.reader().stored_minute_day(feed, boundary_day).await.unwrap().expect("boundary day must not be overwritten with 1-bar partial");
    assert_eq!(kept_boundary.bars().len(), 2, "boundary day must retain both complete bars");
    assert_eq!(kept_boundary.bars()[0].ohlcv().close().centi(), 34_000 * 100);

    let kept_mid = writer.reader().stored_minute_day(feed, mid_day).await.unwrap().expect("day in [adj_day, minute_cutoff) must never be deleted");
    assert_eq!(kept_mid.bars().len(), 2);
    assert_eq!(kept_mid.bars()[0].ohlcv().close().centi(), 32_000 * 100, "post-adjustment mid_day must remain unscaled");

    let fresh_cutoff = writer.reader().stored_minute_day(feed, minute_cutoff).await.unwrap().expect("minute_cutoff replaced verbatim");
    assert_eq!(fresh_cutoff.bars().len(), 2);
    assert_eq!(fresh_cutoff.bars()[0].ohlcv().close().centi(), 35_000 * 100);
}

#[test]
fn detect_daily_mismatch_ignores_volume_only_diff_and_same_close_one_to_one() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let p = Price::from_centi(70_000 * 100).unwrap();
    let stored = vec![DailyBar { day: day1, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1000)).unwrap(), traded_won: None }];

    let vol_only = vec![
        DailyBar { day: day2, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1500)).unwrap(), traded_won: None },
        DailyBar { day: day1, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(9999)).unwrap(), traded_won: None },
    ];
    assert_eq!(detect_daily_mismatch(&stored, &vol_only, day2), None);

    let open_only = vec![DailyBar {
        day: day1,
        ohlcv: Ohlcv::try_new(
            Price::from_centi(69_500 * 100).unwrap(),
            Price::from_centi(70_500 * 100).unwrap(),
            Price::from_centi(69_000 * 100).unwrap(),
            p,
            Volume(1000),
        )
        .unwrap(),
        traded_won: None,
    }];
    assert_eq!(detect_daily_mismatch(&stored, &open_only, day2), None);

    let half = Price::from_centi(35_000 * 100).unwrap();
    let real_split = vec![
        DailyBar { day: day2, ohlcv: Ohlcv::try_new(half, half, half, half, Volume(2000)).unwrap(), traded_won: None },
        DailyBar { day: day1, ohlcv: Ohlcv::try_new(half, half, half, half, Volume(2000)).unwrap(), traded_won: None },
    ];
    let (adj, ratio) = detect_daily_mismatch(&stored, &real_split, day2).unwrap();
    assert_eq!(adj, day2);
    assert_ne!(ratio.num(), ratio.den());
}

#[tokio::test]
async fn morning_check_at_0930_excludes_intraday_bars_for_today() {
    let prev_day = d(2026, 11, 5);
    let today = d(2026, 11, 6);
    let stock = code("000660");
    let feed = Feed::Stock(stock, Venue::Krx);

    let state = SyntheticState {
        stock_codes: vec!["000660".to_owned()],
        trading_days: vec![prev_day, today],
        split_stocks: HashMap::from([("000660".to_owned(), (1, 2))]),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(today, 9, 30, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    let prev_close = base_price_won("000660", prev_day, None);
    let p = Price::from_centi(prev_close * 100).unwrap();
    let ohlcv = Ohlcv::try_new(p, p, p, p, Volume(500)).unwrap();
    let mday = MinuteDay::new(prev_day, vec![MinuteBar::new(MinuteOfDay::new(930).unwrap(), ohlcv, 1_000)]).unwrap();
    writer.put_minute_days_and_extend(feed, &[mday], FillBound { filled_from: prev_day, earliest: None }).await.unwrap();
    writer
        .put_daily_bars_and_extend(feed, &[DailyBar { day: prev_day, ohlcv, traded_won: None }], FillBound { filled_from: prev_day, earliest: None })
        .await
        .unwrap();

    write_test_snapshot(
        &rig.shared_dir,
        today,
        vec![SnapshotRow {
            code: "000660".to_owned(),
            day: today.yyyymmdd(),
            current_won: prev_close / 2,
            base_won: prev_close / 2,
            open_won: prev_close / 2,
            high_won: prev_close / 2,
            low_won: prev_close / 2,
            volume: 100,
            traded_million_won: 10,
            traded_at: None,
        }],
    );

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let nxt_map = HashMap::from([(stock, false)]);
    let (_tx, mut shutdown) = watch::channel(false);

    let outcome = run_morning_check(&writer, &ctx, &calendar, &rig.shared_dir, &nxt_map, today, &mut shutdown).await.unwrap();
    assert_eq!(outcome, MorningCheckOutcome::Checked { candidates: 1, rebuilt: 1, daily_limit_reached: false });

    assert!(
        writer.reader().stored_daily_bars(feed, today, today).await.unwrap().is_empty(),
        "09:30 morning check must never write intraday daily bar for today"
    );
    assert!(
        writer.reader().stored_minute_day(feed, today).await.unwrap().is_none(),
        "09:30 morning check must never write intraday minute bars for today"
    );
    let rebuilt_prev = writer.reader().stored_daily_bars(feed, prev_day, prev_day).await.unwrap();
    assert_eq!(rebuilt_prev.len(), 1);
    assert_eq!(rebuilt_prev[0].ohlcv.close().centi(), (prev_close / 2) * 100);
}

#[tokio::test]
async fn rebuild_never_double_scales_post_adjustment_venue_minutes_when_fetch_omits_them() {
    let d_before = d(2026, 11, 4);
    let adj_day = d(2026, 11, 5);
    let d_after = d(2026, 11, 6);
    let stock = code("005930");
    let krx_feed = Feed::Stock(stock, Venue::Krx);
    let nxt_feed = Feed::Stock(stock, Venue::Nxt);

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d_before, adj_day, d_after],
        split_stocks: HashMap::from([("005930".to_owned(), (1, 2))]),
        minute_pages_override: HashMap::from([("005930_NX".to_owned(), Vec::new())]),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(d_after, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    let mk_day = |day: KstDate, won: u64| {
        let p = Price::from_centi(won * 100).unwrap();
        let ohlcv = Ohlcv::try_new(p, p, p, p, Volume(100)).unwrap();
        MinuteDay::new(day, vec![MinuteBar::new(MinuteOfDay::new(930).unwrap(), ohlcv, 1_000)]).unwrap()
    };
    for feed in [krx_feed, nxt_feed] {
        writer
            .put_minute_days_and_extend(
                feed,
                &[mk_day(d_before, 70_000), mk_day(d_after, 35_000)],
                FillBound { filled_from: d_before, earliest: Some(d_before) },
            )
            .await
            .unwrap();
    }

    let ratio = AdjustmentRatio::new(1, 2).unwrap();
    record_detected_adjustment(&writer, stock, adj_day, ratio, d_after).await.unwrap();

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let (_tx, mut shutdown) = watch::channel(false);
    let target = RebuildTarget {
        code: stock,
        nxt_enabled: true,
        adjustment_day: adj_day,
        cutoff_day: d_after,
        rebuilt_on: d_after,
    };
    rebuild_stock(&writer, &ctx, &calendar, target, &mut shutdown).await.unwrap();

    let nxt_before = writer.reader().stored_minute_day(nxt_feed, d_before).await.unwrap().expect("NXT d_before preserved and scaled");
    assert_eq!(nxt_before.bars()[0].ohlcv().close().centi(), 35_000 * 100);
    assert_eq!(nxt_before.bars()[0].ohlcv().volume().0, 200);

    let nxt_after = writer.reader().stored_minute_day(nxt_feed, d_after).await.unwrap().expect("NXT d_after preserved unscaled");
    assert_eq!(nxt_after.bars()[0].ohlcv().close().centi(), 35_000 * 100);
    assert_eq!(nxt_after.bars()[0].ohlcv().volume().0, 100);

    let krx_after = writer.reader().stored_minute_day(krx_feed, d_after).await.unwrap().expect("KRX d_after refreshed");
    assert_eq!(krx_after.bars().len(), 2);
}
