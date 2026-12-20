use crate::common;

use api::connector::{ConnectorFailure, ConnectorFuture, ConnectorIdentity, ConnectorVerifier};
use common::{Device, Harness, Options};
use contract::audit::{AuditEntry, AuditEvent};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue, SignedOrder};
use contract::orders_user::{OrderIntentReply, OrderIntentRequest, OrderIntentState};
use contract::audit::{AuditPage, OrderAuditOrigin};
use contract::session::{ApiErrorBody, LoginProvider, SessionView};
use contract::{Broker, SymbolCode};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct FakeAccountServer {
    tokens: Mutex<HashMap<String, ConnectorIdentity>>,
    down: Mutex<bool>,
}

impl FakeAccountServer {
    fn issue(&self, token: &str, provider: LoginProvider, subject: &str) {
        self.tokens.lock().unwrap().insert(token.to_owned(), ConnectorIdentity { provider, subject: subject.to_owned() });
    }
}

impl ConnectorVerifier for FakeAccountServer {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a> {
        Box::pin(async move {
            if *self.down.lock().unwrap() {
                return Err(ConnectorFailure::Unavailable);
            }
            self.tokens.lock().unwrap().get(token).cloned().ok_or(ConnectorFailure::Rejected)
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Exchanged {
    session_token: String,
    cookie_name: String,
    device_key_bound: bool,
}

struct Rig {
    harness: Harness,
    server: Arc<FakeAccountServer>,
    http: reqwest::Client,
}

async fn rig() -> Rig {
    let server = Arc::new(FakeAccountServer::default());
    let harness = Harness::start_with(Options { connector: Some(server.clone()), ..Options::default() }).await;
    Rig { harness, server, http: reqwest::Client::new() }
}

impl Rig {
    async fn exchange(&self, bearer: Option<&str>) -> reqwest::Response {
        let mut request = self.http.post(format!("{}/v1/session/connector", self.harness.base));
        if let Some(token) = bearer {
            request = request.bearer_auth(token);
        }
        request.send().await.unwrap()
    }

    async fn session_view(&self, exchanged: &Exchanged) -> SessionView {
        self.http.get(format!("{}/v1/session", self.harness.base)).header("cookie", format!("{}={}", exchanged.cookie_name, exchanged.session_token)).send().await.unwrap().json().await.unwrap()
    }
}

#[tokio::test]
async fn an_app_token_the_account_server_knows_becomes_a_session_for_the_same_login_every_time() {
    let rig = rig().await;
    rig.server.issue("app-token-1", LoginProvider::Google, "subject-1");
    rig.server.issue("app-token-2", LoginProvider::Google, "subject-1");
    rig.server.issue("app-token-3", LoginProvider::Naver, "subject-1");
    let first: Exchanged = rig.exchange(Some("app-token-1")).await.json().await.unwrap();
    assert!(!first.device_key_bound);
    let again: Exchanged = rig.exchange(Some("app-token-2")).await.json().await.unwrap();
    let other: Exchanged = rig.exchange(Some("app-token-3")).await.json().await.unwrap();
    let (a, b, c) = (rig.session_view(&first).await, rig.session_view(&again).await, rig.session_view(&other).await);
    assert_eq!(a.account, b.account, "같은 로그인은 같은 계정이다");
    assert_ne!(a.account, c.account, "다른 공급자는 다른 계정이다");
    assert_ne!(first.session_token, again.session_token);
}

#[tokio::test]
async fn an_unknown_missing_or_oversized_token_is_refused_and_an_unreachable_account_server_is_unavailable() {
    let rig = rig().await;
    assert_eq!(rig.exchange(None).await.status(), 401);
    assert_eq!(rig.exchange(Some("never-issued")).await.status(), 401);
    assert_eq!(rig.exchange(Some(&"x".repeat(300))).await.status(), 401);
    *rig.server.down.lock().unwrap() = true;
    let down = rig.exchange(Some("never-issued")).await;
    assert_eq!(down.status(), 503);
    let body: ApiErrorBody = down.json().await.unwrap();
    assert_eq!(body.code, "connector_unavailable");
}

#[tokio::test]
async fn without_a_configured_account_server_the_route_does_not_exist() {
    let harness = Harness::start().await;
    let response = reqwest::Client::new().post(format!("{}/v1/session/connector", harness.base)).bearer_auth("anything").send().await.unwrap();
    assert_eq!(response.status(), 404);
}

#[tokio::test]
async fn the_exchanged_session_binds_a_device_key_and_records_an_app_order_intent() {
    let rig = rig().await;
    rig.server.issue("app-token", LoginProvider::Google, "subject-9");
    let exchanged: Exchanged = rig.exchange(Some("app-token")).await.json().await.unwrap();
    let cookie = format!("{}={}", exchanged.cookie_name, exchanged.session_token);
    let origin = rig.harness.base.clone();
    let device = Device::new();
    let bound = rig.http.post(format!("{}/v1/device-key", origin)).header("origin", &origin).header("content-type", "application/json").header("cookie", &cookie).body(device.binding(rig.harness.now_ms())).send().await.unwrap();
    assert_eq!(bound.status(), 200);
    let command = OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 3, funding: contract::gateway::OrderFunding::Cash };
    let key = IdempotencyKey::parse("order-app-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
    let signed_at_ms = rig.harness.now_ms();
    let order = SignedOrder { device_key: device.public_key(), signature: device.sign(&command.signing_input(&key, signed_at_ms)), command, idempotency_key: key, signed_at_ms };
    let body = serde_json::to_string(&OrderIntentRequest { order, origin: OrderAuditOrigin::App, confirm_high_value: false }).unwrap();
    let recorded = rig.http.post(format!("{}/v1/orders/intent", origin)).header("origin", &origin).header("content-type", "application/json").header("cookie", &cookie).body(body).send().await.unwrap();
    assert_eq!(recorded.status(), 200);
    let reply: OrderIntentReply = recorded.json().await.unwrap();
    assert_eq!(reply.state, OrderIntentState::Recorded);
    let audit: AuditPage = rig.http.get(format!("{}/v1/audit", origin)).header("cookie", &cookie).send().await.unwrap().json().await.unwrap();
    let events: Vec<AuditEvent> = audit.records.iter().map(|record| serde_json::from_str::<AuditEntry>(&record.entry).unwrap().event).collect();
    assert!(events.iter().any(|event| matches!(event, AuditEvent::Login { provider: LoginProvider::Google })));
    assert!(events.iter().any(|event| matches!(event, AuditEvent::UserOrderIntent { .. })));
}
