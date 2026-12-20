use contract::Broker;
use contract::SymbolCode;
use contract::feed::FeedVenue;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerSessionState};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use direct_engine::{Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output, PoolView};
use serde_json::Value;

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const IP_BODY: &str = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const REMOVE_OK: &str = r#"{"trnm":"REMOVE","return_code":0,"return_msg":""}"#;

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn broker_key(n: u8) -> BrokerKey {
    BrokerKey {
        broker: Broker::Kiwoom,
        label: format!("키{n}"),
        app_key: SecretText::new(format!("APPKEY-{n}")),
        app_secret: SecretText::new(format!("APPSECRET-{n}")),
        hts_id: None,
        account_no: Some(BrokerAccountNo::parse(&format!("5000000{n}")).unwrap()),
    }
}

fn symbol(n: usize) -> SymbolCode {
    SymbolCode::parse(&format!("{n:06}")).unwrap()
}

fn http_calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|output| if let Output::Event(event) = output { Some(event) } else { None }).collect()
}

fn sent(outputs: &[Output], key: u8) -> Vec<Value> {
    outputs
        .iter()
        .filter_map(|output| match output {
            Output::WsSend { key: to, text } if *to == key_id(key) => serde_json::from_str(text.expose()).ok(),
            _ => None,
        })
        .collect()
}

fn market_sends(outputs: &[Output], key: u8) -> Vec<Value> {
    sent(outputs, key).into_iter().filter(|message| matches!(message["trnm"].as_str(), Some("REG" | "REMOVE")) && message["data"][0]["item"][0] != "").collect()
}

fn closes(outputs: &[Output]) -> Vec<BrokerKeyFingerprint> {
    outputs.iter().filter_map(|output| if let Output::WsClose { key } = output { Some(*key) } else { None }).collect()
}

fn registered(message: &Value) -> Vec<(String, String)> {
    message["data"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|entry| {
            let kind = entry["type"][0].as_str().unwrap().to_owned();
            entry["item"].as_array().unwrap().iter().map(move |item| (kind.clone(), item.as_str().unwrap().to_owned()))
        })
        .collect()
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn trade_frame(code: &str, price: u32) -> String {
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0B", "item": format!("{code}_AL"), "values": {"20": "093001", "10": format!("+{price}"), "15": "+7", "13": "700", "11": "0", "9081": "KRX"}}]}).to_string()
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

    fn want(&mut self, symbols: &[usize]) -> Vec<Output> {
        self.command(Command::WantSymbols { symbols: symbols.iter().map(|n| symbol(*n)).collect(), held: Vec::new(), book_symbols: Vec::new() })
    }

    fn frame(&mut self, n: u8, text: &str) -> Vec<Output> {
        self.send(Input::WsFrame { key: key_id(n), text: text.to_owned() })
    }

    fn up_to_registering(&mut self, n: u8) {
        let issued = self.command(Command::AddKey { id: key_id(n), key: broker_key(n) });
        let call = http_calls(&issued)[0].id;
        self.send(Input::Http { id: call, result: answer(TOKEN_BODY) });
        self.send(Input::WsOpened { key: key_id(n) });
        self.frame(n, LOGIN_OK);
    }

    fn live(&mut self, n: u8) -> Vec<Output> {
        self.up_to_registering(n);
        self.frame(n, REG_OK)
    }
}

fn all_registered(outputs: &[Output], keys: &[u8]) -> Vec<(u8, String, String)> {
    keys.iter().flat_map(|key| market_sends(outputs, *key).into_iter().flat_map(move |message| registered(&message).into_iter().map(move |(kind, item)| (*key, kind, item)))).collect()
}

#[test]
fn a_key_disabled_before_it_is_added_never_asks_for_a_token() {
    let mut rig = Rig::new();
    rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    let added = rig.command(Command::AddKey { id: key_id(1), key: broker_key(1) });
    assert!(http_calls(&added).is_empty());
    assert!(events(&added).contains(&&EngineEvent::Key { key: key_id(1), view: direct_engine::KeyView::Disabled }));
    let enabled = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: false });
    assert_eq!(http_calls(&enabled).len(), 1);
}

