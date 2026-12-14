use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use collector::collect::link::{Events, Incoming};
use collector::protocol::{Command, KeyName, QueryLane};
use collector::query::screener_wire::{
    DAILY_PATH, DAY_QUOTES_PATH, DailyCursor, DailyPage, DailyQuery, DayQuotesRequest, DayQuotesResponse, MAX_DAY_QUOTES,
};
use collector::query::{Answer, QueryParts, run_query};
use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use futures::future::BoxFuture;
use rest_pool::PoolSettings;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use browser_contract::{ApiError, ApiErrorCode, ApiErrorReason};
use market_time::{Clock, kst};
use broker_io::instance::InstanceLock;
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use broker_io::kiwoom::wire::{KrxDailyRow, KrxDayQuote, MillionWon};
use shared_reads::{QUERY_PATHS, QuerySettings, Reads, ReadsConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tower::ServiceExt;

#[derive(Debug, Clone, PartialEq, Eq)]
struct RecordedCall {
    api_id: String,
    token: String,
    next_key: Option<String>,
    body: String,
}

#[derive(Default)]
struct TransportState {
    calls: Vec<RecordedCall>,
    issued_keys: HashMap<String, String>,
    seq: u64,
}

#[derive(Default)]
struct SyntheticKiwoom {
    state: Mutex<TransportState>,
}

impl SyntheticKiwoom {
    fn calls(&self) -> Vec<RecordedCall> {
        self.state.lock().unwrap().calls.clone()
    }

    fn call_count(&self) -> usize {
        self.state.lock().unwrap().calls.len()
    }
}

fn daily_page_one_body() -> Value {
    json!({
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
        "stk_cd": "005930",
        "stk_dt_pole_chart_qry": [
            {
                "dt": "20261109",
                "open_pric": "+71000",
                "high_pric": "+73500",
                "low_pric": "+70500",
                "cur_prc": "+73000",
                "trde_qty": "12345678",
                "trde_prica": "890123"
            },
            {
                "dt": "20261106",
                "open_pric": "-70000",
                "high_pric": "-71500",
                "low_pric": "-69500",
                "cur_prc": "-71000",
                "trde_qty": "9876543",
                "trde_prica": "701234"
            }
        ]
    })
}

fn daily_page_two_body() -> Value {
    json!({
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
        "stk_cd": "005930",
        "stk_dt_pole_chart_qry": [
            {
                "dt": "20261105",
                "open_pric": "68000",
                "high_pric": "70200",
                "low_pric": "67800",
                "cur_prc": "70000",
                "trde_qty": "8000000",
                "trde_prica": "555000"
            },
            {
                "dt": "20261104",
                "open_pric": "67000",
                "high_pric": "68500",
                "low_pric": "66500",
                "cur_prc": "68000",
                "trde_qty": "7500000",
                "trde_prica": "508000"
            }
        ]
    })
}

fn unknown_daily_body() -> Value {
    json!({
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
        "stk_cd": "999999",
        "stk_dt_pole_chart_qry": [
            {
                "dt": "",
                "open_pric": "",
                "high_pric": "",
                "low_pric": "",
                "cur_prc": "",
                "trde_qty": "",
                "trde_prica": ""
            }
        ]
    })
}

fn day_quotes_body() -> Value {
    json!({
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다",
        "atn_stk_infr": [
            {
                "stk_cd": "005930",
                "cur_prc": "-73000",
                "base_pric": "75000",
                "pred_pre_sig": "5",
                "open_pric": "-71000",
                "high_pric": "-73500",
                "low_pric": "-70500",
                "trde_qty": "12345678",
                "trde_prica": "890123",
                "cntr_tm": "153000",
                "dt": "20261109"
            },
            {
                "stk_cd": "000660",
                "cur_prc": "+210000",
                "base_pric": "200000",
                "pred_pre_sig": "2",
                "open_pric": "+202000",
                "high_pric": "+212000",
                "low_pric": "+201000",
                "trde_qty": "4567890",
                "trde_prica": "945678",
                "cntr_tm": "153000",
                "dt": "20261109"
            }
        ]
    })
}

impl Transport for SyntheticKiwoom {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = request.api_id.as_str().to_owned();
        let token = request.token.map(|secret| secret.expose().clone()).unwrap_or_default();
        let next_key = request.cont.map(|cont| cont.as_str().to_owned());
        let body = request.body.expose().clone();
        let mut state = self.state.lock().unwrap();
        state.calls.push(RecordedCall {
            api_id: api_id.clone(),
            token: token.clone(),
            next_key: next_key.clone(),
            body: body.clone(),
        });
        let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let response = match api_id.as_str() {
            "ka10081" => {
                if parsed["stk_cd"].as_str() == Some("999999") {
                    HttpResponse { status: 200, next_key: None, body: unknown_daily_body().to_string() }
                } else if let Some(key) = next_key {
                    match state.issued_keys.get(&key) {
                        Some(owner) if owner == &token => HttpResponse {
                            status: 200,
                            next_key: None,
                            body: daily_page_two_body().to_string(),
                        },
                        _ => HttpResponse {
                            status: 200,
                            next_key: None,
                            body: json!({
                                "return_code": 2,
                                "return_msg": "입력 값 오류입니다[1511:유효하지 않은 연속조회 키]"
                            })
                            .to_string(),
                        },
                    }
                } else {
                    state.seq += 1;
                    let key = format!("CONT-P2-{}", state.seq);
                    state.issued_keys.insert(key.clone(), token);
                    HttpResponse {
                        status: 200,
                        next_key: Some(key),
                        body: daily_page_one_body().to_string(),
                    }
                }
            }
            "ka10095" => HttpResponse {
                status: 200,
                next_key: None,
                body: day_quotes_body().to_string(),
            },
            other => panic!("unexpected api_id: {other}"),
        };
        Box::pin(async move { Ok(response) })
    }
}

