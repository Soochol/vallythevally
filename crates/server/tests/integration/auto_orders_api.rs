use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use domain::KstDate;
use futures::future::BoxFuture;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use server::clock::{Clock, kst};
use server::config::Secret;
use server::db::AppDb;
use server::http::router;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::screener::store::Store as ScreenerStore;
use server::symbols::SymbolDirectory;
use tower::ServiceExt;

const HOST: &str = "127.0.0.1:4101";
const ORDER: (&str, &str) = ("x-vally-order", "1");

struct NoKiwoom;

impl Transport for NoKiwoom {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        panic!("자동감시 API는 키움을 부르지 않는다: {}", req.api_id.as_str())
    }
}

struct Harness {
    app: Router,
    _dir: tempfile::TempDir,
}

impl Harness {
    async fn start() -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let clock = Clock::fake(kst(KstDate::new(2026, 12, 1).unwrap(), 10, 0, 0));
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let screener_store = ScreenerStore::open(&dir.path().join("screener.duckdb")).unwrap();
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let rest = KiwoomRest::with_send_spacing(Arc::new(NoKiwoom), auth, clock.clone(), Duration::ZERO);
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, rx) = tokio::sync::mpsc::channel(16);
        let state = application(ApplicationInputs {
            rest,
            clock,
            symbols: Arc::new(SymbolDirectory::default()),
            db,
            screener_store,
            stream: (stream, rx),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        });
        state.system.bound(HOST.parse().unwrap());
        let harness = Harness { app: router(state), _dir: dir };
        harness.wait_until_loaded().await;
        harness
    }

    async fn wait_until_loaded(&self) {
        for _ in 0..200 {
            if self.call("GET", "/api/trading/auto-orders", None, &[]).await.0 == StatusCode::OK {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("자동감시 규칙을 불러오지 못했다");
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

fn rule_body() -> Value {
    json!({
        "symbol": "005930",
        "name": "삼성전자",
        "accountRef": "acc-1",
        "entryPrice": 60_000,
        "quantity": 10,
        "stopLossPrice": 58_800,
        "takeProfit2Price": 64_800
    })
}

#[tokio::test]
async fn auto_order_writes_need_the_order_header() {
    let h = Harness::start().await;
    let writes = [
        ("POST", "/api/trading/auto-orders", Some(rule_body())),
        ("PUT", "/api/trading/auto-orders/ag-0000000000000000", Some(rule_body())),
        ("PUT", "/api/trading/auto-orders/master", Some(json!({"enabled": false}))),
        ("DELETE", "/api/trading/auto-orders/ag-0000000000000000", Some(json!({}))),
    ];
    for (method, uri, body) in writes {
        let (status, reply) = h.call(method, uri, body, &[]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{method} {uri}: {reply}");
        assert!(reply["error"]["message"].as_str().unwrap().contains("X-Vally-Order"), "{reply}");
    }
    let (status, list) = h.call("GET", "/api/trading/auto-orders", None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list["masterEnabled"], true);
}

#[tokio::test]
async fn auto_order_rules_cannot_be_created_or_edited_until_orders_are_wired() {
    let h = Harness::start().await;
    let (status, reply) = h.call("POST", "/api/trading/auto-orders", Some(rule_body()), &[ORDER]).await;
    assert_eq!(status, StatusCode::CONFLICT, "{reply}");
    assert_eq!(reply["error"]["code"], "conflict");
    let (status, _) = h.call("PUT", "/api/trading/auto-orders/ag-0000000000000000", Some(rule_body()), &[ORDER]).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, list) = h.call("GET", "/api/trading/auto-orders", None, &[]).await;
    assert_eq!(list["rules"], json!([]));
}

#[tokio::test]
async fn auto_order_master_and_delete_still_work_with_the_order_header() {
    let h = Harness::start().await;
    let (status, reply) = h.call("PUT", "/api/trading/auto-orders/master", Some(json!({"enabled": false})), &[ORDER]).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["enabled"], false);
    let (status, _) = h.call("DELETE", "/api/trading/auto-orders/ag-0000000000000000", Some(json!({})), &[ORDER]).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, list) = h.call("GET", "/api/trading/auto-orders", None, &[]).await;
    assert_eq!(list["masterEnabled"], false);
}
