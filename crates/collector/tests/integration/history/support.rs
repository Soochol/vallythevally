use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use collector::calendar::{CALENDAR_DIR, CachedHolidays, CachedHolidaysOnly, Calendar, Day, Holiday, cache_path};
use collector::history::answer::router as history_router;
use collector::history::config::RunConfig;
use collector::history::fetch::STATUS_HEARTBEAT_SECS;
use collector::history::run::UniverseStock;
use collector::history::status::{HistoryStatus, read_status};
use collector::turnover::{FORMAT_VERSION as TURNOVER_VERSION, TurnoverFile, turnover_path};
use collector::universe::{LISTING_FORMAT_VERSION, ListedStock, ListingFile, write_listing};
use domain::{KstDate, StockCode};
use futures::future::BoxFuture;
use rest_pool::{LaneSpec, PoolSettings, RestPool};
use serde_json::{Value, json};
use market_time::Clock;
use server::config::Secret;
use broker_io::instance::InstanceLock;
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use shared_data::{DataKind as SharedDataKind, Header, SnapshotBody, SnapshotRow, write_snapshot};
use tokio::net::UnixListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;

pub fn d(y: i32, m: u8, day: u8) -> KstDate {
    KstDate::new(y, m, day).unwrap()
}

pub fn code(raw: &str) -> StockCode {
    StockCode::parse(raw).unwrap()
}

