use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, Market, StockCode, Symbol, SymbolInfo, SymbolKind};
use futures::future::BoxFuture;
use serde_json::{Value, json};
use server::accumulate::{
    AccumulateEvent, AccumulateRule, AtMinute, Basis, Cycle, OrderKind, Outcome, RuleMode, RunFilter, SkipReason, Won, deterministic_command_id,
};
use server::alert::MemorySink;
use server::api::{self, Broker, KiwoomEnvironment, KiwoomTarget, KiwoomTargetKind, OrderPlaceInput, OrderSide, OrderType, OrdersSwitchInput, SystemSettings};
use server::app::{ApplicationInputs, application_with_system};
use server::clock::{Clock, kst};
use server::config::{KiwoomCredentials, Secret};
use server::db::AppDb;
use server::http::AppState;
use server::instance::InstanceLock;
use server::kis::transport::{HttpRequest as KisHttpRequest, HttpResponse as KisHttpResponse, Transport as KisTransport, TransportError as KisTransportError};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::key_file::{FileBases, KeyFile, KeyId, KeyList, StoredKey, startup_keys};
use server::kiwoom::keys::{KeySetup, KisFactory, LaneFactory};
use server::kiwoom::private_file::PrivateFile;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Stage, Transport, TransportError};
use server::screener::store::Store as ScreenerStore;
use server::symbols::{Directory, SymbolDirectory};
use server::system_routes::{SystemStartup, SystemState};
use server::trading::{KisAccountSettings, ORDER_SWITCH_FILE_NAME, SwitchStore};

const SAMSUNG: &str = "005930";
const ACCOUNT_NO: &str = "1234567801";
const ACCOUNT_TAIL: &str = "78";
const WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
enum KiwoomBuyMode {
    Accept(Vec<String>),
    Reject { return_code: i64, return_msg: String },
    TimeoutAfterSend,
}

struct KiwoomFakeState {
    buy_mode: KiwoomBuyMode,
    buy_calls: Vec<Value>,
    orderable_won: u64,
    price_won: u64,
    best_ask_won: u64,
    executions: Vec<Value>,
}

impl Default for KiwoomFakeState {
    fn default() -> Self {
        KiwoomFakeState {
            buy_mode: KiwoomBuyMode::Accept(vec!["0010001".into(), "0010002".into(), "0010003".into()]),
            buy_calls: Vec::new(),
            orderable_won: 5_000_000,
            price_won: 50_000,
            best_ask_won: 50_000,
            executions: Vec::new(),
        }
    }
}

#[derive(Clone, Default)]
struct KiwoomFake {
    state: Arc<Mutex<KiwoomFakeState>>,
}

impl KiwoomFake {
    fn update(&self, f: impl FnOnce(&mut KiwoomFakeState)) {
        f(&mut self.state.lock().unwrap());
    }

    fn buy_calls(&self) -> Vec<Value> {
        self.state.lock().unwrap().buy_calls.clone()
    }

    fn ok(body: Value) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() })
    }
}

fn kt00007_row(order_no: &str, qty: u64, price: u64, time: &str) -> Value {
    json!({
        "ord_no": order_no,
        "stk_cd": format!("A{SAMSUNG}"),
        "stk_nm": "삼성전자",
        "io_tp_nm": "현금매수",
        "trde_tp": "보통",
        "cntr_qty": qty.to_string(),
        "cntr_uv": price.to_string(),
        "ord_tm": time,
        "cnfm_tm": time,
        "dmst_stex_tp": "KRX"
    })
}

