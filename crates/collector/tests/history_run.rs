use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Json};
use axum::routing::post;
use axum::{Router, extract::State};
use collector::calendar::{CALENDAR_DIR, CachedHolidays, CachedHolidaysOnly, Calendar, Day, Holiday, cache_path};
use collector::history::adjust::{
    MorningCheckOutcome, detect_daily_mismatch, process_pending_adjustments, record_detected_adjustment, run_morning_check,
};
use collector::history::answer::router as history_router;
use collector::history::backfill::{BackfillOutcome, BackfillScope, import_screener_copy, run_backfill_pass};
use collector::history::client::HistoryClient;
use collector::history::config::RunConfig;
use collector::history::nightly::{NightlyOutcome, NightlyRetryState, run_nightly_pass};
use collector::history::run::{FetchContext, HistoryRuntime, UniverseStock, run_daemon};
use collector::history::status::{HistoryPhase, read_status, render_status_text};
use collector::history::wire::{ERROR_KIND_DAILY_LIMIT, ERROR_KIND_HEADER, FETCH_PATH};
use collector::turnover::{FORMAT_VERSION as TURNOVER_VERSION, TurnoverFile, turnover_path};
use collector::universe::{LISTING_FORMAT_VERSION, ListedStock, ListingFile, write_listing};
use domain::{Feed, IndexCode, KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use futures::future::BoxFuture;
use rest_pool::{LaneSpec, PoolSettings, RestPool};
use serde_json::{Value, json};
use server::api::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure};
use server::clock::{Clock, kst};
use server::config::Secret;
use server::history::{
    AdjustmentState, BasisPoints, CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryReader, HistoryWriter, MinuteBar,
    MinuteDay, MinuteOfDay, ProgramDay, Series, SeriesRead,
};
use server::instance::InstanceLock;
use server::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::kiwoom::wire::{MillionWon, WON_PER_MILLION_U64};
use server::screener::store::{DayBar, Store, Write as ScreenerWrite};
use server::shared_data::{DataKind as SharedDataKind, Header, SnapshotBody, SnapshotRow, write_snapshot};
use tokio::net::UnixListener;
use tokio::sync::watch;

fn d(y: i32, m: u8, day: u8) -> KstDate {
    KstDate::new(y, m, day).unwrap()
}

fn code(raw: &str) -> StockCode {
    StockCode::parse(raw).unwrap()
}

fn make_lane(root: &Path, name: &str) -> LaneSpec {
    let token_path = root.join("lanes").join(name).join("token.json");
    let credential = credential_id(&format!("FAKE-APPKEY-{name}"));
    let lock = InstanceLock::acquire(&token_path.with_file_name("collector.lock")).unwrap();
    let saved = Saved {
        credential: Some(credential.clone()),
        token: Some(SavedToken {
            value: format!("FAKE-TOKEN-{name}"),
            expires_dt: "20991231000000".to_owned(),
            issued_at: 1_796_000_000,
        }),
        last_request_at: 1_796_000_000,
        ..Saved::default()
    };
    TokenFile::new(token_path.clone(), &lock).save(&saved).unwrap();
    LaneSpec { name: name.to_owned(), token_path, credential }
}

fn write_calendar_cache(data_dir: &Path, holidays: &[(u32, &str)]) {
    let cal_dir = data_dir.join(CALENDAR_DIR);
    std::fs::create_dir_all(&cal_dir).unwrap();
    let entries: Vec<Holiday> = holidays
        .iter()
        .map(|(yyyymmdd, name)| Holiday {
            date: Day::from_yyyymmdd(*yyyymmdd).unwrap(),
            name: (*name).to_owned(),
        })
        .collect();
    let now_ms = Day::from_ymd(2026, 11, 10).unwrap().unix_ms_at_kst(10, 0);
    for year in [2025_u16, 2026_u16] {
        let year_entries: Vec<Holiday> = entries.iter().filter(|h| h.date.year() == year).cloned().collect();
        let cached = CachedHolidays {
            version: 1,
            year,
            fetched_at_unix_ms: now_ms,
            holidays: year_entries,
        };
        std::fs::write(cache_path(&cal_dir, year), serde_json::to_vec(&cached).unwrap()).unwrap();
    }
}

