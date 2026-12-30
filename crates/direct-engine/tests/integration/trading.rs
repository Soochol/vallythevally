use contract::order_diagnostic::{OrderDiagnostic, OrderUnknownCause, OrderAnswerStage, OrderBrokerFault};
use contract::Broker;
use contract::SymbolCode;
use contract::audit::OrderResolvedBy;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{AccountBalance, AccountFunds, AccountUpdate, BrokerAccountNo, BrokerAccountRef, FillDay, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderChange, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, UnservedPast};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output, RevivedOrder};

const PING: &str = r#"{"trnm":"PING"}"#;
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
    OrderCommand::Place { target: target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity, funding: contract::gateway::OrderFunding::Cash }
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
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn answer_with_next(body: &str, next: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: Some(next.to_owned()), continues_without_key: false }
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
        rig.connect();
        rig
    }

    fn connect(&mut self) {
        let rig = self;
        let issued = rig.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(account()) } });
        let call = calls(&issued)[0].id;
        rig.reply(call, answer(TOKEN_BODY));
        rig.send(Input::WsOpened { key: key_id() });
        rig.send(Input::WsFrame { key: key_id(), text: LOGIN_OK.to_owned() });
        rig.send(Input::WsFrame { key: key_id(), text: REG_OK.to_owned() });
    }

    fn reopen(&mut self) {
        self.command(Command::RemoveKey { id: key_id() });
        self.connect();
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
        self.command(Command::PlaceOrder { key: idem(tag), command, confirm_high_value: false })
    }

    fn lost_place(&mut self, tag: &str) -> Vec<Output> {
        let sent = self.order(tag, place(1));
        let lost = self.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
        assert!(events(&lost).contains(&&EngineEvent::OrderUnresolved { key: idem(tag) }));
        lost
    }

    fn reply_then_wait(&mut self, id: u64, result: HttpResult) -> Vec<Output> {
        let mut outputs = self.reply(id, result);
        self.now += 1_100;
        outputs.extend(self.send(Input::Tick));
        outputs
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
    let order = OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: wanted }, symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash };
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
    let mut named = Rig::live();
    named.send(Input::WsFrame { key: key_id(), text: PING.to_owned() });
    assert_eq!(named.engine.next_wake_ms(), Some(named.now + direct_engine::feed_health::SILENCE_MS), "무응답 확인 말고는 예약한 일이 없다");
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
fn a_lookup_answer_for_a_key_removed_and_added_again_never_sends_the_change() {
    let mut rig = Rig::live();
    let lookup = rig.order("c", cancel("0000123", None));
    let lookup_id = calls(&lookup)[0].id;
    rig.reopen();
    let late = rig.reply(lookup_id, answer(&open_page(&[open_row("0000123", 5, 3, "2")])));
    assert!(calls(&late).is_empty());
    assert_eq!(results(&late, &idem("c")), vec![refused(GatewayErrorCode::NotConnected)]);
}

#[test]
fn a_rate_reply_for_a_key_removed_and_added_again_is_not_sent_again_but_an_acknowledgement_is_still_recorded() {
    let limited = HttpResult::Answered { status: 429, body: r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10003]"}"#.to_owned(), next_key: None, continues_without_key: false };
    for (reply, wanted) in [(limited, refused(GatewayErrorCode::NotConnected)), (answer(ACK_BODY), accepted("0000999"))] {
        let mut rig = Rig::live();
        let lookup = rig.order("c", cancel("0000123", None));
        let sent = rig.reply(calls(&lookup)[0].id, answer(&open_page(&[open_row("0000123", 5, 3, "2")])));
        let sent_id = calls(&sent)[0].id;
        rig.reopen();
        let late = rig.reply(sent_id, reply);
        assert!(calls(&late).is_empty());
        assert_eq!(results(&late, &idem("c")), vec![wanted]);
        rig.now += 5_000;
        assert!(calls(&rig.send(Input::Tick)).iter().all(|call| call.path != "/api/dostk/ordr"));
    }
}

#[derive(Debug, Clone, Copy)]
enum SessionBreak {
    Relock,
    Disable,
    Block,
    Halt,
}

impl Rig {
    fn break_and_restore(&mut self, how: SessionBreak) {
        let issued = match how {
            SessionBreak::Relock => return self.reopen(),
            SessionBreak::Disable => {
                self.command(Command::SetKeyDisabled { id: key_id(), disabled: true });
                self.command(Command::SetKeyDisabled { id: key_id(), disabled: false })
            }
            SessionBreak::Block => {
                self.command(Command::TokenRejected { id: key_id() });
                self.command(Command::RetryKey { id: key_id() })
            }
            SessionBreak::Halt => {
                self.command(Command::IpRejected { id: key_id() });
                self.command(Command::Reconnect)
            }
        };
        self.reply(calls(&issued)[0].id, answer(TOKEN_BODY));
        self.send(Input::WsOpened { key: key_id() });
        self.send(Input::WsFrame { key: key_id(), text: LOGIN_OK.to_owned() });
        self.send(Input::WsFrame { key: key_id(), text: REG_OK.to_owned() });
    }
}

#[test]
fn an_auth_refusal_of_a_request_from_an_earlier_session_leaves_the_restored_key_alone() {
    let bad_token = r#"{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#;
    let bad_ip = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;
    for how in [SessionBreak::Relock, SessionBreak::Disable, SessionBreak::Block, SessionBreak::Halt] {
        for (body, code) in [(bad_token, GatewayErrorCode::TokenInvalid), (bad_ip, GatewayErrorCode::AuthBlocked)] {
            for change_already_sent in [false, true] {
                let case = format!("{how:?} {code:?} sent={change_already_sent}");
                let mut rig = Rig::live();
                let lookup = rig.order("c", cancel("0000123", None));
                let mut stale = calls(&lookup)[0].id;
                if change_already_sent {
                    let sent = rig.reply(stale, answer(&open_page(&[open_row("0000123", 5, 3, "2")])));
                    stale = calls(&sent)[0].id;
                }
                rig.break_and_restore(how);
                let late = rig.reply(stale, answer(body));
                assert!(!late.iter().any(|output| matches!(output, Output::WsClose { .. })), "{case}: {late:?}");
                assert!(!events(&late).iter().any(|event| matches!(event, EngineEvent::Key { .. } | EngineEvent::Session { .. })), "{case}: {late:?}");
                assert_eq!(results(&late, &idem("c")), vec![refused(code)], "{case}");
                let placed = rig.order("p", place(1));
                assert_eq!(calls(&placed).len(), 1, "{case}: {placed:?}");
                let done = rig.reply(calls(&placed)[0].id, answer(ACK_BODY));
                assert_eq!(results(&done, &idem("p")), vec![accepted("0000999")], "{case}");
            }
        }
    }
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
    let after_hours = rig.order("ah", amend("0000123", OrderPrice::AfterHoursClose { session: contract::gateway::AfterHoursSession::Post }, 1));
    assert_eq!(results(&after_hours, &idem("ah")), vec![refused(GatewayErrorCode::Unsupported)]);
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

fn diagnosed(outputs: &[Output]) -> Vec<OrderDiagnostic> {
    events(outputs).into_iter().filter_map(|event| if let EngineEvent::OrderDiagnostic { diagnostic, .. } = event { Some(*diagnostic) } else { None }).collect()
}

#[test]
fn every_unknown_place_reply_records_why_it_could_not_be_read() {
    let cases = [
        (HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: false }, OrderUnknownCause::NoResponse { stage: OrderAnswerStage::AwaitResponse, timed_out: false, resends: 0 }),
        (HttpResult::Failed { stage: FailStage::ReadBody, timed_out: true }, OrderUnknownCause::NoResponse { stage: OrderAnswerStage::ReadBody, timed_out: true, resends: 0 }),
        (answer(r#"{"return_code":0,"return_msg":"ok"}"#), OrderUnknownCause::UnreadableAck { status: 200, resends: 0 }),
        (HttpResult::Answered { status: 503, body: String::new(), next_key: None, continues_without_key: false }, OrderUnknownCause::BrokerFault { fault: OrderBrokerFault::UpstreamDown, status: 503, resends: 0 }),
    ];
    for (reply, cause) in cases {
        let mut rig = Rig::live();
        let sent = rig.order("why", place(1));
        rig.now += 4_100;
        let lost = rig.reply(calls(&sent)[0].id, reply);
        assert_eq!(diagnosed(&lost), vec![OrderDiagnostic { cause, elapsed_ms: 4_100 }]);
        assert!(events(&lost).contains(&&EngineEvent::OrderUnresolved { key: idem("why") }));
    }
}

#[test]
fn an_accepted_place_records_no_diagnostic() {
    let mut rig = Rig::live();
    let sent = rig.order("fine", place(1));
    let done = rig.reply(calls(&sent)[0].id, answer(r#"{"return_code":0,"return_msg":"ok","ord_no":"0000009"}"#));
    assert_eq!(results(&done, &idem("fine")), vec![accepted("0000009")]);
    assert!(diagnosed(&done).is_empty());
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
    assert_eq!(events(&out), vec![&EngineEvent::OrderDiagnostic { key: idem("amb"), diagnostic: OrderDiagnostic { cause: OrderUnknownCause::ManyCandidates, elapsed_ms: 0 } }, &EngineEvent::OrderManual { key: idem("amb") }]);
    rig.send(Input::WsFrame { key: key_id(), text: PING.to_owned() });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + direct_engine::feed_health::SILENCE_MS), "무응답 확인 말고는 예약한 일이 없다");
    let blocked = rig.order("after", place(1));
    assert!(matches!(results(&blocked, &idem("after"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, manual_action_required: true, .. } }));
    let settled = rig.command(Command::ResolveOrder { key: idem("amb"), order_no: Some(order_no("0000702")) });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("amb"), order_no: Some(order_no("0000702")), by: OrderResolvedBy::User }]);
    assert!(events(&rig.send(Input::Tick)).is_empty());
    let next = rig.order("after2", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
}

