use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use domain::KstDate;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{SwitchStore, Trading, TradingError};
use crate::api::{OrderSide, OrdersStatus, OrdersSwitchInput};
use crate::app::{ApplicationInputs, application};
use crate::clock::{Clock, kst};
use crate::config::Secret;
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState, router};
use crate::kiwoom::api::{Endpoint, MarketRequest, StockBasicInfo, StockList};
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::error::Category;
use crate::kiwoom::private_file::PrivateFile;
use crate::kiwoom::rest::testing::{FakeTransport, Sent, ok, token};
use crate::kiwoom::rest::{Access, KiwoomError, KiwoomRest};
use crate::kiwoom::stream::{AccountEvent, AccountFeed, AccountFill, AccountKind, KiwoomStream};
use crate::kiwoom::transport::{HttpResponse, Stage, TransportError};
use crate::symbols::SymbolDirectory;
use crate::trading::TradingApiId;

pub(super) const ACCOUNT: &str = "5550120110";
pub(super) const OTHER_ACCOUNT: &str = "5559870210";
pub(super) const HOST: &str = "127.0.0.1:7777";

#[derive(Clone, Default)]
pub(super) struct Logs(Arc<Mutex<Vec<u8>>>);

impl Write for Logs {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Logs {
    pub(super) fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum WriteMode {
    Accept,
    Timeout,
    Refused,
    Garbage,
    NoNumber,
    NullNumber,
    Reject,
    BusinessReject,
    RateLimited,
}

pub(super) fn write_reply(mode: WriteMode) -> Result<HttpResponse, TransportError> {
    match mode {
        WriteMode::Accept => ok(json!({"ord_no": "0099001", "dmst_stex_tp": "KRX", "return_code": 0, "return_msg": "정상"}), None),
        WriteMode::Timeout => Err(TransportError { stage: Stage::AwaitResponse, timed_out: true }),
        WriteMode::Refused => Err(TransportError::refused()),
        WriteMode::Garbage => Ok(HttpResponse { status: 200, next_key: None, body: "<html>oops</html>".into() }),
        WriteMode::NoNumber => ok(json!({"return_code": 0, "return_msg": "정상"}), None),
        WriteMode::NullNumber => ok(json!({"ord_no": null, "return_code": 0, "return_msg": "정상"}), None),
        WriteMode::Reject => ok(json!({"return_code": 20, "return_msg": "주문이 거부되었습니다"}), None),
        WriteMode::BusinessReject => ok(json!({"return_code": 20, "return_msg": "[2000](508975:합성 가격 밴드 사유)"}), None),
        WriteMode::RateLimited => Ok(HttpResponse {
            status: 429,
            next_key: None,
            body: json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10000]"}).to_string(),
        }),
    }
}

pub(super) fn is_write(id: TradingApiId) -> bool {
    matches!(id, TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003)
}

fn zero_filled(value: u64) -> String {
    format!("{value:015}")
}

pub(super) fn orderable_reply(overrides: Value) -> Value {
    let amount = zero_filled;
    let mut reply = json!({
        "stk_profa_rt": "40.00%", "profa_rt": "40.00%", "aplc_rt": "40.00%",
        "min_ord_alow_amt": amount(1_000_000), "min_ord_alowq": amount(14),
        "profa_20ord_alow_amt": amount(5_000_000), "profa_20ord_alowq": amount(70),
        "profa_30ord_alow_amt": amount(3_300_000), "profa_30ord_alowq": amount(46),
        "profa_40ord_alow_amt": amount(2_500_000), "profa_40ord_alowq": amount(35),
        "profa_50ord_alow_amt": amount(2_000_000), "profa_50ord_alowq": amount(28),
        "profa_60ord_alow_amt": amount(1_600_000), "profa_60ord_alowq": amount(22),
        "profa_100ord_alow_amt": amount(1_000_000), "profa_100ord_alowq": amount(14),
        "entr": amount(1_500_000), "uncla": amount(0),
        "return_code": 0, "return_msg": "정상"
    });
    for (key, value) in overrides.as_object().expect("덮어쓸 칸은 객체로 준다") {
        reply[key] = value.clone();
    }
    reply
}

pub(super) fn cash_600k_margin_1_5m() -> Value {
    orderable_reply(json!({
        "min_ord_alow_amt": zero_filled(600_000), "min_ord_alowq": zero_filled(8),
        "profa_40ord_alow_amt": zero_filled(1_500_000), "profa_40ord_alowq": zero_filled(21),
        "profa_100ord_alow_amt": zero_filled(800_000), "profa_100ord_alowq": zero_filled(11),
        "entr": zero_filled(1_200_000), "uncla": zero_filled(50_000)
    }))
}

pub(super) fn price_band_reply(requested: &str, limits: &(String, String)) -> Result<HttpResponse, TransportError> {
    let mut body: Value = serde_json::from_str(include_str!("../../tests/fixtures/kiwoom/ka10001_005930_AL.json")).unwrap();
    let (upper, lower) = if requested.contains(ETN_CODE) {
        body["stk_cd"] = format!("{ETN_CODE}_AL").into();
        ("+10000", "-5000")
    } else {
        (limits.0.as_str(), limits.1.as_str())
    };
    body["upl_pric"] = upper.into();
    body["lst_pric"] = lower.into();
    body["return_code"] = 0.into();
    body["return_msg"] = "정상".into();
    ok(body, None)
}

pub(super) const ETN_CODE: &str = "520100";
pub(super) const DEFAULT_BAND: [&str; 2] = ["+100000", "-50000"];

pub(super) fn listed_symbols() -> Arc<SymbolDirectory> {
    use domain::{Market, Symbol, SymbolInfo, SymbolKind};
    let info = |code: &str, name: &str, kind, nxt_enabled| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: name.into(), kind, market: Market::Kospi, nxt_enabled };
    let symbols = Arc::new(SymbolDirectory::default());
    symbols.replace(crate::symbols::Directory::build(vec![info("005930", "삼성전자", SymbolKind::Common, true), info("005935", "KRX전용", SymbolKind::Common, false), info(ETN_CODE, "합성 ETN", SymbolKind::Etn, false)]));
    symbols
}

pub(super) struct Fixture {
    pub(super) mode: Arc<Mutex<WriteMode>>,
    pub(super) rows_account: Arc<Mutex<Option<String>>>,
    pub(super) band_limits: Arc<Mutex<(String, String)>>,
    pub(super) open_rows: Arc<Mutex<Option<Value>>>,
    pub(super) orderable_replies: Arc<Mutex<std::collections::HashMap<String, Value>>>,
    pub(super) app: Router,
    pub(super) state: Arc<AppState>,
    pub(super) fake: Arc<FakeTransport>,
    pub(super) feed: AccountFeed,
    pub(super) account: Arc<Mutex<String>>,
    pub(super) _dir: tempfile::TempDir,
}

pub(super) fn reply(sent: &Sent, account: &str, rows_account: &str) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> {
    let Endpoint::Trading(id) = sent.api_id else { return token(1) };
    match id {
        TradingApiId::Ka00001 => ok(json!({"acctNo": account, "return_code": 0, "return_msg": "정상"}), None),
        TradingApiId::Kt00018 => ok(
            json!({
                "tot_pur_amt": "000000000900000", "tot_evlt_amt": "000000000990000", "tot_evlt_pl": "+000000000090000",
                "acnt_evlt_remn_indv_tot": [
                    {"stk_cd": "A005930", "stk_nm": "삼성전자", "evltv_prft": "+000000000090000", "prft_rt": "+10.00", "pur_pric": "000000000090000", "rmnd_qty": "000000000000010", "trde_able_qty": "000000000000004", "cur_prc": "000000000099000", "crd_tp": "00"},
                    {"stk_cd": "A000660", "stk_nm": "신용종목", "evltv_prft": "0", "prft_rt": "0.00", "pur_pric": "1000", "rmnd_qty": "5", "trde_able_qty": "5", "cur_prc": "1000", "crd_tp": "03"},
                    {"stk_cd": "A035420", "stk_nm": "가격 없는 신용", "evltv_prft": "0", "prft_rt": "0.00", "pur_pric": "", "rmnd_qty": "5", "trde_able_qty": "5", "cur_prc": "", "crd_tp": "03"},
                    {"stk_cd": "A035720", "stk_nm": "수량 어긋난 신용", "evltv_prft": "0", "prft_rt": "0.00", "pur_pric": "1000", "rmnd_qty": "5", "trde_able_qty": "9", "cur_prc": "1000", "crd_tp": "03"},
                    {"stk_cd": "A000270", "stk_nm": "없는종목", "evltv_prft": "0", "prft_rt": "0.00", "pur_pric": "1000", "rmnd_qty": "0", "trde_able_qty": "0", "cur_prc": "1000", "crd_tp": "00"}
                ],
                "return_code": 0, "return_msg": "정상"
            }),
            None,
        ),
        TradingApiId::Ka10075 => ok(
            json!({"oso": [
                {"acnt_no": rows_account, "ord_no": "0012345", "stk_cd": "005930", "stk_nm": "삼성전자", "ord_stt": "접수", "ord_qty": "10", "ord_pric": "71000", "oso_qty": "7", "orig_ord_no": "0000000", "io_tp_nm": "-매수", "trde_tp": "보통", "tm": "093001", "stex_tp": "1", "stex_tp_txt": "KRX", "sor_yn": "N"},
                {"acnt_no": rows_account, "ord_no": "0012346", "stk_cd": "005930", "stk_nm": "삼성전자", "ord_stt": "접수", "ord_qty": "3", "ord_pric": "72000", "oso_qty": "3", "orig_ord_no": "0012300", "io_tp_nm": "+매도", "trde_tp": "보통", "tm": "093105", "stex_tp": "0", "stex_tp_txt": "통합", "sor_yn": "Y"}
            ], "return_code": 0, "return_msg": "정상"}),
            None,
        ),
        TradingApiId::Kt00011 => ok(orderable_reply(json!({})), None),
        TradingApiId::Kt00007 => ok(
            json!({"acnt_ord_cntr_prps_dtl": [
                {"ord_no": "0012345", "stk_cd": "A005930", "stk_nm": "삼성전자", "trde_tp": "보통", "io_tp_nm": "현금매수", "cntr_qty": "0000000003", "cntr_uv": "0000071000", "ord_tm": "09:30:01", "cnfm_tm": "09:30:02", "dmst_stex_tp": "KRX"},
                {"ord_no": "0012346", "stk_cd": "A005930", "stk_nm": "삼성전자", "trde_tp": "보통", "io_tp_nm": "현금매도", "cntr_qty": "0000000000", "cntr_uv": "0000000000", "ord_tm": "09:31:05", "cnfm_tm": "", "dmst_stex_tp": "KRX"}
            ], "return_code": 0, "return_msg": "정상"}),
            None,
        ),
        TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003 => unreachable!("쓰기 응답은 fixture가 WriteMode로 만든다"),
    }
}

