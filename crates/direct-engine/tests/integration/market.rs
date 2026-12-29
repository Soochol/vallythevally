use contract::Broker;
use contract::SymbolCode;
use contract::feed::{BookRange, FeedVenue};
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerSessionState};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use direct_engine::{BookVenue, Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output, PoolView, VenueBook};
use serde_json::Value;

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const IP_BODY: &str = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const PING: &str = r#"{"trnm":"PING"}"#;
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
        self.command(Command::WantSymbols { symbols: symbols.iter().map(|n| symbol(*n)).collect(), held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() })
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
fn a_combined_book_with_an_expected_change_also_gives_the_expected_price_with_the_krx_previous_close() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.want(&[5930]);
    let values = serde_json::json!({"21": "085501", "41": "+35705", "61": "100", "51": "+35700", "71": "100", "121": "100", "125": "100", "291": "+35700", "292": "1200", "294": "+500"});
    let outputs = rig.frame(1, &serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": "005930_AL", "values": values}]}).to_string());
    let expected: Vec<(String, u32, u32)> = events(&outputs)
        .into_iter()
        .filter_map(|event| if let EngineEvent::Market { data, .. } = event { Some(data) } else { None })
        .flatten()
        .filter_map(|data| match data {
            MarketData::Expected { symbol, state } => Some((symbol.as_str().to_owned(), state.price, state.previous_close)),
            _ => None,
        })
        .collect();
    assert_eq!(expected, [("005930".to_owned(), 35_700, 35_200)]);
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
    rig.now += 40_000;
    rig.frame(1, PING);
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 20_000));
    rig.now += 20_000;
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
    rig.now += 40_000;
    rig.frame(1, PING);
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 20_000));
    rig.now += 20_000;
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
    let wanted = rig.command(Command::WantSymbols { symbols: vec![SymbolCode::parse("001").unwrap(), symbol(5930)], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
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
        r.command(Command::WantSymbols { symbols: vec![SymbolCode::parse("001").unwrap(), symbol(5930)], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() });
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

fn ten_level_combined_book_frame(code: &str, ask_base: u32, bid_base: u32) -> String {
    let mut values = serde_json::json!({"21": "093001", "121": "5500", "125": "5500", "6064": "3000", "6065": "3000", "6086": "2500", "6087": "2500"});
    for depth in 1..=10u32 {
        let krx = depth * 100;
        let nxt = if depth % 2 == 0 { depth * 50 } else { 0 };
        values[(40 + depth).to_string()] = serde_json::json!(format!("+{}", ask_base + depth * 100));
        values[(50 + depth).to_string()] = serde_json::json!(format!("-{}", bid_base - (depth - 1) * 100));
        values[(60 + depth).to_string()] = serde_json::json!((krx + nxt).to_string());
        values[(70 + depth).to_string()] = serde_json::json!((krx + nxt).to_string());
        values[(6043 + depth).to_string()] = serde_json::json!(krx.to_string());
        values[(6053 + depth).to_string()] = serde_json::json!(krx.to_string());
        values[(6065 + depth).to_string()] = serde_json::json!(nxt.to_string());
        values[(6075 + depth).to_string()] = serde_json::json!(nxt.to_string());
    }
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": format!("{code}_AL"), "values": values}]}).to_string()
}

fn ten_level_venue_book_frame(item: &str, ask_base: u32, bid_base: u32, total: u64) -> String {
    let mut values = serde_json::json!({"21": "093002", "121": total.to_string(), "125": total.to_string()});
    for depth in 1..=10u32 {
        values[(40 + depth).to_string()] = serde_json::json!(format!("+{}", ask_base + depth * 100));
        values[(50 + depth).to_string()] = serde_json::json!(format!("-{}", bid_base - (depth - 1) * 100));
        values[(60 + depth).to_string()] = serde_json::json!((depth * 10).to_string());
        values[(70 + depth).to_string()] = serde_json::json!((depth * 10).to_string());
    }
    serde_json::json!({"trnm": "REAL", "data": [{"type": "0D", "item": item, "values": values}]}).to_string()
}

fn market_books(outputs: &[Output]) -> Vec<(FeedVenue, usize, Option<u32>, Option<BookRange>)> {
    events(outputs)
        .into_iter()
        .filter_map(|event| if let EngineEvent::Market { data, .. } = event { Some(data) } else { None })
        .flatten()
        .filter_map(|data| match data {
            MarketData::Book { venue, state, .. } => Some((*venue, state.asks.len(), state.asks.first().map(|l| l.price), state.extracted_range)),
            _ => None,
        })
        .collect()
}

fn venue_book(n: usize, venue: BookVenue) -> VenueBook {
    VenueBook { symbol: symbol(n), venue }
}

#[test]
fn venue_book_registers_separately_falls_back_before_first_frame_and_prevents_combined_overwrite() {
    let mut rig = Rig::new();
    rig.live(1);
    let first = rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 2);
    let first_reg = market_sends(&first, 1);
    assert_eq!(first_reg.len(), 1);
    assert!(registered(&first_reg[0]).iter().all(|(_, item)| item == "005930_AL"));

    let after_combined_ack = rig.frame(1, REG_OK);
    let venue_reg = market_sends(&after_combined_ack, 1);
    assert_eq!(venue_reg.len(), 1);
    assert_eq!(registered(&venue_reg[0]), vec![("0D".to_owned(), "005930_NX".to_owned())]);
    assert!(market_sends(&rig.frame(1, REG_OK), 1).is_empty());

    let before_direct = rig.frame(1, &ten_level_combined_book_frame("005930", 71_000, 71_000));
    let expected_range = Some(BookRange { max_ask: Some(72_000), min_bid: Some(70_100) });
    assert_eq!(
        market_books(&before_direct),
        vec![
            (FeedVenue::Combined, 10, Some(71_100), None),
            (FeedVenue::Krx, 10, Some(71_100), expected_range),
            (FeedVenue::Nxt, 5, Some(71_200), expected_range),
        ]
    );

    let direct_nxt = rig.frame(1, &ten_level_venue_book_frame("005930_NX", 71_050, 70_950, 999));
    assert_eq!(market_books(&direct_nxt), vec![(FeedVenue::Nxt, 10, Some(71_150), None)]);

    let after_direct = rig.frame(1, &ten_level_combined_book_frame("005930", 71_000, 71_000));
    assert_eq!(
        market_books(&after_direct),
        vec![
            (FeedVenue::Combined, 10, Some(71_100), None),
            (FeedVenue::Krx, 10, Some(71_100), expected_range),
        ]
    );
}

#[test]
fn refused_venue_reg_preserves_combined_stream_and_retries_after_pause() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    let sent_venue = rig.frame(1, REG_OK);
    assert_eq!(registered(&market_sends(&sent_venue, 1)[0]), vec![("0D".to_owned(), "005930_NX".to_owned())]);

    let refused = rig.frame(1, &refusal("REG", 105115));
    assert!(closes(&refused).is_empty());
    assert!(!events(&refused).iter().any(|ev| matches!(ev, EngineEvent::Seats { release, .. } if !release.is_empty())));
    assert_eq!(rig.engine.pool().served_by(&symbol(5930)), Some(key_id(1)));
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(5930, BookVenue::Nxt)), None);

    assert!(events(&rig.frame(1, &trade_frame("005930", 71_200))).iter().any(|ev| matches!(ev, EngineEvent::Market { .. })));
    let combined = rig.frame(1, &ten_level_combined_book_frame("005930", 71_000, 71_000));
    assert_eq!(market_books(&combined).len(), 3);

    rig.now += 40_000;
    rig.frame(1, PING);
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 20_000));
    rig.now += 20_000;
    let retried = rig.send(Input::Tick);
    assert_eq!(registered(&market_sends(&retried, 1)[0]), vec![("0D".to_owned(), "005930_NX".to_owned())]);
}