async fn load_test_calendar(data_dir: &Path) -> Calendar {
    let now_ms = Day::from_ymd(2026, 11, 10).unwrap().unix_ms_at_kst(10, 0);
    Calendar::load(data_dir, &CachedHolidaysOnly, &Secret::new(String::new()), now_ms).await
}

fn write_test_listing(data_dir: &Path, date: u32, stocks: &[(&str, bool)]) {
    let file = ListingFile {
        format_version: LISTING_FORMAT_VERSION,
        date,
        fetched_at: "2026-11-06T08:00:00+09:00".to_owned(),
        stocks: stocks
            .iter()
            .map(|&(code_str, nxt_enabled)| ListedStock {
                code: code_str.to_owned(),
                nxt_enabled,
                exchange_traded: false,
            })
            .collect(),
    };
    write_listing(data_dir, &file).unwrap();
}

fn write_test_turnover(data_dir: &Path, date: u32, rows: &[(&str, u64)]) {
    let path = turnover_path(data_dir, date);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut traded_million_won = BTreeMap::new();
    for &(code_str, amount) in rows {
        traded_million_won.insert(code_str.to_owned(), amount);
    }
    let file = TurnoverFile {
        format_version: TURNOVER_VERSION,
        date,
        fetched_at: "2026-11-06T16:00:00+09:00".to_owned(),
        traded_million_won,
    };
    std::fs::write(path, serde_json::to_vec(&file).unwrap()).unwrap();
}

fn write_test_snapshot(shared_dir: &Path, day: KstDate, rows: Vec<SnapshotRow>) {
    let header = Header::new(SharedDataKind::SnapshotKrx, day, 1_794_000_000, 1_794_000_000, Vec::new());
    let body = SnapshotBody {
        closing: false,
        requested: rows.len() as u32,
        missing: 0,
        stocks: rows,
        indices: Vec::new(),
    };
    write_snapshot(shared_dir, header, body).unwrap();
}

fn spawn_answer_router(app: Router, socket: &Path) -> tokio::task::JoinHandle<()> {
    let listener = UnixListener::bind(socket).unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    })
}

#[derive(Debug, Clone)]
struct RecordedCall {
    api_id: String,
    body: Value,
    next_key: Option<String>,
}

struct SyntheticState {
    calls: Vec<RecordedCall>,
    stock_codes: Vec<String>,
    halted_codes: HashSet<String>,
    trading_days: Vec<KstDate>,
    fail_rules: Vec<(String, Option<String>)>,
    split_stocks: HashMap<String, (u64, u64)>,
    inject_bad_rows: bool,
    index_minute_sentinel_on_page2: bool,
    multi_page_backfill: bool,
    delay: Duration,
    stop_after_calls: Option<(usize, watch::Sender<bool>)>,
}

impl Default for SyntheticState {
    fn default() -> Self {
        Self {
            calls: Vec::new(),
            stock_codes: Vec::new(),
            halted_codes: HashSet::new(),
            trading_days: Vec::new(),
            fail_rules: Vec::new(),
            split_stocks: HashMap::new(),
            inject_bad_rows: false,
            index_minute_sentinel_on_page2: false,
            multi_page_backfill: false,
            delay: Duration::ZERO,
            stop_after_calls: None,
        }
    }
}

struct SyntheticTransport {
    state: Mutex<SyntheticState>,
}

impl SyntheticTransport {
    fn new(state: SyntheticState) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(state) })
    }

    fn calls(&self) -> Vec<RecordedCall> {
        self.state.lock().unwrap().calls.clone()
    }

    fn call_count(&self) -> usize {
        self.state.lock().unwrap().calls.len()
    }
}

fn strip_venue_suffix(raw: &str) -> &str {
    raw.strip_suffix("_AL").or_else(|| raw.strip_suffix("_NX")).unwrap_or(raw)
}

fn base_price_won(raw_code: &str, day: KstDate, split: Option<(u64, u64)>) -> u64 {
    let base: u64 = match strip_venue_suffix(raw_code) {
        "005930" => 70_000,
        "000660" => 200_000,
        "035420" => 180_000,
        "051910" => 300_000,
        "068270" => 160_000,
        _ => 10_000,
    };
    let offset = (day.day() as u64) * 100;
    let raw = base + offset;
    match split {
        Some((num, den)) => (raw * num) / den,
        None => raw,
    }
}