#[test]
fn a_lost_place_never_takes_the_number_of_a_look_alike_order_still_on_its_way() {
    let mut rig = Rig::live();
    let first = rig.order("a", place(1));
    let second = rig.order("b", place(1));
    rig.reply(calls(&first)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    let early = rig.probe_reads(&open_page(&[open_row("0000702", 1, 1, "1")]), NO_FILLS);
    assert!(events(&early).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + broker_core::judge::PROBE_RETRY_MS));

    let done = rig.reply(calls(&second)[0].id, answer(r#"{"return_code":0,"return_msg":"ok","ord_no":"0000702"}"#));
    assert_eq!(results(&done, &idem("b")), vec![accepted("0000702")]);
    rig.now += broker_core::judge::PROBE_RETRY_MS;
    let absent = rig.probe_reads(&open_page(&[open_row("0000702", 1, 1, "1")]), NO_FILLS);
    assert!(events(&absent).is_empty());
    rig.now += broker_core::judge::ABSENT_RECHECK_MS;
    let settled = rig.probe_reads(&open_page(&[open_row("0000702", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("a"), order_no: None, by: OrderResolvedBy::Probe }]);
}

#[test]
fn a_different_order_on_its_way_does_not_delay_the_lookup_of_a_lost_place() {
    let mut rig = Rig::live();
    let first = rig.order("a", place(1));
    rig.order("b", place(2));
    rig.reply(calls(&first)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("a"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }]);
}

#[test]
fn resolving_a_key_outside_the_engine_reports_outside_engine_and_leaves_the_ledger_untouched() {
    let mut rig = Rig::live();
    let out = rig.command(Command::ResolveOrder { key: idem("none"), order_no: None });
    assert_eq!(events(&out), vec![&EngineEvent::OrderOutsideEngine { key: idem("none") }]);
    assert_eq!(serde_json::to_string(events(&out)[0]).unwrap(), format!(r#"{{"type":"order_outside_engine","key":"{}"}}"#, idem("none").as_str()));
    let placed = rig.order("none", place(1));
    assert_eq!(calls(&placed).len(), 1);
}

#[test]
fn a_cancel_with_an_unknown_reply_settles_once_refreshes_account_and_never_fences_place() {
    let mut rig = Rig::live();
    let lookup = rig.order("cx-lost", cancel("0000123", None));
    let sent = rig.reply(calls(&lookup)[0].id, answer(&open_page(&[open_row("0000123", 5, 3, "1")])));
    assert_eq!(calls(&sent)[0].api_id, "kt10003");
    let lost = rig.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::ReadBody, timed_out: true });
    assert_eq!(results(&lost, &idem("cx-lost")), vec![refused(GatewayErrorCode::Unknown)]);
    assert!(!events(&lost).iter().any(|event| matches!(event, EngineEvent::OrderUnresolved { .. })));
    assert!(events(&lost).contains(&&EngineEvent::Account { target: target(), update: AccountUpdate::OrderChanged { order_no: Some(order_no("0000123")), filled_quantity: None, order: None } }));
    assert!(calls(&rig.send(Input::Tick)).is_empty());
    let next = rig.order("after-cx", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
}

#[test]
fn an_amend_with_an_unknown_reply_settles_once_refreshes_account_and_never_fences_place() {
    let mut rig = Rig::live();
    let lookup = rig.order("am-lost", amend("0000123", OrderPrice::Limit { price: 70_500 }, 2));
    let sent = rig.reply(calls(&lookup)[0].id, answer(&open_page(&[open_row("0000123", 5, 5, "1")])));
    assert_eq!(calls(&sent)[0].api_id, "kt10002");
    let lost = rig.reply(calls(&sent)[0].id, answer("not json"));
    assert_eq!(results(&lost, &idem("am-lost")), vec![refused(GatewayErrorCode::Unknown)]);
    assert!(!events(&lost).iter().any(|event| matches!(event, EngineEvent::OrderUnresolved { .. })));
    assert!(events(&lost).contains(&&EngineEvent::Account { target: target(), update: AccountUpdate::OrderChanged { order_no: Some(order_no("0000123")), filled_quantity: None, order: None } }));
    let next = rig.order("after-am", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
}

#[test]
fn a_fill_notice_wakes_the_probe_early_and_names_the_resolution_by_it() {
    let mut rig = Rig::live();
    rig.lost_place("f");
    let first = rig.probe_reads(NO_OPEN, NO_FILLS);
    assert!(events(&first).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + broker_core::judge::ABSENT_RECHECK_MS));
    let notice = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"50000001","9203":"0000555","913":"체결","915":"+1"}}]}"#;
    rig.now += 1_100;
    rig.send(Input::WsFrame { key: key_id(), text: notice.to_owned() });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now));
    let found = rig.probe_reads(&open_page(&[open_row("0000555", 1, 0, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("f"), order_no: Some(order_no("0000555")), by: OrderResolvedBy::FillNotice }]);
}

#[test]
fn a_fill_notice_during_a_probe_in_flight_does_not_start_a_second_probe() {
    let mut rig = Rig::live();
    rig.lost_place("g");
    let asked = rig.send(Input::Tick);
    assert_eq!(calls(&asked)[0].api_id, "ka10075");
    let open_id = calls(&asked)[0].id;
    let notice = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"50000001","9203":"0000555","913":"체결","915":"+1"}}]}"#;
    rig.send(Input::WsFrame { key: key_id(), text: notice.to_owned() });
    assert!(calls(&rig.send(Input::Tick)).is_empty());
    let fills_asked = rig.reply(open_id, answer(NO_OPEN));
    let fills_id = calls(&fills_asked)[0].id;
    let absent_once = rig.reply(fills_id, answer(NO_FILLS));
    assert!(events(&absent_once).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + broker_core::judge::ABSENT_RECHECK_MS));
}

