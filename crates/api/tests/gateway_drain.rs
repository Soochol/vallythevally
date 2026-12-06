mod common;

use common::Harness;
use contract::audit::{AuditEvent, GatewayAuditRecord, OrderAuditOrigin, OrderAuditResult, UNRESOLVED_ORDER_WINDOW_MS};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::session::SessionView;
use contract::{Broker, SymbolCode};
use serde_json::Value;

fn command(account: &str) -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
}

fn key(text: &str) -> IdempotencyKey {
    IdempotencyKey::parse(text).unwrap()
}

async fn post(harness: &Harness, record: &GatewayAuditRecord) -> u16 {
    reqwest::Client::new().post(format!("{}/internal/v1/audit", harness.base)).header("authorization", format!("Bearer {}", common::INTERNAL_TOKEN)).header("content-type", "application/json").body(serde_json::to_string(record).unwrap()).send().await.unwrap().status().as_u16()
}

async fn status_with(harness: &Harness, token: Option<&str>, query: &str) -> reqwest::Response {
    let request = reqwest::Client::new().get(format!("{}/internal/v1/gateway/drain-status{query}", harness.base));
    match token {
        Some(token) => request.header("authorization", format!("Bearer {token}")),
        None => request,
    }
    .send()
    .await
    .unwrap()
}

async fn status(harness: &Harness, since_ms: i64) -> Value {
    status_with(harness, Some(common::INTERNAL_TOKEN), &format!("?since_ms={since_ms}")).await.json().await.unwrap()
}

struct Seat {
    account: contract::ticket::AccountId,
}

async fn seat(harness: &Harness, subject: &str) -> Seat {
    let mut browser = harness.login("google", subject).await;
    let view: SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    Seat { account: view.account }
}

fn record(seat: &Seat, at_ms: i64, event: AuditEvent) -> GatewayAuditRecord {
    GatewayAuditRecord { account: seat.account, device_key: None, at_ms, event }
}

async fn app_intent(harness: &Harness, seat: &Seat, at_ms: i64) {
    let intent = api::store::NewOrderIntent { key: key("order-key-app-0000001"), command: command("87654321"), origin: OrderAuditOrigin::App };
    assert_eq!(harness.store.record_order_intent(seat.account, None, intent, at_ms).await.unwrap(), api::store::OrderIntentOutcome::Recorded);
}

fn connected() -> AuditEvent {
    AuditEvent::BrokerConnected {
        broker: Broker::Kiwoom,
        key_fingerprint: contract::envelope::BrokerKeyFingerprint::of(Broker::Kiwoom, &contract::secret::SecretText::new("synthetic-app-key".to_owned())),
    }
}

#[tokio::test]
async fn it_counts_only_gateway_exclusive_events_and_leaves_direct_web_and_app_events_out() {
    let harness = Harness::start().await;
    let seat = seat(&harness, "drain-one").await;
    let now = harness.now_ms();
    app_intent(&harness, &seat, now - 4_000).await;
    assert_eq!(
        harness
            .store
            .record_order_result(seat.account, None, &key("order-key-app-0000001"), OrderAuditResult::Accepted { order_no: OrderNo::parse("1").unwrap() }, now - 3_500)
            .await
            .unwrap(),
        api::store::OrderResultOutcome::Recorded
    );
    harness.store.append_audit(seat.account, now - 3_000, None, AuditEvent::OrderSwitch { enabled: true }).await.unwrap();
    let direct_only = status(&harness, now - 10_000).await;
    assert_eq!(direct_only["gatewayEvents"], 0);
    assert!(direct_only["lastGatewayEventAtMs"].is_null());
    assert_eq!(direct_only["unresolvedGatewayIntents"], 0);

    assert_eq!(post(&harness, &record(&seat, now - 2_000, connected())).await, 204);
    assert_eq!(post(&harness, &record(&seat, now - 1_500, AuditEvent::OrderSwitch { enabled: true })).await, 204);
    assert_eq!(post(&harness, &record(&seat, now - 1_000, AuditEvent::OrderIntent { idempotency_key: key("order-key-gw-0000001"), command: command("12345678") })).await, 204);
    let body = status(&harness, now - 10_000).await;
    assert_eq!(body["gatewayEvents"], 2);
    assert_eq!(body["lastGatewayEventAtMs"], now - 1_000);
    assert_eq!(body["unresolvedGatewayIntents"], 1);
}

