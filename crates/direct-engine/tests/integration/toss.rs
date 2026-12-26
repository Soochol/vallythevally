use contract::Broker;
use contract::SymbolCode;
use contract::audit::OrderResolvedBy;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::feed::{FeedVenue, PrintVenue, TradeSide};
use contract::gateway::{AccountBalance, AccountFunds, AccountUpdate, AccountUpdateOrderState, AfterHoursSession, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderFunding, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use direct_engine::call::{FailStage, HttpMethod};
use direct_engine::engine::{RETRY_MS, TOKEN_REFRESH_MARGIN_MS};
use direct_engine::event::BlockView;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HostCapabilities, HttpCall, HttpResult, Input, KeyView, Output, Policy, PoolView, RevivedOrder};
use domain::{KstDate, KstTime, TimeOfDay};
use serde_json::{Value, json};
use toss_core::wire::{TOSS_WS_PING_INTERVAL_MS, TOSS_WS_PONG_TIMEOUT_MS};

const TOSS_TOKEN_OK: &str = r#"{"access_token":"TOSS-TOKEN-0001","token_type":"Bearer","expires_in":86400}"#;
const TOSS_IP_DENIED: &str = r#"{"error":"access_denied","error_description":"IP address not allowed"}"#;
const TOSS_ACCOUNTS_OK: &str = r#"{"result":[{"accountNo":"99999999999","accountSeq":2,"accountType":"PENSION_SAVINGS"},{"accountNo":"12345678901","accountSeq":3,"accountType":"BROKERAGE"}]}"#;
const KIWOOM_TOKEN_OK: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"KW-TOKEN-0001","return_code":0,"return_msg":""}"#;
const KIWOOM_LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const KIWOOM_REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;

fn base_day_ms() -> i64 {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd("20260329").unwrap(), TimeOfDay::hms(9, 30, 0).unwrap()).unix() * 1_000
}

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn toss_account() -> BrokerAccountNo {
    BrokerAccountNo::parse("12345678901").unwrap()
}

fn kiwoom_account() -> BrokerAccountNo {
    BrokerAccountNo::parse("50000001").unwrap()
}

fn toss_target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Toss, broker_account: toss_account() }
}

fn kiwoom_target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: kiwoom_account() }
}

fn toss_key() -> BrokerKey {
    BrokerKey {
        broker: Broker::Toss,
        label: "토스".to_owned(),
        app_key: SecretText::new("tsck_live_key+1".to_owned()),
        app_secret: SecretText::new("toss_secret/2".to_owned()),
        hts_id: None,
        account_no: None,
    }
}

fn kiwoom_key() -> BrokerKey {
    BrokerKey {
        broker: Broker::Kiwoom,
        label: "키움".to_owned(),
        app_key: SecretText::new("KW-KEY-1".to_owned()),
        app_secret: SecretText::new("KW-SEC-1".to_owned()),
        hts_id: None,
        account_no: Some(kiwoom_account()),
    }
}

fn sym(code: &str) -> SymbolCode {
    SymbolCode::parse(code).unwrap()
}

fn sym_n(n: usize) -> SymbolCode {
    SymbolCode::parse(&format!("{n:06}")).unwrap()
}

fn samsung() -> SymbolCode {
    sym("005930")
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("order-toss-key-{tag}")).unwrap()
}

fn order_no(text: &str) -> OrderNo {
    OrderNo::parse(text).unwrap()
}

fn calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn ws_sends(outputs: &[Output]) -> Vec<(BrokerKeyFingerprint, &str)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            Output::WsSend { key, text } => Some((*key, text.expose())),
            _ => None,
        })
        .collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|output| if let Output::Event(event) = output { Some(event) } else { None }).collect()
}

fn header_of<'a>(call: &'a HttpCall, name: &str) -> Option<&'a str> {
    call.headers.iter().find(|header| header.name.eq_ignore_ascii_case(name)).map(|header| header.value.expose())
}

fn answer(status: u16, body: &str) -> HttpResult {
    HttpResult::Answered { status, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn ok(body: &str) -> HttpResult {
    answer(200, body)
}

fn results(outputs: &[Output], key: &IdempotencyKey) -> Vec<GatewayOutcome> {
    events(outputs)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::OrderResult { key: got, outcome } if got == key => Some(outcome.clone()),
            _ => None,
        })
        .collect()
}

fn query_result(outputs: &[Output], request: u64) -> Vec<GatewayOutcome> {
    events(outputs)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::AccountQueryResult { request: got, outcome, .. } if *got == request => Some(outcome.clone()),
            _ => None,
        })
        .collect()
}

fn refused(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } }
}

fn accepted(id: &str) -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no(id), duplicate: false } }
}

fn place_limit_buy(price: u32, quantity: u32) -> OrderCommand {
    OrderCommand::Place {
        target: toss_target(),
        symbol: samsung(),
        side: OrderSide::Buy,
        venue: OrderVenue::Sor,
        price: OrderPrice::Limit { price },
        quantity,
        funding: OrderFunding::Cash,
    }
}

struct Rig {
    engine: Engine,
    now: i64,
}

impl Rig {
    fn with_caps(kis: bool, toss: bool, start_ms: i64) -> Rig {
        Rig {
            engine: Engine::with_policy(start_ms, Policy { capabilities: HostCapabilities { kis, toss }, ..Policy::default() }),
            now: start_ms,
        }
    }

    fn live_at(start_ms: i64) -> Rig {
        let mut rig = Rig::with_caps(false, true, start_ms);
        let added = rig.command(Command::AddKey { id: key_id(1), key: toss_key() });
        let token_id = calls(&added)[0].id;
        let after_token = rig.reply(token_id, ok(TOSS_TOKEN_OK));
        let accounts_id = calls(&after_token)[0].id;
        let after_accounts = rig.reply(accounts_id, ok(TOSS_ACCOUNTS_OK));
        assert!(after_accounts.iter().any(|output| matches!(output, Output::WsOpen { key, broker: Broker::Toss, token: Some(tok) } if *key == key_id(1) && tok.expose() == "TOSS-TOKEN-0001")));
        rig.send(Input::WsOpened { key: key_id(1) });
        rig
    }

    fn live() -> Rig {
        Rig::live_at(base_day_ms())
    }

    fn add_live_kiwoom(&mut self, id: BrokerKeyFingerprint) {
        let added = self.command(Command::AddKey { id, key: kiwoom_key() });
        let token_id = calls(&added)[0].id;
        self.reply(token_id, ok(KIWOOM_TOKEN_OK));
        self.send(Input::WsOpened { key: id });
        self.send(Input::WsFrame { key: id, text: KIWOOM_LOGIN_OK.to_owned() });
        self.send(Input::WsFrame { key: id, text: KIWOOM_REG_OK.to_owned() });
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        self.engine.step(self.now, input)
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn reply(&mut self, id: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id, result })
    }

    fn tick_at(&mut self, now: i64) -> Vec<Output> {
        self.now = now;
        self.send(Input::Tick)
    }
}