pub(super) async fn fixture() -> Fixture {
    fixture_with(Duration::ZERO, Duration::ZERO).await
}

pub(super) async fn fixture_with(latency: Duration, spacing: Duration) -> Fixture {
    fixture_in(latency, spacing, crate::api::KiwoomEnvironment::Real).await
}

pub(super) async fn fixture_in(latency: Duration, spacing: Duration, environment: crate::api::KiwoomEnvironment) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let mode = Arc::new(Mutex::new(WriteMode::Accept));
    let seen_mode = mode.clone();
    let account = Arc::new(Mutex::new(ACCOUNT.to_owned()));
    let seen_account = account.clone();
    let rows_account = Arc::new(Mutex::new(None::<String>));
    let seen_rows = rows_account.clone();
    let band_limits = Arc::new(Mutex::new(DEFAULT_BAND.map(str::to_owned).into()));
    let seen_band = band_limits.clone();
    let open_rows = Arc::new(Mutex::new(None::<Value>));
    let seen_open_rows = open_rows.clone();
    let orderable_replies = Arc::new(Mutex::new(std::collections::HashMap::<String, Value>::new()));
    let seen_orderable = orderable_replies.clone();
    let fake = Arc::new(FakeTransport::new(latency, move |sent| {
        if sent.api_id == Endpoint::ISSUE {
            return token(1);
        }
        if let Endpoint::Trading(id) = sent.api_id
            && is_write(id)
        {
            return write_reply(*seen_mode.lock().unwrap());
        }
        if sent.api_id == Endpoint::Trading(TradingApiId::Kt00011) {
            let price = serde_json::from_str::<Value>(&sent.body).ok().and_then(|body| body["uv"].as_str().map(str::to_owned));
            if let Some(scripted) = price.and_then(|price| seen_orderable.lock().unwrap().get(&price).cloned()) {
                return ok(scripted, None);
            }
        }
        if sent.api_id == Endpoint::Trading(TradingApiId::Ka10075)
            && let Some(rows) = seen_open_rows.lock().unwrap().clone()
        {
            return ok(json!({"oso": rows, "return_code": 0, "return_msg": "정상"}), None);
        }
        match sent.api_id.market() {
            Some(id) if id == StockBasicInfo::API_ID => return price_band_reply(&sent.body, &seen_band.lock().unwrap()),
            Some(id) if id == StockList::API_ID => return ok(json!({"list": [], "return_code": 0, "return_msg": "정상"}), None),
            _ => {}
        }
        let account = seen_account.lock().unwrap().clone();
        let rows = seen_rows.lock().unwrap().clone().unwrap_or_else(|| account.clone());
        reply(sent, &account, &rows)
    }));
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let rest = KiwoomRest::build(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), spacing, environment);
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let (stream, _desired) = KiwoomStream::detached();
    let feed = stream.account_feed();
    let (_events, receiver) = tokio::sync::mpsc::channel(8);
    let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols: listed_symbols(), db, screener_store, stream: (stream, receiver), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
    rest.set_access(Access::Open);
    state.system.bound(HOST.parse().unwrap());
    let app = router(state.clone());
    Fixture { mode, rows_account, band_limits, open_rows, orderable_replies, app, state, fake, feed, account, _dir: dir }
}

pub(super) fn trading_sends(fake: &FakeTransport) -> Vec<&'static str> {
    fake.sent().iter().filter_map(|s| if let Endpoint::Trading(id) = s.api_id { Some(id.as_str()) } else { None }).collect()
}

pub(super) async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header("host", HOST);
    let body = match body {
        Some(value) => {
            req = req.header("content-type", "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    let resp = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("{uri}: JSON이 아님: {}", String::from_utf8_lossy(&bytes))))
}

pub(super) async fn get(app: &Router, uri: &str) -> (StatusCode, Value) {
    call(app, "GET", uri, None).await
}

const READS: [&str; 4] = ["/api/trading/balance", "/api/trading/open-orders", "/api/trading/orderable?code=005930&side=buy&price=71000", "/api/trading/executions"];

pub(super) async fn enable(app: &Router, tail: &str) -> (StatusCode, Value) {
    call(app, "PUT", "/api/system/orders", Some(json!({"enabled": true, "confirmAccountTail": tail}))).await
}

#[tokio::test]
async fn orders_off_sends_no_account_or_order_request() {
    let f = fixture().await;
    for uri in READS {
        let (code, body) = get(&f.app, uri).await;
        assert_eq!(code, StatusCode::CONFLICT, "{uri}");
        assert_eq!(body["error"]["reason"], "orders_off", "{uri}");
    }
    let (code, body) = get(&f.app, "/api/system/orders").await;
    assert_eq!((code, body["state"].clone()), (StatusCode::OK, json!("off")));
    assert!(f.fake.sent().is_empty(), "꺼져 있으면 토큰 발급도 계좌 TR도 나가지 않는다: {:?}", f.fake.sent().iter().map(|s| s.api_id).collect::<Vec<_>>());
    assert!(!f.feed.wanted(), "꺼져 있으면 00·04를 등록하지 않는다");

    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    assert!(f.feed.wanted());
    let (code, _) = call(&f.app, "PUT", "/api/system/orders", Some(json!({"enabled": false}))).await;
    assert_eq!(code, StatusCode::OK);
    assert!(!f.feed.wanted(), "끄면 00·04를 해지하도록 알린다");
    let before = trading_sends(&f.fake).len();
    for uri in READS {
        assert_eq!(get(&f.app, uri).await.0, StatusCode::CONFLICT, "{uri}");
    }
    assert_eq!(trading_sends(&f.fake).len(), before, "끈 뒤에는 어떤 계좌 TR도 나가지 않는다");
    assert_eq!(trading_sends(&f.fake), ["ka00001"], "켜는 확인에서만 계좌를 한 번 물었다");
}

#[tokio::test]
async fn account_number_never_leaves_in_responses_or_logs() {
    let logs = Logs::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).with_max_level(tracing::Level::TRACE).finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let f = fixture().await;
    let mut bodies = Vec::new();
    let (_, check) = call(&f.app, "POST", "/api/system/orders/check-account", Some(json!({}))).await;
    bodies.push(check);
    let (code, enabled) = enable(&f.app, "01").await;
    assert_eq!(code, StatusCode::OK, "{enabled}");
    bodies.push(enabled);
    bodies.push(get(&f.app, "/api/system/orders").await.1);
    for uri in READS {
        let (code, body) = get(&f.app, uri).await;
        assert_eq!(code, StatusCode::OK, "{uri}: {body}");
        bodies.push(body);
    }
    f.state.accounts.market().await.set_enabled(OrdersSwitchInput { enabled: true, confirm_account_tail: Some("99".into()), key_id: None }).await.unwrap_err();
    *f.account.lock().unwrap() = OTHER_ACCOUNT.to_owned();
    f.feed.emit(AccountEvent { kind: AccountKind::OrderFill, account: Secret::new(ACCOUNT.into()), fill: None });
    tokio::task::yield_now().await;
    let mut all = bodies.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    all.push_str(&logs.text());
    for secret in [ACCOUNT, OTHER_ACCOUNT, &ACCOUNT[..8]] {
        assert!(!all.contains(secret), "응답이나 로그에 계좌번호 {secret}가 있다");
    }
    assert!(all.contains("accountRef"), "계좌는 불투명한 참조로만 나간다");
    assert!(!logs.text().is_empty(), "로그를 실제로 수집했다");
}

#[tokio::test]
async fn account_reads_need_a_connected_link() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.rest.set_access(Access::Closed);
    let sent = f.fake.sent().len();
    for uri in READS {
        let (code, body) = get(&f.app, uri).await;
        assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE, "{uri}");
        assert_eq!(body["error"]["reason"], "not_connected", "{uri}: 연결 전");
    }
    assert_eq!(f.fake.sent().len(), sent, "연결 전에는 아무것도 보내지 않는다");
}