impl Transport for KiwoomFake {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = req.api_id.as_str();
        let body_text = req.body.expose().to_owned();
        let state = self.state.clone();
        Box::pin(async move {
            match api_id {
                "au10001" => Self::ok(json!({"token": "tok-pr4", "expires_dt": "20991231235959", "return_code": 0, "return_msg": "정상"})),
                "ka00001" => Self::ok(json!({"acctNo": ACCOUNT_NO, "return_code": 0, "return_msg": "정상"})),
                "ka10001" => {
                    let mut reply: Value = serde_json::from_str(include_str!("../../tests/fixtures/kiwoom/ka10001_005930_AL.json")).unwrap();
                    reply["upl_pric"] = "+65000".into();
                    reply["lst_pric"] = "-35000".into();
                    reply["return_code"] = 0.into();
                    reply["return_msg"] = "정상".into();
                    Self::ok(reply)
                }
                "ka10095" => {
                    let price = state.lock().unwrap().price_won;
                    Self::ok(json!({
                        "atn_stk_infr": [{"stk_cd": SAMSUNG, "cur_prc": format!("+{price}"), "base_pric": format!("{price}")}],
                        "return_code": 0, "return_msg": "정상"
                    }))
                }
                "ka10004" => {
                    let ask = state.lock().unwrap().best_ask_won;
                    Self::ok(json!({
                        "sel_fpr_bid": format!("+{ask}"), "sel_fpr_req": "100",
                        "buy_fpr_bid": format!("+{}", ask.saturating_sub(100)), "buy_fpr_req": "100",
                        "tot_sel_req": "100", "tot_buy_req": "100",
                        "return_code": 0, "return_msg": "정상"
                    }))
                }
                "kt00011" => {
                    let amt = state.lock().unwrap().orderable_won;
                    let padded = format!("{amt:015}");
                    let qty = format!("{:015}", amt / 50_000);
                    Self::ok(json!({
                        "stk_profa_rt": "100.00%", "profa_rt": "100.00%", "aplc_rt": "100.00%",
                        "min_ord_alow_amt": padded, "min_ord_alowq": qty,
                        "profa_20ord_alow_amt": padded, "profa_20ord_alowq": qty,
                        "profa_30ord_alow_amt": padded, "profa_30ord_alowq": qty,
                        "profa_40ord_alow_amt": padded, "profa_40ord_alowq": qty,
                        "profa_50ord_alow_amt": padded, "profa_50ord_alowq": qty,
                        "profa_60ord_alow_amt": padded, "profa_60ord_alowq": qty,
                        "profa_100ord_alow_amt": padded, "profa_100ord_alowq": qty,
                        "entr": padded, "uncla": "000000000000000",
                        "return_code": 0, "return_msg": "정상"
                    }))
                }
                "kt10000" => {
                    let parsed: Value = serde_json::from_str(&body_text).unwrap();
                    let mut guard = state.lock().unwrap();
                    guard.buy_calls.push(parsed);
                    let idx = guard.buy_calls.len() - 1;
                    match &guard.buy_mode {
                        KiwoomBuyMode::Accept(numbers) => {
                            let ord_no = numbers.get(idx).cloned().unwrap_or_else(|| format!("{:07}", 10_001 + idx));
                            Self::ok(json!({"ord_no": ord_no, "return_code": 0, "return_msg": "정상"}))
                        }
                        KiwoomBuyMode::Reject { return_code, return_msg } => Self::ok(json!({"return_code": return_code, "return_msg": return_msg})),
                        KiwoomBuyMode::TimeoutAfterSend => Err(TransportError { stage: Stage::AwaitResponse, timed_out: true }),
                    }
                }
                "kt00007" => {
                    let rows = state.lock().unwrap().executions.clone();
                    Self::ok(json!({"acnt_ord_cntr_prps_dtl": rows, "return_code": 0, "return_msg": "정상"}))
                }
                other => panic!("예상하지 못한 키움 호출: {other}"),
            }
        })
    }
}

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn code(raw: &str) -> StockCode {
    StockCode::parse(raw).unwrap()
}

fn symbols_dir() -> Arc<SymbolDirectory> {
    let dir = Arc::new(SymbolDirectory::default());
    dir.replace(Directory::build(vec![SymbolInfo {
        symbol: Symbol::Stock(code(SAMSUNG)),
        name: "삼성전자".into(),
        kind: SymbolKind::Common,
        market: Market::Kospi,
        nxt_enabled: true,
    }]));
    dir
}

struct KiwoomHarness {
    state: Arc<AppState>,
    fake: KiwoomFake,
    sink: Arc<MemorySink>,
    clock: Clock,
    account_ref: String,
    _dir: tempfile::TempDir,
}

impl KiwoomHarness {
    async fn start(start_time: domain::KstTime) -> KiwoomHarness {
        Self::start_in(tempfile::tempdir().unwrap(), start_time).await
    }

