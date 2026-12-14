use std::collections::{BTreeMap, HashMap, HashSet};
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Json};
use collector::history::answer::router as history_router;
use collector::history::client::HistoryClient;
use collector::history::config::RunConfig;
use collector::history::nightly::{NightlyOutcome, NightlyRetryState, NightlyScope, run_nightly_pass};
use collector::history::run::{FetchContext, HistoryRuntime, run_daemon};
use collector::history::status::{HistoryPhase, read_status};
use collector::history::wire::{ERROR_KIND_DAILY_LIMIT, ERROR_KIND_HEADER};
use domain::{Feed, IndexCode, Ohlcv, Price, Venue, Volume};
use rest_pool::{PoolSettings, RestPool};
use browser_contract::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure};
use market_time::{Clock, kst};
use server::history::{
    BasisPoints, CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryReader, HistoryWriter, ProgramDay, Series, SeriesRead,
};
use broker_io::kiwoom::wire::WON_PER_MILLION_U64;
use tokio::sync::watch;

use super::support::{
    SyntheticState, SyntheticTransport, TestRig, base_price_won, code, d, default_universe_spec, load_test_calendar, make_lane, spawn_answer_router,
    to_universe_stocks, write_calendar_cache, write_test_listing,
};

#[tokio::test]
async fn nightly_full_pass_seals_all_six_kinds_and_stores_exact_values() {
    let target_day = d(2026, 11, 6);
    let spec = default_universe_spec();
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        halted_codes: HashSet::from(["000001".to_owned()]),
        trading_days: vec![target_day],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(target_day, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let NightlyOutcome::Done { nightly, last_error, .. } = outcome else {
        panic!("expected Done, got {outcome:?}");
    };
    assert_eq!(last_error, None);
    for kind in DataKind::ALL {
        let name = collector::history::run::kind_name(kind);
        assert_eq!(nightly.kinds[name].failed, 0, "kind {name}");
    }

    let reader = writer.reader();
    let seals = reader.seals().await.unwrap();
    assert_eq!(seals.len(), 6);
    for kind in DataKind::ALL {
        assert_eq!(seals.get(&kind), Some(&target_day));
    }

    let SeriesRead::History { rows: daily_samsung, .. } = reader
        .daily_bars(Feed::Stock(code("005930"), Venue::Krx), target_day, target_day)
        .await
        .unwrap()
    else {
        panic!("expected daily history for 005930");
    };
    assert_eq!(daily_samsung.len(), 1);
    assert_eq!(daily_samsung[0].ohlcv.close().centi(), 70_600 * 100);
    assert_eq!(daily_samsung[0].traded_won, Some(15 * WON_PER_MILLION_U64));

    assert!(matches!(
        reader.daily_bars(Feed::Stock(code("005930"), Venue::Combined), target_day, target_day).await.unwrap(),
        SeriesRead::History { rows, .. } if rows.len() == 1
    ));
    assert!(matches!(
        reader.daily_bars(Feed::Stock(code("005930"), Venue::Nxt), target_day, target_day).await.unwrap(),
        SeriesRead::History { rows, .. } if rows.len() == 1
    ));
    assert_eq!(
        reader.daily_bars(Feed::Stock(code("035420"), Venue::Combined), target_day, target_day).await.unwrap(),
        SeriesRead::CurrentPath
    );

    for idx in [IndexCode::KOSPI, IndexCode::KOSDAQ, IndexCode::KOSPI200] {
        let SeriesRead::History { rows, .. } = reader.daily_bars(Feed::Index(idx), target_day, target_day).await.unwrap() else {
            panic!("expected index daily for {idx:?}");
        };
        assert_eq!(rows.len(), 1);
        let SeriesRead::History { rows: mins, .. } = reader.minute_days_newest_first(Feed::Index(idx), target_day, 5).await.unwrap() else {
            panic!("expected index minute for {idx:?}");
        };
        assert_eq!(mins.len(), 1);
    }

    let SeriesRead::History { rows: halted_mins, .. } = reader
        .minute_days_newest_first(Feed::Stock(code("000001"), Venue::Krx), target_day, 5)
        .await
        .unwrap()
    else {
        panic!("expected halted stock fill_progress to serve empty history");
    };
    assert!(halted_mins.is_empty());

    let SeriesRead::History { rows: inv_krx, .. } = reader.investor_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap() else {
        panic!("expected investor history");
    };
    assert_eq!(inv_krx.len(), 4);
    assert!(matches!(
        reader.investor_days(code("005930"), Venue::Combined, target_day, target_day).await.unwrap(),
        SeriesRead::History { rows, .. } if rows.len() == 4
    ));
    assert_eq!(
        reader.investor_days(code("035420"), Venue::Combined, target_day, target_day).await.unwrap(),
        SeriesRead::CurrentPath
    );

    let SeriesRead::History { rows: prog_krx, .. } = reader.program_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap() else {
        panic!("expected program history");
    };
    assert_eq!(
        prog_krx,
        vec![ProgramDay {
            day: target_day,
            buy_qty: Some(100_000),
            sell_qty: Some(80_000),
            buy_won: Some(5 * WON_PER_MILLION_U64),
            sell_won: Some(4 * WON_PER_MILLION_U64),
        }]
    );
    assert_eq!(
        reader.program_days(code("035420"), Venue::Combined, target_day, target_day).await.unwrap(),
        SeriesRead::CurrentPath
    );

    let SeriesRead::History { rows: foreign, .. } = reader.foreign_days(code("005930"), target_day, target_day).await.unwrap() else {
        panic!("expected foreign history");
    };
    assert_eq!(
        foreign,
        vec![ForeignHoldingDay { day: target_day, shares: 5_000, weight: BasisPoints::new(4_593).unwrap() }]
    );

    let SeriesRead::History { rows: credit, .. } = reader.credit_days(code("005930"), target_day, target_day).await.unwrap() else {
        panic!("expected credit history");
    };
    assert_eq!(credit, vec![CreditDay { day: target_day, balance_rate: BasisPoints::new(125).unwrap() }]);

    let n = universe.len() as u64;
    let n_nxt = universe.iter().filter(|s| s.nxt_enabled).count() as u64;
    let sector_daily_calls = collector::history::sector_index_codes().len() as u64;
    let market_pages = 16u64 + 4u64;
    let expected_requests = 4 * n + 4 * n_nxt + 6 + sector_daily_calls + market_pages;
    assert_eq!(ctx.requests_today(), expected_requests);
    assert_eq!(rig.transport.call_count() as u64, expected_requests);
}

#[tokio::test]
async fn credit_failure_still_seals_foreign_and_minute_failure_retries_only_failed_stock() {
    let target_day = d(2026, 11, 6);
    let spec = default_universe_spec();
    let universe = to_universe_stocks(&spec);

    {
        let state = SyntheticState {
            stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
            trading_days: vec![target_day],
            fail_rules: vec![("ka10086".to_owned(), Some("035420".to_owned()))],
            ..SyntheticState::default()
        };
        let clock = Clock::frozen(kst(target_day, 21, 0, 0));
        let rig = TestRig::new(state, clock.clone(), 1);
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 6);
        let mut retry = NightlyRetryState::default();
        let (_tx, mut shutdown) = watch::channel(false);

        let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
        run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        let seals = writer.reader().seals().await.unwrap();
        assert_eq!(seals.get(&DataKind::ForeignHolding), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Credit), None);
    }

    {
        let state = SyntheticState {
            stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
            trading_days: vec![target_day],
            fail_rules: vec![("ka10080".to_owned(), Some("051910".to_owned()))],
            ..SyntheticState::default()
        };
        let clock = Clock::frozen(kst(target_day, 21, 0, 0));
        let rig = TestRig::new(state, clock.clone(), 1);
        let calendar = load_test_calendar(&rig.data_dir).await;
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        let client = HistoryClient::new(rig.socket.clone());
        let ctx = FetchContext::new(&client, &clock, 6);
        let mut retry = NightlyRetryState::default();
        let (_tx, mut shutdown) = watch::channel(false);

        let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
        run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        let seals = writer.reader().seals().await.unwrap();
        assert_eq!(seals.get(&DataKind::Daily), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Investor), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Program), Some(&target_day));
        assert_eq!(seals.get(&DataKind::ForeignHolding), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Credit), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Minute), None);

        let before_backoff = rig.transport.call_count();
        clock.jump(15);
        run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        assert_eq!(rig.transport.call_count(), before_backoff);

        rig.transport.state.lock().unwrap().fail_rules.clear();
        clock.jump(20);
        run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
        let new_calls = &rig.transport.calls()[before_backoff..];
        assert_eq!(new_calls.len(), 1);
        assert_eq!(new_calls[0].api_id, "ka10080");
        assert_eq!(new_calls[0].body["stk_cd"], "051910");
        assert_eq!(writer.reader().seals().await.unwrap().get(&DataKind::Minute), Some(&target_day));
    }
}