#[tokio::test]
async fn account_reads_stop_when_the_key_is_auth_blocked() {
    let dir = tempfile::tempdir().unwrap();
    let blocked = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = blocked.clone();
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |sent| {
        if sent.api_id == Endpoint::ISSUE {
            return token(1);
        }
        if flag.load(std::sync::atomic::Ordering::SeqCst) {
            return ok(json!({"return_code": 5, "return_msg": "인증에 실패했습니다[8050:허용되지 않은 IP입니다]"}), None);
        }
        reply(sent, ACCOUNT, ACCOUNT)
    }));
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let rest = KiwoomRest::with_send_spacing(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), Duration::ZERO);
    rest.set_access(Access::Open);
    let (stream, _desired) = KiwoomStream::detached();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let trading = Trading::new(rest.clone(), clock, SwitchStore::file(PrivateFile::new(dir.path().join("state").join("orders.json")), crate::api::KiwoomEnvironment::Real), stream.account_feed(), db, Arc::new(SymbolDirectory::default()));
    trading.set_enabled(OrdersSwitchInput { enabled: true, confirm_account_tail: Some("01".into()), key_id: None }).await.unwrap();
    blocked.store(true, std::sync::atomic::Ordering::SeqCst);
    let auth_blocked = |e: &TradingError| matches!(e, TradingError::Kiwoom(KiwoomError::Stopped(f)) if f.category() == Category::AuthBlocked);
    let first = trading.balance().await.unwrap_err();
    assert!(auth_blocked(&first), "{first:?}");
    let sent = fake.sent().len();
    for read in [trading.open_orders().await.map(drop), trading.executions().await.map(drop), trading.orderable(domain::StockCode::parse("005930").unwrap(), OrderSide::Buy, 71_000).await.map(drop)] {
        let error = read.unwrap_err();
        assert!(auth_blocked(&error), "{error:?}");
    }
    assert_eq!(fake.sent().len(), sent, "인증이 차단된 뒤에는 계좌 TR을 더 보내지 않는다");
    let body = ApiFailure::trading(first).into_body();
    assert_eq!((body.code, body.reason), (crate::api::ApiErrorCode::KiwoomAuthFailed, Some(crate::api::ApiErrorReason::AuthBlocked)));
}

#[tokio::test]
async fn enabling_needs_the_confirmed_account_tail() {
    let f = fixture().await;
    let (code, check) = call(&f.app, "POST", "/api/system/orders/check-account", Some(json!({}))).await;
    assert_eq!((code, check), (StatusCode::OK, json!({"broker": "kiwoom", "accountTail": "01"})));
    assert!(!f.feed.wanted(), "확인만으로는 켜지지 않는다");

    let (code, body) = enable(&f.app, "02").await;
    assert_eq!(code, StatusCode::BAD_REQUEST, "{body}");
    assert!(!f.feed.wanted());
    let (_, off) = get(&f.app, "/api/system/orders").await;
    assert_eq!(off["state"], "off");

    let (code, body) = call(&f.app, "PUT", "/api/system/orders", Some(json!({"enabled": true}))).await;
    assert_eq!(code, StatusCode::BAD_REQUEST, "{body}");

    let (code, on) = enable(&f.app, "01").await;
    assert_eq!(code, StatusCode::OK);
    let status: OrdersStatus = serde_json::from_value(on).unwrap();
    assert_eq!((status.state, status.account_tail.as_deref()), (crate::api::OrdersState::On, Some("01")));
    assert!(status.account_ref.is_some_and(|r| r.len() == 24 && !r.contains(ACCOUNT)));
    assert!(f.feed.wanted());
}

#[tokio::test]
async fn a_different_account_after_confirmation_blocks_every_read() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.clock.jump(120);
    *f.account.lock().unwrap() = OTHER_ACCOUNT.to_owned();
    for uri in READS {
        let (code, body) = get(&f.app, uri).await;
        assert_eq!((code, body["error"]["reason"].clone()), (StatusCode::CONFLICT, json!("account_changed")), "{uri}");
    }
    let sent = trading_sends(&f.fake).len();
    assert_eq!(get(&f.app, READS[0]).await.0, StatusCode::CONFLICT);
    assert_eq!(trading_sends(&f.fake).len(), sent, "막힌 뒤에는 다시 묻지 않는다");
    let (_, status) = get(&f.app, "/api/system/orders").await;
    assert_eq!(status["state"], "account_changed");
    assert_eq!(enable(&f.app, "02").await.0, StatusCode::OK, "다시 켜서 확인하면 풀린다");
    assert_eq!(get(&f.app, READS[0]).await.0, StatusCode::OK);
}

#[tokio::test]
async fn account_reads_are_parsed_into_the_browser_contract() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);

    let (_, balance) = get(&f.app, "/api/trading/balance").await;
    assert_eq!(balance["holdings"], json!([{"code": "005930", "name": "삼성전자", "quantity": 10, "sellableQuantity": 4, "averagePrice": 90000, "currentPrice": 99000, "evaluationProfit": 90000, "profitRateCenti": 1000}]), "신용 행과 수량 0 행은 보이지 않는다");
    assert_eq!((balance["totalPurchase"].clone(), balance["totalEvaluation"].clone(), balance["totalProfit"].clone()), (json!(900000), json!(990000), json!(90000)));

    let (_, open) = get(&f.app, "/api/trading/open-orders").await;
    assert_eq!(open["orders"][0], json!({"orderNo": "0012345", "code": "005930", "name": "삼성전자", "side": "buy", "quantity": 10, "price": 71000, "openQuantity": 7, "status": "접수", "orderedAt": "093001", "originalOrderNo": null, "venue": "krx"}));
    assert_eq!((open["orders"][1]["side"].clone(), open["orders"][1]["venue"].clone(), open["orders"][1]["originalOrderNo"].clone()), (json!("sell"), json!("combined"), json!("0012300")));

    let (_, orderable) = get(&f.app, "/api/trading/orderable?code=005930&side=buy&price=71000").await;
    assert_eq!((orderable["amount"].clone(), orderable["quantity"].clone()), (json!(1_000_000), json!(14)));

    let (_, executions) = get(&f.app, "/api/trading/executions").await;
    assert_eq!(executions["day"], "2026-11-09");
    assert_eq!(executions["executions"], json!([{"orderNo": "0012345", "code": "005930", "name": "삼성전자", "side": "buy", "quantity": 3, "price": 71000, "time": "09:30:02", "venue": "krx"}]), "체결 수량이 0인 행은 내역이 아니다");

    let bodies: Vec<(&str, Value)> = f.fake.sent().iter().filter_map(|s| if let Endpoint::Trading(id) = s.api_id { Some((id.as_str(), serde_json::from_str(&s.body).unwrap())) } else { None }).collect();
    let body_of = |tr: &str| bodies.iter().find(|(id, _)| *id == tr).map(|(_, b)| b.clone()).unwrap();
    assert_eq!(body_of("kt00018"), json!({"qry_tp": "2", "dmst_stex_tp": "KRX"}));
    assert_eq!(body_of("ka10075"), json!({"all_stk_tp": "0", "trde_tp": "0", "stk_cd": "", "stex_tp": "0"}));
    assert_eq!(body_of("kt00011"), json!({"stk_cd": "005930", "uv": "71000"}));
    assert_eq!(body_of("kt00007")["qry_tp"], "4");
    assert_eq!(body_of("kt00007")["ord_dt"], "20261109");
    assert_eq!(f.fake.sent().iter().filter(|s| s.api_id == Endpoint::Trading(TradingApiId::Ka00001)).count(), 1, "계좌 확인은 60초 동안 한 번이다");
}

fn orderable_sends(f: &Fixture) -> usize {
    f.fake.sent().iter().filter(|s| s.api_id == Endpoint::Trading(TradingApiId::Kt00011)).count()
}

