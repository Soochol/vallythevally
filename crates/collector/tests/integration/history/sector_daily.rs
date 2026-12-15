use std::collections::{BTreeSet, HashSet};

use collector::history::backfill::{BackfillOutcome, BackfillScope, run_backfill_pass};
use collector::history::client::HistoryClient;
use collector::history::nightly::{NightlyOutcome, NightlyRetryState, NightlyScope, run_nightly_pass};
use collector::history::run::FetchContext;
use collector::history::schedule::observation_days_back;
use collector::history::sector_index_codes;
use collector::history::status::{
    HistoryPhase, HistoryStatus, NightlyStatus, STATUS_FORMAT_VERSION, SectorDailyStatus, render_status_text,
};
use domain::{Feed, IndexCode, KstDate};
use browser_contract::Market;
use market_time::{Clock, kst};
use server::history::{DataKind, HistoryWriter, Series, SeriesRead};
use broker_io::kiwoom::wire::WON_PER_MILLION_U64;
use broker_io::sector_taxonomy::tracked_sector_codes;
use tokio::sync::watch;

use super::support::{
    SyntheticState, TestRig, d, load_test_calendar, synthetic_index_close_centi, to_universe_stocks,
};

#[tokio::test]
async fn nightly_fills_all_44_tracked_sectors_with_exact_values_and_counts_47_ka20006_calls() {
    let target_day = d(2026, 11, 6);
    let start = kst(target_day, 21, 0, 0);
    let clock = Clock::frozen(start);
    let rig = TestRig::new(
        SyntheticState {
            stock_codes: vec!["005930".to_owned()],
            trading_days: vec![target_day],
            clock_jump_per_call: Some((clock.clone(), 1)),
            ..SyntheticState::default()
        },
        clock.clone(),
        2,
    );
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let universe = to_universe_stocks(&[("005930", false)]);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let NightlyOutcome::Done { sector_daily, last_error, .. } = outcome else {
        panic!("expected Done, got {outcome:?}");
    };
    assert_eq!(last_error, None);
    let sd = sector_daily.expect("sector_daily status must be reported");
    assert_eq!(
        sd,
        SectorDailyStatus {
            target_day: Some("20261106".to_owned()),
            done: 44,
            failed: 0,
            total: 44,
            filled_series: 44,
        }
    );

    let expected_codes: Vec<&str> = tracked_sector_codes(Market::Kospi)
        .chain(tracked_sector_codes(Market::Kosdaq))
        .collect();
    assert_eq!(expected_codes.len(), 44);
    assert_eq!(sector_index_codes().len(), 44);

    let reader = writer.reader();
    let seals = reader.seals().await.unwrap();
    for kind in DataKind::ALL {
        assert_eq!(seals.get(&kind), Some(&target_day));
    }

    for raw_code in &expected_codes {
        let code = IndexCode::parse(raw_code).unwrap();
        let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(code), target_day, target_day).await.unwrap() else {
            panic!("expected daily history for sector {raw_code}");
        };
        assert_eq!(rows.len(), 1, "sector {raw_code}");
        assert_eq!(rows[0].day, target_day);
        assert_eq!(rows[0].ohlcv.close().centi(), synthetic_index_close_centi(raw_code, target_day));
        assert_eq!(rows[0].traded_won, Some(300 * WON_PER_MILLION_U64));
        assert_eq!(
            reader.minute_days_newest_first(Feed::Index(code), target_day, 5).await.unwrap(),
            SeriesRead::CurrentPath,
            "sector {raw_code} must not have minute bars stored"
        );
    }

    let calls = rig.transport.calls();
    let ka20006_calls: Vec<&str> = calls
        .iter()
        .filter(|c| c.api_id == "ka20006")
        .filter_map(|c| c.body["inds_cd"].as_str())
        .collect();
    assert_eq!(ka20006_calls.len(), 3 + 44);
    let ka20006_set: BTreeSet<&str> = ka20006_calls.iter().copied().collect();
    assert_eq!(ka20006_set.len(), 47);
    for core in ["001", "101", "201"] {
        assert!(ka20006_set.contains(core));
    }
    for raw_code in &expected_codes {
        assert!(ka20006_set.contains(raw_code), "missing ka20006 call for {raw_code}");
    }

    let ka20005_calls: Vec<_> = calls.iter().filter(|c| c.api_id == "ka20005").collect();
    assert_eq!(ka20005_calls.len(), 3, "index minute calls must stay at 3 core indices only");

    let status = HistoryStatus {
        version: STATUS_FORMAT_VERSION,
        updated_at_unix: clock.now().unix(),
        phase: HistoryPhase::Idle,
        seals: seals.iter().map(|(&k, &d)| (collector::history::run::kind_name(k).to_owned(), d.yyyymmdd())).collect(),
        unsealed_floors: Default::default(),
        nightly: NightlyStatus::default(),
        sector_daily: sd,
        backfill: Default::default(),
        pending_adjustments: 0,
        dropped_rows: 0,
        requests_day: target_day.yyyymmdd(),
        requests_today: ctx.requests_today(),
        last_error: None,
        universe_reason: None,
    };
    let rendered = render_status_text(Some(&status), clock.now());
    assert!(
        rendered.contains("업종 일봉: 대상=20261106, 당일=44/44 완료 (실패 0), 창고채움=44/44"),
        "{rendered}"
    );
    let fake_elapsed_secs = clock.now().unix() - start.unix();
    assert_eq!(fake_elapsed_secs, calls.len() as i64);
    println!(
        "feed1_nightly_measure: total_calls={} ka20006_calls={} sector_calls=44 ka20005_calls={} fake_elapsed_secs={}",
        calls.len(),
        ka20006_calls.len(),
        ka20005_calls.len(),
        fake_elapsed_secs
    );
}

