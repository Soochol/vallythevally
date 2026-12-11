use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::engine::ORIGIN_REUSE_MS;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output};

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const ACK_BODY: &str = r#"{"ord_no":"0000999","return_code":0,"return_msg":"정상"}"#;
const KIS_TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN","token_type":"Bearer","expires_in":86400}"#;
const KIS_ACK: &str = r#"{"rt_cd":"0","msg_cd":"APBK0013","output":{"KRX_FWDG_ORD_ORGNO":"91252","ODNO":"0000999","ORD_TMD":"091000"}}"#;
const SIX: [&str; 6] = ["0000101", "0000102", "0000103", "0000104", "0000105", "0000106"];

fn key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([1; 32])
}

fn target(broker: Broker) -> BrokerAccountRef {
    let account = match broker {
        Broker::Kiwoom => "50000001",
        Broker::Kis => "50123456-01",
    };
    BrokerAccountRef { broker, broker_account: BrokerAccountNo::parse(account).unwrap() }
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

fn amend_on(broker: Broker, original: &str) -> OrderCommand {
    OrderCommand::Amend { target: target(broker), symbol: samsung(), original_order_no: order_no(original), price: OrderPrice::Limit { price: 69_800 }, quantity: 2 }
}

fn amend(original: &str) -> OrderCommand {
    amend_on(Broker::Kiwoom, original)
}

fn cancel(original: &str) -> OrderCommand {
    OrderCommand::Cancel { target: target(Broker::Kiwoom), symbol: samsung(), original_order_no: order_no(original), quantity: None }
}

fn open_row(number: &str, remaining: u32, stex: &str) -> String {
    format!(r#"{{"ord_no":"{number}","stk_cd":"005930","ord_qty":"9","ord_pric":"70000","oso_qty":"{remaining}","io_tp_nm":"-매수","trde_tp":"보통","tm":"090002","stex_tp":"{stex}"}}"#)
}

fn open_page(numbers: &[&str]) -> String {
    let rows: Vec<String> = numbers.iter().map(|number| open_row(number, 2, "1")).collect();
    page_of(&rows)
}

fn page_of(rows: &[String]) -> String {
    format!(r#"{{"oso":[{}],"return_code":0,"return_msg":"정상"}}"#, rows.join(","))
}

fn kis_open_page(numbers: &[&str]) -> String {
    let rows: Vec<String> = numbers.iter().map(|number| format!(r#"{{"odno":"{number}","pdno":"005930","ord_qty":"2","ord_unpr":"70000","ord_tmd":"090001","psbl_qty":"2","sll_buy_dvsn_cd":"02","ord_dvsn_cd":"00","ord_gno_brno":"91252","excg_id_dvsn_cd":"KRX"}}"#)).collect();
    format!(r#"{{"rt_cd":"0","msg_cd":"MCA00000","output":[{}]}}"#, rows.join(","))
}

fn calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn apis(outputs: &[Output]) -> Vec<&str> {
    calls(outputs).iter().map(|call| call.api_id.as_str()).collect()
}

fn body_of(call: &HttpCall) -> serde_json::Value {
    serde_json::from_str(call.body.expose()).unwrap()
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None }
}

fn results(outputs: &[Output], tag: &str) -> Vec<GatewayOutcome> {
    let wanted = idem(tag);
    outputs.iter().filter_map(|output| match output {
        Output::Event(EngineEvent::OrderResult { key, outcome }) if *key == wanted => Some(outcome.clone()),
        _ => None,
    }).collect()
}

fn refused(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } }
}

fn accepted() -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no("0000999"), duplicate: false } }
}

