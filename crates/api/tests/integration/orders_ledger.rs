use crate::common;

use api::store::NewOrderIntent;
use common::{Browser, Device, Harness};
use contract::audit::{AuditEvent, AuditPage, OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderResolution};
use contract::key_owner::{KeyOwnerBeatReply, KeyOwnerClaim, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use contract::order_diagnostic::{OrderAnswerStage, OrderDiagnostic, OrderDiagnosticRequest, OrderUnknownCause};
use contract::orders_user::{ORDER_ANSWER_LATEST_MS, OrderAuditResultRequest, OrderIntentLedgerReply, OrderIntentOpenList, OrderIntentRequest, OrderIntentState, OrderLedgerRefusal, OrderLedgerResult, OrderLedgerView, OrderResultLedgerReply, OrderSendStartRequest};
use contract::session::SessionView;
use contract::ticket::AccountId;
use contract::{Broker, SymbolCode};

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

fn order_no(text: &str) -> OrderNo {
    OrderNo::parse(text).unwrap()
}

fn place_at(account: &str, quantity: u32) -> OrderCommand {
    let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() };
    OrderCommand::Place { target, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity, funding: contract::gateway::OrderFunding::Cash }
}

fn place(quantity: u32) -> OrderCommand {
    place_at("12345678", quantity)
}

fn cancel() -> OrderCommand {
    let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() };
    OrderCommand::Cancel { target, symbol: SymbolCode::parse("005930").unwrap(), original_order_no: order_no("77"), quantity: None }
}

fn accepted(number: &str) -> OrderAuditResult {
    OrderAuditResult::Accepted { order_no: order_no(number) }
}

fn user_confirmed() -> OrderAuditResult {
    OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::User }
}

impl Seat {
    async fn intent_with(&mut self, harness: &Harness, command: OrderCommand, key_text: &str, path: &str) -> reqwest::Response {
        self.intent_with_confirm(harness, command, key_text, path, false).await
    }

    async fn intent_with_confirm(&mut self, harness: &Harness, command: OrderCommand, key_text: &str, path: &str, confirm_high_value: bool) -> reqwest::Response {
        let now = harness.now_ms();
        let signature = self.device.sign(&command.signing_input(&key(key_text), now));
        let order = SignedOrder { device_key: self.device.public_key(), command, idempotency_key: key(key_text), signed_at_ms: now, signature };
        self.browser.post(path, &serde_json::to_string(&OrderIntentRequest { order, origin: OrderAuditOrigin::Web, confirm_high_value }).unwrap()).await
    }

    async fn intent(&mut self, harness: &Harness, command: OrderCommand, key_text: &str) -> reqwest::Response {
        self.intent_with(harness, command, key_text, "/v1/orders/intent?ledger=1").await
    }

    async fn result(&mut self, key_text: &str, result: OrderAuditResult) -> reqwest::Response {
        let body = serde_json::to_string(&OrderAuditResultRequest { idempotency_key: key(key_text), result, resolution: None }).unwrap();
        self.browser.post("/v1/orders/result?ledger=1", &body).await
    }

    async fn confirm(&mut self, harness: &Harness, key_text: &str) -> reqwest::Response {
        let now = harness.now_ms();
        let resolution = SignedOrderResolution {
            device_key: self.device.public_key(),
            idempotency_key: key(key_text),
            order_no: None,
            signed_at_ms: now,
            signature: self.device.sign(&SignedOrderResolution::signing_input_of(&key(key_text), None, now)),
        };
        let body = serde_json::to_string(&OrderAuditResultRequest { idempotency_key: key(key_text), result: user_confirmed(), resolution: Some(resolution) }).unwrap();
        self.browser.post("/v1/orders/result?ledger=1", &body).await
    }

    async fn send_started(&mut self, key_text: &str) -> reqwest::Response {
        let body = serde_json::to_string(&OrderSendStartRequest { idempotency_key: key(key_text) }).unwrap();
        self.browser.post("/v1/orders/send-started", &body).await
    }

    async fn ledger(&mut self, asked: &str) -> reqwest::Response {
        let url = format!("{}/v1/orders/ledger?results={asked}", self.browser.base);
        self.browser.get(&url).await
    }

    async fn view(&mut self, asked: &str) -> OrderLedgerView {
        let response = self.ledger(asked).await;
        assert_eq!(response.status(), 200);
        response.json().await.unwrap()
    }

