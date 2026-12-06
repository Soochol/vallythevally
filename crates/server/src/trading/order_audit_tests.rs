use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use contract::audit::{OrderAuditOrigin, OrderAuditResult};
use contract::gateway::{IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderVenue};
use contract::orders_user::{OrderAuditResultRequest, OrderIntentOpen, OrderIntentOpenList, OrderIntentRequest};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::tests::{Fixture, HOST, enable, fixture};
use crate::config::Secret;
use crate::kiwoom::api::Endpoint;
use crate::order_audit::{AuditRequest, AuditResponse, AuditTransport, BoxFuture, ConnectorTokens, DeviceKey, OrderAuditClient, Unreached};
use crate::trading::TradingApiId;

#[derive(Clone, Copy)]
enum IntentScript {
    Recorded,
    Duplicate,
    UnknownPending,
    ServerError,
    Unreachable,
}

struct FakeApi {
    requests: Mutex<Vec<AuditRequest>>,
    writes_at_intent: Mutex<Vec<usize>>,
    intent: Mutex<IntentScript>,
    unresolved: Mutex<OrderIntentOpenList>,
    expire_next_session: Mutex<bool>,
    sessions_issued: Mutex<u32>,
    arrived: tokio::sync::Notify,
    kiwoom: Mutex<Option<Arc<crate::kiwoom::rest::testing::FakeTransport>>>,
}

impl FakeApi {
    fn new() -> Arc<FakeApi> {
        Arc::new(FakeApi {
            requests: Mutex::default(),
            writes_at_intent: Mutex::default(),
            intent: Mutex::new(IntentScript::Recorded),
            unresolved: Mutex::new(OrderIntentOpenList { orders: Vec::new(), claimed: Vec::new() }),
            expire_next_session: Mutex::new(false),
            sessions_issued: Mutex::new(0),
            arrived: tokio::sync::Notify::new(),
            kiwoom: Mutex::new(None),
        })
    }

    fn paths(&self) -> Vec<&'static str> {
        self.requests.lock().unwrap().iter().map(|request| request.path).collect()
    }

    fn bodies_of(&self, path: &str) -> Vec<Value> {
        self.requests.lock().unwrap().iter().filter(|request| request.path == path).map(|request| serde_json::from_str(request.body.as_deref().unwrap_or("null")).unwrap()).collect()
    }

    async fn wait_for(&self, path: &str, count: usize) {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let notified = self.arrived.notified();
                if self.requests.lock().unwrap().iter().filter(|request| request.path == path).count() >= count {
                    return;
                }
                notified.await;
            }
        })
        .await
        .expect("기대한 요청이 왔다");
    }
}

fn reply(status: u16, body: &str) -> Result<AuditResponse, Unreached> {
    Ok(AuditResponse { status, body: body.to_owned() })
}

