use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{Command, Engine, EngineEvent, HttpCall, HttpResult, Input, KeyView, Output, Policy, PoolView, RestOutcome, RestRefusal};

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const BAD_TOKEN_BODY: &str = r#"{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#;
const IP_BODY: &str = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;
const RATE_BODY: &str = r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10000]"}"#;
const ACK_BODY: &str = r#"{"ord_no":"0000123","return_code":0,"return_msg":"주문이 완료되었습니다"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn account(n: u8) -> BrokerAccountNo {
    BrokerAccountNo::parse(&format!("5000000{n}")).unwrap()
}

fn broker_key(n: u8, broker: Broker) -> BrokerKey {
    BrokerKey { broker, label: format!("키{n}"), app_key: SecretText::new(format!("APPKEY-{n}")), app_secret: SecretText::new(format!("APPSECRET-{n}")), hts_id: None, account_no: Some(account(n)) }
}

fn symbol(n: usize) -> SymbolCode {
    SymbolCode::parse(&format!("{n:06}")).unwrap()
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("order-{tag}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
}

fn place(n: u8, quantity: u32) -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(n) }, symbol: symbol(5930), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity, funding: contract::gateway::OrderFunding::Cash }
}

fn http_calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|output| if let Output::Event(event) = output { Some(event) } else { None }).collect()
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn result_of<'a>(outputs: &'a [Output], key: &IdempotencyKey) -> Vec<&'a GatewayOutcome> {
    events(outputs).into_iter().filter_map(|event| match event {
        EngineEvent::OrderResult { key: got, outcome } if got == key => Some(outcome),
        _ => None,
    }).collect()
}

fn refused(code: GatewayErrorCode) -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code, retry_at_ms: None, manual_action_required: false } }
}

struct Rig {
    engine: Engine,
    now: i64,
}

impl Rig {
    fn new() -> Rig {
        Rig { engine: Engine::new(0), now: 1_000 }
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        self.engine.step(self.now, input)
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn add(&mut self, n: u8) -> Vec<Output> {
        self.command(Command::AddKey { id: key_id(n), key: broker_key(n, Broker::Kiwoom) })
    }

    fn add_without_account(&mut self, n: u8) -> Vec<Output> {
        let mut key = broker_key(n, Broker::Kiwoom);
        key.account_no = None;
        self.command(Command::AddKey { id: key_id(n), key })
    }

    fn reply(&mut self, call: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id: call, result })
    }

    fn frame(&mut self, n: u8, text: &str) -> Vec<Output> {
        self.send(Input::WsFrame { key: key_id(n), text: text.to_owned() })
    }

    fn live(&mut self, n: u8) {
        let issued = self.add(n);
        let call = http_calls(&issued)[0].id;
        self.reply(call, answer(TOKEN_BODY));
        self.send(Input::WsOpened { key: key_id(n) });
        self.frame(n, LOGIN_OK);
        self.frame(n, REG_OK);
    }
}

#[test]
fn a_new_key_issues_a_token_then_opens_the_account_socket_and_goes_live() {
    let mut rig = Rig::new();
    let issued = rig.add(1);
    let calls = http_calls(&issued);
    assert_eq!(calls.len(), 1);
    assert_eq!((calls[0].api_id.as_str(), calls[0].path.as_str()), ("au10001", "/oauth2/token"));
    assert!(calls[0].body.expose().contains("APPKEY-1") && calls[0].body.expose().contains("APPSECRET-1") && calls[0].token.is_none());
    assert!(events(&issued).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Issuing }));
    let ready = rig.reply(calls[0].id, answer(TOKEN_BODY));
    assert!(ready.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kiwoom, token: None }));
    assert!(events(&ready).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Ready }));
    let login = rig.send(Input::WsOpened { key: key_id(1) });
    let Output::WsSend { text, .. } = &login[0] else { panic!("{login:?}") };
    assert_eq!(text.expose(), r#"{"token":"FAKE-TOKEN-0000","trnm":"LOGIN"}"#);
    let registered = rig.frame(1, LOGIN_OK);
    let Output::WsSend { text, .. } = &registered[0] else { panic!("{registered:?}") };
    assert!(text.expose().contains(r#""trnm":"REG""#));
    let live = rig.frame(1, REG_OK);
    assert!(events(&live).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Connected }));
}

