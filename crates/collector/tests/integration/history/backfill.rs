use std::collections::{HashMap, HashSet};
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Json};
use axum::routing::post;
use axum::{Router, extract::State};
use collector::history::answer::router as history_router;
use collector::history::backfill::{
    BackfillOutcome, BackfillScope, ScreenerImportOutcome, import_screener_copy, run_backfill_pass,
};
use collector::history::client::{FetchError, HistoryClient};
use collector::history::config::RunConfig;
use collector::history::fetch::fetch_paged;
use collector::history::run::{FetchContext, HistoryRuntime, run_daemon};
use collector::history::schedule::observation_days_back;
use collector::history::status::{HistoryPhase, read_status};
use collector::history::wire::{
    ERROR_KIND_DAILY_LIMIT, ERROR_KIND_HEADER, FETCH_PATH, HistoryFetchRequest, HistoryPayload, HistoryRequestKind,
};
use domain::{Feed, IndexCode, KstDate, Ohlcv, Price, Venue, Volume};
use futures::future::BoxFuture;
use rest_pool::{LaneSpec, PoolSettings, RestPool};
use serde_json::json;
use browser_contract::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure};
use market_time::{Clock, kst};
use server::history::{DailyBar, DataKind, FillBound, HistoryReader, HistoryWriter, InvestorSide, InvestorUnit, Series, SeriesRead};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use broker_io::kiwoom::wire::MillionWon;
use server::screener::store::{DayBar, Store, Write as ScreenerWrite};
use tokio::sync::watch;

use super::support::{
    SyntheticState, SyntheticTransport, TestRig, base_price_won, code, d, load_test_calendar, make_lane, spawn_answer_router, to_universe_stocks,
    write_calendar_cache, write_test_listing, write_test_turnover,
};

async fn seal_all(writer: &HistoryWriter, day: KstDate) {
    for kind in DataKind::ALL {
        writer.advance_seal(kind, day).await.unwrap();
    }
}

fn daily_limit_response() -> axum::response::Response {
    let mut resp = (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(ApiError {
            error: ApiErrorBody {
                code: ApiErrorCode::KiwoomUnavailable,
                message: "[1701] 일일 조회 한도 초과".to_owned(),
                reason: Some(ApiErrorReason::RateLimited),
                retry_at: None,
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            },
        }),
    )
        .into_response();
    resp.headers_mut().insert(HeaderName::from_static(ERROR_KIND_HEADER), HeaderValue::from_static(ERROR_KIND_DAILY_LIMIT));
    resp
}

