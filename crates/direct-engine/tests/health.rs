use broker_core::judge::PROBE_RETRY_MS;
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::health::{HealthCause, HealthSnapshot, HealthSource, HealthState, SourceHealth};
use contract::secret::SecretText;
use direct_engine::call::FailStage;
use direct_engine::{AccountQuery, Command, Engine, EngineEvent, HttpCall, HttpResult, Input, Output, RestOutcome};

const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상적으로 처리되었습니다"}"#;
const LOGIN_OK: &str = r#"{"trnm":"LOGIN","return_code":0,"return_msg":""}"#;
const REG_OK: &str = r#"{"trnm":"REG","return_code":0,"return_msg":""}"#;
const NO_FILLS: &str = r#"{"acnt_ord_cntr_prps_dtl":[],"return_code":0,"return_msg":"정상"}"#;
const NO_OPEN: &str = r#"{"oso":[],"return_code":0,"return_msg":"정상"}"#;
const MAINTENANCE_PAGE: &str = "<html><body>서비스 점검 중</body></html>";
const BAD_GATEWAY_PAGE: &str = "<html><body>502 Bad Gateway</body></html>";

const WEDNESDAY_0740_KST_MS: i64 = 1_796_769_600_000;
const WEDNESDAY_0752_KST_MS: i64 = 1_796_770_320_000;
const WEDNESDAY_0756_KST_MS: i64 = 1_796_770_560_000;
const DAY_MS: i64 = 86_400_000;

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

fn place() -> OrderCommand {
    OrderCommand::Place { target: target(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
}

fn calls(outputs: &[Output]) -> Vec<&HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call) } else { None }).collect()
}

fn events(outputs: &[Output]) -> Vec<&EngineEvent> {
    outputs.iter().filter_map(|output| if let Output::Event(event) = output { Some(event) } else { None }).collect()
}

fn snapshots(outputs: &[Output]) -> Vec<&HealthSnapshot> {
    events(outputs).into_iter().filter_map(|event| if let EngineEvent::Health { snapshot } = event { Some(snapshot) } else { None }).collect()
}

fn only_source(snapshot: &HealthSnapshot) -> &SourceHealth {
    assert_eq!(snapshot.sources.len(), 1);
    &snapshot.sources[0]
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None }
}

fn status_page(status: u16, body: &str) -> HttpResult {
    HttpResult::Answered { status, body: body.to_owned(), next_key: None }
}

fn query_results(outputs: &[Output], request: u64) -> Vec<GatewayOutcome> {
    events(outputs)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::AccountQueryResult { request: got, outcome } if *got == request => Some(outcome.clone()),
            _ => None,
        })
        .collect()
}

fn unavailable() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::BrokerUnavailable, retry_at_ms: None, manual_action_required: false } }
}

fn no_open_orders() -> GatewayOutcome {
    GatewayOutcome::Ok { reply: GatewayReply::OpenOrders { items: Vec::new() } }
}

struct Rig {
    engine: Engine,
    now: i64,
    next_request: u64,
    latest: Option<HealthSnapshot>,
}

impl Rig {
    fn live() -> Rig {
        Rig::live_at(1_000)
    }

    fn live_at(now: i64) -> Rig {
        let mut rig = Rig { engine: Engine::new(now), now, next_request: 1, latest: None };
        rig.connect();
        rig
    }

