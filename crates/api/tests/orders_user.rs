mod common;

use api::settings::ScheduledRuns;
use common::{Browser, Device, Harness, INTERNAL_TOKEN, Options};
use contract::audit::{AuditEvent, AuditPage, GatewayAuditRecord, OrderAuditOrigin, OrderAuditResult, OrderResolvedBy, OrderUnresolvedList};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderResolution, SignedOrderSwitch};
use contract::orders_user::{OrderAuditResultRequest, OrderIntentOpenList, OrderIntentReply, OrderIntentRequest, OrderIntentState};
use contract::session::{ApiErrorBody, SessionView};
use contract::ticket::AccountId;
use contract::{Broker, SymbolCode};
use reqwest::Method;
use serde_json::json;

struct Seat {
    browser: Browser,
    device: Device,
    account: AccountId,
}

async fn seat(harness: &Harness, subject: &str) -> Seat {
    let device = Device::new();
    let mut browser = harness.login("google", subject).await;
    assert_eq!(browser.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);
    let url = format!("{}/v1/session", browser.base);
    let view: SessionView = browser.get(&url).await.json().await.unwrap();
    Seat { browser, device, account: view.account }
}

fn key(text: &str) -> IdempotencyKey {
    IdempotencyKey::parse(text).unwrap()
}

fn target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

fn place_at(account: &str, quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: target(account), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity }
}

fn place(quantity: u32) -> OrderCommand {
    place_at("12345678", quantity)
}

fn cancel() -> OrderCommand {
    OrderCommand::Cancel { target: target("12345678"), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("77").unwrap(), quantity: None }
}

fn signed(device: &Device, command: OrderCommand, key: &IdempotencyKey, signed_at_ms: i64) -> SignedOrder {
    let signature = device.sign(&command.signing_input(key, signed_at_ms));
    SignedOrder { device_key: device.public_key(), command, idempotency_key: key.clone(), signed_at_ms, signature }
}

fn intent_body(order: SignedOrder, origin: OrderAuditOrigin) -> String {
    serde_json::to_string(&OrderIntentRequest { order, origin }).unwrap()
}

impl Seat {
    async fn intent(&mut self, harness: &Harness, command: OrderCommand, key_text: &str) -> reqwest::Response {
        let body = intent_body(signed(&self.device, command, &key(key_text), harness.now_ms()), OrderAuditOrigin::Web);
        self.browser.post("/v1/orders/intent", &body).await
    }

    async fn result(&mut self, key_text: &str, result: OrderAuditResult) -> reqwest::Response {
        let body = serde_json::to_string(&OrderAuditResultRequest { idempotency_key: key(key_text), result, resolution: None }).unwrap();
        self.browser.post("/v1/orders/result", &body).await
    }

    async fn audit(&mut self) -> Vec<AuditEvent> {
        let url = format!("{}/v1/audit", self.browser.base);
        let page: AuditPage = self.browser.get(&url).await.json().await.unwrap();
        page.records.iter().map(|record| record.entry().unwrap().event).collect()
    }

    async fn open(&mut self) -> OrderIntentOpenList {
        let url = format!("{}/v1/orders/unresolved", self.browser.base);
        let response = self.browser.get(&url).await;
        assert_eq!(response.status(), 200);
        response.json().await.unwrap()
    }
}

async fn code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

async fn recorded(response: reqwest::Response, expected: OrderIntentState) {
    assert_eq!(response.status(), 200);
    assert_eq!(response.json::<OrderIntentReply>().await.unwrap().state, expected);
}

fn user_intents(events: &[AuditEvent]) -> usize {
    events.iter().filter(|event| matches!(event, AuditEvent::UserOrderIntent { .. })).count()
}

async fn post_gateway_audit(harness: &Harness, record: &GatewayAuditRecord) {
    let response = reqwest::Client::new().post(format!("{}/internal/v1/audit", harness.base)).bearer_auth(INTERNAL_TOKEN).json(record).send().await.unwrap();
    assert_eq!(response.status(), 204);
}