#[test]
fn a_ping_is_echoed_and_an_account_frame_is_reported_only_for_the_keys_own_account() {
    let mut rig = Rig::new();
    rig.live(1);
    let echoed = rig.frame(1, r#"{"trnm":"PING"}"#);
    assert_eq!(echoed, vec![Output::WsSend { key: key_id(1), text: SecretText::new(r#"{"trnm":"PING"}"#.to_owned()) }]);
    let own = r#"{"trnm":"REAL","data":[{"type":"00","item":"","values":{"9201":"50000001","9203":"0000123","913":"체결","915":"+2"}}]}"#;
    let reported = rig.frame(1, own);
    assert_eq!(events(&reported), vec![&EngineEvent::Account { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(1) }, update: AccountUpdate::OrderChanged { order_no: Some(contract::gateway::OrderNo::parse("0000123").unwrap()), filled_quantity: Some(2), order: None } }]);
    let other = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000009"}}]}"#;
    assert!(rig.frame(1, other).is_empty());
    let balance = r#"{"trnm":"REAL","data":[{"type":"04","item":"","values":{"9201":"50000001"}}]}"#;
    assert_eq!(events(&rig.frame(1, balance)), vec![&EngineEvent::Account { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(1) }, update: AccountUpdate::BalanceChanged { holding: None } }]);
}

#[test]
fn wanted_symbols_are_spread_over_the_live_keys_and_reported_as_seats() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    let seats = rig.command(Command::WantSymbols { symbols: (0..300).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let [EngineEvent::Seats { subscribe, release, overflow, pool }] = events(&seats)[..] else { panic!("{seats:?}") };
    assert_eq!((subscribe.len(), release.len(), overflow.len(), *pool), (300, 0, 0, PoolView::Running));
    assert_eq!(subscribe.iter().filter(|(_, key)| *key == key_id(1)).count(), 150);
    let overflowed = rig.command(Command::WantSymbols { symbols: (0..500).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let [EngineEvent::Seats { overflow, .. }] = events(&overflowed)[..] else { panic!("{overflowed:?}") };
    assert_eq!(overflow.len(), 500 - 396);
}

#[test]
fn a_rejected_token_blocks_that_key_and_moves_its_share_and_is_not_reissued_by_time() {
    let mut rig = Rig::new();
    rig.live(1);
    let issued = rig.add(2);
    rig.command(Command::WantSymbols { symbols: (0..100).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let blocked = rig.reply(http_calls(&issued)[0].id, answer(BAD_TOKEN_BODY));
    assert!(events(&blocked).contains(&&EngineEvent::Key { key: key_id(2), view: KeyView::Blocked { reason: direct_engine::event::BlockView::TokenRejected, since_ms: 1_000 } }));
    assert!(events(&blocked).contains(&&EngineEvent::Session { key: key_id(2), state: BrokerSessionState::AuthBlocked }));
    rig.now += 3_600_000;
    assert!(http_calls(&rig.send(Input::Tick)).is_empty());
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 100);
    let retried = rig.command(Command::RetryKey { id: key_id(2) });
    assert_eq!(http_calls(&retried).len(), 1);
}

#[test]
fn an_ip_rejection_stops_every_key_and_nothing_resumes_until_the_user_reconnects() {
    let mut rig = Rig::new();
    rig.live(1);
    let issued = rig.add(2);
    rig.command(Command::WantSymbols { symbols: (0..100).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let stopped = rig.reply(http_calls(&issued)[0].id, answer(IP_BODY));
    assert!(stopped.contains(&Output::WsClose { key: key_id(1) }));
    let seats = events(&stopped).into_iter().find_map(|event| if let EngineEvent::Seats { subscribe, release, pool, .. } = event { Some((subscribe, release, pool)) } else { None });
    let (subscribe, release, pool) = seats.expect("seats event");
    assert!(subscribe.is_empty() && release.len() == 100);
    assert!(matches!(pool, PoolView::IpRegistrationNeeded { .. }));
    rig.now += 3_600_000;
    assert!(http_calls(&rig.send(Input::Tick)).is_empty());
    assert!(http_calls(&rig.command(Command::RetryKey { id: key_id(1) })).is_empty());
    let resumed = rig.command(Command::Reconnect);
    assert_eq!(http_calls(&resumed).len(), 2);
    assert!(events(&resumed).iter().any(|event| matches!(event, EngineEvent::Seats { pool: PoolView::Running, .. })));
}

#[test]
fn a_transient_failure_retries_the_token_only_after_the_delay() {
    let mut rig = Rig::new();
    let issued = rig.add(1);
    rig.reply(http_calls(&issued)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert_eq!(rig.engine.next_wake_ms(), Some(1_000 + direct_engine::engine::RETRY_MS));
    rig.now += 4_999;
    assert!(http_calls(&rig.send(Input::Tick)).is_empty());
    rig.now += 1;
    assert_eq!(http_calls(&rig.send(Input::Tick)).len(), 1);
}

#[test]
fn a_disabled_key_closes_its_socket_and_hands_its_symbols_over() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    rig.command(Command::WantSymbols { symbols: (0..100).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let off = rig.command(Command::SetKeyDisabled { id: key_id(2), disabled: true });
    assert!(off.contains(&Output::WsClose { key: key_id(2) }));
    assert!(events(&off).contains(&&EngineEvent::Key { key: key_id(2), view: KeyView::Disabled }));
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 100);
    assert_eq!(http_calls(&rig.command(Command::SetKeyDisabled { id: key_id(2), disabled: false })).len(), 1);
}

#[test]
fn a_socket_that_drops_reconnects_after_the_delay_and_a_key_owned_elsewhere_stops() {
    let mut rig = Rig::new();
    rig.live(1);
    let dropped = rig.send(Input::WsClosed { key: key_id(1) });
    assert!(events(&dropped).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::Reconnecting }));
    rig.now += direct_engine::engine::RETRY_MS;
    assert!(rig.send(Input::Tick).contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kiwoom, token: None }));
    let taken = rig.command(Command::KeyInUseElsewhere { id: key_id(1) });
    assert!(events(&taken).contains(&&EngineEvent::Session { key: key_id(1), state: BrokerSessionState::KeyInUseElsewhere }));
}

#[test]
fn a_login_rejection_blocks_the_key() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.send(Input::WsClosed { key: key_id(1) });
    rig.now += direct_engine::engine::RETRY_MS;
    rig.send(Input::Tick);
    rig.send(Input::WsOpened { key: key_id(1) });
    let blocked = rig.frame(1, r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8005]"}"#);
    assert!(events(&blocked).iter().any(|event| matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. })));
}

#[test]
fn an_order_is_refused_when_the_command_is_outside_the_engine() {
    let mut rig = Rig::new();
    rig.live(1);
    let kis = OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kis, broker_account: account(1) }, symbol: symbol(5930), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Market, quantity: 1, funding: contract::gateway::OrderFunding::Cash };
    assert_eq!(result_of(&rig.command(Command::PlaceOrder { key: idem("b"), command: kis, confirm_high_value: false }), &idem("b")), vec![&refused(GatewayErrorCode::Unsupported)]);
    let market_amend = OrderCommand::Amend { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(1) }, symbol: symbol(5930), original_order_no: contract::gateway::OrderNo::parse("1").unwrap(), price: OrderPrice::Market, quantity: 1 };
    assert_eq!(result_of(&rig.command(Command::PlaceOrder { key: idem("c"), command: market_amend, confirm_high_value: false }), &idem("c")), vec![&refused(GatewayErrorCode::Unsupported)]);
    assert_eq!(result_of(&rig.command(Command::PlaceOrder { key: idem("d"), command: place(1, 0), confirm_high_value: false }), &idem("d")), vec![&refused(GatewayErrorCode::BusinessRejected)]);
    assert_eq!(result_of(&rig.command(Command::PlaceOrder { key: idem("e"), command: place(7, 1), confirm_high_value: false }), &idem("e")), vec![&refused(GatewayErrorCode::UnknownBrokerAccount)]);
}