    async fn unresolved(&mut self) -> OrderIntentOpenList {
        let url = format!("{}/v1/orders/unresolved", self.browser.base);
        self.browser.get(&url).await.json().await.unwrap()
    }

    async fn results_in_audit(&mut self, key_text: &str) -> Vec<OrderAuditResult> {
        let url = format!("{}/v1/audit", self.browser.base);
        let page: AuditPage = self.browser.get(&url).await.json().await.unwrap();
        page.records
            .iter()
            .filter_map(|record| match record.entry().unwrap().event {
                AuditEvent::OrderResult { idempotency_key, result } if idempotency_key.as_str() == key_text => Some(result),
                _ => None,
            })
            .collect()
    }
}

async fn intent_reply(response: reqwest::Response) -> OrderIntentLedgerReply {
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn result_reply(response: reqwest::Response) -> OrderResultLedgerReply {
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn refusal(response: reqwest::Response) -> (u16, OrderLedgerRefusal) {
    let status = response.status().as_u16();
    (status, response.json().await.unwrap())
}

fn open_keys(open: &[contract::orders_user::OrderIntentOpen]) -> Vec<&str> {
    open.iter().map(|order| order.idempotency_key.as_str()).collect()
}

fn marks(open: &[contract::orders_user::OrderIntentOpen]) -> Vec<(&str, bool)> {
    open.iter().map(|order| (order.idempotency_key.as_str(), order.send_started)).collect()
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: contract::session::ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

#[tokio::test]
async fn a_recorded_intent_answers_with_the_snapshot_that_holds_it_and_a_higher_version() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-recorded").await;
    let before = seat.view("").await;
    assert_eq!((before.version, before.open.len()), (0, 0));

    let recorded = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(recorded.state, OrderIntentState::Recorded);
    assert!(recorded.ledger.version > before.version, "새 주문의 의도 응답은 그 전 읽기보다 버전이 높다(F74)");
    assert_eq!(open_keys(&recorded.ledger.open), vec!["order-key-000000001"]);
    assert_eq!(recorded.ledger.open[0].origin, OrderAuditOrigin::Web);
    assert_eq!(recorded.result, None);

    let duplicate = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(duplicate.state, OrderIntentState::Duplicate);
    assert_eq!(duplicate.ledger, recorded.ledger);
}

#[tokio::test]
async fn a_fenced_intent_carries_the_snapshot_that_fenced_it() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-fenced").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    let first = result_reply(seat.result("order-key-000000001", OrderAuditResult::Unknown).await).await;
    let (status, fenced) = refusal(seat.intent(&harness, place(2), "order-key-000000002").await).await;
    assert_eq!((status, fenced.code.as_str()), (409, "unknown_pending"));
    assert_eq!(fenced.ledger, first.ledger, "막힌 응답이 그 계좌를 막은 열린 행을 싣는다(F70)");
    assert_eq!(fenced.result, None);

    let (status, conflict) = refusal(seat.intent(&harness, place(3), "order-key-000000001").await).await;
    assert_eq!((status, conflict.code.as_str()), (409, "idempotency_conflict"));
    assert_eq!(conflict.ledger, first.ledger);
}

#[tokio::test]
async fn the_version_moves_only_when_a_row_opens_closes_or_turns_unknown() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-version").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await.ledger.version;
    let unknown = result_reply(seat.result("order-key-000000001", OrderAuditResult::Unknown).await).await;
    assert_eq!(unknown.ledger.version, opened + 1);
    assert!(unknown.ledger.open[0].unknown_reported);
    assert_eq!(unknown.result, OrderAuditResult::Unknown);
    assert_eq!(open_keys(&unknown.ledger.open), vec!["order-key-000000001"]);
    assert_eq!(result_reply(seat.result("order-key-000000001", OrderAuditResult::Duplicate).await).await.ledger.version, opened + 1);
    refusal(seat.intent(&harness, place(2), "order-key-000000002").await).await;
    assert_eq!(seat.view("").await.version, opened + 1);

    let closed = result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    assert_eq!(closed.ledger.version, opened + 2);
    assert!(closed.ledger.open.is_empty(), "울타리는 서버 행이 닫힐 때만 풀린다(F26)");
    assert_eq!(result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await.ledger.version, opened + 2);

    let cancel_opened = intent_reply(seat.intent(&harness, cancel(), "order-key-000000003").await).await;
    assert_eq!(cancel_opened.ledger.version, opened + 3);
    assert!(cancel_opened.ledger.open.is_empty(), "정정·취소는 열린 목록에 들지 않는다");
    assert_eq!(result_reply(seat.result("order-key-000000003", OrderAuditResult::Unknown).await).await.ledger.version, opened + 4);
}