#[tokio::test]
async fn missed_two_days_filled_oldest_first_and_sealed_in_order() {
    let day1 = d(2026, 11, 4);
    let day2 = d(2026, 11, 5);
    let day3 = d(2026, 11, 6);
    let spec = vec![("005930", true), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, day2, day3],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day3, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    for kind in DataKind::ALL {
        writer.advance_seal(kind, day1).await.unwrap();
    }

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 6);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day3 };
    run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();

    let calls = rig.transport.calls();
    let first_day2_program = calls.iter().position(|c| c.api_id == "ka90004" && c.body["dt"] == "20261105").expect("day2 program scan");
    let first_day3_program = calls.iter().position(|c| c.api_id == "ka90004" && c.body["dt"] == "20261106").expect("day3 program scan");
    assert!(first_day2_program < first_day3_program);

    let first_day2_investor = calls.iter().position(|c| c.api_id == "ka10060" && c.body["dt"] == "20261105").expect("day2 ka10060 investor");
    let first_day3_investor = calls.iter().position(|c| c.api_id == "ka10066").expect("day3 ka10066 investor");
    assert!(first_day2_investor < first_day3_investor);

    let seals = writer.reader().seals().await.unwrap();
    for kind in DataKind::ALL {
        assert_eq!(seals.get(&kind), Some(&day3));
    }
    let SeriesRead::History { rows, .. } = writer
        .reader()
        .daily_bars(Feed::Stock(code("005930"), Venue::Krx), day2, day3)
        .await
        .unwrap()
    else {
        panic!("expected daily history for day2..day3");
    };
    assert_eq!(rows.iter().map(|b| b.day).collect::<Vec<_>>(), vec![day2, day3]);
}