#[test]
fn an_order_is_sent_with_the_keys_token_and_an_accepted_reply_settles_it_and_a_repeat_is_a_duplicate() {
    let mut rig = Rig::new();
    rig.live(1);
    let sent = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 3), confirm_high_value: false });
    let call = http_calls(&sent)[0].clone();
    assert_eq!((call.api_id.as_str(), call.path.as_str()), ("kt10000", "/api/dostk/ordr"));
    assert_eq!(call.token.as_ref().map(SecretText::expose), Some("FAKE-TOKEN-0000"));
    assert_eq!(serde_json::from_str::<serde_json::Value>(call.body.expose()).unwrap()["ord_qty"], "3");
    let waiting = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 3), confirm_high_value: false });
    assert!(waiting.is_empty());
    let settled = rig.reply(call.id, answer(ACK_BODY));
    let accepted = |duplicate| GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: contract::gateway::OrderNo::parse("0000123").unwrap(), duplicate } };
    assert_eq!(result_of(&settled, &idem("a")), vec![&accepted(true), &accepted(false)]);
    let again = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 3), confirm_high_value: false });
    assert_eq!(result_of(&again, &idem("a")), vec![&accepted(true)]);
    let conflict = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 4), confirm_high_value: false });
    assert_eq!(result_of(&conflict, &idem("a")), vec![&refused(GatewayErrorCode::IdempotencyConflict)]);
}