#[tokio::test]
async fn a_duplicate_of_a_closed_intent_returns_the_result_the_server_kept() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-duplicate").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    let duplicate = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(duplicate.state, OrderIntentState::Duplicate);
    assert_eq!(duplicate.result, Some(accepted("0000123")));
}

#[tokio::test]
async fn a_broker_numbered_result_after_a_user_confirmation_wins() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-rule3-user-first").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    let confirmed = result_reply(seat.confirm(&harness, "order-key-000000001").await).await;
    assert_eq!(confirmed.result, user_confirmed());
    assert!(confirmed.ledger.open.is_empty());

    let engine = result_reply(seat.result("order-key-000000001", accepted("0000222")).await).await;
    assert_eq!(engine.result, accepted("0000222"), "거짓 주문되지 않음이 최종이 될 수 없다(F71)");
    assert_eq!(engine.ledger.version, confirmed.ledger.version + 1);
    let view = seat.view("order-key-000000001").await;
    assert_eq!(view.results, vec![OrderLedgerResult { idempotency_key: key("order-key-000000001"), result: accepted("0000222") }]);
    assert_eq!(view.claimed, vec![order_no("0000222")]);
    assert_eq!(seat.results_in_audit("order-key-000000001").await, vec![user_confirmed(), accepted("0000222")]);
}

#[tokio::test]
async fn a_user_confirmation_after_the_engine_result_is_refused_with_the_kept_result() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-rule3-engine-first").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    let engine = result_reply(seat.result("order-key-000000001", accepted("0000222")).await).await;
    let (status, refused) = refusal(seat.confirm(&harness, "order-key-000000001").await).await;
    assert_eq!((status, refused.code.as_str()), (409, "result_conflict"));
    assert_eq!(refused.result, Some(accepted("0000222")));
    assert_eq!(refused.ledger, engine.ledger);
    assert_eq!(seat.results_in_audit("order-key-000000001").await, vec![accepted("0000222")]);
}

#[tokio::test]
async fn only_broker_backed_numbered_results_replace_an_unnumbered_resolution() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-rule3-kinds").await;
    let probe_none = OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::Probe };
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    result_reply(seat.result("order-key-000000001", probe_none.clone()).await).await;
    let refused = OrderAuditResult::Refused { code: GatewayErrorCode::BusinessRejected };
    let (status, kept) = refusal(seat.result("order-key-000000001", refused).await).await;
    assert_eq!((status, kept.result), (409, Some(probe_none.clone())));
    let noticed = OrderAuditResult::Resolved { order_no: Some(order_no("0000333")), by: OrderResolvedBy::FillNotice };
    assert_eq!(result_reply(seat.result("order-key-000000001", noticed.clone()).await).await.result, noticed);
    let (status, kept) = refusal(seat.result("order-key-000000001", accepted("0000444")).await).await;
    assert_eq!((status, kept.result), (409, Some(noticed)));
}

#[tokio::test]
async fn a_late_gateway_acceptance_numbers_a_confirmed_other_device_order() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-rule3-gateway").await;
    harness.store.record_order_intent(seat.account, None, NewOrderIntent { key: key("order-key-000000009"), command: place(5), origin: OrderAuditOrigin::Gateway, confirm_high_value: false }, harness.now_ms()).await.unwrap();
    let opened = seat.view("").await;
    assert_eq!(opened.open.iter().map(|order| order.origin).collect::<Vec<_>>(), vec![OrderAuditOrigin::Gateway]);
    let confirmed = result_reply(seat.confirm(&harness, "order-key-000000009").await).await;
    assert_eq!(confirmed.ledger.version, opened.version + 1);
    harness.store.record_order_result(seat.account, None, &key("order-key-000000009"), accepted("0000555"), harness.now_ms()).await.unwrap();
    let view = seat.view("order-key-000000009").await;
    assert_eq!(view.version, confirmed.ledger.version + 1);
    assert_eq!(view.results[0].result, accepted("0000555"));
    assert_eq!(view.claimed, vec![order_no("0000555")]);
}

