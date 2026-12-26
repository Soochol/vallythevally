use broker_core::account::kst_day_text;
use broker_core::judge::{ABSENT_RECHECK_MS, PROBE_RETRY_MS};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, CreditBuyingPower, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderFunding, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HostCapabilities, HttpCall, HttpResult, Input, Output, Policy};
use serde_json::{Value, json};

const KIWOOM_TOKEN: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-KIWOOM-TOKEN","return_code":0,"return_msg":"정상"}"#;
const KIWOOM_LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const KIWOOM_REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const KIS_TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN","access_token_token_expired":"2099-12-31 23:59:59","expires_in":86400}"#;
const KIS_APPROVAL: &str = r#"{"approval_key":"FAKE-KIS-APPROVAL"}"#;
const KIS_REG_OK: &str = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"0","msg_cd":"OPSP0000","output":{"key":"FAKE-NOTICE-KEY-0123456789abcdef","iv":"FAKE-NOTICE-IV-0"}}}"#;
const KIS_SEALED_NOTICE: &str = "1|H0STCNI0|001|iuyYWdVPwKIM/kqgR3a7NKBqgtadbyv7WJhccWnakXWIuOIfRgsNdD7+32QgCTDN3xaByc7BVkY7SCDcn09dsUScm0U/hT8MSERDhb+XWMOhQHN6HfkpaVHBs9DyUteqs4//5UH1DIpcuJocSeHQeQ==";

const DAY_MS: i64 = 1_765_764_000_000;

fn kiwoom_key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([11; 32])
}

fn kis_key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([22; 32])
}

fn kiwoom_account() -> BrokerAccountNo {
    BrokerAccountNo::parse("50000001").unwrap()
}

fn kis_account() -> BrokerAccountNo {
    BrokerAccountNo::parse("50012356-01").unwrap()
}

fn kiwoom_target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: kiwoom_account() }
}

fn kis_target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: kis_account() }
}

fn symbol(code: &str) -> SymbolCode {
    SymbolCode::parse(code).unwrap()
}

fn samsung() -> SymbolCode {
    symbol("005930")
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("credit-{tag}-aaaaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
}

fn order_no(text: &str) -> OrderNo {
    OrderNo::parse(text).unwrap()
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

fn body_json(call: &HttpCall) -> Value {
    serde_json::from_str(call.body.expose()).unwrap()
}

fn kiwoom_ack(number: &str) -> HttpResult {
    answer(&format!(r#"{{"ord_no":"{number}","return_code":0,"return_msg":"정상"}}"#))
}

fn kis_ack(number: &str) -> HttpResult {
    answer(&format!(r#"{{"rt_cd":"0","msg_cd":"APBK0013","output":{{"ODNO":"{number}"}}}}"#))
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

fn refusals(outputs: &[Output], key: &IdempotencyKey) -> Vec<String> {
    events(outputs)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::OrderRefusal { key: got, text } if got == key => Some(text.clone()),
            _ => None,
        })
        .collect()
}

fn query_events(outputs: &[Output], request: u64) -> Vec<(GatewayOutcome, Option<String>)> {
    events(outputs)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::AccountQueryResult { request: got, outcome, text } if *got == request => Some((outcome.clone(), text.clone())),
            _ => None,
        })
        .collect()
}

fn accepted(number: &str) -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no(number), duplicate: false } }
}

fn refused(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } }
}

fn unknown_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::Unknown, retry_at_ms: None, manual_action_required: true } }
}

fn place(target: BrokerAccountRef, sym: SymbolCode, side: OrderSide, price: u32, quantity: u32, funding: OrderFunding) -> OrderCommand {
    OrderCommand::Place { target, symbol: sym, side, venue: OrderVenue::Krx, price: OrderPrice::Limit { price }, quantity, funding }
}

fn kiwoom_credit_row(code: &str, qty: u32, loan_date: &str) -> Value {
    json!({
        "stk_cd": format!("A{code}"),
        "rmnd_qty": qty.to_string(),
        "trde_able_qty": qty.to_string(),
        "pur_pric": "70000",
        "cur_prc": "71000",
        "evltv_prft": "10000",
        "crd_tp": "03",
        "crd_loan_dt": loan_date,
    })
}

fn kiwoom_balance_body(rows: &[Value]) -> String {
    json!({ "acnt_evlt_remn_indv_tot": rows, "return_code": 0, "return_msg": "정상" }).to_string()
}

fn kis_credit_row(code: &str, qty: u32, loan_date: &str) -> Value {
    json!({
        "pdno": code,
        "hldg_qty": qty.to_string(),
        "ord_psbl_qty": qty.to_string(),
        "pchs_avg_pric": "70000",
        "prpr": "71000",
        "evlu_pfls_amt": "10000",
        "loan_amt": "500000",
        "loan_dt": loan_date,
    })
}

fn kis_balance_body(rows: &[Value]) -> String {
    json!({ "rt_cd": "0", "msg_cd": "MCA00000", "output1": rows, "output2": [] }).to_string()
}

struct Rig {
    engine: Engine,
    now: i64,
}

impl Rig {
    fn kiwoom() -> Rig {
        let mut rig = Rig { engine: Engine::new(DAY_MS), now: DAY_MS + 1_000 };
        let added = rig.command(Command::AddKey {
            id: kiwoom_key_id(),
            key: BrokerKey {
                broker: Broker::Kiwoom,
                label: "키움".to_owned(),
                app_key: SecretText::new("K-APP".to_owned()),
                app_secret: SecretText::new("K-SEC".to_owned()),
                hts_id: None,
                account_no: Some(kiwoom_account()),
            },
        });
        rig.reply(calls(&added)[0].id, answer(KIWOOM_TOKEN));
        rig.send(Input::WsOpened { key: kiwoom_key_id() });
        rig.send(Input::WsFrame { key: kiwoom_key_id(), text: KIWOOM_LOGIN_OK.to_owned() });
        rig.send(Input::WsFrame { key: kiwoom_key_id(), text: KIWOOM_REG_OK.to_owned() });
        rig
    }

    fn kis() -> Rig {
        let mut rig = Rig {
            engine: Engine::with_policy(DAY_MS, Policy { capabilities: HostCapabilities { kis: true, toss: false }, ..Policy::default() }),
            now: DAY_MS + 1_000,
        };
        let added = rig.command(Command::AddKey {
            id: kis_key_id(),
            key: BrokerKey {
                broker: Broker::Kis,
                label: "한투".to_owned(),
                app_key: SecretText::new("KIS-APP".to_owned()),
                app_secret: SecretText::new("KIS-SEC".to_owned()),
                hts_id: Some("fakeuser".to_owned()),
                account_no: Some(kis_account()),
            },
        });
        let authed = rig.reply(calls(&added)[0].id, answer(KIS_TOKEN));
        rig.reply(calls(&authed)[0].id, answer(KIS_APPROVAL));
        rig.send(Input::WsOpened { key: kis_key_id() });
        rig.send(Input::WsFrame { key: kis_key_id(), text: KIS_REG_OK.to_owned() });
        rig
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        self.now += 1;
        self.engine.step(self.now, input)
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn reply(&mut self, id: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id, result })
    }

    fn order(&mut self, tag: &str, command: OrderCommand) -> Vec<Output> {
        self.command(Command::PlaceOrder { key: idem(tag), command, confirm_high_value: false })
    }

    fn query(&mut self, request: u64, target: BrokerAccountRef, query: AccountQuery) -> Vec<Output> {
        self.command(Command::QueryAccount { request, target, query })
    }
}

fn kiwoom_buying_page(account_rate: &str, applied_rate: &str, margin_columns: bool) -> String {
    let mut page = json!({
        "stk_profa_rt": "40",
        "profa_rt": account_rate,
        "aplc_rt": applied_rate,
        "min_ord_alow_amt": "8596000",
        "min_ord_alowq": "119",
        "entr": "8596000",
        "uncla": "0",
        "return_code": 0,
        "return_msg": "정상"
    });
    if margin_columns {
        page["profa_40ord_alow_amt"] = json!("21495000");
        page["profa_40ord_alowq"] = json!("298");
        page["profa_100ord_alow_amt"] = json!("8596000");
        page["profa_100ord_alowq"] = json!("119");
    }
    page.to_string()
}