#[tokio::test]
async fn an_intent_is_recorded_first_and_a_resend_with_the_same_order_is_a_duplicate() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "intent").await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Duplicate).await;
    let events = seat.audit().await;
    assert_eq!(user_intents(&events), 1);
    let recorded_intent = events.iter().find_map(|event| match event {
        AuditEvent::UserOrderIntent { origin, idempotency_key, command } => Some((*origin, idempotency_key.clone(), command.clone())),
        _ => None,
    });
    assert_eq!(recorded_intent, Some((OrderAuditOrigin::Web, key("order-key-000000001"), place(1))));
    assert_eq!(code(seat.intent(&harness, place(2), "order-key-000000001").await).await, (409, "idempotency_conflict".to_owned()));
    assert_eq!(user_intents(&seat.audit().await), 1);
}

#[tokio::test]
async fn an_intent_needs_a_fresh_valid_signature_from_the_session_device_and_the_same_origin() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "signing").await;
    let now = harness.now_ms();
    let other = Device::new();
    let by_other = signed(&other, place(1), &key("order-key-000000001"), now);
    assert_eq!(code(seat.browser.post("/v1/orders/intent", &intent_body(by_other, OrderAuditOrigin::Web)).await).await, (401, "bad_signature".to_owned()));

    let mut forged = signed(&seat.device, place(1), &key("order-key-000000002"), now);
    forged.command = place(9);
    assert_eq!(code(seat.browser.post("/v1/orders/intent", &intent_body(forged, OrderAuditOrigin::App)).await).await, (401, "bad_signature".to_owned()));

    let old = signed(&seat.device, place(1), &key("order-key-000000003"), now - 31_000);
    assert_eq!(code(seat.browser.post("/v1/orders/intent", &intent_body(old, OrderAuditOrigin::Web)).await).await, (401, "stale_signature".to_owned()));

    let fresh = intent_body(signed(&seat.device, place(1), &key("order-key-000000004"), now), OrderAuditOrigin::Web);
    let cross = seat.browser.send_from(Method::POST, "/v1/orders/intent", &fresh, "https://attacker.example").await;
    assert_eq!(code(cross).await, (403, "forbidden".to_owned()));

    let gateway_origin = intent_body(signed(&seat.device, place(1), &key("order-key-000000005"), now), OrderAuditOrigin::Gateway);
    assert_eq!(code(seat.browser.post("/v1/orders/intent", &gateway_origin).await).await, (400, "invalid_request".to_owned()));

    let mut unbound = harness.login("google", "no-device").await;
    assert_eq!(code(unbound.post("/v1/orders/intent", &fresh).await).await, (409, "device_key_required".to_owned()));
    assert_eq!(code(harness.browser().post("/v1/orders/intent", &fresh).await).await, (401, "unauthorized".to_owned()));
    assert_eq!(user_intents(&seat.audit().await), 0);
    assert_eq!(harness.store.order_rows_of(seat.account).await.unwrap(), 0);
}

#[tokio::test]
async fn an_open_intent_fences_new_places_on_that_account_but_not_cancels_or_other_accounts() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "fence").await;
    let mut other_user = self::seat(&harness, "fence-other-user").await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;

    assert_eq!(code(seat.intent(&harness, place(2), "order-key-000000002").await).await, (409, "unknown_pending".to_owned()));
    recorded(seat.intent(&harness, cancel(), "order-key-000000003").await, OrderIntentState::Recorded).await;
    recorded(seat.intent(&harness, place_at("87654321", 1), "order-key-000000004").await, OrderIntentState::Recorded).await;
    recorded(other_user.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;

    assert_eq!(seat.result("order-key-000000001", OrderAuditResult::Unknown).await.status(), 204);
    assert_eq!(code(seat.intent(&harness, place(2), "order-key-000000002").await).await, (409, "unknown_pending".to_owned()));
    assert_eq!(seat.result("order-key-000000001", OrderAuditResult::Duplicate).await.status(), 204);
    assert_eq!(code(seat.intent(&harness, place(2), "order-key-000000002").await).await, (409, "unknown_pending".to_owned()));

    let accepted = OrderAuditResult::Accepted { order_no: OrderNo::parse("0000123").unwrap() };
    assert_eq!(seat.result("order-key-000000001", accepted).await.status(), 204);
    assert_eq!(code(seat.intent(&harness, place(2), "order-key-000000002").await).await, (409, "unknown_pending".to_owned()), "취소 의도도 결과가 없으면 막는다");
    let cancelled = OrderAuditResult::Accepted { order_no: OrderNo::parse("0000124").unwrap() };
    assert_eq!(seat.result("order-key-000000003", cancelled).await.status(), 204);
    recorded(seat.intent(&harness, place(2), "order-key-000000002").await, OrderIntentState::Recorded).await;
    assert_eq!(code(seat.intent(&harness, place(3), "order-key-000000005").await).await, (409, "unknown_pending".to_owned()));
}