#[test]
fn host_capabilities_gate_toss_keys_and_activate_token_account_and_ws_handshake() {
    let mut rig = Rig::with_caps(false, false, 1_000);
    let added = rig.command(Command::AddKey { id: key_id(1), key: toss_key() });
    assert!(calls(&added).is_empty());
    assert_eq!(events(&added), vec![&EngineEvent::Key { key: key_id(1), view: KeyView::Unsupported }]);

    let enabled = rig.command(Command::SetHostCapabilities { kis: false, toss: true });
    let token_calls = calls(&enabled);
    assert_eq!(token_calls.len(), 1);
    assert_eq!((token_calls[0].broker, token_calls[0].method, token_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/oauth2/token"));
    assert_eq!(header_of(token_calls[0], "Content-Type"), Some("application/x-www-form-urlencoded"));
    assert_eq!(token_calls[0].body.expose(), "grant_type=client_credentials&client_id=tsck_live_key%2B1&client_secret=toss_secret%2F2");

    let after_token = rig.reply(token_calls[0].id, ok(TOSS_TOKEN_OK));
    let account_calls = calls(&after_token);
    assert_eq!(account_calls.len(), 1);
    assert_eq!((account_calls[0].broker, account_calls[0].method, account_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Get, "/api/v1/accounts"));
    assert_eq!(header_of(account_calls[0], "Authorization"), Some("Bearer TOSS-TOKEN-0001"));
    assert_eq!(header_of(account_calls[0], "X-Tossinvest-Account"), None);

    let after_accounts = rig.reply(account_calls[0].id, ok(TOSS_ACCOUNTS_OK));
    assert!(events(&after_accounts).contains(&&EngineEvent::KeyAccount { key: key_id(1), account: toss_account() }));
    assert!(after_accounts.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Toss, token: Some(SecretText::new("TOSS-TOKEN-0001".to_owned())) }));

    let opened = rig.send(Input::WsOpened { key: key_id(1) });
    assert!(events(&opened).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Connected }));
    let sends = ws_sends(&opened);
    assert_eq!(sends.len(), 1);
    let declared: Value = serde_json::from_str(sends[0].1).unwrap();
    assert_eq!(declared, json!([{"type": "personal:order", "codes": ["3"]}]));

    let disabled = rig.command(Command::SetHostCapabilities { kis: false, toss: false });
    assert!(disabled.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&disabled).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Unsupported }));
}

