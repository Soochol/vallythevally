use contract::order_diagnostic::{OrderDiagnostic, OrderUnknownCause};
use contract::Broker;
use contract::SymbolCode;
use contract::audit::OrderResolvedBy;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{AccountBalance, AccountFunds, AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue, UnservedPast};
use contract::secret::SecretText;
use direct_engine::call::{FailStage, HttpMethod};
use direct_engine::event::BlockView;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HostCapabilities, HttpCall, HttpResult, Input, KeyView, Output, Policy, RevivedOrder};

const KIS_TOKEN_OK: &str = r#"{"access_token":"KIS-TOKEN-0001","access_token_token_expired":"2099-12-31 23:59:59","expires_in":86400}"#;
const KIS_APPROVAL_OK: &str = r#"{"approval_key":"KIS-APPR-0001"}"#;
const KIS_REG_OK: &str = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"0","msg_cd":"OPSP0000","output":{"key":"FAKE-NOTICE-KEY-0123456789abcdef","iv":"FAKE-NOTICE-IV-0"}}}"#;
const KIS_SEALED_NOTICE: &str = "1|H0STCNI0|001|iuyYWdVPwKIM/kqgR3a7NKBqgtadbyv7WJhccWnakXWIuOIfRgsNdD7+32QgCTDN3xaByc7BVkY7SCDcn09dsUScm0U/hT8MSERDhb+XWMOhQHN6HfkpaVHBs9DyUteqs4//5UH1DIpcuJocSeHQeQ==";
const KIS_ACK_OK: &str = r#"{"rt_cd":"0","msg_cd":"APBK0013","output":{"ODNO":"0000912"}}"#;

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn account_dashed() -> BrokerAccountNo {
    BrokerAccountNo::parse("50012356-01").unwrap()
}

fn account_plain() -> BrokerAccountNo {
    BrokerAccountNo::parse("5001235601").unwrap()
}

fn target(account: BrokerAccountNo) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: account }
}

fn kis_key(hts_id: Option<&str>) -> BrokerKey {
    BrokerKey {
        broker: Broker::Kis,
        label: "한투".to_owned(),
        app_key: SecretText::new("KIS-KEY-1".to_owned()),
        app_secret: SecretText::new("KIS-SECRET-1".to_owned()),
        hts_id: hts_id.map(str::to_owned),
        account_no: Some(account_dashed()),
    }
}

fn samsung() -> SymbolCode {
    SymbolCode::parse("005930").unwrap()
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("order-kis-{tag}-aaaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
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

fn header_of<'a>(call: &'a HttpCall, name: &str) -> Option<&'a str> {
    call.headers.iter().find(|header| header.name == name).map(|header| header.value.expose())
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn answer_more(body: &str, tr_cont: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: Some(tr_cont.to_owned()), continues_without_key: false }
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

fn accepted(number: &str) -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no(number), duplicate: false } }
}

struct Rig {
    engine: Engine,
    now: i64,
}

impl Rig {
    fn with_kis(kis: bool) -> Rig {
        Rig {
            engine: Engine::with_policy(0, Policy { capabilities: HostCapabilities { kis, toss: false }, ..Policy::default() }),
            now: 1_000,
        }
    }

    fn live() -> Rig {
        let mut rig = Rig::with_kis(true);
        let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(Some("fakeuser")) });
        let token_id = calls(&added)[0].id;
        let approved = rig.reply(token_id, answer(KIS_TOKEN_OK));
        let approval_id = calls(&approved)[0].id;
        rig.reply(approval_id, answer(KIS_APPROVAL_OK));
        rig.send(Input::WsOpened { key: key_id(1) });
        rig.send(Input::WsFrame { key: key_id(1), text: KIS_REG_OK.to_owned() });
        rig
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
}

#[test]
fn host_capabilities_gate_kis_keys_and_activate_parked_keys_when_turned_on() {
    let mut rig = Rig::with_kis(false);
    let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(Some("fakeuser")) });
    assert!(calls(&added).is_empty());
    assert_eq!(events(&added), vec![&EngineEvent::Key { key: key_id(1), view: KeyView::Unsupported }]);
    assert_eq!(rig.engine.pool().usable_keys(), 0);

    let enabled = rig.command(Command::SetHostCapabilities { kis: true, toss: false });
    let issued = calls(&enabled);
    assert_eq!((issued.len(), issued[0].broker, issued[0].method, issued[0].path.as_str()), (1, Broker::Kis, HttpMethod::Post, "/oauth2/tokenP"));
    assert!(events(&enabled).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Issuing }));

    let approved = rig.reply(issued[0].id, answer(KIS_TOKEN_OK));
    let opened = rig.reply(calls(&approved)[0].id, answer(KIS_APPROVAL_OK));
    assert!(opened.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kis, token: None }));

    let disabled = rig.command(Command::SetHostCapabilities { kis: false, toss: false });
    assert!(disabled.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&disabled).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Unsupported }));
}