impl Transport for SyntheticTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = request.api_id.as_str().to_owned();
        let next_key = request.cont.as_ref().map(|c| c.as_str().to_owned());
        let body_json: Value = serde_json::from_str(request.body.expose()).unwrap_or(Value::Null);

        let (delay, response) = {
            let mut st = self.state.lock().unwrap();
            st.calls.push(RecordedCall {
                api_id: api_id.clone(),
                body: body_json.clone(),
                next_key: next_key.clone(),
            });
            let count = st.calls.len();
            if let Some((limit, ref tx)) = st.stop_after_calls
                && count >= limit
            {
                let _ = tx.send(true);
            }

            let target_code = body_json
                .get("stk_cd")
                .or_else(|| body_json.get("inds_cd"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let should_fail = st.fail_rules.iter().any(|(fail_api, fail_code)| {
                fail_api == &api_id && fail_code.as_deref().is_none_or(|c| c == target_code || c == strip_venue_suffix(target_code))
            });
            if should_fail {
                (
                    st.delay,
                    HttpResponse {
                        status: 200,
                        next_key: None,
                        body: json!({"return_code": 2, "return_msg": "[2000:합성 오류]"}).to_string(),
                    },
                )
            } else {
                let resp = build_synthetic_response(&st, &api_id, &body_json, next_key.as_deref());
                (st.delay, resp)
            }
        };

        Box::pin(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            Ok(response)
        })
    }
}

