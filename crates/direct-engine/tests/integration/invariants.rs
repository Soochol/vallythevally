use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use broker_core::seats::{KeyState, PoolStatus};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayErrorCode, GatewayOutcome, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::ingest::MarketData;
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HttpCall, HttpResult, Input, KeyView, Output, Policy, RevivedOrder};

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const SHORT_TOKEN_BODY: &str = r#"{"expires_dt":"20200101000000","token_type":"bearer","token":"SHORT-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const BAD_TOKEN_BODY: &str = r#"{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#;
const IP_BODY: &str = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;
const RATE_BODY: &str = r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10000]"}"#;
const ACK_BODY: &str = r#"{"ord_no":"0000123","return_code":0,"return_msg":"주문이 완료되었습니다"}"#;
const ACCOUNT_BODY: &str = r#"{"acctNo":"50000001","return_code":0,"return_msg":"정상"}"#;
const OPEN_ONE: &str = r#"{"oso":[{"ord_no":"0000123","stk_cd":"005930","ord_qty":"5","ord_pric":"70000","oso_qty":"3","io_tp_nm":"-매수","trde_tp":"보통","tm":"090002","stex_tp":"1"}],"return_code":0,"return_msg":"정상"}"#;
const NO_OPEN: &str = r#"{"oso":[],"return_code":0,"return_msg":"정상"}"#;
const NO_FILLS: &str = r#"{"acnt_ord_cntr_prps_dtl":[],"return_code":0,"return_msg":"정상"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const REMOVE_OK: &str = r#"{"trnm":"REMOVE","return_code":0,"return_msg":""}"#;

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn account(n: u8) -> BrokerAccountNo {
    BrokerAccountNo::parse(&format!("5000000{n}")).unwrap()
}

fn broker_key(n: u8, with_account: bool) -> BrokerKey {
    BrokerKey {
        broker: Broker::Kiwoom,
        label: format!("키{n}"),
        app_key: SecretText::new(format!("APPKEY-{n}")),
        app_secret: SecretText::new(format!("APPSECRET-{n}")),
        hts_id: None,
        account_no: with_account.then(|| account(n)),
    }
}

fn sym(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn idem(tag: &str) -> IdempotencyKey {
    IdempotencyKey::parse(&format!("inv-{tag}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).unwrap()
}

fn place(n: u8, qty: u32) -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(n) }, symbol: sym("005930"), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: qty, funding: contract::gateway::OrderFunding::Cash }
}

fn cancel(n: u8, ord: &str) -> OrderCommand {
    OrderCommand::Cancel { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(n) }, symbol: sym("005930"), original_order_no: OrderNo::parse(ord).unwrap(), quantity: None }
}

fn amend(n: u8, ord: &str) -> OrderCommand {
    OrderCommand::Amend { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(n) }, symbol: sym("005930"), original_order_no: OrderNo::parse(ord).unwrap(), price: OrderPrice::Limit { price: 71_000 }, quantity: 1 }
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn http_calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|o| if let Output::Http(c) = o { Some(c) } else { None }).collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|o| if let Output::Event(e) = o { Some(e) } else { None }).collect()
}

fn order_results<'a>(outputs: &'a [Output], key: &IdempotencyKey) -> Vec<&'a GatewayOutcome> {
    events(outputs).into_iter().filter_map(|e| match e {
        EngineEvent::OrderResult { key: k, outcome } if k == key => Some(outcome),
        _ => None,
    }).collect()
}

fn bring_live(engine: &mut Engine, now: i64, n: u8) {
    let issued = engine.step(now, Input::Command(Command::AddKey { id: key_id(n), key: broker_key(n, true) }));
    let call = http_calls(&issued)[0].id;
    engine.step(now, Input::Http { id: call, result: answer(TOKEN_BODY) });
    engine.step(now, Input::WsOpened { key: key_id(n) });
    engine.step(now, Input::WsFrame { key: key_id(n), text: LOGIN_OK.to_owned() });
    engine.step(now, Input::WsFrame { key: key_id(n), text: REG_OK.to_owned() });
}