    async fn start_in(dir: tempfile::TempDir, start_time: domain::KstTime) -> KiwoomHarness {
        let clock = Clock::fake(start_time);
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let screener_store = ScreenerStore::open(&dir.path().join("screener.duckdb")).unwrap();
        let fake = KiwoomFake::default();
        let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
        let rest = KiwoomRest::with_send_spacing(Arc::new(fake.clone()), auth, clock.clone(), Duration::ZERO);
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, rx) = tokio::sync::mpsc::channel(16);
        let startup = SystemStartup {
            state: SystemState::unconfigured(),
            key_setup: None,
            kis_factory: None,
            order_switch: Some(SwitchStore::file(
                PrivateFile::new(dir.path().join("state").join(ORDER_SWITCH_FILE_NAME)),
                KiwoomEnvironment::Real,
            )),
            duckdb_threads: server::config::default_duckdb_threads(),
        };
        let state = application_with_system(
            ApplicationInputs {
                rest,
                clock: clock.clone(),
                symbols: symbols_dir(),
                db,
                screener_store,
                stream: (stream, rx),
                static_dir: dir.path().to_path_buf(),
                screener_update_on_connect: false,
            },
            startup,
        );
        state.rest.set_access(Access::Open);
        let sink = Arc::new(MemorySink::new());
        state.accumulate.set_alert_sink(Some(sink.clone()));
        let account_ref = match state.accounts.listing().await.into_iter().find_map(|a| a.account_ref) {
            Some(existing) => existing,
            None => state
                .accounts
                .set_enabled(OrdersSwitchInput { key_id: None, enabled: true, confirm_account_tail: Some(ACCOUNT_TAIL.into()) })
                .await
                .unwrap()
                .account_ref
                .expect("계좌 참조가 발급된다"),
        };
        KiwoomHarness { state, fake, sink, clock, account_ref, _dir: dir }
    }
}

fn live_rule(id: &str, account_ref: &str, basis: Basis, order_kind: OrderKind, created_at: i64) -> AccumulateRule {
    AccumulateRule {
        id: id.into(),
        code: code(SAMSUNG),
        account_ref: account_ref.into(),
        mode: RuleMode::Live,
        basis,
        carry_enabled: true,
        carry_won: Won::ZERO,
        cycle: Cycle::Daily,
        at_minute: AtMinute::from_hm(9, 5).unwrap(),
        order_kind,
        price_cap_won: None,
        enabled: true,
        total_quantity: 0,
        total_cost_won: Won::ZERO,
        created_at,
        updated_at: created_at,
    }
}

async fn wait_for_runs(rx: &mut tokio::sync::broadcast::Receiver<AccumulateEvent>, count: usize) -> Vec<server::accumulate::AccumulateRun> {
    tokio::time::timeout(WAIT, async {
        let mut out = Vec::new();
        while out.len() < count {
            match rx.recv().await {
                Ok(AccumulateEvent::RunRecorded(run)) => out.push(run),
                Ok(AccumulateEvent::Changed) => continue,
                Err(error) => panic!("이벤트 채널이 닫혔습니다: {error}"),
            }
        }
        out
    })
    .await
    .expect("실행 이벤트를 기다리다 시간이 지났습니다")
}

#[tokio::test]
async fn kiwoom_live_order_accepted_filled_and_updates_totals_and_carry() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();

    store
        .create_rule(&live_rule("r-kiwoom-fill", &h.account_ref, Basis::Amount(Won(120_000)), OrderKind::Market, kst(monday, 8, 0, 0).unix()))
        .await
        .unwrap();

    let runs = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].outcome, Outcome::Pending);
    assert_eq!(runs[0].command_id.as_deref(), Some("acc-r-kiwoom-fill-20261130"));
    assert_eq!((runs[0].quantity, runs[0].price_won, runs[0].amount_won), (2, Won(50_000), Won(100_000)));

    let calls = h.fake.buy_calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["dmst_stex_tp"], "KRX");
    assert_eq!(calls[0]["stk_cd"], SAMSUNG);
    assert_eq!(calls[0]["ord_qty"], "2");
    assert_eq!(calls[0]["trde_tp"], "3");
    assert_eq!(calls[0]["ord_uv"], "");

    h.fake.update(|s| {
        s.executions.push(kt00007_row("0010001", 2, 49_500, "09:05:02"));
    });
    let synced = h.state.accumulate.sync_fills_once().await.unwrap();
    assert_eq!(synced.len(), 1);
    assert_eq!(synced[0].outcome, Outcome::Filled);
    assert_eq!((synced[0].filled_quantity, synced[0].filled_amount_won), (2, Won(99_000)));

    let rule = store.get_rule("r-kiwoom-fill").await.unwrap().unwrap();
    assert_eq!((rule.total_quantity, rule.total_cost_won, rule.carry_won), (2, Won(99_000), Won(21_000)));
    assert!(h.sink.messages().is_empty());
}