#[test]
fn an_order_that_never_connected_is_forgotten_and_one_lost_after_sending_is_held_and_fences_the_account() {
    let mut rig = Rig::new();
    rig.live(1);
    let first = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 1), confirm_high_value: false });
    let unsent = rig.reply(http_calls(&first)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(result_of(&unsent, &idem("a")), vec![&refused(GatewayErrorCode::BrokerUnavailable)]);
    let retry = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 1), confirm_high_value: false });
    assert_eq!(http_calls(&retry).len(), 1);
    let lost = rig.reply(http_calls(&retry)[0].id, HttpResult::Failed { stage: FailStage::ReadBody, timed_out: true });
    assert!(events(&lost).contains(&&EngineEvent::OrderUnresolved { key: idem("a") }));
    let [GatewayOutcome::Err { error }] = result_of(&lost, &idem("a"))[..] else { panic!("{lost:?}") };
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::Unknown, true));
    let fenced = rig.command(Command::PlaceOrder { key: idem("b"), command: place(1, 1), confirm_high_value: false });
    let [GatewayOutcome::Err { error }] = result_of(&fenced, &idem("b"))[..] else { panic!("{fenced:?}") };
    assert_eq!(error.code, GatewayErrorCode::UnknownPending);
}

#[test]
fn a_sixth_order_in_the_same_second_waits_for_the_window_and_a_rate_reply_is_resent_twice_then_refused() {
    let mut rig = Rig::new();
    rig.live(1);
    for n in 0..5 {
        let sent = rig.command(Command::PlaceOrder { key: idem(&format!("w{n}")), command: place(1, 1), confirm_high_value: false });
        assert_eq!(http_calls(&sent).len(), 1);
    }
    let waiting = rig.command(Command::PlaceOrder { key: idem("w5"), command: place(1, 1), confirm_high_value: false });
    assert!(http_calls(&waiting).is_empty());
    let wake = rig.engine.next_wake_ms().expect("queued order");
    assert!(wake > rig.now);
    rig.now = wake;
    let released = rig.send(Input::Tick);
    assert_eq!(http_calls(&released).len(), 1);

    let mut rig = Rig::new();
    rig.live(1);
    let mut call = http_calls(&rig.command(Command::PlaceOrder { key: idem("r"), command: place(1, 1), confirm_high_value: false }))[0].id;
    for _ in 0..2 {
        let resent = rig.reply(call, HttpResult::Answered { status: 429, body: RATE_BODY.to_owned(), next_key: None, continues_without_key: false });
        assert!(result_of(&resent, &idem("r")).is_empty());
        rig.now = rig.engine.next_wake_ms().unwrap_or(rig.now);
        let released = if http_calls(&resent).is_empty() { rig.send(Input::Tick) } else { resent };
        call = http_calls(&released)[0].id;
    }
    let last = rig.reply(call, HttpResult::Answered { status: 429, body: RATE_BODY.to_owned(), next_key: None, continues_without_key: false });
    assert_eq!(result_of(&last, &idem("r")), vec![&refused(GatewayErrorCode::RateLimited)]);
    let next = rig.command(Command::PlaceOrder { key: idem("after"), command: place(1, 1), confirm_high_value: false });
    assert!(http_calls(&next).is_empty(), "the last refusal also holds the window");
    rig.now = rig.engine.next_wake_ms().expect("held order");
    assert_eq!(http_calls(&rig.send(Input::Tick)).len(), 1);
}