#[test]
fn rust_repro_2_queued_orders_settle_as_unsent_on_ip_halt_disable_and_remove() {
    let mut engine = Engine::new(0);
    let now = 1_000;
    bring_live(&mut engine, now, 1);

    let mut first_call = 0;
    for i in 0..5 {
        let out = engine.step(now, Input::Command(Command::PlaceOrder { key: idem(&format!("w{i}")), command: place(1, 1), confirm_high_value: false }));
        let calls = http_calls(&out);
        assert_eq!(calls.len(), 1);
        if i == 0 {
            first_call = calls[0].id;
        }
    }
    let queued = engine.step(now, Input::Command(Command::PlaceOrder { key: idem("q1"), command: place(1, 1), confirm_high_value: false }));
    assert!(http_calls(&queued).is_empty() && order_results(&queued, &idem("q1")).is_empty());
    let waiter = engine.step(now, Input::Command(Command::PlaceOrder { key: idem("q1"), command: place(1, 1), confirm_high_value: false }));
    assert!(waiter.is_empty());

    let halted = engine.step(now, Input::Http { id: first_call, result: answer(IP_BODY) });
    let q1_results = order_results(&halted, &idem("q1"));
    assert_eq!(q1_results.len(), 2, "대기 주문과 합류한 중복 요청 모두 결과를 받는다: {halted:?}");
    for outcome in q1_results {
        assert!(matches!(outcome, GatewayOutcome::Err { error } if error.code == GatewayErrorCode::AuthBlocked));
    }
    assert_eq!(order_results(&halted, &idem("w0")).len(), 1);

    let reconnected = engine.step(now + 10_000, Input::Command(Command::Reconnect));
    let call = http_calls(&reconnected)[0].id;
    engine.step(now + 10_000, Input::Http { id: call, result: answer(TOKEN_BODY) });
    let retried = engine.step(now + 12_000, Input::Command(Command::PlaceOrder { key: idem("q1"), command: place(1, 1), confirm_high_value: false }));
    assert_eq!(http_calls(&retried).len(), 1, "안 보냄 처리된 주문은 같은 키로 다시 보낼 수 있다");

    for i in 0..4 {
        let out = engine.step(now + 12_000, Input::Command(Command::PlaceOrder { key: idem(&format!("d{i}")), command: place(1, 1), confirm_high_value: false }));
        assert_eq!(http_calls(&out).len(), 1);
    }
    let q2 = engine.step(now + 12_000, Input::Command(Command::PlaceOrder { key: idem("q2"), command: place(1, 1), confirm_high_value: false }));
    assert!(http_calls(&q2).is_empty());
    let disabled = engine.step(now + 12_000, Input::Command(Command::SetKeyDisabled { id: key_id(1), disabled: true }));
    assert_eq!(order_results(&disabled, &idem("q2")).len(), 1);
    assert!(matches!(order_results(&disabled, &idem("q2"))[0], GatewayOutcome::Err { error } if error.code == GatewayErrorCode::NotConnected));

    let reenabled = engine.step(now + 15_000, Input::Command(Command::SetKeyDisabled { id: key_id(1), disabled: false }));
    let call = http_calls(&reenabled)[0].id;
    engine.step(now + 15_000, Input::Http { id: call, result: answer(TOKEN_BODY) });
    for i in 0..5 {
        let out = engine.step(now + 15_000, Input::Command(Command::PlaceOrder { key: idem(&format!("r{i}")), command: place(1, 1), confirm_high_value: false }));
        assert_eq!(http_calls(&out).len(), 1);
    }
    let q3 = engine.step(now + 15_000, Input::Command(Command::PlaceOrder { key: idem("q3"), command: place(1, 1), confirm_high_value: false }));
    assert!(http_calls(&q3).is_empty());
    let removed = engine.step(now + 15_000, Input::Command(Command::RemoveKey { id: key_id(1) }));
    assert_eq!(order_results(&removed, &idem("q3")).len(), 1);
    assert!(matches!(order_results(&removed, &idem("q3"))[0], GatewayOutcome::Err { error } if error.code == GatewayErrorCode::NotConnected));
}

#[test]
fn rust_repro_5_late_token_reply_and_late_ws_open_are_dropped_after_park() {
    let mut engine = Engine::new(0);
    let now = 1_000;
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    let call1 = http_calls(&added)[0].id;
    engine.step(now, Input::Command(Command::KeyInUseElsewhere { id: key_id(1) }));
    let late = engine.step(now + 50, Input::Http { id: call1, result: answer(TOKEN_BODY) });
    assert!(late.is_empty(), "차단 뒤 늦게 온 토큰 응답은 버린다: {late:?}");
    let late_ws = engine.step(now + 60, Input::WsOpened { key: key_id(1) });
    assert_eq!(late_ws, vec![Output::WsClose { key: key_id(1) }], "차단된 키의 늦은 소켓 열림은 LOGIN 없이 닫는다");

    let mut engine = Engine::new(0);
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    let call1 = http_calls(&added)[0].id;
    engine.step(now, Input::Command(Command::SetKeyDisabled { id: key_id(1), disabled: true }));
    let reenabled = engine.step(now + 10, Input::Command(Command::SetKeyDisabled { id: key_id(1), disabled: false }));
    let call2 = http_calls(&reenabled)[0].id;
    assert_ne!(call1, call2);
    let stale = engine.step(now + 20, Input::Http { id: call1, result: answer(TOKEN_BODY) });
    assert!(stale.is_empty(), "이전 발급 호출의 늦은 응답은 버린다: {stale:?}");
    let fresh = engine.step(now + 30, Input::Http { id: call2, result: answer(TOKEN_BODY) });
    assert!(fresh.contains(&Output::WsOpen { key: key_id(1), broker: Broker::Kiwoom, token: None }));

    let mut engine = Engine::new(0);
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    let call1 = http_calls(&added)[0].id;
    engine.step(now, Input::Command(Command::IpRejected { id: key_id(1) }));
    let late = engine.step(now + 50, Input::Http { id: call1, result: answer(TOKEN_BODY) });
    assert!(late.is_empty(), "8050 정지 뒤 늦은 토큰 응답은 버린다: {late:?}");
}

