use crate::common;

use common::Harness;
use contract::Broker;
use contract::SymbolCode;
use contract::audit::{AuditEvent, OrderAuditResult, OrderUnresolvedList};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::session::SessionView;

fn command() -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash }
}

async fn get(harness: &Harness, token: &str, account: &str) -> reqwest::Response {
    reqwest::Client::new().get(format!("{}/internal/v1/orders/unresolved", harness.base)).query(&[("account", account)]).header("authorization", format!("Bearer {token}")).send().await.unwrap()
}

#[tokio::test]
async fn the_internal_route_lists_intents_without_a_settling_result_even_far_back_in_the_log() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "reviver").await;
    let view: SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let now = harness.now_ms();
    let intent = |key: &str| AuditEvent::OrderIntent { idempotency_key: IdempotencyKey::parse(key).unwrap(), command: command() };
    let result = |key: &str, result: OrderAuditResult| AuditEvent::OrderResult { idempotency_key: IdempotencyKey::parse(key).unwrap(), result };
    for (at_ms, event) in [
        (now - 5_000, intent("order-key-000000001")),
        (now - 4_900, result("order-key-000000001", OrderAuditResult::Unknown)),
        (now - 4_000, intent("order-key-000000002")),
        (now - 3_900, result("order-key-000000002", OrderAuditResult::Accepted { order_no: OrderNo::parse("77").unwrap() })),
        (now - 3_000, intent("order-key-000000003")),
    ] {
        harness.store.append_audit(view.account, at_ms, None, event).await.unwrap();
    }
    for _ in 0..10 {
        let batch = (0..60).map(|_| harness.store.append_audit(view.account, now - 1_000, None, AuditEvent::OrderSwitch { enabled: true }));
        futures_util::future::try_join_all(batch).await.unwrap();
    }
    let listed: OrderUnresolvedList = get(&harness, common::INTERNAL_TOKEN, &view.account.to_base64url()).await.json().await.unwrap();
    let keys: Vec<_> = listed.orders.iter().map(|order| order.idempotency_key.as_str().to_owned()).collect();
    assert_eq!(keys, vec!["order-key-000000001", "order-key-000000003"]);
    assert_eq!(listed.orders[0].at_ms, now - 5_000);
    assert_eq!(listed.claimed, vec![OrderNo::parse("77").unwrap()]);
}

#[tokio::test]
async fn the_internal_route_needs_the_internal_token_and_a_well_formed_account() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "reviver").await;
    let view: SessionView = browser.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    assert_eq!(get(&harness, "wrong-token-wrong-token-wrong-token-x", &view.account.to_base64url()).await.status(), 401);
    assert_eq!(get(&harness, common::INTERNAL_TOKEN, "not-an-account").await.status(), 400);
    let empty: OrderUnresolvedList = get(&harness, common::INTERNAL_TOKEN, &view.account.to_base64url()).await.json().await.unwrap();
    assert!(empty.orders.is_empty());
}
