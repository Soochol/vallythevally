mod common;

use api::store::{IdentityEntry, NewOrderIntent, OrderIntentOutcome, OrderResultOutcome, TermsVersion};
use common::{Browser, Device, Harness, TestStore, fresh_store, memory_store};
use contract::audit::{AuditEvent, AuditPage, OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, SignedOrder, SignedOrderResolution};
use contract::orders_user::{ORDER_BATCH_MAX, OrderAuditResultRequest, OrderIntentBatchItem, OrderIntentBatchReply, OrderIntentOpen, OrderIntentRequest, OrderIntentState, OrderLedgerView, OrderResultBatchItem, OrderResultBatchReply};
use contract::session::{LoginProvider, SessionView};
use contract::ticket::AccountId;
use contract::{Broker, SymbolCode};
use reqwest::Method;

const INTENTS: &str = "/v1/orders/intents?ledger=1";
const RESULTS: &str = "/v1/orders/results?ledger=1";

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

fn key(number: usize) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("batch-key-{number:010}")).unwrap()
}

fn order_no(text: &str) -> OrderNo {
    OrderNo::parse(text).unwrap()
}

fn target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }
}

fn place(quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: target(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity }
}

fn cancel(original: &str) -> OrderCommand {
    OrderCommand::Cancel { target: target(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: order_no(original), quantity: None }
}

fn accepted(number: &str) -> OrderAuditResult {
    OrderAuditResult::Accepted { order_no: order_no(number) }
}

fn refused_by_broker() -> OrderAuditResult {
    OrderAuditResult::Refused { code: GatewayErrorCode::BusinessRejected }
}

impl Seat {
    fn request(&self, harness: &Harness, command: OrderCommand, number: usize) -> OrderIntentRequest {
        let now = harness.now_ms();
        let signature = self.device.sign(&command.signing_input(&key(number), now));
        let order = SignedOrder { device_key: self.device.public_key(), command, idempotency_key: key(number), signed_at_ms: now, signature };
        OrderIntentRequest { order, origin: OrderAuditOrigin::Web }
    }

    async fn intents(&mut self, requests: &[OrderIntentRequest]) -> reqwest::Response {
        self.browser.post(INTENTS, &serde_json::to_string(requests).unwrap()).await
    }

    async fn recorded(&mut self, harness: &Harness, commands: Vec<OrderCommand>, first: usize) -> OrderIntentBatchReply {
        let requests: Vec<OrderIntentRequest> = commands.into_iter().enumerate().map(|(index, command)| self.request(harness, command, first + index)).collect();
        intent_reply(self.intents(&requests).await).await
    }

    async fn results(&mut self, results: &[(usize, OrderAuditResult)]) -> reqwest::Response {
        let body: Vec<OrderAuditResultRequest> = results.iter().map(|(number, result)| OrderAuditResultRequest { idempotency_key: key(*number), result: result.clone(), resolution: None }).collect();
        self.browser.post(RESULTS, &serde_json::to_string(&body).unwrap()).await
    }

    async fn view(&mut self) -> OrderLedgerView {
        let url = format!("{}/v1/orders/ledger", self.browser.base);
        self.browser.get(&url).await.json().await.unwrap()
    }

    async fn audit(&mut self) -> Vec<AuditEvent> {
        let url = format!("{}/v1/audit", self.browser.base);
        let page: AuditPage = self.browser.get(&url).await.json().await.unwrap();
        page.records.iter().map(|record| record.entry().unwrap().event).collect()
    }
}

async fn intent_reply(response: reqwest::Response) -> OrderIntentBatchReply {
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn result_reply(response: reqwest::Response) -> OrderResultBatchReply {
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    let body: contract::session::ApiErrorBody = response.json().await.unwrap();
    (status, body.code)
}

fn state_of(number: usize, state: OrderIntentState) -> OrderIntentBatchItem {
    OrderIntentBatchItem::Accepted { idempotency_key: key(number), state, result: None }
}

fn refused_intent(number: usize, code: &str) -> OrderIntentBatchItem {
    OrderIntentBatchItem::Refused { idempotency_key: key(number), code: code.to_owned() }
}

fn open_keys(open: &[OrderIntentOpen]) -> Vec<IdempotencyKey> {
    open.iter().map(|row| row.idempotency_key.clone()).collect()
}

#[tokio::test]
async fn a_batch_judges_each_intent_like_a_single_call_and_answers_with_one_ledger() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "batch-intents").await;
    seat.recorded(&harness, vec![place(1), place(2)], 1).await;
    result_reply(seat.results(&[(1, accepted("0000101"))]).await).await;
    let before = seat.view().await.version;

    let now = harness.now_ms();
    let mut forged = seat.request(&harness, place(5), 5);
    forged.order.signature = Device::new().sign(&forged.order.signing_input());
    let mut stale = seat.request(&harness, place(6), 6);
    stale.order.signed_at_ms = now - 3_600_000;
    stale.order.signature = seat.device.sign(&stale.order.signing_input());
    let mut gateway = seat.request(&harness, place(7), 7);
    gateway.origin = OrderAuditOrigin::Gateway;
    let requests = vec![
        seat.request(&harness, place(1), 1),
        seat.request(&harness, place(9), 2),
        seat.request(&harness, cancel("0000101"), 3),
        seat.request(&harness, place(4), 4),
        forged,
        stale,
        gateway,
        seat.request(&harness, place(4), 4),
    ];
    let reply = intent_reply(seat.intents(&requests).await).await;

    assert_eq!(
        reply.items,
        vec![
            OrderIntentBatchItem::Accepted { idempotency_key: key(1), state: OrderIntentState::Duplicate, result: Some(accepted("0000101")) },
            refused_intent(2, "idempotency_conflict"),
            state_of(3, OrderIntentState::Recorded),
            state_of(4, OrderIntentState::Recorded),
            refused_intent(5, "bad_signature"),
            refused_intent(6, "stale_signature"),
            refused_intent(7, "invalid_request"),
            state_of(4, OrderIntentState::Duplicate),
        ]
    );
    assert_eq!(reply.ledger.version, before + 2);
    assert_eq!(open_keys(&reply.ledger.open), vec![key(2), key(4)]);
    assert_eq!(reply.ledger.claimed, vec![order_no("0000101")]);
    assert_eq!(harness.store.order_rows_of(seat.account).await.unwrap(), 4);
    let intents = seat.audit().await.into_iter().filter(|event| matches!(event, AuditEvent::UserOrderIntent { .. })).count();
    assert_eq!(intents, 4);
}