#[tokio::test]
async fn a_business_rejection_fails_only_that_request_and_stops_no_path() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.orderable_replies.lock().unwrap().insert("70000".into(), json!({"return_code": 20, "return_msg": "[2000](571455:합성 매도 사유 FAKE-SECRET-sell)"}));
    let code = domain::StockCode::parse("005930").unwrap();
    let (sell, buy) = {
        let market = f.state.accounts.market().await;
        tokio::join!(market.orderable(code, OrderSide::Sell, 70_000), market.orderable(code, OrderSide::Buy, 71_000))
    };
    assert_eq!(buy.unwrap().quantity, 14, "같은 경로의 매수 조회는 성공한다");
    let Err(TradingError::Kiwoom(ref error @ KiwoomError::Failed(ref failure))) = sell else { panic!("{sell:?}") };
    assert_eq!((failure.category(), failure.vendor_reason().map(|r| r.number())), (Category::BusinessRejected, Some(571455)));
    assert!(!error.manual_action_required());
    let shown = error.shown();
    assert_eq!((shown.code, shown.reason, shown.manual_action_required), (crate::api::ApiErrorCode::KiwoomUnavailable, crate::api::ApiErrorReason::BusinessRejected, false));
    assert!(f.state.rest.stopped(Endpoint::Trading(TradingApiId::Kt00011)).is_none() && f.state.rest.halted().is_none());
    let sent = orderable_sends(&f);
    assert_eq!(sent, 2, "매도·매수가 각각 한 번 나갔다");
    assert!(matches!(f.state.accounts.market().await.orderable(code, OrderSide::Sell, 70_000).await, Err(TradingError::Kiwoom(KiwoomError::Failed(_)))));
    assert_eq!(orderable_sends(&f), sent + 1, "거절된 뒤에도 다시 키움으로 나간다");
}

#[tokio::test]
async fn a_business_rejection_reaches_the_browser_as_a_reason_not_a_stop() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.orderable_replies.lock().unwrap().insert("71000".into(), json!({"return_code": 20, "return_msg": "[2000](571489:합성 휴장 FAKE-SECRET-closed)"}));
    let (status, body) = get(&f.app, "/api/trading/orderable?code=005930&side=buy&price=71000").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!((body["error"]["reason"].clone(), body["error"]["manualActionRequired"].clone(), body["error"]["code"].clone()), (json!("business_rejected"), json!(false), json!("kiwoom_unavailable")));
    let message = body["error"]["message"].as_str().unwrap();
    assert!(!message.contains("571489") && message.contains("장이 열리지 않는 날"), "{message}");
    assert!(!message.contains("다시 켤") && !message.contains("멈") && !message.contains("FAKE-SECRET"), "{message}");
    let (again, _) = get(&f.app, "/api/trading/orderable?code=005930&side=buy&price=71000").await;
    assert_eq!(again, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(orderable_sends(&f), 2, "첫 거절 뒤에도 다음 요청이 키움으로 나간다");
}

const ORDERABLE_71000: &str = "/api/trading/orderable?code=005930&side=buy&price=71000";
const MARGIN: &str = "/api/system/orders/margin";

#[tokio::test]
async fn orderable_reads_kt00011_cash_and_margin() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.orderable_replies.lock().unwrap().insert("71000".into(), cash_600k_margin_1_5m());
    let (status, orderable) = get(&f.app, ORDERABLE_71000).await;
    assert_eq!(status, StatusCode::OK, "{orderable}");
    let expected = json!({
        "policy": "cash_only", "amount": 600_000, "quantity": 8, "cashAmount": 600_000, "cashQuantity": 8,
        "marginAmount": 1_500_000, "marginQuantity": 21, "deposit": 1_200_000, "unpaid": 50_000,
        "stockRate": 40.0, "accountRate": 40.0, "appliedRate": 40.0, "code": "005930", "side": "buy", "price": 71_000
    });
    for (key, value) in expected.as_object().unwrap() {
        assert_eq!(&orderable[key], value, "{key}: {orderable}");
    }
    let orderable_sends: Vec<_> = f.fake.sent().iter().filter(|s| s.api_id == Endpoint::Trading(TradingApiId::Kt00011)).map(|s| serde_json::from_str::<Value>(&s.body).unwrap()).collect();
    assert_eq!(orderable_sends, [json!({"stk_cd": "005930", "uv": "71000"})], "kt00011을 한 번만 보낸다");
    assert_eq!(trading_sends(&f.fake).iter().filter(|id| id.ends_with("00010")).count(), 0, "주문인출가능금액 조회는 나가지 않는다");

    assert_eq!(call(&f.app, "PUT", MARGIN, Some(json!({"policy": "allow_margin"}))).await.0, StatusCode::OK);
    let (_, allowed) = get(&f.app, ORDERABLE_71000).await;
    assert_eq!((allowed["policy"].clone(), allowed["amount"].clone(), allowed["quantity"].clone(), allowed["cashAmount"].clone()), (json!("allow_margin"), json!(1_500_000), json!(21), json!(600_000)));
}

#[tokio::test]
async fn unknown_applied_rate_reads_as_no_margin_limit() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    assert_eq!(call(&f.app, "PUT", MARGIN, Some(json!({"policy": "allow_margin"}))).await.0, StatusCode::OK);
    for applied in ["70.00%", "", "n/a", "%"] {
        f.orderable_replies.lock().unwrap().insert("71000".into(), orderable_reply(json!({"aplc_rt": applied})));
        let (_, orderable) = get(&f.app, ORDERABLE_71000).await;
        assert_eq!((orderable["marginAmount"].clone(), orderable["marginQuantity"].clone(), orderable["amount"].clone()), (Value::Null, Value::Null, json!(1_000_000)), "aplc_rt={applied:?}: {orderable}");
        assert_eq!(orderable["appliedRate"], if applied == "70.00%" { json!(70.0) } else { Value::Null }, "{applied:?}");
    }
}

#[tokio::test]
async fn negative_amounts_read_as_zero() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.orderable_replies.lock().unwrap().insert("71000".into(), orderable_reply(json!({
        "min_ord_alow_amt": "-000000000000500", "min_ord_alowq": "-000000000000001",
        "profa_40ord_alow_amt": "-000000000002500", "profa_40ord_alowq": "-000000000000002",
        "entr": "-000000000001000", "uncla": "-000000000000010"
    })));
    let (status, orderable) = get(&f.app, ORDERABLE_71000).await;
    assert_eq!(status, StatusCode::OK, "{orderable}");
    for key in ["amount", "quantity", "cashAmount", "cashQuantity", "marginAmount", "marginQuantity", "deposit", "unpaid"] {
        assert_eq!(orderable[key], json!(0), "{key}: {orderable}");
    }
}

#[tokio::test]
async fn margin_policy_defaults_to_cash_only_and_survives_reenable() {
    let f = fixture().await;
    assert_eq!(get(&f.app, MARGIN).await, (StatusCode::OK, json!({"policy": "cash_only"})), "꺼져 있으면 cash_only");
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "cash_only"}), "저장된 값이 없으면 cash_only");
    assert_eq!(call(&f.app, "PUT", MARGIN, Some(json!({"policy": "allow_margin"}))).await, (StatusCode::OK, json!({"policy": "allow_margin"})));
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "allow_margin"}));
    assert_eq!(call(&f.app, "PUT", "/api/system/orders", Some(json!({"enabled": false}))).await.0, StatusCode::OK);
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "cash_only"}), "꺼져 있는 동안은 cash_only로 보인다");
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "allow_margin"}), "다시 켜도 저장된 정책이 남는다");
    assert_eq!(call(&f.app, "PUT", MARGIN, Some(json!({"policy": "cash_only"}))).await.1, json!({"policy": "cash_only"}));
    assert_eq!(call(&f.app, "PUT", MARGIN, Some(json!({"policy": "bogus"}))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "cash_only"}));
}

#[tokio::test]
async fn margin_policy_write_refused_when_orders_off() {
    let f = fixture().await;
    let (status, body) = call(&f.app, "PUT", MARGIN, Some(json!({"policy": "allow_margin"}))).await;
    assert_eq!((status, body["error"]["reason"].clone()), (StatusCode::CONFLICT, json!("orders_off")), "{body}");
    assert_eq!(get(&f.app, MARGIN).await.1, json!({"policy": "cash_only"}));
    assert!(f.fake.sent().is_empty(), "꺼져 있으면 키움 전송이 없다: {:?}", f.fake.sent().iter().map(|s| s.api_id).collect::<Vec<_>>());
}

#[tokio::test]
async fn a_row_of_another_account_is_refused() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    assert_eq!(get(&f.app, "/api/trading/open-orders").await.0, StatusCode::OK);
    *f.rows_account.lock().unwrap() = Some(OTHER_ACCOUNT.to_owned());
    let (code, body) = get(&f.app, "/api/trading/open-orders").await;
    assert_eq!((code, body["error"]["reason"].clone()), (StatusCode::SERVICE_UNAVAILABLE, json!("protocol")));
    assert!(!body.to_string().contains(OTHER_ACCOUNT));
}

#[tokio::test]
async fn orderable_validates_its_query_before_asking_kiwoom() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    let sent = f.fake.sent().len();
    for uri in ["/api/trading/orderable", "/api/trading/orderable?code=005930&side=hold&price=1", "/api/trading/orderable?code=005930&side=buy&price=0", "/api/trading/orderable?code=abc&side=buy&price=1", "/api/trading/orderable?code=005930&side=sell&price=-1"] {
        assert_eq!(get(&f.app, uri).await.0, StatusCode::BAD_REQUEST, "{uri}");
    }
    assert_eq!(f.fake.sent().len(), sent);
}

