use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use domain::{KstDate, Market, StockCode, Symbol, SymbolInfo, SymbolKind};
use futures::future::BoxFuture;
use futures::StreamExt;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{OrdersSwitchInput, ServerMessage};
use server::app::{ApplicationInputs, application};
use server::clock::{Clock, kst};
use server::config::Secret;
use server::db::AppDb;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::screener::store::Store as ScreenerStore;
use server::symbols::{Directory, SymbolDirectory};
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tower::ServiceExt;

const HOST: &str = "127.0.0.1:4100";
const SAMSUNG: &str = "005930";
const ACCOUNT_NO: &str = "1234567801";
const ACCOUNT_TAIL: &str = "78";

struct ApiTransport;

impl ApiTransport {
    fn ok(body: Value) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() })
    }
}

impl Transport for ApiTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = req.api_id.as_str();
        Box::pin(async move {
            match api_id {
                "au10001" => Self::ok(json!({"token": "tok-api-pr5", "expires_dt": "20991231235959", "return_code": 0, "return_msg": "정상"})),
                "ka00001" => Self::ok(json!({"acctNo": ACCOUNT_NO, "return_code": 0, "return_msg": "정상"})),
                "ka10095" => Self::ok(json!({
                    "atn_stk_infr": [{"stk_cd": SAMSUNG, "cur_prc": "+50000", "base_pric": "49000"}],
                    "return_code": 0, "return_msg": "정상"
                })),
                "kt00011" => {
                    let amt = format!("{:015}", 5_000_000u64);
                    let qty = format!("{:015}", 100u64);
                    Self::ok(json!({
                        "stk_profa_rt": "100.00%", "profa_rt": "100.00%", "aplc_rt": "100.00%",
                        "min_ord_alow_amt": amt, "min_ord_alowq": qty,
                        "profa_20ord_alow_amt": amt, "profa_20ord_alowq": qty,
                        "profa_30ord_alow_amt": amt, "profa_30ord_alowq": qty,
                        "profa_40ord_alow_amt": amt, "profa_40ord_alowq": qty,
                        "profa_50ord_alow_amt": amt, "profa_50ord_alowq": qty,
                        "profa_60ord_alow_amt": amt, "profa_60ord_alowq": qty,
                        "profa_100ord_alow_amt": amt, "profa_100ord_alowq": qty,
                        "entr": amt, "uncla": "000000000000000",
                        "return_code": 0, "return_msg": "정상"
                    }))
                }
                other => panic!("예상하지 못한 키움 호출: {other}"),
            }
        })
    }
}

struct Harness {
    app: Router,
    state: Arc<AppState>,
    account_ref: String,
    _dir: tempfile::TempDir,
}

impl Harness {
    async fn start() -> Harness {
        Self::start_with_orders(true).await
    }

    async fn start_with_orders(enable_orders: bool) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let monday = KstDate::new(2026, 11, 30).unwrap();
        let clock = Clock::fake(kst(monday, 8, 30, 0));
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let screener_store = ScreenerStore::open(&dir.path().join("screener.duckdb")).unwrap();
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let rest = KiwoomRest::with_send_spacing(Arc::new(ApiTransport), auth, clock.clone(), Duration::ZERO);
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo {
            symbol: Symbol::Stock(StockCode::parse(SAMSUNG).unwrap()),
            name: "삼성전자".into(),
            kind: SymbolKind::Common,
            market: Market::Kospi,
            nxt_enabled: true,
        }]));
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, rx) = tokio::sync::mpsc::channel(16);
        let state = application(ApplicationInputs {
            rest,
            clock,
            symbols,
            db,
            screener_store,
            stream: (stream, rx),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        });
        state.rest.set_access(Access::Open);
        state.system.bound(HOST.parse().unwrap());
        let account_ref = if enable_orders {
            let switched = state
                .accounts
                .set_enabled(OrdersSwitchInput { key_id: None, enabled: true, confirm_account_tail: Some(ACCOUNT_TAIL.into()) })
                .await
                .unwrap();
            switched.account_ref.expect("계좌 참조가 발급된다")
        } else {
            String::new()
        };
        let app = router(state.clone());
        Harness { app, state, account_ref, _dir: dir }
    }

    async fn call(&self, method: &str, uri: &str, body: Option<Value>, headers: &[(&str, &str)]) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri).header("host", HOST);
        for (name, value) in headers {
            req = req.header(*name, *value);
        }
        let payload = match body {
            Some(value) => {
                req = req.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let resp = self.app.clone().oneshot(req.body(payload).unwrap()).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
        (status, parsed)
    }
}