#[tokio::test]
async fn a_batch_fences_new_places_behind_an_unknown_one_and_still_takes_cancels() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "batch-fence").await;
    seat.recorded(&harness, vec![place(1)], 1).await;
    result_reply(seat.results(&[(1, OrderAuditResult::Unknown)]).await).await;

    let reply = seat.recorded(&harness, vec![place(2), cancel("0000101"), place(3)], 2).await;

    assert_eq!(reply.items, vec![refused_intent(2, "unknown_pending"), state_of(3, OrderIntentState::Recorded), refused_intent(4, "unknown_pending")]);
    assert_eq!(open_keys(&reply.ledger.open), vec![key(1)]);
}

#[tokio::test]
async fn a_batch_of_results_closes_rows_in_one_call_and_leaves_user_confirmations_to_the_single_route() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "batch-results").await;
    seat.recorded(&harness, vec![place(1), place(2), place(3), place(4), place(5)], 1).await;
    result_reply(seat.results(&[(2, refused_by_broker())]).await).await;
    let before = seat.view().await.version;

    let now = harness.now_ms();
    let confirmed = OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::User };
    let resolution = SignedOrderResolution { device_key: seat.device.public_key(), idempotency_key: key(3), order_no: None, signed_at_ms: now, signature: seat.device.sign(&SignedOrderResolution::signing_input_of(&key(3), None, now)) };
    let body = vec![
        OrderAuditResultRequest { idempotency_key: key(1), result: accepted("0000101"), resolution: None },
        OrderAuditResultRequest { idempotency_key: key(2), result: accepted("0000202"), resolution: None },
        OrderAuditResultRequest { idempotency_key: key(3), result: confirmed, resolution: Some(resolution) },
        OrderAuditResultRequest { idempotency_key: key(4), result: OrderAuditResult::Unknown, resolution: None },
        OrderAuditResultRequest { idempotency_key: key(9), result: accepted("0000909"), resolution: None },
        OrderAuditResultRequest { idempotency_key: key(5), result: refused_by_broker(), resolution: None },
    ];
    let reply = result_reply(seat.browser.post(RESULTS, &serde_json::to_string(&body).unwrap()).await).await;

    assert_eq!(
        reply.items,
        vec![
            OrderResultBatchItem::Recorded { idempotency_key: key(1), result: accepted("0000101") },
            OrderResultBatchItem::Refused { idempotency_key: key(2), code: "result_conflict".to_owned(), result: Some(refused_by_broker()) },
            OrderResultBatchItem::Refused { idempotency_key: key(3), code: "invalid_request".to_owned(), result: None },
            OrderResultBatchItem::Recorded { idempotency_key: key(4), result: OrderAuditResult::Unknown },
            OrderResultBatchItem::Refused { idempotency_key: key(9), code: "order_intent_not_found".to_owned(), result: None },
            OrderResultBatchItem::Recorded { idempotency_key: key(5), result: refused_by_broker() },
        ]
    );
    assert_eq!(open_keys(&reply.ledger.open), vec![key(3), key(4)]);
    assert!(reply.ledger.open[1].unknown_reported);
    assert_eq!(reply.ledger.version, before + 3);
    let audited = seat.audit().await.into_iter().filter(|event| matches!(event, AuditEvent::OrderResult { .. })).count();
    assert_eq!(audited, 4);
}