fn fill_notice(number: &str) -> String {
    format!(r#"{{"trnm":"REAL","data":[{{"type":"00","item":"","values":{{"9201":"50000001","9203":"{number}","913":"체결","915":"+1"}}}}]}}"#)
}

struct Rig {
    engine: Engine,
    now: i64,
    http_calls: Vec<String>,
}

impl Rig {
    fn live() -> Rig {
        let mut rig = Rig { engine: Engine::new(0), now: 1_000, http_calls: Vec::new() };
        rig.connect();
        rig.http_calls.clear();
        rig
    }

    fn kis_without_a_notice_socket() -> Rig {
        let mut rig = Rig { engine: Engine::new(0), now: 1_000, http_calls: Vec::new() };
        rig.command(Command::SetHostCapabilities { kis: true });
        let issued = rig.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kis, label: "키".to_owned(), app_key: SecretText::new("APPKEY-2".to_owned()), app_secret: SecretText::new("APPSECRET-2".to_owned()), hts_id: None, account_no: Some(target(Broker::Kis).broker_account) } });
        rig.reply(calls(&issued)[0].id, answer(KIS_TOKEN));
        rig.http_calls.clear();
        rig
    }

    fn connect(&mut self) {
        let issued = self.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(target(Broker::Kiwoom).broker_account) } });
        self.reply(calls(&issued)[0].id, answer(TOKEN_BODY));
        self.send(Input::WsOpened { key: key_id() });
        self.frame(LOGIN_OK);
        self.frame(REG_OK);
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        let outputs = self.engine.step(self.now, input);
        self.http_calls.extend(apis(&outputs).into_iter().map(str::to_owned));
        outputs
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn frame(&mut self, text: &str) -> Vec<Output> {
        self.send(Input::WsFrame { key: key_id(), text: text.to_owned() })
    }

    fn reply(&mut self, call: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id: call, result })
    }

    fn order(&mut self, tag: &str, command: OrderCommand) -> Vec<Output> {
        self.command(Command::PlaceOrder { key: idem(tag), command })
    }

    fn lookup(&mut self, tag: &str, command: OrderCommand) -> u64 {
        let sent = self.order(tag, command);
        assert_eq!(apis(&sent), vec!["ka10075"]);
        calls(&sent)[0].id
    }

    fn stocked_after_amending(&mut self, first: &str, rows: &[&str]) {
        let lookup = self.lookup("first", amend(first));
        let sent = self.reply(lookup, answer(&open_page(rows)));
        self.reply(calls(&sent)[0].id, answer(ACK_BODY));
    }

    fn count(&self, api: &str) -> usize {
        self.http_calls.iter().filter(|called| *called == api).count()
    }
}

fn place() -> OrderCommand {
    OrderCommand::Place { target: target(Broker::Kiwoom), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
}

fn withdraw(rig: &mut Rig, tag: &str) -> Vec<Output> {
    rig.command(Command::WithdrawOrder { key: idem(tag) })
}

fn full_write_window(rig: &mut Rig) -> Vec<u64> {
    (0..5).map(|index| calls(&rig.order(&format!("w{index}"), place()))[0].id).collect()
}

fn listing(rig: &mut Rig) -> u64 {
    let asked = rig.command(Command::QueryAccount { request: 7, target: target(Broker::Kiwoom), query: AccountQuery::OpenOrders });
    assert_eq!(apis(&asked), vec!["ka10075"]);
    calls(&asked)[0].id
}

#[test]
fn a_listing_the_tab_asked_for_gives_a_cancel_its_route_and_remainder_without_another_lookup() {
    let mut rig = Rig::live();
    let asked = listing(&mut rig);
    rig.reply(asked, answer(&page_of(&[open_row("0000101", 7, "2"), open_row("0000102", 3, "1")])));
    let first = rig.order("c1", cancel("0000101"));
    assert_eq!(apis(&first), vec!["kt10003"]);
    assert_eq!((body_of(calls(&first)[0])["cncl_qty"].clone(), body_of(calls(&first)[0])["dmst_stex_tp"].clone()), ("7".into(), "NXT".into()));
    assert_eq!(apis(&rig.order("c2", cancel("0000102"))), vec!["kt10003"]);
    rig.now += ORIGIN_REUSE_MS;
    assert_eq!(apis(&rig.order("c3", cancel("0000102"))), vec!["ka10075"]);
}

#[test]
fn a_fill_notice_while_the_listing_is_out_keeps_that_row_off_the_shelf() {
    let mut rig = Rig::live();
    let asked = listing(&mut rig);
    rig.frame(&fill_notice("0000101"));
    rig.reply(asked, answer(&open_page(&["0000101", "0000102"])));
    assert_eq!(apis(&rig.order("other", cancel("0000102"))), vec!["kt10003"]);
    assert_eq!(apis(&rig.order("filled", cancel("0000101"))), vec!["ka10075"]);
}

#[test]
fn a_listing_is_not_shelved_when_the_order_it_names_may_have_changed() {
    let unnamed_notice = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"50000001","9203":"0000101","913":"접수"}}]}"#;
    for case in ["unnamed notice", "socket lost", "unreadable", "change sent while out", "change unanswered before"] {
        let mut rig = Rig::live();
        if case == "change unanswered before" {
            let lookup = rig.lookup("earlier", amend("0000101"));
            assert_eq!(apis(&rig.reply(lookup, answer(&open_page(&["0000101"])))), vec!["kt10002"]);
        }
        let asked = listing(&mut rig);
        match case {
            "unnamed notice" => drop(rig.frame(unnamed_notice)),
            "socket lost" => {
                rig.send(Input::WsClosed { key: key_id() });
                rig.now = rig.engine.next_wake_ms().unwrap();
                rig.send(Input::Tick);
                rig.send(Input::WsOpened { key: key_id() });
                rig.frame(LOGIN_OK);
                rig.frame(REG_OK);
            }
            "change sent while out" => {
                let lookup = rig.lookup("meanwhile", amend("0000101"));
                assert_eq!(apis(&rig.reply(lookup, answer(&open_page(&["0000101"])))), vec!["kt10002"]);
            }
            _ => {}
        }
        let body = if case == "unreadable" { r#"{"oso":[{"ord_no":"0000101","stk_cd":"005930","oso_qty":"x"}],"return_code":0,"return_msg":"정상"}"#.to_owned() } else { open_page(&["0000101"]) };
        rig.reply(asked, answer(&body));
        assert_eq!(apis(&rig.order("next", cancel("0000101"))), vec!["ka10075"], "{case}");
    }
}