fn kiwoom_buy(rig: &mut Rig, tag: &str, quantity: u32, funding: OrderFunding) -> Vec<Output> {
    rig.order(tag, place(kiwoom_target(), samsung(), OrderSide::Buy, 72_000, quantity, funding))
}

fn kiwoom_load_buying_power(rig: &mut Rig, request: u64, page: &str) {
    let asked = rig.query(request, kiwoom_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    assert_eq!(calls(&asked)[0].api_id, "kt00011");
    rig.reply(calls(&asked)[0].id, answer(page));
}

#[test]
fn kiwoom_cash_stays_within_cash_won_even_when_margin_is_available() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));

    let over = kiwoom_buy(&mut rig, "cash-over", 200, OrderFunding::Cash);
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("cash-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let ok = kiwoom_buy(&mut rig, "cash-ok", 119, OrderFunding::Cash);
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "kt10000");
}

#[test]
fn kiwoom_cash_margin_goes_up_to_the_margin_limit_when_margin_is_available() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));

    let over = kiwoom_buy(&mut rig, "margin-over", 300, OrderFunding::CashMargin);
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("margin-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let ok = kiwoom_buy(&mut rig, "margin-ok", 200, OrderFunding::CashMargin);
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "kt10000");
    let settled = rig.reply(calls(&ok)[0].id, kiwoom_ack("0000101"));
    assert_eq!(results(&settled, &idem("margin-ok")), vec![accepted("0000101")]);
}

#[test]
fn kiwoom_cash_margin_falls_back_to_cash_won_when_margin_is_unavailable() {
    let pages = [
        ("account 100%", kiwoom_buying_page("100", "40", true)),
        ("applied 100%", kiwoom_buying_page("40", "100", true)),
        ("margin unreadable", kiwoom_buying_page("40", "35", true)),
        ("margin columns missing", kiwoom_buying_page("40", "40", false)),
    ];
    for (name, page) in pages {
        let mut rig = Rig::kiwoom();
        kiwoom_load_buying_power(&mut rig, 1, &page);

        let over = kiwoom_buy(&mut rig, "margin-over", 200, OrderFunding::CashMargin);
        assert!(calls(&over).is_empty(), "{name}");
        assert_eq!(results(&over, &idem("margin-over")), vec![refused(GatewayErrorCode::OverCashLimit)], "{name}");

        let ok = kiwoom_buy(&mut rig, "margin-ok", 119, OrderFunding::CashMargin);
        assert_eq!(calls(&ok).len(), 1, "{name}");
        assert_eq!(calls(&ok)[0].api_id, "kt10000", "{name}");
    }
}

fn kis_buying_page(cash_won: &str, margin_won: &str) -> String {
    json!({
        "rt_cd": "0",
        "msg_cd": "MCA00000",
        "output": {
            "nrcvb_buy_amt": cash_won,
            "nrcvb_buy_qty": "119",
            "max_buy_amt": margin_won,
            "max_buy_qty": "298"
        }
    })
    .to_string()
}

#[test]
fn kis_cash_margin_follows_margin_won_only_when_it_exceeds_cash_and_cash_never_does() {
    let mut rig = Rig::kis();
    let asked = rig.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    rig.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "21495000")));

    let cash_over = rig.order("kis-cash-over", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 200, OrderFunding::Cash));
    assert!(calls(&cash_over).is_empty());
    assert_eq!(results(&cash_over, &idem("kis-cash-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let over = rig.order("kis-over", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 300, OrderFunding::CashMargin));
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("kis-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let ok = rig.order("kis-ok", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 200, OrderFunding::CashMargin));
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "TTTC0012U");
    rig.reply(calls(&ok)[0].id, kis_ack("0000201"));

    let mut rig = Rig::kis();
    let asked = rig.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    rig.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "8596000")));
    let not_above_cash = rig.order("kis-flat", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 200, OrderFunding::CashMargin));
    assert!(calls(&not_above_cash).is_empty());
    assert_eq!(results(&not_above_cash, &idem("kis-flat")), vec![refused(GatewayErrorCode::OverCashLimit)]);
}