#[tokio::test]
async fn partial_fill_and_unfilled_settle_at_1540_eod() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();
    let created = kst(monday, 8, 0, 0).unix();

    store
        .create_rule(&live_rule("r-partial", &h.account_ref, Basis::Amount(Won(150_000)), OrderKind::LimitCurrent, created))
        .await
        .unwrap();
    store
        .create_rule(&live_rule("r-unfilled", &h.account_ref, Basis::Amount(Won(100_000)), OrderKind::LimitCurrent, created + 1))
        .await
        .unwrap();

    let placed = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(placed.len(), 2);
    assert!(placed.iter().all(|run| run.outcome == Outcome::Pending));

    h.fake.update(|s| {
        s.executions.push(kt00007_row("0010001", 1, 50_000, "10:15:00"));
    });
    let mid = h.state.accumulate.sync_fills_once().await.unwrap();
    assert_eq!(mid.len(), 1);
    assert_eq!(mid[0].rule_id, "r-partial");
    assert_eq!(mid[0].outcome, Outcome::Pending);
    assert_eq!((mid[0].filled_quantity, mid[0].filled_amount_won), (1, Won(50_000)));

    let before_eod = store.get_rule("r-partial").await.unwrap().unwrap();
    assert_eq!((before_eod.total_quantity, before_eod.total_cost_won, before_eod.carry_won), (0, Won::ZERO, Won::ZERO));

    let mut events = h.state.accumulate.subscribe_events();
    let handle = h.state.accumulate.spawn_scheduler();
    h.clock.jump((15 * 60 + 40 - (9 * 60 + 5)) * 60);
    let settled = wait_for_runs(&mut events, 2).await;

    let partial = settled.iter().find(|r| r.rule_id == "r-partial").unwrap();
    assert_eq!(partial.outcome, Outcome::Filled);
    assert_eq!((partial.filled_quantity, partial.filled_amount_won), (1, Won(50_000)));
    let rule_partial = store.get_rule("r-partial").await.unwrap().unwrap();
    assert_eq!((rule_partial.total_quantity, rule_partial.total_cost_won, rule_partial.carry_won), (1, Won(50_000), Won(100_000)));

    let unfilled = settled.iter().find(|r| r.rule_id == "r-unfilled").unwrap();
    assert_eq!(unfilled.outcome, Outcome::Skipped);
    assert_eq!(unfilled.reason, Some(SkipReason::Unfilled));
    let rule_unfilled = store.get_rule("r-unfilled").await.unwrap().unwrap();
    assert_eq!((rule_unfilled.total_quantity, rule_unfilled.total_cost_won, rule_unfilled.carry_won), (0, Won::ZERO, Won(100_000)));

    drop(h.state);
    handle.await.unwrap();
}

#[tokio::test]
async fn broker_reject_maps_reason_and_market_closed_defers_to_next_day() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();
    let created = kst(monday, 8, 0, 0).unix();

    h.fake.update(|s| {
        s.buy_mode = KiwoomBuyMode::Reject { return_code: 20, return_msg: "[500123] 주문 거절".into() };
    });
    store
        .create_rule(&live_rule("r-reject", &h.account_ref, Basis::Amount(Won(100_000)), OrderKind::Market, created))
        .await
        .unwrap();
    let rejected = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].outcome, Outcome::Skipped);
    assert_eq!(rejected[0].reason, Some(SkipReason::BrokerRejected));
    assert!(!rejected[0].notified);
    assert!(h.sink.messages().is_empty());

    let h_closed = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    h_closed.fake.update(|s| {
        s.buy_mode = KiwoomBuyMode::Reject { return_code: 20, return_msg: "[2000](571489:장이 열리지 않는 날입니다)".into() };
    });
    let mut weekly_mon = live_rule("r-closed", &h_closed.account_ref, Basis::Amount(Won(100_000)), OrderKind::Market, created);
    weekly_mon.cycle = Cycle::Weekly(server::accumulate::Weekdays::from_weekdays(&[domain::Weekday::Mon]).unwrap());
    h_closed.state.accumulate.store().create_rule(&weekly_mon).await.unwrap();

    let closed_runs = h_closed.state.accumulate.run_due_once().await.unwrap();
    assert!(closed_runs.is_empty());
    assert!(h_closed.state.accumulate.store().list_runs(&RunFilter::default()).await.unwrap().is_empty());
    assert!(!h_closed.state.accumulate.is_trading_day(monday));

    h_closed.fake.update(|s| {
        s.buy_mode = KiwoomBuyMode::Accept(vec!["0020001".into()]);
    });
    h_closed.clock.jump(24 * 3600);
    let tuesday_runs = h_closed.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(tuesday_runs.len(), 1);
    assert_eq!(tuesday_runs[0].trading_day, day(2026, 12, 1));
    assert_eq!(tuesday_runs[0].outcome, Outcome::Pending);
}