#[tokio::test]
async fn backfill_runs_shallow_stage_first_in_turnover_order_resumes_sets_earliest_uses_screener_copy_and_stops_on_daily_limit() {
    let trading_days = vec![d(2026, 11, 2), d(2026, 11, 3), d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6)];
    let latest = d(2026, 11, 6);
    let spec = vec![("035420", false), ("000660", false), ("005930", false)];
    let universe = to_universe_stocks(&spec);

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: trading_days.clone(),
        index_minute_sentinel_on_page2: true,
        multi_page_backfill: true,
        stop_after_calls: Some((4, stop_tx)),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    write_test_turnover(&rig.data_dir, 20261106, &[("005930", 900), ("000660", 500), ("035420", 100)]);
    let calendar = load_test_calendar(&rig.data_dir).await;

    let screener_path = rig.data_dir.join("screener-copy.duckdb");
    {
        let screener = Store::open(&screener_path).unwrap();
        let writes: Vec<ScreenerWrite> = universe
            .iter()
            .map(|stock| {
                let bars = trading_days
                    .iter()
                    .map(|&day| {
                        let p = Price::from_centi(base_price_won(stock.code.as_str(), day, None) * 100).unwrap();
                        DayBar { day, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1000)).unwrap(), traded: MillionWon(20) }
                    })
                    .collect();
                ScreenerWrite::Replace { code: stock.code, bars }
            })
            .collect();
        screener.write(&writes).unwrap();
    }

    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, latest).await;
    let mut progress = writer.reader().fill_progress_all().await.unwrap();
    let imported = import_screener_copy(&writer, &screener_path, &universe, latest, &mut progress).await.unwrap();
    assert_eq!(imported, ScreenerImportOutcome::Imported(3));

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 1);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: latest };
    let partial = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx, |_| {}).await.unwrap();
    assert!(matches!(partial, BackfillOutcome::Shutdown(_)));
    let mid_progress = writer.reader().fill_progress_all().await.unwrap();
    assert!(mid_progress.contains_key(&Series::Minute(Feed::Stock(code("005930"), Venue::Krx))));

    let mid_call_count = rig.transport.call_count();
    rig.transport.state.lock().unwrap().stop_after_calls = None;
    let (_tx2, mut stop_rx2) = watch::channel(false);
    let completed = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx2, |_| {}).await.unwrap();
    let BackfillOutcome::Complete(bf_status) = completed else {
        panic!("expected Complete, got {completed:?}");
    };
    assert_eq!(bf_status.completed_series, bf_status.total_series);

    let calls = rig.transport.calls();
    assert!(!calls.iter().any(|c| c.api_id == "ka10081"), "screener copy must avoid KRX ka10081 backfill calls");

    let first_minute_order: Vec<&str> = calls[..mid_call_count]
        .iter()
        .filter(|c| c.api_id == "ka10080" && c.next_key.is_none())
        .filter_map(|c| c.body["stk_cd"].as_str())
        .collect();
    assert_eq!(first_minute_order, vec!["005930", "000660"]);

    let resumed_minute_order: Vec<&str> = calls[mid_call_count..]
        .iter()
        .filter(|c| c.api_id == "ka10080" && c.next_key.is_none())
        .filter_map(|c| c.body["stk_cd"].as_str())
        .collect();
    assert_eq!(resumed_minute_order, vec!["000660", "035420"]);

    let last_stage1_minute = calls.iter().rposition(|c| c.api_id == "ka10080").unwrap();
    let first_investor = calls.iter().position(|c| c.api_id == "ka10060").unwrap();
    let first_credit = calls.iter().position(|c| c.api_id == "ka10086").unwrap();
    let last_non_credit = calls.iter().rposition(|c| c.api_id != "ka10086").unwrap();
    assert!(last_stage1_minute < first_investor);
    assert!(first_credit > last_non_credit);

    let final_progress = writer.reader().fill_progress_all().await.unwrap();
    for idx in [IndexCode::KOSPI, IndexCode::KOSDAQ, IndexCode::KOSPI200] {
        let bound = final_progress.get(&Series::Minute(Feed::Index(idx))).unwrap();
        assert_eq!(bound.earliest, Some(d(2026, 11, 2)));
    }
    let samsung_min_bound = final_progress.get(&Series::Minute(Feed::Stock(code("005930"), Venue::Krx))).unwrap();
    assert_eq!(samsung_min_bound.earliest, Some(d(2026, 11, 2)));

    let limit_root = tempfile::Builder::new().prefix("vhlim").tempdir_in("/tmp").unwrap();
    let limit_data = limit_root.path().join("data");
    let limit_shared = limit_data.join("shared");
    let limit_state = limit_root.path().join("state");
    let limit_db = limit_shared.join("history").join("history.db");
    let limit_sock = limit_root.path().join("query.sock");
    std::fs::create_dir_all(&limit_shared).unwrap();
    std::fs::create_dir_all(&limit_state).unwrap();
    write_calendar_cache(&limit_data, &[]);
    write_test_listing(&limit_data, 20261106, &[("005930", false)]);
    {
        let w = HistoryWriter::open(&limit_db).await.unwrap();
        seal_all(&w, latest).await;
    }
    let limit_hits = Arc::new(AtomicUsize::new(0));
    let limit_app = Router::new()
        .route(
            FETCH_PATH,
            post(|State(hits): State<Arc<AtomicUsize>>| async move {
                hits.fetch_add(1, Ordering::SeqCst);
                daily_limit_response()
            }),
        )
        .with_state(Arc::clone(&limit_hits));
    let limit_server = spawn_answer_router(limit_app, &limit_sock);
    let limit_clock = Clock::frozen(kst(latest, 21, 0, 0));
    let (lim_stop_tx, lim_stop_rx) = watch::channel(false);
    let limit_handle = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: RunConfig {
                db_path: limit_db,
                data_dir: limit_data,
                shared_dir: limit_shared,
                state_dir: limit_state.clone(),
                query_socket: limit_sock,
                screener_copy: None,
                max_in_flight: 2,
            },
            clock: limit_clock,
            poll_interval: Duration::from_millis(15),
        },
        lim_stop_rx,
    ));
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&limit_state)
            && st.phase == HistoryPhase::DailyLimitStopped
        {
            assert!(st.backfill.daily_limit_reached);
            break;
        }
        assert!(Instant::now() < deadline, "daily limit stop status not written");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let hits_at_stop = limit_hits.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(limit_hits.load(Ordering::SeqCst), hits_at_stop);
    let _ = lim_stop_tx.send(true);
    assert_eq!(limit_handle.await.unwrap(), ExitCode::SUCCESS);
    limit_server.abort();
}