fn build_synthetic_response(st: &SyntheticState, api_id: &str, req: &Value, next_key: Option<&str>) -> HttpResponse {
    let mut days = st.trading_days.clone();
    days.sort();
    days.reverse();

    match api_id {
        "ka10081" => {
            let stk_cd = req["stk_cd"].as_str().unwrap_or("005930");
            let plain = strip_venue_suffix(stk_cd);
            let split = st.split_stocks.get(plain).copied();
            if st.halted_codes.contains(plain) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "stk_dt_pole_chart_qry": []}).to_string(),
                };
            }
            let page = next_key.and_then(|k| k.strip_prefix("p")).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
            let (slice, next) = if st.multi_page_backfill && days.len() > 2 {
                let chunk = 2;
                let start = (page - 1) * chunk;
                let end = (start + chunk).min(days.len());
                let slice = if start < days.len() { &days[start..end] } else { &[] };
                let next = (end < days.len()).then(|| format!("p{}", page + 1));
                (slice, next)
            } else {
                (&days[..], None)
            };
            let mut rows: Vec<Value> = slice
                .iter()
                .map(|&day| {
                    let close = base_price_won(stk_cd, day, split);
                    let open = close - 200;
                    let high = close + 300;
                    let low = close - 400;
                    json!({
                        "dt": day.yyyymmdd(),
                        "open_pric": open.to_string(),
                        "high_pric": high.to_string(),
                        "low_pric": low.to_string(),
                        "cur_prc": close.to_string(),
                        "trde_qty": "1000",
                        "trde_prica": "15"
                    })
                })
                .collect();
            if st.inject_bad_rows && page == 1 && plain == "005930" {
                rows.push(json!({
                    "dt": "20261103",
                    "open_pric": "0",
                    "high_pric": "1000",
                    "low_pric": "900",
                    "cur_prc": "950",
                    "trde_qty": "10",
                    "trde_prica": "1"
                }));
                rows.push(json!({
                    "dt": "20261102",
                    "open_pric": "1000",
                    "high_pric": "900",
                    "low_pric": "1100",
                    "cur_prc": "950",
                    "trde_qty": "10",
                    "trde_prica": "1"
                }));
            }
            HttpResponse {
                status: 200,
                next_key: next,
                body: json!({"return_code": 0, "return_msg": "정상", "stk_dt_pole_chart_qry": rows}).to_string(),
            }
        }
        "ka10080" => {
            let stk_cd = req["stk_cd"].as_str().unwrap_or("005930");
            let plain = strip_venue_suffix(stk_cd);
            let split = st.split_stocks.get(plain).copied();
            if st.halted_codes.contains(plain) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": []}).to_string(),
                };
            }
            let page = next_key.and_then(|k| k.strip_prefix("p")).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
            let (slice, next) = if st.multi_page_backfill && days.len() > 2 {
                let chunk = 2;
                let start = (page - 1) * chunk;
                let end = (start + chunk).min(days.len());
                let slice = if start < days.len() { &days[start..end] } else { &[] };
                let next = (end < days.len()).then(|| format!("p{}", page + 1));
                (slice, next)
            } else {
                (&days[..], None)
            };
            let mut rows = Vec::new();
            for &day in slice {
                let close = base_price_won(stk_cd, day, split);
                for (hhmmss, delta) in [("153000", 0u64), ("090100", 100u64)] {
                    let p = close - delta;
                    rows.push(json!({
                        "cntr_tm": format!("{}{hhmmss}", day.yyyymmdd()),
                        "open_pric": p.to_string(),
                        "high_pric": (p + 50).to_string(),
                        "low_pric": (p - 50).to_string(),
                        "cur_prc": p.to_string(),
                        "trde_qty": "100",
                        "trde_prica": "2"
                    }));
                }
            }
            HttpResponse {
                status: 200,
                next_key: next,
                body: json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": rows}).to_string(),
            }
        }
        "ka20006" => {
            let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            let filtered: Vec<KstDate> = days.into_iter().filter(|&d| base.is_none_or(|b| d <= b)).collect();
            let rows: Vec<Value> = filtered
                .iter()
                .map(|&day| {
                    let level = 250_000 + u64::from(day.day()) * 100;
                    json!({
                        "dt": day.yyyymmdd(),
                        "open_pric": level.to_string(),
                        "high_pric": (level + 500).to_string(),
                        "low_pric": (level - 500).to_string(),
                        "cur_prc": (level + 200).to_string(),
                        "trde_qty": "5000",
                        "trde_prica": "300"
                    })
                })
                .collect();
            HttpResponse {
                status: 200,
                next_key: None,
                body: json!({"return_code": 0, "return_msg": "정상", "inds_dt_pole_qry": rows}).to_string(),
            }
        }
        "ka20005" => {
            if st.index_minute_sentinel_on_page2 && next_key == Some("p2") {
                return HttpResponse {
                    status: 200,
                    next_key: Some("p3".to_owned()),
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상",
                        "inds_min_pole_qry": [{
                            "cntr_tm": "",
                            "open_pric": "",
                            "high_pric": "",
                            "low_pric": "",
                            "cur_prc": "",
                            "trde_qty": "",
                            "trde_prica": ""
                        }]
                    })
                    .to_string(),
                };
            }
            let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            let filtered: Vec<KstDate> = days.into_iter().filter(|&d| base.is_none_or(|b| d <= b)).collect();
            let rows: Vec<Value> = filtered
                .iter()
                .map(|&day| {
                    json!({
                        "cntr_tm": format!("{}090100", day.yyyymmdd()),
                        "open_pric": "250000",
                        "high_pric": "250500",
                        "low_pric": "249500",
                        "cur_prc": "250200",
                        "trde_qty": "200",
                        "trde_prica": ""
                    })
                })
                .collect();
            let next = st.index_minute_sentinel_on_page2.then(|| "p2".to_owned());
            HttpResponse {
                status: 200,
                next_key: next,
                body: json!({"return_code": 0, "return_msg": "정상", "inds_min_pole_qry": rows}).to_string(),
            }
        }
        "ka10066" => {
            let stex = req["stex_tp"].as_str().unwrap_or("1");
            let suffix = if stex == "3" { "_AL" } else { "" };
            let mrkt = req["mrkt_tp"].as_str().unwrap_or("001");
            let rows: Vec<Value> = if mrkt == "001" {
                st.stock_codes
                    .iter()
                    .filter(|c| !st.halted_codes.contains(c.as_str()))
                    .map(|c| {
                        json!({
                            "stk_cd": format!("{c}{suffix}"),
                            "ind_invsr": "10",
                            "frgnr_invsr": "20",
                            "orgn": "30"
                        })
                    })
                    .collect()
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
            let stk_cd = req["stk_cd"].as_str().unwrap_or("005930");
            let plain = strip_venue_suffix(stk_cd);
            let dt = req["dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            if st.halted_codes.contains(plain) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "stk_invsr_orgn_chart": []}).to_string(),
                };
            }
            let rows: Vec<Value> = days
                .iter()
                .filter(|&&d| dt.is_none_or(|bound| d <= bound))
                .map(|&day| {
                    json!({
                        "dt": day.yyyymmdd(),
                        "ind_invsr": "11",
                        "frgnr_invsr": "22",
                        "orgn": "33"
                    })
                })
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
            let stex = req["stex_tp"].as_str().unwrap_or("1");
            let suffix = if stex == "3" { "_AL" } else { "" };
            let mrkt = req["mrkt_tp"].as_str().unwrap_or("P00101");
            let rows: Vec<Value> = if has_day && mrkt == "P00101" {
                st.stock_codes
                    .iter()
                    .filter(|c| !st.halted_codes.contains(c.as_str()))
                    .map(|c| {
                        json!({
                            "stk_cd": format!("{c}{suffix}"),
                            "buy_cntr_qty": "100",
                            "buy_cntr_amt": "5",
                            "sel_cntr_qty": "80",
                            "sel_cntr_amt": "4"
                        })
                    })
                    .collect()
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
            let stk_cd = req["stk_cd"].as_str().unwrap_or("005930");
            if st.halted_codes.contains(stk_cd) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": []}).to_string(),
                };
            }
            let rows: Vec<Value> = days
                .iter()
                .map(|&day| {
                    json!({
                        "dt": day.yyyymmdd(),
                        "poss_stkcnt": "5000",
                        "wght": "45.93"
                    })
                })
                .collect();
            HttpResponse {
                status: 200,
                next_key: None,
                body: json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": rows}).to_string(),
            }
        }
        "ka10086" => {
            let stk_cd = req["stk_cd"].as_str().unwrap_or("005930");
            let qry_dt = req["qry_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            if st.halted_codes.contains(stk_cd) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "daly_stkpc": []}).to_string(),
                };
            }
            let mut rows: Vec<Value> = days
                .iter()
                .filter(|&&d| qry_dt.is_none_or(|bound| d <= bound))
                .map(|&day| {
                    json!({
                        "date": day.yyyymmdd(),
                        "crd_remn_rt": "1.25"
                    })
                })
                .collect();
            if st.inject_bad_rows && stk_cd == "005930" {
                rows.push(json!({"date": "bad-date", "crd_remn_rt": "1.25"}));
            }
            HttpResponse {
                status: 200,
                next_key: None,
                body: json!({"return_code": 0, "return_msg": "정상", "daly_stkpc": rows}).to_string(),
            }
        }
        other => panic!("unexpected api_id: {other}"),
    }
}