#[test]
fn kiwoom_consecutive_cash_limit_buys_enforce_remaining_cash_before_reread() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));

    let first = kiwoom_buy(&mut rig, "k-seq-1", 100, OrderFunding::Cash);
    assert_eq!(calls(&first).len(), 1);
    assert_eq!(calls(&first)[0].api_id, "kt10000");

    let while_inflight = kiwoom_buy(&mut rig, "k-seq-inflight", 30, OrderFunding::Cash);
    assert!(calls(&while_inflight).is_empty());
    assert_eq!(results(&while_inflight, &idem("k-seq-inflight")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let settled = rig.reply(calls(&first)[0].id, kiwoom_ack("0000701"));
    assert_eq!(results(&settled, &idem("k-seq-1")), vec![accepted("0000701")]);

    let second_over = kiwoom_buy(&mut rig, "k-seq-2-over", 30, OrderFunding::Cash);
    assert!(calls(&second_over).is_empty());
    assert_eq!(results(&second_over, &idem("k-seq-2-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let second_ok = kiwoom_buy(&mut rig, "k-seq-2-ok", 19, OrderFunding::Cash);
    assert_eq!(calls(&second_ok).len(), 1);
    assert_eq!(calls(&second_ok)[0].api_id, "kt10000");
    rig.reply(calls(&second_ok)[0].id, kiwoom_ack("0000702"));

    let third_over = kiwoom_buy(&mut rig, "k-seq-3-over", 1, OrderFunding::Cash);
    assert!(calls(&third_over).is_empty());
    assert_eq!(results(&third_over, &idem("k-seq-3-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);
}

#[test]
fn kis_consecutive_cash_limit_buys_enforce_remaining_cash_before_reread() {
    let mut rig = Rig::kis();
    let asked = rig.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    rig.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "21495000")));

    let first = rig.order("s-seq-1", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 100, OrderFunding::Cash));
    assert_eq!(calls(&first).len(), 1);
    assert_eq!(calls(&first)[0].api_id, "TTTC0012U");

    let while_inflight = rig.order("s-seq-inflight", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 30, OrderFunding::Cash));
    assert!(calls(&while_inflight).is_empty());
    assert_eq!(results(&while_inflight, &idem("s-seq-inflight")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let settled = rig.reply(calls(&first)[0].id, kis_ack("0000801"));
    assert_eq!(results(&settled, &idem("s-seq-1")), vec![accepted("0000801")]);

    let second_over = rig.order("s-seq-2-over", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 30, OrderFunding::Cash));
    assert!(calls(&second_over).is_empty());
    assert_eq!(results(&second_over, &idem("s-seq-2-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let second_ok = rig.order("s-seq-2-ok", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 19, OrderFunding::Cash));
    assert_eq!(calls(&second_ok).len(), 1);
    assert_eq!(calls(&second_ok)[0].api_id, "TTTC0012U");
    rig.reply(calls(&second_ok)[0].id, kis_ack("0000802"));

    let third_over = rig.order("s-seq-3-over", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 1, OrderFunding::Cash));
    assert!(calls(&third_over).is_empty());
    assert_eq!(results(&third_over, &idem("s-seq-3-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);
}

#[test]
fn kiwoom_and_kis_reread_buying_power_for_cash_buy_after_ws_notice() {
    let mut kiwoom = Rig::kiwoom();
    kiwoom_load_buying_power(&mut kiwoom, 1, &kiwoom_buying_page("40", "40", true));
    let balance_frame = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000001","9001":"A005930","930":"100","931":"72000","933":"100","10":"72000","8019":"0"}}]}"#;
    kiwoom.send(Input::WsFrame { key: kiwoom_key_id(), text: balance_frame.to_owned() });

    let blocked = kiwoom_buy(&mut kiwoom, "k-ws-over", 30, OrderFunding::Cash);
    assert_eq!(calls(&blocked).len(), 1);
    assert_eq!(calls(&blocked)[0].api_id, "kt00011");
    let shrunk_kiwoom = json!({
        "stk_profa_rt": "40",
        "profa_rt": "40",
        "aplc_rt": "40",
        "min_ord_alow_amt": "1396000",
        "min_ord_alowq": "19",
        "profa_40ord_alow_amt": "14295000",
        "profa_40ord_alowq": "198",
        "entr": "1396000",
        "uncla": "0",
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();
    let refused_out = kiwoom.reply(calls(&blocked)[0].id, answer(&shrunk_kiwoom));
    assert!(calls(&refused_out).is_empty());
    assert_eq!(results(&refused_out, &idem("k-ws-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let ok = kiwoom_buy(&mut kiwoom, "k-ws-ok", 10, OrderFunding::Cash);
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "kt10000");

    let mut kis = Rig::kis();
    let asked = kis.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    kis.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "21495000")));
    kis.send(Input::WsFrame { key: kis_key_id(), text: KIS_SEALED_NOTICE.to_owned() });

    let kis_blocked = kis.order("s-ws-over", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 30, OrderFunding::Cash));
    assert_eq!(calls(&kis_blocked).len(), 1);
    assert_eq!(calls(&kis_blocked)[0].api_id, "TTTC8908R");
    let kis_refused = kis.reply(calls(&kis_blocked)[0].id, answer(&kis_buying_page("1396000", "14295000")));
    assert!(calls(&kis_refused).is_empty());
    assert_eq!(results(&kis_refused, &idem("s-ws-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let kis_ok = kis.order("s-ws-ok", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 10, OrderFunding::Cash));
    assert_eq!(calls(&kis_ok).len(), 1);
    assert_eq!(calls(&kis_ok)[0].api_id, "TTTC0012U");
}

#[test]
fn kis_cash_limit_deducts_on_order_accept_and_rereads_after_notice() {
    let mut rig = Rig::kis();
    let buyable = kis_buying_page("8596000", "21495000");
    let asked = rig.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    rig.reply(calls(&asked)[0].id, answer(&buyable));

    let ok = rig.order("kis-ok", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 100, OrderFunding::Cash));
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "TTTC0012U");
    rig.reply(calls(&ok)[0].id, kis_ack("0000201"));

    let after_accept = rig.order("kis-after", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 300, OrderFunding::Cash));
    assert!(calls(&after_accept).is_empty());
    assert_eq!(results(&after_accept, &idem("kis-after")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let asked = rig.query(2, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    rig.reply(calls(&asked)[0].id, answer(&buyable));
    rig.send(Input::WsFrame { key: kis_key_id(), text: KIS_SEALED_NOTICE.to_owned() });

    let after_notice = rig.order("kis-notice", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 300, OrderFunding::Cash));
    assert_eq!(calls(&after_notice).len(), 1);
    assert_eq!(calls(&after_notice)[0].api_id, "TTTC8908R");
    let refreshed = rig.reply(calls(&after_notice)[0].id, answer(&kis_buying_page("25000000", "25000000")));
    assert_eq!(calls(&refreshed).len(), 1);
    assert_eq!(calls(&refreshed)[0].api_id, "TTTC0012U");
    let settled = rig.reply(calls(&refreshed)[0].id, kis_ack("0000202"));
    assert_eq!(results(&settled, &idem("kis-notice")), vec![accepted("0000202")]);
}

#[test]
fn kiwoom_buying_power_cache_refreshes_on_balance_event_and_ws_disconnect() {
    let mut rig = Rig::kiwoom();
    let buyable = json!({
        "profa_rt": "100",
        "aplc_rt": "100",
        "min_ord_alow_amt": "1000000",
        "min_ord_alowq": "14",
        "entr": "1000000",
        "uncla": "0",
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();
    let expanded = json!({
        "profa_rt": "100",
        "aplc_rt": "100",
        "min_ord_alow_amt": "2000000",
        "min_ord_alowq": "28",
        "entr": "2000000",
        "uncla": "0",
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();
    let asked = rig.query(1, kiwoom_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 });
    rig.reply(calls(&asked)[0].id, answer(&buyable));

    let balance_frame = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000001","9001":"A005930","930":"10","931":"70000","933":"10","10":"71000","8019":"10000"}}]}"#;
    rig.send(Input::WsFrame { key: kiwoom_key_id(), text: balance_frame.to_owned() });

    let after_balance = rig.order("after-bal", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 20, OrderFunding::Cash));
    assert_eq!(calls(&after_balance).len(), 1);
    assert_eq!(calls(&after_balance)[0].api_id, "kt00011");
    let sent_after_balance = rig.reply(calls(&after_balance)[0].id, answer(&expanded));
    assert_eq!(calls(&sent_after_balance).len(), 1);
    assert_eq!(calls(&sent_after_balance)[0].api_id, "kt10000");
    let settled = rig.reply(calls(&sent_after_balance)[0].id, kiwoom_ack("0000301"));
    assert_eq!(results(&settled, &idem("after-bal")), vec![accepted("0000301")]);

    let asked = rig.query(2, kiwoom_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 });
    rig.reply(calls(&asked)[0].id, answer(&buyable));
    rig.send(Input::WsClosed { key: kiwoom_key_id() });

    let after_close = rig.order("after-close", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 20, OrderFunding::Cash));
    assert_eq!(calls(&after_close).len(), 1);
    assert_eq!(calls(&after_close)[0].api_id, "kt00011");
    let still_short = rig.reply(calls(&after_close)[0].id, answer(&buyable));
    assert!(calls(&still_short).is_empty());
    assert_eq!(results(&still_short, &idem("after-close")), vec![refused(GatewayErrorCode::OverCashLimit)]);
}

#[test]
fn rejected_and_failed_cash_buy_release_in_flight_reservation() {
    let mut kiwoom = Rig::kiwoom();
    kiwoom_load_buying_power(&mut kiwoom, 1, &kiwoom_buying_page("40", "40", true));

    let first = kiwoom_buy(&mut kiwoom, "k-rej-1", 100, OrderFunding::Cash);
    assert_eq!(calls(&first).len(), 1);
    assert_eq!(calls(&first)[0].api_id, "kt10000");

    let blocked = kiwoom_buy(&mut kiwoom, "k-rej-mid", 30, OrderFunding::Cash);
    assert!(calls(&blocked).is_empty());
    assert_eq!(results(&blocked, &idem("k-rej-mid")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let rejected = r#"{"return_code":20,"return_msg":"[2000](500001:주문 거절)"}"#;
    let out = kiwoom.reply(calls(&first)[0].id, answer(rejected));
    assert_eq!(results(&out, &idem("k-rej-1")), vec![refused(GatewayErrorCode::BusinessRejected)]);

    let retry = kiwoom_buy(&mut kiwoom, "k-rej-2", 100, OrderFunding::Cash);
    assert_eq!(calls(&retry).len(), 1);
    assert_eq!(calls(&retry)[0].api_id, "kt10000");

    let mut kis = Rig::kis();
    let asked = kis.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    kis.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "21495000")));

    let kis_first = kis.order("s-fail-1", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 100, OrderFunding::Cash));
    assert_eq!(calls(&kis_first).len(), 1);
    assert_eq!(calls(&kis_first)[0].api_id, "TTTC0012U");

    let kis_blocked = kis.order("s-fail-mid", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 30, OrderFunding::Cash));
    assert!(calls(&kis_blocked).is_empty());
    assert_eq!(results(&kis_blocked, &idem("s-fail-mid")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let failed = kis.reply(calls(&kis_first)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(results(&failed, &idem("s-fail-1")), vec![refused(GatewayErrorCode::BrokerUnavailable)]);

    let kis_retry = kis.order("s-fail-2", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 100, OrderFunding::Cash));
    assert_eq!(calls(&kis_retry).len(), 1);
    assert_eq!(calls(&kis_retry)[0].api_id, "TTTC0012U");
}

#[test]
fn stale_buying_power_reply_after_accepted_buy_does_not_overwrite_deducted_cash() {
    let mut rig = Rig::kiwoom();
    let page = kiwoom_buying_page("40", "40", true);
    kiwoom_load_buying_power(&mut rig, 1, &page);

    let stale_query = rig.query(2, kiwoom_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    assert_eq!(calls(&stale_query).len(), 1);
    assert_eq!(calls(&stale_query)[0].api_id, "kt00011");

    let first = kiwoom_buy(&mut rig, "k-stale-1", 100, OrderFunding::Cash);
    assert_eq!(calls(&first).len(), 1);
    rig.reply(calls(&first)[0].id, kiwoom_ack("0000901"));

    let query_done = rig.reply(calls(&stale_query)[0].id, answer(&page));
    assert!(matches!(query_events(&query_done, 2)[0].0, GatewayOutcome::Ok { reply: GatewayReply::BuyingPower { .. } }));

    let over = kiwoom_buy(&mut rig, "k-stale-over", 30, OrderFunding::Cash);
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("k-stale-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let ok = kiwoom_buy(&mut rig, "k-stale-ok", 19, OrderFunding::Cash);
    assert_eq!(calls(&ok).len(), 1);
    assert_eq!(calls(&ok)[0].api_id, "kt10000");
}

#[test]
fn pre_order_cash_limit_check_failure_refuses_unsent_instead_of_sending() {
    let mut kiwoom = Rig::kiwoom();
    kiwoom_load_buying_power(&mut kiwoom, 1, &kiwoom_buying_page("40", "40", true));
    let balance_frame = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000001","9001":"A005930","930":"10","931":"72000","933":"10","10":"72000","8019":"0"}}]}"#;
    kiwoom.send(Input::WsFrame { key: kiwoom_key_id(), text: balance_frame.to_owned() });

    let pending = kiwoom_buy(&mut kiwoom, "k-check-fail", 10, OrderFunding::Cash);
    assert_eq!(calls(&pending).len(), 1);
    assert_eq!(calls(&pending)[0].api_id, "kt00011");
    let failed = kiwoom.reply(calls(&pending)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert!(calls(&failed).is_empty());
    assert_eq!(results(&failed, &idem("k-check-fail")), vec![refused(GatewayErrorCode::BrokerUnavailable)]);

    let mut kis = Rig::kis();
    let asked = kis.query(1, kis_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 72_000 });
    kis.reply(calls(&asked)[0].id, answer(&kis_buying_page("8596000", "21495000")));
    kis.send(Input::WsFrame { key: kis_key_id(), text: KIS_SEALED_NOTICE.to_owned() });

    let kis_pending = kis.order("s-check-fail", place(kis_target(), samsung(), OrderSide::Buy, 72_000, 10, OrderFunding::Cash));
    assert_eq!(calls(&kis_pending).len(), 1);
    assert_eq!(calls(&kis_pending)[0].api_id, "TTTC8908R");
    let rejected = r#"{"rt_cd":"1","msg_cd":"APBK0919","msg1":"조회 실패"}"#;
    let kis_failed = kis.reply(calls(&kis_pending)[0].id, answer(rejected));
    assert!(calls(&kis_failed).is_empty());
    assert_eq!(results(&kis_failed, &idem("s-check-fail")), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn accepted_cancel_marks_deducted_buying_power_for_refresh_before_next_cash_buy() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));

    let first = kiwoom_buy(&mut rig, "k-cx-buy-1", 100, OrderFunding::Cash);
    rig.reply(calls(&first)[0].id, kiwoom_ack("0000901"));

    let cancel = rig.order("k-cx-1", OrderCommand::Cancel { target: kiwoom_target(), symbol: samsung(), original_order_no: order_no("0000901"), quantity: None });
    assert_eq!(calls(&cancel)[0].api_id, "ka10075");
    let open_orders = json!({
        "oso": [{"ord_no": "0000901", "stk_cd": "005930", "ord_qty": "100", "ord_pric": "72000", "oso_qty": "100", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "093000", "stex_tp": "1"}],
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();
    let cancel_sent = rig.reply(calls(&cancel)[0].id, answer(&open_orders));
    assert_eq!(calls(&cancel_sent)[0].api_id, "kt10003");
    rig.reply(calls(&cancel_sent)[0].id, kiwoom_ack("0000902"));

    let next_buy = kiwoom_buy(&mut rig, "k-cx-buy-2", 100, OrderFunding::Cash);
    assert_eq!(calls(&next_buy).len(), 1);
    assert_eq!(calls(&next_buy)[0].api_id, "kt00011");
    let sent = rig.reply(calls(&next_buy)[0].id, answer(&kiwoom_buying_page("40", "40", true)));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!(calls(&sent)[0].api_id, "kt10000");
}

#[test]
fn kiwoom_routes_cash_and_credit_buy_and_single_lot_credit_sell_to_distinct_endpoints() {
    let mut rig = Rig::kiwoom();

    let cash = rig.order("k-cash", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 3, OrderFunding::Cash));
    assert_eq!((calls(&cash)[0].api_id.as_str(), calls(&cash)[0].path.as_str()), ("kt10000", "/api/dostk/ordr"));
    rig.reply(calls(&cash)[0].id, kiwoom_ack("0001001"));

    let credit_buy = rig.order("k-cr-buy", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 3, OrderFunding::Credit));
    assert_eq!((calls(&credit_buy)[0].api_id.as_str(), calls(&credit_buy)[0].path.as_str()), ("kt10006", "/api/dostk/crdordr"));
    let out = rig.reply(calls(&credit_buy)[0].id, kiwoom_ack("0001002"));
    assert_eq!(results(&out, &idem("k-cr-buy")), vec![accepted("0001002")]);

    let credit_sell = rig.order("k-cr-sell", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 5, OrderFunding::Credit));
    assert_eq!(calls(&credit_sell).len(), 1);
    assert_eq!(calls(&credit_sell)[0].api_id, "kt00018");
    let holdings = kiwoom_balance_body(&[kiwoom_credit_row("005930", 10, "20261205")]);
    let sent = rig.reply(calls(&credit_sell)[0].id, answer(&holdings));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!((calls(&sent)[0].api_id.as_str(), calls(&sent)[0].path.as_str()), ("kt10007", "/api/dostk/crdordr"));
    let body = body_json(calls(&sent)[0]);
    assert_eq!((body["crd_deal_tp"].as_str(), body["crd_loan_dt"].as_str(), body["ord_qty"].as_str()), (Some("33"), Some("20261205"), Some("5")));
    let done = rig.reply(calls(&sent)[0].id, kiwoom_ack("0001003"));
    assert_eq!(results(&done, &idem("k-cr-sell")), vec![accepted("0001003")]);
}

#[test]
fn kis_routes_cash_and_credit_buy_and_single_lot_credit_sell_and_tags_credit_open_orders() {
    let mut rig = Rig::kis();
    let expected_today = kst_day_text(rig.now + 2);

    let cash = rig.order("s-cash", place(kis_target(), samsung(), OrderSide::Buy, 70_000, 3, OrderFunding::Cash));
    assert_eq!((calls(&cash)[0].api_id.as_str(), calls(&cash)[0].path.as_str()), ("TTTC0012U", "/uapi/domestic-stock/v1/trading/order-cash"));
    rig.reply(calls(&cash)[0].id, kis_ack("0002001"));

    let credit_buy = rig.order("s-cr-buy", place(kis_target(), samsung(), OrderSide::Buy, 70_000, 3, OrderFunding::Credit));
    assert_eq!((calls(&credit_buy)[0].api_id.as_str(), calls(&credit_buy)[0].path.as_str()), ("TTTC0052U", "/uapi/domestic-stock/v1/trading/order-credit"));
    let body = body_json(calls(&credit_buy)[0]);
    assert_eq!((body["CRDT_TYPE"].as_str(), body["LOAN_DT"].as_str()), (Some("21"), Some(expected_today.as_str())));
    rig.reply(calls(&credit_buy)[0].id, kis_ack("0002002"));

    let credit_sell = rig.order("s-cr-sell", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 4, OrderFunding::Credit));
    assert_eq!(calls(&credit_sell)[0].api_id, "TTTC8434R");
    let sent = rig.reply(calls(&credit_sell)[0].id, answer(&kis_balance_body(&[kis_credit_row("005930", 10, "20261205")])));
    assert_eq!((calls(&sent)[0].api_id.as_str(), calls(&sent)[0].path.as_str()), ("TTTC0051U", "/uapi/domestic-stock/v1/trading/order-credit"));
    let body = body_json(calls(&sent)[0]);
    assert_eq!((body["CRDT_TYPE"].as_str(), body["LOAN_DT"].as_str(), body["ORD_QTY"].as_str()), (Some("25"), Some("20261205"), Some("4")));
    rig.reply(calls(&sent)[0].id, kis_ack("0002003"));

    let open = rig.query(10, kis_target(), AccountQuery::OpenOrders);
    let open_body = json!({
        "rt_cd": "0",
        "msg_cd": "MCA00000",
        "output": [
            {"odno": "0002001", "pdno": "005930", "sll_buy_dvsn_cd": "02", "ord_dvsn_cd": "00", "ord_qty": "3", "psbl_qty": "3", "ord_unpr": "70000", "ord_tmd": "093000", "ord_gno_brno": "91252", "excg_id_dvsn_cd": "KRX"},
            {"odno": "0002002", "pdno": "005930", "sll_buy_dvsn_cd": "02", "ord_dvsn_cd": "00", "ord_qty": "3", "psbl_qty": "3", "ord_unpr": "70000", "ord_tmd": "093001", "ord_gno_brno": "91252", "excg_id_dvsn_cd": "KRX"},
            {"odno": "0002003", "pdno": "005930", "sll_buy_dvsn_cd": "01", "ord_dvsn_cd": "00", "ord_qty": "4", "psbl_qty": "4", "ord_unpr": "71000", "ord_tmd": "093002", "ord_gno_brno": "91252", "excg_id_dvsn_cd": "KRX"},
            {"odno": "0002999", "pdno": "005930", "sll_buy_dvsn_cd": "02", "ord_dvsn_cd": "00", "ord_qty": "1", "psbl_qty": "1", "ord_unpr": "70000", "ord_tmd": "093003", "ord_gno_brno": "91252", "excg_id_dvsn_cd": "KRX"}
        ]
    })
    .to_string();
    let listed = rig.reply(calls(&open)[0].id, answer(&open_body));
    let (GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items } }, None) = &query_events(&listed, 10)[0] else {
        panic!("open orders reply expected");
    };
    let flags: Vec<(&str, bool)> = items.iter().map(|item| (item.order_no.as_str(), item.credit)).collect();
    assert_eq!(flags, vec![("0002001", false), ("0002002", true), ("0002003", true), ("0002999", false)]);
}

#[test]
fn kiwoom_multi_lot_credit_sell_uses_combined_when_account_has_at_most_five_credit_rows() {
    let mut rig = Rig::kiwoom();
    let started = rig.order("k-comb", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 80, OrderFunding::Credit));
    let holdings = kiwoom_balance_body(&[
        kiwoom_credit_row("005930", 50, "20261205"),
        kiwoom_credit_row("005930", 50, "20261201"),
        kiwoom_credit_row("000660", 10, "20261201"),
        kiwoom_credit_row("035420", 10, "20261202"),
        kiwoom_credit_row("035720", 10, "20261203"),
    ]);
    let sent = rig.reply(calls(&started)[0].id, answer(&holdings));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!(calls(&sent)[0].api_id, "kt10007");
    let body = body_json(calls(&sent)[0]);
    assert_eq!((body["crd_deal_tp"].as_str(), body["crd_loan_dt"].as_str(), body["ord_qty"].as_str()), (Some("99"), Some("99991231"), Some("80")));
    let done = rig.reply(calls(&sent)[0].id, kiwoom_ack("0003001"));
    assert_eq!(results(&done, &idem("k-comb")), vec![accepted("0003001")]);
}

#[test]
fn kiwoom_multi_lot_credit_sell_splits_oldest_first_when_account_has_more_than_five_credit_rows() {
    let mut rig = Rig::kiwoom();
    let started = rig.order("k-split6", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 70, OrderFunding::Credit));
    let holdings = kiwoom_balance_body(&[
        kiwoom_credit_row("005930", 50, "20261205"),
        kiwoom_credit_row("005930", 40, "20261201"),
        kiwoom_credit_row("000660", 10, "20261201"),
        kiwoom_credit_row("035420", 10, "20261202"),
        kiwoom_credit_row("035720", 10, "20261203"),
        kiwoom_credit_row("051910", 10, "20261204"),
    ]);
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    assert_eq!(calls(&leg1).len(), 1);
    assert_eq!(calls(&leg1)[0].api_id, "kt10007");
    assert_eq!(calls(&leg1)[0].order_key, Some(idem("k-split6")));
    let body1 = body_json(calls(&leg1)[0]);
    assert_eq!((body1["crd_deal_tp"].as_str(), body1["crd_loan_dt"].as_str(), body1["ord_qty"].as_str()), (Some("33"), Some("20261201"), Some("40")));

    let leg2 = rig.reply(calls(&leg1)[0].id, kiwoom_ack("0003101"));
    assert!(results(&leg2, &idem("k-split6")).is_empty());
    assert_eq!(calls(&leg2).len(), 1);
    assert_eq!(calls(&leg2)[0].api_id, "kt10007");
    assert_eq!(calls(&leg2)[0].order_key, None);
    let body2 = body_json(calls(&leg2)[0]);
    assert_eq!((body2["crd_deal_tp"].as_str(), body2["crd_loan_dt"].as_str(), body2["ord_qty"].as_str()), (Some("33"), Some("20261205"), Some("30")));

    let done = rig.reply(calls(&leg2)[0].id, kiwoom_ack("0003102"));
    assert!(calls(&done).is_empty());
    assert_eq!(results(&done, &idem("k-split6")), vec![accepted("0003101")]);
}

#[test]
fn kiwoom_combined_credit_sell_clear_rejection_falls_back_to_oldest_first_split() {
    let mut rig = Rig::kiwoom();
    let started = rig.order("k-fallback", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 70, OrderFunding::Credit));
    let holdings = kiwoom_balance_body(&[
        kiwoom_credit_row("005930", 50, "20261205"),
        kiwoom_credit_row("005930", 40, "20261201"),
    ]);
    let combined = rig.reply(calls(&started)[0].id, answer(&holdings));
    assert_eq!(body_json(calls(&combined)[0])["crd_deal_tp"].as_str(), Some("99"));

    let rejected = r#"{"return_code":20,"return_msg":"[2000](500001:융자합 매도 불가)"}"#;
    let leg1 = rig.reply(calls(&combined)[0].id, answer(rejected));
    assert!(results(&leg1, &idem("k-fallback")).is_empty());
    assert_eq!(calls(&leg1).len(), 1);
    assert_eq!(calls(&leg1)[0].api_id, "kt10007");
    assert_eq!(calls(&leg1)[0].order_key, None);
    let body1 = body_json(calls(&leg1)[0]);
    assert_eq!((body1["crd_deal_tp"].as_str(), body1["crd_loan_dt"].as_str(), body1["ord_qty"].as_str()), (Some("33"), Some("20261201"), Some("40")));

    let leg2 = rig.reply(calls(&leg1)[0].id, kiwoom_ack("0003201"));
    assert_eq!(calls(&leg2).len(), 1);
    let body2 = body_json(calls(&leg2)[0]);
    assert_eq!((body2["crd_deal_tp"].as_str(), body2["crd_loan_dt"].as_str(), body2["ord_qty"].as_str()), (Some("33"), Some("20261205"), Some("30")));

    let done = rig.reply(calls(&leg2)[0].id, kiwoom_ack("0003202"));
    assert_eq!(results(&done, &idem("k-fallback")), vec![accepted("0003201")]);
}

#[test]
fn kiwoom_combined_credit_sell_unknown_never_falls_back_and_holds_unresolved() {
    let mut rig = Rig::kiwoom();
    let started = rig.order("k-comb-unk", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 70, OrderFunding::Credit));
    let holdings = kiwoom_balance_body(&[
        kiwoom_credit_row("005930", 50, "20261205"),
        kiwoom_credit_row("005930", 40, "20261201"),
    ]);
    let combined = rig.reply(calls(&started)[0].id, answer(&holdings));
    assert_eq!(body_json(calls(&combined)[0])["crd_deal_tp"].as_str(), Some("99"));

    let out = rig.reply(calls(&combined)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&out).is_empty());
    assert!(events(&out).iter().any(|event| *event == &EngineEvent::OrderUnresolved { key: idem("k-comb-unk") }));
    assert_eq!(results(&out, &idem("k-comb-unk")), vec![unknown_outcome()]);
}

#[test]
fn credit_sell_refuses_unsent_when_loan_date_missing_or_sellable_quantity_short() {
    let mut rig = Rig::kiwoom();

    let missing = rig.order("k-nodate", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 5, OrderFunding::Credit));
    let no_date_holdings = kiwoom_balance_body(&[kiwoom_credit_row("005930", 10, "")]);
    let out = rig.reply(calls(&missing)[0].id, answer(&no_date_holdings));
    assert!(calls(&out).is_empty());
    assert_eq!(refusals(&out, &idem("k-nodate")), vec!["신용 대출일을 확인할 수 없습니다".to_owned()]);
    assert_eq!(results(&out, &idem("k-nodate")), vec![refused(GatewayErrorCode::BusinessRejected)]);

    let short = rig.order("k-short", place(kiwoom_target(), samsung(), OrderSide::Sell, 71_000, 15, OrderFunding::Credit));
    let short_holdings = kiwoom_balance_body(&[kiwoom_credit_row("005930", 10, "20261201")]);
    let out = rig.reply(calls(&short)[0].id, answer(&short_holdings));
    assert!(calls(&out).is_empty());
    assert_eq!(refusals(&out, &idem("k-short")), vec!["신용 매도 가능 수량이 부족합니다".to_owned()]);
    assert_eq!(results(&out, &idem("k-short")), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn kis_multi_lot_credit_sell_splits_oldest_first_and_settles_accepted() {
    let mut rig = Rig::kis();
    let started = rig.order("s-split", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 80, OrderFunding::Credit));
    let holdings = kis_balance_body(&[
        kis_credit_row("005930", 50, "20261208"),
        kis_credit_row("005930", 50, "20261202"),
    ]);
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    assert_eq!(calls(&leg1).len(), 1);
    assert_eq!(calls(&leg1)[0].api_id, "TTTC0051U");
    let body1 = body_json(calls(&leg1)[0]);
    assert_eq!((body1["CRDT_TYPE"].as_str(), body1["LOAN_DT"].as_str(), body1["ORD_QTY"].as_str()), (Some("25"), Some("20261202"), Some("50")));

    let leg2 = rig.reply(calls(&leg1)[0].id, kis_ack("0004001"));
    assert_eq!(calls(&leg2).len(), 1);
    assert_eq!(calls(&leg2)[0].api_id, "TTTC0051U");
    let body2 = body_json(calls(&leg2)[0]);
    assert_eq!((body2["CRDT_TYPE"].as_str(), body2["LOAN_DT"].as_str(), body2["ORD_QTY"].as_str()), (Some("25"), Some("20261208"), Some("30")));

    let done = rig.reply(calls(&leg2)[0].id, kis_ack("0004002"));
    assert!(calls(&done).is_empty());
    assert_eq!(results(&done, &idem("s-split")), vec![accepted("0004001")]);
}

#[test]
fn kis_multi_lot_credit_sell_partial_rejection_emits_refusal_summary_and_settles_accepted() {
    let mut rig = Rig::kis();
    let started = rig.order("s-partial", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 80, OrderFunding::Credit));
    let holdings = kis_balance_body(&[
        kis_credit_row("005930", 50, "20261202"),
        kis_credit_row("005930", 50, "20261208"),
    ]);
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    let leg2 = rig.reply(calls(&leg1)[0].id, kis_ack("0004101"));
    let rejected = r#"{"rt_cd":"1","msg_cd":"APBK0919","msg1":"대출일 잔고 부족"}"#;
    let done = rig.reply(calls(&leg2)[0].id, answer(rejected));
    assert!(calls(&done).is_empty());
    let notes = refusals(&done, &idem("s-partial"));
    assert_eq!(notes.len(), 1);
    assert!(notes[0].contains("50주") && notes[0].contains("30주") && notes[0].contains("대출일 잔고 부족"), "{}", notes[0]);
    assert_eq!(results(&done, &idem("s-partial")), vec![accepted("0004101")]);
}