#[tokio::test]
async fn backfill_completes_concurrently_with_max_in_flight_four() {
    let trading_days = vec![d(2026, 11, 2), d(2026, 11, 3), d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6)];
    let latest = d(2026, 11, 6);
    let spec = vec![("005930", true), ("000660", false), ("035420", false), ("051910", false)];
    let universe = to_universe_stocks(&spec);

    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days,
        multi_page_backfill: true,
        delay: Duration::from_millis(5),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 4);
    write_test_turnover(&rig.data_dir, 20261106, &[("005930", 900), ("000660", 500), ("035420", 300), ("051910", 100)]);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, latest).await;

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: latest };
    let (_tx, mut shutdown) = watch::channel(false);
    let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
    let BackfillOutcome::Complete(status) = outcome else {
        panic!("expected Complete, got {outcome:?}");
    };
    assert_eq!(status.completed_series, status.total_series);
    assert!(status.total_series > 0);
    assert!(rig.transport.call_count() > 0);
}

#[tokio::test]
async fn daily_limit_stops_only_backfill_while_nightly_still_runs_when_evening_opens() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let root = tempfile::Builder::new().prefix("vhlimsc").tempdir_in("/tmp").unwrap();
    let data_dir = root.path().join("data");
    let shared_dir = data_dir.join("shared");
    let state_dir = root.path().join("state");
    let db_path = shared_dir.join("history").join("history.db");
    let socket = root.path().join("query.sock");
    std::fs::create_dir_all(&shared_dir).unwrap();
    std::fs::create_dir_all(&state_dir).unwrap();
    write_calendar_cache(&data_dir, &[]);
    write_test_listing(&data_dir, 20261105, &[("005930", false)]);
    {
        let w = HistoryWriter::open(&db_path).await.unwrap();
        seal_all(&w, day1).await;
    }

    let clock = Clock::frozen(kst(day2, 2, 0, 0));
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![day1, day2],
        ..SyntheticState::default()
    };
    let transport = SyntheticTransport::new(state);
    let lanes = vec![make_lane(root.path(), "collect-01")];
    let pool = Arc::new(RestPool::unpaced(
        lanes,
        transport.clone(),
        clock.clone(),
        PoolSettings { total_per_second: None, max_in_flight_per_lane: 8, shared_percent: 100 },
    ));
    pool.refresh_tokens();

    let limit_active = Arc::new(AtomicBool::new(true));
    let gate = Arc::clone(&limit_active);
    let app = history_router(pool).layer(axum::middleware::from_fn(move |req, next: axum::middleware::Next| {
        let gate = Arc::clone(&gate);
        async move {
            if gate.load(Ordering::SeqCst) {
                return daily_limit_response();
            }
            next.run(req).await
        }
    }));
    let server_task = spawn_answer_router(app, &socket);

    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(run_daemon(
        HistoryRuntime {
            config: RunConfig {
                db_path: db_path.clone(),
                data_dir,
                shared_dir,
                state_dir: state_dir.clone(),
                query_socket: socket,
                screener_copy: None,
                max_in_flight: 4,
            },
            clock: clock.clone(),
            poll_interval: Duration::from_millis(15),
        },
        stop_rx,
    ));

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&state_dir)
            && st.phase == HistoryPhase::DailyLimitStopped
            && st.backfill.daily_limit_reached
        {
            break;
        }
        assert!(Instant::now() < deadline, "backfill did not hit DailyLimitStopped at 02:00");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    limit_active.store(false, Ordering::SeqCst);
    clock.jump(18 * 3600 + 5 * 60);

    let reader = HistoryReader::open(&db_path).await.unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        let seals = reader.seals().await.unwrap();
        if DataKind::ALL.iter().all(|kind| seals.get(kind) == Some(&day2)) {
            break;
        }
        assert!(Instant::now() < deadline, "nightly did not seal day2 after evening opened: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&state_dir)
            && st.phase == HistoryPhase::DailyLimitStopped
            && st.backfill.daily_limit_reached
        {
            break;
        }
        assert!(Instant::now() < deadline, "backfill did not stay DailyLimitStopped after nightly sealed day2");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let calls_after_nightly = transport.call_count();
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(transport.call_count(), calls_after_nightly);

    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
    server_task.abort();
}