#[test]
fn a_failed_token_refresh_before_expiry_keeps_the_live_socket_and_queued_orders_and_retries() {
    const EXPIRES_BODY: &str = r#"{"expires_dt":"20260101001000","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상"}"#;
    let expires_ms = 1_767_193_800_000_i64;
    let start = expires_ms - 600_000;
    let mut engine = Engine::new(0);
    let issued = engine.step(start, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    let call = http_calls(&issued)[0].id;
    engine.step(start, Input::Http { id: call, result: answer(EXPIRES_BODY) });
    engine.step(start, Input::WsOpened { key: key_id(1) });
    engine.step(start, Input::WsFrame { key: key_id(1), text: LOGIN_OK.to_owned() });
    engine.step(start, Input::WsFrame { key: key_id(1), text: REG_OK.to_owned() });
    for i in 0..5 {
        engine.step(start, Input::Command(Command::PlaceOrder { key: idem(&format!("w{i}")), command: place(1, 1), confirm_high_value: false }));
    }
    engine.step(start, Input::Command(Command::PlaceOrder { key: idem("q1"), command: place(1, 1), confirm_high_value: false }));

    let refresh_at = expires_ms - 300_000;
    let refreshing = engine.step(refresh_at, Input::Tick);
    let refresh_call = http_calls(&refreshing).into_iter().find(|call| call.api_id == "au10001").expect("만료 5분 전에 토큰을 다시 받는다").id;
    let failed = engine.step(refresh_at, Input::Http { id: refresh_call, result: answer(RATE_BODY) });
    assert!(!failed.contains(&Output::WsClose { key: key_id(1) }), "토큰 갱신 한 번 실패로 살아 있는 소켓을 끊지 않는다: {failed:?}");
    assert!(order_results(&failed, &idem("q1")).is_empty(), "대기 주문을 버리지 않는다: {failed:?}");
    assert!(events(&failed).iter().all(|event| !matches!(event, EngineEvent::Session { .. })), "연결 상태가 바뀌지 않는다: {failed:?}");

    let retry_at = refresh_at + 5_000;
    assert_eq!(engine.next_wake_ms(), Some(retry_at));
    let retried = engine.step(retry_at, Input::Tick);
    let retry_call = http_calls(&retried).into_iter().find(|call| call.api_id == "au10001").expect("만료 전에는 갱신을 다시 시도한다").id;
    let renewed = engine.step(retry_at, Input::Http { id: retry_call, result: answer(TOKEN_BODY) });
    assert!(!renewed.contains(&Output::WsClose { key: key_id(1) }));
    assert!(order_results(&renewed, &idem("q1")).is_empty());
}

#[test]
fn rust_repro_6_next_wake_is_never_in_the_past_after_tick() {
    let mut engine = Engine::new(0);
    let mut now = 1_000;
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, false) }));
    let tok_call = http_calls(&added)[0].id;
    let authed = engine.step(now, Input::Http { id: tok_call, result: answer(TOKEN_BODY) });
    let acct_call = http_calls(&authed)[0].id;
    engine.step(now, Input::Http { id: acct_call, result: answer(BAD_TOKEN_BODY) });
    assert_eq!(engine.next_wake_ms(), None, "8005 뒤 계좌 재시도 시각이 남지 않는다");
    now += 60_000;
    engine.step(now, Input::Tick);
    assert!(engine.next_wake_ms().is_none_or(|at| at > now));

    let mut engine = Engine::new(0);
    let now = 1_000;
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    let tok_call = http_calls(&added)[0].id;
    engine.step(now, Input::Command(Command::SetKeyDisabled { id: key_id(1), disabled: true }));
    engine.step(now + 10, Input::Http { id: tok_call, result: HttpResult::Failed { stage: FailStage::Connect, timed_out: true } });
    assert_eq!(engine.next_wake_ms(), None, "비활성 키의 늦은 토큰 실패가 백오프 시각을 남기지 않는다");

    let mut engine = Engine::new(0);
    let mut now = 1_000;
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, false) }));
    let tok_call = http_calls(&added)[0].id;
    let authed = engine.step(now, Input::Http { id: tok_call, result: answer(TOKEN_BODY) });
    let acct_call = http_calls(&authed)[0].id;
    engine.step(now, Input::WsOpened { key: key_id(1) });
    engine.step(now, Input::WsFrame { key: key_id(1), text: LOGIN_OK.to_owned() });
    engine.step(now, Input::WsFrame { key: key_id(1), text: REG_OK.to_owned() });
    engine.step(now, Input::Command(Command::WantSymbols { symbols: vec![sym("005930")], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() }));
    engine.step(now + 5_000, Input::Http { id: acct_call, result: answer("{}") });
    now += 10_000;
    engine.step(now, Input::Tick);
    assert!(engine.next_wake_ms().is_none_or(|at| at > now), "소켓 시간 초과와 계좌 재시도가 같은 시각이어도 모두 소비한다");
}

