use contract::Broker;
use contract::SymbolCode;
use contract::audit::OrderResolvedBy;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output, RevivedOrder};

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const ACK_BODY: &str = r#"{"ord_no":"0000999","return_code":0,"return_msg":"주문이 완료되었습니다"}"#;
const NO_FILLS: &str = r#"{"acnt_ord_cntr_prps_dtl":[],"return_code":0,"return_msg":"정상"}"#;
const NO_OPEN: &str = r#"{"oso":[],"return_code":0,"return_msg":"정상"}"#;

fn key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([1; 32])
}

fn account() -> BrokerAccountNo {
    BrokerAccountNo::parse("50000001").unwrap()
}

fn target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account() }
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("order-{tag}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
}

fn order_no(text: &str) -> OrderNo {
    OrderNo::parse(text).unwrap()
}

fn samsung() -> SymbolCode {
    SymbolCode::parse("005930").unwrap()
}

fn place(quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity }
}

fn cancel(original: &str, quantity: Option<u32>) -> OrderCommand {
    OrderCommand::Cancel { target: target(), symbol: samsung(), original_order_no: order_no(original), quantity }
}

fn amend(original: &str, price: OrderPrice, quantity: u32) -> OrderCommand {
    OrderCommand::Amend { target: target(), symbol: samsung(), original_order_no: order_no(original), price, quantity }
}

fn open_row(number: &str, quantity: u32, remaining: u32, stex: &str) -> String {
    format!(r#"{{"ord_no":"{number}","stk_cd":"005930","ord_qty":"{quantity}","ord_pric":"70000","oso_qty":"{remaining}","io_tp_nm":"-매수","trde_tp":"보통","tm":"090002","stex_tp":"{stex}"}}"#)
}

fn open_page(rows: &[String]) -> String {
    format!(r#"{{"oso":[{}],"return_code":0,"return_msg":"정상"}}"#, rows.join(","))
}

fn calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|output| if let Output::Event(event) = output { Some(event) } else { None }).collect()
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None }
}

fn answer_with_next(body: &str, next: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: Some(next.to_owned()) }
}

fn results(outputs: &[Output], key: &IdempotencyKey) -> Vec<GatewayOutcome> {
    events(outputs).into_iter().filter_map(|event| match event {
        EngineEvent::OrderResult { key: got, outcome } if got == key => Some(outcome.clone()),
        _ => None,
    }).collect()
}

fn refused(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } }
}

fn accepted(number: &str) -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no(number), duplicate: false } }
}

struct Rig {
    engine: Engine,
    now: i64,
}

impl Rig {
    fn live() -> Rig {
        let mut rig = Rig { engine: Engine::new(0), now: 1_000 };
        let issued = rig.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(account()) } });
        let call = calls(&issued)[0].id;
        rig.reply(call, answer(TOKEN_BODY));
        rig.send(Input::WsOpened { key: key_id() });
        rig.send(Input::WsFrame { key: key_id(), text: LOGIN_OK.to_owned() });
        rig.send(Input::WsFrame { key: key_id(), text: REG_OK.to_owned() });
        rig.command(Command::SetOrderSwitch { enabled: true, signed_at_ms: rig.now });
        rig
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        self.engine.step(self.now, input)
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn reply(&mut self, call: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id: call, result })
    }

    fn order(&mut self, tag: &str, command: OrderCommand) -> Vec<Output> {
        self.command(Command::PlaceOrder { key: idem(tag), command })
    }

    fn lost_place(&mut self, tag: &str) -> Vec<Output> {
        let sent = self.order(tag, place(1));
        let lost = self.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
        assert!(events(&lost).contains(&&EngineEvent::OrderUnresolved { key: idem(tag) }));
        lost
    }

    fn probe_reads(&mut self, open: &str, fills: &str) -> Vec<Output> {
        let asked = self.send(Input::Tick);
        let open_call = calls(&asked);
        assert_eq!(open_call.len(), 1);
        assert_eq!(open_call[0].api_id, "ka10075");
        let open_id = open_call[0].id;
        let fills_asked = self.reply(open_id, answer(open));
        let fills_call = calls(&fills_asked);
        assert_eq!((fills_call.len(), fills_call[0].api_id.as_str()), (1, "kt00007"));
        let fills_id = fills_call[0].id;
        self.reply(fills_id, answer(fills))
    }
}