impl AuditTransport for FakeApi {
    fn send(&self, request: AuditRequest) -> BoxFuture<Result<AuditResponse, Unreached>> {
        let answer = match request.path {
            "/v1/session/connector" => {
                let mut issued = self.sessions_issued.lock().unwrap();
                *issued += 1;
                reply(200, &format!(r#"{{"sessionToken":"session-{issued}","cookieName":"vally_session","deviceKeyBound":false}}"#))
            }
            "/v1/device-key" => reply(204, ""),
            "/v1/orders/intent" => {
                let writes = self.kiwoom.lock().unwrap().as_ref().map_or(0, |fake| fake.sent().iter().filter(|sent| matches!(sent.api_id, Endpoint::Trading(TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003))).count());
                self.writes_at_intent.lock().unwrap().push(writes);
                if std::mem::take(&mut *self.expire_next_session.lock().unwrap()) {
                    reply(401, r#"{"code":"unauthorized","message":"x"}"#)
                } else {
                    match *self.intent.lock().unwrap() {
                        IntentScript::Recorded => reply(200, r#"{"state":"recorded"}"#),
                        IntentScript::Duplicate => reply(200, r#"{"state":"duplicate"}"#),
                        IntentScript::UnknownPending => reply(409, r#"{"code":"unknown_pending","message":"x"}"#),
                        IntentScript::ServerError => reply(500, r#"{"code":"internal","message":"x"}"#),
                        IntentScript::Unreachable => Err(Unreached),
                    }
                }
            }
            "/v1/orders/result" => reply(204, ""),
            "/v1/orders/unresolved" => reply(200, &serde_json::to_string(&*self.unresolved.lock().unwrap()).unwrap()),
            other => panic!("모르는 경로 {other}"),
        };
        self.requests.lock().unwrap().push(request);
        self.arrived.notify_waiters();
        Box::pin(async move { answer })
    }
}

struct Tokens(Mutex<Option<String>>);

impl Tokens {
    fn signed_in(token: &str) -> Arc<Tokens> {
        Arc::new(Tokens(Mutex::new(Some(token.to_owned()))))
    }

    fn set(&self, token: Option<&str>) {
        *self.0.lock().unwrap() = token.map(str::to_owned);
    }
}

impl ConnectorTokens for Tokens {
    fn current(&self) -> Option<Secret<String>> {
        self.0.lock().unwrap().clone().map(Secret::new)
    }
}

struct Rig {
    f: Fixture,
    api: Arc<FakeApi>,
    tokens: Arc<Tokens>,
}

async fn rig() -> Rig {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    let api = FakeApi::new();
    *api.kiwoom.lock().unwrap() = Some(f.fake.clone());
    let tokens = Tokens::signed_in("connector-token-1");
    let (key, _) = DeviceKey::generate();
    let client = Arc::new(OrderAuditClient::new(api.clone(), key, tokens.clone(), f.state.clock.clone()));
    assert!(f.state.accounts.order_audit_slot().set(client).is_ok());
    Rig { f, api, tokens }
}

async fn place(app: &Router, command_id: &str) -> (StatusCode, Value) {
    post_order(app, "/api/trading/commands/place", json!({"commandId": command_id, "code": "005930", "side": "buy", "quantity": 3, "price": 71_000})).await
}

async fn post_order(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder().method("POST").uri(uri).header("host", HOST).header("content-type", "application/json").header("x-vally-order", "1").body(Body::from(body.to_string())).unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

fn kiwoom_writes(f: &Fixture) -> usize {
    f.fake.sent().iter().filter(|sent| matches!(sent.api_id, Endpoint::Trading(TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003))).count()
}

#[tokio::test]
async fn a_signed_in_app_records_a_signed_intent_before_kiwoom_is_called_and_reports_the_result_after() {
    let rig = rig().await;
    let (_, command) = place(&rig.f.app, "cmd-audit-00000001").await;
    assert_eq!((command["state"].clone(), command["orderNo"].clone()), (json!("accepted"), json!("0099001")));
    assert_eq!(*rig.api.writes_at_intent.lock().unwrap(), vec![0], "의도를 먼저 기록하고 그 뒤에 키움으로 보낸다");
    rig.api.wait_for("/v1/orders/result", 1).await;
    assert_eq!(rig.api.paths(), vec!["/v1/session/connector", "/v1/device-key", "/v1/orders/intent", "/v1/orders/result"]);
    let requests = rig.api.requests.lock().unwrap().clone();
    assert_eq!(requests[0].bearer.as_deref(), Some("connector-token-1"));
    assert_eq!(requests[2].cookie.as_deref(), Some("vally_session=session-1"));
    let intent: OrderIntentRequest = serde_json::from_str(requests[2].body.as_deref().unwrap()).unwrap();
    assert_eq!(intent.origin, OrderAuditOrigin::App);
    assert_eq!(intent.order.idempotency_key.as_str(), "cmd-audit-00000001");
    assert!(intent.order.device_key.verify(intent.order.signing_input().as_bytes(), &intent.order.signature), "기기 키 서명이 맞는다");
    match &intent.order.command {
        OrderCommand::Place { target, quantity, price, venue, .. } => {
            assert_eq!((target.broker_account.as_str(), *quantity, *price, *venue), ("5550120110", 3, OrderPrice::Limit { price: 71_000 }, OrderVenue::Krx));
        }
        other => panic!("매수 주문이어야 한다: {other:?}"),
    }
    let result: OrderAuditResultRequest = serde_json::from_str(requests[3].body.as_deref().unwrap()).unwrap();
    assert_eq!(result.idempotency_key.as_str(), "cmd-audit-00000001");
    assert_eq!(result.result, OrderAuditResult::Accepted { order_no: OrderNo::parse("0099001").unwrap() });
    assert!(result.resolution.is_none());
}

#[tokio::test]
async fn short_command_ids_get_a_reversible_idempotency_key() {
    let rig = rig().await;
    place(&rig.f.app, "cmd-0001").await;
    rig.api.wait_for("/v1/orders/result", 1).await;
    let intent = &rig.api.bodies_of("/v1/orders/intent")[0];
    assert_eq!(intent["order"]["idempotencyKey"], "app-order-cmd-0001");
}

#[tokio::test]
async fn an_intent_the_server_cannot_record_stops_the_order_with_a_neutral_reason() {
    for (script, reason) in [(IntentScript::ServerError, "not_sent"), (IntentScript::Unreachable, "not_sent"), (IntentScript::UnknownPending, "unknown_pending")] {
        let rig = rig().await;
        *rig.api.intent.lock().unwrap() = script;
        let (code, command) = place(&rig.f.app, "cmd-stop-000000001").await;
        assert_eq!((code, command["state"].clone(), command["reason"].clone()), (StatusCode::OK, json!("rejected"), json!(reason)));
        assert_eq!(kiwoom_writes(&rig.f), 0, "기록하지 못한 주문은 키움으로 나가지 않는다");
        assert!(!rig.api.paths().contains(&"/v1/orders/result"), "나가지 않은 주문의 결과는 보내지 않는다");
    }
}

#[tokio::test]
async fn a_duplicate_intent_does_not_stop_the_order() {
    let rig = rig().await;
    *rig.api.intent.lock().unwrap() = IntentScript::Duplicate;
    let (_, command) = place(&rig.f.app, "cmd-dup-0000000001").await;
    assert_eq!(command["state"], "accepted");
}

#[tokio::test]
async fn an_app_that_is_not_signed_in_keeps_only_the_local_record() {
    let rig = rig().await;
    rig.tokens.set(None);
    let (_, command) = place(&rig.f.app, "cmd-local-00000001").await;
    assert_eq!(command["state"], "accepted");
    assert!(rig.api.paths().is_empty(), "로그인하지 않으면 서버를 부르지 않는다");
    assert_eq!(kiwoom_writes(&rig.f), 1);
}

#[tokio::test]
async fn an_expired_api_session_is_exchanged_again_once_and_a_new_token_makes_a_new_session() {
    let rig = rig().await;
    place(&rig.f.app, "cmd-first-00000001").await;
    rig.api.wait_for("/v1/orders/result", 1).await;
    *rig.api.expire_next_session.lock().unwrap() = true;
    let (_, second) = place(&rig.f.app, "cmd-second-0000001").await;
    assert_eq!(second["state"], "accepted", "만료는 다시 교환해서 한 번 더 시도한다");
    assert_eq!(rig.api.bodies_of("/v1/orders/intent").len(), 3);
    assert_eq!(*rig.api.sessions_issued.lock().unwrap(), 2);
    rig.tokens.set(Some("connector-token-2"));
    place(&rig.f.app, "cmd-third-00000001").await;
    assert_eq!(*rig.api.sessions_issued.lock().unwrap(), 3, "계정 토큰이 바뀌면 새로 교환한다");
}

fn open_intent(key: &str, origin: OrderAuditOrigin) -> OrderIntentOpen {
    let command = OrderCommand::Place {
        target: contract::gateway::BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: contract::gateway::BrokerAccountNo::parse("5550120110").unwrap() },
        symbol: contract::SymbolCode::parse("005930").unwrap(),
        side: contract::gateway::OrderSide::Buy,
        venue: OrderVenue::Krx,
        price: OrderPrice::Limit { price: 71_000 },
        quantity: 3,
    };
    OrderIntentOpen { origin, idempotency_key: IdempotencyKey::parse(key).unwrap(), command, at_ms: 0 }
}

#[tokio::test]
async fn reviving_closes_open_app_intents_from_the_local_record_and_leaves_the_rest() {
    let rig = rig().await;
    rig.tokens.set(None);
    place(&rig.f.app, "cmd-done-000000001").await;
    *rig.f.mode.lock().unwrap() = super::tests::WriteMode::Timeout;
    place(&rig.f.app, "cmd-lost-00000001").await;
    rig.tokens.set(Some("connector-token-1"));
    *rig.api.unresolved.lock().unwrap() = OrderIntentOpenList {
        orders: vec![
            open_intent("cmd-done-000000001", OrderAuditOrigin::App),
            open_intent("cmd-lost-00000001", OrderAuditOrigin::App),
            open_intent("cmd-elsewhere-0001", OrderAuditOrigin::App),
            open_intent("cmd-done-000000001-web", OrderAuditOrigin::Web),
        ],
        claimed: Vec::new(),
    };
    rig.f.state.accounts.revive_order_audit().await;
    let results = rig.api.bodies_of("/v1/orders/result");
    assert_eq!(results.len(), 1, "{results:?}");
    assert_eq!(results[0]["idempotencyKey"], "cmd-done-000000001");
    assert_eq!(results[0]["result"], json!({"result": "accepted", "orderNo": "0099001"}));
}

#[tokio::test]
async fn reviving_reports_a_reconciled_unknown_order_as_probe_resolved() {
    let rig = rig().await;
    rig.tokens.set(None);
    *rig.f.mode.lock().unwrap() = super::tests::WriteMode::Timeout;
    place(&rig.f.app, "cmd-lost-00000002").await;
    rig.tokens.set(Some("connector-token-1"));
    *rig.api.unresolved.lock().unwrap() = OrderIntentOpenList { orders: vec![open_intent("cmd-lost-00000002", OrderAuditOrigin::App)], claimed: Vec::new() };
    rig.f.state.accounts.revive_order_audit().await;
    assert!(rig.api.bodies_of("/v1/orders/result").is_empty(), "대조 전의 결과 불명은 그대로 둔다");
    let (code, _) = post_order(&rig.f.app, "/api/trading/commands/reconcile", json!({})).await;
    assert_eq!(code, StatusCode::OK);
    rig.api.wait_for("/v1/orders/result", 1).await;
    let result = &rig.api.bodies_of("/v1/orders/result")[0];
    assert_eq!(result["result"]["result"], "resolved");
    assert_eq!(result["result"]["by"], "probe");
    assert!(result.get("resolution").is_none());
}