#[tokio::test]
async fn single_sector_failure_leaves_daily_unsealed_and_retries_only_failed_sector_same_night() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(
        SyntheticState {
            stock_codes: vec!["005930".to_owned()],
            trading_days: vec![day1, day2],
            fail_rules: vec![("ka20006".to_owned(), Some("013".to_owned()))],
            ..SyntheticState::default()
        },
        clock.clone(),
        2,
    );
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let universe = to_universe_stocks(&[("005930", false)]);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope1 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day1 };
    let outcome1 = run_nightly_pass(&writer, &ctx, scope1, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let NightlyOutcome::Done { sector_daily, next_retry_at, last_error, .. } = outcome1 else {
        panic!("expected Done, got {outcome1:?}");
    };
    assert!(last_error.is_some());
    let retry_at = next_retry_at.expect("partial sector failure must schedule same-night retry");
    assert_eq!(
        sector_daily,
        Some(SectorDailyStatus {
            target_day: Some("20261105".to_owned()),
            done: 43,
            failed: 1,
            total: 44,
            filled_series: 43,
        })
    );

    let reader = writer.reader();
    let seals1 = reader.seals().await.unwrap();
    assert_eq!(seals1.get(&DataKind::Daily), None, "partial sector failure must not seal Daily");
    for kind in [
        DataKind::Minute,
        DataKind::Investor,
        DataKind::Program,
        DataKind::ForeignHolding,
        DataKind::Credit,
    ] {
        assert_eq!(seals1.get(&kind), Some(&day1), "other kind {kind:?} must still seal");
    }

    rig.transport.state.lock().unwrap().fail_rules.clear();
    let calls_before_retry = rig.transport.calls().len();
    let jump_secs = (retry_at.unix() - clock.now().unix()).max(0) + 1;
    clock.jump(jump_secs);

    let outcome_retry = run_nightly_pass(&writer, &ctx, scope1, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let NightlyOutcome::Done { sector_daily: sd_retry, next_retry_at: retry_after, last_error: err_retry, .. } = outcome_retry else {
        panic!("expected Done on retry, got {outcome_retry:?}");
    };
    assert_eq!(err_retry, None);
    assert_eq!(retry_after, None);
    assert_eq!(
        sd_retry,
        Some(SectorDailyStatus {
            target_day: Some("20261105".to_owned()),
            done: 1,
            failed: 0,
            total: 1,
            filled_series: 44,
        })
    );

    let retry_calls = &rig.transport.calls()[calls_before_retry..];
    assert_eq!(retry_calls.len(), 1, "same-night retry must only refetch failed sector 013: {retry_calls:?}");
    assert_eq!(retry_calls[0].api_id, "ka20006");
    assert_eq!(retry_calls[0].body["inds_cd"], "013");

    let seals_after = reader.seals().await.unwrap();
    assert_eq!(seals_after.get(&DataKind::Daily), Some(&day1));
    let SeriesRead::History { rows: recovered_013, .. } = reader
        .daily_bars(Feed::Index(IndexCode::parse("013").unwrap()), day1, day1)
        .await
        .unwrap()
    else {
        panic!("expected recovered history for 013");
    };
    assert_eq!(recovered_013.len(), 1);
    assert_eq!(recovered_013[0].ohlcv.close().centi(), synthetic_index_close_centi("013", day1));
}

#[tokio::test]
async fn empty_sector_daily_response_in_nightly_does_not_poison_earliest_for_backfill() {
    let latest = d(2026, 11, 6);
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let setup_rig = TestRig::new(SyntheticState::default(), clock.clone(), 1);
    let cal = load_test_calendar(&setup_rig.data_dir).await;
    let days_25: Vec<KstDate> = (1..=25).rev().map(|n| observation_days_back(&cal, latest, n)).collect();
    drop(setup_rig);

    let rig = TestRig::new(
        SyntheticState {
            stock_codes: vec!["005930".to_owned()],
            trading_days: days_25.clone(),
            empty_index_codes: HashSet::from(["013".to_owned()]),
            ..SyntheticState::default()
        },
        clock.clone(),
        2,
    );
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let universe = to_universe_stocks(&[("005930", false)]);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: latest };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }), "{outcome:?}");

    let code_013 = IndexCode::parse("013").unwrap();
    let bound_after_nightly = writer
        .reader()
        .fill_bound(Series::Daily(Feed::Index(code_013)))
        .await
        .unwrap()
        .expect("fill_progress must exist after nightly");
    assert_eq!(bound_after_nightly.earliest, None, "empty ka20006 response must not set earliest");

    rig.transport.state.lock().unwrap().empty_index_codes.clear();
    let backfill_scope = BackfillScope {
        calendar: &calendar,
        data_dir: &rig.data_dir,
        shared_dir: &rig.shared_dir,
        universe: &[],
        latest_closed_day: latest,
    };
    let backfill = run_backfill_pass(&writer, &ctx, backfill_scope, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(backfill, BackfillOutcome::Complete(_)), "{backfill:?}");

    let SeriesRead::History { rows, .. } = writer
        .reader()
        .daily_bars(Feed::Index(code_013), days_25[0], latest)
        .await
        .unwrap()
    else {
        panic!("expected backfilled daily bars for 013");
    };
    assert_eq!(rows.len(), 25, "stage1_sector_daily must backfill 013 after empty nightly response");
}