#[tokio::test]
async fn minute_backfill_drops_split_boundary_day_and_never_advances_filled_from_to_partial_day() {
    let latest = d(2026, 11, 6);
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);

    let setup_rig = TestRig::new(SyntheticState::default(), clock.clone(), 1);
    let calendar = load_test_calendar(&setup_rig.data_dir).await;
    let d20 = observation_days_back(&calendar, latest, 20);
    let boundary_day = observation_days_back(&calendar, latest, 21);
    let older_day = observation_days_back(&calendar, latest, 22);
    drop(setup_rig);

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let mut overrides = HashMap::new();
    overrides.insert(
        "005930".to_owned(),
        vec![
            (
                vec![
                    (latest, "153000", 70_600),
                    (latest, "090100", 70_500),
                    (d20, "153000", 70_200),
                    (d20, "090100", 70_100),
                    (boundary_day, "153000", 70_000),
                ],
                Some("p2".to_owned()),
            ),
            (
                vec![
                    (boundary_day, "090100", 69_900),
                    (older_day, "153000", 69_800),
                    (older_day, "090100", 69_700),
                ],
                None,
            ),
        ],
    );

    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![older_day, boundary_day, d20, latest],
        minute_pages_override: overrides,
        stop_after_calls: Some((1, stop_tx)),
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, latest).await;

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 1);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: latest };

    let stage1 = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx, |_| {}).await.unwrap();
    assert!(matches!(stage1, BackfillOutcome::Shutdown(_)));

    let feed = Feed::Stock(code("005930"), Venue::Krx);
    let bound_after_stage1 = writer.reader().fill_bound(Series::Minute(feed)).await.unwrap().unwrap();
    assert_eq!(bound_after_stage1.filled_from, d20, "filled_from must stop at complete d20, never split boundary_day");
    assert_eq!(bound_after_stage1.earliest, None);
    assert!(
        writer.reader().stored_minute_day(feed, boundary_day).await.unwrap().is_none(),
        "split boundary_day must not be written as a half-day"
    );

    rig.transport.state.lock().unwrap().stop_after_calls = None;
    let (_tx2, mut stop_rx2) = watch::channel(false);
    let completed = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx2, |_| {}).await.unwrap();
    assert!(matches!(completed, BackfillOutcome::Complete(_)));

    let full_boundary = writer.reader().stored_minute_day(feed, boundary_day).await.unwrap().expect("boundary_day complete after stage2");
    assert_eq!(full_boundary.bars().len(), 2, "boundary_day must have both morning and afternoon bars");
    let final_bound = writer.reader().fill_bound(Series::Minute(feed)).await.unwrap().unwrap();
    assert_eq!(final_bound.earliest, Some(older_day));
}

#[tokio::test]
async fn screener_copy_skips_incomplete_stale_and_split_mismatched_stocks_and_retries_missing_copy() {
    let day1 = d(2026, 11, 5);
    let latest = d(2026, 11, 6);
    let spec = vec![("005930", false), ("000660", false), ("035420", false), ("051910", false)];
    let universe = to_universe_stocks(&spec);

    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, latest],
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock, 1);
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();

    let missing_path = rig.data_dir.join("missing-screener.duckdb");
    let mut progress = writer.reader().fill_progress_all().await.unwrap();
    let missing = import_screener_copy(&writer, &missing_path, &universe, latest, &mut progress).await.unwrap();
    assert_eq!(missing, ScreenerImportOutcome::NotPresent);

    let make_bar = |day: KstDate, won: u64| {
        let p = Price::from_centi(won * 100).unwrap();
        DayBar { day, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(100)).unwrap(), traded: MillionWon(10) }
    };

    let split_feed = Feed::Stock(code("051910"), Venue::Krx);
    let post_split_price = Price::from_centi(150_000 * 100).unwrap();
    writer
        .put_daily_bars_and_extend(
            split_feed,
            &[DailyBar { day: latest, ohlcv: Ohlcv::try_new(post_split_price, post_split_price, post_split_price, post_split_price, Volume(200)).unwrap(), traded_won: None }],
            FillBound { filled_from: latest, earliest: None },
        )
        .await
        .unwrap();

    let screener_path = rig.data_dir.join("filtered-screener.duckdb");
    {
        let screener = Store::open(&screener_path).unwrap();
        screener
            .write(&[
                ScreenerWrite::Replace { code: code("005930"), bars: vec![make_bar(day1, 70_500), make_bar(latest, 70_600)] },
                ScreenerWrite::Extend { code: code("000660"), bars: vec![make_bar(day1, 200_500), make_bar(latest, 200_600)], reached_origin: false },
                ScreenerWrite::Replace { code: code("035420"), bars: vec![make_bar(day1, 180_500)] },
                ScreenerWrite::Replace { code: code("051910"), bars: vec![make_bar(day1, 300_500), make_bar(latest, 300_600)] },
            ])
            .unwrap();
    }

    let mut progress = writer.reader().fill_progress_all().await.unwrap();
    let outcome = import_screener_copy(&writer, &screener_path, &universe, latest, &mut progress).await.unwrap();
    assert_eq!(outcome, ScreenerImportOutcome::Imported(1));

    let stored = writer.reader().fill_progress_all().await.unwrap();
    assert_eq!(stored.get(&Series::Daily(Feed::Stock(code("005930"), Venue::Krx))).and_then(|b| b.earliest), Some(day1));
    assert!(!stored.contains_key(&Series::Daily(Feed::Stock(code("000660"), Venue::Krx))));
    assert!(!stored.contains_key(&Series::Daily(Feed::Stock(code("035420"), Venue::Krx))));
    assert_eq!(stored.get(&Series::Daily(split_feed)).and_then(|b| b.earliest), None);
}

