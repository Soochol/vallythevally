use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use contract::audit::{OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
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

#[derive(Clone, Copy)]
enum ResultScript {
    Ok,
    FailThenOk(usize),
    ServerError,
    Conflict,
    IntentGone,
    Hold,
}

struct FakeApi {
    requests: Mutex<Vec<AuditRequest>>,
    writes_at_intent: Mutex<Vec<usize>>,
    intent: Mutex<IntentScript>,
    result: Mutex<ResultScript>,
    result_release: Arc<tokio::sync::Notify>,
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
            result: Mutex::new(ResultScript::Ok),
            result_release: Arc::new(tokio::sync::Notify::new()),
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
        if request.path == "/v1/orders/result" && matches!(*self.result.lock().unwrap(), ResultScript::Hold) {
            self.requests.lock().unwrap().push(request);
            self.arrived.notify_waiters();
            let release = Arc::clone(&self.result_release);
            return Box::pin(async move {
                release.notified().await;
                reply(204, "")
            });
        }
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
            "/v1/orders/result" => {
                let mut script = self.result.lock().unwrap();
                match *script {
                    ResultScript::Ok => reply(204, ""),
                    ResultScript::FailThenOk(0) => reply(204, ""),
                    ResultScript::FailThenOk(remaining) => {
                        *script = ResultScript::FailThenOk(remaining - 1);
                        Err(Unreached)
                    }
                    ResultScript::ServerError => reply(500, r#"{"code":"internal","message":"x"}"#),
                    ResultScript::Conflict => reply(409, r#"{"code":"result_conflict","message":"x"}"#),
                    ResultScript::IntentGone => reply(404, r#"{"code":"order_intent_not_found","message":"x"}"#),
                    ResultScript::Hold => unreachable!("보류 분기는 위에서 처리했다"),
                }
            }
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

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let req = Request::builder().method("GET").uri(uri).header("host", HOST).body(Body::empty()).unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

fn kiwoom_writes(f: &Fixture) -> usize {
    f.fake.sent().iter().filter(|sent| matches!(sent.api_id, Endpoint::Trading(TradingApiId::Kt10000 | TradingApiId::Kt10001 | TradingApiId::Kt10002 | TradingApiId::Kt10003))).count()
}

fn kiwoom_open_order_reads(f: &Fixture) -> usize {
    f.fake.sent().iter().filter(|sent| sent.api_id == Endpoint::Trading(TradingApiId::Ka10075)).count()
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
async fn a_duplicate_intent_never_sends_and_returns_existing_or_unknown() {
    let first_rig = rig().await;
    *first_rig.api.intent.lock().unwrap() = IntentScript::Duplicate;
    let (code, command) = place(&first_rig.f.app, "cmd-dup-0000000001").await;
    assert_eq!((code, command["state"].clone()), (StatusCode::OK, json!("unknown")));
    assert_eq!(kiwoom_writes(&first_rig.f), 0, "이미 기록된 의도는 증권사로 보내지 않는다");
    assert!(!first_rig.api.paths().contains(&"/v1/orders/result"), "보내지 않은 중복 의도는 결과를 쓰지 않는다");

    let second_rig = rig().await;
    let (_, first) = place(&second_rig.f.app, "cmd-0009").await;
    assert_eq!(first["state"], "accepted");
    second_rig.api.wait_for("/v1/orders/result", 1).await;
    *second_rig.api.intent.lock().unwrap() = IntentScript::Duplicate;
    let (_, second) = place(&second_rig.f.app, "app-order-cmd-0009").await;
    assert_eq!((second["state"].clone(), second["orderNo"].clone()), (json!("accepted"), json!("0099001")));
    assert_eq!(kiwoom_writes(&second_rig.f), 1, "저널에 이미 결과가 있으면 다시 보내지 않고 그 결과를 돌려준다");
}

#[tokio::test]
async fn an_unavailable_audit_client_refuses_orders_without_calling_kiwoom() {
    let f = fixture().await;
    assert_eq!(enable(&f.app, "01").await.0, StatusCode::OK);
    f.state.accounts.order_audit_slot().mark_unavailable();
    let (code, command) = place(&f.app, "cmd-unavail-00001").await;
    assert_eq!((code, command["state"].clone(), command["reason"].clone()), (StatusCode::OK, json!("rejected"), json!("not_sent")));
    assert_eq!(kiwoom_writes(&f), 0);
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

#[tokio::test]
async fn a_failed_result_report_retries_with_backoff_on_fake_clock_and_persists_across_restart() {
    let rig = rig().await;
    *rig.api.result.lock().unwrap() = ResultScript::FailThenOk(2);
    let (_, command) = place(&rig.f.app, "cmd-retry-00000001").await;
    assert_eq!(command["state"], "accepted");
    rig.api.wait_for("/v1/orders/result", 1).await;
    rig.f.state.clock.jump(1);
    rig.api.wait_for("/v1/orders/result", 2).await;
    rig.f.state.clock.jump(2);
    rig.api.wait_for("/v1/orders/result", 3).await;
    let results = rig.api.bodies_of("/v1/orders/result");
    assert_eq!(results.len(), 3);
    assert_eq!(results[2]["idempotencyKey"], "cmd-retry-00000001");

    *rig.api.result.lock().unwrap() = ResultScript::ServerError;
    let (_, second) = place(&rig.f.app, "cmd-restart-000001").await;
    assert_eq!(second["state"], "accepted");
    rig.api.wait_for("/v1/orders/result", 4).await;

    let restarted_api = FakeApi::new();
    let (key, _) = DeviceKey::generate();
    let restarted_client = Arc::new(OrderAuditClient::new(restarted_api.clone(), key, rig.tokens.clone(), rig.f.state.clock.clone()));
    let restarted_journal = super::journal::Journal::new(rig.f.state.db.clone());
    let restarted_outbox = Arc::new(super::order_audit::AuditOutbox::default());
    super::order_audit::revive_and_flush(restarted_client, &restarted_journal, &restarted_outbox, &rig.f.state.clock).await;
    let sent = restarted_api.bodies_of("/v1/orders/result");
    assert_eq!(sent.len(), 1, "재시작 뒤에도 저널 outbox가 밀린 결과를 보고한다");
    assert_eq!(sent[0]["idempotencyKey"], "cmd-restart-000001");
    assert_eq!(sent[0]["result"], json!({"result": "accepted", "orderNo": "0099001"}));
    assert!(!restarted_journal.has_pending_audit_reports().await.unwrap());
}

#[tokio::test]
async fn a_batch_cancel_with_a_long_batch_id_still_gets_a_valid_audit_key_per_child() {
    let rig = rig().await;
    let batch_id = "b".repeat(64);
    let (status, result) = post_order(&rig.f.app, "/api/trading/commands/cancel-batch", json!({"batchId": batch_id, "code": "005930", "side": "buy", "price": 71_000})).await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let commands = result["commands"].as_array().unwrap();
    assert_eq!(commands.len(), 1, "{result}");
    assert_eq!((commands[0]["state"].clone(), commands[0]["reason"].clone()), (json!("accepted"), Value::Null), "{result}");
    let intents = rig.api.bodies_of("/v1/orders/intent");
    assert_eq!(intents.len(), 1);
    assert!(intents[0]["order"]["idempotencyKey"].as_str().unwrap().len() <= 64);
}

#[tokio::test]
async fn a_result_the_server_already_decided_never_locks_later_orders() {
    for script in [ResultScript::Conflict, ResultScript::IntentGone] {
        let rig = rig().await;
        *rig.api.result.lock().unwrap() = script;
        let (_, first) = place(&rig.f.app, "cmd-decided-0000001").await;
        assert_eq!(first["state"], "accepted");
        rig.api.wait_for("/v1/orders/result", 1).await;

        let (status, second) = place(&rig.f.app, "cmd-decided-0000002").await;
        assert_eq!((status, second["state"].clone()), (StatusCode::OK, json!("accepted")));
        let journal = super::journal::Journal::new(rig.f.state.db.clone());
        for _ in 0..200 {
            if !journal.has_pending_audit_reports().await.unwrap() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(!journal.has_pending_audit_reports().await.unwrap(), "서버가 이미 정한 결과는 보고 완료로 정리한다");
        let (status, third) = place(&rig.f.app, "cmd-decided-0000003").await;
        assert_eq!((status, third["state"].clone()), (StatusCode::OK, json!("accepted")));
    }
}

#[tokio::test]
async fn a_new_order_flushes_pending_reports_before_intent_and_rejects_when_flush_times_out() {
    let rig = rig().await;
    *rig.api.result.lock().unwrap() = ResultScript::ServerError;
    let (_, first) = place(&rig.f.app, "cmd-flush-00000001").await;
    assert_eq!(first["state"], "accepted");
    rig.api.wait_for("/v1/orders/result", 1).await;

    *rig.api.result.lock().unwrap() = ResultScript::Ok;
    let (_, second) = place(&rig.f.app, "cmd-flush-00000002").await;
    assert_eq!(second["state"], "accepted");
    rig.api.wait_for("/v1/orders/result", 3).await;
    let paths = rig.api.paths();
    let second_intent_pos = paths.iter().enumerate().filter(|(_, p)| **p == "/v1/orders/intent").nth(1).unwrap().0;
    let flush_result_pos = paths.iter().enumerate().filter(|(_, p)| **p == "/v1/orders/result").nth(1).unwrap().0;
    assert!(flush_result_pos < second_intent_pos, "밀린 결과 보고가 다음 주문 의도보다 먼저 나간다: {paths:?}");

    *rig.api.result.lock().unwrap() = ResultScript::ServerError;
    let (_, third) = place(&rig.f.app, "cmd-flush-00000003").await;
    assert_eq!(third["state"], "accepted");
    rig.api.wait_for("/v1/orders/result", 4).await;

    *rig.api.result.lock().unwrap() = ResultScript::Hold;
    let writes_before = kiwoom_writes(&rig.f);
    let app = rig.f.app.clone();
    let fourth = tokio::spawn(async move { place(&app, "cmd-flush-00000004").await });
    rig.api.wait_for("/v1/orders/result", 5).await;
    rig.f.state.clock.jump(2);
    let (code, body) = fourth.await.unwrap();
    rig.api.result_release.notify_waiters();
    assert_eq!((code, body["state"].clone(), body["reason"].clone()), (StatusCode::OK, json!("rejected"), json!("not_sent")));
    assert_eq!(kiwoom_writes(&rig.f), writes_before, "밀린 보고 시간 초과 시 새 주문은 키움으로 나가지 않는다");
}

#[tokio::test]
async fn reviving_waits_for_journal_recovery_before_reading_or_calling_api() {
    let dir = tempfile::tempdir().unwrap();
    let clock = crate::clock::Clock::frozen(crate::clock::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
    let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let seed_journal = super::journal::Journal::new(db.clone());
    seed_journal.recover(clock.now().unix()).await.unwrap();
    seed_journal
        .begin(
            &super::journal::Prepared {
                command_id: "cmd-unrecovered-01".to_owned(),
                account_ref: "acc-ref-1".to_owned(),
                kind: crate::api::OrderCommandKind::Buy,
                order_type: Some(crate::api::OrderType::Limit),
                code: Some("005930".to_owned()),
                venue: Some(domain::Venue::Krx),
                quantity: Some(1),
                price: Some(71_000),
                target_order_no: None,
            },
            clock.now().unix(),
        )
        .await
        .unwrap();
    seed_journal.mark_audit_pending("cmd-unrecovered-01", clock.now().unix()).await.unwrap();

    let fake = Arc::new(crate::kiwoom::rest::testing::FakeTransport::new(std::time::Duration::ZERO, |_| crate::kiwoom::rest::testing::ok(json!({"return_code": 0}), None)));
    let rest = crate::kiwoom::rest::KiwoomRest::with_send_spacing(Arc::new(fake), crate::kiwoom::auth::KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), std::time::Duration::ZERO);
    let symbols = Arc::new(crate::symbols::SymbolDirectory::default());
    let (stream, _desired) = crate::kiwoom::stream::KiwoomStream::detached();
    let feed = stream.account_feed();
    let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let source: Arc<dyn crate::market_source::MarketSource> = rest.clone().into();
    let bars = Arc::new(crate::bars::BarService::new(source, symbols.clone(), clock.clone()));
    let route = Arc::new(crate::market_source::route::FeatureRoute::new(rest.clone(), clock.clone()));
    let screener = Arc::new(crate::screener::Screener::new(screener_store, crate::market_source::KiwoomHandle::routed(route), bars, symbols.clone(), clock.clone()));
    let link = crate::kiwoom::link::Link::new(rest.clone(), symbols.clone(), screener, clock.clone(), false);
    let ring = Arc::new(crate::kiwoom::keys::KeyRing::unconfigured(crate::kiwoom::keys::Lane::market(rest.clone(), link, feed.clone())));
    let switch_store = super::switch::SwitchStore::file(crate::kiwoom::private_file::PrivateFile::new(dir.path().join("state").join(super::switch::ORDER_SWITCH_FILE_NAME)), crate::api::KiwoomEnvironment::Real);

    let hold_tx = db.begin_write().await.unwrap();
    let accounts = super::Accounts::new(ring, rest, feed, clock.clone(), switch_store, db.clone(), symbols);
    let api = FakeApi::new();
    let tokens = Tokens::signed_in("connector-token-1");
    let (key, _) = DeviceKey::generate();
    let client = Arc::new(OrderAuditClient::new(api.clone(), key, tokens, clock.clone()));
    assert!(accounts.order_audit_slot().set(client).is_ok());

    let reviving = tokio::spawn({
        let accounts = accounts.clone();
        async move { accounts.revive_order_audit().await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(api.paths().is_empty(), "저널 복구가 끝나기 전에는 되살리기가 서버나 저널을 진행하지 않는다");

    drop(hold_tx);
    reviving.await.unwrap();
    let results = api.bodies_of("/v1/orders/result");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["idempotencyKey"], "cmd-unrecovered-01");
    assert_eq!(results[0]["result"], json!({"result": "refused", "code": "broker_unavailable"}));
}

#[tokio::test]
async fn unknown_modify_and_cancel_report_unknown_reread_account_and_allow_next_place() {
    let rig = rig().await;
    let reads_before = kiwoom_open_order_reads(&rig.f);
    *rig.f.mode.lock().unwrap() = super::tests::WriteMode::Timeout;
    let (_, modified) = post_order(&rig.f.app, "/api/trading/commands/modify", json!({"commandId": "cmd-mod-unk-00001", "orderNo": "0012345", "price": 71_100})).await;
    assert_eq!(modified["state"], "unknown");
    rig.api.wait_for("/v1/orders/result", 1).await;
    assert_eq!(rig.api.bodies_of("/v1/orders/result")[0]["result"], json!({"result": "unknown"}));
    assert!(kiwoom_open_order_reads(&rig.f) >= reads_before + 2, "정정 결과 불명 뒤 미체결을 다시 읽는다");
    let (_, list) = get_json(&rig.f.app, "/api/trading/commands").await;
    assert_eq!(list["blocked"], false);

    let reads_before_cancel = kiwoom_open_order_reads(&rig.f);
    let (_, cancelled) = post_order(&rig.f.app, "/api/trading/commands/cancel", json!({"commandId": "cmd-can-unk-00001", "orderNo": "0012346"})).await;
    assert_eq!(cancelled["state"], "unknown");
    rig.api.wait_for("/v1/orders/result", 2).await;
    assert_eq!(rig.api.bodies_of("/v1/orders/result")[1]["result"], json!({"result": "unknown"}));
    assert!(kiwoom_open_order_reads(&rig.f) > reads_before_cancel, "취소 결과 불명 뒤 미체결을 다시 읽는다");

    *rig.f.mode.lock().unwrap() = super::tests::WriteMode::Accept;
    let (_, placed) = place(&rig.f.app, "cmd-after-modcan01").await;
    assert_eq!(placed["state"], "accepted", "정정·취소 결과 불명 뒤에도 새 주문을 보낸다");
}

#[tokio::test]
async fn outside_engine_resolution_sends_a_signed_user_resolution_to_api() {
    let rig = rig().await;
    let trading = rig.f.state.accounts.market().await;
    let key = IdempotencyKey::parse("cmd-other-device01").unwrap();
    let order_no = OrderNo::parse("0077777").unwrap();
    let ignored = direct_engine::EngineEvent::OrderManual { key: key.clone() };
    assert!(!trading.resolve_outside_engine(&ignored, Some(order_no.clone())).await.unwrap());
    assert!(rig.api.bodies_of("/v1/orders/result").is_empty());
    let event = direct_engine::EngineEvent::OrderOutsideEngine { key: key.clone() };
    assert!(trading.resolve_outside_engine(&event, Some(order_no.clone())).await.unwrap());
    let reqs = rig.api.requests.lock().unwrap().clone();
    let sent = reqs.iter().find(|r| r.path == "/v1/orders/result").unwrap();
    let body: OrderAuditResultRequest = serde_json::from_str(sent.body.as_deref().unwrap()).unwrap();
    assert_eq!(body.idempotency_key, key);
    assert_eq!(body.result, OrderAuditResult::Resolved { order_no: Some(order_no), by: OrderResolvedBy::User });
    let resolution = body.resolution.expect("직접 확정은 기기 서명을 싣는다");
    assert!(resolution.device_key.verify(resolution.signing_input().as_bytes(), &resolution.signature));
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

#[tokio::test]
async fn migration_0045_creates_order_command_audit_on_empty_and_existing_databases() {
    let dir = tempfile::tempdir().unwrap();
    let empty_path = dir.path().join("empty.db");
    let empty_db = crate::db::AppDb::open(&empty_path).await.unwrap();
    let empty_journal = super::journal::Journal::new(empty_db.clone());
    assert!(!empty_journal.has_pending_audit_reports().await.unwrap());
    let sample = super::journal::Prepared {
        command_id: "cmd-mig-empty-0001".to_owned(),
        account_ref: "acc-ref-1".to_owned(),
        kind: crate::api::OrderCommandKind::Buy,
        order_type: Some(crate::api::OrderType::Limit),
        code: Some("005930".to_owned()),
        venue: Some(domain::Venue::Krx),
        quantity: Some(1),
        price: Some(71_000),
        target_order_no: None,
    };
    empty_journal.begin(&sample, 100).await.unwrap();
    empty_journal.finish_without_sending("cmd-mig-empty-0001", crate::api::OrderCommandState::Accepted, None, Some("001"), false, 101).await.unwrap();
    empty_journal.mark_audit_pending("cmd-mig-empty-0001", 101).await.unwrap();
    assert!(empty_journal.has_pending_audit_reports().await.unwrap());
    empty_db.close().await;

    let legacy_path = dir.path().join("legacy_v44.db");
    let seeded = crate::db::AppDb::open(&legacy_path).await.unwrap();
    let seeded_journal = super::journal::Journal::new(seeded.clone());
    seeded_journal.begin(&sample, 100).await.unwrap();
    seeded_journal.finish_without_sending("cmd-mig-empty-0001", crate::api::OrderCommandState::Accepted, None, Some("001"), false, 101).await.unwrap();
    seeded.close().await;

    let direct = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(&legacy_path)).await.unwrap();
    sqlx::query("DROP TABLE order_command_audit").execute(&direct).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 45").execute(&direct).await.unwrap();
    direct.close().await;

    let upgraded = crate::db::AppDb::open(&legacy_path).await.unwrap();
    let upgraded_journal = super::journal::Journal::new(upgraded.clone());
    upgraded_journal.mark_audit_pending("cmd-mig-empty-0001", 102).await.unwrap();
    assert_eq!(upgraded_journal.pending_audit_reports().await.unwrap().len(), 1);
    upgraded.close().await;

    let prebuilt_direct = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(&legacy_path)).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 45").execute(&prebuilt_direct).await.unwrap();
    prebuilt_direct.close().await;

    let idempotent = crate::db::AppDb::open(&legacy_path).await.unwrap();
    let idempotent_journal = super::journal::Journal::new(idempotent.clone());
    let pending = idempotent_journal.pending_audit_reports().await.unwrap();
    assert_eq!(pending.len(), 1, "이미 있던 order_command_audit 행을 유지한 채 0045 마이그레이션이 멱등 적용된다");
    assert_eq!(pending[0].command_id, "cmd-mig-empty-0001");
    idempotent.close().await;
}