#[test]
fn withdrawing_an_order_waiting_for_the_write_window_ends_it_without_ever_sending_it() {
    let mut rig = Rig::live();
    let sent = full_write_window(&mut rig);
    assert!(calls(&rig.order("waiting", place())).is_empty());
    assert!(calls(&rig.order("also", place())).is_empty());
    let withdrawn = withdraw(&mut rig, "waiting");
    assert!(calls(&withdrawn).is_empty());
    assert_eq!(results(&withdrawn, "waiting"), vec![refused(GatewayErrorCode::NotSent)]);
    for call in sent {
        rig.reply(call, answer(ACK_BODY));
    }
    rig.now = rig.engine.next_wake_ms().unwrap();
    let released = rig.send(Input::Tick);
    assert_eq!(calls(&released).iter().filter_map(|call| call.order_key.clone()).collect::<Vec<_>>(), vec![idem("also")]);
    assert!(results(&released, "waiting").is_empty());
    assert_eq!(rig.count("kt10000"), 6);
}

#[test]
fn withdrawing_an_order_that_has_left_the_engine_or_is_unknown_to_it_does_nothing() {
    let mut rig = Rig::live();
    let sent = rig.order("gone", place());
    let none = |outputs: Vec<Output>| outputs.iter().all(|output| !matches!(output, Output::Http(_) | Output::Event(EngineEvent::OrderResult { .. })));
    assert!(none(withdraw(&mut rig, "gone")));
    assert!(none(withdraw(&mut rig, "never")));
    assert_eq!(results(&rig.reply(calls(&sent)[0].id, answer(ACK_BODY)), "gone"), vec![accepted()]);
    assert!(none(withdraw(&mut rig, "gone")));
}

#[test]
fn an_order_the_broker_rate_limited_has_already_left_once_and_is_not_withdrawn() {
    let mut rig = Rig::live();
    let sent = rig.order("limited", place());
    let limited = HttpResult::Answered { status: 429, body: r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10000]"}"#.to_owned(), next_key: None };
    assert!(calls(&rig.reply(calls(&sent)[0].id, limited)).is_empty());
    assert!(results(&withdraw(&mut rig, "limited"), "limited").is_empty());
    rig.now = rig.engine.next_wake_ms().unwrap();
    assert_eq!(apis(&rig.send(Input::Tick)), vec!["kt10000"]);
}

#[test]
fn a_withdrawn_cancel_releases_every_waiter_and_the_same_id_can_be_sent_again() {
    let mut rig = Rig::live();
    let asked = listing(&mut rig);
    rig.reply(asked, answer(&open_page(&["0000101"])));
    full_write_window(&mut rig);
    assert!(calls(&rig.order("late", cancel("0000101"))).is_empty());
    assert!(calls(&rig.order("late", cancel("0000101"))).is_empty());
    assert_eq!(results(&withdraw(&mut rig, "late"), "late").len(), 2);
    rig.now += 2_000;
    assert!(calls(&rig.send(Input::Tick)).is_empty());
    assert_eq!(apis(&rig.order("late", cancel("0000101"))), vec!["ka10075"]);
}