#[tokio::test]
async fn backfill_partial_failure_does_not_mark_complete_and_retries_after_backoff() {
    let latest = d(2026, 11, 6);
    let spec = vec![("005930", false), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![d(2026, 11, 5), latest],
        fail_rules: vec![("ka10008".to_owned(), Some("035420".to_owned()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    write_test_listing(&rig.data_dir, 20261106, &spec);
    {
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        for kind in DataKind::ALL {
            writer.advance_seal(kind, latest).await.unwrap();
        }
    }

    let calendar = load_test_calendar(&rig.data_dir).await;
    {
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 2);
        let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: latest };
        let (_tx, mut shutdown) = watch::channel(false);
        let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
        assert!(
            matches!(outcome, BackfillOutcome::Partial { failed_count: 2, .. } | BackfillOutcome::Partial { failed_count: 1, .. }),
            "expected Partial on foreign failure, got {outcome:?}"
        );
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

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(st)) = read_status(&rig.state_dir)
            && st.phase == HistoryPhase::Backfill
            && st.last_error.is_some()
        {
            break;
        }
        assert!(Instant::now() < deadline, "daemon did not record Partial backfill failure");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    rig.transport.state.lock().unwrap().fail_rules.clear();
    clock.jump(35);

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(Some(st)) = read_status(&rig.state_dir)
            && st.phase == HistoryPhase::Idle
        {
            break;
        }
        assert!(Instant::now() < deadline, "daemon did not retry and complete backfill after backoff");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
}

#[tokio::test]
async fn credit_backfill_stops_immediately_on_empty_credit_page_even_with_next_key() {
    let latest = d(2026, 11, 6);
    let spec = vec![("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["035420".to_owned()],
        trading_days: vec![d(2026, 11, 5), latest],
        empty_credit_codes: HashSet::from(["035420".to_owned()]),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, latest).await;

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: latest };
    let (_tx, mut shutdown) = watch::channel(false);
    let outcome = run_backfill_pass(&writer, &ctx, scope, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(outcome, BackfillOutcome::Complete(_)));

    let credit_calls: Vec<_> = rig.transport.calls().into_iter().filter(|c| c.api_id == "ka10086").collect();
    assert_eq!(credit_calls.len(), 1, "must stop on page 1 when credit page has no credit rows");
    assert_eq!(credit_calls[0].next_key, None);
    let credit_bound = writer.reader().fill_bound(Series::Credit(code("035420"))).await.unwrap().unwrap();
    assert!(credit_bound.earliest.is_some());
}

struct PerSecondLimitTransport {
    calls: AtomicUsize,
}

impl Transport for PerSecondLimitTransport {
    fn send(&self, _request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {
            Ok(HttpResponse {
                status: 429,
                next_key: None,
                body: json!({"return_code": 5, "return_msg": "[1700:초당 조회 건수 초과]"}).to_string(),
            })
        })
    }
}

struct MixedDailyLimitTransport {
    calls: AtomicUsize,
}

impl Transport for MixedDailyLimitTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let token = request.token.map(|t| t.expose().clone()).unwrap_or_default();
        let resp = if token.contains("halted") {
            HttpResponse {
                status: 401,
                next_key: None,
                body: json!({"return_code": 3, "return_msg": "[8005:Token이 유효하지 않습니다]"}).to_string(),
            }
        } else {
            HttpResponse {
                status: 429,
                next_key: None,
                body: json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도 초과]"}).to_string(),
            }
        };
        Box::pin(async move { Ok(resp) })
    }
}