#[tokio::test]
async fn nightly_pass_is_idempotent() {
    let target_day = d(2026, 11, 6);
    let spec = vec![("005930", true), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![target_day],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(target_day, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 6);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
    run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let reader = writer.reader();
    let first_daily = reader.daily_bars(Feed::Stock(code("005930"), Venue::Krx), target_day, target_day).await.unwrap();
    let first_min = reader.minute_days_newest_first(Feed::Stock(code("005930"), Venue::Krx), target_day, 5).await.unwrap();
    let first_inv = reader.investor_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap();
    let first_prog = reader.program_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap();
    let first_foreign = reader.foreign_days(code("005930"), target_day, target_day).await.unwrap();
    let first_credit = reader.credit_days(code("005930"), target_day, target_day).await.unwrap();
    let first_progress = reader.fill_progress_all().await.unwrap();
    let first_seals = reader.seals().await.unwrap();

    let count_after_first = rig.transport.call_count();
    run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert_eq!(rig.transport.call_count(), count_after_first);

    let second_db = rig.db_path.with_file_name("second.db");
    let writer2 = HistoryWriter::open(&second_db).await.unwrap();
    run_nightly_pass(&writer2, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let reader2 = writer2.reader();
    assert_eq!(reader2.daily_bars(Feed::Stock(code("005930"), Venue::Krx), target_day, target_day).await.unwrap(), first_daily);
    assert_eq!(reader2.minute_days_newest_first(Feed::Stock(code("005930"), Venue::Krx), target_day, 5).await.unwrap(), first_min);
    assert_eq!(reader2.investor_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap(), first_inv);
    assert_eq!(reader2.program_days(code("005930"), Venue::Krx, target_day, target_day).await.unwrap(), first_prog);
    assert_eq!(reader2.foreign_days(code("005930"), target_day, target_day).await.unwrap(), first_foreign);
    assert_eq!(reader2.credit_days(code("005930"), target_day, target_day).await.unwrap(), first_credit);
    assert_eq!(reader2.fill_progress_all().await.unwrap(), first_progress);
    assert_eq!(reader2.seals().await.unwrap(), first_seals);
}

#[tokio::test]
async fn blocked_kind_on_d1_does_not_skip_d1_when_other_kinds_advance_to_d2_and_recovers_d1_first() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let spec = vec![("005930", false), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, day2],
        fail_rules: vec![("ka10080".to_owned(), Some("035420".to_owned()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 6);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope_d1 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day1 };
    run_nightly_pass(&writer, &ctx, scope_d1, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let seals_after_d1 = writer.reader().seals().await.unwrap();
    assert_eq!(seals_after_d1.get(&DataKind::Daily), Some(&day1));
    assert_eq!(seals_after_d1.get(&DataKind::Minute), None);

    clock.jump(24 * 3600);
    let scope_d2 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day2 };
    run_nightly_pass(&writer, &ctx, scope_d2, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let seals_after_d2 = writer.reader().seals().await.unwrap();
    for kind in [DataKind::Daily, DataKind::Investor, DataKind::Program, DataKind::ForeignHolding, DataKind::Credit] {
        assert_eq!(seals_after_d2.get(&kind), Some(&day2), "other kind {kind:?} should seal day2");
    }
    assert_eq!(seals_after_d2.get(&DataKind::Minute), None, "blocked Minute must not skip day1 to seal day2");

    rig.transport.state.lock().unwrap().fail_rules.clear();
    clock.jump(150);
    run_nightly_pass(&writer, &ctx, scope_d2, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let final_seals = writer.reader().seals().await.unwrap();
    assert_eq!(final_seals.get(&DataKind::Minute), Some(&day2));

    let feed = Feed::Stock(code("035420"), Venue::Krx);
    assert!(writer.reader().stored_minute_day(feed, day1).await.unwrap().is_some(), "day1 minute must be recovered");
    assert!(writer.reader().stored_minute_day(feed, day2).await.unwrap().is_some(), "day2 minute must be stored");
}

#[tokio::test]
async fn nightly_commits_seals_before_adjustment_rebuild_and_rebuild_daily_limit_does_not_block_nightly() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let day3 = d(2026, 11, 9);
    let root = tempfile::Builder::new().prefix("vhf5").tempdir_in("/tmp").unwrap();
    let data_dir = root.path().join("data");
    let shared_dir = data_dir.join("shared");
    let state_dir = root.path().join("state");
    let db_path = shared_dir.join("history").join("history.db");
    let socket = root.path().join("query.sock");
    std::fs::create_dir_all(&shared_dir).unwrap();
    std::fs::create_dir_all(&state_dir).unwrap();
    write_calendar_cache(&data_dir, &[]);
    write_test_listing(&data_dir, 20261105, &[("005930", false)]);

    let stock = code("005930");
    let feed = Feed::Stock(stock, Venue::Krx);
    {
        let writer = HistoryWriter::open(&db_path).await.unwrap();
        let pre_close = base_price_won("005930", day1, None);
        let p = Price::from_centi(pre_close * 100).unwrap();
        let bar = DailyBar {
            day: day1,
            ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1000)).unwrap(),
            traded_won: Some(15 * WON_PER_MILLION_U64),
        };
        writer.put_daily_bars_and_extend(feed, &[bar], FillBound { filled_from: day1, earliest: None }).await.unwrap();
        for kind in DataKind::ALL {
            writer.advance_seal(kind, day1).await.unwrap();
        }
    }

    let clock = Clock::frozen(kst(day2, 2, 0, 0));
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![day1, day2, day3],
        split_stocks: HashMap::from([("005930".to_owned(), (1, 2))]),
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

    let ka10081_calls = Arc::new(AtomicUsize::new(0));
    let limit_rebuild = Arc::new(AtomicBool::new(true));
    let ka_counter = Arc::clone(&ka10081_calls);
    let gate = Arc::clone(&limit_rebuild);
    let app = history_router(pool).layer(axum::middleware::from_fn(move |req: axum::extract::Request, next: axum::middleware::Next| {
        let ka_counter = Arc::clone(&ka_counter);
        let gate = Arc::clone(&gate);
        async move {
            let (parts, body) = req.into_parts();
            let bytes = axum::body::to_bytes(body, 1024 * 1024).await.unwrap();
            let is_daily = serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| v.get("kind").and_then(|k| k.get("type")).and_then(|t| t.as_str()).map(|s| s == "daily"))
                .unwrap_or(false);
            if is_daily {
                let n = ka_counter.fetch_add(1, Ordering::SeqCst);
                if n >= 1 && gate.load(Ordering::SeqCst) {
                    let mut resp = (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(ApiError {
                            error: ApiErrorBody {
                                code: ApiErrorCode::KiwoomUnavailable,
                                message: "[1701] 재구축 중 일일 한도 초과".to_owned(),
                                reason: Some(ApiErrorReason::RateLimited),
                                retry_at: None,
                                manual_action_required: false,
                                link_closure: LinkClosure::NotClosed,
                            },
                        }),
                    )
                        .into_response();
                    resp.headers_mut().insert(HeaderName::from_static(ERROR_KIND_HEADER), HeaderValue::from_static(ERROR_KIND_DAILY_LIMIT));
                    return resp;
                }
            }
            next.run(axum::extract::Request::from_parts(parts, axum::body::Body::from(bytes))).await
        }
    }));
    let server_task = spawn_answer_router(app, &socket);

    clock.jump(18 * 3600 + 5 * 60);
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

    let reader = HistoryReader::open(&db_path).await.unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        if let Ok(Some(st)) = read_status(&state_dir)
            && st.phase == HistoryPhase::DailyLimitStopped
            && st.pending_adjustments == 1
        {
            break;
        }
        assert!(Instant::now() < deadline, "expected DailyLimitStopped with 1 pending adjustment after rebuild limit");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let seals = reader.seals().await.unwrap();
    for kind in DataKind::ALL {
        assert_eq!(seals.get(&kind), Some(&day2), "all 6 kinds must be sealed for day2 even when rebuild hits daily limit");
    }

    let _ = stop_tx.send(true);
    assert_eq!(handle.await.unwrap(), ExitCode::SUCCESS);
    server_task.abort();
}