#[test]
fn an_order_refused_for_an_unregistered_ip_stops_the_pool_and_a_stopped_pool_refuses_new_orders() {
    let mut rig = Rig::new();
    rig.live(1);
    let sent = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 1), confirm_high_value: false });
    let stopped = rig.reply(http_calls(&sent)[0].id, answer(IP_BODY));
    assert_eq!(result_of(&stopped, &idem("a")), vec![&refused(GatewayErrorCode::AuthBlocked)]);
    assert!(events(&stopped).iter().any(|event| matches!(event, EngineEvent::Seats { pool: PoolView::IpRegistrationNeeded { .. }, .. })));
    let next = rig.command(Command::PlaceOrder { key: idem("b"), command: place(1, 1), confirm_high_value: false });
    let [GatewayOutcome::Err { error }] = result_of(&next, &idem("b"))[..] else { panic!("{next:?}") };
    assert_eq!((error.code, error.manual_action_required), (GatewayErrorCode::AuthBlocked, true));
}

#[test]
fn only_wire_frames_carry_a_secret_and_no_event_or_debug_text_shows_one() {
    let mut rig = Rig::new();
    let mut all = rig.add(1);
    let call = http_calls(&all)[0].id;
    all.extend(rig.reply(call, answer(TOKEN_BODY)));
    all.extend(rig.send(Input::WsOpened { key: key_id(1) }));
    all.extend(rig.frame(1, LOGIN_OK));
    all.extend(rig.frame(1, REG_OK));
    all.extend(rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 1), confirm_high_value: false }));
    for output in &all {
        let debug = format!("{output:?}");
        assert!(!debug.contains("FAKE-TOKEN") && !debug.contains("APPSECRET") && !debug.contains("APPKEY"), "{debug}");
        if let Output::Event(event) = output {
            let json = serde_json::to_string(event).unwrap();
            assert!(!json.contains("FAKE-TOKEN") && !json.contains("APPSECRET") && !json.contains("APPKEY"), "{json}");
        }
    }
}

#[test]
fn a_key_for_a_broker_the_engine_does_not_place_is_reported_unsupported_and_not_pooled() {
    let mut rig = Rig::new();
    let out = rig.command(Command::AddKey { id: key_id(3), key: broker_key(3, Broker::Kis) });
    assert_eq!(events(&out), vec![&EngineEvent::Key { key: key_id(3), view: KeyView::Unsupported }]);
    assert_eq!(rig.engine.pool().usable_keys(), 0);
}