#[test]
fn an_order_notice_and_a_balance_notice_reach_the_host_with_their_detail() {
    let mut rig = Rig::live();
    let order = r#"{"trnm":"REAL","data":[{"type":"00","item":"005930","values":{"9201":"50000001","9203":"0000101","9001":"A005930","913":"접수","900":"3","901":"70000","902":"3","904":"0000000","905":"+매수","906":"보통","907":"2"}}]}"#;
    let balance = r#"{"trnm":"REAL","data":[{"type":"04","item":"005930","values":{"9201":"50000001","9001":"005930","917":"00","930":"5","931":"70100","933":"4"}}]}"#;
    let updates = |outputs: Vec<Output>| outputs.into_iter().filter_map(|output| match output {
        Output::Event(EngineEvent::Account { update, .. }) => Some(serde_json::to_value(update).unwrap()),
        _ => None,
    }).collect::<Vec<_>>();
    assert_eq!(updates(rig.frame(order)), vec![serde_json::json!({"type": "order_changed", "order": {"orderNo": "0000101", "symbol": "005930", "side": "buy", "price": {"kind": "limit", "price": 70_000}, "quantity": 3, "remainingQuantity": 3, "state": "accepted"}})]);
    assert_eq!(updates(rig.frame(balance)), vec![serde_json::json!({"type": "balance_changed", "holding": {"symbol": "005930", "quantity": 5, "sellableQuantity": 4, "averagePrice": 70_100}})]);
}

#[test]
fn a_listing_and_six_amends_sent_one_after_another_cost_seven_broker_calls_instead_of_thirteen() {
    let mut rig = Rig::live();
    let listed = rig.command(Command::QueryAccount { request: 1, target: target(Broker::Kiwoom), query: AccountQuery::OpenOrders });
    rig.reply(calls(&listed)[0].id, answer(&open_page(&SIX)));
    for (index, original) in SIX.into_iter().enumerate() {
        let tag = format!("s{index}");
        let mut sent = rig.order(&tag, amend(original));
        if calls(&sent).is_empty() {
            rig.now = rig.engine.next_wake_ms().unwrap();
            sent = rig.send(Input::Tick);
        }
        assert_eq!(apis(&sent), vec!["kt10002"], "{original}");
        assert_eq!(body_of(calls(&sent)[0])["orig_ord_no"], original);
        let done = rig.reply(calls(&sent)[0].id, answer(ACK_BODY));
        assert_eq!(results(&done, &tag), vec![accepted()]);
    }
    assert_eq!((rig.count("ka10075"), rig.count("kt10002"), rig.http_calls.len()), (1, 6, 7));
}

#[test]
fn changes_arriving_while_the_lookup_is_out_join_it_and_keep_their_order_within_the_write_limit() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("j0", amend(SIX[0]));
    for (index, original) in SIX.into_iter().enumerate().skip(1) {
        assert!(calls(&rig.order(&format!("j{index}"), amend(original))).is_empty(), "{original}");
    }
    let sent = rig.reply(lookup, answer(&open_page(&SIX)));
    let numbers: Vec<serde_json::Value> = calls(&sent).iter().map(|call| body_of(call)["orig_ord_no"].clone()).collect();
    assert_eq!(numbers, SIX[..5].to_vec());
    rig.now = rig.engine.next_wake_ms().unwrap();
    let last = rig.send(Input::Tick);
    assert_eq!(body_of(calls(&last)[0])["orig_ord_no"], SIX[5]);
    assert_eq!((rig.count("ka10075"), rig.count("kt10002"), rig.http_calls.len()), (1, 6, 7));
}

#[test]
fn a_shared_lookup_gives_each_change_the_route_and_remainder_of_its_own_order() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("a", cancel(SIX[0]));
    rig.order("b", cancel(SIX[1]));
    let sent = rig.reply(lookup, answer(&page_of(&[open_row(SIX[0], 3, "1"), open_row(SIX[1], 7, "2"), open_row(SIX[2], 5, "2")])));
    let bodies: Vec<serde_json::Value> = calls(&sent).iter().map(|call| body_of(call)).collect();
    assert_eq!(bodies, vec![
        serde_json::json!({"dmst_stex_tp": "KRX", "orig_ord_no": SIX[0], "stk_cd": "005930", "cncl_qty": "3"}),
        serde_json::json!({"dmst_stex_tp": "NXT", "orig_ord_no": SIX[1], "stk_cd": "005930", "cncl_qty": "7"}),
    ]);
    let later = rig.order("c", cancel(SIX[2]));
    assert_eq!(body_of(calls(&later)[0]), serde_json::json!({"dmst_stex_tp": "NXT", "orig_ord_no": SIX[2], "stk_cd": "005930", "cncl_qty": "5"}));
}