#[tokio::test]
async fn account_events_for_the_confirmed_account_tell_the_browser_the_account_changed() {
    let f = fixture().await;
    let mut changes = f.state.accounts.market().await.subscribe_changes();
    f.feed.emit(AccountEvent { kind: AccountKind::OrderFill, account: Secret::new(ACCOUNT.into()), fill: None });
    tokio::task::yield_now().await;
    assert!(changes.try_recv().is_err(), "꺼져 있으면 알리지 않는다");

    let (_, enabled) = enable(&f.app, "01").await;
    let account_ref = enabled["accountRef"].as_str().unwrap().to_owned();
    let sent = f.fake.sent().len();
    f.feed.emit(AccountEvent { kind: AccountKind::Balance, account: Secret::new(OTHER_ACCOUNT.into()), fill: None });
    f.feed.emit(AccountEvent { kind: AccountKind::OrderFill, account: Secret::new(ACCOUNT.into()), fill: Some(AccountFill { order_no: Some("0000001".into()), quantity: Some(3), cumulative_quantity: Some(5) }) });
    let changed = tokio::time::timeout(Duration::from_secs(5), changes.recv()).await.unwrap().unwrap();
    assert_eq!(changed.account_ref, account_ref);
    assert_eq!(changed.fill, Some(crate::api::TradingFillNotice { order_no: Some("0000001".into()), quantity: Some(3), cumulative_quantity: Some(5) }));
    assert!(changes.try_recv().is_err(), "다른 계좌의 이벤트는 알리지 않는다");
    assert_eq!(f.fake.sent().len(), sent, "이벤트만으로는 아무것도 조회하지 않는다");
}

async fn direct_trading(latency: Duration, store: SwitchStore) -> (Arc<Trading>, Arc<FakeTransport>, AccountFeed, Clock, tempfile::TempDir) {
    direct_trading_spaced(latency, Duration::ZERO, store).await
}

async fn direct_trading_spaced(latency: Duration, spacing: Duration, store: SwitchStore) -> (Arc<Trading>, Arc<FakeTransport>, AccountFeed, Clock, tempfile::TempDir) {
    trading_of_account(ACCOUNT, latency, spacing, store).await
}

async fn trading_of_account(account: &'static str, latency: Duration, spacing: Duration, store: SwitchStore) -> (Arc<Trading>, Arc<FakeTransport>, AccountFeed, Clock, tempfile::TempDir) {
    let fake = Arc::new(FakeTransport::new(latency, move |sent| if sent.api_id == Endpoint::ISSUE { token(1) } else { reply(sent, account, account) }));
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let rest = KiwoomRest::with_send_spacing(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), spacing);
    rest.set_access(Access::Open);
    let (stream, _desired) = KiwoomStream::detached();
    let feed = stream.account_feed();
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    (Trading::new(rest, clock.clone(), store, feed.clone(), db, Arc::new(SymbolDirectory::default())), fake, feed, clock, dir)
}

fn confirm(tail: &str) -> OrdersSwitchInput {
    OrdersSwitchInput { enabled: true, confirm_account_tail: Some(tail.into()), key_id: None }
}

#[tokio::test]
async fn an_off_switch_stops_a_read_that_is_already_in_flight() {
    let (trading, fake, _feed, clock, _dir) = direct_trading(Duration::from_millis(150), SwitchStore::memory()).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    clock.jump(120);
    let sent = trading_sends(&fake).len();
    let reading = tokio::spawn({
        let trading = trading.clone();
        async move { trading.balance().await }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    trading.set_enabled(OrdersSwitchInput { enabled: false, confirm_account_tail: None, key_id: None }).await.unwrap();
    let outcome = reading.await.unwrap();
    assert!(matches!(outcome, Err(TradingError::Off)), "{outcome:?}");
    assert_eq!(trading_sends(&fake)[sent..], ["ka00001"], "끈 뒤에는 잔고 TR이 나가지 않는다");
}

#[tokio::test]
async fn realtime_registration_follows_the_switch_file_even_when_it_changes_behind_the_servers_back() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state").join("orders.json");
    let store = || SwitchStore::file(PrivateFile::new(path.clone()), crate::api::KiwoomEnvironment::Real);
    let (trading, _fake, feed, _clock, _dir) = direct_trading(Duration::ZERO, store()).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    assert!(feed.wanted());

    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(trading.status().await.state, crate::api::OrdersState::FileUnusable);
    assert!(!feed.wanted(), "파일이 열려 있으면 00·04를 해지한다");

    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(trading.status().await.state, crate::api::OrdersState::On);
    assert!(feed.wanted());
    let fixed = crate::kiwoom::key_file::KeyId::parse(super::service::FIXED_KEY_ID).unwrap();
    let mut record = store().load(&fixed).unwrap().unwrap();
    record.enabled = false;
    store().save(&fixed, &record).unwrap();
    assert_eq!(trading.status().await.state, crate::api::OrdersState::Off);
    assert!(!feed.wanted(), "파일이 꺼짐으로 바뀌면 00·04를 해지한다");
}

#[tokio::test]
async fn enabling_while_a_stale_verification_is_in_flight_does_not_lock_the_new_account() {
    let (trading, _fake, _feed, clock, _dir) = direct_trading(Duration::from_millis(150), SwitchStore::memory()).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    clock.jump(120);
    let reading = tokio::spawn({
        let trading = trading.clone();
        async move { trading.balance().await.map(drop) }
    });
    tokio::time::sleep(Duration::from_millis(30)).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    reading.await.unwrap().unwrap();
    assert_eq!(trading.status().await.state, crate::api::OrdersState::On);
}

#[tokio::test]
async fn an_off_switch_stops_a_read_that_is_still_queued_behind_the_send_spacing() {
    let (trading, fake, _feed, clock, _dir) = direct_trading_spaced(Duration::ZERO, Duration::from_millis(150), SwitchStore::memory()).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    clock.jump(120);
    let sent = trading_sends(&fake).len();
    let reading = tokio::spawn({
        let trading = trading.clone();
        async move { trading.balance().await.map(drop) }
    });
    tokio::time::sleep(Duration::from_millis(40)).await;
    trading.set_enabled(OrdersSwitchInput { enabled: false, confirm_account_tail: None, key_id: None }).await.unwrap();
    let outcome = reading.await.unwrap();
    assert!(matches!(outcome, Err(TradingError::Off)), "{outcome:?}");
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(trading_sends(&fake)[sent..], Vec::<&str>::new(), "대기열에 있던 요청도 끈 뒤에는 나가지 않는다");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_realtime_registration_matches_the_switch_right_after_every_change_even_with_readers_running() {
    let dir = tempfile::tempdir().unwrap();
    let (trading, _fake, feed, _clock, _dir) = direct_trading(Duration::ZERO, SwitchStore::file(PrivateFile::new(dir.path().join("state").join("orders.json")), crate::api::KiwoomEnvironment::Real)).await;
    trading.set_enabled(confirm("01")).await.unwrap();
    let running = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let readers: Vec<_> = (0..3)
        .map(|_| {
            let (trading, running) = (trading.clone(), running.clone());
            tokio::spawn(async move {
                while running.load(std::sync::atomic::Ordering::SeqCst) {
                    trading.status().await;
                }
            })
        })
        .collect();
    for round in 0..300 {
        trading.set_enabled(OrdersSwitchInput { enabled: false, confirm_account_tail: None, key_id: None }).await.unwrap();
        assert!(!feed.wanted(), "끈 직후 {round}번째");
        trading.set_enabled(confirm("01")).await.unwrap();
        assert!(feed.wanted(), "켠 직후 {round}번째");
    }
    running.store(false, std::sync::atomic::Ordering::SeqCst);
    for reader in readers {
        reader.await.unwrap();
    }
}

const ACCOUNT_NUMBER_URI: &str = "/api/trading/account-number";

#[tokio::test]
async fn the_account_number_query_returns_the_confirmed_number_uncached_and_keeps_it_out_of_logs_and_other_responses() {
    let logs = Logs::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).with_max_level(tracing::Level::TRACE).finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    let sent = trading_sends(&f.fake).len();
    let response = f.app.clone().oneshot(Request::builder().method("GET").uri(ACCOUNT_NUMBER_URI).header("host", HOST).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body, json!({"accountNumber": ACCOUNT}));
    assert_eq!(trading_sends(&f.fake).len(), sent, "확인된 계좌는 다시 묻지 않는다");
    let mut others = vec![get(&f.app, "/api/system/orders").await.1];
    for uri in READS {
        others.push(get(&f.app, uri).await.1);
    }
    let others = others.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    assert!(!others.contains(ACCOUNT), "다른 조회 응답에 계좌번호가 있다");
    assert!(!logs.text().contains(ACCOUNT), "서버 로그에 계좌번호가 있다");
    assert!(!logs.text().is_empty(), "로그를 실제로 수집했다");
}

#[tokio::test]
async fn the_account_number_query_after_the_verification_expired_asks_kiwoom_once_more() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.clock.jump(120);
    let sent = trading_sends(&f.fake).len();
    let (code, body) = get(&f.app, ACCOUNT_NUMBER_URI).await;
    assert_eq!((code, body), (StatusCode::OK, json!({"accountNumber": ACCOUNT})));
    assert_eq!(trading_sends(&f.fake)[sent..], ["ka00001"]);
}