#[tokio::test(start_paused = true)]
async fn busy_and_1700_never_trigger_daily_limit_while_1701_with_halted_or_no_token_sibling_does() {
    let root = tempfile::Builder::new().prefix("vhf3").tempdir_in("/tmp").unwrap();
    let clock = Clock::fake(kst(d(2026, 11, 9), 21, 0, 0));

    let transport_1700 = Arc::new(PerSecondLimitTransport { calls: AtomicUsize::new(0) });
    let pool_1700 = Arc::new(RestPool::new(
        vec![make_lane(root.path(), "per-sec-1")],
        transport_1700.clone(),
        clock.clone(),
        PoolSettings::default(),
    ));
    pool_1700.refresh_tokens();
    let sock_1700 = root.path().join("q1700.sock");
    let srv_1700 = spawn_answer_router(history_router(pool_1700), &sock_1700);
    let client_1700 = HistoryClient::new(sock_1700);
    let req = HistoryFetchRequest { kind: HistoryRequestKind::ForeignHolding { code: "005930".to_owned() }, cursor: None };
    let (_tx, mut shutdown) = watch::channel(false);
    let err_1700 = client_1700.fetch_with_cooling_retry(&req, &clock, &mut shutdown, 3).await.unwrap_err();
    assert!(matches!(err_1700, FetchError::Cooling { .. }), "1700 must never become DailyLimit: {err_1700:?}");
    srv_1700.abort();

    let transport_1701 = Arc::new(MixedDailyLimitTransport { calls: AtomicUsize::new(0) });
    let no_token_lane = LaneSpec {
        name: "no-token".to_owned(),
        token_path: root.path().join("lanes").join("missing").join("token.json"),
        credential: "missing-cred".to_owned(),
    };
    let lanes = vec![
        make_lane(root.path(), "halted-lane"),
        make_lane(root.path(), "daily-limited-lane"),
        no_token_lane,
    ];
    let pool_1701 = Arc::new(RestPool::new(lanes, transport_1701.clone(), clock.clone(), PoolSettings::default()));
    pool_1701.refresh_tokens();
    let http_hits = Arc::new(AtomicUsize::new(0));
    let hits_ref = Arc::clone(&http_hits);
    let app_1701 = history_router(pool_1701).layer(axum::middleware::from_fn(move |req, next: axum::middleware::Next| {
        let hits_ref = Arc::clone(&hits_ref);
        async move {
            hits_ref.fetch_add(1, Ordering::SeqCst);
            next.run(req).await
        }
    }));
    let sock_1701 = root.path().join("q1701.sock");
    let srv_1701 = spawn_answer_router(app_1701, &sock_1701);
    let client_1701 = HistoryClient::new(sock_1701);

    let err_1701 = client_1701.fetch_with_cooling_retry(&req, &clock, &mut shutdown, 4).await.unwrap_err();
    assert!(matches!(err_1701, FetchError::DailyLimit(_)), "1701 with Halted + NoToken siblings must return DailyLimit: {err_1701:?}");
    assert_eq!(http_hits.load(Ordering::SeqCst), 1, "DailyLimit must return immediately on first attempt without cooling retries");
    srv_1701.abort();
}

#[tokio::test]
async fn program_stage_failure_does_not_advance_filled_from_past_failed_day() {
    let (d1, d2, d3) = (d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6));
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d1, d2, d3],
        fail_rules: vec![("ka90004".to_owned(), Some(d2.yyyymmdd()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(d3, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, d3).await;
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: d3 };

    let (_tx1, mut rx1) = watch::channel(false);
    let out1 = run_backfill_pass(&writer, &ctx, scope, &mut rx1, |_| {}).await.unwrap();
    assert!(matches!(out1, BackfillOutcome::Partial { .. }), "{out1:?}");
    let prog_bound = writer.reader().fill_bound(Series::Program(code("005930"), Venue::Krx)).await.unwrap();
    assert_eq!(prog_bound, Some(FillBound { filled_from: d3, earliest: None }));

    rig.transport.state.lock().unwrap().fail_rules.clear();
    let (_tx2, mut rx2) = watch::channel(false);
    let out2 = run_backfill_pass(&writer, &ctx, scope, &mut rx2, |_| {}).await.unwrap();
    assert!(matches!(out2, BackfillOutcome::Complete(_)), "{out2:?}");
    let SeriesRead::History { rows, .. } = writer.reader().program_days(code("005930"), Venue::Krx, d1, d3).await.unwrap() else {
        panic!("expected program history");
    };
    assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), vec![d1, d2, d3]);
}