#[test]
fn symbols_are_registered_per_key_with_four_types_only_after_the_account_registration() {
    let mut rig = Rig::new();
    rig.up_to_registering(1);
    rig.up_to_registering(2);
    let wanted = rig.want(&[5930, 660]);
    assert!(market_sends(&wanted, 1).is_empty() && market_sends(&wanted, 2).is_empty(), "계좌 등록이 끝나기 전에는 시세 등록이 없다");
    let first = rig.frame(1, REG_OK);
    let second = rig.frame(2, REG_OK);
    let mut got = all_registered(&first, &[1, 2]);
    got.extend(all_registered(&second, &[1, 2]));
    assert_eq!(got.len(), 10, "{got:?}");
    for code in ["005930_AL", "000660_AL"] {
        let owners: std::collections::BTreeSet<u8> = got.iter().filter(|(_, _, item)| item == code).map(|(key, _, _)| *key).collect();
        let kinds: std::collections::BTreeSet<&str> = got.iter().filter(|(_, _, item)| item == code).map(|(_, kind, _)| kind.as_str()).collect();
        assert_eq!(owners.len(), 1, "{code}는 한 키만 받는다");
        assert_eq!(kinds, ["0B", "0D", "0E", "0F", "0w"].into());
    }
}

#[test]
fn registrations_go_one_message_at_a_time_in_batches_of_fifty_and_removals_come_first() {
    let mut rig = Rig::new();
    rig.live(1);
    let symbols: Vec<usize> = (1..=30).collect();
    let first = rig.want(&symbols);
    let sizes = |outputs: &[Output]| market_sends(outputs, 1).iter().map(|message| registered(message).len()).collect::<Vec<_>>();
    assert_eq!(sizes(&first), [50]);
    assert!(sizes(&rig.want(&symbols)).is_empty(), "응답 전에는 다음 글을 보내지 않는다");
    assert_eq!(sizes(&rig.frame(1, REG_OK)), [50]);
    assert_eq!(sizes(&rig.frame(1, REG_OK)), [50]);
    assert!(sizes(&rig.frame(1, REG_OK)).is_empty());
    let moved = rig.want(&[31]);
    let removal = market_sends(&moved, 1);
    assert_eq!((removal[0]["trnm"].as_str(), removal[0]["data"][0]["type"][0].as_str()), (Some("REMOVE"), Some("0B")), "해지가 먼저다");
    assert_eq!(removal[0]["data"][0]["item"].as_array().unwrap().len(), 30);
    for _ in 0..4 {
        rig.frame(1, REMOVE_OK);
    }
    let added = rig.frame(1, REMOVE_OK);
    let reg = market_sends(&added, 1);
    assert_eq!(reg[0]["trnm"], "REG");
    assert_eq!(registered(&reg[0]).len(), 5);
}

#[test]
fn a_reopened_socket_registers_everything_again_after_the_account_registration() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    rig.send(Input::WsClosed { key: key_id(1) });
    rig.now += 5_000;
    let reopened = rig.send(Input::Tick);
    assert!(reopened.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kiwoom, token: None }));
    rig.send(Input::WsOpened { key: key_id(1) });
    let logged_in = rig.frame(1, LOGIN_OK);
    assert!(market_sends(&logged_in, 1).is_empty());
    let live = rig.frame(1, REG_OK);
    assert_eq!(all_registered(&live, &[1]).len(), 5);
}

#[test]
fn a_real_frame_of_a_wanted_symbol_becomes_one_market_event_and_others_make_none() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    let out = rig.frame(1, &trade_frame("005930", 71_200));
    let [EngineEvent::Market { key, data }] = events(&out).as_slice() else { panic!("{out:?}") };
    assert_eq!(*key, key_id(1));
    let [
        MarketData::Trades { symbol, prints, .. },
        MarketData::Quote { symbol: combined_symbol, venue: contract::feed::FeedVenue::Combined, state: combined_state },
        MarketData::Quote { symbol: krx_symbol, venue: contract::feed::FeedVenue::Krx, state: krx_state },
    ] = data.as_slice() else { panic!("{data:?}") };
    assert_eq!((symbol.as_str(), prints[0].price, prints[0].quantity), ("005930", 71_200, 7));
    assert_eq!((combined_symbol.as_str(), combined_state.price, combined_state.previous_close, combined_state.volume), ("005930", 71_200, 71_200, 700));
    assert_eq!((krx_symbol.as_str(), krx_state.price, krx_state.previous_close, krx_state.open, krx_state.high, krx_state.low, krx_state.volume, krx_state.traded_won), ("005930", 71_200, 71_200, 0, 0, 0, 0, 0));
    assert!(events(&rig.frame(1, &trade_frame("000660", 130_000))).is_empty());
    rig.want(&[]);
    assert!(events(&rig.frame(1, &trade_frame("005930", 71_200))).is_empty(), "해지한 종목의 글은 버린다");
}