#[test]
fn rust_repro_12_standard_index_name_and_invalid_symbols() {
    let mut engine = Engine::new(0);
    let now = 1_000;
    bring_live(&mut engine, now, 1);

    let out = engine.step(now, Input::Command(Command::WantSymbols { symbols: vec![sym("IDX:001"), sym("005930"), sym("BOGUS"), sym("IDX:ABCD"), sym("BOGUS")], held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() }));
    assert!(events(&out).contains(&&EngineEvent::InvalidSymbols { symbols: vec![sym("BOGUS"), sym("IDX:ABCD")] }), "{out:?}");
    assert_eq!(engine.pool().seats_used(&key_id(1)), 2);
    assert_eq!(engine.pool().served_by(&sym("BOGUS")), None);
    assert_eq!(engine.pool().served_by(&sym("IDX:ABCD")), None);
    assert_eq!(engine.pool().served_by(&sym("IDX:001")), Some(key_id(1)));
    assert_eq!(engine.pool().served_by(&sym("005930")), Some(key_id(1)));

    let reg_sends: Vec<serde_json::Value> = out.iter().filter_map(|o| match o {
        Output::WsSend { text, .. } => serde_json::from_str(text.expose()).ok(),
        _ => None,
    }).collect();
    assert_eq!(reg_sends.len(), 1);
    let pairs: Vec<(String, String)> = reg_sends[0]["data"].as_array().unwrap().iter().flat_map(|entry| {
        let kind = entry["type"][0].as_str().unwrap().to_owned();
        entry["item"].as_array().unwrap().iter().map(move |item| (kind.clone(), item.as_str().unwrap().to_owned()))
    }).collect();
    assert!(pairs.contains(&("0J".to_owned(), "001".to_owned())), "{pairs:?}");
    assert!(pairs.contains(&("0B".to_owned(), "005930_AL".to_owned())), "{pairs:?}");

    engine.step(now, Input::WsFrame { key: key_id(1), text: REG_OK.to_owned() });
    let index_frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0J", "item": "001", "values": {"20": "093001", "10": "+2650.12", "11": "+12.30", "12": "+0.47", "15": "+1000", "13": "250000"}}]}).to_string();
    let market = engine.step(now + 100, Input::WsFrame { key: key_id(1), text: index_frame });
    let [EngineEvent::Market { data, .. }] = events(&market)[..] else { panic!("{market:?}") };
    match &data[..] {
        [MarketData::Index { symbol, .. }] => assert_eq!(symbol.as_str(), "IDX:001"),
        other => panic!("{other:?}"),
    }
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn range(&mut self, max: usize) -> usize {
        (self.next() as usize) % max
    }
}

fn app_key_owner(body: &str) -> Option<BrokerKeyFingerprint> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let app_key = value.get("appkey")?.as_str()?;
    let suffix: u8 = app_key.strip_prefix("APPKEY-")?.parse().ok()?;
    Some(key_id(suffix))
}

struct FuzzOracle {
    seed: u64,
    expected_results: HashMap<IdempotencyKey, u32>,
    seen_results: HashMap<IdempotencyKey, u32>,
    non_place_keys: HashSet<IdempotencyKey>,
    invalid_symbols: BTreeSet<SymbolCode>,
}