    fn connect(&mut self) {
        let issued = self.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(account()) } });
        let call = calls(&issued)[0].id;
        self.reply(call, answer(TOKEN_BODY));
        self.open_socket();
    }

    fn open_socket(&mut self) -> Vec<Output> {
        self.send(Input::WsOpened { key: key_id() });
        self.send(Input::WsFrame { key: key_id(), text: LOGIN_OK.to_owned() });
        self.send(Input::WsFrame { key: key_id(), text: REG_OK.to_owned() })
    }

    fn send(&mut self, input: Input) -> Vec<Output> {
        let outputs = self.engine.step(self.now, input);
        if let Some(latest) = snapshots(&outputs).last() {
            self.latest = Some((*latest).clone());
        }
        outputs
    }

    fn states(&self) -> [HealthState; 3] {
        let source = only_source(self.latest.as_ref().unwrap());
        [source.stream.state, source.query.state, source.trade.state]
    }

    fn assert_wake_is_ahead(&self) {
        assert!(self.engine.next_wake_ms().is_none_or(|at| at > self.now), "{:?} {}", self.engine.next_wake_ms(), self.now);
    }

    fn command(&mut self, command: Command) -> Vec<Output> {
        self.send(Input::Command(command))
    }

    fn reply(&mut self, call: u64, result: HttpResult) -> Vec<Output> {
        self.send(Input::Http { id: call, result })
    }

    fn ask(&mut self, query: AccountQuery) -> (u64, Vec<Output>) {
        let request = self.next_request;
        self.next_request += 1;
        let asked = self.command(Command::QueryAccount { request, target: target(), query });
        (request, asked)
    }

    fn jump_to_wake(&mut self) -> Vec<Output> {
        self.now = self.engine.next_wake_ms().unwrap();
        self.send(Input::Tick)
    }

    fn query_retry_at(&self, outputs: &[Output]) -> i64 {
        only_source(snapshots(outputs)[0]).query.retry_at.unwrap()
    }
}

#[test]
fn the_first_step_announces_every_key_and_later_quiet_steps_announce_nothing() {
    let mut engine = Engine::new(0);
    let first = engine.step(10, Input::Tick);
    let announced = snapshots(&first);
    assert_eq!((announced.len(), announced[0].seq, announced[0].at, announced[0].sources.len()), (1, 1, 10, 0));
    assert!(snapshots(&engine.step(20, Input::Tick)).is_empty());

    let mut rig = Rig { engine, now: 30, next_request: 1, latest: None };
    let added = rig.command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(account()) } });
    let source = only_source(snapshots(&added)[0]);
    assert!(matches!(&source.source, HealthSource::Own { account: Some(named), .. } if *named == account()));
    assert_eq!((source.stream.state, source.query.state, source.trade.state), (HealthState::Unknown, HealthState::Unknown, HealthState::Unknown));
    assert!(snapshots(&rig.send(Input::Tick)).is_empty());
}

#[test]
fn a_connected_key_reports_every_capability_ok() {
    let mut rig = Rig::live();
    assert_eq!(rig.states(), [HealthState::Ok; 3]);
    let quiet = rig.send(Input::Tick);
    assert!(snapshots(&quiet).is_empty());
    let asked = rig.ask(AccountQuery::OpenOrders).1;
    let answered = rig.reply(calls(&asked)[0].id, answer(NO_OPEN));
    assert!(snapshots(&answered).is_empty());
}