#[tokio::test]
async fn the_account_number_query_fails_closed_without_asking_kiwoom_when_orders_are_off() {
    let f = fixture().await;
    let (code, body) = get(&f.app, ACCOUNT_NUMBER_URI).await;
    assert_eq!((code, body["error"]["reason"].clone()), (StatusCode::CONFLICT, json!("orders_off")));
    assert!(body.get("accountNumber").is_none());
    assert!(f.fake.sent().is_empty(), "꺼져 있으면 키움에 아무것도 보내지 않는다");
}

#[tokio::test]
async fn the_account_number_query_refuses_a_changed_account() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.clock.jump(120);
    *f.account.lock().unwrap() = OTHER_ACCOUNT.to_owned();
    let (code, body) = get(&f.app, ACCOUNT_NUMBER_URI).await;
    assert_eq!((code, body["error"]["reason"].clone()), (StatusCode::CONFLICT, json!("account_changed")));
    assert!(!body.to_string().contains(OTHER_ACCOUNT) && !body.to_string().contains(ACCOUNT));
    let sent = trading_sends(&f.fake).len();
    assert_eq!(get(&f.app, ACCOUNT_NUMBER_URI).await.0, StatusCode::CONFLICT);
    assert_eq!(trading_sends(&f.fake).len(), sent, "막힌 뒤에는 다시 묻지 않는다");
}

#[tokio::test]
async fn the_account_number_query_needs_a_connected_link() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.clock.jump(120);
    f.state.rest.set_access(Access::Closed);
    let sent = f.fake.sent().len();
    let (code, body) = get(&f.app, ACCOUNT_NUMBER_URI).await;
    assert_eq!((code, body["error"]["reason"].clone()), (StatusCode::SERVICE_UNAVAILABLE, json!("not_connected")));
    assert_eq!(f.fake.sent().len(), sent);
}

#[tokio::test]
async fn the_account_number_query_refuses_a_foreign_host() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    let response = f.app.clone().oneshot(Request::builder().method("GET").uri(ACCOUNT_NUMBER_URI).header("host", "evil.example:7777").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = String::from_utf8_lossy(&response.into_body().collect().await.unwrap().to_bytes()).into_owned();
    assert!(!body.contains(ACCOUNT), "낯선 Host의 요청에 번호가 나갔다: {body}");
}

const EIGHT_DIGIT_EXAMPLE: &str = "1234567810";

#[tokio::test]
async fn the_account_tail_is_the_last_two_of_the_eight_digits_users_know() {
    let f = fixture().await;
    *f.account.lock().unwrap() = EIGHT_DIGIT_EXAMPLE.to_owned();
    let (code, check) = call(&f.app, "POST", "/api/system/orders/check-account", Some(json!({}))).await;
    assert_eq!((code, check), (StatusCode::OK, json!({"broker": "kiwoom", "accountTail": "78"})));

    let (code, body) = enable(&f.app, "10").await;
    assert_eq!(code, StatusCode::BAD_REQUEST, "상품 구분 두 자리는 맞지 않는다: {body}");
    assert!(!f.feed.wanted());

    let (code, on) = enable(&f.app, "78").await;
    assert_eq!(code, StatusCode::OK, "{on}");
    let status: OrdersStatus = serde_json::from_value(on).unwrap();
    assert_eq!((status.state, status.account_tail.as_deref()), (crate::api::OrdersState::On, Some("78")));
}

fn legacy_switch_store(dir: &std::path::Path) -> (SwitchStore, std::path::PathBuf) {
    let path = dir.join("state").join("orders.json");
    (SwitchStore::file(PrivateFile::new(path.clone()), crate::api::KiwoomEnvironment::Real), path)
}

async fn enable_then_rewrite_as_legacy(path: &std::path::Path) {
    let (trading, ..) = direct_trading_with_example(SwitchStore::file(PrivateFile::new(path.to_owned()), crate::api::KiwoomEnvironment::Real)).await;
    trading.set_enabled(confirm("78")).await.unwrap();
    let text = std::fs::read_to_string(path).unwrap();
    let legacy = text.replace("\"accountNumberTail\":\"78\"", "\"accountTail\":\"10\"");
    assert_ne!(text, legacy, "{text}");
    std::fs::write(path, legacy).unwrap();
}

async fn direct_trading_with_example(store: SwitchStore) -> (Arc<Trading>, Arc<FakeTransport>, AccountFeed, Clock, tempfile::TempDir) {
    trading_of_account(EIGHT_DIGIT_EXAMPLE, Duration::ZERO, Duration::ZERO, store).await
}

#[tokio::test]
async fn a_switch_record_from_before_the_eight_digit_tail_shows_no_tail_until_the_next_account_check() {
    let state = tempfile::tempdir().unwrap();
    let (store, path) = legacy_switch_store(state.path());
    enable_then_rewrite_as_legacy(&path).await;

    let (trading, fake, _feed, clock, _dir) = direct_trading_with_example(store).await;
    let status = trading.status().await;
    assert_eq!((status.state, status.account_tail), (crate::api::OrdersState::On, None), "옛 기록의 끝 2자리는 새 뜻이 아니라 보이지 않는다");

    trading.balance().await.unwrap();
    assert_eq!(trading.status().await.account_tail.as_deref(), Some("78"), "계좌 확인이 맞으면 새 끝 2자리로 채운다");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("\"accountNumberTail\":\"78\"") && !text.contains("\"accountTail\""), "{text}");
    assert!(!text.contains(EIGHT_DIGIT_EXAMPLE), "{text}");
    let sent = trading_sends(&fake).len();
    clock.jump(1);
    trading.balance().await.unwrap();
    assert_eq!(trading_sends(&fake)[sent..], ["kt00018"], "채운 뒤에는 계좌를 다시 묻지 않고 기록도 그대로다");
}

#[tokio::test]
async fn a_legacy_switch_record_is_not_filled_for_a_different_account() {
    let state = tempfile::tempdir().unwrap();
    let (store, path) = legacy_switch_store(state.path());
    enable_then_rewrite_as_legacy(&path).await;
    let before = std::fs::read_to_string(&path).unwrap();

    let (trading, ..) = trading_of_account(OTHER_ACCOUNT, Duration::ZERO, Duration::ZERO, store).await;
    let error = trading.balance().await.unwrap_err();
    assert!(matches!(error, TradingError::AccountChanged), "{error:?}");
    let status = trading.status().await;
    assert_eq!((status.state, status.account_tail), (crate::api::OrdersState::AccountChanged, None));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), before, "다른 계좌면 기록을 채우지 않는다");
}

#[tokio::test]
async fn a_legacy_switch_record_that_cannot_be_written_stays_unusable() {
    use std::os::unix::fs::PermissionsExt;
    let state = tempfile::tempdir().unwrap();
    let (store, path) = legacy_switch_store(state.path());
    enable_then_rewrite_as_legacy(&path).await;
    let before = std::fs::read_to_string(&path).unwrap();
    std::fs::set_permissions(path.parent().unwrap(), std::fs::Permissions::from_mode(0o755)).unwrap();

    let (trading, ..) = direct_trading_with_example(store).await;
    let error = trading.balance().await.unwrap_err();
    assert!(matches!(error, TradingError::FileUnusable(_)), "{error:?}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
}

#[tokio::test]
async fn changing_the_margin_policy_keeps_a_legacy_switch_record_usable() {
    let state = tempfile::tempdir().unwrap();
    let (store, path) = legacy_switch_store(state.path());
    enable_then_rewrite_as_legacy(&path).await;

    let (trading, ..) = direct_trading_with_example(store).await;
    trading.set_margin_policy(crate::api::OrdersMargin { policy: crate::api::MarginPolicy::AllowMargin }).await.unwrap();
    let status = trading.status().await;
    assert_eq!((status.state, status.account_tail), (crate::api::OrdersState::On, None));
    trading.balance().await.unwrap();
    assert_eq!(trading.status().await.account_tail.as_deref(), Some("78"));
}

#[tokio::test]
async fn credit_rows_are_sent_apart_and_an_unreadable_one_does_not_block_the_balance() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);

    let (_, balance) = get(&f.app, "/api/trading/balance").await;
    assert_eq!(balance["holdings"].as_array().unwrap().iter().map(|h| h["code"].clone()).collect::<Vec<_>>(), vec![json!("005930")]);
    assert_eq!(balance["creditHoldings"], json!([{"code": "000660", "name": "신용종목", "quantity": 5, "sellableQuantity": 5, "averagePrice": 1000, "currentPrice": 1000, "evaluationProfit": 0, "profitRateCenti": 0}]), "읽을 수 있는 신용 행만 따로 오고, 못 읽는 신용 행은 잔고를 막지 않는다");
}

#[tokio::test]
async fn an_unreadable_credit_row_does_not_block_a_sell() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);

    let (_, balance) = get(&f.app, "/api/trading/balance").await;
    assert_eq!(balance["creditHoldings"].as_array().map(Vec::len), Some(1), "{balance}");
    let req = Request::builder().method("POST").uri("/api/trading/commands/place").header("host", HOST).header("content-type", "application/json").header("x-vally-order", "1");
    let sell = json!({"commandId": "cmd-credit-sell", "code": "005930", "side": "sell", "quantity": 2, "price": 71_000});
    let resp = f.app.clone().oneshot(req.body(Body::from(sell.to_string())).unwrap()).await.unwrap();
    let command: Value = serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(command["state"], "accepted", "{command}");
}