#[tokio::test]
async fn market_closed_survives_restart_without_broker_rejected_or_alert() {
    let monday = day(2026, 11, 30);
    let created = kst(monday, 8, 0, 0).unix();
    let dir = tempfile::tempdir().unwrap();

    let account_ref = {
        let h = KiwoomHarness::start_in(dir, kst(monday, 9, 5, 0)).await;
        h.fake.update(|s| {
            s.buy_mode = KiwoomBuyMode::Reject { return_code: 20, return_msg: "[2000](571489:장이 열리지 않는 날입니다)".into() };
        });
        let mut weekly_mon = live_rule("r-closed-restart", &h.account_ref, Basis::Amount(Won(100_000)), OrderKind::Market, created);
        weekly_mon.cycle = Cycle::Weekly(server::accumulate::Weekdays::from_weekdays(&[domain::Weekday::Mon]).unwrap());
        h.state.accumulate.store().create_rule(&weekly_mon).await.unwrap();

        let runs = h.state.accumulate.run_due_once().await.unwrap();
        assert!(runs.is_empty());
        assert!(h.state.accumulate.store().list_runs(&RunFilter::default()).await.unwrap().is_empty());
        assert!(h.sink.messages().is_empty());
        assert_eq!(h.fake.buy_calls().len(), 1);
        (h.account_ref, h._dir)
    };
    let (account_ref, dir) = account_ref;

    let dir = {
        let h = KiwoomHarness::start_in(dir, kst(monday, 9, 10, 0)).await;
        assert_eq!(h.account_ref, account_ref);

        let existing = h
            .state
            .accounts
            .place_with_detail(OrderPlaceInput {
                account: Some(h.account_ref.clone()),
                command_id: deterministic_command_id("r-closed-restart", monday),
                code: SAMSUNG.into(),
                side: OrderSide::Buy,
                quantity: 2,
                price: None,
                order_type: OrderType::Market,
                venue: Some(api::Venue::Krx),
                confirm_high_value: false,
            })
            .await
            .unwrap();
        assert!(existing.market_closed);

        let after_restart = h.state.accumulate.run_due_once().await.unwrap();
        assert!(after_restart.is_empty());
        assert!(h.state.accumulate.store().list_runs(&RunFilter::default()).await.unwrap().is_empty());
        assert!(h.sink.messages().is_empty());
        assert!(h.fake.buy_calls().is_empty());
        assert!(!h.state.accumulate.is_trading_day(monday));

        let mut tx = h.state.db.begin_write().await.unwrap();
        sqlx::query("DELETE FROM accumulate_closed_days").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        h._dir
    };

    let h = KiwoomHarness::start_in(dir, kst(monday, 9, 15, 0)).await;
    let after_command_replay = h.state.accumulate.run_due_once().await.unwrap();
    assert!(after_command_replay.is_empty());
    assert!(h.state.accumulate.store().list_runs(&RunFilter::default()).await.unwrap().is_empty());
    assert!(h.sink.messages().is_empty());
    assert!(h.fake.buy_calls().is_empty());
    assert!(!h.state.accumulate.is_trading_day(monday));

    h.clock.jump(24 * 3600);
    let tuesday_runs = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(tuesday_runs.len(), 1);
    assert_eq!(tuesday_runs[0].trading_day, day(2026, 12, 1));
    assert_eq!(tuesday_runs[0].outcome, Outcome::Pending);
}

#[tokio::test]
async fn unknown_outcome_marks_failed_alerts_never_resends_and_blocks_next_rule() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();
    let created = kst(monday, 8, 0, 0).unix();

    h.fake.update(|s| {
        s.buy_mode = KiwoomBuyMode::TimeoutAfterSend;
    });
    store
        .create_rule(&live_rule("r-unknown-1", &h.account_ref, Basis::Amount(Won(100_000)), OrderKind::Market, created))
        .await
        .unwrap();

    let first = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].outcome, Outcome::Failed);
    assert_eq!(first[0].reason, Some(SkipReason::UnknownOutcome));
    assert!(first[0].notified);
    assert_eq!(h.sink.messages().len(), 1);
    assert_eq!(h.fake.buy_calls().len(), 1);

    assert!(h.state.accumulate.run_due_once().await.unwrap().is_empty());
    assert_eq!(h.fake.buy_calls().len(), 1);

    store
        .create_rule(&live_rule("r-unknown-2", &h.account_ref, Basis::Amount(Won(100_000)), OrderKind::Market, created + 1))
        .await
        .unwrap();
    let second = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].outcome, Outcome::Skipped);
    assert_eq!(second[0].reason, Some(SkipReason::AccountUnavailable));
    assert!(second[0].notified);
    assert_eq!(h.sink.messages().len(), 2);
    assert_eq!(h.fake.buy_calls().len(), 1);
}