fn unnamed_key() -> BrokerKey {
    BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-9".to_owned()), app_secret: SecretText::new("APPSECRET-9".to_owned()), hts_id: None, account_no: None }
}

#[test]
fn a_key_without_an_account_number_asks_for_it_after_the_token_and_names_the_account_for_orders() {
    let mut rig = Rig { engine: Engine::new(0), now: 1_000 };
    let issued = rig.command(Command::AddKey { id: key_id(), key: unnamed_key() });
    let token = rig.reply(calls(&issued)[0].id, answer(TOKEN_BODY));
    let asked = calls(&token);
    assert_eq!((asked.len(), asked[0].api_id.as_str(), asked[0].path.as_str(), asked[0].body.expose()), (1, "ka00001", "/api/dostk/acnt", "{}"));
    assert!(asked[0].token.is_some());
    let named = rig.reply(asked[0].id, answer(r#"{"acctNo":"5000000100","return_code":0,"return_msg":"정상"}"#));
    let wanted = BrokerAccountNo::parse("5000000100").unwrap();
    assert_eq!(events(&named), vec![&EngineEvent::KeyAccount { key: key_id(), account: wanted.clone() }]);
    rig.send(Input::WsOpened { key: key_id() });
    rig.send(Input::WsFrame { key: key_id(), text: LOGIN_OK.to_owned() });
    rig.send(Input::WsFrame { key: key_id(), text: REG_OK.to_owned() });
    rig.command(Command::SetOrderSwitch { enabled: true, signed_at_ms: rig.now });
    let order = OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: wanted }, symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
    let sent = rig.order("named", order);
    assert_eq!(calls(&sent)[0].api_id, "kt10000");
}

#[test]
fn an_unreadable_account_answer_is_asked_again_after_the_retry_delay_and_a_known_account_is_never_asked() {
    let mut rig = Rig { engine: Engine::new(0), now: 1_000 };
    let issued = rig.command(Command::AddKey { id: key_id(), key: unnamed_key() });
    let token = rig.reply(calls(&issued)[0].id, answer(TOKEN_BODY));
    let failed = rig.reply(calls(&token)[0].id, answer("{}"));
    assert!(events(&failed).iter().all(|event| !matches!(event, EngineEvent::KeyAccount { .. })));
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + direct_engine::engine::RETRY_MS));
    rig.now += direct_engine::engine::RETRY_MS;
    let again = rig.send(Input::Tick);
    assert_eq!(calls(&again).iter().map(|call| call.api_id.as_str()).collect::<Vec<_>>(), vec!["ka00001"]);
    let named = Rig::live();
    assert!(named.engine.next_wake_ms() > Some(named.now + 1_000_000));
}

#[test]
fn a_cancel_first_reads_the_open_orders_for_the_route_then_cancels_the_whole_remainder() {
    let mut rig = Rig::live();
    let lookup = rig.order("c", cancel("0000123", None));
    let looked = calls(&lookup);
    assert_eq!((looked.len(), looked[0].api_id.as_str(), looked[0].path.as_str()), (1, "ka10075", "/api/dostk/acnt"));
    assert!(looked[0].continue_key.is_none());
    let cancelled = rig.reply(looked[0].id, answer(&open_page(&[open_row("0000123", 5, 3, "2")])));
    let sent = calls(&cancelled);
    assert_eq!((sent.len(), sent[0].api_id.as_str(), sent[0].path.as_str()), (1, "kt10003", "/api/dostk/ordr"));
    let body: serde_json::Value = serde_json::from_str(sent[0].body.expose()).unwrap();
    assert_eq!(body, serde_json::json!({"dmst_stex_tp": "NXT", "orig_ord_no": "0000123", "stk_cd": "005930", "cncl_qty": "3"}));
    let done = rig.reply(sent[0].id, answer(ACK_BODY));
    assert_eq!(results(&done, &idem("c")), vec![accepted("0000999")]);
}

#[test]
fn an_amend_keeps_reading_pages_until_the_order_turns_up_and_sends_the_new_price_and_quantity() {
    let mut rig = Rig::live();
    let first = rig.order("a", amend("0000123", OrderPrice::Limit { price: 70_500 }, 4));
    let page_one = rig.reply(calls(&first)[0].id, answer_with_next(&open_page(&[open_row("0000001", 1, 1, "1")]), "NEXT-1"));
    let second = calls(&page_one);
    assert_eq!((second.len(), second[0].api_id.as_str(), second[0].continue_key.as_deref()), (1, "ka10075", Some("NEXT-1")));
    let page_two = rig.reply(second[0].id, answer(&open_page(&[open_row("0000123", 5, 5, "1")])));
    let sent = calls(&page_two);
    assert_eq!(sent[0].api_id, "kt10002");
    let body: serde_json::Value = serde_json::from_str(sent[0].body.expose()).unwrap();
    assert_eq!(body, serde_json::json!({"dmst_stex_tp": "KRX", "orig_ord_no": "0000123", "stk_cd": "005930", "mdfy_qty": "4", "mdfy_uv": "70500"}));
}