fn valid_rule_body(account_ref: &str) -> Value {
    json!({
        "code": SAMSUNG,
        "accountRef": account_ref,
        "basis": "amount",
        "amountWon": 120_000,
        "carryEnabled": true,
        "cycle": "daily",
        "atMinute": 545,
        "orderKind": "market",
        "priceCapWon": null,
        "enabled": true
    })
}

#[tokio::test]
async fn accumulate_crud_mode_switch_dry_run_settings_and_runs_pagination() {
    let h = Harness::start().await;

    let (status, overview) = h.call("GET", "/api/accumulate", None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(overview["settings"]["paused"], false);
    assert_eq!(overview["settings"]["dailyLimitWon"], 1_000_000);
    assert_eq!(overview["rules"].as_array().unwrap().len(), 0);
    assert_eq!(overview["accounts"].as_array().unwrap().len(), 1);
    assert_eq!(overview["todaySpentWon"], 0);
    assert_eq!(overview["monthFilledWon"], 0);

    let (status, created) = h.call("POST", "/api/accumulate/rules", Some(valid_rule_body(&h.account_ref)), &[]).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let rule_id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["mode"], "dry_run");
    assert_eq!(created["symbolName"], "삼성전자");
    assert!(created["nextRunAt"].as_i64().is_some());

    let mut edit_body = valid_rule_body(&h.account_ref);
    edit_body["cycle"] = json!("monthly");
    edit_body["monthDay"] = Value::Null;
    edit_body["atMinute"] = json!(600);
    let (status, edited) = h.call("PUT", &format!("/api/accumulate/rules/{rule_id}"), Some(edit_body), &[]).await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["cycle"], "monthly");
    assert_eq!(edited["monthDay"], Value::Null);
    assert_eq!(edited["atMinute"], 600);

    let mut wrong_mode_edit = valid_rule_body(&h.account_ref);
    wrong_mode_edit["mode"] = json!("live");
    let (status, _) = h.call("PUT", &format!("/api/accumulate/rules/{rule_id}"), Some(wrong_mode_edit), &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _) = h.call("PUT", &format!("/api/accumulate/rules/{rule_id}/mode"), Some(json!({"mode": "live", "confirmLive": true})), &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _) = h
        .call(
            "PUT",
            &format!("/api/accumulate/rules/{rule_id}/mode"),
            Some(json!({"mode": "live", "confirmLive": false})),
            &[("x-vally-order", "1")],
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    h.state
        .accumulate
        .store()
        .apply_scheduled_progress(&rule_id, 5, server::accumulate::Won(250_000), Some(server::accumulate::Won(15_000)), 100)
        .await
        .unwrap();

    let (status, live_rule) = h
        .call(
            "PUT",
            &format!("/api/accumulate/rules/{rule_id}/mode"),
            Some(json!({"mode": "live", "confirmLive": true})),
            &[("x-vally-order", "1")],
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{live_rule}");
    assert_eq!(live_rule["mode"], "live");
    assert_eq!(live_rule["totalQuantity"], 0);
    assert_eq!(live_rule["totalCostWon"], 0);
    assert_eq!(live_rule["carryWon"], 15_000);

    let mut live_edit = valid_rule_body(&h.account_ref);
    live_edit["atMinute"] = json!(605);
    let (status, _) = h.call("PUT", &format!("/api/accumulate/rules/{rule_id}"), Some(live_edit.clone()), &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let unchanged = h.state.accumulate.store().get_rule(&rule_id).await.unwrap().unwrap();
    assert_eq!(unchanged.at_minute.minutes(), 600);

    let (status, live_edited) = h
        .call(
            "PUT",
            &format!("/api/accumulate/rules/{rule_id}"),
            Some(live_edit),
            &[("x-vally-order", "1")],
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{live_edited}");
    assert_eq!(live_edited["mode"], "live");
    assert_eq!(live_edited["atMinute"], 605);

    let (status, dry1) = h.call("POST", &format!("/api/accumulate/rules/{rule_id}/dry-run"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::OK, "{dry1}");
    assert_eq!(dry1["trigger"], "manual");
    assert_eq!(dry1["outcome"], "dry_run");
    assert_eq!(dry1["symbolName"], "삼성전자");
    assert_eq!(dry1["quantity"], 2);

    let (status, dry2) = h.call("POST", &format!("/api/accumulate/rules/{rule_id}/dry-run"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::OK, "{dry2}");
    let (status, dry3) = h.call("POST", &format!("/api/accumulate/rules/{rule_id}/dry-run"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::OK, "{dry3}");

    let (status, page1) = h.call("GET", &format!("/api/accumulate/runs?rule={rule_id}&outcome=dry_run&limit=2"), None, &[]).await;
    assert_eq!(status, StatusCode::OK, "{page1}");
    assert_eq!(page1["runs"].as_array().unwrap().len(), 2);
    let before = page1["nextBeforeId"].as_i64().expect("다음 페이지 커서가 있다");

    let (status, page2) = h
        .call("GET", &format!("/api/accumulate/runs?rule={rule_id}&outcome=dry_run&before={before}&limit=2"), None, &[])
        .await;
    assert_eq!(status, StatusCode::OK, "{page2}");
    assert_eq!(page2["runs"].as_array().unwrap().len(), 1);
    assert_eq!(page2["nextBeforeId"], Value::Null);

    let (status, settings) = h.call("PUT", "/api/accumulate/settings", Some(json!({"paused": true, "dailyLimitWon": 2_500_000})), &[]).await;
    assert_eq!(status, StatusCode::OK, "{settings}");
    assert_eq!(settings["paused"], true);
    assert_eq!(settings["dailyLimitWon"], 2_500_000);

    let (status, _) = h.call("DELETE", &format!("/api/accumulate/rules/{rule_id}"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = h.call("DELETE", &format!("/api/accumulate/rules/{rule_id}"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, kept) = h.call("GET", &format!("/api/accumulate/runs?rule={rule_id}"), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kept["runs"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn validation_errors_live_create_guard_and_write_guard() {
    let h = Harness::start().await;

    let mut low_time = valid_rule_body(&h.account_ref);
    low_time["atMinute"] = json!(544);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(low_time), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut high_time = valid_rule_body(&h.account_ref);
    high_time["atMinute"] = json!(916);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(high_time), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut empty_weekdays = valid_rule_body(&h.account_ref);
    empty_weekdays["cycle"] = json!("weekly");
    empty_weekdays["weekdays"] = json!([]);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(empty_weekdays), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut bad_month_day = valid_rule_body(&h.account_ref);
    bad_month_day["cycle"] = json!("monthly");
    bad_month_day["monthDay"] = json!(29);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(bad_month_day), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut low_amount = valid_rule_body(&h.account_ref);
    low_amount["amountWon"] = json!(999);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(low_amount), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut zero_qty = valid_rule_body(&h.account_ref);
    zero_qty["basis"] = json!("quantity");
    zero_qty["quantity"] = json!(0);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(zero_qty), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut zero_cap = valid_rule_body(&h.account_ref);
    zero_cap["priceCapWon"] = json!(0);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(zero_cap), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut live_no_header = valid_rule_body(&h.account_ref);
    live_no_header["mode"] = json!("live");
    live_no_header["confirmLive"] = json!(true);
    assert_eq!(h.call("POST", "/api/accumulate/rules", Some(live_no_header.clone()), &[]).await.0, StatusCode::BAD_REQUEST);

    let mut live_no_confirm = valid_rule_body(&h.account_ref);
    live_no_confirm["mode"] = json!("live");
    live_no_confirm["confirmLive"] = json!(false);
    assert_eq!(
        h.call("POST", "/api/accumulate/rules", Some(live_no_confirm), &[("x-vally-order", "1")]).await.0,
        StatusCode::BAD_REQUEST
    );

    let (status, live_created) = h.call("POST", "/api/accumulate/rules", Some(live_no_header), &[("x-vally-order", "1")]).await;
    assert_eq!(status, StatusCode::OK, "{live_created}");
    assert_eq!(live_created["mode"], "live");

    let (status, _) = h
        .call("POST", "/api/accumulate/rules", Some(valid_rule_body(&h.account_ref)), &[("origin", "https://evil.example")])
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    assert_eq!(h.call("GET", "/api/accumulate/runs?outcome=bogus", None, &[]).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(h.call("GET", "/api/accumulate/runs?limit=201", None, &[]).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(h.call("GET", "/api/accumulate/runs?before=0", None, &[]).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn websocket_forwards_accumulate_changed_and_run_recorded() {
    let h = Harness::start().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_task = tokio::spawn(axum::serve(listener, h.app.clone()).into_future());

    let (mut ws, _) = connect_async(format!("ws://{addr}/api/ws")).await.unwrap();

    let (status, created) = h.call("POST", "/api/accumulate/rules", Some(valid_rule_body(&h.account_ref)), &[]).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let rule_id = created["id"].as_str().unwrap().to_owned();

    let mut saw_changed = false;
    let mut saw_run = false;

    let (status, _) = h.call("POST", &format!("/api/accumulate/rules/{rule_id}/dry-run"), Some(json!({})), &[]).await;
    assert_eq!(status, StatusCode::OK);

    tokio::time::timeout(Duration::from_secs(5), async {
        while !(saw_changed && saw_run) {
            let Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text))) = ws.next().await else { continue };
            let Ok(msg) = serde_json::from_str::<ServerMessage>(&text) else { continue };
            match msg {
                ServerMessage::AccumulateChanged => saw_changed = true,
                ServerMessage::AccumulateRunRecorded { run } if run.rule_id == rule_id => saw_run = true,
                _ => {}
            }
        }
    })
    .await
    .expect("WebSocket에서 accumulate 이벤트를 받지 못했다");

    assert!(saw_changed);
    assert!(saw_run);
    server_task.abort();
}

#[tokio::test]
async fn key_id_account_ref_is_canonicalized_on_mode_switch_and_rule_update() {
    let h = Harness::start_with_orders(false).await;

    let accounts = h.state.accounts.listing().await;
    assert_eq!(accounts.len(), 1);
    let key_id = accounts[0].key_id.clone();
    assert!(accounts[0].account_ref.is_none());

    let (status, created_for_mode) = h.call("POST", "/api/accumulate/rules", Some(valid_rule_body(&key_id)), &[]).await;
    assert_eq!(status, StatusCode::OK, "{created_for_mode}");
    assert_eq!(created_for_mode["accountRef"], key_id);
    let mode_rule_id = created_for_mode["id"].as_str().unwrap().to_owned();

    let (status, created_for_edit) = h.call("POST", "/api/accumulate/rules", Some(valid_rule_body(&key_id)), &[]).await;
    assert_eq!(status, StatusCode::OK, "{created_for_edit}");
    let edit_rule_id = created_for_edit["id"].as_str().unwrap().to_owned();

    let enabled = h
        .state
        .accounts
        .set_enabled(OrdersSwitchInput { key_id: None, enabled: true, confirm_account_tail: Some(ACCOUNT_TAIL.into()) })
        .await
        .unwrap();
    let canonical = enabled.account_ref.expect("주문 사용을 켜면 accountRef가 발급된다");
    assert_ne!(canonical, key_id);

    let (status, switched) = h
        .call(
            "PUT",
            &format!("/api/accumulate/rules/{mode_rule_id}/mode"),
            Some(json!({"mode": "live", "confirmLive": true})),
            &[("x-vally-order", "1")],
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{switched}");
    assert_eq!(switched["mode"], "live");
    assert_eq!(switched["accountRef"], canonical);

    let (status, edited) = h
        .call("PUT", &format!("/api/accumulate/rules/{edit_rule_id}"), Some(valid_rule_body(&key_id)), &[])
        .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    assert_eq!(edited["accountRef"], canonical);
}