#[test]
fn a_probe_waits_for_a_usable_key_and_gives_up_to_manual_after_three_answers_that_cannot_be_read() {
    let mut rig = Rig::live();
    rig.lost_place("bad");
    let mut manual = Vec::new();
    for round in 0..3 {
        let asked = rig.send(Input::Tick);
        let open_id = calls(&asked)[0].id;
        let garbled = rig.reply(open_id, answer("not json"));
        assert!(calls(&garbled).is_empty(), "{round}");
        manual.extend(events(&garbled).into_iter().cloned());
        rig.now += broker_core::judge::PROBE_RETRY_MS;
    }
    assert_eq!(manual, vec![EngineEvent::OrderDiagnostic { key: idem("bad"), diagnostic: OrderDiagnostic { cause: OrderUnknownCause::LookupFailed { code: GatewayErrorCode::BrokerUnavailable, failures: 3 }, elapsed_ms: 6_000 } }, EngineEvent::OrderManual { key: idem("bad") }]);
    rig.send(Input::WsFrame { key: key_id(), text: PING.to_owned() });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + direct_engine::feed_health::SILENCE_MS), "무응답 확인 말고는 예약한 일이 없다");
    let after = rig.send(Input::Tick);
    assert!(calls(&after).is_empty() && events(&after).is_empty());
    let settled = rig.command(Command::ResolveOrder { key: idem("bad"), order_no: None });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("bad"), order_no: None, by: OrderResolvedBy::User }]);
}

#[test]
fn an_order_from_an_earlier_day_goes_to_manual_once_without_asking_the_broker() {
    let mut rig = Rig::live();
    rig.lost_place("old-day");
    rig.now += 86_400_000;
    let next_day = rig.send(Input::Tick);
    assert_eq!(events(&next_day).into_iter().filter(|event| matches!(event, EngineEvent::OrderManual { .. })).collect::<Vec<_>>(), vec![&EngineEvent::OrderManual { key: idem("old-day") }]);
    assert!(calls(&next_day).iter().all(|call| call.api_id != "ka10075"));
    let again = rig.send(Input::Tick);
    assert!(events(&again).iter().all(|event| !matches!(event, EngineEvent::OrderManual { .. })));
    let settled = rig.command(Command::ResolveOrder { key: idem("old-day"), order_no: Some(order_no("0000900")) });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("old-day"), order_no: Some(order_no("0000900")), by: OrderResolvedBy::User }]);
}

#[test]
fn a_revived_order_from_an_earlier_day_is_manual_at_once() {
    let mut rig = Rig::live();
    rig.now += 15 * 3_600_000;
    let revived = rig.command(Command::ReviveOrders { orders: vec![RevivedOrder { key: idem("stale"), command: place(1), at_ms: 500, send_started: true, confirm_high_value: false }], claimed: Vec::new() });
    assert_eq!(events(&revived), vec![&EngineEvent::OrderUnresolved { key: idem("stale") }, &EngineEvent::OrderManual { key: idem("stale") }]);
    let tick = rig.send(Input::Tick);
    assert!(events(&tick).iter().all(|event| !matches!(event, EngineEvent::OrderManual { .. })));
}

#[test]
fn revived_orders_are_unresolved_again_and_their_claimed_numbers_are_not_candidates() {
    let mut rig = Rig::live();
    let revived = rig.command(Command::ReviveOrders { orders: vec![RevivedOrder { key: idem("old"), command: place(1), at_ms: 500, send_started: true, confirm_high_value: false }, RevivedOrder { key: idem("oldcx"), command: cancel("0000123", None), at_ms: 600, send_started: true, confirm_high_value: false }], claimed: vec![order_no("0000777")] });
    assert_eq!(events(&revived), vec![&EngineEvent::OrderUnresolved { key: idem("old") }]);
    assert_eq!(rig.engine.ignored_non_place_revivals(), 1);
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert!(events(&found).is_empty());
    let replay = rig.order("old", place(1));
    assert!(matches!(results(&replay, &idem("old"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, manual_action_required: true, .. } }));
    let cancel_after_ignored = rig.order("oldcx", cancel("0000123", None));
    assert_eq!(calls(&cancel_after_ignored)[0].api_id, "ka10075");
}

fn synced(entries: &[(&str, OrderCommand)]) -> Command {
    Command::SyncOrders { orders: entries.iter().map(|(tag, command)| RevivedOrder { key: idem(tag), command: command.clone(), at_ms: 900, send_started: true, confirm_high_value: false }).collect(), claimed: Vec::new(), announce: false }
}

fn announced(entries: &[(&str, OrderCommand)]) -> Command {
    Command::SyncOrders { orders: entries.iter().map(|(tag, command)| RevivedOrder { key: idem(tag), command: command.clone(), at_ms: 900, send_started: true, confirm_high_value: false }).collect(), claimed: Vec::new(), announce: true }
}

fn unmarked(entries: &[(&str, OrderCommand)], announce: bool) -> Command {
    Command::SyncOrders { orders: entries.iter().map(|(tag, command)| RevivedOrder { key: idem(tag), command: command.clone(), at_ms: 900, send_started: false, confirm_high_value: false }).collect(), claimed: Vec::new(), announce }
}

fn unknown_pending(outputs: &[Output], key: &IdempotencyKey) -> bool {
    matches!(results(outputs, key).first(), Some(GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, .. } }))
}

#[test]
fn an_unmarked_order_that_expired_leaves_no_mark_that_would_restart_its_probe_on_every_sync() {
    let mut rig = Rig::live();
    rig.command(unmarked(&[("aged", place(1))], false));
    rig.now += 86_400_000 + 1_000;
    rig.send(Input::Tick);
    let marked = || Command::SyncOrders { orders: vec![RevivedOrder { key: idem("aged"), command: place(1), at_ms: 86_401_000, send_started: true, confirm_high_value: false }], claimed: Vec::new(), announce: false };
    let held_again = rig.command(marked());
    assert_eq!(events(&held_again), vec![&EngineEvent::OrderUnresolved { key: idem("aged") }]);
    let same_again = rig.command(marked());
    assert!(events(&same_again).is_empty());
}

#[test]
fn a_synced_open_place_the_engine_never_saw_is_held_once_and_probed() {
    let mut rig = Rig::live();
    let first = rig.command(synced(&[("srv", place(1)), ("srvcx", cancel("0000123", None))]));
    assert_eq!(events(&first), vec![&EngineEvent::OrderUnresolved { key: idem("srv") }]);
    let again = rig.command(synced(&[("srv", place(1))]));
    assert!(events(&again).is_empty(), "같은 스냅샷을 다시 맞춰도 줄을 다시 내지 않는다");
    assert!(unknown_pending(&rig.order("next", place(1)), &idem("next")));
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("srv"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }]);
}

#[test]
fn a_held_order_the_server_closed_is_released_by_the_next_sync_and_its_late_probe_answer_is_ignored() {
    let mut rig = Rig::live();
    rig.lost_place("lost");
    let asked = rig.send(Input::Tick);
    let probe = calls(&asked)[0].id;
    let released = rig.command(synced(&[]));
    assert!(events(&released).is_empty());
    let next = rig.order("next", place(1));
    assert_eq!(calls(&next)[0].api_id, "kt10000", "서버가 닫은 주문은 엔진 울타리에도 남지 않는다");
    let late = rig.reply(probe, answer(&open_page(&[open_row("0000777", 1, 1, "1")])));
    assert!(calls(&late).is_empty() && events(&late).iter().all(|event| !matches!(event, EngineEvent::OrderResolved { .. })));
}

#[test]
fn a_manual_order_the_server_closed_is_released_too() {
    let mut rig = Rig::live();
    rig.now += 15 * 3_600_000;
    rig.command(synced(&[("stale", place(1))]));
    assert!(unknown_pending(&rig.order("blocked", place(1)), &idem("blocked")));
    rig.command(synced(&[]));
    assert_eq!(calls(&rig.order("free", place(1)))[0].api_id, "kt10000");
}