#[test]
fn venue_book_capacity_evicts_grace_then_watchlist_and_never_other_windows() {
    let mut rig = Rig::new();
    rig.live(1);
    let syms: Vec<SymbolCode> = (0..198).map(symbol).collect();
    let full_windows = rig.command(Command::WantSymbols {
        symbols: syms.clone(),
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(198),
        venue_books: vec![venue_book(0, BookVenue::Nxt)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 198);
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(0, BookVenue::Nxt)), None);
    assert!(rig.engine.pool().overflow().is_empty());
    assert!(events(&full_windows).iter().any(|ev| matches!(ev, EngineEvent::Seats { overflow, .. } if overflow.is_empty())));

    let with_watchlist = rig.command(Command::WantSymbols {
        symbols: syms.clone(),
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(2),
        venue_books: vec![venue_book(0, BookVenue::Krx)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 198);
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(0, BookVenue::Krx)), Some(key_id(1)));
    assert_eq!(rig.engine.pool().overflow(), &[symbol(197)]);
    assert!(events(&with_watchlist).iter().any(|ev| matches!(ev, EngineEvent::Seats { release, overflow, .. } if *release == [(symbol(197), key_id(1))] && *overflow == [symbol(197)])));

    let syms_197: Vec<SymbolCode> = (0..197).map(symbol).collect();
    rig.now += 1_000;
    rig.command(Command::WantSymbols {
        symbols: syms_197.clone(),
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(2),
        venue_books: vec![venue_book(0, BookVenue::Krx)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 198);
    assert!(rig.engine.pool().overflow().is_empty());

    rig.now += 1_000;
    let into_grace = rig.command(Command::WantSymbols {
        symbols: syms_197.clone(),
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(2),
        venue_books: Vec::new(),
    });
    assert!(events(&into_grace).is_empty());
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(0, BookVenue::Krx)), Some(key_id(1)));

    rig.now += 1_000;
    let evict_grace = rig.command(Command::WantSymbols {
        symbols: syms_197,
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(2),
        venue_books: vec![venue_book(1, BookVenue::Nxt)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 198);
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(0, BookVenue::Krx)), None);
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(1, BookVenue::Nxt)), Some(key_id(1)));
    assert!(rig.engine.pool().overflow().is_empty());
    assert!(!events(&evict_grace).iter().any(|ev| matches!(ev, EngineEvent::Seats { .. })));
}

