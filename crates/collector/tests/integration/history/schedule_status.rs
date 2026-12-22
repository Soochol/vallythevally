use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use collector::history::client::HistoryClient;
use collector::history::nightly::{NightlyOutcome, NightlyRetryState, NightlyScope, run_nightly_pass};
use collector::history::run::{FetchContext, HistoryRuntime, run_daemon};
use collector::history::status::{HistoryPhase, STALE_AFTER_SECS, is_stale, read_status, render_status_text, status_age_secs};
use domain::{Feed, Venue};
use market_time::{Clock, kst};
use server::history::{DataKind, HistoryWriter, SeriesRead};
use tokio::sync::watch;

use super::support::{
    SyntheticState, TestRig, code, d, load_test_calendar, to_universe_stocks, write_test_listing,
};

#[tokio::test]
async fn working_hours_and_maintenance_windows_issue_zero_requests_while_holiday_runs_backfill() {
    let blocked_cases = [
        (kst(d(2026, 11, 9), 10, 0, 0), HistoryPhase::WaitingWindow),
        (kst(d(2026, 11, 9), 7, 50, 0), HistoryPhase::MaintenancePause),
        (kst(d(2026, 11, 15), 5, 5, 0), HistoryPhase::MaintenancePause),
    ];

    for (start_time, expected_phase) in blocked_cases {
        let clock = Clock::frozen(start_time);
        let state = SyntheticState {
            stock_codes: vec!["005930".to_owned()],
            trading_days: vec![d(2026, 11, 6)],
            ..SyntheticState::default()
        };
        let rig = TestRig::new(state, clock.clone(), 1);
        write_test_listing(&rig.data_dir, 20261106, &[("005930", false)]);
        let (stop_tx, stop_rx) = watch::channel(false);
        let handle = tokio::spawn(run_daemon(
            HistoryRuntime {
                config: rig.run_config(None),
                clock: clock.clone(),
                poll_interval: Duration::from_millis(15),
            },
            stop_rx,
        ));

        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Ok(Some(st)) = read_status(&rig.state_dir)
                && st.phase == expected_phase
            {
                break;
            }
            assert!(Instant::now() < deadline, "timed out waiting for phase {expected_phase:?}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(rig.transport.call_count(), 0);
        let _ = stop_tx.send(true);
        assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
    }

    let holiday = d(2026, 11, 11);
    let prev_trading = d(2026, 11, 10);
    let clock = Clock::frozen(kst(holiday, 14, 0, 0));
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d(2026, 11, 9), prev_trading],
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    write_test_listing(&rig.data_dir, 20261110, &[("005930", false)]);
    {
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        for kind in DataKind::ALL {
            writer.advance_seal(kind, prev_trading).await.unwrap();
        }
    }

    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: rig.run_config(None),
            clock: clock.clone(),
            poll_interval: Duration::from_millis(15),
        },
        stop_rx,
    ));

    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        if let Ok(Some(st)) = read_status(&rig.state_dir)
            && st.phase == HistoryPhase::Idle
            && rig.transport.call_count() > 0
        {
            break;
        }
        assert!(Instant::now() < deadline, "holiday daytime backfill did not complete");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    assert!(rig.transport.call_count() > 0);
    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
}

#[tokio::test]
async fn boundary_drops_bad_and_overflow_rows_without_failing_stock() {
    let target_day = d(2026, 11, 6);
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![target_day],
        inject_bad_rows: true,
        inject_overflow_row: true,
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(target_day, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));
    let seals = writer.reader().seals().await.unwrap();
    assert_eq!(seals.len(), 6);
    assert!(ctx.dropped_rows() >= 4, "expected at least 4 dropped rows including overflow, got {}", ctx.dropped_rows());

    let SeriesRead::History { rows, .. } = writer
        .reader()
        .daily_bars(Feed::Stock(code("005930"), Venue::Krx), target_day, target_day)
        .await
        .unwrap()
    else {
        panic!("expected valid daily row to be stored");
    };
    assert_eq!(rows.len(), 1);
}

#[tokio::test]
async fn status_file_has_no_secrets_or_key_names_and_second_writer_exits_with_code_2() {
    let day = d(2026, 11, 9);
    let clock = Clock::frozen(kst(day, 10, 0, 0));
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d(2026, 11, 6)],
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    write_test_listing(&rig.data_dir, 20261106, &[("005930", false)]);

    let (stop_tx, stop_rx) = watch::channel(false);
    let first = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: rig.run_config(None),
            clock: clock.clone(),
            poll_interval: Duration::from_millis(15),
        },
        stop_rx,
    ));

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(_)) = read_status(&rig.state_dir) {
            break;
        }
        assert!(Instant::now() < deadline, "status file was not created");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let (_stop2_tx, stop2_rx) = watch::channel(false);
    let second_exit = run_daemon(
        HistoryRuntime {
            config: rig.run_config(None),
            clock: clock.clone(),
            poll_interval: Duration::from_millis(15),
        },
        stop2_rx,
    )
    .await;
    assert_eq!(second_exit, ExitCode::from(2));

    let raw_status = std::fs::read_to_string(rig.state_dir.join("history-status.json")).unwrap();
    for forbidden in ["collect-01", "FAKE-TOKEN", "FAKE-APPKEY", "app_key", "app_secret", "key_name", "token"] {
        assert!(!raw_status.contains(forbidden), "status leaked forbidden string {forbidden}: {raw_status}");
    }
    let parsed = read_status(&rig.state_dir).unwrap().unwrap();
    let stale_text = render_status_text(Some(&parsed), clock.now().plus_secs(301));
    assert!(stale_text.contains("5분 넘게 낡았습니다"), "{stale_text}");

    let _ = stop_tx.send(true);
    assert_eq!(first.await.unwrap(), ExitCode::SUCCESS);
}