#[tokio::test]
async fn a_probe_resolution_or_a_refusal_lifts_the_fence() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "lifting").await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    let resolved = OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::Probe };
    assert_eq!(seat.result("order-key-000000001", resolved).await.status(), 204);
    recorded(seat.intent(&harness, place(2), "order-key-000000002").await, OrderIntentState::Recorded).await;
    let refused = OrderAuditResult::Refused { code: contract::gateway::GatewayErrorCode::BusinessRejected };
    assert_eq!(seat.result("order-key-000000002", refused).await.status(), 204);
    recorded(seat.intent(&harness, place(3), "order-key-000000003").await, OrderIntentState::Recorded).await;
}

#[tokio::test]
async fn a_gateway_origin_open_intent_fences_the_user_path_and_shows_its_origin() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "gateway-fence").await;
    let now = harness.now_ms();
    let account = seat.account;
    let from_gateway = |event: AuditEvent| GatewayAuditRecord { account, device_key: None, at_ms: now, event };
    post_gateway_audit(&harness, &from_gateway(AuditEvent::OrderIntent { idempotency_key: key("order-key-000000009"), command: place(5) })).await;
    assert_eq!(harness.store.open_order_rows_of(seat.account).await.unwrap(), 1);
    assert_eq!(code(seat.intent(&harness, place(1), "order-key-000000001").await).await, (409, "unknown_pending".to_owned()));
    let open = seat.open().await;
    assert_eq!(open.orders.iter().map(|order| (order.idempotency_key.as_str().to_owned(), order.origin)).collect::<Vec<_>>(), vec![("order-key-000000009".to_owned(), OrderAuditOrigin::Gateway)]);

    post_gateway_audit(&harness, &from_gateway(AuditEvent::OrderResult { idempotency_key: key("order-key-000000009"), result: OrderAuditResult::Accepted { order_no: OrderNo::parse("5").unwrap() } })).await;
    assert_eq!(harness.store.open_order_rows_of(seat.account).await.unwrap(), 0);
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    let internal: OrderUnresolvedList = reqwest::Client::new()
        .get(format!("{}/internal/v1/orders/unresolved", harness.base))
        .query(&[("account", account.to_base64url())])
        .bearer_auth(INTERNAL_TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(internal.orders.is_empty(), "게이트웨이 목록에는 사용자 경로 의도가 섞이지 않는다");
}

#[tokio::test]
async fn simultaneous_places_on_one_broker_account_let_exactly_one_through() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "racing").await;
    let now = harness.now_ms();
    let bodies: Vec<String> = (1..=2).map(|index| intent_body(signed(&seat.device, place(index), &key(&format!("order-key-00000000{index}")), now), OrderAuditOrigin::Web)).collect();
    let mut second = seat.browser.on(seat.browser.base.clone());
    let (one, two) = tokio::join!(seat.browser.post("/v1/orders/intent", &bodies[0]), second.post("/v1/orders/intent", &bodies[1]));
    let mut statuses = [one.status().as_u16(), two.status().as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    assert_eq!(user_intents(&seat.audit().await), 1);
}