#[test]
fn venue_book_grace_cancels_on_reopen_expires_after_thirty_seconds_and_resumes_fallback() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    rig.frame(1, REG_OK);
    rig.frame(1, REG_OK);
    rig.frame(1, &ten_level_venue_book_frame("005930_NX", 71_050, 70_950, 999));

    let released = rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: Vec::new(),
    });
    assert!(market_sends(&released, 1).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 30_000));

    rig.now += 29_999;

    rig.frame(1, PING);
    let reopened = rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    assert!(market_sends(&reopened, 1).is_empty());
    assert_eq!(rig.engine.pool().next_venue_grace_ms(), None);

    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: Vec::new(),
    });
    let grace_deadline = rig.now + 30_000;
    rig.now = grace_deadline - 1;
    rig.frame(1, PING);
    assert!(market_sends(&rig.send(Input::Tick), 1).is_empty());

    rig.now = grace_deadline;

    rig.frame(1, PING);
    let expired = rig.send(Input::Tick);
    let removals = market_sends(&expired, 1);
    assert_eq!(removals.len(), 1);
    assert_eq!(removals[0]["trnm"], "REMOVE");
    assert_eq!(registered(&removals[0]), vec![("0D".to_owned(), "005930_NX".to_owned())]);
    assert_eq!(rig.engine.pool().served_by(&symbol(5930)), Some(key_id(1)));
    assert_eq!(rig.engine.pool().served_venue_by(&venue_book(5930, BookVenue::Nxt)), None);

    let fallback = rig.frame(1, &ten_level_combined_book_frame("005930", 71_000, 71_000));
    assert_eq!(market_books(&fallback).len(), 3);
}

#[test]
fn both_krx_and_nxt_venue_books_coexist_without_mixing_and_drop_independently() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Krx), venue_book(5930, BookVenue::Nxt)],
    });
    assert_eq!(rig.engine.pool().seats_used(&key_id(1)), 3);
    let reg_krx = rig.frame(1, REG_OK);
    assert_eq!(registered(&market_sends(&reg_krx, 1)[0]), vec![("0D".to_owned(), "005930".to_owned())]);
    let reg_nxt = rig.frame(1, REG_OK);
    assert_eq!(registered(&market_sends(&reg_nxt, 1)[0]), vec![("0D".to_owned(), "005930_NX".to_owned())]);
    assert!(market_sends(&rig.frame(1, REG_OK), 1).is_empty());

    let krx_out = rig.frame(1, &ten_level_venue_book_frame("005930", 71_000, 71_000, 1_111));
    assert_eq!(market_books(&krx_out), vec![(FeedVenue::Krx, 10, Some(71_100), None)]);
    let nxt_out = rig.frame(1, &ten_level_venue_book_frame("005930_NX", 72_000, 72_000, 2_222));
    assert_eq!(market_books(&nxt_out), vec![(FeedVenue::Nxt, 10, Some(72_100), None)]);

    let combined_only = rig.frame(1, &ten_level_combined_book_frame("005930", 70_000, 70_000));
    assert_eq!(market_books(&combined_only), vec![(FeedVenue::Combined, 10, Some(70_100), None)]);

    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    rig.now += 30_000;
    rig.frame(1, PING);
    let expired = rig.send(Input::Tick);
    let removals = market_sends(&expired, 1);
    assert_eq!(removals.len(), 1);
    assert_eq!(registered(&removals[0]), vec![("0D".to_owned(), "005930".to_owned())]);

    let after_krx_drop = rig.frame(1, &ten_level_combined_book_frame("005930", 70_000, 70_000));
    assert_eq!(
        market_books(&after_krx_drop),
        vec![
            (FeedVenue::Combined, 10, Some(70_100), None),
            (FeedVenue::Krx, 10, Some(70_100), Some(BookRange { max_ask: Some(71_000), min_bid: Some(69_100) })),
        ]
    );
}