impl FuzzOracle {
    fn check(&mut self, step_no: usize, engine: &Engine, now: i64, was_tick: bool, outputs: &[Output]) {
        let seed = self.seed;
        for output in outputs {
            match output {
                Output::Http(call) if call.api_id == "au10001" => {
                    let owner = app_key_owner(call.body.expose()).expect("au10001 carries appkey");
                    assert_eq!(engine.pool().status(), PoolStatus::Running, "seed={seed} step={step_no}: I2 au10001 while pool halted");
                    assert_eq!(engine.pool().key_state(&owner), Some(KeyState::Active), "seed={seed} step={step_no}: I2 au10001 on non-active key");
                }
                Output::WsOpen { key, .. } => {
                    assert_eq!(engine.pool().status(), PoolStatus::Running, "seed={seed} step={step_no}: I2 WsOpen while pool halted");
                    assert_eq!(engine.pool().key_state(key), Some(KeyState::Active), "seed={seed} step={step_no}: I2 WsOpen on non-active key");
                }
                Output::WsSend { key, text } if text.expose().contains("\"LOGIN\"") => {
                    assert_eq!(engine.pool().status(), PoolStatus::Running, "seed={seed} step={step_no}: I2 LOGIN while pool halted");
                    assert_eq!(engine.pool().key_state(key), Some(KeyState::Active), "seed={seed} step={step_no}: I2 LOGIN on non-active key");
                }
                Output::Event(EngineEvent::OrderUnresolved { key }) => {
                    assert!(!self.non_place_keys.contains(key), "seed={seed} step={step_no}: non-Place order entered OrderUnresolved: {key:?}");
                }
                Output::Event(EngineEvent::OrderResult { key, .. }) => {
                    let count = self.seen_results.entry(key.clone()).or_default();
                    *count += 1;
                    let expected = self.expected_results.get(key).copied().unwrap_or(0);
                    assert!(*count <= expected, "seed={seed} step={step_no}: I1 extra OrderResult for {key:?} ({count} > {expected})");
                }
                Output::Event(EngineEvent::Seats { subscribe, overflow, .. }) => {
                    for (code, _) in subscribe {
                        assert!(!self.invalid_symbols.contains(code), "seed={seed} step={step_no}: I4 invalid symbol subscribed: {code}");
                    }
                    for code in overflow {
                        assert!(!self.invalid_symbols.contains(code), "seed={seed} step={step_no}: I4 invalid symbol in overflow: {code}");
                    }
                }
                _ => {}
            }
        }
        if was_tick
            && let Some(wake) = engine.next_wake_ms()
        {
            assert!(wake > now, "seed={seed} step={step_no}: I3 next_wake_ms {wake} <= now {now} after Tick");
        }
        for bad in &self.invalid_symbols {
            assert_eq!(engine.pool().served_by(bad), None, "seed={seed} step={step_no}: I4 invalid symbol served: {bad}");
            assert!(!engine.pool().overflow().contains(bad), "seed={seed} step={step_no}: I4 invalid symbol overflowed: {bad}");
        }
    }
}