#[tokio::test]
async fn duplicate_command_id_does_not_send_second_broker_order() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let command_id = deterministic_command_id("r-dup", monday);

    let input = OrderPlaceInput {
        account: Some(h.account_ref.clone()),
        command_id: command_id.clone(),
        code: SAMSUNG.into(),
        side: OrderSide::Buy,
        quantity: 2,
        price: None,
        order_type: OrderType::Market,
        venue: Some(api::Venue::Krx),
        confirm_high_value: false,
    };

    let first = h.state.accounts.place(input.clone()).await.unwrap();
    let second = h.state.accounts.place(input).await.unwrap();
    assert_eq!(first.command_id, command_id);
    assert_eq!(first.order_no, second.order_no);
    assert_eq!(h.fake.buy_calls().len(), 1);
}

#[tokio::test]
async fn daily_limit_spans_multiple_rules_and_high_value_never_places() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();
    let created = kst(monday, 8, 0, 0).unix();

    store.update_settings(false, Won(150_000), created).await.unwrap();
    store
        .create_rule(&live_rule("r-lim-1", &h.account_ref, Basis::Amount(Won(120_000)), OrderKind::Market, created))
        .await
        .unwrap();
    store
        .create_rule(&live_rule("r-lim-2", &h.account_ref, Basis::Amount(Won(120_000)), OrderKind::Market, created + 1))
        .await
        .unwrap();

    let runs = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].rule_id, "r-lim-1");
    assert_eq!(runs[0].outcome, Outcome::Pending);
    assert_eq!(runs[1].rule_id, "r-lim-2");
    assert_eq!(runs[1].outcome, Outcome::Skipped);
    assert_eq!(runs[1].reason, Some(SkipReason::OverDailyLimit));
    assert_eq!(h.fake.buy_calls().len(), 1);

    h.fake.update(|s| {
        s.orderable_won = 200_000_000;
    });
    store.update_settings(false, Won(500_000_000), created + 2).await.unwrap();
    store
        .create_rule(&live_rule(
            "r-high-value",
            &h.account_ref,
            Basis::Quantity(NonZeroU64::new(2_000).unwrap()),
            OrderKind::LimitCurrent,
            created + 2,
        ))
        .await
        .unwrap();

    let high_runs = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(high_runs.len(), 1);
    assert_eq!(high_runs[0].outcome, Outcome::Skipped);
    assert_eq!(high_runs[0].reason, Some(SkipReason::NeedsConfirmation));
    assert_eq!(h.fake.buy_calls().len(), 1);
}

struct FakeKisState {
    writes: Vec<Value>,
    fills: Vec<Value>,
}

#[derive(Clone)]
struct FakeKisTransport {
    state: Arc<Mutex<FakeKisState>>,
}

impl FakeKisTransport {
    fn new() -> FakeKisTransport {
        FakeKisTransport { state: Arc::new(Mutex::new(FakeKisState { writes: Vec::new(), fills: Vec::new() })) }
    }

    fn writes(&self) -> Vec<Value> {
        self.state.lock().unwrap().writes.clone()
    }

    fn set_fills(&self, fills: Vec<Value>) {
        self.state.lock().unwrap().fills = fills;
    }
}