#[tokio::test]
async fn rerunning_nightly_and_overlapping_pages_never_duplicate_same_day() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(
        SyntheticState {
            stock_codes: vec!["005930".to_owned()],
            trading_days: vec![day1, day2],
            ..SyntheticState::default()
        },
        clock.clone(),
        2,
    );
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let universe = to_universe_stocks(&[("005930", false)]);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope1 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day1 };
    run_nightly_pass(&writer, &ctx, scope1, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let calls_after_day1 = rig.transport.calls().len();

    run_nightly_pass(&writer, &ctx, scope1, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert_eq!(rig.transport.calls().len(), calls_after_day1, "sealed day rerun must issue 0 calls");

    clock.jump(24 * 3600);
    let scope2 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day2 };
    run_nightly_pass(&writer, &ctx, scope2, &mut retry, &mut shutdown, |_| {}).await.unwrap();

    let reader = writer.reader();
    for code in sector_index_codes() {
        let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(code), day1, day2).await.unwrap() else {
            panic!("expected history for {code:?}");
        };
        assert_eq!(rows.iter().map(|b| b.day).collect::<Vec<_>>(), vec![day1, day2], "duplicate or missing day for {code:?}");
    }
}

#[tokio::test]
async fn sector_daily_pagination_stops_at_one_page_for_60d_and_at_20d_when_page_is_short() {
    let latest = d(2026, 11, 6);
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let setup_rig = TestRig::new(SyntheticState::default(), clock.clone(), 1);
    let cal = load_test_calendar(&setup_rig.data_dir).await;
    let days_70: Vec<KstDate> = (1..=70).rev().map(|n| observation_days_back(&cal, latest, n)).collect();
    drop(setup_rig);

    {
        let rig = TestRig::new(
            SyntheticState {
                trading_days: days_70.clone(),
                ka20006_page_size: Some(60),
                ..SyntheticState::default()
            },
            clock.clone(),
            2,
        );
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        for kind in DataKind::ALL {
            writer.advance_seal(kind, latest).await.unwrap();
        }
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 12);
        let universe = Vec::new();
        let scope = BackfillScope {
            calendar: &calendar,
            data_dir: &rig.data_dir,
            shared_dir: &rig.shared_dir,
            universe: &universe,
            latest_closed_day: latest,
        };
        let (_tx, mut shutdown) = watch::channel(false);
        let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
        assert!(matches!(outcome, BackfillOutcome::Complete(_)), "{outcome:?}");

        let sector_set: HashSet<String> = sector_index_codes().into_iter().map(|c| c.as_str().to_owned()).collect();
        let sector_calls: Vec<_> = rig
            .transport
            .calls()
            .into_iter()
            .filter(|c| c.api_id == "ka20006" && c.body["inds_cd"].as_str().is_some_and(|code| sector_set.contains(code)))
            .collect();
        assert_eq!(sector_calls.len(), 44, "60-day first page must stop after 1 page per sector");

        let reader = writer.reader();
        let sample_code = IndexCode::parse("013").unwrap();
        let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(sample_code), days_70[0], latest).await.unwrap() else {
            panic!("expected history for 013");
        };
        assert_eq!(rows.len(), 60, "all 60 rows handed over on page 1 must be stored as-is");

        let calls_before_second = rig.transport.calls().len();
        let outcome2 = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
        assert!(matches!(outcome2, BackfillOutcome::Complete(_)));
        assert_eq!(rig.transport.calls().len(), calls_before_second, "second backfill must issue 0 calls");
    }

    {
        let rig = TestRig::new(
            SyntheticState {
                trading_days: days_70[35..].to_vec(),
                ka20006_page_size: Some(10),
                ..SyntheticState::default()
            },
            clock.clone(),
            2,
        );
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        for kind in DataKind::ALL {
            writer.advance_seal(kind, latest).await.unwrap();
        }
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 12);
        let universe = Vec::new();
        let scope = BackfillScope {
            calendar: &calendar,
            data_dir: &rig.data_dir,
            shared_dir: &rig.shared_dir,
            universe: &universe,
            latest_closed_day: latest,
        };
        let (_tx, mut shutdown) = watch::channel(false);
        let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
        assert!(matches!(outcome, BackfillOutcome::Complete(_)), "{outcome:?}");

        let sector_set: HashSet<String> = sector_index_codes().into_iter().map(|c| c.as_str().to_owned()).collect();
        let sector_calls: Vec<_> = rig
            .transport
            .calls()
            .into_iter()
            .filter(|c| c.api_id == "ka20006" && c.body["inds_cd"].as_str().is_some_and(|code| sector_set.contains(code)))
            .collect();
        assert_eq!(sector_calls.len(), 44 * 2, "10-day pages must paginate only until 20 trading days (2 pages per sector)");

        let reader = writer.reader();
        let sample_code = IndexCode::parse("013").unwrap();
        let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(sample_code), days_70[0], latest).await.unwrap() else {
            panic!("expected history for 013");
        };
        assert_eq!(rows.len(), 20);
    }
}