#[tokio::test]
async fn the_ledger_answers_only_closed_asked_keys_and_refuses_too_many_or_malformed_keys() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-read").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    intent_reply(seat.intent(&harness, place_at("87654321", 1), "order-key-000000002").await).await;
    result_reply(seat.result("order-key-000000002", accepted("0000123")).await).await;
    let view = seat.view("order-key-000000001,order-key-000000002,order-key-000000003").await;
    assert_eq!(open_keys(&view.open), vec!["order-key-000000001"]);
    assert_eq!(view.results, vec![OrderLedgerResult { idempotency_key: key("order-key-000000002"), result: accepted("0000123") }]);
    assert_eq!(view.claimed, vec![order_no("0000123")]);

    let thirty_three = (1..=33).map(|index| format!("order-key-{index:09}")).collect::<Vec<_>>().join(",");
    assert_eq!(seat.ledger(&thirty_three).await.status(), 400);
    let thirty_two = (1..=32).map(|index| format!("order-key-{index:09}")).collect::<Vec<_>>().join(",");
    assert_eq!(seat.ledger(&thirty_two).await.status(), 200);
    assert_eq!(seat.ledger("bad key").await.status(), 400);
    assert_eq!(harness.browser().get(&format!("{}/v1/orders/ledger", harness.base)).await.status(), 401);
}

#[tokio::test]
async fn the_unresolved_list_and_the_fence_read_the_same_rows() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-one-table").await;
    harness.store.record_order_intent(seat.account, None, NewOrderIntent { key: key("order-key-000000009"), command: place(5), origin: OrderAuditOrigin::Gateway, confirm_high_value: false }, harness.now_ms()).await.unwrap();
    harness.clock.advance_ms(10);
    intent_reply(seat.intent(&harness, place_at("87654321", 1), "order-key-000000001").await).await;
    let view = seat.view("").await;
    let listed = seat.unresolved().await;
    assert_eq!(listed.orders, view.open, "목록과 장부가 같은 표에서 나온다(F41)");
    assert_eq!(open_keys(&listed.orders), vec!["order-key-000000009", "order-key-000000001"]);
    harness.clock.advance_ms(contract::orders_user::ORDER_ANSWER_LATEST_MS);
    let (status, fenced) = refusal(seat.intent(&harness, place(1), "order-key-000000002").await).await;
    assert_eq!(status, 409);
    let overdue: Vec<_> = view.open.into_iter().map(|row| contract::orders_user::OrderIntentOpen { answer_left_ms: Some(0), ..row }).collect();
    assert_eq!(fenced.ledger.open, overdue);
}

#[tokio::test]
async fn a_row_past_the_window_leaves_the_snapshot_and_moves_the_version_exactly_once() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-window").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await.ledger;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    let aged = seat.view("").await;
    assert_eq!((aged.version, aged.open.len()), (opened.version + 1, 0), "만료 전후 스냅샷은 버전이 다르다(F87)");
    assert_eq!(seat.view("").await.version, aged.version, "만료된 행은 버전을 한 번만 올린다");
    assert!(seat.unresolved().await.orders.is_empty());
    assert_eq!(seat.view("").await.version, aged.version);
}

#[tokio::test]
async fn a_write_after_a_row_expired_counts_the_expiry_before_its_own_change() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-window-write").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await.ledger;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    let next = intent_reply(seat.intent(&harness, place(2), "order-key-000000002").await).await.ledger;
    assert_eq!(next.version, opened.version + 2);
    assert_eq!(open_keys(&next.open), vec!["order-key-000000002"]);

    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    harness.store.record_order_intent(seat.account, None, NewOrderIntent { key: key("order-key-000000009"), command: place_at("87654321", 1), origin: OrderAuditOrigin::Gateway, confirm_high_value: false }, harness.now_ms()).await.unwrap();
    let mirrored = seat.view("").await;
    assert_eq!(mirrored.version, next.version + 2);
    assert_eq!(open_keys(&mirrored.open), vec!["order-key-000000009"]);
}

#[tokio::test]
async fn a_result_for_an_expired_row_moves_the_version_past_the_expiry() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-window-result").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await.ledger;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    let settled = result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    assert_eq!(settled.ledger.version, opened.version + 2);
    assert!(settled.ledger.open.is_empty());
    assert_eq!(seat.view("").await.claimed, vec![order_no("0000123")]);
}