#[test]
fn kis_token_approval_notice_socket_and_encrypted_fill_notices_work_end_to_end() {
    let mut rig = Rig::with_kis(true);
    let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(Some("fakeuser")) });
    assert_eq!(rig.engine.pool().usable_keys(), 0);
    let token_call = calls(&added)[0].clone();
    assert_eq!((token_call.broker, token_call.method, token_call.path.as_str()), (Broker::Kis, HttpMethod::Post, "/oauth2/tokenP"));
    assert!(token_call.body.expose().contains("\"appsecret\":\"KIS-SECRET-1\""));

    let after_token = rig.reply(token_call.id, answer(KIS_TOKEN_OK));
    let approval_call = calls(&after_token)[0].clone();
    assert_eq!((approval_call.broker, approval_call.method, approval_call.path.as_str()), (Broker::Kis, HttpMethod::Post, "/oauth2/Approval"));
    assert!(approval_call.body.expose().contains("\"secretkey\":\"KIS-SECRET-1\""));

    let after_approval = rig.reply(approval_call.id, answer(KIS_APPROVAL_OK));
    assert!(after_approval.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kis, token: None }));

    let sub = rig.send(Input::WsOpened { key: key_id(1) });
    let Output::WsSend { text, .. } = &sub[0] else { panic!("{sub:?}") };
    let sub_json: serde_json::Value = serde_json::from_str(text.expose()).unwrap();
    assert_eq!(sub_json["header"]["approval_key"], "KIS-APPR-0001");
    assert_eq!(sub_json["body"]["input"]["tr_id"], "H0STCNI0");
    assert_eq!(sub_json["body"]["input"]["tr_key"], "fakeuser");

    let live = rig.send(Input::WsFrame { key: key_id(1), text: KIS_REG_OK.to_owned() });
    assert!(events(&live).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Connected }));

    let ping = r#"{"header":{"tr_id":"PINGPONG","datetime":"20261207093000"}}"#;
    assert_eq!(rig.send(Input::WsFrame { key: key_id(1), text: ping.to_owned() }), vec![Output::WsSend { key: key_id(1), text: SecretText::new(ping.to_owned()) }]);

    let noticed = rig.send(Input::WsFrame { key: key_id(1), text: KIS_SEALED_NOTICE.to_owned() });
    assert_eq!(
        events(&noticed),
        vec![&EngineEvent::Account {
            target: target(account_dashed()),
            update: AccountUpdate::OrderChanged { order_no: Some(order_no("0000117057")), filled_quantity: Some(3), order: None },
        }]
    );

    let closed = rig.send(Input::WsClosed { key: key_id(1) });
    assert!(events(&closed).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Reconnecting }));
    rig.now += direct_engine::engine::RETRY_MS;
    let reapproved = rig.send(Input::Tick);
    assert_eq!(calls(&reapproved).iter().map(|call| call.path.as_str()).collect::<Vec<_>>(), vec!["/oauth2/Approval"]);
}

#[test]
fn a_kis_key_without_hts_id_is_ready_for_rest_without_opening_a_socket() {
    let mut rig = Rig::with_kis(true);
    let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(None) });
    let ready = rig.reply(calls(&added)[0].id, answer(KIS_TOKEN_OK));
    assert!(calls(&ready).is_empty());
    assert!(!ready.iter().any(|output| matches!(output, Output::WsOpen { .. })));
    assert!(events(&ready).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Ready }));
}