impl KisTransport for FakeKisTransport {
    fn send(&self, req: KisHttpRequest) -> BoxFuture<'static, Result<KisHttpResponse, KisTransportError>> {
        let path = req.path;
        let tr_id = req.header("tr_id").unwrap_or_default().to_owned();
        let body: Value = req.body.as_ref().and_then(|b| serde_json::from_str(b.expose()).ok()).unwrap_or(Value::Null);
        let state = self.state.clone();
        Box::pin(async move {
            let ok = |payload: Value| Ok(KisHttpResponse { status: 200, tr_cont: None, body: payload.to_string() });
            let fine = |mut payload: Value| {
                payload["rt_cd"] = "0".into();
                payload["msg_cd"] = "KIOK0000".into();
                payload["msg1"] = "정상처리 되었습니다".into();
                ok(payload)
            };
            if path == "/oauth2/tokenP" {
                return ok(json!({"access_token": "tok-kis-pr4", "expires_in": 86_400}));
            }
            match tr_id.as_str() {
                "TTTC8434R" => fine(json!({
                    "ctx_area_fk100": "", "ctx_area_nk100": "",
                    "output1": [],
                    "output2": [{"pchs_amt_smtl_amt": "0", "evlu_amt_smtl_amt": "0", "evlu_pfls_smtl_amt": "0"}]
                })),
                "TTTC8908R" => fine(json!({"output": {"ord_psbl_cash": "1500000", "nrcvb_buy_amt": "1500000", "nrcvb_buy_qty": "30", "max_buy_amt": "1500000", "max_buy_qty": "30"}})),
                "TTTC0012U" => {
                    state.lock().unwrap().writes.push(body);
                    fine(json!({"output": {"KRX_FWDG_ORD_ORGNO": "91252", "ODNO": "0000117057", "ORD_TMD": "090501"}}))
                }
                "TTTC0081R" => {
                    let fills = state.lock().unwrap().fills.clone();
                    fine(json!({"ctx_area_fk100": "", "ctx_area_nk100": "", "output1": fills, "output2": {}}))
                }
                tr if tr == server::kis::api::KisApiId::CurrentPrice.tr_id() => {
                    fine(json!({"output": {"stck_prpr": "50000", "stck_mxpr": "65000", "stck_llam": "35000"}}))
                }
                other => panic!("예상하지 못한 한투 TR: {path} tr_id={other}"),
            }
        })
    }
}

fn minimal_system_settings() -> SystemSettings {
    SystemSettings {
        environment: KiwoomEnvironment::Real,
        bind: "127.0.0.1:0".into(),
        log_filter: "info".into(),
        static_dir: String::new(),
        db_path: String::new(),
        screener_db_path: String::new(),
        financial_db_path: String::new(),
        hoga_data_dir: None,
        shared_data_dir: None,
        screener_update_on_start: false,
        token_path: String::new(),
        key_path: String::new(),
        lock_path: String::new(),
        kiwoom_target: KiwoomTarget { kind: KiwoomTargetKind::Loopback, host: None },
        server_version: String::new(),
        account_server_url: None,
        account_state_path: None,
    }
}