#[tokio::test]
async fn multi_day_recovery_fills_sectors_before_sealing_past_day_and_blocks_seal_on_past_day_sector_failure() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let clock = Clock::frozen(kst(day2, 21, 0, 0));

    {
        let (tx, mut shutdown) = watch::channel(false);
        let rig = TestRig::new(
            SyntheticState {
                stock_codes: vec!["005930".to_owned()],
                trading_days: vec![day1, day2],
                on_call: Some(std::sync::Arc::new(move |api_id, body, _| {
                    if api_id == "ka20006" && body["base_dt"].as_str() == Some("20261106") {
                        let _ = tx.send(true);
                    }
                })),
                ..SyntheticState::default()
            },
            clock.clone(),
            2,
        );
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        writer.record_unsealed_floors(&[(DataKind::Daily, day1)]).await.unwrap();
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 12);
        let universe = to_universe_stocks(&[("005930", false)]);
        let mut retry = NightlyRetryState::default();

        let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day2 };
        let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        assert_eq!(outcome, NightlyOutcome::Shutdown);

        let reader = writer.reader();
        let seals = reader.seals().await.unwrap();
        assert_eq!(seals.get(&DataKind::Daily), Some(&day1), "day1 must seal after completing all sectors");
        for code in sector_index_codes() {
            let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(code), day1, day1).await.unwrap() else {
                panic!("past day {day1} sealed without sector {code:?}");
            };
            assert_eq!(rows.len(), 1, "missing day1 bar for sector {code:?}");
            assert_eq!(rows[0].day, day1);
        }
    }

    {
        let rig = TestRig::new(
            SyntheticState {
                stock_codes: vec!["005930".to_owned()],
                trading_days: vec![day1, day2],
                fail_rules: vec![("ka20006".to_owned(), Some("013".to_owned()))],
                ..SyntheticState::default()
            },
            clock.clone(),
            2,
        );
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        writer.record_unsealed_floors(&[(DataKind::Daily, day1)]).await.unwrap();
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 12);
        let universe = to_universe_stocks(&[("005930", false)]);
        let mut retry = NightlyRetryState::default();
        let (_tx, mut shutdown) = watch::channel(false);

        let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day2 };
        let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        assert!(matches!(outcome, NightlyOutcome::Done { last_error: Some(_), .. }), "{outcome:?}");

        let seals = writer.reader().seals().await.unwrap();
        assert_eq!(seals.get(&DataKind::Daily), None, "sector failure on past day1 must prevent sealing day1");
    }
}