#[test]
fn a_repeated_page_key_stops_the_lookup_and_nothing_is_sent_to_the_order_endpoint() {
    let mut rig = Rig::live();
    let first = rig.order("loop", cancel("0000123", None));
    let again = rig.reply(calls(&first)[0].id, answer_with_next(&open_page(&[]), "SAME"));
    let repeated = rig.reply(calls(&again)[0].id, answer_with_next(&open_page(&[]), "SAME"));
    assert!(calls(&repeated).is_empty());
    assert_eq!(results(&repeated, &idem("loop")), vec![refused(GatewayErrorCode::Unknown)]);
}

#[test]
fn a_cancel_of_an_order_that_is_not_open_is_refused_before_anything_is_sent_and_the_key_can_be_tried_again() {
    let mut rig = Rig::live();
    let lookup = rig.order("gone", cancel("0000123", None));
    let refused_out = rig.reply(calls(&lookup)[0].id, answer(NO_OPEN));
    assert!(calls(&refused_out).is_empty());
    assert_eq!(results(&refused_out, &idem("gone")), vec![refused(GatewayErrorCode::BusinessRejected)]);
    let again = rig.order("gone", cancel("0000123", None));
    assert_eq!(calls(&again)[0].api_id, "ka10075");
}

#[test]
fn an_amend_to_a_market_price_is_unsupported_and_a_cancel_is_allowed_while_a_place_is_fenced() {
    let mut rig = Rig::live();
    let market = rig.order("m", amend("0000123", OrderPrice::Market, 1));
    assert_eq!(results(&market, &idem("m")), vec![refused(GatewayErrorCode::Unsupported)]);
    rig.lost_place("lost");
    let fenced = rig.order("next", place(1));
    assert!(matches!(results(&fenced, &idem("next"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, .. } }));
    let allowed = rig.order("cx", cancel("0000123", None));
    assert_eq!(calls(&allowed)[0].api_id, "ka10075");
}

#[test]
fn the_unorderable_symbol_text_reaches_the_app_next_to_the_refusal() {
    let mut rig = Rig::live();
    let sent = rig.order("t", place(1));
    let body = r#"{"return_code":20,"return_msg":"NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]"}"#;
    let out = rig.reply(calls(&sent)[0].id, answer(body));
    assert_eq!(results(&out, &idem("t")), vec![refused(GatewayErrorCode::BusinessRejected)]);
    let notes: Vec<&EngineEvent> = events(&out).into_iter().filter(|event| matches!(event, EngineEvent::OrderRefusal { .. })).collect();
    assert_eq!(notes, vec![&EngineEvent::OrderRefusal { key: idem("t"), text: "이 종목은 선택한 시장에서 주문할 수 없습니다".to_owned() }]);
    let rendered = serde_json::to_string(&notes).unwrap();
    assert!(!rendered.contains("NXT") && !rendered.contains("키움"));
}

#[test]
fn another_refusal_carries_no_text_because_only_the_neutral_one_is_safe_to_show() {
    let mut rig = Rig::live();
    let sent = rig.order("u", place(1));
    let body = r#"{"return_code":20,"return_msg":"주문 거절[1999:어떤 사유]"}"#;
    let out = rig.reply(calls(&sent)[0].id, answer(body));
    assert!(!events(&out).iter().any(|event| matches!(event, EngineEvent::OrderRefusal { .. })));
}

#[test]
fn a_lost_place_is_found_in_the_open_orders_and_the_fence_lifts() {
    let mut rig = Rig::live();
    rig.lost_place("p");
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("p"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }]);
    let next = rig.order("q", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
    let again = rig.order("p", place(1));
    assert_eq!(results(&again, &idem("p")), vec![accepted("0000777").clone()].into_iter().map(|outcome| match outcome {
        GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, .. } } => GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no, duplicate: true } },
        other => other,
    }).collect::<Vec<_>>());
}