#[test]
fn a_sync_leaves_an_order_in_flight_alone_whether_or_not_the_snapshot_lists_it() {
    let mut rig = Rig::live();
    let sent = rig.order("fly", place(1));
    let call = calls(&sent)[0].id;
    let listed = rig.command(synced(&[("fly", place(1))]));
    let unlisted = rig.command(synced(&[]));
    assert!(events(&listed).is_empty() && events(&unlisted).is_empty());
    let answered = rig.reply(call, answer(ACK_BODY));
    assert_eq!(results(&answered, &idem("fly")), vec![accepted("0000999")]);
}

#[test]
fn a_sync_does_not_hold_an_order_this_engine_already_settled_while_its_report_is_pending() {
    let mut rig = Rig::live();
    let sent = rig.order("done", place(1));
    rig.reply(calls(&sent)[0].id, answer(ACK_BODY));
    let synced_out = rig.command(synced(&[("done", place(1))]));
    assert!(events(&synced_out).is_empty());
    assert_eq!(calls(&rig.order("after", place(1)))[0].api_id, "kt10000");
}

#[test]
fn a_synced_key_is_held_even_when_the_snapshot_arrives_before_a_fresh_place_with_that_key() {
    let mut rig = Rig::live();
    rig.command(synced(&[("same", place(1))]));
    let replay = rig.order("same", place(1));
    assert!(calls(&replay).is_empty(), "워커는 보내려는 키를 동기화 목록에서 빼야 한다. 넣으면 엔진은 보내지 않는다(안전한 쪽)");
}

#[test]
fn a_sync_that_asks_for_it_tells_the_phase_of_every_held_order_again_so_a_reopened_desk_shows_the_manual_button() {
    let mut rig = Rig::live();
    rig.lost_place("fresh");
    rig.now += 15 * 3_600_000;
    rig.command(synced(&[("stale", place(1)), ("fresh", place(1))]));
    let quiet = rig.command(synced(&[("stale", place(1)), ("fresh", place(1))]));
    assert!(events(&quiet).is_empty());
    let told = rig.command(announced(&[("stale", place(1)), ("fresh", place(1))]));
    assert_eq!(events(&told), vec![&EngineEvent::OrderManual { key: idem("stale") }, &EngineEvent::OrderUnresolved { key: idem("fresh") }]);
}

#[test]
fn a_held_order_left_out_of_one_sync_is_held_and_probed_again_when_the_next_sync_lists_it() {
    let mut rig = Rig::live();
    rig.lost_place("gap");
    rig.command(synced(&[]));
    let back = rig.command(synced(&[("gap", place(1))]));
    assert_eq!(events(&back), vec![&EngineEvent::OrderUnresolved { key: idem("gap") }]);
    assert!(unknown_pending(&rig.order("next", place(2)), &idem("next")), "다시 들어온 미해결 주문은 엔진 울타리에도 다시 선다");
    let asked = rig.send(Input::Tick);
    assert_eq!(calls(&asked).iter().map(|call| call.api_id.as_str()).collect::<Vec<_>>(), vec!["ka10075"]);
}

#[test]
fn an_order_refused_before_it_left_the_engine_is_never_revived_by_a_sync_so_no_order_number_can_attach_to_it() {
    let mut rig = Rig::live();
    let sent = rig.order("never", place(1));
    let refused_now = rig.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(results(&refused_now, &idem("never")), vec![refused(GatewayErrorCode::BrokerUnavailable)]);
    let synced_out = rig.command(synced(&[("never", place(1))]));
    assert!(events(&synced_out).is_empty(), "보내지 않은 주문은 되살려 조회하지 않는다");
    let next = rig.order("after", place(2));
    assert_eq!(calls(&next)[0].api_id, "kt10000");
    let retry = rig.order("never", place(1));
    assert_eq!(calls(&retry)[0].api_id, "kt10000", "같은 키로 다시 보내는 길은 그대로다");
}

#[test]
fn a_synced_order_older_than_the_unresolved_window_is_neither_held_nor_probed() {
    let mut rig = Rig::live();
    rig.now = 900 + contract::audit::UNRESOLVED_ORDER_WINDOW_MS + 1;
    let out = rig.command(synced(&[("expired", place(1))]));
    assert!(events(&out).is_empty());
    assert_eq!(calls(&rig.order("free", place(1)))[0].api_id, "kt10000");
}

#[test]
fn an_open_order_answer_with_a_continue_key_is_followed_for_the_probe_too() {
    let mut rig = Rig::live();
    rig.lost_place("pg");
    let asked = rig.send(Input::Tick);
    let next = rig.reply(calls(&asked)[0].id, answer_with_next(&open_page(&[]), "P2"));
    assert_eq!((calls(&next)[0].api_id.as_str(), calls(&next)[0].continue_key.as_deref()), ("ka10075", Some("P2")));
}

fn query_result(outputs: &[Output], request: u64) -> Vec<GatewayOutcome> {
    events(outputs).into_iter().filter_map(|event| match event {
        EngineEvent::AccountQueryResult { request: got, outcome, .. } if *got == request => Some(outcome.clone()),
        _ => None,
    }).collect()
}