#[tokio::test]
async fn a_row_opened_a_day_ago_but_settled_recently_keeps_its_order_number() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-retention").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS - 3_600_000);
    result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    harness.clock.advance_ms(2 * 3_600_000);
    intent_reply(seat.intent(&harness, place(2), "order-key-000000002").await).await;
    let view = seat.view("order-key-000000001").await;
    assert_eq!(view.claimed, vec![order_no("0000123")], "확정된 지 하루가 안 된 주문번호는 남는다(F93)");
    assert_eq!(view.results, vec![OrderLedgerResult { idempotency_key: key("order-key-000000001"), result: accepted("0000123") }]);

    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS);
    intent_reply(seat.intent(&harness, place_at("87654321", 1), "order-key-000000003").await).await;
    let aged = seat.view("order-key-000000001").await;
    assert!(aged.claimed.is_empty() && aged.results.is_empty(), "확정된 지 하루가 지나면 지운다: {aged:?}");
}

#[tokio::test]
async fn asking_for_the_same_key_twice_answers_it_once() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-duplicate-keys").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    let view = seat.view("order-key-000000001,order-key-000000001").await;
    assert_eq!(view.results, vec![OrderLedgerResult { idempotency_key: key("order-key-000000001"), result: accepted("0000123") }]);
    let repeated = vec!["order-key-000000001"; 33].join(",");
    assert_eq!(seat.ledger(&repeated).await.status(), 200);
}

#[tokio::test]
async fn the_legacy_routes_keep_their_shapes_for_the_desktop_app() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-legacy").await;
    let recorded = seat.intent_with(&harness, place(1), "order-key-000000001", "/v1/orders/intent").await;
    assert_eq!(recorded.status(), 200);
    assert_eq!(recorded.json::<serde_json::Value>().await.unwrap(), serde_json::json!({ "state": "recorded" }));
    let body = serde_json::to_string(&OrderAuditResultRequest { idempotency_key: key("order-key-000000001"), result: accepted("0000123"), resolution: None }).unwrap();
    assert_eq!(seat.browser.post("/v1/orders/result", &body).await.status(), 204);
}

#[tokio::test]
async fn the_key_owner_beat_reports_the_ledger_version() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-beat").await;
    let fingerprint = KeyOwnerFingerprint::parse(&"0".repeat(64)).unwrap();
    let holder = KeyOwnerHolder::parse(&"a".repeat(32)).unwrap();
    let now = harness.now_ms();
    let signature = seat.device.sign(&KeyOwnerClaim::signing_input(Broker::Kiwoom, &fingerprint, KeyOwnerPlace::Web, &holder, false, now));
    let claim = KeyOwnerClaim { broker: Broker::Kiwoom, key_fingerprint: fingerprint.clone(), place: KeyOwnerPlace::Web, holder: holder.clone(), takeover: false, signed_at_ms: now, signature };
    assert_eq!(seat.browser.post("/v1/key-owners/claim", &serde_json::to_string(&claim).unwrap()).await.status(), 200);
    let beat_body = serde_json::json!({ "broker": "kiwoom", "keyFingerprint": fingerprint.as_str(), "holder": holder.as_str() }).to_string();

    let before: KeyOwnerBeatReply = seat.browser.post("/v1/key-owners/beat", &beat_body).await.json().await.unwrap();
    let recorded = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    let after: KeyOwnerBeatReply = seat.browser.post("/v1/key-owners/beat", &beat_body).await.json().await.unwrap();
    assert_eq!(before.order_version, 0);
    assert_eq!(after.order_version, recorded.ledger.version);

    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    let expired: KeyOwnerBeatReply = seat.browser.post("/v1/key-owners/beat", &beat_body).await.json().await.unwrap();
    assert_eq!(expired.order_version, recorded.ledger.version + 1, "박동도 만료를 반영해 탭이 장부를 다시 읽는다(F87)");
    let again: KeyOwnerBeatReply = seat.browser.post("/v1/key-owners/beat", &beat_body).await.json().await.unwrap();
    assert_eq!(again.order_version, expired.order_version);
}

#[tokio::test]
async fn the_first_send_start_mark_shows_on_the_open_row_and_moves_the_version_once() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-send-started").await;
    let recorded = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(marks(&recorded.ledger.open), vec![("order-key-000000001", false)]);

    assert_eq!(seat.send_started("order-key-000000001").await.status(), 204);
    let marked = seat.view("").await;
    assert_eq!(marks(&marked.open), vec![("order-key-000000001", true)]);
    assert_eq!(marked.version, recorded.ledger.version + 1);
    assert_eq!(seat.unresolved().await.orders, marked.open);

    assert_eq!(seat.send_started("order-key-000000001").await.status(), 204);
    assert_eq!(seat.view("").await.version, marked.version, "반복 표시는 버전을 올리지 않는다");

    let duplicate = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(marks(&duplicate.ledger.open), vec![("order-key-000000001", true)]);
}