#[tokio::test]
async fn deterministic_synthetic_timing_measurement() {
    let target_day = d(2026, 11, 6);
    let spec = default_universe_spec();
    let universe = to_universe_stocks(&spec);
    let per_request_delay = Duration::from_millis(2);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![target_day],
        delay: per_request_delay,
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(target_day, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 10);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 12);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let started = Instant::now();
    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: target_day };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    let wall_elapsed = started.elapsed();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));

    let sample_requests = ctx.requests_today();
    let n = universe.len() as u64;
    let n_nxt = universe.iter().filter(|s| s.nxt_enabled).count() as u64;
    let sector_daily_calls = collector::history::sector_index_codes().len() as u64;
    let market_pages = 20u64;
    assert_eq!(sample_requests, 4 * n + 4 * n_nxt + 6 + sector_daily_calls + market_pages);

    let pool_rate_rps = 40.0_f64;
    let simulated_sample_secs = (sample_requests as f64) / pool_rate_rps;

    let prod_n = 4_330u64;
    let prod_nxt = 600u64;
    let prod_market_pages = 16 * 30 + 4 * 90;
    let prod_nightly_requests = 4 * prod_n + 4 * prod_nxt + 6 + sector_daily_calls + prod_market_pages;
    let prod_nightly_secs = (prod_nightly_requests as f64) / pool_rate_rps;

    let prod_year_minute_reqs = (prod_n + 2 * prod_nxt) * 109 + 3 * 109;
    let prod_year_daily_reqs = (prod_n + 2 * prod_nxt) + 3;
    let prod_year_investor_reqs = (prod_n + prod_nxt) * 4 * 3;
    let prod_year_program_reqs = 250 * 4 * 90;
    let prod_year_foreign_reqs = prod_n * 13;
    let prod_year_credit_reqs = prod_n * 13;
    let prod_year_total_reqs =
        prod_year_minute_reqs + prod_year_daily_reqs + prod_year_investor_reqs + prod_year_program_reqs + prod_year_foreign_reqs + prod_year_credit_reqs;
    let prod_year_hours = (prod_year_total_reqs as f64) / pool_rate_rps / 3600.0;

    assert!(wall_elapsed >= per_request_delay);
    assert!(prod_nightly_secs < 900.0, "nightly extrapolation should stay well under 15 min: {prod_nightly_secs:.1}s");
    assert!(prod_year_hours < 10.0, "1-year backfill extrapolation should stay under 10h: {prod_year_hours:.2}h");

    let reader = HistoryReader::open(&rig.db_path).await.unwrap().unwrap();
    assert_eq!(reader.seals().await.unwrap().len(), 6);
    println!(
        "synthetic_timing: sample_requests={sample_requests} wall_ms={} simulated_40rps_secs={simulated_sample_secs:.2} prod_nightly_requests={prod_nightly_requests} prod_nightly_secs={prod_nightly_secs:.1} prod_1y_backfill_requests={prod_year_total_reqs} prod_1y_backfill_hours={prod_year_hours:.2}",
        wall_elapsed.as_millis()
    );
}