struct TestRig {
    _root: tempfile::TempDir,
    db_path: PathBuf,
    data_dir: PathBuf,
    shared_dir: PathBuf,
    state_dir: PathBuf,
    socket: PathBuf,
    transport: Arc<SyntheticTransport>,
    server_task: tokio::task::JoinHandle<()>,
}

impl TestRig {
    fn new(state: SyntheticState, clock: Clock, lane_count: usize) -> Self {
        let root = tempfile::Builder::new().prefix("vh").tempdir_in("/tmp").unwrap();
        let data_dir = root.path().join("data");
        let shared_dir = data_dir.join("shared");
        let state_dir = root.path().join("state");
        let db_path = shared_dir.join("history").join("history.db");
        let socket = root.path().join("query.sock");
        std::fs::create_dir_all(&shared_dir).unwrap();
        std::fs::create_dir_all(&state_dir).unwrap();
        write_calendar_cache(&data_dir, &[(20261111, "임시공휴일")]);

        let lanes: Vec<LaneSpec> = (1..=lane_count)
            .map(|i| make_lane(root.path(), &format!("collect-{i:02}")))
            .collect();
        let transport = SyntheticTransport::new(state);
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
            state_dir,
            socket,
            transport,
            server_task,
        }
    }

    fn run_config(&self, screener_copy: Option<PathBuf>) -> RunConfig {
        RunConfig {
            db_path: self.db_path.clone(),
            data_dir: self.data_dir.clone(),
            shared_dir: self.shared_dir.clone(),
            state_dir: self.state_dir.clone(),
            query_socket: self.socket.clone(),
            screener_copy,
            max_in_flight: 12,
        }
    }
}

impl Drop for TestRig {
    fn drop(&mut self) {
        self.server_task.abort();
    }
}

fn default_universe_spec() -> Vec<(&'static str, bool)> {
    vec![
        ("000001", false),
        ("000660", true),
        ("005930", true),
        ("035420", false),
        ("051910", false),
        ("068270", false),
    ]
}