#[tokio::test]
async fn a_send_start_mark_is_refused_for_a_missing_closed_or_expired_row() {
    let harness = Harness::start().await;
    let mut owner = seat(&harness, "ledger-send-refused").await;
    assert_eq!(error_code(owner.send_started("order-key-000000001").await).await, (404, "order_intent_not_found".to_owned()));

    intent_reply(owner.intent(&harness, place(1), "order-key-000000001").await).await;
    let mut stranger = seat(&harness, "ledger-send-stranger").await;
    assert_eq!(error_code(stranger.send_started("order-key-000000001").await).await.0, 404, "남의 계좌 행은 없는 행이다");
    assert_eq!(marks(&owner.view("").await.open), vec![("order-key-000000001", false)]);

    let confirmed = result_reply(owner.confirm(&harness, "order-key-000000001").await).await;
    assert_eq!(error_code(owner.send_started("order-key-000000001").await).await, (409, "order_intent_closed".to_owned()), "닫은 행에는 보냄을 시작할 수 없다");
    assert_eq!(owner.view("").await.version, confirmed.ledger.version);

    let place_row = intent_reply(owner.intent(&harness, place(1), "order-key-000000002").await).await;
    intent_reply(owner.intent(&harness, cancel(), "order-key-000000003").await).await;
    harness.clock.advance_ms(api::store::ORDER_LEDGER_WINDOW_MS + 1_000);
    assert_eq!(error_code(owner.send_started("order-key-000000002").await).await, (409, "order_intent_closed".to_owned()));
    assert_eq!(error_code(owner.send_started("order-key-000000003").await).await, (409, "order_intent_closed".to_owned()));
    let expired = owner.view("").await;
    assert!(expired.open.is_empty());
    assert_eq!(expired.version, place_row.ledger.version + 2, "취소 의도와 Place 만료만 버전을 올린다");
}

#[tokio::test]
async fn the_send_start_route_wants_a_session_a_known_origin_and_the_exact_body() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-send-guard").await;
    intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    let body = serde_json::json!({ "idempotencyKey": "order-key-000000001" }).to_string();
    assert_eq!(harness.browser().post("/v1/orders/send-started", &body).await.status(), 401);
    let evil = seat.browser.send_from(reqwest::Method::POST, "/v1/orders/send-started", &body, "https://attacker.example").await;
    assert_eq!(evil.status(), 403);
    let extra = serde_json::json!({ "idempotencyKey": "order-key-000000001", "atMs": 1 }).to_string();
    assert_eq!(seat.browser.post("/v1/orders/send-started", &extra).await.status(), 400);
    assert_eq!(marks(&seat.view("").await.open), vec![("order-key-000000001", false)]);

    let allowed = seat.browser.send_from(reqwest::Method::POST, "/v1/orders/send-started", &body, common::VAULT_ORIGIN).await;
    assert_eq!(allowed.status(), 204);
    assert_eq!(allowed.headers()["access-control-allow-origin"], common::VAULT_ORIGIN);
    assert_eq!(allowed.headers()["access-control-allow-credentials"], "true");
    assert_eq!(marks(&seat.view("").await.open), vec![("order-key-000000001", true)]);
}