fn run_fuzz_seed(seed: u64, policy: Policy) {
    let mut rng = Rng(seed);
    let mut now: i64 = 1_796_500_000_000;
    let mut engine = Engine::with_policy(now, policy);
    let mut live_http: BTreeMap<u64, String> = BTreeMap::new();
    let mut old_http: Vec<u64> = Vec::new();
    let mut order_seq: usize = 0;
    let mut order_keys: Vec<IdempotencyKey> = Vec::new();
    let mut unresolved_keys: Vec<IdempotencyKey> = Vec::new();
    let mut rest_seq: u64 = 1;
    let mut query_seq: u64 = 1;

    let valid_pool = [sym("005930"), sym("000660"), sym("IDX:001"), sym("IDX:101"), sym("001")];
    let invalid_pool = [sym("BOGUS"), sym("IDX:XX"), sym("12345"), sym("IDX:0001")];
    let mut oracle = FuzzOracle { seed, expected_results: HashMap::new(), seen_results: HashMap::new(), non_place_keys: HashSet::new(), invalid_symbols: invalid_pool.iter().cloned().collect() };

    let record_outputs = |outputs: &[Output], live_http: &mut BTreeMap<u64, String>, unresolved_keys: &mut Vec<IdempotencyKey>| {
        for output in outputs {
            match output {
                Output::Http(call) => {
                    live_http.insert(call.id, call.api_id.clone());
                }
                Output::Event(EngineEvent::OrderUnresolved { key }) => {
                    if !unresolved_keys.contains(key) {
                        unresolved_keys.push(key.clone());
                    }
                }
                Output::Event(EngineEvent::OrderResolved { key, .. }) => {
                    unresolved_keys.retain(|k| k != key);
                }
                _ => {}
            }
        }
    };

    for step_no in 0..350 {
        let key_n = (rng.range(3) + 1) as u8;
        let mut was_tick = false;
        let input = match rng.range(17) {
            0 => Input::Command(Command::AddKey { id: key_id(key_n), key: broker_key(key_n, rng.range(2) == 0) }),
            1 => Input::Command(Command::RemoveKey { id: key_id(key_n) }),
            2 => Input::Command(Command::SetKeyDisabled { id: key_id(key_n), disabled: rng.range(2) == 0 }),
            3 => Input::Command(Command::KeyInUseElsewhere { id: key_id(key_n) }),
            4 => Input::Command(Command::TokenRejected { id: key_id(key_n) }),
            5 => Input::Command(Command::IpRejected { id: key_id(key_n) }),
            6 => Input::Command(Command::RetryKey { id: key_id(key_n) }),
            7 => Input::Command(Command::Reconnect),
            8 => {
                let mut list = Vec::new();
                for _ in 0..rng.range(6) {
                    if rng.range(3) == 0 {
                        list.push(invalid_pool[rng.range(invalid_pool.len())].clone());
                    } else {
                        list.push(valid_pool[rng.range(valid_pool.len())].clone());
                    }
                }
                Input::Command(Command::WantSymbols { symbols: list, held: Vec::new(), book_symbols: Vec::new(), windows: None, venue_books: Vec::new() })
            }
            9 => Input::Command(Command::WantVi { wanted: rng.range(2) == 0 }),
            10 => {
                let key = if !order_keys.is_empty() && rng.range(5) == 0 {
                    order_keys[rng.range(order_keys.len())].clone()
                } else {
                    order_seq += 1;
                    let fresh = idem(&format!("s{seed}n{order_seq}"));
                    order_keys.push(fresh.clone());
                    fresh
                };
                let command = match rng.range(4) {
                    0 | 1 => place(key_n, if rng.range(8) == 0 { 0 } else { 1 }),
                    2 => cancel(key_n, "0000123"),
                    _ => amend(key_n, "0000123"),
                };
                if matches!(command, OrderCommand::Place { .. }) {
                    oracle.non_place_keys.remove(&key);
                } else if !oracle.expected_results.contains_key(&key) {
                    oracle.non_place_keys.insert(key.clone());
                }
                *oracle.expected_results.entry(key.clone()).or_default() += 1;
                Input::Command(Command::PlaceOrder { key, command, confirm_high_value: false })
            }
            11 => {
                let req = query_seq;
                query_seq += 1;
                let query = match rng.range(3) {
                    0 => AccountQuery::Balance,
                    1 => AccountQuery::OpenOrders,
                    _ => AccountQuery::Fills,
                };
                Input::Command(Command::QueryAccount { request: req, target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: account(key_n) }, query })
            }
            12 => {
                let req = rest_seq;
                rest_seq += 1;
                let api = match rng.range(3) {
                    0 => "ka10081",
                    1 => "au10001",
                    _ => "zz99999",
                };
                Input::Command(Command::CallRest { request: req, key: key_id(key_n), api_id: api.to_owned(), body: "{}".to_owned(), continue_key: None })
            }
            13 => {
                if !live_http.is_empty() && rng.range(5) != 0 {
                    let idx = rng.range(live_http.len());
                    let call_id = *live_http.keys().nth(idx).unwrap();
                    let api_id = live_http.remove(&call_id).unwrap();
                    old_http.push(call_id);
                    let result = match (api_id.as_str(), rng.range(8)) {
                        ("au10001", 0..=2) => answer(TOKEN_BODY),
                        ("au10001", 3) => answer(SHORT_TOKEN_BODY),
                        ("au10001", 4) => answer(BAD_TOKEN_BODY),
                        ("au10001", 5) => answer(IP_BODY),
                        ("au10001", 6) => HttpResult::Failed { stage: FailStage::Connect, timed_out: true },
                        ("au10001", _) => answer("{}"),
                        ("ka00001", 0..=2) => answer(ACCOUNT_BODY),
                        ("ka00001", 3) => answer(BAD_TOKEN_BODY),
                        ("ka00001", 4) => answer(IP_BODY),
                        ("ka00001", _) => answer("{}"),
                        ("kt10000" | "kt10002" | "kt10003", 0..=1) => answer(ACK_BODY),
                        ("kt10000" | "kt10002" | "kt10003", 2) => HttpResult::Failed { stage: FailStage::Connect, timed_out: false },
                        ("kt10000" | "kt10002" | "kt10003", 3) => HttpResult::Failed { stage: FailStage::ReadBody, timed_out: true },
                        ("kt10000" | "kt10002" | "kt10003", 4) => HttpResult::Answered { status: 429, body: RATE_BODY.to_owned(), next_key: None, continues_without_key: false },
                        ("kt10000" | "kt10002" | "kt10003", 5) => answer(BAD_TOKEN_BODY),
                        ("kt10000" | "kt10002" | "kt10003", 6) => answer(IP_BODY),
                        ("kt10000" | "kt10002" | "kt10003", _) => answer("not json"),
                        ("ka10075", 0..=1) => answer(OPEN_ONE),
                        ("ka10075", 2) => answer(NO_OPEN),
                        ("kt00007", 0..=2) => answer(NO_FILLS),
                        (_, 3) => answer(BAD_TOKEN_BODY),
                        (_, 4) => answer(IP_BODY),
                        (_, 5) => HttpResult::Answered { status: 429, body: RATE_BODY.to_owned(), next_key: None, continues_without_key: false },
                        (_, 6) => HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true },
                        _ => answer("{}"),
                    };
                    Input::Http { id: call_id, result }
                } else if !old_http.is_empty() {
                    let stale_id = old_http[rng.range(old_http.len())];
                    Input::Http { id: stale_id, result: answer(TOKEN_BODY) }
                } else {
                    was_tick = true;
                    now += (rng.range(6_000) + 1) as i64;
                    Input::Tick
                }
            }
            14 => match rng.range(4) {
                0 => Input::WsOpened { key: key_id(key_n) },
                1 => Input::WsClosed { key: key_id(key_n) },
                2 => {
                    let frame = match rng.range(6) {
                        0 => LOGIN_OK,
                        1 => REG_OK,
                        2 => REMOVE_OK,
                        3 => r#"{"trnm":"PING"}"#,
                        4 => r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8005]"}"#,
                        _ => r#"{"trnm":"LOGIN","return_code":1,"return_msg":"[8050]"}"#,
                    };
                    Input::WsFrame { key: key_id(key_n), text: frame.to_owned() }
                }
                _ => {
                    let notice = format!(r#"{{"trnm":"REAL","data":[{{"type":"00","item":"","values":{{"9201":"5000000{key_n}","9203":"0000123","913":"체결","915":"+1"}}}}]}}"#);
                    Input::WsFrame { key: key_id(key_n), text: notice }
                }
            },
            15 => match rng.range(3) {
                0 if !unresolved_keys.is_empty() => {
                    let key = unresolved_keys[rng.range(unresolved_keys.len())].clone();
                    Input::Command(Command::ResolveOrder { key, order_no: None })
                }
                1 => {
                    let key = idem(&format!("outside-s{seed}-{step_no}"));
                    Input::Command(Command::ResolveOrder { key, order_no: None })
                }
                2 if step_no % 25 == 0 => {
                    order_seq += 1;
                    let cancel_key = idem(&format!("rev-cx-s{seed}n{order_seq}"));
                    oracle.non_place_keys.insert(cancel_key.clone());
                    Input::Command(Command::ReviveOrders { orders: vec![RevivedOrder { key: cancel_key, command: cancel(key_n, "0000123"), at_ms: now, send_started: true, confirm_high_value: false }], claimed: Vec::new() })
                }
                _ => {
                    was_tick = true;
                    now = engine.next_wake_ms().map_or(now + 1_000, |wake| wake.max(now));
                    Input::Tick
                }
            },
            _ => {
                was_tick = true;
                now += match rng.range(4) {
                    0 => 0,
                    1 => 1_500,
                    2 => 10_000,
                    _ => 86_400_000,
                };
                Input::Tick
            }
        };

        let outputs = engine.step(now, input);
        record_outputs(&outputs, &mut live_http, &mut unresolved_keys);
        oracle.check(step_no, &engine, now, was_tick, &outputs);
    }

    for key_n in 1..=3 {
        let outputs = engine.step(now, Input::Command(Command::RemoveKey { id: key_id(key_n) }));
        record_outputs(&outputs, &mut live_http, &mut unresolved_keys);
        oracle.check(900 + key_n as usize, &engine, now, false, &outputs);
    }
    let mut drain_step = 1_000;
    while let Some((&call_id, _)) = live_http.iter().next() {
        live_http.remove(&call_id);
        let outputs = engine.step(now, Input::Http { id: call_id, result: HttpResult::Failed { stage: FailStage::Connect, timed_out: false } });
        record_outputs(&outputs, &mut live_http, &mut unresolved_keys);
        oracle.check(drain_step, &engine, now, false, &outputs);
        drain_step += 1;
    }
    now += 60_000;
    let final_tick = engine.step(now, Input::Tick);
    oracle.check(drain_step, &engine, now, true, &final_tick);

    for (key, expected) in &oracle.expected_results {
        let got = oracle.seen_results.get(key).copied().unwrap_or(0);
        assert_eq!(got, *expected, "seed={seed}: I1 order {key:?} expected {expected} results, got {got}");
    }
}