#[tokio::test]
async fn unsealed_kind_recovers_d1_after_daemon_restart_when_other_kinds_sealed_d2() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let spec = vec![("005930", false), ("035420", false)];
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, day2],
        fail_rules: vec![("ka10086".to_owned(), None)],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    write_test_listing(&rig.data_dir, 20261105, &spec);

    let other_kinds = [DataKind::Daily, DataKind::Minute, DataKind::Investor, DataKind::Program, DataKind::ForeignHolding];
    let (stop_tx1, stop_rx1) = watch::channel(false);
    let daemon1 = tokio::spawn(run_daemon(
        HistoryRuntime { config: rig.run_config(None), clock: clock.clone(), poll_interval: Duration::from_millis(15) },
        stop_rx1,
    ));

    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Ok(Some(reader)) = HistoryReader::open(&rig.db_path).await
            && let Ok(seals) = reader.seals().await
            && other_kinds.iter().all(|k| seals.get(k) == Some(&day1))
            && !seals.contains_key(&DataKind::Credit)
            && read_status(&rig.state_dir).ok().flatten().is_some_and(|st| st.unsealed_floors.get("credit").map(String::as_str) == Some("20261105"))
        {
            break;
        }
        assert!(Instant::now() < deadline, "daemon1 did not seal other 5 kinds on day1 with credit floor");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    clock.jump(24 * 3600);
    let reader = HistoryReader::open(&rig.db_path).await.unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let seals = reader.seals().await.unwrap();
        if other_kinds.iter().all(|k| seals.get(k) == Some(&day2)) && !seals.contains_key(&DataKind::Credit) {
            break;
        }
        assert!(Instant::now() < deadline, "daemon1 did not seal other 5 kinds on day2: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    assert!(
        reader.fill_progress_all().await.unwrap().keys().all(|s| s.kind() != DataKind::Credit),
        "credit must have zero fill_progress rows before restart"
    );

    let _ = stop_tx1.send(true);
    assert_eq!(daemon1.await.unwrap(), ExitCode::SUCCESS);

    rig.transport.state.lock().unwrap().fail_rules.clear();
    clock.jump(10 * 60);
    let calls_before_restart = rig.transport.call_count();

    let (stop_tx2, stop_rx2) = watch::channel(false);
    let daemon2 = tokio::spawn(run_daemon(
        HistoryRuntime { config: rig.run_config(None), clock: clock.clone(), poll_interval: Duration::from_millis(15) },
        stop_rx2,
    ));

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let seals = reader.seals().await.unwrap();
        if seals.get(&DataKind::Credit) == Some(&day2) {
            break;
        }
        assert!(Instant::now() < deadline, "daemon2 did not seal credit through day2: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let _ = stop_tx2.send(true);
    assert_eq!(daemon2.await.unwrap(), ExitCode::SUCCESS);

    let post_calls = &rig.transport.calls()[calls_before_restart..];
    let first_d1 = post_calls.iter().position(|c| c.api_id == "ka10086" && c.body["qry_dt"] == "20261105").expect("daemon2 must fetch credit for day1");
    let first_d2 = post_calls.iter().position(|c| c.api_id == "ka10086" && c.body["qry_dt"] == "20261106").expect("daemon2 must fetch credit for day2");
    assert!(first_d1 < first_d2, "daemon2 must recover day1 before day2");

    for raw_code in ["005930", "035420"] {
        let SeriesRead::History { rows, .. } = reader.credit_days(code(raw_code), day1, day2).await.unwrap() else {
            panic!("expected credit history for {raw_code}");
        };
        assert_eq!(rows.iter().map(|r| r.day).collect::<Vec<_>>(), vec![day1, day2]);
    }
    let final_status = read_status(&rig.state_dir).unwrap().unwrap();
    assert!(final_status.unsealed_floors.is_empty());
}