#[tokio::test]
async fn a_batch_takes_twenty_and_refuses_none_or_more() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "batch-size").await;
    let full = seat.recorded(&harness, (0..ORDER_BATCH_MAX).map(|index| cancel(&format!("{}", 100 + index))).collect(), 1).await;
    assert_eq!(full.items.len(), ORDER_BATCH_MAX);
    assert!(full.items.iter().all(|item| matches!(item, OrderIntentBatchItem::Accepted { state: OrderIntentState::Recorded, .. })));
    let closed: Vec<(usize, OrderAuditResult)> = (1..=ORDER_BATCH_MAX).map(|number| (number, accepted(&format!("{}", 900 + number)))).collect();
    assert_eq!(result_reply(seat.results(&closed).await).await.items.len(), ORDER_BATCH_MAX);

    let over: Vec<OrderIntentRequest> = (0..=ORDER_BATCH_MAX).map(|index| seat.request(&harness, cancel("100"), 100 + index)).collect();
    assert_eq!(error_code(seat.intents(&over).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(error_code(seat.intents(&[]).await).await, (400, "invalid_request".to_owned()));
    let over: Vec<(usize, OrderAuditResult)> = (0..=ORDER_BATCH_MAX).map(|index| (100 + index, refused_by_broker())).collect();
    assert_eq!(error_code(seat.results(&over).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(error_code(seat.results(&[]).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(harness.store.order_rows_of(seat.account).await.unwrap(), i64::try_from(ORDER_BATCH_MAX).unwrap());
}

#[tokio::test]
async fn the_batch_routes_keep_the_session_origin_and_device_key_rules() {
    let harness = Harness::start().await;
    let mut seat = seat(&harness, "batch-rules").await;
    let body = serde_json::to_string(&[seat.request(&harness, place(1), 1)]).unwrap();

    assert_eq!(seat.browser.send_from(Method::POST, INTENTS, &body, "https://attacker.example").await.status(), 403);
    assert_eq!(harness.browser().post(INTENTS, &body).await.status(), 401);
    assert_eq!(harness.browser().post(RESULTS, "[]").await.status(), 401);
    let mut unbound = harness.login("google", "batch-unbound").await;
    assert_eq!(error_code(unbound.post(INTENTS, &body).await).await, (409, "device_key_required".to_owned()));
    for path in ["/v1/orders/intents", "/v1/orders/results"] {
        let preflight = reqwest::Client::new()
            .request(Method::OPTIONS, format!("{}{path}", harness.base))
            .header("origin", common::VAULT_ORIGIN)
            .header("access-control-request-method", "POST")
            .header("access-control-request-headers", "content-type")
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), 204, "{path}");
        assert_eq!(preflight.headers()["access-control-allow-origin"], common::VAULT_ORIGIN);
    }
    let vault = seat.browser.send_from(Method::POST, INTENTS, &body, common::VAULT_ORIGIN).await;
    assert_eq!(vault.status(), 200);
    assert_eq!(vault.headers()["access-control-allow-origin"], common::VAULT_ORIGIN);
    assert_eq!(harness.store.order_rows_of(seat.account).await.unwrap(), 1);
}

async fn account_in(store: &TestStore) -> AccountId {
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "batch", 0, 1, &terms).await.unwrap() else { panic!("새 계정이어야 한다") };
    account
}

fn intent(number: usize, command: OrderCommand) -> NewOrderIntent {
    NewOrderIntent { key: key(number), command, origin: OrderAuditOrigin::Web }
}

async fn a_batch_leaves_the_ledger_a_run_of_single_calls_would(open: impl AsyncFn() -> TestStore) {
    let singles = open().await;
    let batched = open().await;
    let one = account_in(&singles).await;
    let many = account_in(&batched).await;
    let intents = || vec![intent(1, place(1)), intent(2, cancel("0000101")), intent(1, place(1)), intent(2, place(2)), intent(3, place(3))];
    let results = || vec![(key(1), OrderAuditResult::Unknown), (key(2), accepted("0000102")), (key(2), accepted("0000102")), (key(2), refused_by_broker()), (key(9), refused_by_broker()), (key(3), accepted("0000103"))];

    let mut intent_singles = Vec::new();
    for row in intents() {
        intent_singles.push(singles.record_order_intent(one, None, row, 1_000).await.unwrap());
    }
    let intent_batch = batched.record_order_intents(many, None, intents(), 1_000).await.unwrap();
    assert_eq!(intent_batch, intent_singles);
    assert_eq!(intent_batch, vec![OrderIntentOutcome::Recorded, OrderIntentOutcome::Recorded, OrderIntentOutcome::Duplicate, OrderIntentOutcome::Conflict, OrderIntentOutcome::Recorded]);

    let mut result_singles = Vec::new();
    for (settled, result) in results() {
        result_singles.push(singles.record_order_result(one, None, &settled, result, 2_000).await.unwrap());
    }
    let result_batch = batched.record_order_results(many, None, results(), 2_000).await.unwrap();
    assert_eq!(result_batch, result_singles);
    assert_eq!(result_batch, vec![OrderResultOutcome::Recorded, OrderResultOutcome::Recorded, OrderResultOutcome::Recorded, OrderResultOutcome::Conflict, OrderResultOutcome::NotFound, OrderResultOutcome::Recorded]);

    let asked = [key(1), key(2), key(3)];
    let single_read = singles.order_ledger(one, &asked, 3_000).await.unwrap();
    assert_eq!(batched.order_ledger(many, &asked, 3_000).await.unwrap(), single_read);
    assert_eq!(open_keys(&single_read.snapshot.open), vec![key(1)]);

    let fenced = batched.record_order_intents(many, None, vec![intent(4, place(4)), intent(5, cancel("0000103"))], 4_000).await.unwrap();
    assert_eq!(fenced, vec![OrderIntentOutcome::UnknownPending, OrderIntentOutcome::Recorded]);
    let later = 4_000 + api::store::ORDER_LEDGER_WINDOW_MS + 1;
    let after_window = batched.record_order_intents(many, None, vec![intent(1, place(8))], later).await.unwrap();
    assert_eq!(after_window, vec![OrderIntentOutcome::Recorded]);
    assert_eq!(batched.order_rows_of(many).await.unwrap(), 1);
}

#[tokio::test]
async fn the_memory_store_judges_a_batch_like_single_calls() {
    a_batch_leaves_the_ledger_a_run_of_single_calls_would(async || memory_store()).await;
}

#[tokio::test]
async fn the_persistent_store_judges_a_batch_like_single_calls() {
    a_batch_leaves_the_ledger_a_run_of_single_calls_would(fresh_store).await;
}