#[test]
fn input_and_output_round_trip_through_json_with_the_tagged_shape() {
    let input = Input::Command(Command::WantSymbols { symbols: vec![symbol(5930)], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let text = serde_json::to_string(&input).unwrap();
    assert_eq!(text, r#"{"type":"command","value":{"type":"want_symbols","symbols":["005930"]}}"#);
    assert_eq!(serde_json::from_str::<Input>(&text).unwrap(), input);
    let output = Output::WsClose { key: key_id(1) };
    assert_eq!(serde_json::from_str::<Output>(&serde_json::to_string(&output).unwrap()).unwrap(), output);
}

#[test]
fn an_order_for_a_symbol_the_market_cannot_take_is_refused_without_retry_and_keeps_the_path_open() {
    let mut rig = Rig::new();
    rig.live(1);
    let sent = rig.command(Command::PlaceOrder { key: idem("a"), command: place(1, 1), confirm_high_value: false });
    let body = r#"{"return_code":20,"return_msg":"NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]"}"#;
    let refused_out = rig.reply(http_calls(&sent)[0].id, answer(body));
    assert_eq!(result_of(&refused_out, &idem("a")), vec![&refused(GatewayErrorCode::BusinessRejected)]);
    assert!(http_calls(&refused_out).is_empty());
    assert!(!events(&refused_out).iter().any(|event| matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. } | EngineEvent::Seats { .. } | EngineEvent::OrderUnresolved { .. })));
    rig.now += 10_000;
    let next = rig.command(Command::PlaceOrder { key: idem("b"), command: place(1, 1), confirm_high_value: false });
    assert_eq!(http_calls(&next).len(), 1);
}

#[test]
fn the_host_sets_the_retry_delay_and_can_turn_token_retries_off() {
    let mut slow = Rig { engine: Engine::with_policy(0, Policy { retry_ms: 60_000, retry_token: true, learn_account: true, ..Policy::default() }), now: 1_000 };
    let issued = slow.add(1);
    slow.reply(http_calls(&issued)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert_eq!(slow.engine.next_wake_ms(), Some(61_000));

    let mut quiet = Rig { engine: Engine::with_policy(0, Policy { retry_ms: 5_000, retry_token: false, learn_account: true, ..Policy::default() }), now: 1_000 };
    let issued = quiet.add(1);
    let failed = quiet.reply(http_calls(&issued)[0].id, HttpResult::Failed { stage: FailStage::Connect, timed_out: false });
    assert!(events(&failed).iter().all(|event| !matches!(event, EngineEvent::Key { view: KeyView::Blocked { .. }, .. })));
    assert_eq!(quiet.engine.next_wake_ms(), None, "토큰 재시도를 끄면 스스로 깨지 않는다");
    quiet.now += 3_600_000;
    assert!(http_calls(&quiet.send(Input::Tick)).is_empty());
    assert_eq!(http_calls(&quiet.command(Command::RetryKey { id: key_id(1) })).len(), 1, "호스트가 다시 시키면 받는다");
}

#[test]
fn a_token_the_host_lent_out_and_saw_rejected_blocks_the_key_and_is_not_reissued_by_time() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    rig.command(Command::WantSymbols { symbols: (0..100).map(symbol).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
    let blocked = rig.command(Command::TokenRejected { id: key_id(2) });
    assert!(events(&blocked).contains(&&EngineEvent::Key { key: key_id(2), view: KeyView::Blocked { reason: direct_engine::event::BlockView::TokenRejected, since_ms: 1_000 } }));
    assert!(blocked.contains(&Output::WsClose { key: key_id(2) }));
    rig.now += 3_600_000;
    assert!(http_calls(&rig.send(Input::Tick)).is_empty());
    assert_eq!(http_calls(&rig.command(Command::RetryKey { id: key_id(2) })).len(), 1);
    assert!(rig.command(Command::TokenRejected { id: key_id(9) }).is_empty(), "모르는 키는 무시한다");
}

#[test]
fn an_ip_refusal_the_host_saw_on_a_lent_token_stops_the_pool_like_one_from_the_engine() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    let stopped = rig.command(Command::IpRejected { id: key_id(1) });
    assert!(stopped.contains(&Output::WsClose { key: key_id(2) }));
    assert!(events(&stopped).iter().any(|event| matches!(event, EngineEvent::Seats { pool: PoolView::IpRegistrationNeeded { .. }, .. })));
    assert_eq!(http_calls(&rig.command(Command::Reconnect)).len(), 2);
}

#[test]
fn a_host_that_keeps_account_numbers_itself_stops_the_engine_from_asking_for_them() {
    let mut rig = Rig { engine: Engine::with_policy(0, Policy { retry_ms: 5_000, retry_token: true, learn_account: false, ..Policy::default() }), now: 1_000 };
    let issued = rig.add_without_account(1);
    let after_token = rig.reply(http_calls(&issued)[0].id, answer(TOKEN_BODY));
    assert!(http_calls(&after_token).is_empty());
    rig.now += 3_600_000;
    assert!(http_calls(&rig.send(Input::Tick)).iter().all(|call| call.api_id != "ka00001"));
}

const CHART_BODY: &str = r#"{"stk_cd":"005930","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;

fn rest(rig: &mut Rig, request: u64, key: u8, api_id: &str) -> Vec<Output> {
    rig.command(Command::CallRest { request, key: key_id(key), api_id: api_id.to_owned(), body: "{}".to_owned(), continue_key: Some("PAGE-2".to_owned()) })
}

fn rest_outcome(outputs: &[Output], request: u64) -> Option<RestOutcome> {
    events(outputs).into_iter().find_map(|event| match event {
        EngineEvent::RestResult { request: got, outcome } if *got == request => Some(outcome.clone()),
        _ => None,
    })
}

#[test]
fn a_rest_call_goes_out_with_the_keys_token_and_the_raw_answer_comes_back() {
    let mut rig = Rig::new();
    rig.live(1);
    let sent = rest(&mut rig, 7, 1, "ka10081");
    let call = http_calls(&sent)[0].clone();
    assert_eq!((call.api_id.as_str(), call.path.as_str(), call.continue_key.as_deref()), ("ka10081", "/api/dostk/chart", Some("PAGE-2")));
    assert_eq!(call.token.as_ref().map(|token| token.expose()), Some("FAKE-TOKEN-0000"));
    let done = rig.reply(call.id, HttpResult::Answered { status: 200, body: CHART_BODY.to_owned(), next_key: Some("PAGE-3".to_owned()), continues_without_key: false });
    assert_eq!(rest_outcome(&done, 7), Some(RestOutcome::Answered { status: 200, body: CHART_BODY.to_owned(), next_key: Some("PAGE-3".to_owned()) }));
}

#[test]
fn a_rest_call_is_refused_for_the_issue_api_an_unknown_api_or_a_key_without_a_token() {
    let mut rig = Rig::new();
    rig.live(1);
    assert_eq!(rest_outcome(&rest(&mut rig, 1, 1, "au10001"), 1), Some(RestOutcome::Refused { reason: RestRefusal::UnknownApi }));
    assert_eq!(rest_outcome(&rest(&mut rig, 2, 1, "zz99999"), 2), Some(RestOutcome::Refused { reason: RestRefusal::UnknownApi }));
    assert_eq!(rest_outcome(&rest(&mut rig, 3, 1, "au10002"), 3), Some(RestOutcome::Refused { reason: RestRefusal::UnknownApi }));
    assert_eq!(rest_outcome(&rest(&mut rig, 3, 9, "ka10081"), 3), Some(RestOutcome::Refused { reason: RestRefusal::NotConnected }));
}

#[test]
fn a_rest_answer_that_rejects_the_token_blocks_the_key_and_a_lost_connection_is_reported() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    let first = http_calls(&rest(&mut rig, 1, 1, "ka10081"))[0].id;
    let blocked = rig.reply(first, answer(BAD_TOKEN_BODY));
    assert!(matches!(rest_outcome(&blocked, 1), Some(RestOutcome::Answered { .. })));
    assert!(events(&blocked).iter().any(|event| matches!(event, EngineEvent::Key { key, view: KeyView::Blocked { .. } } if *key == key_id(1))));
    let second = http_calls(&rest(&mut rig, 2, 2, "ka10081"))[0].id;
    let lost = rig.reply(second, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert_eq!(rest_outcome(&lost, 2), Some(RestOutcome::Unreached { timed_out: true }));
    let ip = http_calls(&rest(&mut rig, 3, 2, "ka10081"))[0].id;
    let stopped = rig.reply(ip, answer(IP_BODY));
    assert!(events(&stopped).iter().any(|event| matches!(event, EngineEvent::Seats { pool: PoolView::IpRegistrationNeeded { .. }, .. })));
}