#[tokio::test]
async fn rebuild_minute_filled_from_does_not_pollute_unsealed_nightly_floor() {
    let trading_days = vec![
        d(2026, 10, 28),
        d(2026, 10, 29),
        d(2026, 10, 30),
        d(2026, 11, 2),
        d(2026, 11, 3),
        d(2026, 11, 4),
        d(2026, 11, 5),
        d(2026, 11, 6),
    ];
    let d1 = trading_days[0];
    let d8 = trading_days[7];
    let spec = vec![("005930", false), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days,
        multi_page_backfill: true,
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(d8, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    writer
        .extend_fill(
            Series::Minute(Feed::Stock(code("005930"), Venue::Krx)),
            FillBound { filled_from: d1, earliest: Some(d1) },
        )
        .await
        .unwrap();

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 6);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: d8 };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));

    let calls = rig.transport.calls();
    let minute_stock_calls: Vec<_> = calls.iter().filter(|c| c.api_id == "ka10080").collect();
    assert_eq!(minute_stock_calls.len(), universe.len(), "ka10080 must be called once per stock feed for d8 only");
    assert!(minute_stock_calls.iter().all(|c| c.next_key.is_none()), "ka10080 must not walk back into d1..d7 pages");
    let minute_index_calls: Vec<_> = calls.iter().filter(|c| c.api_id == "ka20005").collect();
    assert_eq!(minute_index_calls.len(), 3);
    assert!(minute_index_calls.iter().all(|c| c.body["base_dt"] == d8.yyyymmdd()));

    let seals = writer.reader().seals().await.unwrap();
    assert_eq!(seals.get(&DataKind::Minute), Some(&d8));
    assert!(writer.reader().unsealed_floors().await.unwrap().is_empty());
}

