#[allow(dead_code)]
#[path = "history/support.rs"]
mod support;

use std::collections::{BTreeSet, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use collector::history::answer::router as history_router;
use collector::history::backfill::{BackfillOutcome, BackfillScope, run_backfill_pass};
use collector::history::client::HistoryClient;
use collector::history::nightly::{NightlyOutcome, NightlyRetryState, NightlyScope, run_nightly_pass};
use collector::history::run::FetchContext;
use collector::history::schedule::observation_days_back;
use collector::history::status::{HistoryPhase, HistoryStatus, NightlyStatus, STATUS_FORMAT_VERSION, SectorDailyStatus, render_status_text};
use collector::history::sector_index_codes;
use domain::{Feed, IndexCode, KstDate};
use futures::future::BoxFuture;
use rest_pool::{PoolSettings, RestPool};
use serde_json::{Value, json};
use server::api::Market;
use server::clock::{Clock, kst};
use server::history::{DataKind, HistoryWriter, Series, SeriesRead};
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::kiwoom::wire::WON_PER_MILLION_U64;
use server::market_overview::sector_taxonomy::tracked_sector_codes;
use tokio::sync::watch;

use crate::support::{
    RecordedCall, d, load_test_calendar, make_lane, spawn_answer_router, to_universe_stocks, write_calendar_cache,
};

struct SectorSyntheticState {
    calls: Vec<RecordedCall>,
    trading_days: Vec<KstDate>,
    fail_codes: HashSet<String>,
    empty_codes: HashSet<String>,
    ka20006_page_size: Option<usize>,
    clock_jump_per_call: Option<(Clock, i64)>,
}

struct SectorSyntheticTransport {
    state: Mutex<SectorSyntheticState>,
}

impl SectorSyntheticTransport {
    fn new(state: SectorSyntheticState) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(state) })
    }

    fn calls(&self) -> Vec<RecordedCall> {
        self.state.lock().unwrap().calls.clone()
    }
}

fn synthetic_index_close_centi(inds_cd: &str, day: KstDate) -> u64 {
    let code_num: u64 = inds_cd.parse().unwrap_or(0);
    let day_num: u64 = (day.year() as u64 % 10) * 1000 + u64::from(day.month()) * 50 + u64::from(day.day());
    100_000 + code_num * 100 + day_num
}