#[test]
fn one_combined_book_registration_gives_the_book_of_every_venue() {
    let mut rig = Rig::new();
    rig.live(1);
    let registrations = rig.want(&[5930]);
    let book_items: Vec<String> = market_sends(&registrations, 1).iter().flat_map(registered).filter(|(kind, _)| kind == "0D").map(|(_, item)| item).collect();
    assert_eq!(book_items, ["005930_AL"]);
    let values = serde_json::json!({"21": "093001", "41": "+71100", "61": "30", "6044": "20", "6066": "10", "51": "-71000", "71": "7", "6054": "3", "6076": "4", "121": "30", "125": "7", "6064": "20", "6065": "3", "6086": "10", "6087": "4"});
    let outputs = rig.frame(1, &serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": "005930_AL", "values": values}]}).to_string());
    let books: Vec<(FeedVenue, u64)> = events(&outputs)
        .into_iter()
        .filter_map(|event| if let EngineEvent::Market { data, .. } = event { Some(data) } else { None })
        .flatten()
        .map(|data| match data {
            MarketData::Book { venue, state, .. } => (*venue, state.total_ask_quantity),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(books, [(FeedVenue::Combined, 30), (FeedVenue::Krx, 20), (FeedVenue::Nxt, 10)]);
}

#[test]
fn a_disabled_key_closes_its_socket_and_its_symbols_are_registered_on_the_other_key() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    let wanted = rig.want(&[1, 2, 3]);
    let initial = all_registered(&wanted, &[1, 2]);
    assert_eq!(initial.len(), 15, "{initial:?}");
    rig.frame(1, REG_OK);
    rig.frame(2, REG_OK);
    let disabled = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    assert_eq!(closes(&disabled), [key_id(1)]);
    assert!(market_sends(&disabled, 1).is_empty());
    let moved = all_registered(&disabled, &[2]);
    let moved_items: std::collections::BTreeSet<&str> = moved.iter().map(|(_, _, item)| item.as_str()).collect();
    assert_eq!((moved.len(), moved_items), (10, ["000001_AL", "000003_AL"].into()));
}

#[test]
fn an_ip_rejection_closes_every_socket_without_a_removal_and_a_reconnect_registers_again() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    rig.want(&[5930, 660]);
    rig.frame(1, REG_OK);
    rig.frame(2, REG_OK);
    let third = rig.command(Command::AddKey { id: key_id(3), key: broker_key(3) });
    let halted = rig.send(Input::Http { id: http_calls(&third)[0].id, result: answer(IP_BODY) });
    let mut closed = closes(&halted);
    closed.sort();
    assert_eq!(closed, [key_id(1), key_id(2)]);
    assert!(market_sends(&halted, 1).is_empty() && market_sends(&halted, 2).is_empty(), "정지 때는 해지 글을 보내지 않는다");
    assert!(events(&halted).iter().any(|event| matches!(event, EngineEvent::Seats { pool: PoolView::IpRegistrationNeeded { .. }, .. })));
    let reconnect = rig.command(Command::Reconnect);
    let calls = http_calls(&reconnect);
    assert_eq!(calls.len(), 3);
    for call in calls {
        rig.send(Input::Http { id: call.id, result: answer(TOKEN_BODY) });
    }
    let mut total = Vec::new();
    for n in [1, 2, 3] {
        rig.send(Input::WsOpened { key: key_id(n) });
        rig.frame(n, LOGIN_OK);
        total.extend(all_registered(&rig.frame(n, REG_OK), &[n]));
    }
    assert_eq!(total.len(), 10, "{total:?}");
}

#[test]
fn an_unanswered_registration_closes_the_socket_after_the_timeout() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    assert_eq!(rig.engine.next_wake_ms().map(|at| at - rig.now), Some(10_000));
    rig.now += 10_000;
    let out = rig.send(Input::Tick);
    assert_eq!(closes(&out), [key_id(1)]);
    assert!(events(&out).iter().any(|event| matches!(event, EngineEvent::Session { state: BrokerSessionState::Reconnecting, .. })));
}