#[test]
fn kis_issue_rate_limit_waits_ten_minutes_and_kiwoom_ip_halt_does_not_stop_kis() {
    let mut rig = Rig::with_kis(true);
    let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(None) });
    let limited = rig.reply(calls(&added)[0].id, HttpResult::Answered { status: 403, body: r#"{"error_code":"EGW00133","error_description":"1분당 1회"}"#.to_owned(), next_key: None, continues_without_key: false });
    assert!(calls(&limited).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + kis_core::auth::MIN_ISSUE_INTERVAL_MS));

    let mut mixed = Rig::live();
    let kiwoom = BrokerKey { broker: Broker::Kiwoom, label: "키움".to_owned(), app_key: SecretText::new("KW-KEY".to_owned()), app_secret: SecretText::new("KW-SEC".to_owned()), hts_id: None, account_no: Some(BrokerAccountNo::parse("50000001").unwrap()) };
    let kw_added = mixed.command(Command::AddKey { id: key_id(2), key: kiwoom });
    let ip_halt = mixed.reply(calls(&kw_added)[0].id, answer(r#"{"return_code":3,"return_msg":"[8050:지정단말기 인증실패]"}"#));
    assert!(!ip_halt.contains(&Output::WsClose { key: key_id(1) }));
    let kis_place = OrderCommand::Place { target: target(account_dashed()), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 2, funding: contract::gateway::OrderFunding::Cash };
    let sent = mixed.command(Command::PlaceOrder { key: idem("p"), command: kis_place, confirm_high_value: false });
    assert_eq!(calls(&sent).len(), 1);
    assert_eq!(calls(&sent)[0].broker, Broker::Kis);
}

#[test]
fn kis_place_amend_and_cancel_send_expected_headers_and_bodies_and_redact_debug() {
    let mut rig = Rig::live();
    let buy = OrderCommand::Place { target: target(account_plain()), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Sor, price: OrderPrice::Limit { price: 70_000 }, quantity: 4, funding: contract::gateway::OrderFunding::Cash };
    let placed = rig.command(Command::PlaceOrder { key: idem("b1"), command: buy, confirm_high_value: false });
    let call = calls(&placed)[0].clone();
    assert_eq!((call.broker, call.method, call.path.as_str(), call.api_id.as_str()), (Broker::Kis, HttpMethod::Post, "/uapi/domestic-stock/v1/trading/order-cash", "TTTC0012U"));
    assert_eq!(call.order_key, Some(idem("b1")));
    assert_eq!(header_of(&call, "appkey"), Some("KIS-KEY-1"));
    assert_eq!(header_of(&call, "appsecret"), Some("KIS-SECRET-1"));
    assert_eq!(header_of(&call, "authorization"), Some("Bearer KIS-TOKEN-0001"));
    assert_eq!(header_of(&call, "tr_id"), Some("TTTC0012U"));
    assert_eq!(header_of(&call, "custtype"), Some("P"));
    assert_eq!(header_of(&call, "tr_cont"), Some(""));
    let body: serde_json::Value = serde_json::from_str(call.body.expose()).unwrap();
    assert_eq!((body["CANO"].as_str(), body["ACNT_PRDT_CD"].as_str(), body["PDNO"].as_str(), body["ORD_QTY"].as_str(), body["ORD_UNPR"].as_str(), body["EXCG_ID_DVSN_CD"].as_str()), (Some("50012356"), Some("01"), Some("005930"), Some("4"), Some("70000"), Some("SOR")));
    let debug = format!("{call:?}");
    assert!(!debug.contains("KIS-KEY-1") && !debug.contains("KIS-SECRET-1") && !debug.contains("KIS-TOKEN-0001") && !debug.contains("50012356"), "{debug}");
    let settled = rig.reply(call.id, answer(KIS_ACK_OK));
    assert_eq!(results(&settled, &idem("b1")), vec![accepted("0000912")]);

    let amend = OrderCommand::Amend { target: target(account_dashed()), symbol: samsung(), original_order_no: order_no("0000912"), price: OrderPrice::Limit { price: 70_500 }, quantity: 2 };
    let page1 = rig.command(Command::PlaceOrder { key: idem("a1"), command: amend, confirm_high_value: false });
    let lookup1 = calls(&page1)[0].clone();
    assert_eq!((lookup1.broker, lookup1.method, lookup1.api_id.as_str()), (Broker::Kis, HttpMethod::Get, "TTTC0084R"));
    assert!(lookup1.path.starts_with("/uapi/domestic-stock/v1/trading/inquire-psbl-rvsecncl?"));
    assert!(!format!("{lookup1:?}").contains("50012356"));
    let page2 = rig.reply(lookup1.id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[],"ctx_area_fk100":"FK1","ctx_area_nk100":"NK1"}"#, "M"));
    let lookup2 = calls(&page2)[0].clone();
    assert_eq!(header_of(&lookup2, "tr_cont"), Some("N"));
    assert!(lookup2.path.contains("CTX_AREA_FK100=FK1") && lookup2.path.contains("CTX_AREA_NK100=NK1"));
    let amended = rig.reply(lookup2.id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[{"odno":"0000912","pdno":"005930","psbl_qty":"4","ord_gno_brno":"91252","excg_id_dvsn_cd":"NXT"}]}"#));
    let rev_call = calls(&amended)[0].clone();
    assert_eq!((rev_call.broker, rev_call.method, rev_call.api_id.as_str()), (Broker::Kis, HttpMethod::Post, "TTTC0013U"));
    let rev_body: serde_json::Value = serde_json::from_str(rev_call.body.expose()).unwrap();
    assert_eq!((rev_body["KRX_FWDG_ORD_ORGNO"].as_str(), rev_body["RVSE_CNCL_DVSN_CD"].as_str(), rev_body["ORD_QTY"].as_str(), rev_body["ORD_UNPR"].as_str(), rev_body["QTY_ALL_ORD_YN"].as_str(), rev_body["EXCG_ID_DVSN_CD"].as_str()), (Some("91252"), Some("01"), Some("2"), Some("70500"), Some("N"), Some("NXT")));
    let done = rig.reply(rev_call.id, answer(KIS_ACK_OK));
    assert_eq!(results(&done, &idem("a1")), vec![accepted("0000912")]);

    let cancel = OrderCommand::Cancel { target: target(account_dashed()), symbol: samsung(), original_order_no: order_no("0000912"), quantity: None };
    let lookup = rig.command(Command::PlaceOrder { key: idem("c1"), command: cancel, confirm_high_value: false });
    let cancelled = rig.reply(calls(&lookup)[0].id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[{"odno":"0000912","pdno":"005930","psbl_qty":"4","ord_gno_brno":"91252","excg_id_dvsn_cd":"KRX"}]}"#));
    let cxl_body: serde_json::Value = serde_json::from_str(calls(&cancelled)[0].body.expose()).unwrap();
    assert_eq!((cxl_body["RVSE_CNCL_DVSN_CD"].as_str(), cxl_body["ORD_QTY"].as_str(), cxl_body["ORD_UNPR"].as_str(), cxl_body["QTY_ALL_ORD_YN"].as_str()), (Some("02"), Some("4"), Some("0"), Some("Y")));
}

#[test]
fn kis_account_queries_handle_pagination_repeated_cursors_and_every_endpoint() {
    let mut rig = Rig::live();

    let bal = rig.command(Command::QueryAccount { request: 1, target: target(account_dashed()), query: AccountQuery::Balance });
    assert_eq!((calls(&bal)[0].method, calls(&bal)[0].api_id.as_str()), (HttpMethod::Get, "TTTC8434R"));
    let bal_p2 = rig.reply(calls(&bal)[0].id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[],"output2":[{"pchs_amt_smtl_amt":"1000000","evlu_amt_smtl_amt":"1150000","evlu_pfls_smtl_amt":"150000","nass_amt":"1650000"}],"ctx_area_fk100":"A","ctx_area_nk100":"B"}"#, "F"));
    let bal_done = rig.reply(calls(&bal_p2)[0].id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[],"output2":[]}"#));
    assert_eq!(query_result(&bal_done, 1), vec![GatewayOutcome::Ok { reply: GatewayReply::Balance { balance: AccountBalance { purchase_won: 1_000_000, evaluation_won: 1_150_000, profit_won: 150_000, asset_won: Some(1_650_000) } } }]);

    let hold = rig.command(Command::QueryAccount { request: 2, target: target(account_dashed()), query: AccountQuery::Holdings });
    let hold_done = rig.reply(calls(&hold)[0].id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[{"pdno":"005930","hldg_qty":"10","ord_psbl_qty":"10","pchs_avg_pric":"70000.0000","prpr":"71000","evlu_pfls_amt":"10000","loan_amt":"0"}],"output2":[]}"#));
    match &query_result(&hold_done, 2)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::Holdings { items } }] => assert_eq!((items.len(), items[0].symbol.as_str()), (1, "005930")),
        other => panic!("{other:?}"),
    }

    let open = rig.command(Command::QueryAccount { request: 3, target: target(account_dashed()), query: AccountQuery::OpenOrders });
    let open_done = rig.reply(calls(&open)[0].id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[{"odno":"0000501","pdno":"005930","ord_qty":"5","ord_unpr":"70000","ord_tmd":"091000","psbl_qty":"3","sll_buy_dvsn_cd":"02","ord_dvsn_cd":"00","ord_gno_brno":"91252","excg_id_dvsn_cd":"KRX"}]}"#));
    match &query_result(&open_done, 3)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items } }] => assert_eq!((items[0].order_no.as_str(), items[0].remaining_quantity), ("0000501", 3)),
        other => panic!("{other:?}"),
    }

    let fills = rig.command(Command::QueryAccount { request: 4, target: target(account_dashed()), query: AccountQuery::Fills });
    assert_eq!(calls(&fills)[0].api_id, "TTTC0081R");
    let fills_done = rig.reply(calls(&fills)[0].id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[{"ord_dt":"20261207","odno":"0000501","pdno":"005930","sll_buy_dvsn_cd":"02","tot_ccld_qty":"2","avg_prvs":"70000","ord_tmd":"091005","excg_id_dvsn_Cd":"KRX"}]}"#));
    match &query_result(&fills_done, 4)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::Fills { items } }] => assert_eq!((items[0].order_no.as_str(), items[0].quantity), ("0000501", 2)),
        other => panic!("{other:?}"),
    }

    let power = rig.command(Command::QueryAccount { request: 5, target: target(account_dashed()), query: AccountQuery::BuyingPower { symbol: samsung(), price: 70_000 } });
    assert_eq!(calls(&power)[0].api_id, "TTTC8908R");
    let power_done = rig.reply(calls(&power)[0].id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":{"ord_psbl_cash":"500000","nrcvb_buy_amt":"490000","nrcvb_buy_qty":"7","max_buy_amt":"1000000","max_buy_qty":"14"}}"#, "M"));
    match &query_result(&power_done, 5)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::BuyingPower { power } }] => assert_eq!((power.cash_won, power.cash_quantity, power.deposit_won), (490_000, 7, None)),
        other => panic!("{other:?}"),
    }

    let funds = rig.command(Command::QueryAccount { request: 7, target: target(account_dashed()), query: AccountQuery::Funds });
    assert_eq!(calls(&funds)[0].api_id, "TTTC8434R");
    let funds_done = rig.reply(calls(&funds)[0].id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[],"output2":[{"dnca_tot_amt":"500000","nxdy_excc_amt":"650000","prvs_rcdl_excc_amt":"-20000","tot_loan_amt":"0"}],"ctx_area_fk100":"A","ctx_area_nk100":"B"}"#, "F"));
    assert!(calls(&funds_done).is_empty());
    let read = AccountFunds { deposit_won: 500_000, next_day_deposit_won: 650_000, settled_deposit_won: -20_000, withdrawable_won: None, loan_won: Some(0), collateral_rate_centi: None };
    assert_eq!(query_result(&funds_done, 7), vec![GatewayOutcome::Ok { reply: GatewayReply::Funds { funds: read } }]);

    let loop_q = rig.command(Command::QueryAccount { request: 6, target: target(account_dashed()), query: AccountQuery::OpenOrders });
    let loop_p2 = rig.reply(calls(&loop_q)[0].id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[],"ctx_area_fk100":"SAME","ctx_area_nk100":"SAME"}"#, "M"));
    let loop_end = rig.reply(calls(&loop_p2)[0].id, answer_more(r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[],"ctx_area_fk100":"SAME","ctx_area_nk100":"SAME"}"#, "M"));
    assert!(calls(&loop_end).is_empty());
    assert_eq!(query_result(&loop_end, 6), vec![refused(GatewayErrorCode::Unknown)]);
}