#[test]
fn one_bad_gateway_answer_is_asked_again_once_and_the_state_stays_ok_without_an_event() {
    let mut rig = Rig::live();
    let (request, asked) = rig.ask(AccountQuery::OpenOrders);
    let failed = rig.reply(calls(&asked)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    assert!(calls(&failed).is_empty() && query_results(&failed, request).is_empty() && snapshots(&failed).is_empty());
    let retry_at = rig.engine.next_wake_ms().unwrap();
    assert!((rig.now + 300..=rig.now + 800).contains(&retry_at), "{retry_at}");

    let again = rig.jump_to_wake();
    assert_eq!(calls(&again)[0].api_id, "ka10075");
    let done = rig.reply(calls(&again)[0].id, answer(NO_OPEN));
    assert_eq!(query_results(&done, request), vec![no_open_orders()]);
    assert!(snapshots(&again).is_empty() && snapshots(&done).is_empty());
}

#[test]
fn a_second_bad_gateway_answer_fails_that_request_only_and_other_requests_still_go_out() {
    let mut rig = Rig::live();
    let (request, asked) = rig.ask(AccountQuery::OpenOrders);
    rig.reply(calls(&asked)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    let again = rig.jump_to_wake();
    let failed = rig.reply(calls(&again)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    assert_eq!(query_results(&failed, request), vec![unavailable()]);
    assert!(snapshots(&failed).is_empty());
    let (other, other_asked) = rig.ask(AccountQuery::Fills);
    assert_eq!(calls(&other_asked)[0].api_id, "kt00007");
    let done = rig.reply(calls(&other_asked)[0].id, answer(NO_FILLS));
    assert_eq!(query_results(&done, other).len(), 1);
}

#[test]
fn two_bad_gateway_answers_from_two_different_requests_make_the_query_down() {
    let mut rig = Rig::live();
    let (_, first) = rig.ask(AccountQuery::OpenOrders);
    let (_, second) = rig.ask(AccountQuery::Fills);
    rig.reply(calls(&first)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    let failed = rig.reply(calls(&second)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    let source = only_source(snapshots(&failed)[0]);
    assert_eq!(source.query.state, HealthState::Down);
    assert_eq!(source.query.cause, HealthCause::Upstream);
}

#[test]
fn a_maintenance_page_marks_only_the_query_down_once_and_nothing_goes_out_before_the_check_time() {
    let mut rig = Rig::live();
    let (request, asked) = rig.ask(AccountQuery::OpenOrders);
    let failed = rig.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    assert!(calls(&failed).is_empty());
    assert_eq!(query_results(&failed, request), vec![unavailable()]);
    let down = snapshots(&failed);
    assert_eq!(down.len(), 1);
    let source = only_source(down[0]);
    assert_eq!((source.stream.state, source.query.state, source.trade.state), (HealthState::Ok, HealthState::Down, HealthState::Ok));
    let retry_at = rig.query_retry_at(&failed);
    assert!((rig.now + 24_000..=rig.now + 36_000).contains(&retry_at), "{retry_at}");
    assert!((retry_at..=retry_at + 1).contains(&rig.engine.next_wake_ms().unwrap()));

    for _ in 0..3 {
        rig.now += 5_000;
        let (held_request, held) = rig.ask(AccountQuery::Fills);
        assert!(calls(&held).is_empty() && snapshots(&held).is_empty());
        assert_eq!(query_results(&held, held_request), vec![unavailable()]);
    }
    rig.now = retry_at - 1;
    let (_, still_held) = rig.ask(AccountQuery::OpenOrders);
    assert!(calls(&still_held).is_empty());
}

#[test]
fn the_check_request_after_the_wait_is_the_only_one_and_its_success_brings_the_query_back() {
    let mut rig = Rig::live();
    let (_, asked) = rig.ask(AccountQuery::OpenOrders);
    let failed = rig.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    assert!(snapshots(&failed)[0].sources[0].query.retry_at.is_some());
    let probing = rig.jump_to_wake();
    assert_eq!(only_source(snapshots(&probing)[0]).query.retry_at, None);

    let (request, check) = rig.ask(AccountQuery::OpenOrders);
    assert_eq!(calls(&check).len(), 1);
    let (_, queued_behind) = rig.ask(AccountQuery::Fills);
    assert!(calls(&queued_behind).is_empty(), "확인 요청이 나간 동안 다른 요청은 나가지 않는다");
    let done = rig.reply(calls(&check)[0].id, answer(NO_OPEN));
    assert_eq!(query_results(&done, request), vec![no_open_orders()]);
    assert_eq!(only_source(snapshots(&done)[0]).query.state, HealthState::Ok);
    let (_, after) = rig.ask(AccountQuery::Fills);
    assert_eq!(calls(&after).len(), 1);
}

#[test]
fn a_failed_check_waits_longer_before_the_next_one() {
    let mut rig = Rig::live();
    let (_, asked) = rig.ask(AccountQuery::OpenOrders);
    let failed = rig.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    let mut waits = Vec::new();
    let mut retry_at = rig.query_retry_at(&failed);
    waits.push(retry_at - rig.now);
    for _ in 0..2 {
        rig.jump_to_wake();
        let (_, check) = rig.ask(AccountQuery::OpenOrders);
        let again = rig.reply(calls(&check)[0].id, answer(MAINTENANCE_PAGE));
        retry_at = rig.query_retry_at(&again);
        waits.push(retry_at - rig.now);
        rig.assert_wake_is_ahead();
    }
    for (wait, nominal) in waits.iter().zip([30_000, 60_000, 120_000]) {
        assert!((nominal * 8 / 10..=nominal * 12 / 10).contains(wait), "{waits:?}");
    }
}

#[test]
fn a_raw_rest_call_is_refused_without_sending_while_the_query_is_down() {
    let mut rig = Rig::live();
    let call = |request| Command::CallRest { request, key: key_id(), api_id: "ka10081".to_owned(), body: "{}".to_owned(), continue_key: None };
    let sent = rig.command(call(1));
    let failed = rig.reply(calls(&sent)[0].id, answer(MAINTENANCE_PAGE));
    assert!(matches!(events(&failed)[0], EngineEvent::RestResult { outcome: RestOutcome::Answered { .. }, .. }));
    assert_eq!(only_source(snapshots(&failed)[0]).query.state, HealthState::Down);
    let held = rig.command(call(2));
    assert!(calls(&held).is_empty());
    assert!(events(&held).contains(&&EngineEvent::RestResult { request: 2, outcome: RestOutcome::Unreached { timed_out: false } }));
}

#[test]
fn an_order_write_that_fails_is_never_sent_again_and_only_the_trade_state_moves() {
    let mut rig = Rig::live();
    let sent = rig.command(Command::PlaceOrder { key: idem("w1"), command: place() });
    let failed = rig.reply(calls(&sent)[0].id, answer(MAINTENANCE_PAGE));
    assert!(calls(&failed).is_empty());
    assert!(events(&failed).contains(&&EngineEvent::OrderUnresolved { key: idem("w1") }));
    let source = only_source(snapshots(&failed)[0]);
    assert_eq!((source.stream.state, source.query.state, source.trade.state), (HealthState::Ok, HealthState::Ok, HealthState::Down));
    let (_, query) = rig.ask(AccountQuery::OpenOrders);
    assert_eq!(calls(&query).len(), 1, "주문이 Down이어도 조회는 막히지 않는다");
}

#[test]
fn a_weak_order_failure_is_not_sent_again_and_changes_no_state() {
    let mut rig = Rig::live();
    let sent = rig.command(Command::PlaceOrder { key: idem("w2"), command: place() });
    let failed = rig.reply(calls(&sent)[0].id, status_page(502, BAD_GATEWAY_PAGE));
    assert!(calls(&failed).is_empty());
    assert!(events(&failed).contains(&&EngineEvent::OrderUnresolved { key: idem("w2") }));
    assert!(snapshots(&failed).is_empty());
}

#[test]
fn a_failure_at_0752_on_a_weekday_is_paused_and_checked_again_when_the_window_ends() {
    let mut rig = Rig::live_at(WEDNESDAY_0740_KST_MS);
    rig.now = WEDNESDAY_0752_KST_MS;
    let (request, asked) = rig.ask(AccountQuery::OpenOrders);
    let failed = rig.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    assert_eq!(query_results(&failed, request), vec![unavailable()]);
    let source = only_source(snapshots(&failed)[0]);
    assert_eq!((source.query.state, source.query.cause), (HealthState::Paused, HealthCause::Scheduled));
    assert_eq!((source.stream.state, source.trade.state), (HealthState::Ok, HealthState::Ok));
    assert_eq!(source.query.retry_at, Some(WEDNESDAY_0756_KST_MS));

    rig.now = WEDNESDAY_0756_KST_MS;
    rig.send(Input::Tick);
    rig.assert_wake_is_ahead();
    let (check_request, check) = rig.ask(AccountQuery::OpenOrders);
    assert_eq!(calls(&check).len(), 1);
    let done = rig.reply(calls(&check)[0].id, answer(NO_OPEN));
    assert_eq!(query_results(&done, check_request), vec![no_open_orders()]);
    assert_eq!(only_source(snapshots(&done)[0]).query.state, HealthState::Ok);
}

#[test]
fn the_window_follows_the_weekday_so_sunday_0752_is_down_and_sunday_0505_is_paused() {
    let sunday_0740 = WEDNESDAY_0740_KST_MS + 4 * DAY_MS;
    let mut late = Rig::live_at(sunday_0740);
    late.now += 12 * 60_000;
    let (_, asked) = late.ask(AccountQuery::OpenOrders);
    let failed = late.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    assert_eq!(only_source(snapshots(&failed)[0]).query.state, HealthState::Down);

    let mut early = Rig::live_at(sunday_0740 - 2 * 3_600_000 - 40 * 60_000);
    early.now += 15 * 60_000;
    let (_, asked) = early.ask(AccountQuery::OpenOrders);
    let failed = early.reply(calls(&asked)[0].id, answer(MAINTENANCE_PAGE));
    assert_eq!(only_source(snapshots(&failed)[0]).query.state, HealthState::Paused);
}

#[test]
fn a_socket_that_closes_marks_only_the_stream_down_and_a_new_session_marks_it_ok() {
    let mut rig = Rig::live();
    let closed = rig.send(Input::WsClosed { key: key_id() });
    let source = only_source(snapshots(&closed)[0]);
    assert_eq!((source.stream.state, source.query.state, source.trade.state), (HealthState::Down, HealthState::Ok, HealthState::Ok));
    rig.now = rig.engine.next_wake_ms().unwrap();
    let reopened = rig.send(Input::Tick);
    assert!(reopened.iter().any(|output| matches!(output, Output::WsOpen { .. })));
    let live = rig.open_socket();
    assert_eq!(only_source(snapshots(&live)[0]).stream.state, HealthState::Ok);
}

#[test]
fn a_socket_that_drops_inside_the_window_is_paused_and_becomes_down_after_the_grace() {
    let mut rig = Rig::live_at(WEDNESDAY_0740_KST_MS);
    rig.now = WEDNESDAY_0752_KST_MS;
    let closed = rig.send(Input::WsClosed { key: key_id() });
    let source = only_source(snapshots(&closed)[0]);
    assert_eq!((source.stream.state, source.stream.cause, source.stream.retry_at), (HealthState::Paused, HealthCause::Scheduled, Some(WEDNESDAY_0756_KST_MS)));
    assert_eq!((source.query.state, source.trade.state), (HealthState::Ok, HealthState::Ok));

    rig.now = WEDNESDAY_0756_KST_MS;
    assert!(snapshots(&rig.send(Input::Tick)).is_empty());
    rig.assert_wake_is_ahead();
    rig.now = WEDNESDAY_0756_KST_MS + 120_000;
    let after = rig.send(Input::Tick);
    assert_eq!(only_source(snapshots(&after)[0]).stream.state, HealthState::Down);
}

#[test]
fn a_key_the_broker_rejects_shows_the_auth_cause_for_orders_and_queries_and_recovers_on_retry() {
    let mut rig = Rig::live();
    let blocked = rig.command(Command::TokenRejected { id: key_id() });
    let source = only_source(snapshots(&blocked)[0]);
    assert_eq!((source.trade.state, source.trade.cause), (HealthState::Down, HealthCause::Auth));
    assert_eq!((source.query.state, source.query.cause), (HealthState::Down, HealthCause::Auth));
    let retried = rig.command(Command::RetryKey { id: key_id() });
    let token = calls(&retried)[0].id;
    rig.reply(token, answer(TOKEN_BODY));
    let live = rig.open_socket();
    let source = only_source(snapshots(&live)[0]);
    assert_eq!((source.stream.state, source.query.state, source.trade.state), (HealthState::Ok, HealthState::Ok, HealthState::Ok));
}

#[test]
fn a_disabled_key_is_left_out_of_the_snapshot_and_a_removed_key_disappears() {
    let mut rig = Rig::live();
    let disabled = rig.command(Command::SetKeyDisabled { id: key_id(), disabled: true });
    assert!(snapshots(&disabled)[0].sources.is_empty());
    let enabled = rig.command(Command::SetKeyDisabled { id: key_id(), disabled: false });
    assert_eq!(snapshots(&enabled)[0].sources.len(), 1);
    let removed = rig.command(Command::RemoveKey { id: key_id() });
    assert!(snapshots(&removed).last().unwrap().sources.is_empty());
}

#[test]
fn an_unresolved_order_probe_waits_out_a_query_outage_without_being_handed_to_the_user() {
    let mut rig = Rig::live();
    let sent = rig.command(Command::PlaceOrder { key: idem("p1"), command: place() });
    rig.reply(calls(&sent)[0].id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    let probe = rig.send(Input::Tick);
    assert_eq!(calls(&probe)[0].api_id, "ka10075");
    let failed = rig.reply(calls(&probe)[0].id, answer(MAINTENANCE_PAGE));
    assert_eq!(only_source(snapshots(&failed)[0]).query.state, HealthState::Down);
    for _ in 0..6 {
        rig.now += PROBE_RETRY_MS;
        let waiting = rig.send(Input::Tick);
        assert!(calls(&waiting).is_empty());
        assert!(!events(&waiting).iter().any(|event| matches!(event, EngineEvent::OrderManual { .. })));
    }
}