#[tokio::test]
async fn an_unknown_diagnostic_is_appended_to_the_audit_of_its_own_row_and_leaves_the_ledger_alone() {
    let harness = Harness::start().await;
    let mut owner = seat(&harness, "ledger-diagnostic").await;
    let recorded = intent_reply(owner.intent(&harness, place(1), "order-key-000000001").await).await;
    let diagnostic = OrderDiagnostic { cause: OrderUnknownCause::NoResponse { stage: OrderAnswerStage::AwaitResponse, timed_out: false, resends: 0 }, elapsed_ms: 4_100 };
    let body = serde_json::to_string(&OrderDiagnosticRequest { idempotency_key: key("order-key-000000001"), diagnostic }).unwrap();

    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &body).await.status(), 204);
    assert_eq!(owner.view("").await.version, recorded.ledger.version, "진단은 장부를 바꾸지 않는다");
    result_reply(owner.result("order-key-000000001", OrderAuditResult::Unknown).await).await;

    let mut stranger = seat(&harness, "ledger-diagnostic-stranger").await;
    assert_eq!(error_code(stranger.browser.post("/v1/orders/diagnostic", &body).await).await, (404, "order_intent_not_found".to_owned()));
    let extra = body.replace(r#""elapsedMs":4100"#, r#""elapsedMs":4100,"body":"raw""#);
    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &extra).await.status(), 400);
    assert_eq!(harness.browser().post("/v1/orders/diagnostic", &body).await.status(), 401);

    intent_reply(owner.intent(&harness, cancel(), "order-key-000000002").await).await;
    result_reply(owner.result("order-key-000000002", OrderAuditResult::Unknown).await).await;
    let closed = serde_json::to_string(&OrderDiagnosticRequest { idempotency_key: key("order-key-000000002"), diagnostic }).unwrap();
    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &closed).await.status(), 204, "결과 모름으로 닫힌 취소의 진단도 남긴다");

    let url = format!("{}/v1/audit", owner.browser.base);
    let page: AuditPage = owner.browser.get(&url).await.json().await.unwrap();
    let kept: Vec<(String, OrderDiagnostic)> = page.records.iter().filter_map(|record| match record.entry().unwrap().event {
        AuditEvent::OrderDiagnostic { idempotency_key, diagnostic } => Some((idempotency_key.as_str().to_owned(), diagnostic)),
        _ => None,
    }).collect();
    assert_eq!(kept, vec![("order-key-000000001".to_owned(), diagnostic), ("order-key-000000002".to_owned(), diagnostic)]);
}

async fn kept_diagnostics(seat: &mut Seat) -> Vec<(String, OrderDiagnostic)> {
    let url = format!("{}/v1/audit", seat.browser.base);
    let page: AuditPage = seat.browser.get(&url).await.json().await.unwrap();
    page.records.iter().filter_map(|record| match record.entry().unwrap().event {
        AuditEvent::OrderDiagnostic { idempotency_key, diagnostic } => Some((idempotency_key.as_str().to_owned(), diagnostic)),
        _ => None,
    }).collect()
}

#[tokio::test]
async fn a_cancel_diagnostic_that_arrives_before_its_result_is_kept() {
    let harness = Harness::start().await;
    let mut owner = seat(&harness, "ledger-diagnostic-early").await;
    intent_reply(owner.intent(&harness, cancel(), "order-key-000000001").await).await;
    let diagnostic = OrderDiagnostic { cause: OrderUnknownCause::UnreadableAck { status: 200, resends: 0 }, elapsed_ms: 900 };
    let body = serde_json::to_string(&OrderDiagnosticRequest { idempotency_key: key("order-key-000000001"), diagnostic }).unwrap();

    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &body).await.status(), 204);
    assert_eq!(kept_diagnostics(&mut owner).await, vec![("order-key-000000001".to_owned(), diagnostic)]);
}

#[tokio::test]
async fn the_same_diagnostic_sent_again_is_answered_but_recorded_once() {
    let harness = Harness::start().await;
    let mut owner = seat(&harness, "ledger-diagnostic-again").await;
    intent_reply(owner.intent(&harness, place(1), "order-key-000000001").await).await;
    let first = OrderDiagnostic { cause: OrderUnknownCause::NoResponse { stage: OrderAnswerStage::ReadBody, timed_out: true, resends: 0 }, elapsed_ms: 10_000 };
    let later = OrderDiagnostic { cause: OrderUnknownCause::ManyCandidates, elapsed_ms: 12_000 };
    let body = |diagnostic| serde_json::to_string(&OrderDiagnosticRequest { idempotency_key: key("order-key-000000001"), diagnostic }).unwrap();

    for _ in 0..3 {
        assert_eq!(owner.browser.post("/v1/orders/diagnostic", &body(first)).await.status(), 204);
    }
    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &body(later)).await.status(), 204);
    assert_eq!(owner.browser.post("/v1/orders/diagnostic", &body(first)).await.status(), 204);

    assert_eq!(kept_diagnostics(&mut owner).await, vec![("order-key-000000001".to_owned(), first), ("order-key-000000001".to_owned(), later)]);
}