#[test]
fn kis_socket_in_use_elsewhere_blocks_only_the_kis_key_and_retry_unblocks_it() {
    let mut rig = Rig::live();
    let dup = rig.send(Input::WsFrame { key: key_id(1), text: r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"9","msg_cd":"OPSP8996"}}"#.to_owned() });
    assert!(dup.contains(&Output::WsClose { key: key_id(1) }));
    assert!(events(&dup).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Blocked { reason: BlockView::InUseElsewhere, since_ms: 1_000 } }));
    assert!(events(&dup).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::KeyInUseElsewhere }));

    let retried = rig.command(Command::RetryKey { id: key_id(1) });
    assert_eq!(calls(&retried).iter().map(|call| call.path.as_str()).collect::<Vec<_>>(), vec!["/oauth2/tokenP"]);
}

const KIS_NO_OPEN: &str = r#"{"rt_cd":"0","msg_cd":"MCA00000","output":[]}"#;
const KIS_NO_FILLS: &str = r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[]}"#;
const KIS_RATE_LIMITED: &str = r#"{"rt_cd":"1","msg_cd":"EGW00201","msg1":"초당 거래건수를 초과하였습니다."}"#;

fn kis_place(account: BrokerAccountNo, quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: target(account), symbol: samsung(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity, funding: contract::gateway::OrderFunding::Cash }
}