#[test]
fn socket_close_clears_direct_venue_book_so_combined_falls_back_on_reconnect() {
    let mut rig = Rig::new();
    rig.live(1);
    rig.command(Command::WantSymbols {
        symbols: vec![symbol(5930)],
        held: Vec::new(),
        book_symbols: Vec::new(),
        windows: Some(1),
        venue_books: vec![venue_book(5930, BookVenue::Nxt)],
    });
    rig.frame(1, REG_OK);
    rig.frame(1, REG_OK);
    rig.frame(1, &ten_level_venue_book_frame("005930_NX", 71_050, 70_950, 999));

    rig.send(Input::WsClosed { key: key_id(1) });
    rig.now += 5_000;
    rig.send(Input::Tick);
    rig.send(Input::WsOpened { key: key_id(1) });
    rig.frame(1, LOGIN_OK);
    rig.frame(1, REG_OK);
    rig.frame(1, REG_OK);
    rig.frame(1, REG_OK);

    let before_direct = rig.frame(1, &ten_level_combined_book_frame("005930", 71_000, 71_000));
    assert_eq!(market_books(&before_direct).len(), 3);
}

fn want_levels(rig: &mut Rig, windows: &[usize], watched: &[usize]) -> Vec<Output> {
    let symbols = windows.iter().chain(watched).map(|n| symbol(*n)).collect();
    rig.command(Command::WantSymbols { symbols, held: Vec::new(), book_symbols: Vec::new(), windows: Some(windows.len()), venue_books: Vec::new() })
}

fn kinds_of(outputs: &[Output], item: &str) -> std::collections::BTreeSet<String> {
    all_registered(outputs, &[1]).into_iter().filter(|(_, _, got)| got == item).map(|(_, kind, _)| kind).collect()
}

fn kinds(names: &[&str]) -> std::collections::BTreeSet<String> {
    names.iter().map(|name| (*name).to_owned()).collect()
}

fn trade_stamped(hhmmss: &str) -> String {
    trade_frame("005930", 71_200).replace("093001", hhmmss)
}

fn at_open(second: i64) -> i64 {
    second * 1_000
}

const OPEN_STAMP: &str = "090000";

fn reconnects(outputs: &[Output]) -> bool {
    closes(outputs) == [key_id(1)]
}

fn go_live_again(rig: &mut Rig) {
    rig.now += 1_000;
    assert!(rig.send(Input::Tick).contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kiwoom, token: None }), "1초 뒤에 다시 연결한다");
    rig.send(Input::WsOpened { key: key_id(1) });
    rig.frame(1, LOGIN_OK);
    rig.frame(1, REG_OK);
    rig.frame(1, REG_OK);
}

fn live_at_open() -> Rig {
    let mut rig = Rig::new();
    rig.now = at_open(0);
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    rig.frame(1, &trade_stamped(OPEN_STAMP));
    rig
}

#[test]
fn a_watched_symbol_receives_trades_only_and_a_window_symbol_receives_every_type() {
    let mut rig = Rig::new();
    rig.live(1);
    let wanted = want_levels(&mut rig, &[5930], &[660]);
    assert_eq!(kinds_of(&wanted, "005930_AL"), kinds(&["0B", "0D", "0E", "0F", "0w"]));
    assert_eq!(kinds_of(&wanted, "000660_AL"), kinds(&["0B"]));
}

#[test]
fn opening_a_window_adds_the_missing_types_at_once_and_leaving_it_drops_them_after_thirty_seconds() {
    let mut rig = Rig::new();
    rig.live(1);
    want_levels(&mut rig, &[5930], &[660]);
    rig.frame(1, REG_OK);
    let moved = want_levels(&mut rig, &[660], &[5930]);
    assert_eq!(market_sends(&moved, 1)[0]["trnm"], "REG");
    assert_eq!(kinds_of(&moved, "000660_AL"), kinds(&["0D", "0E", "0F", "0w"]));
    assert!(market_sends(&rig.frame(1, REG_OK), 1).is_empty(), "막 떠난 종목은 아직 해지하지 않는다");
    rig.now += 29_999;
    rig.frame(1, PING);
    assert!(market_sends(&rig.send(Input::Tick), 1).is_empty());
    rig.now += 1;
    let mut outputs = rig.send(Input::Tick);
    let mut dropped = std::collections::BTreeSet::new();
    while let Some(message) = market_sends(&outputs, 1).first() {
        assert_eq!(message["trnm"], "REMOVE");
        dropped.extend(registered(message));
        outputs = rig.frame(1, REMOVE_OK);
    }
    assert_eq!(dropped, ["0D", "0E", "0F", "0w"].map(|kind| (kind.to_owned(), "005930_AL".to_owned())).into());
}