#[tokio::test]
async fn investor_backfill_advances_filled_from_only_to_shallowest_stopped_combo() {
    let latest = d(2026, 11, 6);
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let setup = TestRig::new(SyntheticState::default(), clock.clone(), 1);
    let cal = load_test_calendar(&setup.data_dir).await;
    let days: Vec<KstDate> = [125, 124, 123, 122, 121, 120, 119, 118, 117, 116, 1]
        .into_iter()
        .map(|n| observation_days_back(&cal, latest, n))
        .collect();
    let (d0, d1, d5, d10) = (days[0], days[1], days[5], days[10]);
    drop(setup);

    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let limits = HashMap::from([
        (("005930".to_owned(), "1".to_owned(), "1".to_owned()), 10),
        (("005930".to_owned(), "1".to_owned(), "2".to_owned()), 6),
        (("005930".to_owned(), "2".to_owned(), "1".to_owned()), 6),
        (("005930".to_owned(), "2".to_owned(), "2".to_owned()), 6),
    ]);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: days.clone(),
        investor_page_limit: limits,
        ..SyntheticState::default()
    };
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, d10).await;
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 1);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: d10 };

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let out1 = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx, |st| {
        if st.stage.as_deref() == Some("stage2_120d_program") {
            let _ = stop_tx.send(true);
        }
    })
    .await
    .unwrap();
    assert!(matches!(out1, BackfillOutcome::Shutdown(_)), "{out1:?}");
    let mid_bound = writer.reader().fill_bound(Series::Investor(code("005930"), Venue::Krx)).await.unwrap();
    assert_eq!(mid_bound, Some(FillBound { filled_from: d5, earliest: None }));

    let (_tx2, mut rx2) = watch::channel(false);
    let out2 = run_backfill_pass(&writer, &ctx, scope, &mut rx2, |_| {}).await.unwrap();
    assert!(matches!(out2, BackfillOutcome::Complete(_)), "{out2:?}");
    let final_bound = writer.reader().fill_bound(Series::Investor(code("005930"), Venue::Krx)).await.unwrap();
    assert_eq!(final_bound, Some(FillBound { filled_from: d0, earliest: Some(d0) }));

    let SeriesRead::History { rows, .. } = writer.reader().investor_days(code("005930"), Venue::Krx, d1, d10).await.unwrap() else {
        panic!("expected investor history");
    };
    let present: HashSet<(KstDate, InvestorSide, InvestorUnit)> = rows.iter().map(|r| (r.day, r.side, r.unit)).collect();
    for &day in &days[1..] {
        for side in [InvestorSide::Buy, InvestorSide::Sell] {
            for unit in [InvestorUnit::Amount, InvestorUnit::Quantity] {
                assert!(present.contains(&(day, side, unit)), "missing investor row for {day} {side:?} {unit:?}");
            }
        }
    }
}

struct PinnedDailyLimitTransport {
    lane1_calls: AtomicUsize,
    lane2_calls: AtomicUsize,
}

impl Transport for PinnedDailyLimitTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let token = req.token.map(|t| t.expose().clone()).unwrap_or_default();
        let next_key = req.cont.as_ref().map(|c| c.as_str().to_owned());
        let resp = if token.contains("lane-1") {
            self.lane1_calls.fetch_add(1, Ordering::SeqCst);
            if next_key.is_none() {
                HttpResponse { status: 200, next_key: Some("p2".to_owned()), body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": [{"dt": "20261106", "poss_stkcnt": "5000", "wght": "45.93"}]}).to_string() }
            } else {
                HttpResponse { status: 429, next_key: None, body: json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도 초과]"}).to_string() }
            }
        } else {
            self.lane2_calls.fetch_add(1, Ordering::SeqCst);
            let (next, dt) = if next_key.is_none() { (Some("p2".to_owned()), "20261106") } else { (None, "20261105") };
            HttpResponse { status: 200, next_key: next, body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": [{"dt": dt, "poss_stkcnt": "5000", "wght": "45.93"}]}).to_string() }
        };
        Box::pin(async move { Ok(resp) })
    }
}

#[tokio::test(start_paused = true)]
async fn continuation_daily_limit_on_pinned_lane_switches_to_open_sibling_immediately() {
    let root = tempfile::Builder::new().prefix("vhf21").tempdir_in("/tmp").unwrap();
    let start = kst(d(2026, 11, 9), 21, 0, 0);
    let clock = Clock::frozen(start);
    let transport = Arc::new(PinnedDailyLimitTransport { lane1_calls: AtomicUsize::new(0), lane2_calls: AtomicUsize::new(0) });
    let lanes = vec![make_lane(root.path(), "lane-1"), make_lane(root.path(), "lane-2")];
    let pool = Arc::new(RestPool::unpaced(lanes, transport.clone(), clock.clone(), PoolSettings { total_per_second: None, max_in_flight_per_lane: 8, shared_percent: 100 }));
    pool.refresh_tokens();
    let sock = root.path().join("q.sock");
    let srv = spawn_answer_router(history_router(pool), &sock);
    let client = HistoryClient::new(sock);
    let ctx = FetchContext::new(&client, &clock, 2);
    let (_tx, mut shutdown) = watch::channel(false);
    let aborted = AtomicBool::new(false);

    let days: Vec<KstDate> = tokio::time::timeout(
        Duration::from_secs(3),
        fetch_paged(&ctx, None, HistoryRequestKind::ForeignHolding { code: "005930".to_owned() }, false, &mut shutdown, &aborted, |acc: &mut Vec<KstDate>, resp| {
            let HistoryPayload::ForeignHolding { rows, empty_response } = resp.payload else { unreachable!() };
            acc.extend(rows.into_iter().map(|r| r.day));
            Ok(empty_response)
        }),
    )
    .await
    .expect("must switch to sibling lane immediately without cooling wait")
    .unwrap();

    assert_eq!(days, vec![d(2026, 11, 6), d(2026, 11, 5)]);
    assert_eq!(ctx.requests_today(), 4);
    assert_eq!(transport.lane1_calls.load(Ordering::SeqCst), 4);
    assert_eq!(transport.lane2_calls.load(Ordering::SeqCst), 2);
    assert_eq!(clock.now(), start);
    srv.abort();
}