fn lane(root: &Path, name: &str) -> QueryLane {
    QueryLane {
        name: KeyName::parse(name).unwrap(),
        token_path: root.join(name).join("token.json"),
        credential: credential_id(&format!("FAKE-APPKEY-{name}")),
    }
}

fn write_token(lane: &QueryLane) {
    let lock = InstanceLock::acquire(&lane.token_path.with_file_name("collector.lock")).unwrap();
    let saved = Saved {
        credential: Some(lane.credential.clone()),
        token: Some(SavedToken {
            value: format!("FAKE-TOKEN-{}", lane.name),
            expires_dt: "20991231000000".to_owned(),
            issued_at: 1_796_000_000,
        }),
        last_request_at: 1_796_000_000,
        ..Saved::default()
    };
    TokenFile::new(lane.token_path.clone(), &lock).save(&saved).unwrap();
}

struct QueryHarness {
    _root: tempfile::TempDir,
    socket: PathBuf,
    shared_dir: PathBuf,
    lanes: Vec<QueryLane>,
    transport: Arc<SyntheticKiwoom>,
    _commands: mpsc::UnboundedSender<Incoming>,
    stop: watch::Sender<bool>,
    child: JoinHandle<Result<(), String>>,
}

impl QueryHarness {
    async fn start() -> QueryHarness {
        let root = tempfile::Builder::new().prefix("vqs").tempdir_in("/tmp").unwrap();
        let first = lane(root.path(), "collect-01");
        let second = lane(root.path(), "collect-02");
        write_token(&first);
        write_token(&second);
        let shared_dir = root.path().join("shared");
        std::fs::create_dir_all(&shared_dir).unwrap();
        let socket = root.path().join("run").join("query.sock");
        let transport = Arc::new(SyntheticKiwoom::default());
        let (event_sink, _events) = std::sync::mpsc::channel();
        let (commands, incoming) = mpsc::unbounded_channel();
        let (stop, shutdown) = watch::channel(false);
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let settings = PoolSettings { total_per_second: None, ..PoolSettings::default() };
        let answer = Answer { socket: socket.clone(), hoga_dir: None };
        let parts = QueryParts {
            transport: transport.clone(),
            clock,
            settings,
            shared_dir: shared_dir.clone(),
            answer: Some(answer),
            commands: incoming,
            events: Events::to(event_sink),
            shutdown,
        };
        let child = tokio::spawn(run_query(parts));
        let lanes = vec![first, second];
        commands.send(Ok(Command::Lanes { lanes: lanes.clone() })).unwrap();
        until_bound(&socket).await;
        QueryHarness { _root: root, socket, shared_dir, lanes, transport, _commands: commands, stop, child }
    }