#[test]
fn a_balance_query_reads_every_page_from_the_owning_key_and_answers_the_request() {
    let mut rig = Rig::live();
    let asked = rig.command(Command::QueryAccount { request: 7, target: target(), query: AccountQuery::Balance });
    let first = calls(&asked);
    assert_eq!((first.len(), first[0].api_id.as_str(), first[0].path.as_str()), (1, "kt00018", "/api/dostk/acnt"));
    assert_eq!(first[0].body.expose(), r#"{"qry_tp":"2","dmst_stex_tp":"KRX"}"#);
    let second = rig.reply(first[0].id, answer_with_next(r#"{"tot_pur_amt":"1000000","tot_evlt_amt":"1200000","tot_evlt_pl":"200000","prsm_dpst_aset_amt":"000000001413000","acnt_evlt_remn_indv_tot":[],"return_code":0,"return_msg":"정상"}"#, "NEXT-1"));
    assert_eq!(calls(&second)[0].continue_key.as_deref(), Some("NEXT-1"));
    assert!(query_result(&second, 7).is_empty());
    let done = rig.reply(calls(&second)[0].id, answer(r#"{"acnt_evlt_remn_indv_tot":[],"return_code":0,"return_msg":"정상"}"#));
    assert_eq!(query_result(&done, 7), vec![GatewayOutcome::Ok { reply: GatewayReply::Balance { balance: AccountBalance { purchase_won: 1_000_000, evaluation_won: 1_200_000, profit_won: 200_000, asset_won: Some(1_413_000) } } }]);
}

#[test]
fn a_holdings_query_returns_the_rows_and_an_unreadable_page_is_unknown() {
    let mut rig = Rig::live();
    let asked = rig.command(Command::QueryAccount { request: 1, target: target(), query: AccountQuery::Holdings });
    let row = r#"{"stk_cd":"A005930","stk_nm":"x","evltv_prft":"-000000000005000","prft_rt":"-1.00","pur_pric":"000000000070000","rmnd_qty":"000000000000010","trde_able_qty":"000000000000010","cur_prc":"-000000000069500","crd_tp":"00"}"#;
    let done = rig.reply(calls(&asked)[0].id, answer(&format!(r#"{{"acnt_evlt_remn_indv_tot":[{row}],"return_code":0,"return_msg":"정상"}}"#)));
    match &query_result(&done, 1)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::Holdings { items } }] => assert_eq!((items.len(), items[0].symbol.as_str().to_owned()), (1, "005930".to_owned())),
        other => panic!("보유 응답이 아님: {other:?}"),
    }
    let bad = rig.command(Command::QueryAccount { request: 2, target: target(), query: AccountQuery::Holdings });
    let unreadable = rig.reply(calls(&bad)[0].id, answer(r#"{"acnt_evlt_remn_indv_tot":[{"stk_cd":"A005930","rmnd_qty":"x"}],"return_code":0,"return_msg":"정상"}"#));
    assert_eq!(query_result(&unreadable, 2), vec![refused(GatewayErrorCode::Unknown)]);
}

#[test]
fn a_buying_power_query_sends_the_symbol_and_price_and_reads_the_first_page_only() {
    let mut rig = Rig::live();
    let asked = rig.command(Command::QueryAccount { request: 3, target: target(), query: AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 } });
    let call = calls(&asked)[0];
    assert_eq!((call.api_id.as_str(), call.body.expose()), ("kt00011", r#"{"stk_cd":"005930","uv":"70000"}"#));
    let done = rig.reply(call.id, answer(r#"{"aplc_rt":"100.00","min_ord_alow_amt":"213000","min_ord_alowq":"3","entr":"213000","uncla":"0","return_code":0,"return_msg":"정상"}"#));
    match &query_result(&done, 3)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::BuyingPower { power } }] => assert_eq!((power.cash_won, power.cash_quantity, power.deposit_won), (213_000, 3, Some(213_000))),
        other => panic!("주문 가능 응답이 아님: {other:?}"),
    }
}

#[test]
fn a_funds_query_reads_settlement_deposits_with_their_sign_and_leaves_unreadable_extras_empty() {
    let mut rig = Rig::live();
    let asked = rig.command(Command::QueryAccount { request: 8, target: target(), query: AccountQuery::Funds });
    let call = calls(&asked)[0];
    assert_eq!((call.api_id.as_str(), call.path.as_str(), call.body.expose()), ("kt00001", "/api/dostk/acnt", r#"{"qry_tp":"3"}"#));
    let done = rig.reply(call.id, answer(r#"{"entr":"000000003000000","d1_entra":"000000003000000","d2_entra":"-00000001240000","pymn_alow_amt":"000000000000000","loan_sum":"000000010000000","crd_grnt_rt":"168.42","return_code":0,"return_msg":"정상"}"#));
    let funds = AccountFunds { deposit_won: 3_000_000, next_day_deposit_won: 3_000_000, settled_deposit_won: -1_240_000, withdrawable_won: Some(0), loan_won: Some(10_000_000), collateral_rate_centi: Some(16_842) };
    assert_eq!(query_result(&done, 8), vec![GatewayOutcome::Ok { reply: GatewayReply::Funds { funds } }]);

    let bare = rig.command(Command::QueryAccount { request: 9, target: target(), query: AccountQuery::Funds });
    let bare_done = rig.reply(calls(&bare)[0].id, answer(r#"{"entr":"10","d1_entra":"20","d2_entra":"30","return_code":0,"return_msg":"정상"}"#));
    let bare_funds = AccountFunds { deposit_won: 10, next_day_deposit_won: 20, settled_deposit_won: 30, withdrawable_won: None, loan_won: None, collateral_rate_centi: None };
    assert_eq!(query_result(&bare_done, 9), vec![GatewayOutcome::Ok { reply: GatewayReply::Funds { funds: bare_funds } }]);

    let missing = rig.command(Command::QueryAccount { request: 10, target: target(), query: AccountQuery::Funds });
    let missing_done = rig.reply(calls(&missing)[0].id, answer(r#"{"entr":"10","d1_entra":"20","return_code":0,"return_msg":"정상"}"#));
    assert_eq!(query_result(&missing_done, 10), vec![refused(GatewayErrorCode::Unknown)]);
}

#[test]
fn open_order_and_fill_queries_use_their_own_endpoints() {
    let mut rig = Rig::live();
    let open = rig.command(Command::QueryAccount { request: 4, target: target(), query: AccountQuery::OpenOrders });
    assert_eq!(calls(&open)[0].api_id, "ka10075");
    let done = rig.reply(calls(&open)[0].id, answer(&open_page(&[open_row("0000123", 5, 2, "1")])));
    match &query_result(&done, 4)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items } }] => assert_eq!((items[0].order_no.as_str().to_owned(), items[0].remaining_quantity), ("0000123".to_owned(), 2)),
        other => panic!("미체결 응답이 아님: {other:?}"),
    }
    let fills = rig.command(Command::QueryAccount { request: 5, target: target(), query: AccountQuery::Fills });
    assert_eq!(calls(&fills)[0].api_id, "kt00007");
    let done = rig.reply(calls(&fills)[0].id, answer(NO_FILLS));
    assert_eq!(query_result(&done, 5), vec![GatewayOutcome::Ok { reply: GatewayReply::Fills { items: vec![] } }]);
}

#[test]
fn a_single_bad_gateway_page_is_asked_again_after_a_short_pause_and_only_a_second_one_fails_the_query() {
    let page = || HttpResult::Answered { status: 502, body: "<html><body>502 Bad Gateway</body></html>".to_owned(), next_key: None, continues_without_key: false };
    let mut rig = Rig::live();
    let asked = rig.command(Command::QueryAccount { request: 1, target: target(), query: AccountQuery::OpenOrders });
    let first = rig.reply(calls(&asked)[0].id, page());
    assert!(calls(&first).is_empty() && query_result(&first, 1).is_empty());
    let other = rig.command(Command::QueryAccount { request: 2, target: target(), query: AccountQuery::Fills });
    assert_eq!(calls(&other).len(), 1);
    rig.now += 499;
    assert!(calls(&rig.send(Input::Tick)).is_empty());
    rig.now += 1;
    let again = rig.send(Input::Tick);
    assert_eq!((calls(&again).len(), calls(&again)[0].api_id.as_str()), (1, "ka10075"));
    let done = rig.reply(calls(&again)[0].id, answer(NO_OPEN));
    assert_eq!(query_result(&done, 1), vec![GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items: vec![] } }]);

    let asked = rig.command(Command::QueryAccount { request: 3, target: target(), query: AccountQuery::OpenOrders });
    rig.reply(calls(&asked)[0].id, page());
    rig.now += 500;
    let again = rig.send(Input::Tick);
    let failed = rig.reply(calls(&again)[0].id, page());
    assert!(calls(&failed).is_empty());
    assert_eq!(query_result(&failed, 3), vec![refused(GatewayErrorCode::BrokerUnavailable)]);
}

#[test]
fn a_query_for_another_account_or_a_key_without_a_token_is_refused_without_a_call() {
    let mut rig = Rig::live();
    let other = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("60000001").unwrap() };
    let unknown = rig.command(Command::QueryAccount { request: 1, target: other, query: AccountQuery::Balance });
    assert!(calls(&unknown).is_empty());
    assert_eq!(query_result(&unknown, 1), vec![refused(GatewayErrorCode::UnknownBrokerAccount)]);
    let mut cold = Rig { engine: Engine::new(0), now: 1_000 };
    cold.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(account()) } });
    let early = cold.command(Command::QueryAccount { request: 2, target: target(), query: AccountQuery::Balance });
    assert_eq!(query_result(&early, 2), vec![refused(GatewayErrorCode::NotConnected)]);
}

#[test]
fn a_place_call_carries_its_key_for_the_send_start_mark_and_a_cancel_call_does_not() {
    let mut rig = Rig::live();
    let sent = rig.order("mark", place(1));
    assert_eq!(calls(&sent)[0].order_key, Some(idem("mark")));
    rig.reply(calls(&sent)[0].id, answer(ACK_BODY));
    let lookup = rig.order("cx", cancel("0000999", None));
    assert_eq!(calls(&lookup)[0].order_key, None);
    let cancel_sent = rig.reply(calls(&lookup)[0].id, answer(&open_page(&[open_row("0000999", 1, 1, "1")])));
    assert!(!calls(&cancel_sent).is_empty());
    assert!(calls(&cancel_sent).iter().all(|call| call.order_key.is_none()));
}

#[test]
fn a_synced_place_never_marked_as_sent_is_held_for_the_user_and_never_matched_to_a_look_alike_order() {
    let mut rig = Rig::live();
    let held = rig.command(unmarked(&[("ghost", place(1))], false));
    assert_eq!(events(&held), vec![&EngineEvent::OrderManual { key: idem("ghost") }]);
    let next = rig.order("next", place(1));
    assert!(matches!(results(&next, &idem("next"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, manual_action_required: true, .. } }));
    assert!(calls(&rig.send(Input::Tick)).is_empty(), "표시 없는 행은 증권사 주문을 조회하지 않는다");
    assert!(events(&rig.command(unmarked(&[("ghost", place(1))], false))).is_empty());
    assert_eq!(events(&rig.command(unmarked(&[("ghost", place(1))], true))), vec![&EngineEvent::OrderManual { key: idem("ghost") }]);
    let settled = rig.command(Command::ResolveOrder { key: idem("ghost"), order_no: None });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("ghost"), order_no: None, by: OrderResolvedBy::User }]);
}

#[test]
fn an_unmarked_row_that_comes_back_marked_is_probed_as_usual() {
    let mut rig = Rig::live();
    rig.command(unmarked(&[("late", place(1))], false));
    let marked = rig.command(synced(&[("late", place(1))]));
    assert_eq!(events(&marked), vec![&EngineEvent::OrderUnresolved { key: idem("late") }]);
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("late"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }]);
}