fn kis_open_row(number: &str, quantity: u32, remaining: u32) -> String {
    format!(r#"{{"odno":"{number}","pdno":"005930","ord_qty":"{quantity}","ord_unpr":"70000","ord_tmd":"090001","psbl_qty":"{remaining}","sll_buy_dvsn_cd":"02","ord_dvsn_cd":"00","ord_gno_brno":"91252","excg_id_dvsn_cd":"KRX"}}"#)
}

fn kis_open_page(rows: &[String]) -> String {
    format!(r#"{{"rt_cd":"0","msg_cd":"MCA00000","output":[{}]}}"#, rows.join(","))
}

fn kis_fill_page(number: &str, quantity: u32) -> String {
    format!(r#"{{"rt_cd":"0","msg_cd":"MCA00000","output1":[{{"ord_dt":"19700101","odno":"{number}","pdno":"005930","sll_buy_dvsn_cd":"02","tot_ccld_qty":"{quantity}","avg_prvs":"70000","ord_tmd":"090002","excg_id_dvsn_Cd":"KRX"}}]}}"#)
}

impl Rig {
    fn lost_kis_place(&mut self, tag: &str, account: BrokerAccountNo, quantity: u32) {
        let sent = self.command(Command::PlaceOrder { key: idem(tag), command: kis_place(account, quantity), confirm_high_value: false });
        let lost = self.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
        assert!(events(&lost).contains(&&EngineEvent::OrderUnresolved { key: idem(tag) }));
    }

    fn probe_kis_reads(&mut self, open: &str, fills: &str) -> Vec<Output> {
        let asked = self.send(Input::Tick);
        let open_calls = calls(&asked);
        assert_eq!((open_calls.len(), open_calls[0].broker, open_calls[0].api_id.as_str()), (1, Broker::Kis, "TTTC0084R"));
        let open_id = open_calls[0].id;
        let fills_asked = self.reply(open_id, answer(open));
        let fill_calls = calls(&fills_asked);
        assert_eq!((fill_calls.len(), fill_calls[0].broker, fill_calls[0].api_id.as_str()), (1, Broker::Kis, "TTTC0081R"));
        let fills_id = fill_calls[0].id;
        self.reply(fills_id, answer(fills))
    }
}

#[test]
fn a_kis_place_answered_by_a_server_error_stays_unresolved_instead_of_failed() {
    for status in [500, 502, 503, 504] {
        let mut rig = Rig::live();
        let sent = rig.command(Command::PlaceOrder { key: idem("down"), command: kis_place(account_plain(), 1), confirm_high_value: false });
        let answered = rig.reply(calls(&sent)[0].id, HttpResult::Answered { status, body: String::new(), next_key: None, continues_without_key: false });
        assert!(events(&answered).contains(&&EngineEvent::OrderUnresolved { key: idem("down") }), "{status}");
        assert!(calls(&answered).is_empty(), "{status}: 주문은 다시 보내지 않는다");
    }
}

#[test]
fn a_kis_account_read_answered_by_a_server_error_says_the_broker_is_unavailable() {
    for status in [500, 502, 503, 504] {
        let mut rig = Rig::live();
        let asked = rig.command(Command::QueryAccount { request: 7, target: target(account_plain()), query: AccountQuery::Balance });
        let answered = rig.reply(calls(&asked)[0].id, HttpResult::Answered { status, body: String::new(), next_key: None, continues_without_key: false });
        assert_eq!(query_result(&answered, 7), vec![refused(GatewayErrorCode::BrokerUnavailable)], "{status}");
    }
}

#[test]
fn a_lost_kis_place_fences_dashed_and_plain_targets_probes_open_and_fills_and_lifts_when_found() {
    let mut rig = Rig::live();
    rig.lost_kis_place("lost1", account_plain(), 2);

    let fenced_dashed = rig.command(Command::PlaceOrder { key: idem("blocked"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    assert!(matches!(results(&fenced_dashed, &idem("blocked"))[0], GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::UnknownPending, .. } }));

    let allowed_cancel = rig.command(Command::PlaceOrder { key: idem("cx"), command: OrderCommand::Cancel { target: target(account_dashed()), symbol: samsung(), original_order_no: order_no("0000100"), quantity: None }, confirm_high_value: false });
    assert_eq!(calls(&allowed_cancel)[0].api_id, "TTTC0084R");
    rig.reply(calls(&allowed_cancel)[0].id, answer(KIS_NO_OPEN));

    let found = rig.probe_kis_reads(&kis_open_page(&[kis_open_row("0000888", 2, 2)]), KIS_NO_FILLS);
    assert_eq!(events(&found), vec![&EngineEvent::OrderResolved { key: idem("lost1"), order_no: Some(order_no("0000888")), by: OrderResolvedBy::Probe }]);

    let next = rig.command(Command::PlaceOrder { key: idem("after"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    assert_eq!(calls(&next)[0].api_id, "TTTC0012U");
}

#[test]
fn a_lost_kis_place_can_resolve_from_fills_from_absent_twice_or_from_encrypted_fill_notice() {
    let mut rig = Rig::live();
    rig.lost_kis_place("filled", account_dashed(), 3);
    let from_fills = rig.probe_kis_reads(KIS_NO_OPEN, &kis_fill_page("0000771", 3));
    assert_eq!(events(&from_fills), vec![&EngineEvent::OrderResolved { key: idem("filled"), order_no: Some(order_no("0000771")), by: OrderResolvedBy::Probe }]);

    let mut absent_rig = Rig::live();
    absent_rig.lost_kis_place("absent", account_dashed(), 1);
    assert!(events(&absent_rig.probe_kis_reads(KIS_NO_OPEN, KIS_NO_FILLS)).is_empty());
    assert_eq!(absent_rig.engine.next_wake_ms(), Some(absent_rig.now + broker_core::judge::ABSENT_RECHECK_MS));
    absent_rig.now += broker_core::judge::ABSENT_RECHECK_MS;
    let gone = absent_rig.probe_kis_reads(KIS_NO_OPEN, KIS_NO_FILLS);
    assert_eq!(events(&gone), vec![&EngineEvent::OrderResolved { key: idem("absent"), order_no: None, by: OrderResolvedBy::Probe }]);

    let mut notice_rig = Rig::live();
    notice_rig.lost_kis_place("noticed", account_plain(), 3);
    assert!(events(&notice_rig.probe_kis_reads(KIS_NO_OPEN, KIS_NO_FILLS)).is_empty());
    notice_rig.send(Input::WsFrame { key: key_id(1), text: KIS_SEALED_NOTICE.to_owned() });
    assert_eq!(notice_rig.engine.next_wake_ms(), Some(notice_rig.now));
    let resolved = notice_rig.probe_kis_reads(&kis_open_page(&[kis_open_row("0000117057", 3, 0)]), KIS_NO_FILLS);
    assert_eq!(events(&resolved), vec![&EngineEvent::OrderResolved { key: idem("noticed"), order_no: Some(order_no("0000117057")), by: OrderResolvedBy::FillNotice }]);
}

#[test]
fn kis_reconcile_follows_pagination_respects_revived_claimed_numbers_and_hands_ambiguous_or_broken_probes_to_user() {
    let mut rig = Rig::live();
    let revived = rig.command(Command::ReviveOrders {
        orders: vec![RevivedOrder { key: idem("rev"), command: kis_place(account_dashed(), 1), at_ms: 900, send_started: true, confirm_high_value: false }],
        claimed: vec![order_no("0000501")],
    });
    assert_eq!(events(&revived), vec![&EngineEvent::OrderUnresolved { key: idem("rev") }]);

    let page1 = rig.send(Input::Tick);
    assert_eq!(calls(&page1)[0].api_id, "TTTC0084R");
    let page2 = rig.reply(calls(&page1)[0].id, answer_more(&format!(r#"{{"rt_cd":"0","msg_cd":"MCA00000","output":[{}],"ctx_area_fk100":"FK1","ctx_area_nk100":"NK1"}}"#, kis_open_row("0000501", 1, 1)), "M"));
    assert_eq!(calls(&page2)[0].api_id, "TTTC0084R");
    let fills_ask = rig.reply(calls(&page2)[0].id, answer(&kis_open_page(&[kis_open_row("0000502", 1, 1), kis_open_row("0000503", 1, 1)])));
    assert_eq!(calls(&fills_ask)[0].api_id, "TTTC0081R");
    let manual = rig.reply(calls(&fills_ask)[0].id, answer(KIS_NO_FILLS));
    assert_eq!(events(&manual), vec![&EngineEvent::OrderDiagnostic { key: idem("rev"), diagnostic: OrderDiagnostic { cause: OrderUnknownCause::ManyCandidates, elapsed_ms: 100 } }, &EngineEvent::OrderManual { key: idem("rev") }]);

    let settled = rig.command(Command::ResolveOrder { key: idem("rev"), order_no: Some(order_no("0000502")) });
    assert_eq!(events(&settled), vec![&EngineEvent::OrderResolved { key: idem("rev"), order_no: Some(order_no("0000502")), by: OrderResolvedBy::User }]);
}

#[test]
fn kis_rate_window_shares_fifteen_sends_per_key_reserves_slots_for_orders_and_resends_egw00201_twice() {
    let mut rig = Rig::live();
    for n in 0..10 {
        let sent = rig.command(Command::PlaceOrder { key: idem(&format!("o{n}")), command: kis_place(account_dashed(), 1), confirm_high_value: false });
        assert_eq!(calls(&sent).len(), 1, "order {n}");
    }
    for req in 0..3 {
        let asked = rig.command(Command::QueryAccount { request: req, target: target(account_dashed()), query: AccountQuery::Balance });
        assert_eq!(calls(&asked).len(), 1, "recovery query {req} fits below reserved slots");
    }
    let held_query = rig.command(Command::QueryAccount { request: 99, target: target(account_dashed()), query: AccountQuery::Balance });
    assert!(calls(&held_query).is_empty(), "14th slot is reserved for orders while orders are active");
    for n in 10..12 {
        let sent = rig.command(Command::PlaceOrder { key: idem(&format!("o{n}")), command: kis_place(account_dashed(), 1), confirm_high_value: false });
        assert_eq!(calls(&sent).len(), 1, "order {n} uses reserved slot");
    }
    let queued_order = rig.command(Command::PlaceOrder { key: idem("o12"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    assert!(calls(&queued_order).is_empty(), "16th KIS request in 1s window queues");
    let wake = rig.engine.next_wake_ms().expect("queued kis request");
    assert_eq!(wake, rig.now + broker_core::limit::SEND_WINDOW_MS + broker_core::limit::WINDOW_MARGIN_MS);
    rig.now = wake;
    let drained = rig.send(Input::Tick);
    let drained_calls = calls(&drained);
    assert_eq!(drained_calls.len(), 2);
    assert_eq!(drained_calls[0].api_id, "TTTC0012U", "queued order drains before queued recovery read");
    assert_eq!(drained_calls[1].api_id, "TTTC8434R");

    let mut retry_rig = Rig::live();
    let mut call_id = calls(&retry_rig.command(Command::PlaceOrder { key: idem("rl"), command: kis_place(account_dashed(), 1), confirm_high_value: false }))[0].id;
    for _ in 0..2 {
        let limited = retry_rig.reply(call_id, HttpResult::Answered { status: 500, body: KIS_RATE_LIMITED.to_owned(), next_key: None, continues_without_key: false });
        assert!(results(&limited, &idem("rl")).is_empty());
        retry_rig.now = retry_rig.engine.next_wake_ms().unwrap_or(retry_rig.now);
        let released = if calls(&limited).is_empty() { retry_rig.send(Input::Tick) } else { limited };
        call_id = calls(&released)[0].id;
    }
    let final_limited = retry_rig.reply(call_id, HttpResult::Answered { status: 500, body: KIS_RATE_LIMITED.to_owned(), next_key: None, continues_without_key: false });
    assert_eq!(results(&final_limited, &idem("rl")), vec![refused(GatewayErrorCode::RateLimited)]);
    let next = retry_rig.command(Command::PlaceOrder { key: idem("after"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    assert!(calls(&next).is_empty(), "the last refusal also holds the window");
}

#[test]
fn two_kis_keys_have_independent_rate_limit_windows() {
    let mut rig = Rig::live();
    let acc2 = BrokerAccountNo::parse("60098765-01").unwrap();
    let key2 = BrokerKey { broker: Broker::Kis, label: "한투2".to_owned(), app_key: SecretText::new("KIS-KEY-2".to_owned()), app_secret: SecretText::new("KIS-SECRET-2".to_owned()), hts_id: None, account_no: Some(acc2.clone()) };
    let added = rig.command(Command::AddKey { id: key_id(2), key: key2 });
    rig.reply(calls(&added)[0].id, answer(KIS_TOKEN_OK));

    for n in 0..15 {
        assert_eq!(calls(&rig.command(Command::PlaceOrder { key: idem(&format!("k1-{n}")), command: kis_place(account_dashed(), 1), confirm_high_value: false })).len(), 1);
    }
    assert!(calls(&rig.command(Command::PlaceOrder { key: idem("k1-over"), command: kis_place(account_dashed(), 1), confirm_high_value: false })).is_empty());
    assert_eq!(calls(&rig.command(Command::PlaceOrder { key: idem("k2-0"), command: kis_place(acc2, 1), confirm_high_value: false })).len(), 1);
}

#[test]
fn kis_key_disabled_before_add_key_waits_for_enable_before_issuing_token() {
    let mut rig = Rig::with_kis(true);
    let pre = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    assert!(calls(&pre).is_empty());
    let added = rig.command(Command::AddKey { id: key_id(1), key: kis_key(Some("fakeuser")) });
    assert!(calls(&added).is_empty(), "claimFirst·쓰지 않기 한투 키는 add_key 때 토큰을 발급하지 않는다");
    assert!(events(&added).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Disabled }));

    let enabled = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    assert_eq!(calls(&enabled).len(), 1);
    assert_eq!(calls(&enabled)[0].path, "/oauth2/tokenP");
}

#[test]
fn kis_set_key_disabled_false_keeps_issuing_or_authed_key_alive() {
    let mut issuing = Rig::with_kis(true);
    let added = issuing.command(Command::AddKey { id: key_id(1), key: kis_key(None) });
    let token_call = calls(&added)[0].id;
    let redundant_enable = issuing.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    assert!(events(&redundant_enable).is_empty());
    issuing.reply(token_call, answer(KIS_TOKEN_OK));
    let queried = issuing.command(Command::QueryAccount { request: 1, target: target(account_dashed()), query: AccountQuery::Balance });
    assert_eq!(calls(&queried).len(), 1);

    let mut live = Rig::live();
    let noop = live.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    assert!(!noop.contains(&Output::WsClose { key: key_id(1) }));
    assert!(!events(&noop).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Waiting }));
    let queried_live = live.command(Command::QueryAccount { request: 2, target: target(account_dashed()), query: AccountQuery::Balance });
    assert_eq!(calls(&queried_live).len(), 1);
}

fn kis_view(outputs: &[Output]) -> Vec<KeyView> {
    events(outputs).into_iter().filter_map(|event| if let EngineEvent::Key { view, .. } = event { Some(*view) } else { None }).collect()
}

#[test]
fn disabling_a_live_kis_key_closes_its_socket_and_enabling_issues_a_new_token() {
    let mut rig = Rig::live();
    let disabled = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    assert!(disabled.contains(&Output::WsClose { key: key_id(1) }));
    assert_eq!(kis_view(&disabled), vec![KeyView::Disabled]);
    assert!(calls(&rig.command(Command::RetryKey { id: key_id(1) })).is_empty());
    assert!(calls(&rig.command(Command::Reconnect)).is_empty());
    let enabled = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    assert_eq!(calls(&enabled).iter().map(|call| call.path.as_str()).collect::<Vec<_>>(), vec!["/oauth2/tokenP"]);
}

#[test]
fn a_kis_block_survives_enable_and_capability_toggles_but_is_cleared_by_disabling() {
    let mut rig = Rig::live();
    let blocked = rig.command(Command::TokenRejected { id: key_id(1) });
    let view = KeyView::Blocked { reason: BlockView::TokenRejected, since_ms: 1_000 };
    assert_eq!(kis_view(&blocked), vec![view]);
    rig.now += 10;
    assert!(calls(&rig.command(Command::KeyInUseElsewhere { id: key_id(1) })).is_empty());
    assert!(calls(&rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false })).is_empty());
    assert!(calls(&rig.command(Command::Reconnect)).is_empty());
    assert_eq!(kis_view(&rig.command(Command::SetHostCapabilities { kis: false, toss: false })), vec![KeyView::Unsupported]);
    let supported = rig.command(Command::SetHostCapabilities { kis: true, toss: false });
    assert!(calls(&supported).is_empty());
    assert!(matches!(kis_view(&supported)[..], [KeyView::Blocked { since_ms: 1_000, .. }]));
    assert_eq!(kis_view(&rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true })), vec![KeyView::Disabled]);
    assert_eq!(calls(&rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false })).len(), 1);
}

#[test]
fn a_rejection_of_a_disabled_kis_key_is_not_remembered() {
    let mut rig = Rig::live();
    rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    assert!(kis_view(&rig.command(Command::TokenRejected { id: key_id(1) })).is_empty());
    assert_eq!(calls(&rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false })).len(), 1);
}

#[test]
fn an_ip_rejection_command_leaves_a_kis_key_untouched() {
    let mut rig = Rig::live();
    assert!(rig.command(Command::IpRejected { id: key_id(1) }).is_empty());
    assert!(rig.command(Command::Reconnect).is_empty());
    let queried = rig.command(Command::QueryAccount { request: 1, target: target(account_dashed()), query: AccountQuery::Balance });
    assert_eq!(calls(&queried).len(), 1);
}

#[test]
fn a_kis_call_answered_with_an_invalid_token_blocks_the_key_unless_the_call_was_revoked() {
    let denial = || HttpResult::Answered { status: 401, body: r#"{"rt_cd":"1","msg_cd":"EGW00123"}"#.to_owned(), next_key: None, continues_without_key: false };
    let view = KeyView::Blocked { reason: BlockView::TokenLost, since_ms: 1_000 };

    let mut ordering = Rig::live();
    let sent = ordering.command(Command::PlaceOrder { key: idem("deny"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    let denied = ordering.reply(calls(&sent)[0].id, denial());
    assert_eq!(kis_view(&denied), vec![view]);
    assert_eq!(results(&denied, &idem("deny")), vec![refused(GatewayErrorCode::TokenInvalid)]);

    let mut reading = Rig::live();
    let asked = reading.command(Command::QueryAccount { request: 7, target: target(account_dashed()), query: AccountQuery::Balance });
    let denied = reading.reply(calls(&asked)[0].id, denial());
    assert_eq!(kis_view(&denied), vec![view]);
    assert_eq!(query_result(&denied, 7), vec![refused(GatewayErrorCode::TokenInvalid)]);

    let mut revoked = Rig::live();
    let sent = revoked.command(Command::PlaceOrder { key: idem("late"), command: kis_place(account_dashed(), 1), confirm_high_value: false });
    revoked.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    revoked.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    let late = revoked.reply(calls(&sent)[0].id, denial());
    assert!(kis_view(&late).is_empty());
    assert_eq!(results(&late, &idem("late")), vec![refused(GatewayErrorCode::TokenInvalid)]);
}

fn kis_history(request: u64, from: &str, to: &str) -> Command {
    Command::QueryAccount { request, target: target(account_dashed()), query: AccountQuery::FillsRange { from: from.to_owned(), to: to.to_owned() } }
}

#[test]
fn a_kis_history_query_reads_the_range_in_one_chain_within_the_lookback() {
    let mut rig = Rig::live();
    rig.now = 1_794_963_600_000;
    let asked = rig.command(kis_history(1, "20260101", "20261113"));
    let call = calls(&asked)[0];
    assert_eq!(call.api_id, "TTTC0081R");
    assert!(call.path.contains("INQR_STRT_DT=20260821") && call.path.contains("INQR_END_DT=20261113"), "{}", call.path);
    let done = rig.reply(call.id, answer(r#"{"rt_cd":"0","msg_cd":"MCA00000","output1":[{"ord_dt":"20261113","odno":"0000501","pdno":"005930","sll_buy_dvsn_cd":"02","tot_ccld_qty":"2","avg_prvs":"70000","ord_tmd":"091005","excg_id_dvsn_Cd":"KRX"},{"ord_dt":"20261110","odno":"0000502","pdno":"005930","sll_buy_dvsn_cd":"01","tot_ccld_qty":"1","avg_prvs":"71000","ord_tmd":"101005","excg_id_dvsn_Cd":"KRX"}]}"#));
    match &query_result(&done, 1)[..] {
        [GatewayOutcome::Ok { reply: GatewayReply::FillsRange { days, unserved } }] => {
            assert_eq!(days.iter().map(|day| day.day.as_str()).collect::<Vec<_>>(), ["20261110", "20261113"]);
            assert_eq!(unserved, &Some(UnservedPast::ServedFrom { day: "20260821".to_owned() }));
        }
        other => panic!("{other:?}"),
    }
    let older = rig.command(kis_history(2, "20260101", "20260131"));
    assert!(calls(&older).is_empty());
    assert_eq!(query_result(&older, 2), vec![GatewayOutcome::Ok { reply: GatewayReply::FillsRange { days: Vec::new(), unserved: Some(UnservedPast::ServedFrom { day: "20260821".to_owned() }) } }]);
}