async fn history_fixture(
    today: KstDate,
    on_kt00007: impl Fn(&str, Option<&str>) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> + Send + Sync + 'static,
) -> (Router, Arc<AppState>, Arc<FakeTransport>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
    history_fixture_with(today, dir, screener_store, on_kt00007).await
}

pub(super) async fn history_fixture_with(
    today: KstDate,
    dir: tempfile::TempDir,
    screener_store: crate::screener::store::Store,
    on_kt00007: impl Fn(&str, Option<&str>) -> Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError> + Send + Sync + 'static,
) -> (Router, Arc<AppState>, Arc<FakeTransport>, tempfile::TempDir) {
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |sent| {
        if sent.api_id == Endpoint::ISSUE {
            return token(1);
        }
        if sent.api_id == Endpoint::Trading(TradingApiId::Kt00007) {
            let body: Value = serde_json::from_str(&sent.body).unwrap();
            let ord_dt = body["ord_dt"].as_str().unwrap_or("");
            let next_key = sent.cont.as_deref();
            return on_kt00007(ord_dt, next_key);
        }
        reply(sent, ACCOUNT, ACCOUNT)
    }));
    let clock = Clock::fake(kst(today, 10, 0, 0));
    let rest = KiwoomRest::build(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), Duration::ZERO, crate::api::KiwoomEnvironment::Real);
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, receiver) = tokio::sync::mpsc::channel(8);
    let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols: listed_symbols(), db, screener_store, stream: (stream, receiver), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
    rest.set_access(Access::Open);
    state.system.bound(HOST.parse().unwrap());
    let app = router(state.clone());
    assert_eq!(enable(&app, "01").await.0, StatusCode::OK);
    (app, state, fake, dir)
}

pub(super) fn kt00007_row(order_no: &str, code: &str, name: &str, side: &str, qty: u64, price: u64, time: &str) -> Value {
    json!({
        "ord_no": order_no,
        "stk_cd": format!("A{code}"),
        "stk_nm": name,
        "trde_tp": "보통",
        "io_tp_nm": if side == "buy" { "현금매수" } else { "현금매도" },
        "cntr_qty": format!("{qty:010}"),
        "cntr_uv": format!("{price:010}"),
        "ord_tm": time,
        "cnfm_tm": time,
        "dmst_stex_tp": "KRX",
    })
}

fn kt00007_dates_sent(fake: &FakeTransport) -> Vec<String> {
    fake.sent()
        .iter()
        .filter(|s| s.api_id == Endpoint::Trading(TradingApiId::Kt00007))
        .map(|s| serde_json::from_str::<Value>(&s.body).unwrap()["ord_dt"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn executions_history_fetches_past_days_with_continuation_caches_closed_days_and_refreshes_today() {
    let today = KstDate::new(2026, 11, 9).unwrap();
    let today_qty = Arc::new(Mutex::new(3u64));
    let qty_ref = today_qty.clone();
    let (app, _state, fake, _dir) = history_fixture(today, move |ord_dt, next_key| {
        match (ord_dt, next_key) {
            ("20261102", None) => ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0010001", "005930", "삼성전자", "buy", 10, 70_000, "09:05:00")], "return_code": 0, "return_msg": "정상"}),
                Some("PAGE2"),
            ),
            ("20261102", Some("PAGE2")) => ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0010002", "005930", "삼성전자", "sell", 10, 72_000, "09:20:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            ),
            ("20261105", None) => ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0020001", "000660", "SK하이닉스", "buy", 5, 200_000, "10:15:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            ),
            ("20261109", None) => {
                let qty = *qty_ref.lock().unwrap();
                ok(
                    json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0030001", "005930", "삼성전자", "buy", qty, 71_000, "09:30:02")], "return_code": 0, "return_msg": "정상"}),
                    None,
                )
            }
            _ => ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None),
        }
    })
    .await;

    let (status, first) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["today"], "2026-11-09");
    assert_eq!(first["pendingDays"], 0);
    let days = first["days"].as_array().unwrap();
    assert_eq!(days.iter().map(|d| d["day"].as_str().unwrap()).collect::<Vec<_>>(), vec!["2026-11-02", "2026-11-05", "2026-11-09"]);
    assert_eq!(days[0]["executions"].as_array().unwrap().len(), 2);
    assert_eq!(days[2]["executions"][0]["quantity"], 3);

    let first_dates = kt00007_dates_sent(&fake);
    assert!(!first_dates.iter().any(|d| d == "20261107" || d == "20261108"), "주말은 조회하지 않는다: {first_dates:?}");
    assert_eq!(first_dates.iter().filter(|d| d.as_str() == "20261102").count(), 2, "연속조회 페이지를 이어 받는다");

    let before_second = kt00007_dates_sent(&fake).len();
    *today_qty.lock().unwrap() = 7;
    let (status, second) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_eq!(second["days"][2]["executions"][0]["quantity"], 7);
    assert_eq!(kt00007_dates_sent(&fake)[before_second..], vec!["20261109"], "마감된 과거일은 SQLite에서 읽고 당일만 다시 조회한다");

    let before_past_only = kt00007_dates_sent(&fake).len();
    let (status, past_only) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-06").await;
    assert_eq!(status, StatusCode::OK, "{past_only}");
    assert_eq!(past_only["days"].as_array().unwrap().len(), 2);
    let (status, single_past) = get(&app, "/api/trading/executions?date=2026-11-05").await;
    assert_eq!(status, StatusCode::OK, "{single_past}");
    assert_eq!(single_past["day"], "2026-11-05");
    assert_eq!(single_past["executions"][0]["code"], "000660");
    assert_eq!(kt00007_dates_sent(&fake).len(), before_past_only, "확정된 과거일 재조회는 키움 TR을 보내지 않는다");
}

#[tokio::test]
async fn executions_history_chunks_long_kiwoom_ranges_and_stops_on_business_rejected_cutoff() {
    let today = KstDate::new(2026, 11, 9).unwrap();
    let (app, _state, _fake, _dir) = history_fixture(today, move |ord_dt, _| {
        if ord_dt < "20260825" {
            return ok(json!({"return_code": 20, "return_msg": "[2000](500001:조회 가능 기간 초과)"}), None);
        }
        if ord_dt == "20260828" || ord_dt == "20261109" {
            return ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0040001", "005930", "삼성전자", "buy", 2, 70_000, "09:10:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            );
        }
        ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None)
    })
    .await;

    let (status, chunk1) = get(&app, "/api/trading/executions/history?from=2026-08-01&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{chunk1}");
    let pending1 = chunk1["pendingDays"].as_u64().unwrap();
    assert!(pending1 > 0, "한 번에 조회하는 거래일 수를 넘는 장기 구간은 나눠서 동기화한다: {chunk1}");

    let (status, chunk2) = get(&app, "/api/trading/executions/history?from=2026-08-01&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{chunk2}");
    assert_eq!(chunk2["pendingDays"], 0, "증권사 기간 제한(BusinessRejected)에 닿으면 오류 없이 중단한다: {chunk2}");
    let days: Vec<&str> = chunk2["days"].as_array().unwrap().iter().map(|d| d["day"].as_str().unwrap()).collect();
    assert_eq!(days, vec!["2026-08-28", "2026-11-09"]);
}

#[tokio::test]
async fn executions_history_continues_past_kiwoom_holidays_and_handles_weekend_and_holiday_today() {
    let holiday_today = KstDate::new(2026, 11, 9).unwrap();
    let (app, _state, fake, _dir) = history_fixture(holiday_today, move |ord_dt, _| {
        match ord_dt {
            "20261109" | "20261105" => ok(json!({"return_code": 20, "return_msg": "[2000](571489:장이 열리지 않는 날입니다)"}), None),
            "20261103" => ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0050001", "005930", "삼성전자", "buy", 4, 70_000, "09:15:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            ),
            _ => ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None),
        }
    })
    .await;

    let (status, body) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["pendingDays"], 0);
    let days: Vec<&str> = body["days"].as_array().unwrap().iter().map(|d| d["day"].as_str().unwrap()).collect();
    assert_eq!(days, vec!["2026-11-03"], "휴장일 571489 이후에도 이전 거래일을 계속 동기화한다");
    let before_retry = kt00007_dates_sent(&fake).len();
    let (status, _) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kt00007_dates_sent(&fake)[before_retry..], vec!["20261109"], "과거 휴장일 571489는 확정 캐시돼 재조회하지 않는다");

    let saturday = KstDate::new(2026, 11, 14).unwrap();
    let (sat_app, _sat_state, sat_fake, _sat_dir) = history_fixture(saturday, move |ord_dt, _| {
        match ord_dt {
            "20261114" => ok(json!({"return_code": 20, "return_msg": "[2000](571489:장이 열리지 않는 날입니다)"}), None),
            "20261113" => ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0060001", "005930", "삼성전자", "buy", 2, 71_000, "09:10:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            ),
            _ => ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None),
        }
    })
    .await;
    let (status, sat_body) = get(&sat_app, "/api/trading/executions/history?from=2026-11-12&to=2026-11-14").await;
    assert_eq!(status, StatusCode::OK, "{sat_body}");
    assert_eq!(sat_body["days"].as_array().unwrap().len(), 1);
    assert!(!kt00007_dates_sent(&sat_fake).contains(&"20261114".to_owned()), "토요일 당일은 kt00007을 호출하지 않는다");
}