#[test]
fn a_marked_sync_does_not_wake_an_order_the_engine_already_handed_to_the_user() {
    let mut rig = Rig::live();
    rig.now += 15 * 3_600_000;
    let stale = rig.command(synced(&[("day", place(1))]));
    assert!(events(&stale).contains(&&EngineEvent::OrderManual { key: idem("day") }));
    assert!(events(&rig.command(synced(&[("day", place(1))]))).is_empty());
    assert!(calls(&rig.send(Input::Tick)).is_empty());
}

#[test]
fn an_order_the_engine_refused_before_sending_is_never_revived_even_when_a_later_sync_lists_it_as_marked() {
    let mut rig = Rig::live();
    let elsewhere = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("60000001").unwrap() };
    let stranger = OrderCommand::Place { target: elsewhere, symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash };
    assert_eq!(results(&rig.order("stranger", stranger.clone()), &idem("stranger")), vec![refused(GatewayErrorCode::UnknownBrokerAccount)]);
    assert_eq!(results(&rig.order("zero", place(0)), &idem("zero")), vec![refused(GatewayErrorCode::BusinessRejected)]);
    let synced_out = rig.command(synced(&[("stranger", stranger), ("zero", place(0))]));
    assert!(events(&synced_out).is_empty(), "엔진이 보내기 전에 거절한 주문은 되살려 조회하지 않는다");
    assert!(calls(&rig.send(Input::Tick)).is_empty());
}

#[test]
fn an_order_fenced_by_the_engine_is_never_revived_but_a_conflicting_key_keeps_the_sent_order_probed() {
    let mut rig = Rig::live();
    rig.lost_place("first");
    assert!(unknown_pending(&rig.order("second", place(2)), &idem("second")));
    assert_eq!(results(&rig.order("first", place(3)), &idem("first")), vec![refused(GatewayErrorCode::IdempotencyConflict)]);
    let synced_out = rig.command(synced(&[("first", place(1)), ("second", place(2))]));
    assert!(events(&synced_out).is_empty(), "울타리로 막은 주문은 되살리지 않고, 보낸 주문의 보류는 그대로다");
    let found = rig.probe_reads(&open_page(&[open_row("0000777", 1, 1, "1")]), NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("first"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }]);
}

const HISTORY_NOW_MS: i64 = 1_794_963_600_000;

fn history_rig() -> Rig {
    let mut rig = Rig { engine: Engine::new(0), now: HISTORY_NOW_MS };
    rig.connect();
    rig
}

fn fills_on(request: u64, from: &str, to: &str) -> Command {
    Command::QueryAccount { request, target: target(), query: AccountQuery::FillsRange { from: from.to_owned(), to: to.to_owned() } }
}

fn history_ok(days: Vec<FillDay>, refused_day: Option<&str>) -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::FillsRange { days, unserved: refused_day.map(|day| UnservedPast::RefusedDay { day: day.to_owned() }) } }
}