impl Transport for SectorSyntheticTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = request.api_id.as_str().to_owned();
        let next_key = request.cont.as_ref().map(|c| c.as_str().to_owned());
        let req: Value = serde_json::from_str(request.body.expose()).unwrap_or(Value::Null);

        let response = {
            let mut st = self.state.lock().unwrap();
            st.calls.push(RecordedCall {
                api_id: api_id.clone(),
                body: req.clone(),
                next_key: next_key.clone(),
            });
            if let Some((ref clock, secs)) = st.clock_jump_per_call {
                clock.jump(secs);
            }

            let mut days = st.trading_days.clone();
            days.sort();
            days.reverse();

            match api_id.as_str() {
                "ka20006" => {
                    let inds_cd = req["inds_cd"].as_str().unwrap_or("001");
                    if st.fail_codes.contains(inds_cd) {
                        HttpResponse {
                            status: 200,
                            next_key: None,
                            body: json!({"return_code": 2, "return_msg": "[2000:업종 일봉 합성 실패]"}).to_string(),
                        }
                    } else if st.empty_codes.contains(inds_cd) {
                        HttpResponse {
                            status: 200,
                            next_key: None,
                            body: json!({"return_code": 0, "return_msg": "정상", "inds_dt_pole_qry": []}).to_string(),
                        }
                    } else {
                        let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
                        let filtered: Vec<KstDate> = days.into_iter().filter(|&day| base.is_none_or(|b| day <= b)).collect();
                        let (slice, next) = match st.ka20006_page_size {
                            Some(chunk) if chunk > 0 => {
                                let page = next_key.as_deref().and_then(|k| k.strip_prefix("p")).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
                                let start = (page - 1) * chunk;
                                let end = (start + chunk).min(filtered.len());
                                let slice = if start < filtered.len() { &filtered[start..end] } else { &[] };
                                let next = (end < filtered.len()).then(|| format!("p{}", page + 1));
                                (slice, next)
                            }
                            _ => (&filtered[..], None),
                        };
                        let rows: Vec<Value> = slice
                            .iter()
                            .map(|&day| {
                                let close = synthetic_index_close_centi(inds_cd, day);
                                json!({
                                    "dt": day.yyyymmdd(),
                                    "open_pric": (close - 50).to_string(),
                                    "high_pric": (close + 100).to_string(),
                                    "low_pric": (close - 100).to_string(),
                                    "cur_prc": close.to_string(),
                                    "trde_qty": "4000",
                                    "trde_prica": "250"
                                })
                            })
                            .collect();
                        HttpResponse {
                            status: 200,
                            next_key: next,
                            body: json!({"return_code": 0, "return_msg": "정상", "inds_dt_pole_qry": rows}).to_string(),
                        }
                    }
                }
                "ka20005" => {
                    let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
                    let filtered: Vec<KstDate> = days.into_iter().filter(|&day| base.is_none_or(|b| day <= b)).collect();
                    let rows: Vec<Value> = filtered
                        .iter()
                        .map(|&day| json!({"cntr_tm": format!("{}090100", day.yyyymmdd()), "open_pric": "250000", "high_pric": "250500", "low_pric": "249500", "cur_prc": "250200", "trde_qty": "200", "trde_prica": ""}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "inds_min_pole_qry": rows}).to_string(),
                    }
                }
                "ka10081" => {
                    let rows: Vec<Value> = days
                        .iter()
                        .map(|&day| json!({"dt": day.yyyymmdd(), "open_pric": "70000", "high_pric": "71000", "low_pric": "69500", "cur_prc": "70500", "trde_qty": "1000", "trde_prica": "15"}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_dt_pole_chart_qry": rows}).to_string(),
                    }
                }
                "ka10080" => {
                    let rows: Vec<Value> = days
                        .iter()
                        .map(|&day| json!({"cntr_tm": format!("{}153000", day.yyyymmdd()), "open_pric": "70500", "high_pric": "70600", "low_pric": "70400", "cur_prc": "70500", "trde_qty": "100", "trde_prica": "2"}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": rows}).to_string(),
                    }
                }
                "ka10066" => {
                    let mrkt = req["mrkt_tp"].as_str().unwrap_or("001");
                    let rows: Vec<Value> = if mrkt == "001" {
                        vec![json!({"stk_cd": "005930", "ind_invsr": "10", "frgnr_invsr": "20", "orgn": "30"})]
                    } else {
                        Vec::new()
                    };
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "opaf_invsr_trde": rows}).to_string(),
                    }
                }
                "ka10060" => {
                    let rows: Vec<Value> = days
                        .iter()
                        .map(|&day| json!({"dt": day.yyyymmdd(), "ind_invsr": "11", "frgnr_invsr": "22", "orgn": "33"}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_invsr_orgn_chart": rows}).to_string(),
                    }
                }
                "ka90004" => {
                    let dt = req["dt"].as_str().and_then(KstDate::parse_yyyymmdd);
                    let has_day = dt.is_some_and(|day| st.trading_days.contains(&day));
                    let mrkt = req["mrkt_tp"].as_str().unwrap_or("P00101");
                    let rows: Vec<Value> = if has_day && mrkt == "P00101" {
                        vec![json!({"stk_cd": "005930", "buy_cntr_qty": "100", "buy_cntr_amt": "5", "sel_cntr_qty": "80", "sel_cntr_amt": "4"})]
                    } else {
                        Vec::new()
                    };
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_prm_trde_prst": rows}).to_string(),
                    }
                }
                "ka10008" => {
                    let rows: Vec<Value> = days
                        .iter()
                        .map(|&day| json!({"dt": day.yyyymmdd(), "poss_stkcnt": "5000", "wght": "45.93"}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": rows}).to_string(),
                    }
                }
                "ka10086" => {
                    let rows: Vec<Value> = days
                        .iter()
                        .map(|&day| json!({"date": day.yyyymmdd(), "crd_remn_rt": "1.25"}))
                        .collect();
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 0, "return_msg": "정상", "daly_stkpc": rows}).to_string(),
                    }
                }
                other => panic!("unexpected api_id: {other}"),
            }
        };

        Box::pin(async move { Ok(response) })
    }
}

struct SectorRig {
    _root: tempfile::TempDir,
    db_path: PathBuf,
    data_dir: PathBuf,
    shared_dir: PathBuf,
    socket: PathBuf,
    transport: Arc<SectorSyntheticTransport>,
    server_task: tokio::task::JoinHandle<()>,
}