#[tokio::test]
async fn executions_cutoff_persists_finalized_preserves_sqlite_rows_and_guards_stale_overwrites() {
    let today = KstDate::new(2026, 11, 9).unwrap();
    let (app, state, fake, _dir) = history_fixture(today, move |ord_dt, _| {
        if ord_dt <= "20261104" {
            return ok(json!({"return_code": 20, "return_msg": "[2000](500001:조회 가능 기간 초과)"}), None);
        }
        ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None)
    })
    .await;

    let account_ref = state.accounts.status(None).await.unwrap().account_ref.unwrap();
    let store = super::history::ExecutionHistoryStore::new(state.db.clone());
    let preserved_day = KstDate::new(2026, 11, 3).unwrap();
    let preserved_fill = crate::api::TradingExecution {
        order_no: "0070001".into(),
        code: "005930".into(),
        name: "삼성전자".into(),
        side: OrderSide::Buy,
        quantity: 6,
        price: 69_000,
        time: "09:05:00".into(),
        venue: crate::api::Venue::Nxt,
    };
    store.save_day(&account_ref, preserved_day, false, std::slice::from_ref(&preserved_fill), 100).await.unwrap();

    let (status, single) = get(&app, "/api/trading/executions?date=2026-11-03").await;
    assert_eq!(status, StatusCode::OK, "{single}");
    assert_eq!(single["executions"].as_array().unwrap().len(), 1, "보관 한도 초과 시 기존 SQLite 체결을 보존해 돌려준다");
    assert_eq!(single["executions"][0]["venue"], "nxt");

    let (status, forensics) = get(&app, "/api/trading/executions/forensics?date=20261103").await;
    assert_eq!(status, StatusCode::OK, "{forensics}");

    let (status, first_hist) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-06").await;
    assert_eq!(status, StatusCode::OK, "{first_hist}");
    assert_eq!(first_hist["pendingDays"], 0);
    assert_eq!(first_hist["days"][0]["day"], "2026-11-03");

    let sent_after_first = kt00007_dates_sent(&fake).len();
    let (status, second_hist) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-06").await;
    assert_eq!(status, StatusCode::OK, "{second_hist}");
    assert_eq!(kt00007_dates_sent(&fake).len(), sent_after_first, "기간 제한에 걸린 과거일은 확정 기록돼 재조회하지 않는다");

    let finalized_day = KstDate::new(2026, 10, 20).unwrap();
    store.save_day(&account_ref, finalized_day, true, std::slice::from_ref(&preserved_fill), 200).await.unwrap();
    store.save_day(&account_ref, finalized_day, false, &[], 300).await.unwrap();
    assert!(store.is_finalized(&account_ref, finalized_day).await.unwrap());
    assert_eq!(store.load_day(&account_ref, finalized_day).await.unwrap().len(), 1, "확정된 과거일은 이후 비확정 쓰기로 덮어쓰지 않는다");
}

#[tokio::test]
async fn executions_history_validates_query_and_respects_orders_off() {
    let f = fixture().await;
    let (status, body) = get(&f.app, "/api/trading/executions/history?from=2026-11-01&to=2026-11-09").await;
    assert_eq!((status, body["error"]["reason"].clone()), (StatusCode::CONFLICT, json!("orders_off")));
    assert!(f.fake.sent().is_empty());

    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    let sent = f.fake.sent().len();
    for bad in [
        "/api/trading/executions/history?from=2026-11-01",
        "/api/trading/executions/history?to=2026-11-09",
        "/api/trading/executions/history?from=2026-11-10&to=2026-11-01",
        "/api/trading/executions/history?from=not-a-date&to=2026-11-09",
        "/api/trading/executions/history?from=2010-01-01&to=2026-11-09",
        "/api/trading/executions?date=bad",
    ] {
        assert_eq!(get(&f.app, bad).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(f.fake.sent().len(), sent, "잘못된 쿼리는 키움에 요청을 보내지 않는다");
}

#[tokio::test]
async fn general_business_rejected_does_not_finalize_past_days_and_recovers_on_retry() {
    let today = KstDate::new(2026, 11, 9).unwrap();
    let reject = Arc::new(Mutex::new(true));
    let reject_flag = Arc::clone(&reject);
    let (app, state, _fake, _dir) = history_fixture(today, move |ord_dt, _| {
        if *reject_flag.lock().unwrap() && ord_dt <= "20261105" {
            return ok(json!({"return_code": 20, "return_msg": "[2000](599999:일시적 업무 거절)"}), None);
        }
        if ord_dt == "20261103" || ord_dt == "20261105" {
            return ok(
                json!({"acnt_ord_cntr_prps_dtl": [kt00007_row("0080001", "005930", "삼성전자", "buy", 3, 70_000, "09:20:00")], "return_code": 0, "return_msg": "정상"}),
                None,
            );
        }
        ok(json!({"acnt_ord_cntr_prps_dtl": [], "return_code": 0, "return_msg": "정상"}), None)
    })
    .await;

    let account_ref = state.accounts.status(None).await.unwrap().account_ref.unwrap();
    let store = super::history::ExecutionHistoryStore::new(state.db.clone());

    let (status, single_err) = get(&app, "/api/trading/executions?date=2026-11-05").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{single_err}");
    assert_eq!(single_err["error"]["reason"], "business_rejected");
    assert!(!store.is_finalized(&account_ref, KstDate::new(2026, 11, 5).unwrap()).await.unwrap());

    let (status, hist_err) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{hist_err}");
    assert_eq!(hist_err["error"]["reason"], "business_rejected");
    for d in [2u8, 3, 4, 5] {
        assert!(!store.is_finalized(&account_ref, KstDate::new(2026, 11, d).unwrap()).await.unwrap());
    }

    *reject.lock().unwrap() = false;
    let (status, recovered) = get(&app, "/api/trading/executions/history?from=2026-11-02&to=2026-11-09").await;
    assert_eq!(status, StatusCode::OK, "{recovered}");
    let days: Vec<&str> = recovered["days"].as_array().unwrap().iter().map(|d| d["day"].as_str().unwrap()).collect();
    assert_eq!(days, vec!["2026-11-03", "2026-11-05"]);
}

#[tokio::test]
async fn cancelling_enable_and_disable_mid_save_keeps_disk_and_feed_aligned() {
    use std::task::{Context, Poll};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state").join(super::switch::ORDER_SWITCH_FILE_NAME);
    let store = super::SwitchStore::file(crate::kiwoom::private_file::PrivateFile::new(path.clone()), crate::api::KiwoomEnvironment::Real);
    let (trading, _fake, feed, _clock, _dir) = direct_trading_with_example(store).await;
    let inspector = super::SwitchStore::file(crate::kiwoom::private_file::PrivateFile::new(path), crate::api::KiwoomEnvironment::Real);

    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let (proceed_tx, proceed_rx) = tokio::sync::oneshot::channel();
    let mut enable = Box::pin(trading.set_enabled_unless_taken(
        OrdersSwitchInput { enabled: true, confirm_account_tail: Some("78".into()), key_id: None },
        move |_| async move {
            let _ = ready_tx.send(());
            let _ = proceed_rx.await;
            None
        },
    ));
    let mut ready = Box::pin(ready_rx);
    tokio::select! {
        res = &mut enable => panic!("enable completed before commit gate: {res:?}"),
        res = &mut ready => res.unwrap(),
    }
    let _ = proceed_tx.send(());

    let waker = futures::task::noop_waker();
    let mut cx = Context::from_waker(&waker);
    assert!(matches!(enable.as_mut().poll(&mut cx), Poll::Pending));
    assert!(trading.switch_lock.try_lock().is_err());
    drop(enable);

    let _after_enable = trading.switch_lock.lock().await;
    assert_eq!(inspector.load(&trading.key).unwrap().map(|r| r.enabled), Some(true));
    assert!(trading.open.load(std::sync::atomic::Ordering::Acquire));
    assert!(feed.wanted());
    drop(_after_enable);

    let mut disable = Box::pin(trading.set_enabled(OrdersSwitchInput { enabled: false, confirm_account_tail: None, key_id: None }));
    assert!(matches!(disable.as_mut().poll(&mut cx), Poll::Pending));
    assert!(trading.switch_lock.try_lock().is_err());
    drop(disable);

    let _after_disable = trading.switch_lock.lock().await;
    assert_eq!(inspector.load(&trading.key).unwrap().map(|r| r.enabled), Some(false));
    assert!(!trading.open.load(std::sync::atomic::Ordering::Acquire));
    assert!(!feed.wanted());
}