    async fn shutdown(self) {
        let _ = self.stop.send(true);
        self.child.await.unwrap().unwrap();
    }
}

async fn until_bound(socket: &Path) {
    for _ in 0..400 {
        if socket.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("query socket did not bind: {}", socket.display());
}

fn decode_chunked(mut raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(end) = raw.windows(2).position(|window| window == b"\r\n") {
        let header = std::str::from_utf8(&raw[..end]).unwrap();
        let size_hex = header.split(';').next().unwrap().trim();
        let size = usize::from_str_radix(size_hex, 16).unwrap();
        raw = &raw[end + 2..];
        if size == 0 {
            break;
        }
        out.extend_from_slice(&raw[..size]);
        raw = &raw[size + 2..];
    }
    out
}

async fn unix_request(socket: &Path, method: &str, target: &str, body: Option<&[u8]>) -> (u16, Vec<u8>) {
    let mut stream = UnixStream::connect(socket).await.unwrap();
    let mut raw_request = format!("{method} {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\n");
    if let Some(bytes) = body {
        raw_request.push_str("Content-Type: application/json\r\n");
        raw_request.push_str(&format!("Content-Length: {}\r\n", bytes.len()));
    }
    raw_request.push_str("\r\n");
    stream.write_all(raw_request.as_bytes()).await.unwrap();
    if let Some(bytes) = body {
        stream.write_all(bytes).await.unwrap();
    }
    let mut reply = Vec::new();
    stream.read_to_end(&mut reply).await.unwrap();
    let split = reply.windows(4).position(|window| window == b"\r\n\r\n").expect("HTTP response separator");
    let head = std::str::from_utf8(&reply[..split]).unwrap();
    let status = head.lines().next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
    let chunked = head.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.starts_with("transfer-encoding:") && lower.contains("chunked")
    });
    let payload = &reply[split + 4..];
    let decoded = if chunked { decode_chunked(payload) } else { payload.to_vec() };
    (status, decoded)
}

async fn get_json<T: DeserializeOwned>(socket: &Path, target: &str) -> (u16, T) {
    let (status, body) = unix_request(socket, "GET", target, None).await;
    let parsed = serde_json::from_slice(&body).unwrap_or_else(|error| panic!("status={status} body={}: {error}", String::from_utf8_lossy(&body)));
    (status, parsed)
}

async fn post_json<T: DeserializeOwned>(socket: &Path, target: &str, body: &[u8]) -> (u16, T) {
    let (status, reply) = unix_request(socket, "POST", target, Some(body)).await;
    let parsed = serde_json::from_slice(&reply).unwrap_or_else(|error| panic!("status={status} body={}: {error}", String::from_utf8_lossy(&reply)));
    (status, parsed)
}

fn daily_target(query: &DailyQuery) -> String {
    let mut target = format!("{DAILY_PATH}?code={}&base={}", query.code, query.base);
    if let Some(cont) = &query.cont {
        target.push_str(&format!("&cont={cont}"));
    }
    if let Some(lane) = &query.lane {
        target.push_str(&format!("&lane={lane}"));
    }
    target
}