pub fn make_lane(root: &Path, name: &str) -> LaneSpec {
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

pub fn write_calendar_cache(data_dir: &Path, holidays: &[(u32, &str)]) {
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

pub async fn load_test_calendar(data_dir: &Path) -> Calendar {
    let now_ms = Day::from_ymd(2026, 11, 10).unwrap().unix_ms_at_kst(10, 0);
    Calendar::load(data_dir, &CachedHolidaysOnly, &Secret::new(String::new()), now_ms).await
}

pub fn write_test_listing(data_dir: &Path, date: u32, stocks: &[(&str, bool)]) {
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

pub fn write_test_turnover(data_dir: &Path, date: u32, rows: &[(&str, u64)]) {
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

pub fn write_test_snapshot(shared_dir: &Path, day: KstDate, rows: Vec<SnapshotRow>) {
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

pub fn spawn_answer_router(app: Router, socket: &Path) -> tokio::task::JoinHandle<()> {
    let listener = UnixListener::bind(socket).unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    })
}

#[derive(Debug, Clone)]
pub struct RecordedCall {
    pub api_id: String,
    pub body: Value,
    pub next_key: Option<String>,
}

pub type MinutePageSpec = (Vec<(KstDate, &'static str, u64)>, Option<String>);
pub type CallHook = Arc<dyn Fn(&str, &Value, Option<&str>) + Send + Sync>;

#[derive(Default)]
pub struct SyntheticState {
    pub calls: Vec<RecordedCall>,
    pub stock_codes: Vec<String>,
    pub halted_codes: HashSet<String>,
    pub trading_days: Vec<KstDate>,
    pub fail_rules: Vec<(String, Option<String>)>,
    pub split_stocks: HashMap<String, (u64, u64)>,
    pub inject_bad_rows: bool,
    pub inject_overflow_row: bool,
    pub index_minute_sentinel_on_page2: bool,
    pub multi_page_backfill: bool,
    pub minute_pages_override: HashMap<String, Vec<MinutePageSpec>>,
    pub investor_page_limit: HashMap<(String, String, String), usize>,
    pub empty_credit_codes: HashSet<String>,
    pub empty_index_codes: HashSet<String>,
    pub ka20006_page_size: Option<usize>,
    pub delay: Duration,
    pub stop_after_calls: Option<(usize, watch::Sender<bool>)>,
    pub clock_jump_per_call: Option<(Clock, i64)>,
    pub on_call: Option<CallHook>,
}

pub struct SyntheticTransport {
    pub state: Mutex<SyntheticState>,
}

impl SyntheticTransport {
    pub fn new(state: SyntheticState) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(state) })
    }

    pub fn calls(&self) -> Vec<RecordedCall> {
        self.state.lock().unwrap().calls.clone()
    }

    pub fn call_count(&self) -> usize {
        self.state.lock().unwrap().calls.len()
    }
}

pub fn strip_venue_suffix(raw: &str) -> &str {
    raw.strip_suffix("_AL").or_else(|| raw.strip_suffix("_NX")).unwrap_or(raw)
}

pub fn synthetic_index_close_centi(inds_cd: &str, day: KstDate) -> u64 {
    let code_num: u64 = inds_cd.parse().unwrap_or(0);
    let day_num: u64 = (day.year() as u64 % 10) * 1000 + u64::from(day.month()) * 50 + u64::from(day.day());
    100_000 + code_num * 100 + day_num
}

pub fn base_price_won(raw_code: &str, day: KstDate, split: Option<(u64, u64)>) -> u64 {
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

        let (delay, response, hook) = {
            let mut st = self.state.lock().unwrap();
            st.calls.push(RecordedCall {
                api_id: api_id.clone(),
                body: body_json.clone(),
                next_key: next_key.clone(),
            });
            let count = st.calls.len();
            if let Some((ref clock, secs)) = st.clock_jump_per_call {
                clock.jump(secs);
            }
            if let Some((limit, ref tx)) = st.stop_after_calls
                && count >= limit
            {
                let _ = tx.send(true);
            }
            let hook = st.on_call.clone();

            let target_code = body_json
                .get("stk_cd")
                .or_else(|| body_json.get("inds_cd"))
                .or_else(|| body_json.get("dt"))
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
                    hook,
                )
            } else {
                let resp = build_synthetic_response(&st, &api_id, &body_json, next_key.as_deref());
                (st.delay, resp, hook)
            }
        };

        Box::pin(async move {
            if let Some(cb) = hook {
                cb(&api_id, &body_json, next_key.as_deref());
            }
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
                rows.push(json!({"dt": "20261103", "open_pric": "0", "high_pric": "1000", "low_pric": "900", "cur_prc": "950", "trde_qty": "10", "trde_prica": "1"}));
                rows.push(json!({"dt": "20261102", "open_pric": "1000", "high_pric": "900", "low_pric": "1100", "cur_prc": "950", "trde_qty": "10", "trde_prica": "1"}));
            }
            if st.inject_overflow_row && page == 1 && plain == "005930" {
                rows.push(json!({
                    "dt": "20261101",
                    "open_pric": "1000",
                    "high_pric": "1100",
                    "low_pric": "900",
                    "cur_prc": "1050",
                    "trde_qty": "18446744073709551615",
                    "trde_prica": "18446744073709551615"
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
            if let Some(pages) = st.minute_pages_override.get(stk_cd).or_else(|| st.minute_pages_override.get(plain)) {
                if let Some((spec_rows, next)) = pages.get(page - 1) {
                    let rows: Vec<Value> = spec_rows
                        .iter()
                        .map(|&(day, hhmmss, price_won)| {
                            json!({
                                "cntr_tm": format!("{}{hhmmss}", day.yyyymmdd()),
                                "open_pric": price_won.to_string(),
                                "high_pric": (price_won + 50).to_string(),
                                "low_pric": price_won.saturating_sub(50).max(1).to_string(),
                                "cur_prc": price_won.to_string(),
                                "trde_qty": "100",
                                "trde_prica": "2"
                            })
                        })
                        .collect();
                    return HttpResponse {
                        status: 200,
                        next_key: next.clone(),
                        body: json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": rows}).to_string(),
                    };
                }
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "stk_min_pole_chart_qry": []}).to_string(),
                };
            }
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
            let inds_cd = req["inds_cd"].as_str().unwrap_or("001");
            if st.empty_index_codes.contains(inds_cd) {
                return HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상", "inds_dt_pole_qry": []}).to_string(),
                };
            }
            let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            let filtered: Vec<KstDate> = days.into_iter().filter(|&d| base.is_none_or(|b| d <= b)).collect();
            let (slice, next) = match st.ka20006_page_size {
                Some(chunk) if chunk > 0 => {
                    let page = next_key.and_then(|k| k.strip_prefix("p")).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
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
                        "trde_qty": "5000",
                        "trde_prica": "300"
                    })
                })
                .collect();
            HttpResponse {
                status: 200,
                next_key: next,
                body: json!({"return_code": 0, "return_msg": "정상", "inds_dt_pole_qry": rows}).to_string(),
            }
        }
        "ka20005" => {
            if st.index_minute_sentinel_on_page2 && next_key == Some("p2") {
                return HttpResponse {
                    status: 200,
                    next_key: Some("p3".to_owned()),
                    body: json!({"return_code": 0, "return_msg": "정상", "inds_min_pole_qry": [{"cntr_tm": "", "open_pric": "", "high_pric": "", "low_pric": "", "cur_prc": "", "trde_qty": "", "trde_prica": ""}]}).to_string(),
                };
            }
            let base = req["base_dt"].as_str().and_then(KstDate::parse_yyyymmdd);
            let filtered: Vec<KstDate> = days.into_iter().filter(|&d| base.is_none_or(|b| d <= b)).collect();
            let rows: Vec<Value> = filtered
                .iter()
                .map(|&day| json!({"cntr_tm": format!("{}090100", day.yyyymmdd()), "open_pric": "250000", "high_pric": "250500", "low_pric": "249500", "cur_prc": "250200", "trde_qty": "200", "trde_prica": ""}))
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
                    .map(|c| json!({"stk_cd": format!("{c}{suffix}"), "ind_invsr": "10", "frgnr_invsr": "20", "orgn": "30"}))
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
            let filtered: Vec<KstDate> = days.into_iter().filter(|&d| dt.is_none_or(|bound| d <= bound)).collect();
            let trde_tp = req["trde_tp"].as_str().unwrap_or("1").to_owned();
            let amt_qty_tp = req["amt_qty_tp"].as_str().unwrap_or("1").to_owned();
            let key = (stk_cd.to_owned(), trde_tp, amt_qty_tp);
            let (slice, next) = if let Some(&limit) = st.investor_page_limit.get(&key) {
                let page = next_key.and_then(|k| k.strip_prefix("p")).and_then(|n| n.parse::<usize>().ok()).unwrap_or(1);
                let start = (page - 1) * limit;
                let end = (start + limit).min(filtered.len());
                let slice = if start < filtered.len() { &filtered[start..end] } else { &[] };
                let next = (end < filtered.len()).then(|| format!("p{}", page + 1));
                (slice, next)
            } else {
                (&filtered[..], None)
            };
            let rows: Vec<Value> = slice
                .iter()
                .map(|&day| json!({"dt": day.yyyymmdd(), "ind_invsr": "11", "frgnr_invsr": "22", "orgn": "33"}))
                .collect();
            HttpResponse {
                status: 200,
                next_key: next,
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
                    .map(|c| json!({"stk_cd": format!("{c}{suffix}"), "buy_cntr_qty": "100", "buy_cntr_amt": "5", "sel_cntr_qty": "80", "sel_cntr_amt": "4"}))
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
                .map(|&day| json!({"dt": day.yyyymmdd(), "poss_stkcnt": "5000", "wght": "45.93"}))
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
            if st.empty_credit_codes.contains(stk_cd) {
                let rows: Vec<Value> = days
                    .iter()
                    .map(|&day| json!({"date": day.yyyymmdd(), "crd_remn_rt": ""}))
                    .collect();
                let next = if next_key.is_none() { Some("p2".to_owned()) } else { None };
                return HttpResponse {
                    status: 200,
                    next_key: next,
                    body: json!({"return_code": 0, "return_msg": "정상", "daly_stkpc": rows}).to_string(),
                };
            }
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
                .map(|&day| json!({"date": day.yyyymmdd(), "crd_remn_rt": "1.25"}))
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

pub struct TestRig {
    _root: tempfile::TempDir,
    pub db_path: PathBuf,
    pub data_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub state_dir: PathBuf,
    pub socket: PathBuf,
    pub transport: Arc<SyntheticTransport>,
    server_task: tokio::task::JoinHandle<()>,
}

impl TestRig {
    pub fn new(state: SyntheticState, clock: Clock, lane_count: usize) -> Self {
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
        let pool = Arc::new(RestPool::unpaced(lanes, transport.clone(), clock, settings));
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

    pub fn run_config(&self, screener_copy: Option<PathBuf>) -> RunConfig {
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

const DAEMON_HANG_GUARD: Duration = Duration::from_secs(300);

pub async fn wait_for_daemon(daemon: &JoinHandle<ExitCode>, state_dir: &Path, what: &str, mut reached: impl AsyncFnMut() -> bool) {
    let give_up_at = Instant::now() + DAEMON_HANG_GUARD;
    loop {
        let exited = daemon.is_finished();
        if reached().await {
            return;
        }
        assert!(!exited, "daemon exited before {what}: {:?}", read_status(state_dir));
        assert!(Instant::now() < give_up_at, "daemon hung before {what}: {:?}", read_status(state_dir));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

pub async fn wait_for_status(daemon: &JoinHandle<ExitCode>, state_dir: &Path, what: &str, reached: impl Fn(&HistoryStatus) -> bool) {
    wait_for_daemon(daemon, state_dir, what, async || read_status(state_dir).ok().flatten().is_some_and(|status| reached(&status))).await;
}

pub async fn after_another_pass(daemon: &JoinHandle<ExitCode>, state_dir: &Path, clock: &Clock) {
    for _ in 0..2 {
        let seen = read_status(state_dir).unwrap().unwrap().updated_at_unix;
        clock.jump(STATUS_HEARTBEAT_SECS);
        wait_for_status(daemon, state_dir, "going around once more", |status| status.updated_at_unix >= seen + STATUS_HEARTBEAT_SECS).await;
    }
}

pub fn default_universe_spec() -> Vec<(&'static str, bool)> {
    vec![
        ("000001", false),
        ("000660", true),
        ("005930", true),
        ("035420", false),
        ("051910", false),
        ("068270", false),
    ]
}

pub fn to_universe_stocks(spec: &[(&str, bool)]) -> Vec<UniverseStock> {
    spec.iter()
        .map(|&(c, nxt_enabled)| UniverseStock { code: code(c), nxt_enabled })
        .collect()
}