#[tokio::test]
async fn rebuild_daily_filled_from_does_not_cause_historical_nightly_refetch() {
    let trading_days = vec![d(2026, 11, 2), d(2026, 11, 3), d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6)];
    let d1 = trading_days[0];
    let d5 = trading_days[4];
    let spec = vec![("005930", true), ("035420", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days,
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(d5, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    writer
        .extend_fill(
            Series::Daily(Feed::Stock(code("005930"), Venue::Krx)),
            FillBound { filled_from: d1, earliest: None },
        )
        .await
        .unwrap();

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 6);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let scope = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: d5 };
    let outcome = run_nightly_pass(&writer, &ctx, scope, &mut retry, &mut shutdown, |_| {}).await.unwrap();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));

    let expected_stock_feeds = 4;
    let calls = rig.transport.calls();
    let daily_stock_calls: Vec<_> = calls.iter().filter(|c| c.api_id == "ka10081").collect();
    assert_eq!(daily_stock_calls.len(), expected_stock_feeds, "ka10081 must be called once per stock feed for 2026-11-06 only");
    assert!(daily_stock_calls.iter().all(|c| c.body["base_dt"] == d5.yyyymmdd()));
    let daily_index_calls: Vec<_> = calls.iter().filter(|c| c.api_id == "ka20006").collect();
    assert_eq!(daily_index_calls.len(), 3 + collector::history::sector_index_codes().len());
    assert!(daily_index_calls.iter().all(|c| c.body["base_dt"] == d5.yyyymmdd()));

    let seals = writer.reader().seals().await.unwrap();
    assert_eq!(seals.get(&DataKind::Daily), Some(&d5));
    assert!(writer.reader().unsealed_floors().await.unwrap().is_empty());
}