#[tokio::test]
async fn results_attach_to_a_known_intent_once_and_a_different_settled_result_conflicts() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "results").await;
    assert_eq!(code(seat.result("order-key-000000001", OrderAuditResult::Unknown).await).await, (404, "order_intent_not_found".to_owned()));
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    let accepted = || OrderAuditResult::Accepted { order_no: OrderNo::parse("0000123").unwrap() };
    assert_eq!(seat.result("order-key-000000001", accepted()).await.status(), 204);
    assert_eq!(seat.result("order-key-000000001", accepted()).await.status(), 204);
    let other = OrderAuditResult::Accepted { order_no: OrderNo::parse("0000124").unwrap() };
    assert_eq!(code(seat.result("order-key-000000001", other).await).await, (409, "result_conflict".to_owned()));
    let results = seat.audit().await.into_iter().filter(|event| matches!(event, AuditEvent::OrderResult { .. })).count();
    assert_eq!(results, 1);
    let mut stranger = self::seat(&harness, "results-stranger").await;
    assert_eq!(code(stranger.result("order-key-000000001", OrderAuditResult::Unknown).await).await, (404, "order_intent_not_found".to_owned()));
}

#[tokio::test]
async fn a_user_resolution_needs_a_matching_device_signature() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "resolving").await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    let order_no = Some(OrderNo::parse("0000555").unwrap());
    let resolved = OrderAuditResult::Resolved { order_no: order_no.clone(), by: OrderResolvedBy::User };
    assert_eq!(code(seat.result("order-key-000000001", resolved.clone()).await).await, (400, "invalid_request".to_owned()));

    let resolution = |device: &Device, key_text: &str, order_no: Option<OrderNo>, signed_at_ms: i64| SignedOrderResolution {
        device_key: device.public_key(),
        idempotency_key: key(key_text),
        signature: device.sign(&SignedOrderResolution::signing_input_of(&key(key_text), order_no.as_ref(), signed_at_ms)),
        order_no,
        signed_at_ms,
    };
    let send = |resolution: SignedOrderResolution, result: OrderAuditResult| serde_json::to_string(&OrderAuditResultRequest { idempotency_key: key("order-key-000000001"), result, resolution: Some(resolution) }).unwrap();
    let now = harness.now_ms();
    let wrong_key = send(resolution(&seat.device, "order-key-000000002", order_no.clone(), now), resolved.clone());
    assert_eq!(code(seat.browser.post("/v1/orders/result", &wrong_key).await).await, (400, "invalid_request".to_owned()));
    let stranger = send(resolution(&Device::new(), "order-key-000000001", order_no.clone(), now), resolved.clone());
    assert_eq!(code(seat.browser.post("/v1/orders/result", &stranger).await).await, (401, "bad_signature".to_owned()));
    let stale = send(resolution(&seat.device, "order-key-000000001", order_no.clone(), now - 31_000), resolved.clone());
    assert_eq!(code(seat.browser.post("/v1/orders/result", &stale).await).await, (401, "stale_signature".to_owned()));
    let unneeded = send(resolution(&seat.device, "order-key-000000001", None, now), OrderAuditResult::Unknown);
    assert_eq!(code(seat.browser.post("/v1/orders/result", &unneeded).await).await, (400, "invalid_request".to_owned()));
    assert!(seat.open().await.orders.iter().any(|order| order.idempotency_key.as_str() == "order-key-000000001"));

    let good = send(resolution(&seat.device, "order-key-000000001", order_no, now), resolved);
    assert_eq!(seat.browser.post("/v1/orders/result", &good).await.status(), 204);
    let open = seat.open().await;
    assert!(open.orders.is_empty());
    assert_eq!(open.claimed, vec![OrderNo::parse("0000555").unwrap()]);
}