#[tokio::test]
async fn every_open_row_tells_how_long_its_answer_deadline_still_has_on_the_server_clock() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-answer-left").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert_eq!(opened.ledger.open[0].answer_left_ms, Some(ORDER_ANSWER_LATEST_MS));

    harness.clock.advance_ms(5_000);
    assert_eq!(seat.view("").await.open[0].answer_left_ms, Some(ORDER_ANSWER_LATEST_MS - 5_000));

    harness.clock.advance_ms(ORDER_ANSWER_LATEST_MS);
    assert_eq!(seat.view("").await.open[0].answer_left_ms, Some(0));
}

#[tokio::test]
async fn every_ledger_reply_carries_the_claimed_numbers_read_with_its_snapshot() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-snapshot-claimed").await;
    let opened = intent_reply(seat.intent(&harness, place(1), "order-key-000000001").await).await;
    assert!(opened.ledger.claimed.is_empty());

    let closed = result_reply(seat.result("order-key-000000001", accepted("0000123")).await).await;
    assert_eq!(closed.ledger.claimed, vec![order_no("0000123")]);

    harness.clock.advance_ms(10);
    let next = intent_reply(seat.intent(&harness, place(1), "order-key-000000002").await).await;
    assert_eq!(next.ledger.claimed, vec![order_no("0000123")]);
    let duplicate = intent_reply(seat.intent(&harness, place(1), "order-key-000000002").await).await;
    assert_eq!(duplicate.ledger.claimed, vec![order_no("0000123")]);

    result_reply(seat.result("order-key-000000002", OrderAuditResult::Unknown).await).await;
    let (status, fenced) = refusal(seat.intent(&harness, place(1), "order-key-000000003").await).await;
    assert_eq!((status, fenced.code.as_str()), (409, "unknown_pending"));
    assert_eq!(fenced.ledger.claimed, vec![order_no("0000123")]);

    let (status, conflicted) = refusal(seat.result("order-key-000000001", accepted("0000999")).await).await;
    assert_eq!((status, conflicted.code.as_str()), (409, "result_conflict"));
    assert_eq!(conflicted.ledger.claimed, vec![order_no("0000123")]);

    harness.clock.advance_ms(10);
    let numbered = result_reply(seat.result("order-key-000000002", accepted("0000456")).await).await;
    assert_eq!(numbered.ledger.claimed, vec![order_no("0000123"), order_no("0000456")]);
    let view = seat.view("").await;
    assert_eq!((view.version, view.claimed), (numbered.ledger.version, numbered.ledger.claimed));
}

#[tokio::test]
async fn confirm_high_value_persists_through_intent_and_ledger_while_false_is_omitted() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "ledger-confirm-high-value").await;
    let market_buy = OrderCommand::Place {
        target: BrokerAccountRef { broker: Broker::Toss, broker_account: BrokerAccountNo::parse("12345678901").unwrap() },
        symbol: SymbolCode::parse("005930").unwrap(),
        side: OrderSide::Buy,
        venue: OrderVenue::Sor,
        price: OrderPrice::Market,
        quantity: 1_200,
        funding: contract::gateway::OrderFunding::Cash,
    };

    let high = intent_reply(seat.intent_with_confirm(&harness, market_buy, "order-key-high-000001", "/v1/orders/intent?ledger=1", true).await).await;
    assert_eq!(high.state, OrderIntentState::Recorded);
    assert!(high.ledger.open.iter().find(|row| row.idempotency_key.as_str() == "order-key-high-000001").unwrap().confirm_high_value);

    let normal = intent_reply(seat.intent_with_confirm(&harness, place(1), "order-key-low-0000002", "/v1/orders/intent?ledger=1", false).await).await;
    assert_eq!(normal.state, OrderIntentState::Recorded);
    assert!(!normal.ledger.open.iter().find(|row| row.idempotency_key.as_str() == "order-key-low-0000002").unwrap().confirm_high_value);

    let response = seat.ledger("").await;
    assert_eq!(response.status(), 200);
    let raw: serde_json::Value = response.json().await.unwrap();
    let open = raw["open"].as_array().unwrap();
    let high_row = open.iter().find(|row| row["idempotencyKey"] == "order-key-high-000001").unwrap();
    let low_row = open.iter().find(|row| row["idempotencyKey"] == "order-key-low-0000002").unwrap();
    assert_eq!(high_row.get("confirmHighValue"), Some(&serde_json::json!(true)));
    assert_eq!(low_row.get("confirmHighValue"), None);
}