fn to_universe_stocks(spec: &[(&str, bool)]) -> Vec<UniverseStock> {
    spec.iter()
        .map(|&(c, nxt_enabled)| UniverseStock { code: code(c), nxt_enabled })
        .collect()
}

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

    let outcome = run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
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

    let SeriesRead::History { rows: inv_krx, .. } = reader
        .investor_days(code("005930"), Venue::Krx, target_day, target_day)
        .await
        .unwrap()
    else {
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

    let SeriesRead::History { rows: prog_krx, .. } = reader
        .program_days(code("005930"), Venue::Krx, target_day, target_day)
        .await
        .unwrap()
    else {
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
        vec![ForeignHoldingDay {
            day: target_day,
            shares: 5_000,
            weight: BasisPoints::new(4_593).unwrap(),
        }]
    );

    let SeriesRead::History { rows: credit, .. } = reader.credit_days(code("005930"), target_day, target_day).await.unwrap() else {
        panic!("expected credit history");
    };
    assert_eq!(
        credit,
        vec![CreditDay {
            day: target_day,
            balance_rate: BasisPoints::new(125).unwrap(),
        }]
    );

    let n = universe.len() as u64;
    let n_nxt = universe.iter().filter(|s| s.nxt_enabled).count() as u64;
    let market_pages = 16u64 + 4u64;
    let expected_requests = 4 * n + 4 * n_nxt + 6 + market_pages;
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

        run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
            .await
            .unwrap();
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

        run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
            .await
            .unwrap();
        let seals = writer.reader().seals().await.unwrap();
        assert_eq!(seals.get(&DataKind::Daily), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Investor), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Program), Some(&target_day));
        assert_eq!(seals.get(&DataKind::ForeignHolding), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Credit), Some(&target_day));
        assert_eq!(seals.get(&DataKind::Minute), None);

        let before_backoff = rig.transport.call_count();
        clock.jump(15);
        run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
            .await
            .unwrap();
        assert_eq!(rig.transport.call_count(), before_backoff);

        rig.transport.state.lock().unwrap().fail_rules.clear();
        clock.jump(20);
        run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
            .await
            .unwrap();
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

    run_nightly_pass(&writer, &ctx, &calendar, &universe, day3, &mut retry, &mut shutdown)
        .await
        .unwrap();

    let calls = rig.transport.calls();
    let first_day2_program = calls
        .iter()
        .position(|c| c.api_id == "ka90004" && c.body["dt"] == "20261105")
        .expect("day2 program scan");
    let first_day3_program = calls
        .iter()
        .position(|c| c.api_id == "ka90004" && c.body["dt"] == "20261106")
        .expect("day3 program scan");
    assert!(first_day2_program < first_day3_program);

    let first_day2_investor = calls
        .iter()
        .position(|c| c.api_id == "ka10060" && c.body["dt"] == "20261105")
        .expect("day2 ka10060 investor");
    let first_day3_investor = calls
        .iter()
        .position(|c| c.api_id == "ka10066")
        .expect("day3 ka10066 investor");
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

    run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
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
    run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
    assert_eq!(rig.transport.call_count(), count_after_first);

    let second_db = rig.db_path.with_file_name("second.db");
    let writer2 = HistoryWriter::open(&second_db).await.unwrap();
    run_nightly_pass(&writer2, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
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

    let deadline = Instant::now() + Duration::from_secs(5);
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
                        DayBar {
                            day,
                            ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1000)).unwrap(),
                            traded: MillionWon(20),
                        }
                    })
                    .collect();
                ScreenerWrite::Replace { code: stock.code, bars }
            })
            .collect();
        screener.write(&writes).unwrap();
    }

    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    for kind in DataKind::ALL {
        writer.advance_seal(kind, latest).await.unwrap();
    }
    let mut progress = writer.reader().fill_progress_all().await.unwrap();
    let imported = import_screener_copy(&writer, &screener_path, &universe, &mut progress).await.unwrap();
    assert_eq!(imported, 3);

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 1);
    let scope = BackfillScope {
        calendar: &calendar,
        data_dir: &rig.data_dir,
        shared_dir: &rig.shared_dir,
        universe: &universe,
        latest_closed_day: latest,
    };
    let partial = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx, |_| {})
        .await
        .unwrap();
    assert!(matches!(partial, BackfillOutcome::Shutdown(_)));
    let mid_progress = writer.reader().fill_progress_all().await.unwrap();
    assert!(mid_progress.contains_key(&Series::Minute(Feed::Stock(code("005930"), Venue::Krx))));

    let mid_call_count = rig.transport.call_count();
    rig.transport.state.lock().unwrap().stop_after_calls = None;
    let (_tx2, mut stop_rx2) = watch::channel(false);
    let completed = run_backfill_pass(&writer, &ctx, scope, &mut stop_rx2, |_| {})
        .await
        .unwrap();
    let BackfillOutcome::Complete(bf_status) = completed else {
        panic!("expected Complete, got {completed:?}");
    };
    assert_eq!(bf_status.completed_series, bf_status.total_series);

    let calls = rig.transport.calls();
    assert!(
        !calls.iter().any(|c| c.api_id == "ka10081"),
        "screener copy must avoid KRX ka10081 backfill calls"
    );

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
    let samsung_min_bound = final_progress
        .get(&Series::Minute(Feed::Stock(code("005930"), Venue::Krx)))
        .unwrap();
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
        for kind in DataKind::ALL {
            w.advance_seal(kind, latest).await.unwrap();
        }
    }
    let limit_hits = Arc::new(AtomicUsize::new(0));
    let limit_app = Router::new()
        .route(
            FETCH_PATH,
            post(|State(hits): State<Arc<AtomicUsize>>| async move {
                hits.fetch_add(1, Ordering::SeqCst);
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
                resp.headers_mut().insert(
                    HeaderName::from_static(ERROR_KIND_HEADER),
                    HeaderValue::from_static(ERROR_KIND_DAILY_LIMIT),
                );
                resp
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
    let rebuilt_count = process_pending_adjustments(&writer, &ctx, &calendar, &nxt_map, day3, &mut shutdown)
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
    assert_eq!(
        process_pending_adjustments(&writer, &ctx, &calendar, &nxt_map, day3, &mut shutdown)
            .await
            .unwrap(),
        0
    );
    let after_recheck = writer.reader().stored_minute_day(feed, pre_250).await.unwrap().unwrap();
    assert_eq!(after_recheck.bars()[0].ohlcv().close().centi(), 35_000 * 100);
    assert_eq!(after_recheck.bars()[0].ohlcv().volume().0, 200);
}

#[tokio::test]
async fn boundary_drops_bad_rows_without_failing_stock() {
    let target_day = d(2026, 11, 6);
    let spec = vec![("005930", false)];
    let universe = to_universe_stocks(&spec);
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![target_day],
        inject_bad_rows: true,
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

    let outcome = run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));
    let seals = writer.reader().seals().await.unwrap();
    assert_eq!(seals.len(), 6);
    assert!(ctx.dropped_rows() >= 3, "expected at least 3 dropped rows, got {}", ctx.dropped_rows());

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
        writer
            .put_minute_days_and_extend(feed, &[mday], FillBound { filled_from: prev_day, earliest: None })
            .await
            .unwrap();
        writer
            .put_daily_bars_and_extend(
                feed,
                &[DailyBar { day: prev_day, ohlcv, traded_won: None }],
                FillBound { filled_from: prev_day, earliest: None },
            )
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

    let clean = run_morning_check(&writer, &ctx, &calendar, &rig.shared_dir, &nxt_map, today, &mut shutdown)
        .await
        .unwrap();
    assert_eq!(
        clean,
        MorningCheckOutcome::Checked {
            candidates: 0,
            rebuilt: 0,
            daily_limit_reached: false,
        }
    );
    assert_eq!(rig.transport.call_count(), 0);

    write_test_snapshot(&rig.shared_dir, today, vec![mk_row("005930", s1_prev), mk_row("000660", s2_prev / 2)]);
    let mismatch = run_morning_check(&writer, &ctx, &calendar, &rig.shared_dir, &nxt_map, today, &mut shutdown)
        .await
        .unwrap();
    assert_eq!(
        mismatch,
        MorningCheckOutcome::Checked {
            candidates: 1,
            rebuilt: 1,
            daily_limit_reached: false,
        }
    );
    let calls = rig.transport.calls();
    assert!(!calls.is_empty());
    assert!(calls.iter().all(|c| c.body["stk_cd"] == "000660"));
    assert!(writer.reader().pending_adjustments().await.unwrap().is_empty());

    let rebuilt = writer.reader().stored_daily_bars(Feed::Stock(s2, Venue::Krx), prev_day, prev_day).await.unwrap();
    assert_eq!(rebuilt[0].ohlcv.close().centi(), (s2_prev / 2) * 100);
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
async fn deterministic_synthetic_timing_measurement() {
    let target_day = d(2026, 11, 6);
    let spec = default_universe_spec();
    let universe = to_universe_stocks(&spec);
    let per_request_delay = Duration::from_millis(25);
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
    let outcome = run_nightly_pass(&writer, &ctx, &calendar, &universe, target_day, &mut retry, &mut shutdown)
        .await
        .unwrap();
    let wall_elapsed = started.elapsed();
    assert!(matches!(outcome, NightlyOutcome::Done { last_error: None, .. }));

    let sample_requests = ctx.requests_today();
    let n = universe.len() as u64;
    let n_nxt = universe.iter().filter(|s| s.nxt_enabled).count() as u64;
    let market_pages = 20u64;
    assert_eq!(sample_requests, 4 * n + 4 * n_nxt + 6 + market_pages);

    let pool_rate_rps = 40.0_f64;
    let simulated_sample_secs = (sample_requests as f64) / pool_rate_rps;

    let prod_n = 4_330u64;
    let prod_nxt = 600u64;
    let prod_market_pages = 16 * 30 + 4 * 90;
    let prod_nightly_requests = 4 * prod_n + 4 * prod_nxt + 6 + prod_market_pages;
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
async fn backfill_completes_concurrently_with_max_in_flight_four() {
    let trading_days = vec![d(2026, 11, 2), d(2026, 11, 3), d(2026, 11, 4), d(2026, 11, 5), d(2026, 11, 6)];
    let latest = d(2026, 11, 6);
    let spec = vec![("005930", true), ("000660", false), ("035420", false), ("051910", false)];
    let universe = to_universe_stocks(&spec);

    let state = SyntheticState {
        stock_codes: spec.iter().map(|(c, _)| (*c).to_owned()).collect(),
        trading_days: trading_days.clone(),
        multi_page_backfill: true,
        delay: Duration::from_millis(5),
        ..SyntheticState::default()
    };
    let clock = Clock::frozen(kst(latest, 21, 0, 0));
    let rig = TestRig::new(state, clock.clone(), 4);
    write_test_turnover(&rig.data_dir, 20261106, &[("005930", 900), ("000660", 500), ("035420", 300), ("051910", 100)]);
    let calendar = load_test_calendar(&rig.data_dir).await;
    let writer = HistoryWriter::open(&rig.db_path).await.unwrap();
    for kind in DataKind::ALL {
        writer.advance_seal(kind, latest).await.unwrap();
    }

    let client = HistoryClient::new(rig.socket.clone());
    let ctx = FetchContext::new(&client, &clock, 4);
    let scope = BackfillScope {
        calendar: &calendar,
        data_dir: &rig.data_dir,
        shared_dir: &rig.shared_dir,
        universe: &universe,
        latest_closed_day: latest,
    };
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
        for kind in DataKind::ALL {
            w.advance_seal(kind, day1).await.unwrap();
        }
    }

    let clock = Clock::frozen(kst(day2, 2, 0, 0));
    let state = SyntheticState {
        stock_codes: vec!["005930".to_owned()],
        trading_days: vec![day1, day2],
        ..SyntheticState::default()
    };
    let transport = SyntheticTransport::new(state);
    let lanes = vec![make_lane(root.path(), "collect-01")];
    let pool = Arc::new(RestPool::new(
        lanes,
        transport.clone(),
        clock.clone(),
        PoolSettings {
            total_per_second: None,
            max_in_flight_per_lane: 8,
            shared_percent: 100,
        },
    ));
    pool.refresh_tokens();

    let limit_active = Arc::new(AtomicBool::new(true));
    let gate = Arc::clone(&limit_active);
    let app = history_router(pool).layer(axum::middleware::from_fn(move |req, next: axum::middleware::Next| {
        let gate = Arc::clone(&gate);
        async move {
            if gate.load(Ordering::SeqCst) {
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
                resp.headers_mut().insert(
                    HeaderName::from_static(ERROR_KIND_HEADER),
                    HeaderValue::from_static(ERROR_KIND_DAILY_LIMIT),
                );
                return resp;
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
    let deadline = Instant::now() + Duration::from_secs(5);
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