#[test]
fn a_kept_row_serves_one_change_only_and_an_unlisted_number_is_looked_up_again() {
    let mut rig = Rig::live();
    rig.stocked_after_amending(SIX[0], &SIX[..2]);
    rig.lookup("again", cancel(SIX[0]));
    let mut other = Rig::live();
    other.stocked_after_amending(SIX[0], &SIX[..2]);
    assert_eq!(apis(&other.order("b", amend(SIX[1]))), vec!["kt10002"]);
    other.lookup("b2", cancel(SIX[1]));
    let mut unlisted = Rig::live();
    unlisted.stocked_after_amending(SIX[0], &SIX[..2]);
    unlisted.lookup("new", cancel("0000999"));
}

#[test]
fn a_kept_lookup_expires() {
    let mut rig = Rig::live();
    rig.stocked_after_amending(SIX[0], &SIX[..3]);
    rig.now += ORIGIN_REUSE_MS - 1;
    assert_eq!(apis(&rig.order("in-time", amend(SIX[1]))), vec!["kt10002"]);
    rig.now += 1;
    rig.lookup("late", amend(SIX[2]));
}

#[test]
fn a_fill_notice_drops_only_the_row_of_the_order_it_names() {
    let mut rig = Rig::live();
    rig.stocked_after_amending(SIX[0], &SIX[..3]);
    rig.frame(&fill_notice(SIX[1]));
    assert_eq!(apis(&rig.order("untouched", amend(SIX[2]))), vec!["kt10002"]);
    rig.lookup("filled", cancel(SIX[1]));
}

fn change_notice(new_number: &str, original: &str, kind: &str, status: &str) -> String {
    format!(r#"{{"trnm":"REAL","data":[{{"type":"00","item":"005930","values":{{"9201":"50000001","9203":"{new_number}","9001":"A005930","913":"{status}","915":"+1","900":"2","901":"70000","902":"2","904":"{original}","905":"{kind}","906":"보통","907":"2"}}}}]}}"#)
}

#[test]
fn a_change_notice_from_another_device_drops_the_row_of_the_original_order_it_names() {
    for (kind, status) in [("-매수취소", "확인"), ("+매수정정", "접수")] {
        let mut rig = Rig::live();
        rig.stocked_after_amending(SIX[0], &SIX[..3]);
        rig.frame(&change_notice("0000555", SIX[1], kind, status));
        assert_eq!(apis(&rig.order("untouched", cancel(SIX[2]))), vec!["kt10003"], "{kind}");
        assert_eq!(apis(&rig.order("original", cancel(SIX[1]))), vec!["ka10075"], "{kind}");
    }
}

#[test]
fn a_change_notice_while_the_lookup_is_out_keeps_the_original_order_from_being_kept() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("first", amend(SIX[0]));
    rig.frame(&change_notice("0000555", SIX[1], "-매수취소", "확인"));
    rig.reply(lookup, answer(&open_page(&SIX[..3])));
    assert_eq!(apis(&rig.order("untouched", amend(SIX[2]))), vec!["kt10002"]);
    assert_eq!(apis(&rig.order("original", cancel(SIX[1]))), vec!["ka10075"]);
}

#[test]
fn a_fill_notice_arriving_while_the_lookup_is_out_keeps_that_row_from_being_kept() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("first", amend(SIX[0]));
    rig.frame(&fill_notice(SIX[1]));
    rig.reply(lookup, answer(&open_page(&SIX[..3])));
    assert_eq!(apis(&rig.order("untouched", amend(SIX[2]))), vec!["kt10002"]);
    rig.lookup("filled", cancel(SIX[1]));
}