#[test]
fn a_lost_place_that_is_absent_twice_is_resolved_as_not_placed() {
    let mut rig = Rig::live();
    rig.lost_place("n");
    let first = rig.probe_reads(NO_OPEN, NO_FILLS);
    assert!(events(&first).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + broker_core::judge::ABSENT_RECHECK_MS));
    rig.now += broker_core::judge::ABSENT_RECHECK_MS;
    let second = rig.probe_reads(NO_OPEN, NO_FILLS);
    assert_eq!(events(&second), vec![&EngineEvent::OrderResolved { key: idem("n"), order_no: None, by: OrderResolvedBy::Probe }]);
}

#[test]
fn two_look_alike_orders_leave_the_decision_to_the_user_and_the_user_can_settle_it() {
    let mut rig = Rig::live();
    rig.lost_place("amb");
    let rows = [open_row("0000701", 1, 1, "1"), open_row("0000702", 1, 1, "1")];
    let out = rig.probe_reads(&open_page(&rows), NO_FILLS);
    assert!(events(&out).is_empty());
    assert!(rig.engine.next_wake_ms() > Some(rig.now + 1_000_000));
    let blocked = rig.order("after", place(1));
    assert!(matches!(results(&blocked, &idem("after"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, manual_action_required: true, .. } }));
    let settled = rig.command(Command::ResolveOrder { key: idem("amb"), order_no: Some(order_no("0000702")) });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("amb"), order_no: Some(order_no("0000702")), by: OrderResolvedBy::User }]);
    let next = rig.order("after2", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
}

#[test]
fn resolving_a_key_that_is_not_unresolved_is_refused() {
    let mut rig = Rig::live();
    let out = rig.command(Command::ResolveOrder { key: idem("none"), order_no: None });
    assert_eq!(results(&out, &idem("none")), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn a_fill_notice_wakes_the_probe_early_and_names_the_resolution_by_it() {
    let mut rig = Rig::live();
    rig.lost_place("f");
    let first = rig.probe_reads(NO_OPEN, NO_FILLS);
    assert!(events(&first).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + broker_core::judge::ABSENT_RECHECK_MS));
    let notice = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"50000001","9203":"0000555","913":"체결","915":"+1"}}]}"#;
    rig.send(Input::WsFrame { key: key_id(), text: notice.to_owned() });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now));
    let found = rig.probe_reads(&open_page(&[open_row("0000555", 1, 0, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("f"), order_no: Some(order_no("0000555")), by: OrderResolvedBy::FillNotice }]);
}

#[test]
fn a_probe_waits_for_a_usable_key_and_gives_up_to_manual_after_three_answers_that_cannot_be_read() {
    let mut rig = Rig::live();
    rig.lost_place("bad");
    for round in 0..3 {
        let asked = rig.send(Input::Tick);
        let open_id = calls(&asked)[0].id;
        let garbled = rig.reply(open_id, answer("not json"));
        assert!(calls(&garbled).is_empty(), "{round}");
        rig.now += broker_core::judge::PROBE_RETRY_MS;
    }
    assert!(rig.engine.next_wake_ms() > Some(rig.now + 1_000_000));
    assert!(calls(&rig.send(Input::Tick)).is_empty());
}

#[test]
fn revived_orders_are_unresolved_again_and_their_claimed_numbers_are_not_candidates() {
    let mut rig = Rig::live();
    let revived = rig.command(Command::ReviveOrders { orders: vec![RevivedOrder { key: idem("old"), command: place(1), at_ms: 500 }, RevivedOrder { key: idem("oldcx"), command: cancel("0000123", None), at_ms: 600 }], claimed: vec![order_no("0000777")] });
    assert_eq!(events(&revived), vec![&EngineEvent::OrderUnresolved { key: idem("old") }]);
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert!(events(&found).is_empty());
    let replay = rig.order("old", place(1));
    assert!(matches!(results(&replay, &idem("old"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, manual_action_required: true, .. } }));
}

#[test]
fn an_open_order_answer_with_a_continue_key_is_followed_for_the_probe_too() {
    let mut rig = Rig::live();
    rig.lost_place("pg");
    let asked = rig.send(Input::Tick);
    let next = rig.reply(calls(&asked)[0].id, answer_with_next(&open_page(&[]), "P2"));
    assert_eq!((calls(&next)[0].api_id.as_str(), calls(&next)[0].continue_key.as_deref()), ("ka10075", Some("P2")));
}