#[tokio::test]
async fn the_order_switch_is_signed_and_audited_with_the_device_key() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "switching").await;
    let now = harness.now_ms();
    let switch = |device: &Device, enabled: bool, signed_at_ms: i64| {
        let signature = device.sign(&SignedOrderSwitch::signing_input(enabled, signed_at_ms));
        serde_json::to_string(&SignedOrderSwitch { device_key: device.public_key(), enabled, signed_at_ms, signature }).unwrap()
    };
    assert_eq!(seat.browser.post("/v1/orders/switch", &switch(&seat.device, true, now)).await.status(), 204);
    assert_eq!(seat.browser.post("/v1/orders/switch", &switch(&seat.device, false, now)).await.status(), 204);
    assert_eq!(code(seat.browser.post("/v1/orders/switch", &switch(&Device::new(), true, now)).await).await, (401, "bad_signature".to_owned()));
    assert_eq!(code(seat.browser.post("/v1/orders/switch", &switch(&seat.device, true, now - 31_000)).await).await, (401, "stale_signature".to_owned()));
    let switches: Vec<bool> = seat.audit().await.iter().filter_map(|event| match event {
        AuditEvent::OrderSwitch { enabled } => Some(*enabled),
        _ => None,
    }).collect();
    assert_eq!(switches, vec![true, false]);
}

#[tokio::test]
async fn the_unresolved_list_is_the_accounts_own_and_marks_each_origin() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "listing").await;
    let mut other = self::seat(&harness, "listing-other").await;
    let now = harness.now_ms();
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    recorded(seat.intent(&harness, place_at("87654321", 1), "order-key-000000002").await, OrderIntentState::Recorded).await;
    let app_order = intent_body(signed(&seat.device, place_at("11112222", 1), &key("order-key-000000003"), now), OrderAuditOrigin::App);
    assert_eq!(seat.browser.post("/v1/orders/intent", &app_order).await.status(), 200);
    assert_eq!(seat.result("order-key-000000002", OrderAuditResult::Refused { code: contract::gateway::GatewayErrorCode::BusinessRejected }).await.status(), 204);
    let listed: Vec<_> = seat.open().await.orders.iter().map(|order| (order.idempotency_key.as_str().to_owned(), order.origin)).collect();
    assert_eq!(listed, vec![("order-key-000000001".to_owned(), OrderAuditOrigin::Web), ("order-key-000000003".to_owned(), OrderAuditOrigin::App)]);
    assert!(other.open().await.orders.is_empty());
    assert_eq!(harness.browser().get(&format!("{}/v1/orders/unresolved", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn deleting_an_account_removes_its_order_intents() {
    let harness = Harness::start().await;
    let mut leaving = seat(&harness, "order-leaving").await;
    let mut staying = seat(&harness, "order-staying").await;
    recorded(leaving.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    recorded(staying.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    assert_eq!(leaving.browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(harness.store.order_rows_of(leaving.account).await.unwrap(), 0);
    assert_eq!(harness.store.order_rows_of(staying.account).await.unwrap(), 1);
}

#[tokio::test]
async fn an_intent_older_than_the_ledger_window_no_longer_fences() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "aging").await;
    recorded(seat.intent(&harness, place(1), "order-key-000000001").await, OrderIntentState::Recorded).await;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    recorded(seat.intent(&harness, place(2), "order-key-000000002").await, OrderIntentState::Recorded).await;
    assert_eq!(harness.store.order_rows_of(seat.account).await.unwrap(), 1);
}

#[tokio::test]
async fn the_accumulate_lease_is_refused_while_scheduled_runs_are_off() {
    let off = Harness::start_with(Options { accumulate: ScheduledRuns::Off, ..Options::default() }).await;
    let mut seat = seat(&off, "accumulate-off").await;
    let refused = seat.browser.send(Method::PUT, "/v1/accumulate/lease", &json!({}).to_string()).await;
    assert_eq!(code(refused).await, (503, "accumulate_off".to_owned()));
    assert_eq!(seat.browser.get(&format!("{}/v1/accumulate/lease", seat.browser.base)).await.status(), 404);

    let on = Harness::start().await;
    let mut seat = self::seat(&on, "accumulate-on").await;
    let passes_the_gate = seat.browser.send(Method::PUT, "/v1/accumulate/lease", &json!({}).to_string()).await;
    assert_eq!(passes_the_gate.status(), 400);
}