#[test]
fn a_change_joining_for_an_order_a_fill_notice_named_is_looked_up_again_for_its_real_remainder() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("asked", cancel(SIX[0]));
    rig.frame(&fill_notice(SIX[1]));
    assert!(calls(&rig.order("joined", cancel(SIX[1]))).is_empty());
    let first = rig.reply(lookup, answer(&page_of(&[open_row(SIX[0], 3, "1"), open_row(SIX[1], 7, "1")])));
    assert_eq!(apis(&first), vec!["kt10003", "ka10075"]);
    assert_eq!(body_of(calls(&first)[0])["orig_ord_no"], SIX[0]);
    let second = rig.reply(calls(&first)[1].id, answer(&page_of(&[open_row(SIX[1], 4, "1")])));
    assert_eq!(apis(&second), vec!["kt10003"]);
    assert_eq!((&body_of(calls(&second)[0])["orig_ord_no"], &body_of(calls(&second)[0])["cncl_qty"]), (&serde_json::json!(SIX[1]), &serde_json::json!("4")));
    assert_eq!(rig.count("ka10075"), 2);
}

#[test]
fn a_lost_notice_socket_drops_the_kept_lookup() {
    let mut rig = Rig::live();
    rig.stocked_after_amending(SIX[0], &SIX[..2]);
    rig.send(Input::WsClosed { key: key_id() });
    rig.lookup("after", amend(SIX[1]));
}

#[test]
fn a_change_that_joined_after_the_lookup_left_is_looked_up_once_more_before_it_is_refused() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("asked", cancel(SIX[0]));
    rig.order("joined", cancel(SIX[1]));
    rig.order("gone", cancel(SIX[2]));
    let first = rig.reply(lookup, answer(&open_page(&[])));
    assert_eq!(results(&first, "asked"), vec![refused(GatewayErrorCode::BusinessRejected)]);
    assert!(results(&first, "joined").is_empty() && results(&first, "gone").is_empty());
    assert_eq!(apis(&first), vec!["ka10075"]);
    let second = rig.reply(calls(&first)[0].id, answer(&open_page(&SIX[1..2])));
    assert_eq!(apis(&second), vec!["kt10003"]);
    assert_eq!(results(&second, "gone"), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn a_failed_shared_lookup_refuses_every_waiting_change_and_sends_nothing() {
    let mut rig = Rig::live();
    let lookup = rig.lookup("a", cancel(SIX[0]));
    rig.order("b", amend(SIX[1]));
    let held = rig.reply(lookup, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&held).is_empty() && results(&held, "a").is_empty());
    rig.now = rig.engine.next_wake_ms().unwrap();
    let again = rig.send(Input::Tick);
    let failed = rig.reply(calls(&again)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&failed).is_empty());
    for tag in ["a", "b"] {
        assert_eq!(results(&failed, tag), vec![refused(GatewayErrorCode::BrokerUnavailable)], "{tag}");
    }
    rig.lookup("a", cancel(SIX[0]));
}

#[test]
fn a_new_session_never_joins_the_lookup_of_the_session_before_it() {
    let mut rig = Rig::live();
    let old = rig.lookup("old", cancel(SIX[0]));
    rig.order("old-joined", cancel(SIX[1]));
    rig.command(Command::RemoveKey { id: key_id() });
    rig.connect();
    let new = rig.lookup("new", cancel(SIX[0]));
    let late = rig.reply(old, answer(&open_page(&SIX[..1])));
    assert!(calls(&late).is_empty());
    for tag in ["old", "old-joined"] {
        assert_eq!(results(&late, tag), vec![refused(GatewayErrorCode::NotConnected)], "{tag}");
    }
    let sent = rig.reply(new, answer(&open_page(&SIX[..1])));
    assert_eq!(apis(&sent), vec!["kt10003"]);
}

#[test]
fn kis_changes_share_a_lookup_in_flight_but_keep_nothing_without_a_notice_socket() {
    let mut rig = Rig::kis_without_a_notice_socket();
    let first = rig.order("k0", amend_on(Broker::Kis, SIX[0]));
    assert_eq!(calls(&first).len(), 1);
    assert!(calls(&rig.order("k1", amend_on(Broker::Kis, SIX[1]))).is_empty());
    let sent = rig.reply(calls(&first)[0].id, answer(&kis_open_page(&SIX[..3])));
    assert_eq!(calls(&sent).len(), 2);
    for call in calls(&sent) {
        rig.reply(call.id, answer(KIS_ACK));
    }
    let lookup_api = calls(&first)[0].api_id.clone();
    assert_eq!(apis(&rig.order("k2", amend_on(Broker::Kis, SIX[2]))), vec![lookup_api.as_str()]);
}