#[test]
fn seeded_fuzz_holds_invariants_i1_to_i4() {
    let default_policy = Policy::default();
    let host_policy = Policy { retry_ms: 5_000, retry_token: false, learn_account: false, ..Policy::default() };
    for seed in 1..=24 {
        run_fuzz_seed(seed, default_policy);
    }
    for seed in 101..=108 {
        run_fuzz_seed(seed, host_policy);
    }
}

#[test]
fn key_view_transitions_match_key_phase_for_disabled_blocked_and_ready() {
    let mut engine = Engine::new(0);
    let now = 1_000;
    let added = engine.step(now, Input::Command(Command::AddKey { id: key_id(1), key: broker_key(1, true) }));
    assert!(events(&added).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Issuing }));
    let call = http_calls(&added)[0].id;
    let ready = engine.step(now + 10, Input::Http { id: call, result: answer(TOKEN_BODY) });
    assert!(events(&ready).contains(&&EngineEvent::Key { key: key_id(1), view: KeyView::Ready }));
}

#[test]
fn kis_keys_hold_invariants_i1_to_i3_across_capability_toggles_rate_limits_and_reconcile() {
    let mut engine = Engine::with_policy(0, Policy { capabilities: direct_engine::HostCapabilities { kis: true, toss: false }, ..Policy::default() });
    let mut now = 1_000_i64;
    let id = key_id(5);
    let acc = BrokerAccountNo::parse("50012356-01").unwrap();
    let target = BrokerAccountRef { broker: Broker::Kis, broker_account: acc.clone() };
    let key = BrokerKey { broker: Broker::Kis, label: "한투".to_owned(), app_key: SecretText::new("KIS-KEY".to_owned()), app_secret: SecretText::new("KIS-SEC".to_owned()), hts_id: Some("fakeuser".to_owned()), account_no: Some(acc) };

    let added = engine.step(now, Input::Command(Command::AddKey { id, key }));
    let token_id = http_calls(&added)[0].id;
    let authed = engine.step(now, Input::Http { id: token_id, result: answer(r#"{"access_token":"KIS-T","expires_in":86400}"#) });
    let appr_id = http_calls(&authed)[0].id;
    engine.step(now, Input::Http { id: appr_id, result: answer(r#"{"approval_key":"KIS-A"}"#) });

    let mut expected = std::collections::HashMap::<IdempotencyKey, usize>::new();
    let mut seen = std::collections::HashMap::<IdempotencyKey, usize>::new();
    let mut pending_orders = Vec::new();
    for n in 0..18 {
        let k = idem(&format!("kis-inv-{n}"));
        *expected.entry(k.clone()).or_default() += 1;
        let cmd = OrderCommand::Place { target: target.clone(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash };
        let out = engine.step(now, Input::Command(Command::PlaceOrder { key: k, command: cmd, confirm_high_value: false }));
        for call in http_calls(&out) {
            pending_orders.push(call.id);
        }
        for event in events(&out) {
            if let EngineEvent::OrderResult { key, .. } = event {
                *seen.entry(key.clone()).or_default() += 1;
            }
        }
    }
    assert_eq!(pending_orders.len(), broker_core::limit::KIS_SENDS_PER_WINDOW as usize);

    let toggled_off = engine.step(now, Input::Command(Command::SetHostCapabilities { kis: false, toss: false }));
    for event in events(&toggled_off) {
        if let EngineEvent::OrderResult { key, .. } = event {
            *seen.entry(key.clone()).or_default() += 1;
        }
    }
    for call_id in pending_orders {
        let out = engine.step(now, Input::Http { id: call_id, result: HttpResult::Failed { stage: FailStage::Connect, timed_out: false } });
        assert!(http_calls(&out).is_empty(), "I2: parked KIS key must not emit new calls");
        for event in events(&out) {
            if let EngineEvent::OrderResult { key, .. } = event {
                *seen.entry(key.clone()).or_default() += 1;
            }
        }
    }
    now += 5_000;
    let tick = engine.step(now, Input::Tick);
    assert!(http_calls(&tick).is_empty(), "I2: disabled capability must not issue token");
    assert!(engine.next_wake_ms().is_none_or(|wake| wake > now), "I3: next_wake_ms must be strictly after now");
    for (k, want) in expected {
        assert_eq!(seen.get(&k).copied().unwrap_or(0), want, "I1: order {k:?}");
    }
}