fn refusal(control: &str, code: i64) -> String {
    serde_json::json!({"trnm": control, "return_code": code, "return_msg": "거절"}).to_string()
}

#[test]
fn a_rate_limited_registration_is_sent_once_more_after_a_second_on_the_same_socket() {
    let mut rig = Rig::new();
    rig.live(1);
    let first = market_sends(&rig.want(&[5930]), 1);
    let out = rig.frame(1, &refusal("REG", 105110));
    assert!(closes(&out).is_empty() && market_sends(&out, 1).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 1_000));
    rig.now += 1_000;
    let resent = rig.send(Input::Tick);
    assert_eq!(market_sends(&resent, 1), first);
    rig.frame(1, REG_OK);
    assert!(events(&rig.frame(1, &trade_frame("005930", 71_200))).iter().any(|event| matches!(event, EngineEvent::Market { .. })));
}

#[test]
fn a_refused_registration_gives_up_only_its_symbols_and_asks_again_after_a_minute() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    rig.want(&[5930, 660]);
    let out = rig.frame(1, &refusal("REG", 105115));
    assert!(closes(&out).is_empty());
    assert!(events(&out).iter().any(|event| matches!(event, EngineEvent::Seats { release, overflow, .. } if *release == [(symbol(660), key_id(1))] && *overflow == [symbol(660)])));
    assert!(events(&rig.frame(1, &trade_frame("005930", 71_200))).iter().any(|event| matches!(event, EngineEvent::Market { .. })));
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 60_000));
    rig.now += 60_000;
    let again = all_registered(&rig.send(Input::Tick), &[1]);
    assert!(!again.is_empty() && again.iter().all(|(_, _, item)| item.starts_with("000660")), "{again:?}");
}

#[test]
fn a_refused_removal_keeps_the_socket_and_goes_on_with_the_next_registration() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    let mut out = rig.want(&[660]);
    while market_sends(&out, 1).iter().any(|message| message["trnm"] == "REMOVE") {
        out = rig.frame(1, &refusal("REMOVE", 305003));
        assert!(closes(&out).is_empty());
    }
    assert!(all_registered(&out, &[1]).iter().any(|(_, _, item)| item.starts_with("000660")));
}

#[test]
fn a_refused_vi_feed_keeps_the_socket_and_is_asked_again_after_a_minute() {
    let mut rig = Rig::new();
    rig.live(1);
    assert_eq!(sent(&rig.command(Command::WantVi { wanted: true }), 1).len(), 1);
    let out = rig.frame(1, &refusal("REG", 105115));
    assert!(closes(&out).is_empty() && sent(&out, 1).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 60_000));
    rig.now += 60_000;
    assert_eq!(sent(&rig.send(Input::Tick), 1).len(), 1);
}

#[test]
fn a_market_event_carries_no_secret_word_in_its_json() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    let out = rig.frame(1, &trade_frame("005930", 71_200));
    let json = serde_json::to_string(&events(&out)).unwrap();
    assert!(json.contains("\"type\":\"market\""), "{json}");
    for banned in ["token", "TOKEN", "APPKEY", "APPSECRET", "app_secret", "SecretText"] {
        assert!(!json.contains(banned), "{banned}");
    }
}

#[test]
#[ignore]
fn probe_ten_thousand_real_frames_for_wanted_and_unwanted_symbols() {
    let mut rig = Rig::new();
    rig.live(1);
    let wanted: Vec<usize> = (1..=100).collect();
    rig.want(&wanted);
    for _ in 0..8 {
        rig.frame(1, REG_OK);
    }
    let frames: Vec<String> = (0..10_000).map(|n| trade_frame(&format!("{:06}", 1 + n % 200), 70_000 + (n % 50) as u32)).collect();
    let started = std::time::Instant::now();
    let mut produced = 0;
    for text in &frames {
        produced += events(&rig.frame(1, text)).len();
    }
    let elapsed = started.elapsed();
    println!("10000 frames (half wanted): {elapsed:?}, {:?} per frame, {produced} market events", elapsed / 10_000);
    assert_eq!(produced, 5_000);
}