#[tokio::test]
async fn daily_two_page_fetch_pins_continuation_to_the_issuing_lane_and_round_trips_bars() {
    let harness = QueryHarness::start().await;
    let code = StockCode::parse("005930").unwrap();
    let base = KstDate::new(2026, 11, 9).unwrap();

    let first_query = DailyQuery::new(code, base, None);
    let (status1, page1): (u16, DailyPage) = get_json(&harness.socket, &daily_target(&first_query)).await;
    assert_eq!(status1, 200);
    assert_eq!(page1.bars.len(), 2);
    let cursor = page1.next.clone().expect("page 1 returns next cursor");
    assert!(cursor.lane == "collect-01" || cursor.lane == "collect-02", "lane={}", cursor.lane);

    let rows1: Vec<KrxDailyRow> = page1.bars.iter().copied().map(KrxDailyRow::try_from).collect::<Result<_, _>>().unwrap();
    assert_eq!(
        rows1,
        vec![
            KrxDailyRow {
                day: KstDate::new(2026, 11, 6).unwrap(),
                ohlcv: Ohlcv::try_new(
                    Price::from_centi(7_000_000).unwrap(),
                    Price::from_centi(7_150_000).unwrap(),
                    Price::from_centi(6_950_000).unwrap(),
                    Price::from_centi(7_100_000).unwrap(),
                    Volume(9_876_543),
                )
                .unwrap(),
                traded: MillionWon(701_234),
            },
            KrxDailyRow {
                day: KstDate::new(2026, 11, 9).unwrap(),
                ohlcv: Ohlcv::try_new(
                    Price::from_centi(7_100_000).unwrap(),
                    Price::from_centi(7_350_000).unwrap(),
                    Price::from_centi(7_050_000).unwrap(),
                    Price::from_centi(7_300_000).unwrap(),
                    Volume(12_345_678),
                )
                .unwrap(),
                traded: MillionWon(890_123),
            },
        ]
    );

    let second_query = DailyQuery::new(code, base, Some(cursor.clone()));
    let (status2, page2): (u16, DailyPage) = get_json(&harness.socket, &daily_target(&second_query)).await;
    assert_eq!(status2, 200);
    assert_eq!(page2.next, None);
    let rows2: Vec<KrxDailyRow> = page2.bars.iter().copied().map(KrxDailyRow::try_from).collect::<Result<_, _>>().unwrap();
    assert_eq!(rows2.len(), 2);
    assert_eq!(rows2[0].day, KstDate::new(2026, 11, 4).unwrap());
    assert_eq!(rows2[0].traded, MillionWon(508_000));
    assert_eq!(rows2[1].day, KstDate::new(2026, 11, 5).unwrap());
    assert_eq!(rows2[1].traded, MillionWon(555_000));

    let calls = harness.transport.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].api_id, "ka10081");
    assert_eq!(calls[0].token, format!("FAKE-TOKEN-{}", cursor.lane));
    assert_eq!(calls[0].next_key, None);
    let first_body: Value = serde_json::from_str(&calls[0].body).unwrap();
    assert_eq!(first_body["stk_cd"], "005930");
    assert_eq!(first_body["base_dt"], "20261109");

    assert_eq!(calls[1].api_id, "ka10081");
    assert_eq!(calls[1].token, calls[0].token);
    assert_eq!(calls[1].next_key.as_deref(), Some(cursor.cont.as_str()));

    harness.shutdown().await;
}