fn business(reason: u32) -> String {
    format!(r#"{{"return_code":20,"return_msg":"[2000]({reason}:합성 사유)"}}"#)
}

#[test]
fn a_past_day_query_asks_that_day_and_stamps_the_fills_on_it() {
    let mut rig = history_rig();
    let asked = rig.command(fills_on(1, "20261113", "20261113"));
    let call = calls(&asked)[0];
    assert_eq!(call.api_id, "kt00007");
    assert!(call.body.expose().contains(r#""ord_dt":"20261113""#), "{}", call.body.expose());
    let first = rig.reply_then_wait(call.id, answer_with_next(r#"{"acnt_ord_cntr_prps_dtl":[{"ord_no":"0000101","stk_cd":"A005930","io_tp_nm":"현금매수","cntr_qty":"3","cntr_uv":"70000","cnfm_tm":"09:05:00","ord_tm":"09:04:00","dmst_stex_tp":"KRX"}],"return_code":0,"return_msg":"정상"}"#, "P2"));
    assert_eq!(calls(&first)[0].continue_key.as_deref(), Some("P2"));
    let times = rig.reply(calls(&first)[0].id, answer(NO_FILLS));
    assert!(query_result(&times, 1).is_empty());
    let times = calls(&times)[0];
    assert_eq!(times.api_id, "kt00009");
    assert!(times.body.expose().contains(r#""ord_dt":"20261113""#), "{}", times.body.expose());
    let done = rig.reply(times.id, answer(r#"{"acnt_ord_cntr_prst_array":[{"ord_no":"0000101","cntr_qty":"3","cntr_uv":"70000","cntr_tm":"09:07:00"}],"return_code":0,"return_msg":"정상"}"#));
    match &query_result(&done, 1)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::FillsRange { days, unserved: None } }] => {
            assert_eq!((days.len(), days[0].day.as_str(), days[0].items.len()), (1, "20261113", 1));
            assert_eq!(days[0].items[0].filled_at_ms, FILLED_AT_MS + 120_000);
        }
        other => panic!("{other:?}"),
    }
}

const PLAIN_FILL: &str = r#"{"acnt_ord_cntr_prps_dtl":[{"ord_no":"0000101","stk_cd":"A005930","io_tp_nm":"현금매수","cntr_qty":"3","cntr_uv":"70000","cnfm_tm":"","ord_tm":"09:04:00","dmst_stex_tp":"KRX"}],"return_code":0,"return_msg":"정상"}"#;
const FIVE_DAYS_MS: i64 = 5 * 86_400_000;

fn fill_times_today(outputs: &[Output], request: u64) -> Vec<i64> {
    match &query_result(outputs, request)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::Fills { items } }] => items.iter().map(|fill| fill.filled_at_ms).collect(),
        other => panic!("{other:?}"),
    }
}

#[test]
fn todays_fills_take_the_dated_time_and_keep_the_order_time_when_it_cannot_be_read() {
    let lost = || HttpResult::Failed { stage: FailStage::Connect, timed_out: false };
    for (dated, expected) in [(answer(DATED_FILLS), FILLED_AT_MS), (answer(&business(501724)), ORDERED_AT_MS), (lost(), ORDERED_AT_MS)] {
        let mut rig = history_rig();
        let asked = rig.command(Command::QueryAccount { request: 1, target: target(), query: AccountQuery::Fills });
        let next = rig.reply(calls(&asked)[0].id, answer(PLAIN_FILL));
        assert!(query_result(&next, 1).is_empty());
        let times = calls(&next)[0];
        assert_eq!(times.api_id, "kt00009");
        assert!(times.body.expose().contains(r#""ord_dt":"20261118""#), "{}", times.body.expose());
        let done = rig.reply(times.id, dated);
        assert_eq!(fill_times_today(&done, 1), vec![expected + FIVE_DAYS_MS]);
    }
}

#[test]
fn a_past_day_whose_fill_times_are_lost_fails_instead_of_answering_order_times() {
    let mut rig = history_rig();
    let asked = rig.command(fills_on(1, "20261113", "20261113"));
    let next = rig.reply(calls(&asked)[0].id, answer(PLAIN_FILL));
    let lost = rig.reply(calls(&next)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(query_result(&lost, 1), vec![refused(GatewayErrorCode::BrokerUnavailable)]);
}

#[test]
fn a_closed_day_is_empty_and_the_history_limit_names_the_refused_day() {
    let mut rig = history_rig();
    let closed = rig.command(fills_on(1, "20261113", "20261113"));
    let closed = rig.reply(calls(&closed)[0].id, answer(&business(571489)));
    assert_eq!(query_result(&closed, 1), vec![history_ok(Vec::new(), None)]);
    rig.now += 1_100;
    let old = rig.command(fills_on(2, "20260105", "20260105"));
    let old = rig.reply(calls(&old)[0].id, answer(&business(500001)));
    assert_eq!(query_result(&old, 2), vec![history_ok(Vec::new(), Some("20260105"))]);
    rig.now += 2_000;
    let today = rig.command(fills_on(3, "20261118", "20261118"));
    let today = rig.reply(calls(&today)[0].id, answer(&business(500001)));
    assert_eq!(query_result(&today, 3), vec![refused(GatewayErrorCode::BusinessRejected)]);
    rig.now += 1_100;
    let plain = rig.command(Command::QueryAccount { request: 4, target: target(), query: AccountQuery::Fills });
    let plain = rig.reply(calls(&plain)[0].id, answer(&business(571489)));
    assert_eq!(query_result(&plain, 4), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn a_history_query_follows_more_pages_than_a_plain_read_and_asks_a_bad_gateway_page_again() {
    let mut rig = history_rig();
    let page = HttpResult::Answered { status: 502, body: "<html><body>502 Bad Gateway</body></html>".to_owned(), next_key: None, continues_without_key: false };
    let asked = rig.command(fills_on(1, "20261113", "20261113"));
    let held = rig.reply(calls(&asked)[0].id, page);
    assert!(calls(&held).is_empty() && query_result(&held, 1).is_empty());
    rig.now += 1_100;
    let mut outputs = rig.send(Input::Tick);
    for number in 0..25 {
        let id = calls(&outputs)[0].id;
        outputs = rig.reply_then_wait(id, answer_with_next(NO_FILLS, &format!("P{number}")));
    }
    let done = rig.reply(calls(&outputs)[0].id, answer(NO_FILLS));
    assert_eq!(query_result(&done, 1), vec![history_ok(Vec::new(), None)]);
}

#[test]
fn a_kiwoom_history_query_takes_one_past_day_only() {
    let mut rig = history_rig();
    for (request, from, to) in [(1, "20261112", "20261113"), (2, "20261119", "20261119"), (3, "2026-11-13", "2026-11-13")] {
        let refusal = rig.command(fills_on(request, from, to));
        assert!(calls(&refusal).is_empty());
        assert_eq!(query_result(&refusal, request), vec![refused(GatewayErrorCode::Unsupported)]);
    }
}

fn order_events_on(request: u64, day: &str) -> Command {
    Command::QueryAccount { request, target: target(), query: AccountQuery::OrderEvents { day: day.to_owned() } }
}

const ORDER_ROWS: &str = r#"{"acnt_ord_cntr_prps_dtl":[{"ord_no":"0000101","stk_cd":"A005930","io_tp_nm":"현금매수","ord_qty":"3","ord_uv":"70000","acpt_tp":"접수","ord_tm":"09:04:00","ori_ord":"0000000","cntr_qty":"3","cntr_uv":"70000","cnfm_tm":""}],"return_code":0,"return_msg":"정상"}"#;
const DATED_FILLS: &str = r#"{"acnt_ord_cntr_prst_array":[{"ord_no":"0000101","cntr_qty":"3","cntr_uv":"70000","cntr_tm":"09:05:00"}],"return_code":0,"return_msg":"정상"}"#;
const ORDERED_AT_MS: i64 = 1_794_528_240_000;
const FILLED_AT_MS: i64 = 1_794_528_300_000;

fn order_changes(outputs: &[Output], request: u64) -> Vec<(i64, OrderChange)> {
    match &query_result(outputs, request)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::OrderEvents { day, items } }] => {
            assert_eq!(day, "20261113");
            items.iter().map(|event| (event.at_ms, event.change)).collect()
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn an_order_events_query_reads_the_order_rows_then_the_dated_fills_of_that_day() {
    let mut rig = history_rig();
    let asked = rig.command(order_events_on(1, "20261113"));
    let rows = calls(&asked)[0];
    assert_eq!(rows.api_id, "kt00007");
    assert!(rows.body.expose().contains(r#""ord_dt":"20261113""#) && rows.body.expose().contains(r#""qry_tp":"1""#), "{}", rows.body.expose());
    let next = rig.reply(rows.id, answer(ORDER_ROWS));
    assert!(query_result(&next, 1).is_empty());
    let fills = calls(&next)[0];
    assert_eq!((fills.api_id.as_str(), fills.path.as_str()), ("kt00009", "/api/dostk/acnt"));
    assert!(fills.body.expose().contains(r#""ord_dt":"20261113""#), "{}", fills.body.expose());
    let done = rig.reply(fills.id, answer(DATED_FILLS));
    assert_eq!(order_changes(&done, 1), vec![(ORDERED_AT_MS, OrderChange::Placed { price: 70_000, quantity: 3 }), (FILLED_AT_MS, OrderChange::Filled { price: 70_000, quantity: 3 })]);
}

#[test]
fn refused_dated_fills_leave_the_fill_at_the_order_row_time_and_a_lost_answer_fails_the_query() {
    let mut rig = history_rig();
    let asked = rig.command(order_events_on(1, "20261113"));
    let next = rig.reply(calls(&asked)[0].id, answer(ORDER_ROWS));
    let done = rig.reply(calls(&next)[0].id, answer(&business(501724)));
    assert_eq!(order_changes(&done, 1), vec![(ORDERED_AT_MS, OrderChange::Placed { price: 70_000, quantity: 3 }), (ORDERED_AT_MS, OrderChange::Filled { price: 70_000, quantity: 3 })]);
    rig.now += 2_000;
    let again = rig.command(order_events_on(2, "20261113"));
    let next = rig.reply(calls(&again)[0].id, answer(ORDER_ROWS));
    let lost = rig.reply(calls(&next)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(query_result(&lost, 2), vec![refused(GatewayErrorCode::BrokerUnavailable)]);
}

#[test]
fn an_order_events_query_takes_one_compact_day_up_to_today() {
    let mut rig = history_rig();
    for (request, day) in [(1, "20261119"), (2, "2026-11-13")] {
        let refusal = rig.command(order_events_on(request, day));
        assert!(calls(&refusal).is_empty());
        assert_eq!(query_result(&refusal, request), vec![refused(GatewayErrorCode::Unsupported)]);
    }
}

#[test]
fn history_queries_go_out_one_per_second() {
    let mut rig = history_rig();
    let sent: usize = (1..=3).map(|request| calls(&rig.command(fills_on(request, "20261113", "20261113"))).len()).sum();
    assert_eq!(sent, 1);
    rig.now += 1_100;
    assert_eq!(calls(&rig.send(Input::Tick)).iter().filter(|call| call.api_id == "kt00007").count(), 1);
}

#[test]
fn a_waiting_recovery_read_goes_out_before_history_that_waited_longer() {
    let mut rig = history_rig();
    assert_eq!(calls(&rig.command(fills_on(1, "20261113", "20261113"))).len(), 1);
    assert!(calls(&rig.command(fills_on(2, "20261112", "20261112"))).is_empty());
    assert!(calls(&rig.command(Command::QueryAccount { request: 3, target: target(), query: AccountQuery::Fills })).is_empty());
    rig.now += 1_100;
    let next = rig.send(Input::Tick);
    let next = calls(&next);
    assert_eq!(next.len(), 1);
    assert!(next[0].body.expose().contains(r#""ord_dt":"20261118""#), "{}", next[0].body.expose());
}

fn realized_between(request: u64, from: &str, to: &str) -> Command {
    Command::QueryAccount { request, target: target(), query: AccountQuery::RealizedSales { from: from.to_owned(), to: to.to_owned() } }
}

#[test]
fn a_realized_sales_query_reads_every_page_of_the_span_without_waiting_for_fill_history() {
    let mut rig = history_rig();
    assert_eq!(calls(&rig.command(fills_on(1, "20261113", "20261113"))).len(), 1);
    let asked = rig.command(realized_between(2, "20261101", "20261118"));
    let call = calls(&asked)[0];
    assert_eq!((call.api_id.as_str(), call.path.as_str()), ("ka10073", "/api/dostk/acnt"));
    assert!(call.body.expose().contains(r#""strt_dt":"20261101""#) && call.body.expose().contains(r#""end_dt":"20261118""#), "{}", call.body.expose());
    let row = |quantity: u32| format!(r#"{{"dt_stk_rlzt_pl":[{{"dt":"20261113","stk_cd":"005930","cntr_qty":"{quantity}","buy_uv":"70000","cntr_pric":"71000","tdy_trde_cmsn":"20","tdy_trde_tax":"142"}}],"return_code":0,"return_msg":"정상"}}"#);
    let next = rig.reply(call.id, answer_with_next(&row(1), "P2"));
    let done = rig.reply(calls(&next)[0].id, answer(&row(2)));
    match &query_result(&done, 2)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::RealizedSales { items } }] => {
            assert_eq!(items.len(), 1);
            assert_eq!((items[0].day.as_str(), items[0].quantity, items[0].buy_won, items[0].sell_won, items[0].fee_won, items[0].tax_won), ("20261113", 3, 210_000, 213_000, 40, 284));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_realized_sales_query_refuses_a_span_past_today_or_longer_than_kiwoom_answers() {
    let mut rig = history_rig();
    for (request, from, to) in [(1, "20261101", "20261119"), (2, "20260820", "20261118")] {
        let refusal = rig.command(realized_between(request, from, to));
        assert!(calls(&refusal).is_empty());
        assert_eq!(query_result(&refusal, request), vec![refused(GatewayErrorCode::Unsupported)]);
    }
    assert_eq!(calls(&rig.command(realized_between(3, "20260821", "20261118"))).len(), 1);
}

const STOP: OrderPrice = OrderPrice::StopLimit { trigger: 71_000, limit: 71_500 };

fn stop_place(side: OrderSide, venue: OrderVenue, quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: target(), symbol: samsung(), side, venue, price: STOP, quantity, funding: contract::gateway::OrderFunding::Cash }
}

fn stop_row(number: &str, label: &str, stop_pric: &str) -> String {
    format!(r#"{{"ord_no":"{number}","stk_cd":"005930","ord_qty":"1","ord_pric":"71500","stop_pric":"{stop_pric}","oso_qty":"1","io_tp_nm":"+매수","trde_tp":"{label}","tm":"090002","stex_tp":"1"}}"#)
}

fn sent_body(call: &HttpCall) -> serde_json::Value {
    serde_json::from_str(call.body.expose()).unwrap()
}

#[test]
fn a_stop_limit_place_is_sent_to_krx_with_the_trigger_and_limit() {
    for (side, venue, api) in [(OrderSide::Buy, OrderVenue::Sor, "kt10000"), (OrderSide::Sell, OrderVenue::Nxt, "kt10001")] {
        let mut rig = Rig::live();
        let sent = rig.order("stop", stop_place(side, venue, 3));
        assert_eq!(calls(&sent)[0].api_id, api);
        assert_eq!(sent_body(calls(&sent)[0]), serde_json::json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "71500", "trde_tp": "28", "cond_uv": "71000"}));
    }
}

#[test]
fn a_stop_limit_amend_sends_the_new_trigger_and_limit_on_the_route_of_the_original() {
    let mut rig = Rig::live();
    let lookup = rig.order("a", amend("0000123", STOP, 4));
    let amended = rig.reply(calls(&lookup)[0].id, answer(&open_page(&[open_row("0000123", 5, 5, "1")])));
    assert_eq!(calls(&amended)[0].api_id, "kt10002");
    assert_eq!(sent_body(calls(&amended)[0]), serde_json::json!({"dmst_stex_tp": "KRX", "orig_ord_no": "0000123", "stk_cd": "005930", "mdfy_qty": "4", "mdfy_uv": "71500", "mdfy_cond_uv": "71000"}));
}

#[test]
fn a_stop_limit_with_a_zero_trigger_or_limit_is_refused_before_anything_is_sent() {
    for (tag, price) in [("zero-trigger", OrderPrice::StopLimit { trigger: 0, limit: 71_500 }), ("zero-limit", OrderPrice::StopLimit { trigger: 71_000, limit: 0 })] {
        let mut rig = Rig::live();
        for (name, command) in [("p", OrderCommand::Place { target: target(), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price, quantity: 1, funding: contract::gateway::OrderFunding::Cash }), ("a", amend("0000123", price, 1))] {
            let key = format!("{tag}-{name}");
            let out = rig.order(&key, command);
            assert!(calls(&out).is_empty(), "{key}");
            assert_eq!(results(&out, &idem(&key)), vec![refused(GatewayErrorCode::BusinessRejected)], "{key}");
        }
    }
}

#[test]
fn a_lost_stop_limit_place_is_matched_in_the_open_orders_or_fills_and_never_sent_again() {
    let filled = r#"{"acnt_ord_cntr_prps_dtl":[{"ord_no":"0000777","stk_cd":"A005930","io_tp_nm":"현금매수","cntr_qty":"1","cntr_uv":"71400","cnfm_tm":"09:00:03","ord_tm":"09:00:02","dmst_stex_tp":"KRX"}],"return_code":0,"return_msg":"정상"}"#;
    let cases = [
        ("waiting", open_page(&[stop_row("0000777", "스톱지정가", "71000")]), NO_FILLS),
        ("waiting-typo", open_page(&[stop_row("0000777", "스톰지정가", "0000071000")]), NO_FILLS),
        ("fired", open_page(&[stop_row("0000777", "스톱지정가", "0")]), NO_FILLS),
        ("fired-plain", open_page(&[stop_row("0000777", "보통", "")]), NO_FILLS),
        ("filled", open_page(&[]), filled),
    ];
    for (case, open, fills) in cases {
        let mut rig = Rig::live();
        let sent = rig.order("stop", stop_place(OrderSide::Buy, OrderVenue::Sor, 1));
        let lost = rig.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
        assert!(calls(&lost).iter().all(|call| call.path != "/api/dostk/ordr"), "{case}");
        let found = rig.probe_reads(&open, fills);
        assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("stop"), order_no: Some(order_no("0000777")), by: OrderResolvedBy::Probe }], "{case}");
        assert!(calls(&found).is_empty(), "{case}");
    }
}

#[test]
fn a_lost_stop_limit_place_that_shows_nowhere_is_resolved_as_not_placed_without_a_resend() {
    let mut rig = Rig::live();
    let sent = rig.order("stop", stop_place(OrderSide::Buy, OrderVenue::Krx, 1));
    rig.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    let other = open_page(&[stop_row("0000888", "스톱지정가", "70900")]);
    assert!(events(&rig.probe_reads(&other, NO_FILLS)).is_empty());
    rig.now += broker_core::judge::ABSENT_RECHECK_MS;
    let second = rig.probe_reads(&other, NO_FILLS);
    assert_eq!(events(&second), vec![&EngineEvent::OrderResolved { key: idem("stop"), order_no: None, by: OrderResolvedBy::Probe }]);
    assert!(calls(&second).is_empty());
}