impl SectorRig {
    fn new(state: SectorSyntheticState, clock: Clock, lanes_count: usize) -> Self {
        let root = tempfile::Builder::new().prefix("vhsd").tempdir_in("/tmp").unwrap();
        let data_dir = root.path().join("data");
        let shared_dir = data_dir.join("shared");
        let db_path = shared_dir.join("history").join("history.db");
        let socket = root.path().join("query.sock");
        std::fs::create_dir_all(&shared_dir).unwrap();
        write_calendar_cache(&data_dir, &[]);

        let lanes = (1..=lanes_count)
            .map(|i| make_lane(root.path(), &format!("collect-{i:02}")))
            .collect();
        let transport = SectorSyntheticTransport::new(state);
        let settings = PoolSettings {
            total_per_second: None,
            max_in_flight_per_lane: 8,
            shared_percent: 100,
        };
        let pool = Arc::new(RestPool::new(lanes, transport.clone(), clock, settings));
        pool.refresh_tokens();
        let server_task = spawn_answer_router(history_router(pool), &socket);

        Self {
            _root: root,
            db_path,
            data_dir,
            shared_dir,
            socket,
            transport,
            server_task,
        }
    }
}

impl Drop for SectorRig {
    fn drop(&mut self) {
        self.server_task.abort();
    }
}

#[tokio::test]
async fn nightly_fills_all_44_tracked_sectors_with_exact_values_and_counts_47_ka20006_calls() {
    let target_day = d(2026, 11, 6);
    let start = kst(target_day, 21, 0, 0);
    let clock = Clock::frozen(start);
    let rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: vec![target_day],
            fail_codes: HashSet::new(),
            empty_codes: HashSet::new(),
            ka20006_page_size: None,
            clock_jump_per_call: Some((clock.clone(), 1)),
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
        assert_eq!(rows[0].traded_won, Some(250 * WON_PER_MILLION_U64));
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
    let rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: vec![day1, day2],
            fail_codes: HashSet::from(["013".to_owned()]),
            empty_codes: HashSet::new(),
            ka20006_page_size: None,
            clock_jump_per_call: None,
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

    rig.transport.state.lock().unwrap().fail_codes.clear();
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
    let setup_rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: Vec::new(),
            fail_codes: HashSet::new(),
            empty_codes: HashSet::new(),
            ka20006_page_size: None,
            clock_jump_per_call: None,
        },
        clock.clone(),
        1,
    );
    let cal = load_test_calendar(&setup_rig.data_dir).await;
    let days_25: Vec<KstDate> = (1..=25).rev().map(|n| observation_days_back(&cal, latest, n)).collect();
    drop(setup_rig);

    let rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: days_25.clone(),
            fail_codes: HashSet::new(),
            empty_codes: HashSet::from(["013".to_owned()]),
            ka20006_page_size: None,
            clock_jump_per_call: None,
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

    rig.transport.state.lock().unwrap().empty_codes.clear();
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
    let rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: vec![day1, day2],
            fail_codes: HashSet::new(),
            empty_codes: HashSet::new(),
            ka20006_page_size: None,
            clock_jump_per_call: None,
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
    let setup_rig = SectorRig::new(
        SectorSyntheticState {
            calls: Vec::new(),
            trading_days: Vec::new(),
            fail_codes: HashSet::new(),
            empty_codes: HashSet::new(),
            ka20006_page_size: None,
            clock_jump_per_call: None,
        },
        clock.clone(),
        1,
    );
    let cal = load_test_calendar(&setup_rig.data_dir).await;
    let days_70: Vec<KstDate> = (1..=70).rev().map(|n| observation_days_back(&cal, latest, n)).collect();
    drop(setup_rig);

    {
        let rig = SectorRig::new(
            SectorSyntheticState {
                calls: Vec::new(),
                trading_days: days_70.clone(),
                fail_codes: HashSet::new(),
                empty_codes: HashSet::new(),
                ka20006_page_size: Some(60),
                clock_jump_per_call: None,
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
        let rig = SectorRig::new(
            SectorSyntheticState {
                calls: Vec::new(),
                trading_days: days_70[35..].to_vec(),
                fail_codes: HashSet::new(),
                empty_codes: HashSet::new(),
                ka20006_page_size: Some(10),
                clock_jump_per_call: None,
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