#[tokio::test]
async fn idle_daemon_does_not_busy_write_status_every_second() {
    let day = d(2026, 11, 9);
    let start = kst(day, 10, 0, 0);
    let clock = Clock::frozen(start);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d(2026, 11, 6)],
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    write_test_listing(&rig.data_dir, 20261106, &[("005930", false)]);

    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: rig.run_config(None),
            clock: clock.clone(),
            poll_interval: Duration::from_secs(15),
        },
        stop_rx,
    ));

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&rig.state_dir)
            && st.phase == HistoryPhase::WaitingWindow
        {
            break;
        }
        assert!(Instant::now() < deadline, "timed out waiting for WaitingWindow");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let initial = read_status(&rig.state_dir).unwrap().unwrap();
    assert_eq!(initial.phase, HistoryPhase::WaitingWindow);

    clock.jump(1);
    tokio::time::sleep(Duration::from_millis(40)).await;
    let at_1s = read_status(&rig.state_dir).unwrap().unwrap();
    assert_eq!(at_1s.updated_at_unix, initial.updated_at_unix, "must not wake and rewrite at 1s");

    clock.jump(29);
    tokio::time::sleep(Duration::from_millis(40)).await;
    let at_30s = read_status(&rig.state_dir).unwrap().unwrap();
    assert_eq!(at_30s.updated_at_unix, initial.updated_at_unix, "must not rewrite before 60s heartbeat");

    clock.jump(30);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&rig.state_dir)
            && st.updated_at_unix >= initial.updated_at_unix + 60
        {
            assert!(!is_stale(&st, clock.now()));
            break;
        }
        assert!(Instant::now() < deadline, "heartbeat did not refresh status at 60s");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
}

#[tokio::test]
async fn long_running_pass_over_300s_refreshes_status_heartbeat_and_never_goes_stale() {
    let target_day = d(2026, 11, 6);
    let start = kst(target_day, 21, 0, 0);
    let clock = Clock::frozen(start);
    let observed_ages: Arc<Mutex<Vec<i64>>> = Arc::new(Mutex::new(Vec::new()));
    let ages_ref = Arc::clone(&observed_ages);
    let clock_ref = clock.clone();

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![target_day],
        clock_jump_per_call: Some((clock.clone(), 40)),
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 4);
    let state_dir_for_hook = rig.state_dir.clone();
    rig.transport.state.lock().unwrap().on_call = Some(Arc::new(move |_, _, _| {
        if let Ok(Some(st)) = read_status(&state_dir_for_hook) {
            ages_ref.lock().unwrap().push(status_age_secs(&st, clock_ref.now()));
        }
    }));

    write_test_listing(&rig.data_dir, 20261106, &[("005930", false)]);
    let mut cfg = rig.run_config(None);
    cfg.max_in_flight = 1;
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: cfg,
            clock: clock.clone(),
            poll_interval: Duration::from_millis(15),
        },
        stop_rx,
    ));

    let started = Instant::now();
    let mut last_progress = started;
    let mut last_calls = 0usize;
    loop {
        let status = read_status(&rig.state_dir);
        if matches!(status, Ok(Some(ref st)) if st.phase == HistoryPhase::Idle) {
            break;
        }
        let calls = rig.transport.call_count();
        if calls > last_calls {
            last_calls = calls;
            last_progress = Instant::now();
        }
        let stalled_for = last_progress.elapsed();
        let elapsed = started.elapsed();
        assert!(
            stalled_for < Duration::from_secs(15) && elapsed < Duration::from_secs(60),
            "long-running pass did not finish; calls={calls} elapsed={elapsed:?} stalled_for={stalled_for:?} now={} status={status:?}",
            clock.now(),
        );
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let elapsed_fake_secs = clock.now().unix() - start.unix();
    assert!(
        elapsed_fake_secs > STALE_AFTER_SECS,
        "test must span more than STALE_AFTER_SECS (300s), spanned {elapsed_fake_secs}s"
    );
    let ages = observed_ages.lock().unwrap().clone();
    assert!(!ages.is_empty());
    let max_age = *ages.iter().max().unwrap();
    assert!(
        max_age <= 120,
        "status heartbeat must keep status fresh well below 300s during long pass; max age was {max_age}s"
    );

    let final_status = read_status(&rig.state_dir).unwrap().unwrap();
    assert!(!is_stale(&final_status, clock.now()));

    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
}