#[test]
fn limit_market_place_modify_and_full_cancel_match_toss_rest_contract() {
    let mut rig = Rig::live();

    let placed_limit = rig.command(Command::PlaceOrder { key: idem("lim-1"), command: place_limit_buy(70_000, 10), confirm_high_value: false });
    let limit_calls = calls(&placed_limit);
    assert_eq!(limit_calls.len(), 1);
    assert_eq!((limit_calls[0].broker, limit_calls[0].method, limit_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/api/v1/orders"));
    assert_eq!(header_of(limit_calls[0], "Authorization"), Some("Bearer TOSS-TOKEN-0001"));
    assert_eq!(header_of(limit_calls[0], "X-Tossinvest-Account"), Some("3"));
    assert_eq!(header_of(limit_calls[0], "Content-Type"), Some("application/json"));
    let body: Value = serde_json::from_str(limit_calls[0].body.expose()).unwrap();
    assert_eq!(body, json!({
        "clientOrderId": "order-toss-key-lim-1",
        "symbol": "005930",
        "side": "BUY",
        "orderType": "LIMIT",
        "timeInForce": "DAY",
        "quantity": "10",
        "price": "70000",
        "confirmHighValueOrder": false
    }));
    let acked = rig.reply(limit_calls[0].id, ok(r#"{"result":{"orderId":"ord-orig-001","clientOrderId":"order-toss-key-lim-1"}}"#));
    assert_eq!(results(&acked, &idem("lim-1")), vec![accepted("ord-orig-001")]);

    let market_cmd = OrderCommand::Place {
        target: toss_target(),
        symbol: samsung(),
        side: OrderSide::Sell,
        venue: OrderVenue::Sor,
        price: OrderPrice::Market,
        quantity: 5,
        funding: OrderFunding::Cash,
    };
    let placed_market = rig.command(Command::PlaceOrder { key: idem("mkt-1"), command: market_cmd, confirm_high_value: true });
    let mkt_calls = calls(&placed_market);
    assert_eq!(mkt_calls.len(), 1);
    let mkt_body: Value = serde_json::from_str(mkt_calls[0].body.expose()).unwrap();
    assert_eq!(mkt_body, json!({
        "clientOrderId": "order-toss-key-mkt-1",
        "symbol": "005930",
        "side": "SELL",
        "orderType": "MARKET",
        "timeInForce": "DAY",
        "quantity": "5",
        "confirmHighValueOrder": true
    }));
    let mkt_acked = rig.reply(mkt_calls[0].id, ok(r#"{"result":{"orderId":"ord-mkt-002"}}"#));
    assert_eq!(results(&mkt_acked, &idem("mkt-1")), vec![accepted("ord-mkt-002")]);

    let amend_cmd = OrderCommand::Amend {
        target: toss_target(),
        symbol: samsung(),
        original_order_no: order_no("ord-orig-001"),
        price: OrderPrice::Limit { price: 71_000 },
        quantity: 8,
    };
    let amended = rig.command(Command::PlaceOrder { key: idem("amd-1"), command: amend_cmd, confirm_high_value: true });
    let amd_calls = calls(&amended);
    assert_eq!(amd_calls.len(), 1);
    assert_eq!((amd_calls[0].broker, amd_calls[0].method, amd_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/api/v1/orders/ord-orig-001/modify"));
    assert_eq!(header_of(amd_calls[0], "X-Tossinvest-Account"), Some("3"));
    let amd_body: Value = serde_json::from_str(amd_calls[0].body.expose()).unwrap();
    assert_eq!(amd_body, json!({
        "orderType": "LIMIT",
        "quantity": "8",
        "price": "71000",
        "confirmHighValueOrder": true
    }));
    let amd_acked = rig.reply(amd_calls[0].id, ok(r#"{"result":{"orderId":"ord-mod-003"}}"#));
    assert_eq!(results(&amd_acked, &idem("amd-1")), vec![accepted("ord-mod-003")]);

    let cancel_cmd = OrderCommand::Cancel {
        target: toss_target(),
        symbol: samsung(),
        original_order_no: order_no("ord-mod-003"),
        quantity: None,
    };
    let canceled = rig.command(Command::PlaceOrder { key: idem("cxl-1"), command: cancel_cmd, confirm_high_value: false });
    let cxl_calls = calls(&canceled);
    assert_eq!(cxl_calls.len(), 1);
    assert_eq!((cxl_calls[0].broker, cxl_calls[0].method, cxl_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/api/v1/orders/ord-mod-003/cancel"));
    assert_eq!(cxl_calls[0].body.expose(), "{}");
    let cxl_acked = rig.reply(cxl_calls[0].id, ok(r#"{"result":{"orderId":"ord-cxl-004"}}"#));
    assert_eq!(results(&cxl_acked, &idem("cxl-1")), vec![accepted("ord-cxl-004")]);
}

#[test]
fn unsupported_order_shapes_are_rejected_before_any_http_call() {
    let mut rig = Rig::live();
    let cases = [
        ("best", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price: OrderPrice::BestLimit, quantity: 1, funding: OrderFunding::Cash }),
        ("ah-pre", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price: OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre }, quantity: 1, funding: OrderFunding::Cash }),
        ("ah-post", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price: OrderPrice::AfterHoursClose { session: AfterHoursSession::Post }, quantity: 1, funding: OrderFunding::Cash }),
        ("krx", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: OrderFunding::Cash }),
        ("nxt", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Nxt, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: OrderFunding::Cash }),
        ("credit-buy", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: OrderFunding::Credit }),
        ("credit-sell", OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Sell, venue: OrderVenue::Sor, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: OrderFunding::Credit }),
        ("partial-cxl", OrderCommand::Cancel { target: toss_target(), symbol: samsung(), original_order_no: order_no("ord-1"), quantity: Some(1) }),
    ];
    for (tag, command) in cases {
        let key = idem(tag);
        let out = rig.command(Command::PlaceOrder { key: key.clone(), command, confirm_high_value: false });
        assert!(calls(&out).is_empty(), "{tag} must not emit HTTP calls");
        assert_eq!(results(&out, &key), vec![refused(GatewayErrorCode::Unsupported)], "{tag}");
    }
}

#[test]
fn opposite_pending_order_409_emits_korean_refusal_and_business_rejected() {
    let mut rig = Rig::live();
    let key = idem("opp-1");
    let sent = rig.command(Command::PlaceOrder { key: key.clone(), command: place_limit_buy(70_000, 2), confirm_high_value: false });
    let call_id = calls(&sent)[0].id;
    let body = r#"{"error":{"requestId":"req-opp","code":"opposite-pending-order-exists","message":"동일 종목 반대 주문"}}"#;
    let replied = rig.reply(call_id, answer(409, body));
    assert!(events(&replied).contains(&&EngineEvent::OrderRefusal { key: key.clone(), text: "반대 방향 미체결 주문이 있습니다".to_owned() }));
    assert_eq!(results(&replied, &key), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn idempotent_retry_within_ten_minutes_resends_same_client_order_id_and_resolves_on_ack() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    rig.now = t0 + 1_000;
    let key = idem("retry-a");
    let sent = rig.command(Command::PlaceOrder { key: key.clone(), command: place_limit_buy(70_000, 10), confirm_high_value: true });
    let first_call = calls(&sent)[0];
    let first_body: Value = serde_json::from_str(first_call.body.expose()).unwrap();
    let expected_cid = first_body["clientOrderId"].as_str().unwrap().to_owned();

    let unknown = rig.reply(first_call.id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(events(&unknown).contains(&&EngineEvent::OrderUnresolved { key: key.clone() }));

    let retry1 = rig.tick_at(t0 + 5_000);
    let r1_calls = calls(&retry1);
    assert_eq!(r1_calls.len(), 1);
    assert_eq!((r1_calls[0].method, r1_calls[0].path.as_str()), (HttpMethod::Post, "/api/v1/orders"));
    let r1_body: Value = serde_json::from_str(r1_calls[0].body.expose()).unwrap();
    assert_eq!(r1_body["clientOrderId"], expected_cid);
    assert_eq!(r1_body["confirmHighValueOrder"], true);
    let still_busy = rig.reply(r1_calls[0].id, answer(409, r#"{"error":{"requestId":"r1","code":"request-in-progress","message":"processing"}}"#));
    assert!(!events(&still_busy).iter().any(|ev| matches!(ev, EngineEvent::OrderResolved { .. } | EngineEvent::OrderManual { .. })));

    let retry2 = rig.tick_at(t0 + 300_000);
    let r2_calls = calls(&retry2);
    assert_eq!(r2_calls.len(), 1);
    assert_eq!((r2_calls[0].method, r2_calls[0].path.as_str()), (HttpMethod::Post, "/api/v1/orders"));
    let r2_body: Value = serde_json::from_str(r2_calls[0].body.expose()).unwrap();
    assert_eq!(r2_body["clientOrderId"], expected_cid);
    assert_eq!(r2_body["confirmHighValueOrder"], true);

    let resolved = rig.reply(r2_calls[0].id, ok(r#"{"result":{"orderId":"ord-recovered-77","clientOrderId":"order-toss-retry-a"}}"#));
    assert!(events(&resolved).contains(&&EngineEvent::OrderResolved { key, order_no: Some(order_no("ord-recovered-77")), by: OrderResolvedBy::Probe }));
}

#[test]
fn after_ten_minute_ttl_engine_switches_from_idempotent_retry_to_query_reconciliation() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    rig.now = t0 + 1_000;
    let key = idem("retry-b");
    let sent = rig.command(Command::PlaceOrder { key: key.clone(), command: place_limit_buy(70_000, 10), confirm_high_value: false });
    let first_call = calls(&sent)[0];
    let first_body: Value = serde_json::from_str(first_call.body.expose()).unwrap();
    let expected_cid = first_body["clientOrderId"].as_str().unwrap().to_owned();

    let unknown = rig.reply(first_call.id, answer(409, r#"{"error":{"requestId":"r0","code":"request-in-progress","message":"in flight"}}"#));
    assert!(events(&unknown).contains(&&EngineEvent::OrderUnresolved { key: key.clone() }));

    for (tick_ms, fail) in [
        (t0 + 5_000, answer(503, r#"{"error":{"requestId":"r1","code":"maintenance","message":"down"}}"#)),
        (t0 + 300_000, answer(409, r#"{"error":{"requestId":"r2","code":"request-in-progress","message":"still"}}"#)),
        (t0 + 599_000, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true }),
    ] {
        let out = rig.tick_at(tick_ms);
        let retry_calls = calls(&out);
        assert_eq!(retry_calls.len(), 1, "expected idempotent retry at {tick_ms}");
        assert_eq!((retry_calls[0].method, retry_calls[0].path.as_str()), (HttpMethod::Post, "/api/v1/orders"));
        let body: Value = serde_json::from_str(retry_calls[0].body.expose()).unwrap();
        assert_eq!(body["clientOrderId"], expected_cid);
        let after = rig.reply(retry_calls[0].id, fail);
        assert!(!events(&after).iter().any(|ev| matches!(ev, EngineEvent::OrderManual { .. } | EngineEvent::OrderResolved { .. })));
    }

    let after_ttl = rig.tick_at(t0 + 601_000);
    let open_calls = calls(&after_ttl);
    assert_eq!(open_calls.len(), 1);
    assert_eq!((open_calls[0].method, open_calls[0].path.as_str()), (HttpMethod::Get, "/api/v1/orders?status=OPEN&limit=100"));

    let open_page1 = r#"{"result":{"orders":[],"nextCursor":"open+cur2","hasNext":true}}"#;
    let ask_open_page2 = rig.reply(open_calls[0].id, ok(open_page1));
    let open_calls2 = calls(&ask_open_page2);
    assert_eq!(open_calls2.len(), 1);
    assert_eq!((open_calls2[0].method, open_calls2[0].path.as_str()), (HttpMethod::Get, "/api/v1/orders?status=OPEN&limit=100&cursor=open%2Bcur2"));

    let open_body = r#"{"result":{"orders":[{"orderId":"ord-found-by-query","symbol":"005930","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"PENDING","price":"70000","quantity":"10","orderAmount":null,"currency":"KRW","orderedAt":"2026-03-29T09:30:02.000+09:00","canceledAt":null,"execution":{"filledQuantity":"0","averageFilledPrice":null,"filledAmount":null,"commission":null,"tax":null,"filledAt":null,"settlementDate":null}}],"nextCursor":null,"hasNext":false}}"#;
    let ask_closed = rig.reply(open_calls2[0].id, ok(open_body));
    let closed_calls = calls(&ask_closed);
    assert_eq!(closed_calls.len(), 1);
    assert_eq!((closed_calls[0].method, closed_calls[0].path.as_str()), (HttpMethod::Get, "/api/v1/orders?status=CLOSED&from=2026-03-29&to=2026-03-29&limit=100"));

    let resolved = rig.reply(closed_calls[0].id, ok(r#"{"result":{"orders":[],"nextCursor":null,"hasNext":false}}"#));
    assert!(events(&resolved).contains(&&EngineEvent::OrderResolved { key, order_no: Some(order_no("ord-found-by-query")), by: OrderResolvedBy::Probe }));
}

#[test]
fn personal_order_ws_frames_emit_account_updates_wake_unresolved_and_invalidate_buying_power() {
    let mut rig = Rig::live();
    let bp_asked = rig.command(Command::QueryAccount { request: 1, target: toss_target(), query: AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 } });
    let bp_id = calls(&bp_asked)[0].id;
    rig.reply(bp_id, ok(r#"{"result":{"currency":"KRW","cashBuyingPower":"5000000"}}"#));

    let frames = [
        ("PENDING", "PENDING", "0", "null", AccountUpdateOrderState::Accepted, None, 10),
        ("PARTIAL_FILL", "PARTIAL_FILLED", "4", "\"70000\"", AccountUpdateOrderState::Filled, Some(4), 6),
        ("FILL", "FILLED", "10", "\"70100\"", AccountUpdateOrderState::Filled, Some(10), 0),
        ("CANCELED", "CANCELED", "0", "null", AccountUpdateOrderState::Cancelled, None, 10),
        ("REPLACED", "REPLACED", "0", "null", AccountUpdateOrderState::Cancelled, None, 10),
    ];
    for (event, status, filled, avg_json, expected_state, expected_filled, expected_rem) in frames {
        let frame = format!(
            r#"{{"type":"message","topic":"personal:order:3","data":{{"event":"{event}","accountSeq":"3","order":{{"orderId":"ord-ws-1","symbol":"005930","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"{status}","price":"70000","quantity":"10","orderAmount":null,"currency":"KRW","orderedAt":"2026-03-29T09:30:00.000+09:00","canceledAt":null,"execution":{{"filledQuantity":"{filled}","averageFilledPrice":{avg_json},"filledAmount":"0","commission":"0","tax":"0","settlementDate":null}}}}}}}}"#
        );
        let out = rig.send(Input::WsFrame { key: key_id(1), text: frame });
        let acc_events: Vec<&AccountUpdate> = events(&out)
            .into_iter()
            .filter_map(|ev| match ev {
                EngineEvent::Account { target, update } if *target == toss_target() => Some(update),
                _ => None,
            })
            .collect();
        assert_eq!(acc_events.len(), 1, "{event}");
        let AccountUpdate::OrderChanged { order_no: got_no, filled_quantity, order } = acc_events[0] else { panic!("expected OrderChanged") };
        assert_eq!(got_no.as_ref().map(OrderNo::as_str), Some("ord-ws-1"));
        assert_eq!(*filled_quantity, expected_filled);
        let ord = order.as_ref().unwrap();
        assert_eq!((ord.state, ord.remaining_quantity), (expected_state, expected_rem));
    }

    let next_buy = rig.command(Command::PlaceOrder { key: idem("after-ws-bp"), command: place_limit_buy(70_000, 1), confirm_high_value: false });
    let bp_refresh = calls(&next_buy);
    assert_eq!(bp_refresh.len(), 1);
    assert_eq!((bp_refresh[0].method, bp_refresh[0].path.as_str()), (HttpMethod::Get, "/api/v1/buying-power?currency=KRW"));

    let forwarded = rig.reply(bp_refresh[0].id, ok(r#"{"result":{"currency":"KRW","cashBuyingPower":"5000000"}}"#));
    let ord_calls = calls(&forwarded);
    assert_eq!(ord_calls.len(), 1);
    assert_eq!((ord_calls[0].method, ord_calls[0].path.as_str()), (HttpMethod::Post, "/api/v1/orders"));
}

#[test]
fn subscription_declarations_respect_five_per_second_limit_and_flush_latest_state() {
    let t0 = 10_000;
    let mut rig = Rig::live_at(t0);
    let mut sent_times: Vec<(i64, Value)> = vec![(t0, json!([{"type": "personal:order", "codes": ["3"]}]))];

    for step in 1..=10usize {
        rig.now = t0 + (step as i64) * 40;
        let symbols = vec![sym_n(step), sym_n(step + 100)];
        let books = vec![sym_n(step)];
        let out = rig.command(Command::WantSymbols { symbols, held: Vec::new(), book_symbols: books, windows: None, venue_books: Vec::new() });
        for (_, text) in ws_sends(&out) {
            sent_times.push((rig.now, serde_json::from_str(text).unwrap()));
        }
    }

    for i in 0..sent_times.len() {
        let in_window = sent_times.iter().filter(|(t, _)| *t >= sent_times[i].0 && *t < sent_times[i].0 + 1_000).count();
        assert!(in_window <= 5, "exceeded 5 declarations in 1s window: {sent_times:?}");
    }
    assert_eq!(sent_times.len(), 5);

    let wake = rig.engine.next_wake_ms().unwrap();
    assert!(wake >= t0 + 1_000 && wake <= t0 + 1_100);
    let flushed = rig.tick_at(wake);
    let flush_sends = ws_sends(&flushed);
    assert_eq!(flush_sends.len(), 1);
    let latest: Value = serde_json::from_str(flush_sends[0].1).unwrap();
    assert_eq!(latest, json!([
        {"type": "personal:order", "codes": ["3"]},
        {"type": "trade:kr", "codes": ["000010", "000110"]},
        {"type": "orderbook:kr", "codes": ["000010"]}
    ]));

    let rl_frame = r#"{"type":"error","error":{"code":"rate-limit-exceeded","message":"too fast"}}"#;
    let after_rl = rig.send(Input::WsFrame { key: key_id(1), text: rl_frame.to_owned() });
    assert!(ws_sends(&after_rl).is_empty());
    assert!(ws_sends(&rig.tick_at(wake + 500)).is_empty());
    let retried = rig.tick_at(wake + 1_050);
    assert_eq!(ws_sends(&retried).len(), 1);
}

#[test]
fn ws_keepalive_ping_is_emitted_after_sixty_seconds_of_idle() {
    let t0 = 1_000;
    let mut rig = Rig::live_at(t0);
    assert_eq!(rig.engine.next_wake_ms(), Some(t0 + 60_000));
    assert!(ws_sends(&rig.tick_at(t0 + 59_999)).is_empty());

    let ping1 = rig.tick_at(t0 + 60_000);
    assert_eq!(ws_sends(&ping1), vec![(key_id(1), "PING")]);

    let pong = rig.send(Input::WsFrame { key: key_id(1), text: r#"{"type":"pong"}"#.to_owned() });
    assert!(pong.is_empty());

    let ping2 = rig.tick_at(t0 + 120_000);
    assert_eq!(ws_sends(&ping2), vec![(key_id(1), "PING")]);
}

#[test]
fn ws_unresponsive_ping_closes_and_reconnects_after_pong_timeout() {
    let t0 = 1_000;
    let mut rig = Rig::live_at(t0);
    let wanted = rig.command(Command::WantSymbols {
        symbols: vec![samsung(), sym("000660")],
        held: Vec::new(),
        book_symbols: vec![samsung()],
        windows: None,
        venue_books: Vec::new(),
    });
    assert_eq!(ws_sends(&wanted).len(), 1);

    let ping_at = t0 + TOSS_WS_PING_INTERVAL_MS;
    let ping = rig.tick_at(ping_at);
    assert_eq!(ws_sends(&ping), vec![(key_id(1), "PING")]);

    let deadline = ping_at + TOSS_WS_PONG_TIMEOUT_MS;
    assert_eq!(rig.engine.next_wake_ms(), Some(deadline));

    let before_deadline = rig.tick_at(deadline - 1);
    assert!(!before_deadline.contains(&Output::WsClose { key: key_id(1) }));
    assert!(!events(&before_deadline).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Reconnecting }));

    let timed_out = rig.tick_at(deadline);
    assert!(timed_out.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&timed_out).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Reconnecting }));

    let reopen_at = deadline + RETRY_MS;
    assert_eq!(rig.engine.next_wake_ms(), Some(reopen_at));
    assert!(!rig.tick_at(reopen_at - 1).iter().any(|output| matches!(output, Output::WsOpen { .. })));

    let reopened_call = rig.tick_at(reopen_at);
    assert!(reopened_call.contains(&Output::WsOpen {
        key: key_id(1),
        broker: Broker::Toss,
        token: Some(SecretText::new("TOSS-TOKEN-0001".to_owned())),
    }));

    let opened = rig.send(Input::WsOpened { key: key_id(1) });
    assert!(events(&opened).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Connected }));
    let sends = ws_sends(&opened);
    assert_eq!(sends.len(), 1);
    let declared: Value = serde_json::from_str(sends[0].1).unwrap();
    assert_eq!(declared, json!([
        {"type": "personal:order", "codes": ["3"]},
        {"type": "trade:kr", "codes": ["005930", "000660"]},
        {"type": "orderbook:kr", "codes": ["005930"]}
    ]));

    let next_ping_at = reopen_at + TOSS_WS_PING_INTERVAL_MS;
    assert_eq!(rig.engine.next_wake_ms(), Some(next_ping_at));
    assert_eq!(ws_sends(&rig.tick_at(next_ping_at)), vec![(key_id(1), "PING")]);
}

#[test]
fn declare_while_awaiting_pong_keeps_deadline_and_timely_pong_reschedules_ping() {
    let t0 = 1_000;
    let ping_at = t0 + TOSS_WS_PING_INTERVAL_MS;
    let deadline = ping_at + TOSS_WS_PONG_TIMEOUT_MS;

    let mut rig = Rig::live_at(t0);
    assert_eq!(ws_sends(&rig.tick_at(ping_at)), vec![(key_id(1), "PING")]);

    rig.now = ping_at + 2_000;
    let declared = rig.command(Command::WantSymbols {
        symbols: vec![samsung()],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: None,
        venue_books: Vec::new(),
    });
    assert_eq!(ws_sends(&declared).len(), 1);
    assert_eq!(rig.engine.next_wake_ms(), Some(deadline));

    assert!(!rig.tick_at(deadline - 1).contains(&Output::WsClose { key: key_id(1) }));
    let timed_out = rig.tick_at(deadline);
    assert!(timed_out.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&timed_out).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Reconnecting }));

    let mut rig = Rig::live_at(t0);
    assert_eq!(ws_sends(&rig.tick_at(ping_at)), vec![(key_id(1), "PING")]);

    rig.now = ping_at + 2_000;
    let declared = rig.command(Command::WantSymbols {
        symbols: vec![samsung()],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: None,
        venue_books: Vec::new(),
    });
    assert_eq!(ws_sends(&declared).len(), 1);
    assert_eq!(rig.engine.next_wake_ms(), Some(deadline));

    let pong_at = deadline - 1;
    rig.now = pong_at;
    let pong = rig.send(Input::WsFrame { key: key_id(1), text: r#"{"type":"pong"}"#.to_owned() });
    assert!(pong.is_empty());

    let next_ping_at = pong_at + TOSS_WS_PING_INTERVAL_MS;
    assert_eq!(rig.engine.next_wake_ms(), Some(next_ping_at));
    let at_old_deadline = rig.tick_at(deadline);
    assert!(!at_old_deadline.contains(&Output::WsClose { key: key_id(1) }));
    assert!(ws_sends(&at_old_deadline).is_empty());
    assert_eq!(ws_sends(&rig.tick_at(next_ping_at)), vec![(key_id(1), "PING")]);
}

#[test]
fn auth_revoked_blocks_key_with_zero_auto_reissue_until_user_retries() {
    let t0 = 10_000;
    let mut rig = Rig::live_at(t0);
    rig.now = t0 + 1_000;

    let revoked = rig.send(Input::WsFrame {
        key: key_id(1),
        text: r#"{"type":"error","error":{"code":"auth-revoked","message":"token is no longer valid"}}"#.to_owned(),
    });
    assert!(revoked.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&revoked).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Blocked { reason: BlockView::TokenLost, since_ms: t0 + 1_000 } }));
    assert!(events(&revoked).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::AuthBlocked }));

    let closed = rig.send(Input::WsClosed { key: key_id(1) });
    assert!(calls(&closed).is_empty());
    assert!(!closed.iter().any(|output| matches!(output, Output::WsOpen { .. })));

    for minutes in [1, 5, 15, 30, 60] {
        let ticked = rig.tick_at(t0 + 1_000 + minutes * 60_000);
        assert!(calls(&ticked).is_empty(), "must not auto-reissue after {minutes}m");
        assert!(!ticked.iter().any(|output| matches!(output, Output::WsOpen { .. })));
    }

    let retried = rig.command(Command::RetryKey { id: key_id(1) });
    let reissue = calls(&retried);
    assert_eq!(reissue.len(), 1);
    assert_eq!((reissue[0].broker, reissue[0].method, reissue[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/oauth2/token"));
}

#[test]
fn rest_token_revoked_blocks_without_reissue_while_expired_token_reissues_automatically() {
    let mut rig = Rig::live();
    let k1 = idem("exp-1");
    let sent1 = rig.command(Command::PlaceOrder { key: k1.clone(), command: place_limit_buy(70_000, 1), confirm_high_value: false });
    let expired = rig.reply(calls(&sent1)[0].id, answer(401, r#"{"error":{"requestId":"e1","code":"expired-token","message":"expired"}}"#));
    assert_eq!(results(&expired, &k1), vec![refused(GatewayErrorCode::TokenInvalid)]);
    let reissue_calls = calls(&expired);
    assert_eq!(reissue_calls.len(), 1);
    assert_eq!(reissue_calls[0].path, "/oauth2/token");
    assert!(!events(&expired).iter().any(|ev| matches!(ev, EngineEvent::Key { view: KeyView::Blocked { .. }, .. })));

    let after_reissue = rig.reply(reissue_calls[0].id, ok(TOSS_TOKEN_OK));
    assert!(after_reissue.iter().any(|out| matches!(out, Output::WsOpen { key, broker: Broker::Toss, .. } if *key == key_id(1))));
    rig.send(Input::WsOpened { key: key_id(1) });

    let k2 = idem("rev-1");
    let sent2 = rig.command(Command::PlaceOrder { key: k2.clone(), command: place_limit_buy(70_000, 1), confirm_high_value: false });
    let revoked = rig.reply(calls(&sent2)[0].id, answer(401, r#"{"error":{"requestId":"r1","code":"token-revoked","message":"revoked"}}"#));
    assert_eq!(results(&revoked, &k2), vec![refused(GatewayErrorCode::AuthBlocked)]);
    assert!(calls(&revoked).is_empty());
    assert!(events(&revoked).iter().any(|ev| matches!(ev, EngineEvent::Key { key, view: KeyView::Blocked { reason: BlockView::TokenLost, .. } } if *key == key_id(1))));
}

#[test]
fn kiwoom_and_toss_coexistence_routes_stock_seats_to_kiwoom_and_hands_over_cleanly() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    rig.add_live_kiwoom(key_id(2));

    let wanted_syms: Vec<SymbolCode> = (0..98).map(sym_n).collect();
    let wanted_books = vec![sym_n(0), sym_n(1)];
    let want_out = rig.command(Command::WantSymbols { symbols: wanted_syms.clone(), held: Vec::new(), book_symbols: wanted_books.clone(), windows: None, venue_books: Vec::new() });
    let seat_ev = events(&want_out).into_iter().find_map(|ev| match ev {
        EngineEvent::Seats { subscribe, release, overflow, pool } => Some((subscribe, release, overflow, *pool)),
        _ => None,
    }).unwrap();
    assert_eq!(seat_ev.0.len(), 98);
    assert!(seat_ev.0.iter().all(|(_, owner)| *owner == key_id(2)));
    assert!(seat_ev.2.is_empty());
    assert_eq!(seat_ev.3, PoolView::Running);
    assert!(ws_sends(&want_out).iter().all(|(owner, _)| *owner != key_id(1)));

    let toss_ord = rig.command(Command::PlaceOrder { key: idem("coex-t"), command: place_limit_buy(70_000, 1), confirm_high_value: false });
    assert_eq!(calls(&toss_ord)[0].broker, Broker::Toss);
    let kw_ord = rig.command(Command::PlaceOrder {
        key: idem("coex-k"),
        command: OrderCommand::Place { target: kiwoom_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: OrderFunding::Cash },
        confirm_high_value: false,
    });
    assert_eq!(calls(&kw_ord)[0].broker, Broker::Kiwoom);

    rig.now += 1_500;
    let kw_removed = rig.command(Command::SetKeyDisabled { id: key_id(2), disabled: true });
    let handover_seats = events(&kw_removed).into_iter().find_map(|ev| match ev {
        EngineEvent::Seats { subscribe, release, overflow, .. } => Some((subscribe, release, overflow)),
        _ => None,
    }).unwrap();
    assert_eq!(handover_seats.1.len(), 98);
    assert!(handover_seats.1.iter().all(|(_, owner)| *owner == key_id(2)));
    assert_eq!(handover_seats.0.len(), 97);
    assert!(handover_seats.0.iter().all(|(_, owner)| *owner == key_id(1)));
    assert_eq!(handover_seats.2, &vec![sym_n(97)]);

    let toss_decl = ws_sends(&kw_removed).into_iter().find(|(owner, _)| *owner == key_id(1)).unwrap().1;
    let decl_json: Value = serde_json::from_str(toss_decl).unwrap();
    assert_eq!(decl_json[0], json!({"type": "personal:order", "codes": ["3"]}));
    assert_eq!(decl_json[1]["type"], "trade:kr");
    assert_eq!(decl_json[1]["codes"].as_array().unwrap().len(), 97);
    assert_eq!(decl_json[2], json!({"type": "orderbook:kr", "codes": ["000000", "000001"]}));

    rig.now += 1_500;
    let kw_back = rig.command(Command::SetKeyDisabled { id: key_id(2), disabled: false });
    let drop_decl = ws_sends(&kw_back).into_iter().find(|(owner, _)| *owner == key_id(1)).unwrap().1;
    let drop_json: Value = serde_json::from_str(drop_decl).unwrap();
    assert_eq!(drop_json, json!([{"type": "personal:order", "codes": ["3"]}]));
}

#[test]
fn toss_trade_and_orderbook_ws_frames_emit_combined_market_data() {
    let mut rig = Rig::live();
    let trade_frame = r#"{"type":"message","topic":"trade:kr:005930","data":{"price":"72000","volume":"120","timestamp":"2026-03-29T09:30:42.500+09:00","currency":"KRW"}}"#;
    let trade_out = rig.send(Input::WsFrame { key: key_id(1), text: trade_frame.to_owned() });
    let trade_data = events(&trade_out).into_iter().find_map(|ev| match ev {
        EngineEvent::Market { key, data } if *key == key_id(1) => Some(data),
        _ => None,
    }).unwrap();
    assert_eq!(trade_data.len(), 2);
    match &trade_data[0] {
        MarketData::Trades { symbol, venue, prints } => {
            assert_eq!((symbol.as_str(), *venue, prints.len()), ("005930", FeedVenue::Combined, 1));
            assert_eq!((prints[0].price, prints[0].quantity, prints[0].side, prints[0].venue), (72_000, 120, TradeSide::Unknown, PrintVenue::Unknown));
        }
        other => panic!("expected Trades, got {other:?}"),
    }

    let book_frame = r#"{"type":"message","topic":"orderbook:kr:005930","data":{"timestamp":"2026-03-29T09:30:43.000+09:00","currency":"KRW","asks":[{"price":"72200","volume":"20"},{"price":"72100","volume":"10"}],"bids":[{"price":"71900","volume":"5"},{"price":"72000","volume":"15"}]}}"#;
    let book_out = rig.send(Input::WsFrame { key: key_id(1), text: book_frame.to_owned() });
    let book_data = events(&book_out).into_iter().find_map(|ev| match ev {
        EngineEvent::Market { key, data } if *key == key_id(1) => Some(data),
        _ => None,
    }).unwrap();
    assert_eq!(book_data.len(), 1);
    match &book_data[0] {
        MarketData::Book { symbol, venue, state } => {
            assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Combined));
            assert_eq!(state.asks.iter().map(|l| l.price).collect::<Vec<_>>(), vec![72_100, 72_200]);
            assert_eq!(state.bids.iter().map(|l| l.price).collect::<Vec<_>>(), vec![72_000, 71_900]);
        }
        other => panic!("expected Book, got {other:?}"),
    }
}

#[test]
fn account_queries_support_balance_holdings_open_orders_paginated_fills_buying_power_and_funds() {
    let mut rig = Rig::live();
    let holdings_body = r#"{"result":{
        "totalPurchaseAmount":{"krw":"6500000"},
        "marketValue":{"amount":{"krw":"7200000"}},
        "profitLoss":{"amount":{"krw":"700000"},"rate":"0.1077"},
        "items":[{
            "symbol":"005930","name":"삼성전자","marketCountry":"KR","currency":"KRW",
            "quantity":"100","lastPrice":"72000","averagePurchasePrice":"65000",
            "marketValue":{"amount":"7200000"},
            "profitLoss":{"amount":"700000"}
        }]
    }}"#;

    let q_bal = rig.command(Command::QueryAccount { request: 1, target: toss_target(), query: AccountQuery::Balance });
    assert_eq!(calls(&q_bal)[0].path, "/api/v1/holdings");
    let a_bal = rig.reply(calls(&q_bal)[0].id, ok(holdings_body));
    assert_eq!(
        query_result(&a_bal, 1),
        vec![GatewayOutcome::Ok { reply: GatewayReply::Balance { balance: AccountBalance { purchase_won: 6_500_000, evaluation_won: 7_200_000, profit_won: 700_000, asset_won: None } } }]
    );

    let q_hold = rig.command(Command::QueryAccount { request: 2, target: toss_target(), query: AccountQuery::Holdings });
    let a_hold = rig.reply(calls(&q_hold)[0].id, ok(holdings_body));
    let GatewayOutcome::Ok { reply: GatewayReply::Holdings { items } } = &query_result(&a_hold, 2)[0] else { panic!("expected Holdings") };
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].symbol.as_str(), items[0].quantity, items[0].credit), ("005930", 100, false));

    let q_open = rig.command(Command::QueryAccount { request: 3, target: toss_target(), query: AccountQuery::OpenOrders });
    assert_eq!(calls(&q_open)[0].path, "/api/v1/orders?status=OPEN&limit=100");
    let open_page1 = r#"{"result":{"orders":[{"orderId":"ord-open-1","symbol":"005930","side":"BUY","orderType":"LIMIT","price":"70000","quantity":"10","currency":"KRW","orderedAt":"2026-03-29T09:30:00.000+09:00","execution":{"filledQuantity":"2"}}],"nextCursor":"open+2","hasNext":true}}"#;
    let ask_open_page2 = rig.reply(calls(&q_open)[0].id, ok(open_page1));
    assert_eq!(calls(&ask_open_page2)[0].path, "/api/v1/orders?status=OPEN&limit=100&cursor=open%2B2");
    let open_page2 = r#"{"result":{"orders":[{"orderId":"ord-open-2","symbol":"000660","side":"SELL","orderType":"LIMIT","price":"180000","quantity":"4","currency":"KRW","orderedAt":"2026-03-29T09:31:00.000+09:00","execution":{"filledQuantity":"1"}}],"nextCursor":null,"hasNext":false}}"#;
    let a_open = rig.reply(calls(&ask_open_page2)[0].id, ok(open_page2));
    let GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items: open_items } } = &query_result(&a_open, 3)[0] else { panic!("expected OpenOrders") };
    assert_eq!(open_items.len(), 2);
    assert_eq!((open_items[0].order_no.as_str(), open_items[0].remaining_quantity), ("ord-open-1", 8));
    assert_eq!((open_items[1].order_no.as_str(), open_items[1].remaining_quantity), ("ord-open-2", 3));

    let q_fills = rig.command(Command::QueryAccount { request: 4, target: toss_target(), query: AccountQuery::Fills });
    assert_eq!(calls(&q_fills)[0].path, "/api/v1/orders?status=CLOSED&from=2026-03-29&to=2026-03-29&limit=100");
    let page1 = r#"{"result":{"orders":[{"orderId":"ord-f1","symbol":"005930","side":"BUY","orderType":"LIMIT","price":"70000","quantity":"5","currency":"KRW","orderedAt":"2026-03-29T09:30:00.000+09:00","execution":{"filledQuantity":"5","averageFilledPrice":"70000","filledAt":"2026-03-29T09:31:00.000+09:00"}}],"nextCursor":"cur+2","hasNext":true}}"#;
    let ask_page2 = rig.reply(calls(&q_fills)[0].id, ok(page1));
    assert_eq!(calls(&ask_page2)[0].path, "/api/v1/orders?status=CLOSED&from=2026-03-29&to=2026-03-29&limit=100&cursor=cur%2B2");
    let page2 = r#"{"result":{"orders":[{"orderId":"ord-f2","symbol":"005930","side":"SELL","orderType":"LIMIT","price":"71000","quantity":"3","currency":"KRW","orderedAt":"2026-03-29T09:32:00.000+09:00","execution":{"filledQuantity":"3","averageFilledPrice":"71000","filledAt":"2026-03-29T09:33:00.000+09:00"}}],"nextCursor":null,"hasNext":false}}"#;
    let a_fills = rig.reply(calls(&ask_page2)[0].id, ok(page2));
    let GatewayOutcome::Ok { reply: GatewayReply::Fills { items: fills } } = &query_result(&a_fills, 4)[0] else { panic!("expected Fills") };
    assert_eq!(fills.len(), 2);
    assert_eq!((fills[0].order_no.as_str(), fills[1].order_no.as_str()), ("ord-f1", "ord-f2"));

    let q_bp = rig.command(Command::QueryAccount { request: 5, target: toss_target(), query: AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 } });
    assert_eq!(calls(&q_bp)[0].path, "/api/v1/buying-power?currency=KRW");
    let a_bp = rig.reply(calls(&q_bp)[0].id, ok(r#"{"result":{"currency":"KRW","cashBuyingPower":"3500000"}}"#));
    let GatewayOutcome::Ok { reply: GatewayReply::BuyingPower { power } } = &query_result(&a_bp, 5)[0] else { panic!("expected BuyingPower") };
    assert_eq!((power.cash_won, power.cash_quantity), (3_500_000, 50));

    let q_funds = rig.command(Command::QueryAccount { request: 6, target: toss_target(), query: AccountQuery::Funds });
    assert_eq!(calls(&q_funds)[0].path, "/api/v1/buying-power?currency=KRW");
    let a_funds = rig.reply(calls(&q_funds)[0].id, ok(r#"{"result":{"currency":"KRW","cashBuyingPower":"3000000"}}"#));
    assert!(calls(&a_funds).is_empty());
    assert_eq!(
        query_result(&a_funds, 6),
        vec![GatewayOutcome::Ok { reply: GatewayReply::Funds { funds: AccountFunds { deposit_won: 3_000_000, next_day_deposit_won: 3_000_000, settled_deposit_won: 3_000_000, withdrawable_won: None, loan_won: None, collateral_rate_centi: None } } }]
    );

    let q_credit = rig.command(Command::QueryAccount { request: 7, target: toss_target(), query: AccountQuery::CreditBuyingPower { symbol: samsung(), price: 70_000 } });
    assert!(calls(&q_credit).is_empty());
    assert_eq!(query_result(&q_credit, 7), vec![refused(GatewayErrorCode::Unsupported)]);

    let q_events = rig.command(Command::QueryAccount { request: 8, target: toss_target(), query: AccountQuery::OrderEvents { day: "20260329".to_owned() } });
    assert!(calls(&q_events).is_empty());
    assert_eq!(query_result(&q_events, 8), vec![refused(GatewayErrorCode::Unsupported)]);
}

#[test]
fn scheduled_toss_token_refresh_closes_old_ws_ignores_stale_revoked_and_reopens_with_new_token() {
    let mut rig = Rig::live_at(0);
    rig.now = 1_000;
    let wanted = rig.command(Command::WantSymbols {
        symbols: vec![samsung(), sym("000660")],
        held: Vec::new(),
        book_symbols: vec![samsung()],
        windows: None,
        venue_books: Vec::new(),
    });
    assert_eq!(ws_sends(&wanted).len(), 1);

    let refresh_at = 86_400_000 - TOKEN_REFRESH_MARGIN_MS;
    let refreshed = rig.tick_at(refresh_at);
    let close_pos = refreshed.iter().position(|output| matches!(output, Output::WsClose { key } if *key == key_id(1))).expect("expected WsClose before token refresh");
    let http_pos = refreshed.iter().position(|output| matches!(output, Output::Http(call) if call.path == "/oauth2/token")).expect("expected POST /oauth2/token");
    assert!(close_pos < http_pos);
    assert!(!events(&refreshed).iter().any(|ev| matches!(ev, EngineEvent::Session { state: BrokerSessionState::AuthBlocked, .. } | EngineEvent::Key { view: KeyView::Blocked { .. }, .. })));

    let token_call_id = calls(&refreshed)[0].id;
    let stale_revoked = rig.send(Input::WsFrame {
        key: key_id(1),
        text: r#"{"type":"error","error":{"code":"auth-revoked","message":"token is no longer valid"}}"#.to_owned(),
    });
    assert!(stale_revoked.is_empty());

    let old_closed = rig.send(Input::WsClosed { key: key_id(1) });
    assert!(old_closed.is_empty());

    let new_token_body = r#"{"access_token":"TOSS-TOKEN-0002","token_type":"Bearer","expires_in":86400}"#;
    let after_refresh = rig.reply(token_call_id, ok(new_token_body));
    assert!(after_refresh.contains(&Output::WsOpen {
        key: key_id(1),
        broker: Broker::Toss,
        token: Some(SecretText::new("TOSS-TOKEN-0002".to_owned())),
    }));
    assert!(!events(&after_refresh).iter().any(|ev| matches!(ev, EngineEvent::Key { view: KeyView::Blocked { .. }, .. })));

    let reopened = rig.send(Input::WsOpened { key: key_id(1) });
    assert!(events(&reopened).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Connected }));
    let sends = ws_sends(&reopened);
    assert_eq!(sends.len(), 1);
    let declared: Value = serde_json::from_str(sends[0].1).unwrap();
    assert_eq!(declared, json!([
        {"type": "personal:order", "codes": ["3"]},
        {"type": "trade:kr", "codes": ["005930", "000660"]},
        {"type": "orderbook:kr", "codes": ["005930"]}
    ]));
}

#[test]
fn toss_order_rate_limit_honors_retry_after_ms_before_resending() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    let key = idem("rl-retry");
    let sent = rig.command(Command::PlaceOrder { key: key.clone(), command: place_limit_buy(70_000, 1), confirm_high_value: false });
    let first_id = calls(&sent)[0].id;

    let limited = rig.reply(
        first_id,
        answer(429, r#"{"error":{"requestId":"r-429","code":"rate-limit-exceeded","message":"slow down","data":{"retryAfterSeconds":3}}}"#),
    );
    assert!(calls(&limited).is_empty());
    assert!(results(&limited, &key).is_empty());

    let too_early = rig.tick_at(t0 + 2_999);
    assert!(calls(&too_early).is_empty());

    let resent = rig.tick_at(t0 + 3_000);
    let resend_calls = calls(&resent);
    assert_eq!(resend_calls.len(), 1);
    assert_eq!((resend_calls[0].method, resend_calls[0].path.as_str()), (HttpMethod::Post, "/api/v1/orders"));

    let acked = rig.reply(resend_calls[0].id, ok(r#"{"result":{"orderId":"ord-after-429"}}"#));
    assert_eq!(results(&acked, &key), vec![accepted("ord-after-429")]);
}

#[test]
fn revived_toss_market_order_preserves_confirm_high_value_on_idempotent_retry() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    let high_key = idem("rev-mkt-high");
    let low_key = idem("rev-mkt-low");
    let delayed_key = idem("rev-mkt-delay");
    let market_buy = |quantity: u32| OrderCommand::Place {
        target: toss_target(),
        symbol: samsung(),
        side: OrderSide::Buy,
        venue: OrderVenue::Sor,
        price: OrderPrice::Market,
        quantity,
        funding: OrderFunding::Cash,
    };

    let revive: Command = serde_json::from_value(json!({
        "type": "revive_orders",
        "orders": [
            { "key": high_key.as_str(), "command": market_buy(1_200), "atMs": t0, "sendStarted": true, "confirmHighValue": true },
            { "key": low_key.as_str(), "command": market_buy(10), "atMs": t0, "sendStarted": true, "confirmHighValue": false },
            { "key": delayed_key.as_str(), "command": market_buy(1_500), "atMs": t0, "sendStarted": false, "confirmHighValue": true }
        ],
        "claimed": []
    }))
    .unwrap();
    rig.command(revive);

    let first_retry = rig.tick_at(t0 + 5_000);
    let retry_calls = calls(&first_retry);
    assert_eq!(retry_calls.len(), 2);
    let body_for = |key: &IdempotencyKey| -> Value {
        retry_calls
            .iter()
            .map(|call| serde_json::from_str::<Value>(call.body.expose()).unwrap())
            .find(|body| body["clientOrderId"] == key.as_str())
            .unwrap()
    };
    assert_eq!(body_for(&high_key)["confirmHighValueOrder"], true);
    assert_eq!(body_for(&low_key)["confirmHighValueOrder"], false);

    let sync_marked: Command = serde_json::from_value(json!({
        "type": "sync_orders",
        "orders": [
            { "key": delayed_key.as_str(), "command": market_buy(1_500), "atMs": t0, "sendStarted": true, "confirmHighValue": true }
        ],
        "claimed": []
    }))
    .unwrap();
    rig.now = t0 + 6_000;
    rig.command(sync_marked);
    let delayed_retry = rig.tick_at(t0 + 6_000);
    let delayed_calls = calls(&delayed_retry);
    assert_eq!(delayed_calls.len(), 1);
    let delayed_body: Value = serde_json::from_str(delayed_calls[0].body.expose()).unwrap();
    assert_eq!(delayed_body["confirmHighValueOrder"], true);
}

#[test]
fn revived_order_struct_honors_confirm_high_value_and_keeps_limit_threshold_fallback() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    let market_high_key = idem("rev-s-mkt");
    let limit_fallback_key = idem("rev-s-lim");
    let market_buy = OrderCommand::Place {
        target: toss_target(),
        symbol: samsung(),
        side: OrderSide::Buy,
        venue: OrderVenue::Sor,
        price: OrderPrice::Market,
        quantity: 1_200,
        funding: OrderFunding::Cash,
    };

    rig.command(Command::ReviveOrders {
        orders: vec![
            RevivedOrder { key: market_high_key.clone(), command: market_buy, at_ms: t0, send_started: true, confirm_high_value: true },
            RevivedOrder { key: limit_fallback_key.clone(), command: place_limit_buy(100_000, 1_000), at_ms: t0, send_started: true, confirm_high_value: false },
        ],
        claimed: Vec::new(),
    });

    let retry = rig.tick_at(t0 + 5_000);
    let retry_calls = calls(&retry);
    assert_eq!(retry_calls.len(), 2);
    let body_for = |key: &IdempotencyKey| -> Value {
        retry_calls
            .iter()
            .map(|call| serde_json::from_str::<Value>(call.body.expose()).unwrap())
            .find(|body| body["clientOrderId"] == key.as_str())
            .unwrap()
    };
    assert_eq!(body_for(&market_high_key)["confirmHighValueOrder"], true);
    assert_eq!(body_for(&limit_fallback_key)["confirmHighValueOrder"], true);
}

#[test]
fn ip_blocked_on_token_and_query_is_distinct_from_auth_rejected_and_does_not_auto_retry() {
    const TOSS_AUTH_REJECTED: &str = r#"{"error":"invalid_client","error_description":"Client authentication failed."}"#;
    let blocked_reason = |outputs: &[Output], id: BrokerKeyFingerprint| -> Option<BlockView> {
        events(outputs).into_iter().find_map(|ev| match ev {
            EngineEvent::Key { key, view: KeyView::Blocked { reason, .. } } if *key == id => Some(*reason),
            _ => None,
        })
    };

    let t0 = base_day_ms();
    let mut auth_rig = Rig::with_caps(false, true, t0);
    let auth_added = auth_rig.command(Command::AddKey { id: key_id(1), key: toss_key() });
    let auth_denied = auth_rig.reply(calls(&auth_added)[0].id, answer(401, TOSS_AUTH_REJECTED));
    let auth_reason = blocked_reason(&auth_denied, key_id(1)).expect("auth rejection must block toss key");
    assert_eq!(auth_reason, BlockView::TokenRejected);

    let mut ip_rig = Rig::with_caps(false, true, t0);
    let ip_added = ip_rig.command(Command::AddKey { id: key_id(1), key: toss_key() });
    let ip_denied = ip_rig.reply(calls(&ip_added)[0].id, answer(403, TOSS_IP_DENIED));
    let ip_reason = blocked_reason(&ip_denied, key_id(1)).expect("IP denial must block toss key");
    assert_eq!(ip_reason, BlockView::IpBlocked);
    assert_eq!(serde_json::to_value(ip_reason).unwrap(), json!("ip_blocked"));
    assert_ne!(ip_reason, auth_reason, "IP block must be distinct from key rejection");

    for minutes in [1, 5, 15, 60] {
        let ticked = ip_rig.tick_at(t0 + minutes * 60_000);
        assert!(calls(&ticked).is_empty(), "must not auto-retry after {minutes}m");
        assert!(!ticked.iter().any(|out| matches!(out, Output::WsOpen { .. })));
    }

    let retried = ip_rig.command(Command::RetryKey { id: key_id(1) });
    let retry_calls = calls(&retried);
    assert_eq!(retry_calls.len(), 1);
    assert_eq!((retry_calls[0].broker, retry_calls[0].method, retry_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/oauth2/token"));

    let mut live_rig = Rig::live_at(t0);
    let asked = live_rig.command(Command::QueryAccount { request: 7, target: toss_target(), query: AccountQuery::Holdings });
    let query_denied = live_rig.reply(calls(&asked)[0].id, answer(403, TOSS_IP_DENIED));
    assert_eq!(query_result(&query_denied, 7), vec![refused(GatewayErrorCode::AuthBlocked)]);
    let query_ip_reason = blocked_reason(&query_denied, key_id(1)).expect("query IP denial must block toss key");
    assert_eq!(query_ip_reason, BlockView::IpBlocked);
    assert_eq!(query_ip_reason, ip_reason);
    assert_ne!(query_ip_reason, BlockView::TokenRejected);

    for minutes in [1, 5, 30] {
        let ticked = live_rig.tick_at(t0 + minutes * 60_000);
        assert!(calls(&ticked).is_empty(), "must not auto-retry after query IP denial ({minutes}m)");
    }

    let retried_after_query = live_rig.command(Command::RetryKey { id: key_id(1) });
    let query_retry_calls = calls(&retried_after_query);
    assert_eq!(query_retry_calls.len(), 1);
    assert_eq!((query_retry_calls[0].broker, query_retry_calls[0].method, query_retry_calls[0].path.as_str()), (Broker::Toss, HttpMethod::Post, "/oauth2/token"));
}

#[test]
fn toss_ip_rejection_keeps_kiwoom_realtime_and_orders_running() {
    let t0 = base_day_ms();
    let mut rig = Rig::live_at(t0);
    rig.add_live_kiwoom(key_id(2));
    rig.command(Command::WantSymbols { symbols: vec![samsung()], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    assert_eq!(rig.engine.pool().served_by(&samsung()), Some(key_id(2)));

    let asked = rig.command(Command::QueryAccount { request: 9, target: toss_target(), query: AccountQuery::Holdings });
    let denied = rig.reply(calls(&asked)[0].id, answer(403, TOSS_IP_DENIED));

    assert!(events(&denied).iter().any(|ev| matches!(ev, EngineEvent::Key { key, view: KeyView::Blocked { reason: BlockView::IpBlocked, .. } } if *key == key_id(1))));
    assert!(!denied.contains(&Output::WsClose { key: key_id(2) }));
    assert!(!events(&denied).iter().any(|ev| matches!(ev, EngineEvent::Seats { pool: PoolView::IpRegistrationNeeded { .. }, .. })));
    assert_eq!(rig.engine.pool().served_by(&samsung()), Some(key_id(2)));

    let kw_ord = rig.command(Command::PlaceOrder {
        key: idem("kw-after-toss-ip"),
        command: OrderCommand::Place {
            target: kiwoom_target(),
            symbol: samsung(),
            side: OrderSide::Buy,
            venue: OrderVenue::Krx,
            price: OrderPrice::Limit { price: 70_000 },
            quantity: 1,
            funding: OrderFunding::Cash,
        },
        confirm_high_value: false,
    });
    let kw_calls = calls(&kw_ord);
    assert_eq!(kw_calls.len(), 1);
    assert_eq!(kw_calls[0].broker, Broker::Kiwoom);
}

#[test]
fn toss_refuses_a_stop_limit_place_and_amend_before_sending() {
    let mut rig = Rig::live();
    let price = OrderPrice::StopLimit { trigger: 70_000, limit: 70_500 };
    let place = OrderCommand::Place { target: toss_target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price, quantity: 1, funding: OrderFunding::Cash };
    let amend = OrderCommand::Amend { target: toss_target(), symbol: samsung(), original_order_no: order_no("0000123"), price, quantity: 1 };
    for (tag, command) in [("toss-stop-place-00000", place), ("toss-stop-amend-00000", amend)] {
        let key = IdempotencyKey::parse(tag).unwrap();
        let out = rig.command(Command::PlaceOrder { key: key.clone(), command, confirm_high_value: false });
        assert!(calls(&out).is_empty(), "{tag}");
        assert!(events(&out).contains(&&EngineEvent::OrderResult { key, outcome: refused(GatewayErrorCode::Unsupported) }), "{tag}");
    }
}
