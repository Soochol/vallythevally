use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderFunding, OrderPrice, OrderSide, OrderVenue};
use contract::secret::SecretText;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HostCapabilities, HttpCall, HttpResult, Input, Output, Policy};
use serde_json::{Value, json};

const KIS_TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN","access_token_token_expired":"2099-12-31 23:59:59","expires_in":86400}"#;
const KIS_SHORT_TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN-1","expires_in":600}"#;
const KIS_REFRESHED_TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN-2","expires_in":86400}"#;
const KIS_APPROVAL: &str = r#"{"approval_key":"FAKE-KIS-APPROVAL"}"#;
const KIS_REG_OK: &str = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"0","msg_cd":"OPSP0000","output":{"key":"FAKE-NOTICE-KEY-0123456789abcdef","iv":"FAKE-NOTICE-IV-0"}}}"#;
const KIS_WS_REJECTED: &str = r#"{"header":{"tr_id":"H0STCNI0","tr_key":"fakeuser"},"body":{"rt_cd":"9","msg_cd":"OPSQ2000"}}"#;

const DAY_MS: i64 = 1_765_764_000_000;

fn kis_key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([22; 32])
}

fn kis_account() -> BrokerAccountNo {
    BrokerAccountNo::parse("50012356-01").unwrap()
}

fn kis_target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: kis_account() }
}