#[tokio::test]
async fn daily_rejects_wrong_lane_unknown_lane_lost_lane_partial_cursor_and_unknown_symbol() {
    let harness = QueryHarness::start().await;
    let code = StockCode::parse("005930").unwrap();
    let base = KstDate::new(2026, 11, 9).unwrap();

    let (status, page1): (u16, DailyPage) = get_json(&harness.socket, &daily_target(&DailyQuery::new(code, base, None))).await;
    assert_eq!(status, 200);
    let cursor = page1.next.expect("page 1 cursor");
    let other_lane = if cursor.lane == "collect-01" { "collect-02" } else { "collect-01" };

    let wrong_lane_query = DailyQuery::new(code, base, Some(DailyCursor { cont: cursor.cont.clone(), lane: other_lane.to_owned() }));
    let (wrong_status, wrong_err): (u16, ApiError) = get_json(&harness.socket, &daily_target(&wrong_lane_query)).await;
    assert_eq!(wrong_status, 500);
    assert_eq!(wrong_err.error.code, ApiErrorCode::Internal);
    assert_eq!(wrong_err.error.reason, Some(ApiErrorReason::InvalidRequest));
    let calls_after_wrong = harness.transport.calls();
    assert_eq!(calls_after_wrong.len(), 2);
    assert_eq!(calls_after_wrong[1].token, format!("FAKE-TOKEN-{other_lane}"));
    assert_eq!(calls_after_wrong[1].next_key.as_deref(), Some(cursor.cont.as_str()));

    let before_unknown_lane = harness.transport.call_count();
    let unknown_lane_query = DailyQuery::new(code, base, Some(DailyCursor { cont: cursor.cont.clone(), lane: "collect-99".to_owned() }));
    let (unknown_lane_status, unknown_lane_err): (u16, ApiError) = get_json(&harness.socket, &daily_target(&unknown_lane_query)).await;
    assert_eq!(unknown_lane_status, 503);
    assert_eq!(unknown_lane_err.error.code, ApiErrorCode::KiwoomUnavailable);
    assert_eq!(unknown_lane_err.error.reason, Some(ApiErrorReason::InvalidRequest));
    assert_eq!(harness.transport.call_count(), before_unknown_lane);

    for bad_target in [
        format!("{DAILY_PATH}?base=20261109"),
        format!("{DAILY_PATH}?code=BAD&base=20261109"),
        format!("{DAILY_PATH}?code=005930"),
        format!("{DAILY_PATH}?code=005930&base=20261399"),
        format!("{DAILY_PATH}?code=005930&base=20261109&cont={}", cursor.cont),
        format!("{DAILY_PATH}?code=005930&base=20261109&lane={}", cursor.lane),
        format!("{DAILY_PATH}?code=005930&base=20261109&cont=&lane={}", cursor.lane),
        format!("{DAILY_PATH}?code=005930&base=20261109&cont={}&lane=", cursor.cont),
    ] {
        let before = harness.transport.call_count();
        let (bad_status, bad_err): (u16, ApiError) = get_json(&harness.socket, &bad_target).await;
        assert_eq!(bad_status, 400, "{bad_target}");
        assert_eq!(bad_err.error.code, ApiErrorCode::BadRequest, "{bad_target}");
        assert_eq!(harness.transport.call_count(), before, "{bad_target}");
    }

    let (unknown_sym_status, unknown_sym_err): (u16, ApiError) = get_json(&harness.socket, &format!("{DAILY_PATH}?code=999999&base=2026-11-09")).await;
    assert_eq!(unknown_sym_status, 404);
    assert_eq!(unknown_sym_err.error.code, ApiErrorCode::UnknownSymbol);

    let issuing = harness.lanes.iter().find(|lane| lane.name.as_str() == cursor.lane).unwrap();
    std::fs::remove_file(&issuing.token_path).unwrap();
    tokio::time::sleep(Duration::from_millis(1500)).await;

    let before_lost_lane = harness.transport.call_count();
    let lost_query = DailyQuery::new(code, base, Some(cursor));
    let (lost_status, lost_err): (u16, ApiError) = get_json(&harness.socket, &daily_target(&lost_query)).await;
    assert_eq!(lost_status, 503);
    assert_eq!(lost_err.error.code, ApiErrorCode::KiwoomUnavailable);
    assert_eq!(lost_err.error.reason, Some(ApiErrorReason::InvalidRequest));
    assert_eq!(harness.transport.call_count(), before_lost_lane);

    harness.shutdown().await;
}