#[test]
fn kis_multi_lot_credit_sell_unknown_stops_immediately_and_holds_unresolved() {
    let mut rig = Rig::kis();
    let holdings = kis_balance_body(&[
        kis_credit_row("005930", 40, "20261201"),
        kis_credit_row("005930", 30, "20261203"),
        kis_credit_row("005930", 30, "20261205"),
    ]);
    let started = rig.order("s-unk-leg2", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 90, OrderFunding::Credit));
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    let leg2 = rig.reply(calls(&leg1)[0].id, kis_ack("0004201"));
    let out = rig.reply(calls(&leg2)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&out).is_empty());
    let notes = refusals(&out, &idem("s-unk-leg2"));
    assert_eq!(notes.len(), 1);
    assert!(notes[0].contains("40주") && notes[0].contains("50주"), "{}", notes[0]);
    assert!(events(&out).iter().any(|event| *event == &EngineEvent::OrderUnresolved { key: idem("s-unk-leg2") }));
    assert_eq!(results(&out, &idem("s-unk-leg2")), vec![unknown_outcome()]);

    let mut rig2 = Rig::kis();
    let started = rig2.order("s-unk-leg1", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 90, OrderFunding::Credit));
    let leg1 = rig2.reply(calls(&started)[0].id, answer(&holdings));
    let out = rig2.reply(calls(&leg1)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&out).is_empty());
    assert!(refusals(&out, &idem("s-unk-leg1")).is_empty());
    assert!(events(&out).iter().any(|event| *event == &EngineEvent::OrderUnresolved { key: idem("s-unk-leg1") }));
    assert_eq!(results(&out, &idem("s-unk-leg1")), vec![unknown_outcome()]);
}