#[tokio::test]
async fn it_sums_every_account_and_the_since_boundary_is_inclusive() {
    let harness = Harness::start().await;
    let first = seat(&harness, "drain-first").await;
    let second = seat(&harness, "drain-second").await;
    let now = harness.now_ms();
    assert_eq!(post(&harness, &record(&first, now - 3_000, connected())).await, 204);
    assert_eq!(post(&harness, &record(&second, now - 2_000, AuditEvent::BrokerDisconnected { broker: Broker::Kiwoom })).await, 204);
    assert_eq!(status(&harness, now - 3_000).await["gatewayEvents"], 2);
    assert_eq!(status(&harness, now - 2_999).await["gatewayEvents"], 1);
    assert_eq!(status(&harness, now - 2_000).await["gatewayEvents"], 1);
    let none = status(&harness, now - 1_999).await;
    assert_eq!(none["gatewayEvents"], 0);
    assert!(none["lastGatewayEventAtMs"].is_null());
}

#[tokio::test]
async fn a_settled_gateway_intent_is_not_unresolved_and_the_window_is_the_unresolved_list_window() {
    let harness = Harness::start().await;
    let seat = seat(&harness, "drain-window").await;
    let now = harness.now_ms();
    let intent = |text: &str, account: &str| AuditEvent::OrderIntent { idempotency_key: key(text), command: command(account) };
    for body in [
        record(&seat, now - 5_000, intent("order-key-gw-0000001", "12345678")),
        record(&seat, now - 4_900, AuditEvent::OrderResult { idempotency_key: key("order-key-gw-0000001"), result: OrderAuditResult::Accepted { order_no: OrderNo::parse("77").unwrap() } }),
        record(&seat, now - 4_000, intent("order-key-gw-0000002", "11111111")),
        record(&seat, now - 3_000, intent("order-key-gw-0000003", "22222222")),
        record(&seat, now - 2_900, AuditEvent::OrderResult { idempotency_key: key("order-key-gw-0000003"), result: OrderAuditResult::Unknown }),
    ] {
        assert_eq!(post(&harness, &body).await, 204);
    }
    let body = status(&harness, now - 10_000).await;
    assert_eq!(body["gatewayEvents"], 3);
    assert_eq!(body["unresolvedGatewayIntents"], 2);
    harness.clock.advance_ms(UNRESOLVED_ORDER_WINDOW_MS - 4_000);
    assert_eq!(status(&harness, now - 10_000).await["unresolvedGatewayIntents"], 2);
    harness.clock.advance_ms(1);
    let after = status(&harness, now - 10_000).await;
    assert_eq!(after["unresolvedGatewayIntents"], 1);
    assert_eq!(after["gatewayEvents"], 3);
}

#[tokio::test]
async fn it_needs_the_internal_token_and_a_since_ms() {
    let harness = Harness::start().await;
    assert_eq!(status_with(&harness, None, "?since_ms=0").await.status(), 401);
    assert_eq!(status_with(&harness, Some("wrong-token-wrong-token-wrong-token-x"), "?since_ms=0").await.status(), 401);
    assert_eq!(status_with(&harness, Some(common::INTERNAL_TOKEN), "").await.status(), 400);
    assert_eq!(status_with(&harness, Some(common::INTERNAL_TOKEN), "?since_ms=abc").await.status(), 400);
    assert_eq!(status_with(&harness, Some(common::INTERNAL_TOKEN), "?since_ms=0").await.status(), 200);
}