#[tokio::test]
async fn day_quotes_returns_krx_batch_and_rejects_invalid_requests_without_calling_kiwoom() {
    let harness = QueryHarness::start().await;
    let codes = [StockCode::parse("005930").unwrap(), StockCode::parse("000660").unwrap()];
    let request = DayQuotesRequest::from_codes(&codes);
    let payload = serde_json::to_vec(&request).unwrap();

    let (status, response): (u16, DayQuotesResponse) = post_json(&harness.socket, DAY_QUOTES_PATH, &payload).await;
    assert_eq!(status, 200);
    assert_eq!(response.quotes.len(), 2);

    let parsed: Vec<KrxDayQuote> = response.quotes.into_iter().map(KrxDayQuote::try_from).collect::<Result<_, _>>().unwrap();
    assert_eq!(
        parsed,
        vec![
            KrxDayQuote {
                code: StockCode::parse("005930").unwrap(),
                day: KstDate::new(2026, 11, 9).unwrap(),
                ohlcv: Ohlcv::try_new(
                    Price::from_centi(7_100_000).unwrap(),
                    Price::from_centi(7_350_000).unwrap(),
                    Price::from_centi(7_050_000).unwrap(),
                    Price::from_centi(7_300_000).unwrap(),
                    Volume(12_345_678),
                )
                .unwrap(),
                traded: MillionWon(890_123),
                base: Price::from_centi(7_500_000).unwrap(),
            },
            KrxDayQuote {
                code: StockCode::parse("000660").unwrap(),
                day: KstDate::new(2026, 11, 9).unwrap(),
                ohlcv: Ohlcv::try_new(
                    Price::from_centi(20_200_000).unwrap(),
                    Price::from_centi(21_200_000).unwrap(),
                    Price::from_centi(20_100_000).unwrap(),
                    Price::from_centi(21_000_000).unwrap(),
                    Volume(4_567_890),
                )
                .unwrap(),
                traded: MillionWon(945_678),
                base: Price::from_centi(20_000_000).unwrap(),
            },
        ]
    );

    let calls = harness.transport.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].api_id, "ka10095");
    let sent_body: Value = serde_json::from_str(&calls[0].body).unwrap();
    assert_eq!(sent_body["stk_cd"], "005930|000660");

    let too_many: Vec<String> = (0..=MAX_DAY_QUOTES).map(|index| format!("{index:06}")).collect();
    assert_eq!(too_many.len(), 101);
    let invalid_payloads = [
        serde_json::to_vec(&DayQuotesRequest { codes: too_many }).unwrap(),
        serde_json::to_vec(&DayQuotesRequest { codes: Vec::new() }).unwrap(),
        serde_json::to_vec(&DayQuotesRequest { codes: vec!["BAD".to_owned()] }).unwrap(),
        serde_json::to_vec(&DayQuotesRequest { codes: vec!["005930_AL".to_owned()] }).unwrap(),
        b"{not-json".to_vec(),
    ];
    for invalid in invalid_payloads {
        let before = harness.transport.call_count();
        let (bad_status, bad_err): (u16, ApiError) = post_json(&harness.socket, DAY_QUOTES_PATH, &invalid).await;
        assert_eq!(bad_status, 400);
        assert_eq!(bad_err.error.code, ApiErrorCode::BadRequest);
        assert_eq!(harness.transport.call_count(), before);
    }

    harness.shutdown().await;
}

#[tokio::test]
async fn internal_screener_routes_are_excluded_from_query_paths_and_reads_router() {
    assert!(!QUERY_PATHS.contains(&DAILY_PATH));
    assert!(!QUERY_PATHS.contains(&DAY_QUOTES_PATH));
    assert!(QUERY_PATHS.iter().all(|path| !path.starts_with("/internal/")));

    let harness = QueryHarness::start().await;
    let config = ReadsConfig {
        shared_dir: harness.shared_dir.clone(),
        poll: Duration::from_secs(60),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: Some(QuerySettings { socket: harness.socket.clone(), per_second: 10, burst: 10 }),
        latest_reuse: Duration::from_secs(3),
    };
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let reads = Reads::new(&config, clock).unwrap();
    let app = reads.router(None);

    let daily_response = app
        .clone()
        .oneshot(Request::builder().method(Method::GET).uri(format!("{DAILY_PATH}?code=005930&base=20261109")).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(daily_response.status(), StatusCode::NOT_FOUND);

    let quotes_response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(DAY_QUOTES_PATH)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"codes":["005930"]}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(quotes_response.status(), StatusCode::NOT_FOUND);
    assert_eq!(harness.transport.call_count(), 0);

    harness.shutdown().await;
}