#[tokio::test]
async fn kis_live_best_limit_order_and_fill_settlement() {
    let dir = tempfile::tempdir().unwrap();
    let lock = InstanceLock::acquire(&dir.path().join("state").join("server.lock")).unwrap();
    let key_file = KeyFile::new(dir.path().join("keys").join("kiwoom-key.json"), &lock);
    let kiwoom_key = StoredKey {
        id: KeyId::parse("k1").unwrap(),
        alias: "키움".into(),
        broker: Broker::Kiwoom,
        credentials: KiwoomCredentials { app_key: Secret::new("FAKE-KIWOOM-APP".into()), app_secret: Secret::new("FAKE-KIWOOM-SEC".into()) },
        account: KisAccountSettings::default(),
        disabled: false,
    };
    let kis_key = StoredKey {
        id: KeyId::parse("k2").unwrap(),
        alias: "한투".into(),
        broker: Broker::Kis,
        credentials: KiwoomCredentials { app_key: Secret::new("FAKE-KIS-APP".into()), app_secret: Secret::new("FAKE-KIS-SEC".into()) },
        account: KisAccountSettings::read(Some("50012356-01"), None).unwrap(),
        disabled: false,
    };
    key_file.save(&KeyList { keys: vec![kiwoom_key, kis_key], disabled_env: Vec::new() }).unwrap();
    let bases = FileBases {
        token: dir.path().join("state").join("token.json"),
        registered_ip: dir.path().join("keys").join("ip.json"),
        held: lock.held(),
    };
    let startup = startup_keys(None, &key_file, KiwoomEnvironment::Real, &bases);

    let monday = day(2026, 11, 30);
    let clock = Clock::fake(kst(monday, 9, 5, 0));
    let kiwoom = KiwoomFake::default();
    let kis = FakeKisTransport::new();
    let market_creds = &startup.keys[0].credentials;
    let rest = KiwoomRest::with_send_spacing(
        Arc::new(kiwoom.clone()),
        KiwoomAuth::new(market_creds.app_key.clone(), market_creds.app_secret.clone(), None),
        clock.clone(),
        Duration::ZERO,
    );
    let factory = LaneFactory {
        transport: Arc::new(kiwoom.clone()),
        clock: clock.clone(),
        environment: KiwoomEnvironment::Real,
        spacing: Some(Duration::ZERO),
        ws_url: None,
        bases,
    };
    let kis_factory = KisFactory {
        transport: Arc::new(kis.clone()),
        clock: clock.clone(),
        token_base: dir.path().join("state").join("kis-token.json"),
        feed: None,
    };
    let key_setup = KeySetup { store: key_file, keys: startup.keys, factory };
    let system = SystemStartup::new(key_setup, startup.file_problem, minimal_system_settings()).with_kis(kis_factory);

    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let screener_store = ScreenerStore::open(&dir.path().join("screener.duckdb")).unwrap();
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, rx) = tokio::sync::mpsc::channel(16);
    let state = application_with_system(
        ApplicationInputs {
            rest,
            clock: clock.clone(),
            symbols: symbols_dir(),
            db,
            screener_store,
            stream: (stream, rx),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        },
        system,
    );
    state.rest.set_access(Access::Open);
    for view in state.keys.views() {
        view.lane.rest.set_access(Access::Open);
    }
    let kis_view = state.keys.kis_view_of(&KeyId::parse("k2").unwrap()).expect("한투 키가 등록돼 있다");
    tokio::time::timeout(WAIT, kis_view.lane.link.connect()).await.expect("한투 연결 시간 초과");
    assert!(kis_view.lane.link.is_connected());

    let switched = tokio::time::timeout(
        WAIT,
        state.accounts.set_enabled(OrdersSwitchInput { key_id: Some("k2".into()), enabled: true, confirm_account_tail: Some("56".into()) }),
    )
    .await
    .expect("한투 주문 사용 켜기 시간 초과")
    .unwrap();
    let kis_account_ref = switched.account_ref.expect("한투 계좌 참조가 발급된다");

    let store = state.accumulate.store();
    store
        .create_rule(&live_rule("r-kis-best", &kis_account_ref, Basis::Amount(Won(120_000)), OrderKind::BestLimit, kst(monday, 8, 0, 0).unix()))
        .await
        .unwrap();

    let placed = tokio::time::timeout(WAIT, state.accumulate.run_due_once()).await.expect("한투 발주 시간 초과").unwrap();
    assert_eq!(placed.len(), 1);
    assert_eq!(placed[0].outcome, Outcome::Pending);
    assert_eq!(placed[0].command_id.as_deref(), Some("acc-r-kis-best-20261130"));

    let writes = kis.writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0]["PDNO"], SAMSUNG);
    assert_eq!(writes[0]["ORD_DVSN"], "03");
    assert_eq!(writes[0]["ORD_QTY"], "2");
    assert_eq!(writes[0]["ORD_UNPR"], "0");
    assert_eq!(writes[0]["EXCG_ID_DVSN_CD"], "KRX");

    kis.set_fills(vec![json!({
        "ord_dt": "20261130",
        "odno": "0000117057",
        "pdno": SAMSUNG,
        "prdt_name": "삼성전자",
        "sll_buy_dvsn_cd": "02",
        "tot_ccld_qty": "2",
        "avg_prvs": "49800",
        "ord_tmd": "090502",
        "excg_id_dvsn_Cd": "KRX"
    })]);
    let settled = state.accumulate.sync_fills_once().await.unwrap();
    assert_eq!(settled.len(), 1);
    assert_eq!(settled[0].outcome, Outcome::Filled);
    assert_eq!((settled[0].filled_quantity, settled[0].filled_amount_won), (2, Won(99_600)));

    let updated = store.get_rule("r-kis-best").await.unwrap().unwrap();
    assert_eq!((updated.total_quantity, updated.total_cost_won, updated.carry_won), (2, Won(99_600), Won(20_400)));
}

#[tokio::test]
async fn live_rule_holding_legacy_key_id_resolves_to_canonical_account_and_fills() {
    let monday = day(2026, 11, 30);
    let h = KiwoomHarness::start(kst(monday, 9, 5, 0)).await;
    let store = h.state.accumulate.store();
    let key_id = h.state.accounts.listing().await[0].key_id.clone();
    assert_ne!(key_id, h.account_ref);

    store
        .create_rule(&live_rule("r-legacy-key", &key_id, Basis::Amount(Won(120_000)), OrderKind::Market, kst(monday, 8, 0, 0).unix()))
        .await
        .unwrap();

    let runs = h.state.accumulate.run_due_once().await.unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].outcome, Outcome::Pending);
    assert_eq!(h.fake.buy_calls().len(), 1);

    h.fake.update(|s| {
        s.executions.push(kt00007_row("0010001", 2, 50_000, "09:05:05"));
    });
    let synced = h.state.accumulate.sync_fills_once().await.unwrap();
    assert_eq!(synced.len(), 1);
    assert_eq!(synced[0].outcome, Outcome::Filled);
    assert_eq!(synced[0].filled_quantity, 2);
}