struct FiveLaneContinuationLimitTransport {
    surviving_lane: &'static str,
}

impl Transport for FiveLaneContinuationLimitTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let token = req.token.map(|t| t.expose().clone()).unwrap_or_default();
        let next_key = req.cont.as_ref().map(|c| c.as_str().to_owned());
        let resp = if token.contains(self.surviving_lane) {
            let (next, dt) = if next_key.is_none() { (Some("p2".to_owned()), "20261106") } else { (None, "20261105") };
            HttpResponse {
                status: 200,
                next_key: next,
                body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": [{"dt": dt, "poss_stkcnt": "5000", "wght": "45.93"}]}).to_string(),
            }
        } else if next_key.is_none() {
            HttpResponse {
                status: 200,
                next_key: Some("p2".to_owned()),
                body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": [{"dt": "20261106", "poss_stkcnt": "5000", "wght": "45.93"}]}).to_string(),
            }
        } else {
            HttpResponse {
                status: 429,
                next_key: None,
                body: json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도 초과]"}).to_string(),
            }
        };
        Box::pin(async move { Ok(resp) })
    }
}

#[tokio::test(start_paused = true)]
async fn five_lane_pool_completes_paged_fetch_after_four_lanes_hit_continuation_daily_limit() {
    let root = tempfile::Builder::new().prefix("vhf26").tempdir_in("/tmp").unwrap();
    let start = kst(d(2026, 11, 9), 21, 0, 0);
    let clock = Clock::frozen(start);
    let transport = Arc::new(FiveLaneContinuationLimitTransport { surviving_lane: "lane-5" });
    let lanes: Vec<_> = (1..=5).map(|i| make_lane(root.path(), &format!("lane-{i}"))).collect();
    let pool = Arc::new(RestPool::unpaced(
        lanes,
        transport,
        clock.clone(),
        PoolSettings { total_per_second: None, max_in_flight_per_lane: 8, shared_percent: 100 },
    ));
    pool.refresh_tokens();
    let sock = root.path().join("q.sock");
    let srv = spawn_answer_router(history_router(pool), &sock);
    let client = HistoryClient::new(sock);
    let ctx = FetchContext::new(&client, &clock, 2);
    let (_tx, mut shutdown) = watch::channel(false);
    let aborted = AtomicBool::new(false);

    let days: Vec<KstDate> = fetch_paged(
        &ctx,
        None,
        HistoryRequestKind::ForeignHolding { code: "005930".to_owned() },
        false,
        &mut shutdown,
        &aborted,
        |acc: &mut Vec<KstDate>, resp| {
            let HistoryPayload::ForeignHolding { rows, empty_response } = resp.payload else { unreachable!() };
            acc.extend(rows.into_iter().map(|r| r.day));
            Ok(empty_response)
        },
    )
    .await
    .expect("5th open lane must complete continuation after 4 lanes hit 1701");

    assert_eq!(days, vec![d(2026, 11, 6), d(2026, 11, 5)]);
    srv.abort();
}

#[tokio::test]
async fn program_stage_failure_does_not_refetch_or_double_count_in_later_stage() {
    let (d1, d2, d3) = (d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6));
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![d1, d2, d3],
        fail_rules: vec![("ka90004".to_owned(), Some(d2.yyyymmdd()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(d3, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    seal_all(&writer, d3).await;
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 2);
    let scope = BackfillScope { calendar: &calendar, data_dir: &rig.data_dir, shared_dir: &rig.shared_dir, universe: &universe, latest_closed_day: d3 };

    let (_tx, mut rx) = watch::channel(false);
    let out = run_backfill_pass(&writer, &ctx, scope, &mut rx, |_| {}).await.unwrap();
    let BackfillOutcome::Partial { failed_count, .. } = out else {
        panic!("expected Partial outcome, got {out:?}");
    };
    let d2_program_calls = rig
        .transport
        .calls()
        .into_iter()
        .filter(|c| c.api_id == "ka90004" && c.body["dt"] == d2.yyyymmdd())
        .count();
    assert_eq!(d2_program_calls, 4, "failed program day must be scanned once (4 market/venue scans), not re-queried in stage3");
    assert_eq!(failed_count, 4, "failed_count must count each failed scan once, not double-count in stage3");
}