#[test]
fn kiwoom_amend_and_cancel_follow_origin_credit_flag_and_never_retry_opposite_on_rejection() {
    let mut rig = Rig::kiwoom();
    let open_orders = json!({
        "oso": [
            {"ord_no": "0005001", "stk_cd": "005930", "ord_qty": "5", "ord_pric": "70000", "oso_qty": "5", "io_tp_nm": "+매수신용", "trde_tp": "보통", "tm": "093000", "stex_tp": "1"},
            {"ord_no": "0005002", "stk_cd": "005930", "ord_qty": "5", "ord_pric": "70000", "oso_qty": "5", "io_tp_nm": "+매수", "trde_tp": "보통", "tm": "093001", "stex_tp": "1"}
        ],
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();

    let cancel_credit = rig.order("cx-cr", OrderCommand::Cancel { target: kiwoom_target(), symbol: samsung(), original_order_no: order_no("0005001"), quantity: None });
    assert_eq!(calls(&cancel_credit)[0].api_id, "ka10075");
    let sent = rig.reply(calls(&cancel_credit)[0].id, answer(&open_orders));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!((calls(&sent)[0].api_id.as_str(), calls(&sent)[0].path.as_str()), ("kt10009", "/api/dostk/crdordr"));
    let rejected = r#"{"return_code":20,"return_msg":"[2000](500002:정정취소 가능 수량 없음)"}"#;
    let out = rig.reply(calls(&sent)[0].id, answer(rejected));
    assert!(calls(&out).is_empty());
    assert_eq!(refusals(&out, &idem("cx-cr")), vec!["정정취소 가능 수량 없음".to_owned()]);
    assert_eq!(results(&out, &idem("cx-cr")), vec![refused(GatewayErrorCode::BusinessRejected)]);

    let amend_credit = rig.order("am-cr", OrderCommand::Amend { target: kiwoom_target(), symbol: samsung(), original_order_no: order_no("0005001"), price: OrderPrice::Limit { price: 70_500 }, quantity: 5 });
    assert_eq!(calls(&amend_credit)[0].api_id, "ka10075");
    let sent = rig.reply(calls(&amend_credit)[0].id, answer(&open_orders));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!((calls(&sent)[0].api_id.as_str(), calls(&sent)[0].path.as_str()), ("kt10008", "/api/dostk/crdordr"));
    let out = rig.reply(calls(&sent)[0].id, kiwoom_ack("0005010"));
    assert_eq!(results(&out, &idem("am-cr")), vec![accepted("0005010")]);

    let cancel_cash = rig.order("cx-ca", OrderCommand::Cancel { target: kiwoom_target(), symbol: samsung(), original_order_no: order_no("0005002"), quantity: None });
    assert_eq!(calls(&cancel_cash).len(), 1);
    assert_eq!((calls(&cancel_cash)[0].api_id.as_str(), calls(&cancel_cash)[0].path.as_str()), ("kt10003", "/api/dostk/ordr"));
    let out = rig.reply(calls(&cancel_cash)[0].id, answer(rejected));
    assert!(calls(&out).is_empty());
    assert_eq!(refusals(&out, &idem("cx-ca")), vec!["정정취소 가능 수량 없음".to_owned()]);
    assert_eq!(results(&out, &idem("cx-ca")), vec![refused(GatewayErrorCode::BusinessRejected)]);

    let amend_cash = rig.order("am-ca", OrderCommand::Amend { target: kiwoom_target(), symbol: samsung(), original_order_no: order_no("0005002"), price: OrderPrice::Limit { price: 70_500 }, quantity: 5 });
    assert_eq!(calls(&amend_cash)[0].api_id, "ka10075");
    let sent = rig.reply(calls(&amend_cash)[0].id, answer(&open_orders));
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!((calls(&sent)[0].api_id.as_str(), calls(&sent)[0].path.as_str()), ("kt10002", "/api/dostk/ordr"));
    let out = rig.reply(calls(&sent)[0].id, kiwoom_ack("0005011"));
    assert_eq!(results(&out, &idem("am-ca")), vec![accepted("0005011")]);
}

#[test]
fn kiwoom_credit_buying_power_chains_kt00012_and_kt20017_and_blocks_ineligible_credit_buy() {
    let mut rig = Rig::kiwoom();

    let power_body = json!({
        "stk_assr_rt_nm": "45%",
        "min_amt": "14000000",
        "min_qty": "200",
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();

    let asked = rig.query(1, kiwoom_target(), AccountQuery::CreditBuyingPower { symbol: samsung(), price: 70_000 });
    assert_eq!(calls(&asked).len(), 1);
    assert_eq!(calls(&asked)[0].api_id, "kt00012");
    let chained = rig.reply(calls(&asked)[0].id, answer(&power_body));
    assert!(query_events(&chained, 1).is_empty());
    assert_eq!(calls(&chained).len(), 1);
    assert_eq!((calls(&chained)[0].api_id.as_str(), calls(&chained)[0].path.as_str()), ("kt20017", "/api/dostk/stkinfo"));
    let eligible_body = r#"{"crd_alow_yn":"< A군 신용융자 가능 >","return_code":0,"return_msg":"정상"}"#;
    let done = rig.reply(calls(&chained)[0].id, answer(eligible_body));
    assert_eq!(
        query_events(&done, 1),
        vec![(
            GatewayOutcome::Ok {
                reply: GatewayReply::CreditBuyingPower {
                    power: CreditBuyingPower { eligible: true, amount_won: 14_000_000, quantity: 200, deposit_rate_centi: Some(4_500), reason: None }
                }
            },
            None,
        )]
    );

    let over = rig.order("cr-over", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 201, OrderFunding::Credit));
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("cr-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let sk = symbol("000660");
    let asked2 = rig.query(2, kiwoom_target(), AccountQuery::CreditBuyingPower { symbol: sk.clone(), price: 180_000 });
    let chained2 = rig.reply(calls(&asked2)[0].id, answer(&power_body));
    let ineligible_body = r#"{"crd_alow_yn":"신용융자 불가","return_code":0,"return_msg":"정상"}"#;
    let done2 = rig.reply(calls(&chained2)[0].id, answer(ineligible_body));
    assert_eq!(
        query_events(&done2, 2),
        vec![(
            GatewayOutcome::Ok {
                reply: GatewayReply::CreditBuyingPower {
                    power: CreditBuyingPower { eligible: false, amount_won: 0, quantity: 0, deposit_rate_centi: Some(4_500), reason: Some("신용융자 불가".to_owned()) }
                }
            },
            None,
        )]
    );

    let blocked = rig.order("cr-inelig", place(kiwoom_target(), sk, OrderSide::Buy, 180_000, 1, OrderFunding::Credit));
    assert!(calls(&blocked).is_empty());
    assert_eq!(refusals(&blocked, &idem("cr-inelig")), vec!["신용융자 불가".to_owned()]);
    assert_eq!(results(&blocked, &idem("cr-inelig")), vec![refused(GatewayErrorCode::BusinessRejected)]);
}

#[test]
fn kiwoom_kt00012_rejection_propagates_text_skips_kt20017_and_leaves_cash_unaffected() {
    let mut rig = Rig::kiwoom();

    let asked = rig.query(1, kiwoom_target(), AccountQuery::CreditBuyingPower { symbol: samsung(), price: 70_000 });
    assert_eq!(calls(&asked)[0].api_id, "kt00012");
    let rejected = r#"{"return_code":20,"return_msg":"[2000](503721:신용계좌 전용 조회입니다)"}"#;
    let out = rig.reply(calls(&asked)[0].id, answer(rejected));
    assert!(calls(&out).is_empty());
    assert_eq!(query_events(&out, 1), vec![(refused(GatewayErrorCode::BusinessRejected), Some("신용계좌 전용 조회입니다".to_owned()))]);

    let cash_power = rig.query(2, kiwoom_target(), AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 });
    assert_eq!(calls(&cash_power)[0].api_id, "kt00011");
    let buyable = json!({
        "profa_rt": "100",
        "aplc_rt": "100",
        "min_ord_alow_amt": "5000000",
        "min_ord_alowq": "71",
        "entr": "5000000",
        "uncla": "0",
        "return_code": 0,
        "return_msg": "정상"
    })
    .to_string();
    let cash_done = rig.reply(calls(&cash_power)[0].id, answer(&buyable));
    assert!(matches!(query_events(&cash_done, 2)[0].0, GatewayOutcome::Ok { reply: GatewayReply::BuyingPower { .. } }));

    let cash_order = rig.order("cash-ok", place(kiwoom_target(), samsung(), OrderSide::Buy, 70_000, 10, OrderFunding::Cash));
    assert_eq!(calls(&cash_order)[0].api_id, "kt10000");
    let settled = rig.reply(calls(&cash_order)[0].id, kiwoom_ack("0006001"));
    assert_eq!(results(&settled, &idem("cash-ok")), vec![accepted("0006001")]);
}

#[test]
fn kis_credit_buying_power_parses_limit_and_propagates_rejection_message() {
    let mut rig = Rig::kis();

    let asked = rig.query(1, kis_target(), AccountQuery::CreditBuyingPower { symbol: samsung(), price: 70_000 });
    assert_eq!(calls(&asked)[0].api_id, "TTTC8909R");
    let ok_body = json!({
        "rt_cd": "0",
        "msg_cd": "MCA00000",
        "output": {
            "max_buy_amt": "10000000",
            "max_buy_qty": "142",
            "ord_psbl_cash": "5000000"
        }
    })
    .to_string();
    let done = rig.reply(calls(&asked)[0].id, answer(&ok_body));
    assert_eq!(
        query_events(&done, 1),
        vec![(
            GatewayOutcome::Ok {
                reply: GatewayReply::CreditBuyingPower {
                    power: CreditBuyingPower { eligible: true, amount_won: 10_000_000, quantity: 142, deposit_rate_centi: None, reason: None }
                }
            },
            None,
        )]
    );

    let over = rig.order("kis-cr-over", place(kis_target(), samsung(), OrderSide::Buy, 70_000, 143, OrderFunding::Credit));
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("kis-cr-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let asked2 = rig.query(2, kis_target(), AccountQuery::CreditBuyingPower { symbol: symbol("000660"), price: 180_000 });
    let rejected = r#"{"rt_cd":"1","msg_cd":"APBK0919","msg1":"신용약정 미등록 계좌입니다"}"#;
    let out2 = rig.reply(calls(&asked2)[0].id, answer(rejected));
    assert_eq!(query_events(&out2, 2), vec![(refused(GatewayErrorCode::BusinessRejected), Some("신용약정 미등록 계좌입니다".to_owned()))]);
}

#[test]
fn split_credit_sell_unknown_hands_to_user_immediately_and_never_auto_resolves_as_not_placed() {
    let mut rig = Rig::kis();
    let holdings = kis_balance_body(&[
        kis_credit_row("005930", 40, "20261201"),
        kis_credit_row("005930", 30, "20261203"),
        kis_credit_row("005930", 30, "20261205"),
    ]);
    let key = idem("s-split-manual");
    let started = rig.order("s-split-manual", place(kis_target(), samsung(), OrderSide::Sell, 71_000, 90, OrderFunding::Credit));
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    let leg2 = rig.reply(calls(&leg1)[0].id, kis_ack("0004301"));
    let out = rig.reply(calls(&leg2)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert!(calls(&out).is_empty());
    assert!(events(&out).iter().any(|event| *event == &EngineEvent::OrderUnresolved { key: key.clone() }));
    assert!(events(&out).iter().any(|event| *event == &EngineEvent::OrderManual { key: key.clone() }));
    assert_eq!(results(&out, &key), vec![unknown_outcome()]);

    for step in [ABSENT_RECHECK_MS, PROBE_RETRY_MS, ABSENT_RECHECK_MS + PROBE_RETRY_MS, 60_000] {
        rig.now += step;
        let ticked = rig.engine.step(rig.now, Input::Tick);
        assert!(calls(&ticked).is_empty());
        assert!(!events(&ticked).iter().any(|event| matches!(event, EngineEvent::OrderResolved { .. })));
    }

    let fenced = rig.order("s-after-split-unk", place(kis_target(), samsung(), OrderSide::Buy, 70_000, 1, OrderFunding::Cash));
    assert!(calls(&fenced).is_empty());
    assert_eq!(
        results(&fenced, &idem("s-after-split-unk")),
        vec![GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, retry_at_ms: None, manual_action_required: true } }],
    );
}

fn stop_order(target: BrokerAccountRef, side: OrderSide, quantity: u32, funding: OrderFunding) -> OrderCommand {
    OrderCommand::Place { target, symbol: samsung(), side, venue: OrderVenue::Sor, price: OrderPrice::StopLimit { trigger: 60_000, limit: 72_000 }, quantity, funding }
}

#[test]
fn a_stop_limit_buy_is_checked_and_deducted_at_its_limit_price() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));

    let over = rig.order("stop-over", stop_order(kiwoom_target(), OrderSide::Buy, 130, OrderFunding::Cash));
    assert!(calls(&over).is_empty());
    assert_eq!(results(&over, &idem("stop-over")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    let first = rig.order("stop-first", stop_order(kiwoom_target(), OrderSide::Buy, 100, OrderFunding::Cash));
    assert_eq!(calls(&first)[0].api_id, "kt10000");

    let while_inflight = rig.order("stop-inflight", stop_order(kiwoom_target(), OrderSide::Buy, 30, OrderFunding::Cash));
    assert!(calls(&while_inflight).is_empty());
    assert_eq!(results(&while_inflight, &idem("stop-inflight")), vec![refused(GatewayErrorCode::OverCashLimit)]);

    rig.reply(calls(&first)[0].id, kiwoom_ack("0000701"));
    let after = rig.order("stop-after", stop_order(kiwoom_target(), OrderSide::Buy, 20, OrderFunding::Cash));
    assert!(calls(&after).is_empty());
    assert_eq!(results(&after, &idem("stop-after")), vec![refused(GatewayErrorCode::OverCashLimit)]);
    let fits = rig.order("stop-fits", stop_order(kiwoom_target(), OrderSide::Buy, 19, OrderFunding::Cash));
    assert_eq!(calls(&fits)[0].api_id, "kt10000");
}

#[test]
fn a_stop_limit_buy_after_a_balance_notice_rereads_the_buying_power_at_its_limit_price() {
    let mut rig = Rig::kiwoom();
    kiwoom_load_buying_power(&mut rig, 1, &kiwoom_buying_page("40", "40", true));
    let balance_frame = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000001","9001":"A005930","930":"100","931":"72000","933":"100","10":"72000","8019":"0"}}]}"#;
    rig.send(Input::WsFrame { key: kiwoom_key_id(), text: balance_frame.to_owned() });
    let asked = rig.order("stop-reread", stop_order(kiwoom_target(), OrderSide::Buy, 10, OrderFunding::Cash));
    assert_eq!(calls(&asked)[0].api_id, "kt00011");
    assert_eq!(body_json(calls(&asked)[0]), json!({"stk_cd": "005930", "uv": "72000"}));
    let sent = rig.reply(calls(&asked)[0].id, answer(&kiwoom_buying_page("40", "40", true)));
    assert_eq!(body_json(calls(&sent)[0])["cond_uv"], "60000");
}

#[test]
fn a_split_credit_stop_limit_sell_keeps_the_trigger_and_limit_on_every_leg() {
    let mut rig = Rig::kiwoom();
    let started = rig.order("stop-split", stop_order(kiwoom_target(), OrderSide::Sell, 70, OrderFunding::Credit));
    let holdings = kiwoom_balance_body(&[
        kiwoom_credit_row("005930", 50, "20261205"),
        kiwoom_credit_row("005930", 40, "20261201"),
        kiwoom_credit_row("000660", 10, "20261201"),
        kiwoom_credit_row("035420", 10, "20261202"),
        kiwoom_credit_row("035720", 10, "20261203"),
        kiwoom_credit_row("051910", 10, "20261204"),
    ]);
    let leg1 = rig.reply(calls(&started)[0].id, answer(&holdings));
    let leg = |quantity: &str, loan_date: &str| json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": quantity, "ord_uv": "72000", "trde_tp": "28", "cond_uv": "60000", "crd_deal_tp": "33", "crd_loan_dt": loan_date});
    assert_eq!(body_json(calls(&leg1)[0]), leg("40", "20261201"));
    let leg2 = rig.reply(calls(&leg1)[0].id, kiwoom_ack("0003101"));
    assert_eq!(body_json(calls(&leg2)[0]), leg("30", "20261205"));
}

#[test]
fn kis_refuses_a_stop_limit_place_and_amend_before_sending() {
    let mut rig = Rig::kis();
    let amend = OrderCommand::Amend { target: kis_target(), symbol: samsung(), original_order_no: order_no("0000123"), price: OrderPrice::StopLimit { trigger: 60_000, limit: 72_000 }, quantity: 1 };
    for (tag, command) in [("kis-stop", stop_order(kis_target(), OrderSide::Buy, 1, OrderFunding::Cash)), ("kis-stop-amend", amend)] {
        let out = rig.order(tag, command);
        assert!(calls(&out).is_empty(), "{tag}");
        assert_eq!(results(&out, &idem(tag)), vec![refused(GatewayErrorCode::Unsupported)], "{tag}");
    }
}