fn index_frame(code: &str) -> String {
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0J", "item": code, "values": {"20": "093001", "10": "+2650.12", "11": "+12.30", "12": "+0.47", "15": "+1000", "13": "250000"}}]}).to_string()
}

fn vi_frame(code: &str) -> String {
    serde_json::json!({"trnm": "REAL", "data": [{"type": "1h", "item": code, "values": {"9068": "1", "9069": "1", "1221": "+70000", "1236": "+63000", "1223": "093001", "1224": "000000"}}]}).to_string()
}

fn registered_types(outputs: &[Output], key: u8) -> Vec<(String, String)> {
    sent(outputs, key).iter().filter(|message| message["trnm"] == "REG").flat_map(registered).collect()
}

#[test]
fn an_index_is_registered_as_0j_only_and_its_frame_becomes_an_index_event() {
    let mut rig = Rig::new();
    rig.live(1);
    let wanted = rig.command(Command::WantSymbols { symbols: vec![SymbolCode::parse("001").unwrap(), symbol(5930)], held: Vec::new(), book_symbols: Vec::new() });
    let first = registered_types(&wanted, 1);
    assert!(first.contains(&("0J".to_owned(), "001".to_owned())));
    assert!(!first.iter().any(|(kind, item)| item == "001" && kind != "0J"));
    assert!(!first.iter().any(|(kind, item)| item == "005930_AL" && kind == "0J"));
    let indexed = rig.frame(1, &index_frame("001"));
    let [EngineEvent::Market { data, .. }] = events(&indexed)[..] else { panic!("{indexed:?}") };
    assert!(matches!(data[..], [MarketData::Index { .. }]), "{data:?}");
    assert!(events(&rig.frame(1, &index_frame("101"))).is_empty(), "구독하지 않은 지수는 버린다");
}

#[test]
fn the_vi_feed_is_registered_once_on_one_live_key_and_its_frames_become_vi_events() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    let wanted = rig.command(Command::WantVi { wanted: true });
    assert_eq!(registered_types(&wanted, 1), vec![("1h".to_owned(), String::new())]);
    assert!(registered_types(&wanted, 2).is_empty());
    assert!(sent(&rig.frame(1, REG_OK), 1).is_empty());
    let alert = rig.frame(1, &vi_frame("005930"));
    let [EngineEvent::Market { data, .. }] = events(&alert)[..] else { panic!("{alert:?}") };
    assert!(matches!(data[..], [MarketData::Vi { .. }]), "{data:?}");
    assert!(events(&rig.frame(2, &vi_frame("005930"))).is_empty(), "VI를 맡지 않은 키의 프레임은 버린다");
}

#[test]
fn the_vi_feed_moves_to_another_key_when_its_holder_stops_and_stops_when_unwanted() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.live(2);
    rig.command(Command::WantVi { wanted: true });
    rig.frame(1, REG_OK);
    let moved = rig.command(Command::SetKeyDisabled { id: key_id(1), disabled: true });
    assert_eq!(registered_types(&moved, 2), vec![("1h".to_owned(), String::new())]);
    rig.frame(2, REG_OK);
    rig.command(Command::WantVi { wanted: false });
    assert!(events(&rig.frame(2, &vi_frame("005930"))).is_empty());
}

#[test]
fn step_frame_matches_step_ws_frame_for_every_frame_kind() {
    let mut a = Rig::new();
    let mut b = Rig::new();
    for r in [&mut a, &mut b] {
        r.live(1);
        r.command(Command::WantSymbols { symbols: vec![SymbolCode::parse("001").unwrap(), symbol(5930)], held: Vec::new(), book_symbols: Vec::new() });
        r.command(Command::WantVi { wanted: true });
    }
    let frames = [
        REG_OK.to_owned(),
        trade_frame("005930", 71_200),
        index_frame("001"),
        vi_frame("005930"),
        r#"{"trnm":"PING"}"#.to_owned(),
    ];
    for text in &frames {
        a.now += 10;
        b.now += 10;
        let out_a = a.send(Input::WsFrame { key: key_id(1), text: text.clone() });
        let out_b = b.engine.step_frame(b.now, key_id(1), text);
        assert_eq!(out_a, out_b, "frame mismatch: {text}");
    }
}