fn samsung() -> SymbolCode {
    SymbolCode::parse("005930").unwrap()
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("kis-tag-{tag}-aaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
}

fn kis_broker_key() -> BrokerKey {
    BrokerKey {
        broker: Broker::Kis,
        label: "한투".to_owned(),
        app_key: SecretText::new("KIS-APP".to_owned()),
        app_secret: SecretText::new("KIS-SEC".to_owned()),
        hts_id: Some("fakeuser".to_owned()),
        account_no: Some(kis_account()),
    }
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

fn kis_ack(number: &str) -> HttpResult {
    answer(&format!(r#"{{"rt_cd":"0","msg_cd":"APBK0013","output":{{"ODNO":"{number}"}}}}"#))
}

fn place_kis(side: OrderSide, price: u32, quantity: u32, funding: OrderFunding) -> OrderCommand {
    OrderCommand::Place { target: kis_target(), symbol: samsung(), side, venue: OrderVenue::Krx, price: OrderPrice::Limit { price }, quantity, funding }
}

fn kis_credit_holdings_body(loan_date: &str) -> String {
    json!({
        "rt_cd": "0",
        "msg_cd": "MCA00000",
        "output1": [{
            "pdno": "005930",
            "hldg_qty": "10",
            "ord_psbl_qty": "10",
            "pchs_avg_pric": "70000",
            "prpr": "71000",
            "evlu_pfls_amt": "10000",
            "loan_amt": "500000",
            "loan_dt": loan_date
        }],
        "output2": []
    })
    .to_string()
}

fn kis_open_orders_body(rows: &[(&str, &str)]) -> String {
    let items: Vec<Value> = rows
        .iter()
        .enumerate()
        .map(|(index, (odno, side))| {
            json!({
                "odno": odno,
                "pdno": "005930",
                "sll_buy_dvsn_cd": side,
                "ord_dvsn_cd": "00",
                "ord_qty": "3",
                "psbl_qty": "3",
                "ord_unpr": "70000",
                "ord_tmd": format!("0930{:02}", index),
                "ord_gno_brno": "91252",
                "excg_id_dvsn_cd": "KRX"
            })
        })
        .collect();
    json!({ "rt_cd": "0", "msg_cd": "MCA00000", "output": items }).to_string()
}

fn open_credit_flags(outputs: &[Output], request: u64) -> Vec<(String, bool)> {
    let items = events(outputs)
        .into_iter()
        .find_map(|event| match event {
            EngineEvent::AccountQueryResult { request: got, outcome: GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items } }, .. } if *got == request => Some(items),
            _ => None,
        })
        .expect("open orders reply expected");
    items.iter().map(|item| (item.order_no.as_str().to_owned(), item.credit)).collect()
}

struct KisRig {
    engine: Engine,
    now: i64,
    next_request: u64,
}

impl KisRig {
    fn connected() -> KisRig {
        Self::with_token(KIS_TOKEN)
    }

    fn with_token(token_body: &str) -> KisRig {
        let mut rig = KisRig {
            engine: Engine::with_policy(DAY_MS, Policy { capabilities: HostCapabilities { kis: true }, ..Policy::default() }),
            now: DAY_MS + 1_000,
            next_request: 1,
        };
        let added = rig.command(Command::AddKey { id: kis_key_id(), key: kis_broker_key() });
        rig.finish_auth(&added, token_body);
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
        self.command(Command::PlaceOrder { key: idem(tag), command })
    }

    fn accept_credit_buy(&mut self, tag: &str, number: &str) {
        let placed = self.order(tag, place_kis(OrderSide::Buy, 70_000, 1, OrderFunding::Credit));
        self.reply(calls(&placed)[0].id, kis_ack(number));
    }

    fn start_open_orders(&mut self) -> (u64, u64) {
        let request = self.next_request;
        self.next_request += 1;
        let out = self.command(Command::QueryAccount { request, target: kis_target(), query: AccountQuery::OpenOrders });
        (request, calls(&out)[0].id)
    }

    fn query_open_credit_flags(&mut self, rows: &[(&str, &str)]) -> Vec<(String, bool)> {
        let (request, call_id) = self.start_open_orders();
        let out = self.reply(call_id, answer(&kis_open_orders_body(rows)));
        open_credit_flags(&out, request)
    }

    fn finish_auth(&mut self, token_outputs: &[Output], token_body: &str) -> Vec<Output> {
        let authed = self.reply(calls(token_outputs)[0].id, answer(token_body));
        self.finish_socket(&authed)
    }

    fn finish_socket(&mut self, approval_outputs: &[Output]) -> Vec<Output> {
        self.reply(calls(approval_outputs)[0].id, answer(KIS_APPROVAL));
        self.send(Input::WsOpened { key: kis_key_id() });
        self.send(Input::WsFrame { key: kis_key_id(), text: KIS_REG_OK.to_owned() })
    }

    fn reconnect_socket(&mut self) {
        self.now += Policy::default().retry_ms;
        let reopen = self.send(Input::Tick);
        let connected = self.finish_socket(&reopen);
        assert!(events(&connected).iter().any(|event| *event == &EngineEvent::Session { key: kis_key_id(), state: BrokerSessionState::Connected }));
    }
}

#[test]
fn kis_credit_tag_survives_open_orders_in_flight_during_credit_order_accept() {
    let mut rig = KisRig::connected();
    rig.accept_credit_buy("old-filled", "0002100");
    rig.accept_credit_buy("existing", "0002101");

    let (stale_req, stale_call) = rig.start_open_orders();
    rig.accept_credit_buy("new-during-open", "0002102");

    let stale_reply = rig.reply(stale_call, answer(&kis_open_orders_body(&[("0002101", "02")])));
    assert_eq!(open_credit_flags(&stale_reply, stale_req), vec![("0002101".to_owned(), true)]);

    assert_eq!(
        rig.query_open_credit_flags(&[("0002100", "02"), ("0002101", "02"), ("0002102", "02")]),
        vec![("0002100".to_owned(), false), ("0002101".to_owned(), true), ("0002102".to_owned(), true)],
    );

    let (_, drop_call) = rig.start_open_orders();
    rig.send(Input::WsClosed { key: kis_key_id() });
    rig.accept_credit_buy("during-drop", "0002103");
    rig.reply(drop_call, answer(&kis_open_orders_body(&[("0002101", "02")])));

    assert_eq!(
        rig.query_open_credit_flags(&[("0002101", "02"), ("0002102", "02"), ("0002103", "02")]),
        vec![("0002101".to_owned(), true), ("0002102".to_owned(), true), ("0002103".to_owned(), true)],
    );
}

#[test]
fn kis_credit_tag_survives_ws_closed_and_close_authed_socket_reconnect() {
    let mut rig = KisRig::connected();

    let cash = rig.order("reconn-cash", place_kis(OrderSide::Buy, 70_000, 1, OrderFunding::Cash));
    rig.reply(calls(&cash)[0].id, kis_ack("0002200"));
    rig.accept_credit_buy("reconn-buy", "0002201");

    let credit_sell = rig.order("reconn-sell", place_kis(OrderSide::Sell, 71_000, 3, OrderFunding::Credit));
    let sent_sell = rig.reply(calls(&credit_sell)[0].id, answer(&kis_credit_holdings_body("20261205")));
    rig.reply(calls(&sent_sell)[0].id, kis_ack("0002202"));

    let rows = [("0002200", "02"), ("0002201", "02"), ("0002202", "01")];
    let want = vec![("0002200".to_owned(), false), ("0002201".to_owned(), true), ("0002202".to_owned(), true)];

    let closed = rig.send(Input::WsClosed { key: kis_key_id() });
    assert!(events(&closed).iter().any(|event| *event == &EngineEvent::Session { key: kis_key_id(), state: BrokerSessionState::Reconnecting }));
    rig.reconnect_socket();
    assert_eq!(rig.query_open_credit_flags(&rows), want);

    let forced_close = rig.send(Input::WsFrame { key: kis_key_id(), text: KIS_WS_REJECTED.to_owned() });
    assert!(forced_close.iter().any(|output| matches!(output, Output::WsClose { key } if *key == kis_key_id())));
    assert!(events(&forced_close).iter().any(|event| *event == &EngineEvent::Session { key: kis_key_id(), state: BrokerSessionState::Reconnecting }));
    rig.reconnect_socket();
    assert_eq!(rig.query_open_credit_flags(&rows), want);
}

#[test]
fn kis_credit_tag_survives_scheduled_token_refresh() {
    let mut rig = KisRig::with_token(KIS_SHORT_TOKEN);
    rig.accept_credit_buy("refresh-buy", "0002250");

    let wake = rig.engine.next_wake_ms().expect("scheduled token refresh wake");
    rig.now = wake;
    let refresh = rig.engine.step(rig.now, Input::Tick);
    assert_eq!(calls(&refresh).len(), 1);
    rig.reply(calls(&refresh)[0].id, answer(KIS_REFRESHED_TOKEN));

    assert_eq!(rig.query_open_credit_flags(&[("0002250", "02")]), vec![("0002250".to_owned(), true)]);
}

#[test]
fn kis_credit_tag_clears_on_key_disable_and_reenable() {
    let mut rig = KisRig::connected();
    rig.accept_credit_buy("clear-disable", "0002301");

    rig.command(Command::SetKeyDisabled { id: kis_key_id(), disabled: true });
    let reenabled = rig.command(Command::SetKeyDisabled { id: kis_key_id(), disabled: false });
    rig.finish_auth(&reenabled, KIS_TOKEN);

    assert_eq!(rig.query_open_credit_flags(&[("0002301", "02")]), vec![("0002301".to_owned(), false)]);
}

#[test]
fn kis_credit_tag_clears_on_token_rejection_and_retry_reauth() {
    let mut rig = KisRig::connected();
    rig.accept_credit_buy("clear-retry", "0002302");

    rig.command(Command::TokenRejected { id: kis_key_id() });
    let retried = rig.command(Command::RetryKey { id: kis_key_id() });
    rig.finish_auth(&retried, KIS_TOKEN);

    assert_eq!(rig.query_open_credit_flags(&[("0002302", "02")]), vec![("0002302".to_owned(), false)]);
}

#[test]
fn kis_credit_tag_clears_on_key_remove_and_readd() {
    let mut rig = KisRig::connected();
    rig.accept_credit_buy("clear-remove", "0002303");

    rig.command(Command::RemoveKey { id: kis_key_id() });
    let readded = rig.command(Command::AddKey { id: kis_key_id(), key: kis_broker_key() });
    rig.finish_auth(&readded, KIS_TOKEN);

    assert_eq!(rig.query_open_credit_flags(&[("0002303", "02")]), vec![("0002303".to_owned(), false)]);
}

#[test]
fn kis_credit_tag_ignores_late_revoked_order_ack_after_reauth() {
    let mut rig = KisRig::connected();
    let placed = rig.order("clear-late-ack", place_kis(OrderSide::Buy, 70_000, 1, OrderFunding::Credit));
    let pending_call_id = calls(&placed)[0].id;

    rig.command(Command::SetKeyDisabled { id: kis_key_id(), disabled: true });
    let reenabled = rig.command(Command::SetKeyDisabled { id: kis_key_id(), disabled: false });
    rig.finish_auth(&reenabled, KIS_TOKEN);
    rig.reply(pending_call_id, kis_ack("0002304"));

    assert_eq!(rig.query_open_credit_flags(&[("0002304", "02")]), vec![("0002304".to_owned(), false)]);
}