#[tokio::test]
async fn unsealed_floor_survives_deleted_status_json_and_recovers_partial_stock_hole() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let spec = vec![("005930", false), ("035420", false)];
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, day2],
        fail_rules: vec![("ka10086".to_owned(), Some("035420".to_owned()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    write_test_listing(&rig.data_dir, 20261105, &spec);

    let other_kinds = [DataKind::Daily, DataKind::Minute, DataKind::Investor, DataKind::Program, DataKind::ForeignHolding];
    let (stop_tx1, stop_rx1) = watch::channel(false);
    let daemon1 = tokio::spawn(run_daemon(
        HistoryRuntime { config: rig.run_config(None), clock: clock.clone(), poll_interval: Duration::from_millis(15) },
        stop_rx1,
    ));

    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Ok(Some(reader)) = HistoryReader::open(&rig.db_path).await
            && let Ok(seals) = reader.seals().await
            && other_kinds.iter().all(|k| seals.get(k) == Some(&day1))
            && !seals.contains_key(&DataKind::Credit)
            && reader.fill_bound(Series::Credit(code("005930"))).await.ok().flatten().is_some()
        {
            break;
        }
        assert!(Instant::now() < deadline, "daemon1 did not seal other 5 kinds on day1 with partial credit");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    clock.jump(24 * 3600);
    let reader = HistoryReader::open(&rig.db_path).await.unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let seals = reader.seals().await.unwrap();
        if other_kinds.iter().all(|k| seals.get(k) == Some(&day2)) && !seals.contains_key(&DataKind::Credit) {
            break;
        }
        assert!(Instant::now() < deadline, "daemon1 did not seal other 5 kinds on day2: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let _ = stop_tx1.send(true);
    assert_eq!(daemon1.await.unwrap(), ExitCode::SUCCESS);

    let status_path = collector::history::config::status_file_path(&rig.state_dir);
    let _ = std::fs::remove_file(&status_path);
    assert!(!status_path.exists());

    rig.transport.state.lock().unwrap().fail_rules.clear();
    clock.jump(10 * 60);

    let (stop_tx2, stop_rx2) = watch::channel(false);
    let daemon2 = tokio::spawn(run_daemon(
        HistoryRuntime { config: rig.run_config(None), clock: clock.clone(), poll_interval: Duration::from_millis(15) },
        stop_rx2,
    ));

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let seals = reader.seals().await.unwrap();
        if seals.get(&DataKind::Credit) == Some(&day2) {
            break;
        }
        assert!(Instant::now() < deadline, "daemon2 did not seal credit through day2: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let _ = stop_tx2.send(true);
    assert_eq!(daemon2.await.unwrap(), ExitCode::SUCCESS);

    for raw_code in ["005930", "035420"] {
        let SeriesRead::History { rows, .. } = reader.credit_days(code(raw_code), day1, day2).await.unwrap() else {
            panic!("expected credit history for {raw_code}");
        };
        assert_eq!(
            rows.iter().map(|r| r.day).collect::<Vec<_>>(),
            vec![day1, day2],
            "stock {raw_code} must have both day1 and day2 without a hole even after status.json deletion"
        );
    }
}

#[tokio::test]
async fn nightly_pass_persists_unsealed_floors_before_completion_and_emits_live_progress() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![day1, day2],
        fail_rules: vec![("ka10086".to_owned(), Some("005930".to_owned()))],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day1, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 1);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let mut retry = NightlyRetryState::default();
    let (_tx, mut shutdown) = watch::channel(false);

    let mut observed_floors: Vec<BTreeMap<DataKind, domain::KstDate>> = Vec::new();
    let mut observed_seals: Vec<BTreeMap<DataKind, domain::KstDate>> = Vec::new();
    let scope_d1 = NightlyScope { calendar: &calendar, universe: &universe, latest_closed_day: day1 };
    run_nightly_pass(&writer, &ctx, scope_d1, &mut retry, &mut shutdown, |progress| {
        observed_floors.push(progress.unsealed_floors.clone());
        observed_seals.push(progress.seals.clone());
    })
    .await
    .unwrap();

    assert!(
        observed_floors.first().is_some_and(|floors| floors.get(&DataKind::Credit) == Some(&day1)),
        "first mid-pass progress must already include persisted unsealed floor for day1: {observed_floors:?}"
    );
    assert!(
        observed_seals.last().is_some_and(|seals| seals.get(&DataKind::Daily) == Some(&day1)),
        "final progress must reflect newly committed seals: {observed_seals:?}"
    );
    assert_eq!(
        writer.reader().unsealed_floors().await.unwrap(),
        BTreeMap::from([(DataKind::Credit, day1)])
    );
}

#[tokio::test]
async fn v1_to_v2_migration_transfers_status_json_unsealed_floors_once_and_recovers_missing_day() {
    let day1 = d(2026, 11, 5);
    let day2 = d(2026, 11, 6);
    let spec = vec![("005930", false), ("035420", false)];
    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: vec![day1, day2],
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(day2, 21, 10, 0));
    let rig = TestRig::new(state, clock.clone(), 2);
    write_test_listing(&rig.data_dir, 20261106, &spec);

    {
        let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
        for kind in [DataKind::Daily, DataKind::Minute, DataKind::Investor, DataKind::Program, DataKind::ForeignHolding] {
            writer.advance_seal(kind, day2).await.unwrap();
        }
    }
    {
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&rig.db_path)
            .create_if_missing(false);
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect_with(options).await.unwrap();
        sqlx::query("DROP TABLE unsealed_floors").execute(&pool).await.unwrap();
        sqlx::query("UPDATE store_meta SET schema_version = 1").execute(&pool).await.unwrap();
        pool.close().await;
    }

    let mut legacy_floors = BTreeMap::new();
    legacy_floors.insert("credit".to_owned(), "20261105".to_owned());
    legacy_floors.insert("daily".to_owned(), "20261105".to_owned());
    let legacy_status = collector::history::status::HistoryStatus {
        version: collector::history::status::STATUS_FORMAT_VERSION,
        updated_at_unix: clock.now().unix(),
        phase: collector::history::status::HistoryPhase::WaitingWindow,
        seals: BTreeMap::from([("daily".to_owned(), "20261106".to_owned())]),
        unsealed_floors: legacy_floors,
        nightly: collector::history::status::NightlyStatus::default(),
        sector_daily: collector::history::status::SectorDailyStatus::default(),
        backfill: collector::history::status::BackfillStatus::default(),
        pending_adjustments: 0,
        dropped_rows: 0,
        requests_day: "20261106".to_owned(),
        requests_today: 0,
        last_error: None,
        universe_reason: None,
    };
    collector::history::status::write_status(&rig.state_dir, &legacy_status).unwrap();

    let (stop_tx, stop_rx) = watch::channel(false);
    let daemon = tokio::spawn(run_daemon(
        HistoryRuntime { config: rig.run_config(None), clock: clock.clone(), poll_interval: Duration::from_millis(15) },
        stop_rx,
    ));

    let reader = HistoryReader::open(&rig.db_path).await.unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let seals = reader.seals().await.unwrap();
        if seals.get(&DataKind::Credit) == Some(&day2) {
            break;
        }
        assert!(Instant::now() < deadline, "upgraded daemon did not seal credit through day2: {seals:?}");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    let _ = stop_tx.send(true);
    assert_eq!(daemon.await.unwrap(), ExitCode::SUCCESS);

    for raw_code in ["005930", "035420"] {
        let SeriesRead::History { rows, .. } = reader.credit_days(code(raw_code), day1, day2).await.unwrap() else {
            panic!("expected credit history for {raw_code}");
        };
        assert_eq!(
            rows.iter().map(|r| r.day).collect::<Vec<_>>(),
            vec![day1, day2],
            "v1->v2 upgrade must migrate status.json unsealed_floors and recover day1 before day2 for {raw_code}"
        );
    }
}