#[test]
fn a_symbol_reopened_within_thirty_seconds_keeps_its_types_without_any_message() {
    let mut rig = Rig::new();
    rig.live(1);
    want_levels(&mut rig, &[5930], &[]);
    rig.frame(1, REG_OK);
    want_levels(&mut rig, &[], &[5930]);
    rig.now += 10_000;
    rig.frame(1, PING);
    assert!(market_sends(&want_levels(&mut rig, &[5930], &[]), 1).is_empty());
    rig.now += 25_000;
    rig.frame(1, PING);
    assert!(market_sends(&rig.send(Input::Tick), 1).is_empty());
}

#[test]
fn a_feed_that_stays_more_than_five_seconds_behind_reconnects_and_then_waits_before_trying_again() {
    let mut rig = live_at_open();
    let mut reconnected_at = None;
    for _ in 0..60 {
        rig.now += 200;
        if reconnects(&rig.frame(1, &trade_stamped(OPEN_STAMP))) {
            reconnected_at = Some(rig.now);
            break;
        }
    }
    let reconnected_at = reconnected_at.expect("밀린 연결을 다시 연결한다");
    assert!((at_open(8)..=at_open(9)).contains(&reconnected_at), "{reconnected_at}");
    go_live_again(&mut rig);
    while rig.now < reconnected_at + 19_000 {
        rig.now += 200;
        assert!(!reconnects(&rig.frame(1, &trade_stamped(OPEN_STAMP))), "쉬는 시간에는 다시 끊지 않는다");
    }
}

#[test]
fn a_feed_that_never_catches_up_waits_twice_as_long_before_each_new_try() {
    let mut rig = live_at_open();
    let mut reconnected_at = Vec::new();
    while reconnected_at.len() < 6 {
        rig.now += 200;
        assert!(rig.now < at_open(900), "{reconnected_at:?}");
        if reconnects(&rig.frame(1, &trade_stamped(OPEN_STAMP))) {
            reconnected_at.push(rig.now);
            go_live_again(&mut rig);
        }
    }
    let waited: Vec<i64> = reconnected_at.windows(2).map(|pair| (pair[1] - pair[0] + 500) / 1_000).collect();
    assert_eq!(waited, [20, 40, 80, 160, 160]);
}

#[test]
fn a_few_old_prints_among_fresh_ones_do_not_reconnect() {
    let mut rig = live_at_open();
    for second in 1..=50 {
        rig.now = at_open(second);
        for _ in 0..10 {
            assert!(!reconnects(&rig.frame(1, &trade_stamped(OPEN_STAMP))));
        }
        assert!(!reconnects(&rig.frame(1, &trade_stamped(&format!("0900{second:02}")))));
    }
}

#[test]
fn a_pc_clock_that_is_a_minute_fast_is_not_taken_for_a_late_feed() {
    let mut rig = Rig::new();
    rig.now = at_open(60);
    rig.live(1);
    rig.want(&[5930]);
    rig.frame(1, REG_OK);
    for second in 0..50 {
        rig.now = at_open(60 + second);
        assert!(!reconnects(&rig.frame(1, &trade_stamped(&format!("0900{second:02}")))));
    }
}

#[test]
fn a_socket_that_says_nothing_for_thirty_seconds_is_opened_again() {
    let mut rig = live_at_open();
    rig.now += 29_999;
    assert!(!reconnects(&rig.send(Input::Tick)));
    rig.now += 1;
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now));
    assert!(reconnects(&rig.send(Input::Tick)));
}

#[test]
fn a_long_lived_socket_reopens_after_one_second_and_a_short_lived_one_after_five() {
    let mut rig = live_at_open();
    rig.now += 25_000;
    rig.frame(1, PING);
    rig.send(Input::WsClosed { key: key_id(1) });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 5_000));
    let mut rig = live_at_open();
    for _ in 0..3 {
        rig.now += 20_000;
        rig.frame(1, PING);
    }
    rig.send(Input::WsClosed { key: key_id(1) });
    assert_eq!(rig.engine.next_wake_ms(), Some(rig.now + 1_000));
}
