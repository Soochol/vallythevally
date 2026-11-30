use std::collections::HashMap;
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, Market, Price, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Weekday};
use futures::future::BoxFuture;
use serde_json::{Value, json};
use server::accumulate::{
    AccumulateEnv, AccumulateEvent, AccumulateRule, AccumulateService, AccumulateStore, AtMinute, Basis, Cycle, NewRun, OrderKind, Outcome, QuoteSnapshot, RuleMode, RunFilter, RunTrigger,
    SkipReason, SymbolStatus, Weekdays, Won,
};
use server::alert::MemorySink;
use server::api::{self, ExcludeKind, OrderCommand, OrderCommandKind, OrderCommandState, OrdersSwitchInput, UnixSeconds};
use server::app::{ApplicationInputs, application};
use server::calendar::is_trading_day as calendar_is_trading_day;
use server::clock::{Clock, kst};
use server::config::Secret;
use server::db::AppDb;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market_source::ScreenerListing;
use server::market_source::stream::StreamEvent;
use server::market_source::vi::{ViAlert, ViDirection, ViMarket, ViSignal};
use server::screener::store::Store as ScreenerStore;
use server::shared_data::{CollectorPaths, CollectorPathsSlot};
use server::symbols::{Directory, SymbolDirectory};
use server::trading::{AccountReadiness, PlacedOrder, TradingError};

const DEFAULT_ACCOUNT: &str = "acc-kiwoom-01";
const SAMSUNG: &str = "005930";
const HALTED_CODE: &str = "000660";
const VI_CODE: &str = "035420";
const WAIT: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct FakeEnvState {
    readiness: HashMap<String, AccountReadiness>,
    symbols: HashMap<StockCode, SymbolStatus>,
    quotes: HashMap<StockCode, QuoteSnapshot>,
    buying_power: HashMap<String, Option<Won>>,
}

impl Default for FakeEnvState {
    fn default() -> Self {
        let mut readiness = HashMap::new();
        readiness.insert(DEFAULT_ACCOUNT.into(), AccountReadiness { available: true, confirm_won: 100_000_000 });
        let mut quotes = HashMap::new();
        quotes.insert(code(SAMSUNG), QuoteSnapshot { current_won: Some(Won(34_000)), best_ask_won: Some(Won(34_100)) });
        let mut buying_power = HashMap::new();
        buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000_000)));
        FakeEnvState { readiness, symbols: HashMap::new(), quotes, buying_power }
    }
}

struct FakeEnv {
    paths: Arc<CollectorPathsSlot>,
    state: Mutex<FakeEnvState>,
}

impl FakeEnv {
    fn new(paths: Arc<CollectorPathsSlot>) -> Arc<FakeEnv> {
        Arc::new(FakeEnv { paths, state: Mutex::new(FakeEnvState::default()) })
    }

    fn update(&self, f: impl FnOnce(&mut FakeEnvState)) {
        f(&mut self.state.lock().unwrap());
    }
}

impl AccumulateEnv for FakeEnv {
    fn is_trading_day(&self, day: KstDate) -> bool {
        calendar_is_trading_day(&self.paths.snapshot(), day)
    }

    fn account_readiness<'a>(&'a self, account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
        let result = self
            .state
            .lock()
            .unwrap()
            .readiness
            .get(account_ref)
            .copied()
            .unwrap_or(AccountReadiness { available: false, confirm_won: 100_000_000 });
        Box::pin(async move { result })
    }

    fn symbol_status<'a>(&'a self, code: StockCode) -> BoxFuture<'a, SymbolStatus> {
        let result = self.state.lock().unwrap().symbols.get(&code).copied().unwrap_or(SymbolStatus { halted: false, vi_active: false });
        Box::pin(async move { result })
    }

    fn quote<'a>(&'a self, code: StockCode, _order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot> {
        let result = self.state.lock().unwrap().quotes.get(&code).copied().unwrap_or(QuoteSnapshot { current_won: None, best_ask_won: None });
        Box::pin(async move { result })
    }

    fn buying_power<'a>(&'a self, account_ref: &'a str, _code: StockCode, _price_won: Won) -> BoxFuture<'a, Option<Won>> {
        let result = self.state.lock().unwrap().buying_power.get(account_ref).copied().flatten();
        Box::pin(async move { result })
    }

    fn place_order<'a>(&'a self, input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>> {
        Box::pin(async move {
            Ok(PlacedOrder {
                command: OrderCommand {
                    command_id: input.command_id,
                    account_ref: input.account.unwrap_or_default(),
                    kind: OrderCommandKind::Buy,
                    code: Some(input.code),
                    venue: input.venue,
                    quantity: Some(input.quantity),
                    price: input.price,
                    target_order_no: None,
                    state: OrderCommandState::Accepted,
                    reason: None,
                    order_no: Some("0001001".into()),
                    reconciled: false,
                    created_at: UnixSeconds(1),
                    updated_at: UnixSeconds(1),
                },
                market_closed: false,
            })
        })
    }

    fn order_command<'a>(&'a self, _command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>> {
        Box::pin(async { None })
    }

    fn executions_on<'a>(&'a self, _account_ref: &'a str, _day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
}

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn code(raw: &str) -> StockCode {
    StockCode::parse(raw).unwrap()
}

fn daily_rule(id: &str, created_at: i64) -> AccumulateRule {
    AccumulateRule {
        id: id.into(),
        code: code(SAMSUNG),
        account_ref: DEFAULT_ACCOUNT.into(),
        mode: RuleMode::DryRun,
        basis: Basis::Amount(Won(100_000)),
        carry_enabled: true,
        carry_won: Won::ZERO,
        cycle: Cycle::Daily,
        at_minute: AtMinute::from_hm(9, 5).unwrap(),
        order_kind: OrderKind::Market,
        price_cap_won: None,
        enabled: true,
        total_quantity: 0,
        total_cost_won: Won::ZERO,
        created_at,
        updated_at: created_at,
    }
}

async fn settle_scheduler() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

async fn wait_for_run(rx: &mut tokio::sync::broadcast::Receiver<AccumulateEvent>) -> server::accumulate::AccumulateRun {
    tokio::time::timeout(WAIT, async {
        loop {
            match rx.recv().await {
                Ok(AccumulateEvent::RunRecorded(run)) => return run,
                Ok(AccumulateEvent::Changed) => continue,
                Err(error) => panic!("이벤트 채널이 닫혔습니다: {error}"),
            }
        }
    })
    .await
    .expect("예정 실행 이벤트를 기다리다 시간이 지났습니다")
}

#[tokio::test]
async fn runs_once_at_0905_and_updates_virtual_totals_and_carry() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let clock = Clock::fake(kst(monday, 9, 0, 0));
    let paths = Arc::new(CollectorPathsSlot::new());
    let env = FakeEnv::new(paths);
    let sink = Arc::new(MemorySink::new());
    let service = AccumulateService::new(store.clone(), clock.clone(), env, Some(sink.clone()));

    let rule = daily_rule("r-0905", kst(monday, 8, 0, 0).unix());
    store.create_rule(&rule).await.unwrap();

    let mut events = service.subscribe_events();
    let handle = service.spawn_scheduler();

    clock.jump(4 * 60);
    settle_scheduler().await;
    assert!(store.list_runs(&RunFilter::default()).await.unwrap().is_empty());

    clock.jump(60);
    let run = wait_for_run(&mut events).await;
    assert_eq!(run.rule_id, "r-0905");
    assert_eq!(run.trading_day, monday);
    assert_eq!(run.trigger, RunTrigger::Scheduled);
    assert_eq!(run.outcome, Outcome::DryRun);
    assert_eq!(run.reason, None);
    assert_eq!((run.quantity, run.price_won, run.amount_won), (2, Won(34_000), Won(68_000)));
    assert!(!run.notified);
    assert!(sink.messages().is_empty());

    let updated = store.get_rule("r-0905").await.unwrap().unwrap();
    assert_eq!((updated.total_quantity, updated.total_cost_won, updated.carry_won), (2, Won(68_000), Won(32_000)));

    clock.jump(55 * 60);
    settle_scheduler().await;
    assert_eq!(store.list_runs(&RunFilter::default()).await.unwrap().len(), 1);

    drop(service);
    handle.await.unwrap();
}

#[tokio::test]
async fn restarting_server_same_day_does_not_rerun_scheduled_rule() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("vally.db");
    let monday = day(2026, 11, 30);

    {
        let db = AppDb::open(&db_path).await.unwrap();
        let store = AccumulateStore::new(db);
        let clock = Clock::fake(kst(monday, 9, 0, 0));
        let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
        let service = AccumulateService::new(store.clone(), clock.clone(), env, None);
        store.create_rule(&daily_rule("r-restart", kst(monday, 8, 0, 0).unix())).await.unwrap();

        let mut events = service.subscribe_events();
        let handle = service.spawn_scheduler();
        clock.jump(5 * 60);
        let run = wait_for_run(&mut events).await;
        assert_eq!(run.outcome, Outcome::DryRun);
        drop(service);
        handle.await.unwrap();
    }

    {
        let db = AppDb::open(&db_path).await.unwrap();
        let store = AccumulateStore::new(db);
        let clock = Clock::fake(kst(monday, 9, 15, 0));
        let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
        let service = AccumulateService::new(store.clone(), clock.clone(), env, None);
        let handle = service.spawn_scheduler();
        settle_scheduler().await;
        clock.jump(45 * 60);
        settle_scheduler().await;

        let runs = store.list_runs(&RunFilter::default()).await.unwrap();
        assert_eq!(runs.len(), 1);
        let rule = store.get_rule("r-restart").await.unwrap().unwrap();
        assert_eq!((rule.total_quantity, rule.total_cost_won, rule.carry_won), (2, Won(68_000), Won(32_000)));
        drop(service);
        handle.await.unwrap();
    }
}

#[tokio::test]
async fn global_pause_skips_with_paused_and_sends_no_alert() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let clock = Clock::fake(kst(monday, 9, 0, 0));
    let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
    let sink = Arc::new(MemorySink::new());
    let service = AccumulateService::new(store.clone(), clock.clone(), env, Some(sink.clone()));

    store.update_settings(true, Won::DEFAULT_DAILY_LIMIT, kst(monday, 8, 30, 0).unix()).await.unwrap();
    store.create_rule(&daily_rule("r-paused", kst(monday, 8, 0, 0).unix())).await.unwrap();

    let mut events = service.subscribe_events();
    let handle = service.spawn_scheduler();
    clock.jump(5 * 60);
    let run = wait_for_run(&mut events).await;

    assert_eq!(run.outcome, Outcome::Skipped);
    assert_eq!(run.reason, Some(SkipReason::Paused));
    assert!(!run.notified);
    assert!(sink.messages().is_empty());

    let rule = store.get_rule("r-paused").await.unwrap().unwrap();
    assert_eq!((rule.total_quantity, rule.total_cost_won, rule.carry_won), (0, Won::ZERO, Won::ZERO));

    drop(service);
    handle.await.unwrap();
}

#[tokio::test]
async fn holiday_shifts_weekly_rule_to_next_trading_day() {
    let dir = tempfile::tempdir().unwrap();
    let cal_dir = dir.path().join("calendar");
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(cal_dir.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261225}]}"#).unwrap();

    let paths = Arc::new(CollectorPathsSlot::new());
    paths.configure(CollectorPaths::shared_only(dir.path().to_path_buf()));

    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let thursday = day(2026, 12, 24);
    let friday_holiday = day(2026, 12, 25);
    let monday_shifted = day(2026, 12, 28);

    let mut rule = daily_rule("r-fri", kst(thursday, 18, 0, 0).unix());
    rule.cycle = Cycle::Weekly(Weekdays::from_weekdays(&[Weekday::Fri]).unwrap());
    store.create_rule(&rule).await.unwrap();

    let clock = Clock::fake(kst(friday_holiday, 9, 0, 0));
    let env = FakeEnv::new(paths);
    let service = AccumulateService::new(store.clone(), clock.clone(), env, None);
    let mut events = service.subscribe_events();
    let handle = service.spawn_scheduler();

    clock.jump(60 * 60);
    settle_scheduler().await;
    assert!(store.list_runs(&RunFilter::default()).await.unwrap().is_empty());

    clock.jump(24 * 3600);
    settle_scheduler().await;
    assert!(store.list_runs(&RunFilter::default()).await.unwrap().is_empty());

    clock.jump(24 * 3600);
    settle_scheduler().await;
    assert!(store.list_runs(&RunFilter::default()).await.unwrap().is_empty());

    clock.jump(23 * 3600 + 5 * 60);
    let run = wait_for_run(&mut events).await;
    assert_eq!(run.trading_day, monday_shifted);
    assert_eq!(run.outcome, Outcome::DryRun);

    clock.jump(24 * 3600);
    settle_scheduler().await;
    assert_eq!(store.list_runs(&RunFilter::default()).await.unwrap().len(), 1);

    drop(service);
    handle.await.unwrap();
}

#[tokio::test]
async fn missed_runs_execute_before_1515_and_mark_missed_after_1515() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
    let sink = Arc::new(MemorySink::new());

    store.create_rule(&daily_rule("r-late", kst(monday, 8, 0, 0).unix())).await.unwrap();
    let late_service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 11, 0, 0)), env.clone(), Some(sink.clone()));
    let late_runs = late_service.run_due_once().await.unwrap();
    assert_eq!(late_runs.len(), 1);
    assert_eq!(late_runs[0].outcome, Outcome::DryRun);

    store.create_rule(&daily_rule("r-missed", kst(monday, 8, 0, 0).unix())).await.unwrap();
    store.create_rule(&daily_rule("r-created-after", kst(monday, 15, 20, 0).unix())).await.unwrap();

    let after_service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 15, 30, 0)), env.clone(), Some(sink.clone()));
    let missed_runs = after_service.run_due_once().await.unwrap();
    assert_eq!(missed_runs.len(), 1);
    assert_eq!(missed_runs[0].rule_id, "r-missed");
    assert_eq!(missed_runs[0].outcome, Outcome::Skipped);
    assert_eq!(missed_runs[0].reason, Some(SkipReason::Missed));
    assert!(!missed_runs[0].notified);
    assert!(sink.messages().is_empty());

    let restart_service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 16, 0, 0)), env, Some(sink.clone()));
    assert!(restart_service.run_due_once().await.unwrap().is_empty());
    assert!(store.list_runs(&RunFilter { rule_id: Some("r-created-after".into()), ..RunFilter::default() }).await.unwrap().is_empty());
}

#[tokio::test]
async fn live_rule_places_pending_order_and_daily_limit_tracks_live_spend() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
    let sink = Arc::new(MemorySink::new());

    let mut live_rule = daily_rule("r-live", kst(monday, 8, 0, 0).unix());
    live_rule.mode = RuleMode::Live;
    store.create_rule(&live_rule).await.unwrap();

    let service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 9, 5, 0)), env.clone(), Some(sink.clone()));
    let runs = service.run_due_once().await.unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].outcome, Outcome::Pending);
    assert_eq!(runs[0].reason, None);
    assert_eq!(runs[0].command_id.as_deref(), Some("acc-r-live-20261130"));
    assert_eq!((runs[0].quantity, runs[0].price_won, runs[0].amount_won), (2, Won(34_000), Won(68_000)));
    assert!(!runs[0].notified);
    assert!(sink.messages().is_empty());
    let stored_live = store.get_rule("r-live").await.unwrap().unwrap();
    assert_eq!((stored_live.total_quantity, stored_live.total_cost_won, stored_live.carry_won), (0, Won::ZERO, Won::ZERO));

    store
        .record_run(&NewRun {
            rule_id: "r-prior-live".into(),
            trading_day: monday,
            trigger: RunTrigger::Scheduled,
            outcome: Outcome::Filled,
            reason: None,
            code: code(SAMSUNG),
            account_ref: DEFAULT_ACCOUNT.into(),
            quantity: 28,
            price_won: Won(34_000),
            amount_won: Won(952_000),
            filled_quantity: 28,
            filled_amount_won: Won(952_000),
            command_id: Some("acc-prior-20261130".into()),
            notified: false,
            created_at: kst(monday, 9, 5, 0).unix(),
            updated_at: kst(monday, 9, 5, 0).unix(),
        })
        .await
        .unwrap();

    let mut dry_over = daily_rule("r-dry-over-limit", kst(monday, 8, 0, 0).unix());
    dry_over.at_minute = AtMinute::from_hm(9, 10).unwrap();
    store.create_rule(&dry_over).await.unwrap();

    let service_over = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 9, 10, 0)), env, Some(sink.clone()));
    let over_runs = service_over.run_due_once().await.unwrap();
    assert_eq!(over_runs.len(), 1);
    assert_eq!(over_runs[0].outcome, Outcome::Skipped);
    assert_eq!(over_runs[0].reason, Some(SkipReason::OverDailyLimit));
    assert!(!over_runs[0].notified);
    assert!(sink.messages().is_empty());
}

#[tokio::test]
async fn only_four_reasons_send_alerts_and_telegram_failure_does_not_block() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
    let sink = Arc::new(MemorySink::new());
    let service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 9, 5, 0)), env.clone(), Some(sink.clone()));
    let created = kst(monday, 8, 0, 0).unix();

    let run_case = |id: &str| {
        let service = service.clone();
        let id = id.to_owned();
        async move {
            let runs = service.run_due_once().await.unwrap();
            runs.into_iter().find(|r| r.rule_id == id).unwrap_or_else(|| panic!("{id} 실행 결과가 없다"))
        }
    };

    let mut r_unavail = daily_rule("r-unavail", created);
    r_unavail.account_ref = "missing-acc".into();
    store.create_rule(&r_unavail).await.unwrap();
    let res = run_case("r-unavail").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::AccountUnavailable), true));
    assert_eq!(sink.messages().len(), 1);

    env.update(|s| {
        s.symbols.insert(code(HALTED_CODE), SymbolStatus { halted: true, vi_active: false });
        s.symbols.insert(code(VI_CODE), SymbolStatus { halted: false, vi_active: true });
    });
    let mut r_halted = daily_rule("r-halted", created);
    r_halted.code = code(HALTED_CODE);
    store.create_rule(&r_halted).await.unwrap();
    let res = run_case("r-halted").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::Halted), true));
    assert_eq!(sink.messages().len(), 2);

    let mut r_vi = daily_rule("r-vi", created);
    r_vi.code = code(VI_CODE);
    store.create_rule(&r_vi).await.unwrap();
    let res = run_case("r-vi").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::ViActive), true));
    assert_eq!(sink.messages().len(), 3);

    env.update(|s| {
        s.buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000)));
    });
    let r_cash = daily_rule("r-cash", created);
    store.create_rule(&r_cash).await.unwrap();
    let res = run_case("r-cash").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::InsufficientCash), true));
    assert_eq!(sink.messages().len(), 4);

    env.update(|s| {
        s.buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000_000)));
        s.quotes.insert(code("005380"), QuoteSnapshot { current_won: None, best_ask_won: None });
    });

    let mut r_no_price = daily_rule("r-no-price", created);
    r_no_price.code = code("005380");
    store.create_rule(&r_no_price).await.unwrap();
    let res = run_case("r-no-price").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::NoPrice), false));

    let mut r_cap = daily_rule("r-cap", created);
    r_cap.price_cap_won = Some(Won(30_000));
    store.create_rule(&r_cap).await.unwrap();
    let res = run_case("r-cap").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::OverPriceCap), false));

    let mut r_under = daily_rule("r-under", created);
    r_under.basis = Basis::Amount(Won(10_000));
    store.create_rule(&r_under).await.unwrap();
    let res = run_case("r-under").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::UnderOneShare), false));
    assert_eq!(store.get_rule("r-under").await.unwrap().unwrap().carry_won, Won(10_000));

    env.update(|s| {
        s.readiness.insert(DEFAULT_ACCOUNT.into(), AccountReadiness { available: true, confirm_won: 50_000 });
    });
    let r_confirm = daily_rule("r-confirm", created);
    store.create_rule(&r_confirm).await.unwrap();
    let res = run_case("r-confirm").await;
    assert_eq!((res.reason, res.notified), (Some(SkipReason::NeedsConfirmation), false));

    assert_eq!(sink.messages().len(), 4);

    sink.set_fail(true);
    env.update(|s| {
        s.readiness.insert(DEFAULT_ACCOUNT.into(), AccountReadiness { available: true, confirm_won: 100_000_000 });
        s.buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000)));
    });
    let r_fail_sink = daily_rule("r-fail-sink", created);
    store.create_rule(&r_fail_sink).await.unwrap();
    let res = run_case("r-fail-sink").await;
    assert_eq!(res.outcome, Outcome::Skipped);
    assert_eq!(res.reason, Some(SkipReason::InsufficientCash));
    assert!(!res.notified);
    assert_eq!(sink.messages().len(), 4);
}

#[tokio::test]
async fn manual_dry_run_never_mutates_rule_state_idempotency_or_alerts() {
    let dir = tempfile::tempdir().unwrap();
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let store = AccumulateStore::new(db);
    let monday = day(2026, 11, 30);
    let env = FakeEnv::new(Arc::new(CollectorPathsSlot::new()));
    let sink = Arc::new(MemorySink::new());
    let service = AccumulateService::new(store.clone(), Clock::fake(kst(monday, 9, 5, 0)), env.clone(), Some(sink.clone()));

    let mut rule = daily_rule("r-manual", kst(monday, 8, 0, 0).unix());
    rule.mode = RuleMode::Live;
    store.create_rule(&rule).await.unwrap();

    let manual_ok = service.dry_run_once("r-manual").await.unwrap().unwrap();
    assert_eq!(manual_ok.trigger, RunTrigger::Manual);
    assert_eq!(manual_ok.outcome, Outcome::DryRun);
    assert_eq!((manual_ok.quantity, manual_ok.price_won, manual_ok.amount_won), (2, Won(34_000), Won(68_000)));
    assert!(!manual_ok.notified);

    env.update(|s| {
        s.buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000)));
    });
    let manual_skip = service.dry_run_once("r-manual").await.unwrap().unwrap();
    assert_eq!(manual_skip.trigger, RunTrigger::Manual);
    assert_eq!(manual_skip.outcome, Outcome::Skipped);
    assert_eq!(manual_skip.reason, Some(SkipReason::InsufficientCash));
    assert!(!manual_skip.notified);
    assert!(sink.messages().is_empty());

    let unchanged = store.get_rule("r-manual").await.unwrap().unwrap();
    assert_eq!((unchanged.total_quantity, unchanged.total_cost_won, unchanged.carry_won), (0, Won::ZERO, Won::ZERO));
    assert!(!store.has_scheduled_run("r-manual", monday).await.unwrap());

    env.update(|s| {
        s.buying_power.insert(DEFAULT_ACCOUNT.into(), Some(Won(10_000_000)));
    });
    let scheduled = service.run_due_once().await.unwrap();
    assert_eq!(scheduled.len(), 1);
    assert_eq!(scheduled[0].trigger, RunTrigger::Scheduled);
    assert_eq!(scheduled[0].outcome, Outcome::Pending);
}

struct LiveScriptedTransport;

impl LiveScriptedTransport {
    fn ok(body: Value) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() })
    }
}

impl Transport for LiveScriptedTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = req.api_id.as_str();
        Box::pin(async move {
            match api_id {
                "au10001" => Self::ok(json!({"token": "tok-live-env", "expires_dt": "20991231235959", "return_code": 0, "return_msg": "정상"})),
                "ka00001" => Self::ok(json!({"acctNo": "1234567801", "return_code": 0, "return_msg": "정상"})),
                "kt00011" => Self::ok(json!({
                    "stk_profa_rt": "40.00%", "profa_rt": "40.00%", "aplc_rt": "40.00%",
                    "min_ord_alow_amt": "000000001000000", "min_ord_alowq": "000000000000020",
                    "profa_20ord_alow_amt": "000000005000000", "profa_20ord_alowq": "000000000000100",
                    "profa_30ord_alow_amt": "000000003300000", "profa_30ord_alowq": "000000000000060",
                    "profa_40ord_alow_amt": "000000002500000", "profa_40ord_alowq": "000000000000050",
                    "profa_50ord_alow_amt": "000000002000000", "profa_50ord_alowq": "000000000000040",
                    "profa_60ord_alow_amt": "000000001600000", "profa_60ord_alowq": "000000000000030",
                    "profa_100ord_alow_amt": "000000001000000", "profa_100ord_alowq": "000000000000020",
                    "entr": "000000001500000", "uncla": "000000000000000",
                    "return_code": 0, "return_msg": "정상"
                })),
                "ka10095" => Self::ok(json!({
                    "atn_stk_infr": [{"stk_cd": "005930", "cur_prc": "+50000", "base_pric": "49000"}],
                    "return_code": 0, "return_msg": "정상"
                })),
                other => panic!("예상하지 못한 키움 호출: api-id={other}"),
            }
        })
    }
}

#[tokio::test]
async fn live_env_reads_real_market_hub_vi_symbol_directory_halt_and_accounts() {
    let dir = tempfile::tempdir().unwrap();
    let monday = day(2026, 11, 30);
    let clock = Clock::fake(kst(monday, 9, 5, 0));
    let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
    let screener_store = ScreenerStore::open(&dir.path().join("screener.duckdb")).unwrap();
    let auth = KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None);
    let rest = KiwoomRest::with_send_spacing(Arc::new(LiveScriptedTransport), auth, clock.clone(), Duration::ZERO);

    let stock_info = |raw: &str, name: &str| SymbolInfo {
        symbol: Symbol::Stock(code(raw)),
        name: name.into(),
        kind: SymbolKind::Common,
        market: Market::Kospi,
        nxt_enabled: true,
    };
    let symbols = Arc::new(SymbolDirectory::default());
    symbols.replace(
        Directory::build(vec![stock_info(SAMSUNG, "삼성전자"), stock_info(HALTED_CODE, "정지종목"), stock_info(VI_CODE, "브이아이")])
            .with_screener_listing(vec![ScreenerListing {
                code: code(HALTED_CODE),
                name: "정지종목".into(),
                listed_on: None,
                excludable_as: vec![ExcludeKind::TradingHalted],
                market: api::Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            }]),
    );

    let (stream, _rx) = KiwoomStream::detached();
    let (stream_tx, stream_rx) = tokio::sync::mpsc::channel(16);
    let state = application(ApplicationInputs {
        rest,
        clock: clock.clone(),
        symbols,
        db,
        screener_store,
        stream: (stream, stream_rx),
        static_dir: dir.path().to_path_buf(),
        screener_update_on_connect: false,
    });
    state.rest.set_access(Access::Open);

    let sink = Arc::new(MemorySink::new());
    state.accumulate.set_alert_sink(Some(sink.clone()));
    let store = state.accumulate.store();
    let created = kst(monday, 8, 0, 0).unix();

    let mut r_off = daily_rule("r-off", created);
    r_off.account_ref = "unknown-acc".into();
    store.create_rule(&r_off).await.unwrap();
    let off_runs = state.accumulate.run_due_once().await.unwrap();
    assert_eq!(off_runs.len(), 1);
    assert_eq!((off_runs[0].reason, off_runs[0].notified), (Some(SkipReason::AccountUnavailable), true));

    let switched = state
        .accounts
        .set_enabled(OrdersSwitchInput { key_id: None, enabled: true, confirm_account_tail: Some("78".into()) })
        .await
        .unwrap();
    let account_ref = switched.account_ref.expect("계좌 참조가 발급된다");

    stream_tx
        .send(StreamEvent::Vi {
            signal: ViSignal::Alert(ViAlert {
                code: code(VI_CODE),
                market: ViMarket::Krx,
                direction: Some(ViDirection::Up),
                trigger_price: Price::from_centi(10_000_000),
                static_base: Price::from_centi(9_000_000),
                triggered: TimeOfDay::hms(9, 4, 0).unwrap(),
                released: None,
            }),
            received_at: clock.now(),
        })
        .await
        .unwrap();
    settle_scheduler().await;
    assert!(state.hub.is_krx_vi_active(code(VI_CODE)).await);

    let mut r_halted = daily_rule("r-live-halted", created);
    r_halted.code = code(HALTED_CODE);
    r_halted.account_ref = account_ref.clone();
    store.create_rule(&r_halted).await.unwrap();

    let mut r_vi = daily_rule("r-live-vi", created);
    r_vi.code = code(VI_CODE);
    r_vi.account_ref = account_ref.clone();
    store.create_rule(&r_vi).await.unwrap();

    let mut r_ok = daily_rule("r-live-ok", created);
    r_ok.account_ref = account_ref;
    r_ok.basis = Basis::Amount(Won(120_000));
    store.create_rule(&r_ok).await.unwrap();

    let runs = state.accumulate.run_due_once().await.unwrap();
    assert_eq!(runs.len(), 3);
    let by_id = |id: &str| runs.iter().find(|r| r.rule_id == id).unwrap();
    assert_eq!((by_id("r-live-halted").reason, by_id("r-live-halted").notified), (Some(SkipReason::Halted), true));
    assert_eq!((by_id("r-live-vi").reason, by_id("r-live-vi").notified), (Some(SkipReason::ViActive), true));
    let ok_run = by_id("r-live-ok");
    assert_eq!(ok_run.outcome, Outcome::DryRun);
    assert_eq!((ok_run.quantity, ok_run.price_won, ok_run.amount_won), (2, Won(50_000), Won(100_000)));
    assert_eq!(sink.messages().len(), 3);
}

struct BootRecoveryEnv {
    paths: Arc<CollectorPathsSlot>,
    connected: Mutex<bool>,
    command: OrderCommand,
    executions: Vec<api::TradingExecution>,
    changes: tokio::sync::broadcast::Sender<server::trading::AccountChanged>,
}

impl AccumulateEnv for BootRecoveryEnv {
    fn is_trading_day(&self, day: KstDate) -> bool {
        calendar_is_trading_day(&self.paths.snapshot(), day)
    }

    fn account_readiness<'a>(&'a self, _account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
        Box::pin(async { AccountReadiness { available: true, confirm_won: 100_000_000 } })
    }

    fn symbol_status<'a>(&'a self, _code: StockCode) -> BoxFuture<'a, SymbolStatus> {
        Box::pin(async { SymbolStatus { halted: false, vi_active: false } })
    }

    fn quote<'a>(&'a self, _code: StockCode, _order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot> {
        Box::pin(async { QuoteSnapshot { current_won: Some(Won(50_000)), best_ask_won: None } })
    }

    fn buying_power<'a>(&'a self, _account_ref: &'a str, _code: StockCode, _price_won: Won) -> BoxFuture<'a, Option<Won>> {
        Box::pin(async { Some(Won(10_000_000)) })
    }

    fn place_order<'a>(&'a self, _input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>> {
        Box::pin(async { Err(TradingError::Off) })
    }

    fn order_command<'a>(&'a self, command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>> {
        let matched = (self.command.command_id == command_id).then(|| PlacedOrder { command: self.command.clone(), market_closed: false });
        Box::pin(async move { matched })
    }

    fn executions_on<'a>(&'a self, _account_ref: &'a str, _day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>> {
        let connected = *self.connected.lock().unwrap();
        let executions = self.executions.clone();
        Box::pin(async move {
            if connected {
                Ok(executions)
            } else {
                Err(TradingError::Off)
            }
        })
    }

    fn subscribe_account_changes(&self) -> Option<tokio::sync::broadcast::Receiver<server::trading::AccountChanged>> {
        Some(self.changes.subscribe())
    }
}

fn past_pending_fixture(past_day: KstDate) -> (OrderCommand, Vec<api::TradingExecution>, NewRun) {
    let command_id = format!("acc-r-past-{}", past_day.yyyymmdd());
    let command = OrderCommand {
        command_id: command_id.clone(),
        account_ref: DEFAULT_ACCOUNT.into(),
        kind: OrderCommandKind::Buy,
        code: Some(SAMSUNG.into()),
        venue: Some(api::Venue::Krx),
        quantity: Some(2),
        price: None,
        target_order_no: None,
        state: OrderCommandState::Accepted,
        reason: None,
        order_no: Some("0007777".into()),
        reconciled: false,
        created_at: UnixSeconds(1),
        updated_at: UnixSeconds(1),
    };
    let executions = vec![api::TradingExecution {
        order_no: "0007777".into(),
        code: SAMSUNG.into(),
        name: "삼성전자".into(),
        side: api::OrderSide::Buy,
        quantity: 2,
        price: 50_000,
        time: "09:05:10".into(),
        venue: api::Venue::Krx,
    }];
    let pending = NewRun {
        rule_id: "r-past".into(),
        trading_day: past_day,
        trigger: RunTrigger::Scheduled,
        outcome: Outcome::Pending,
        reason: None,
        code: code(SAMSUNG),
        account_ref: DEFAULT_ACCOUNT.into(),
        quantity: 2,
        price_won: Won(50_000),
        amount_won: Won(100_000),
        filled_quantity: 0,
        filled_amount_won: Won::ZERO,
        command_id: Some(command_id),
        notified: false,
        created_at: 100,
        updated_at: 100,
    };
    (command, executions, pending)
}

#[tokio::test]
async fn past_pending_run_settles_on_account_changed_and_on_short_retry_timer() {
    let friday = day(2026, 11, 27);
    let monday = day(2026, 11, 30);

    for wake_via_account_change in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = AccumulateStore::new(db);
        let mut rule = daily_rule("r-past", kst(friday, 8, 0, 0).unix());
        rule.mode = RuleMode::Live;
        rule.enabled = false;
        store.create_rule(&rule).await.unwrap();

        let (command, executions, pending) = past_pending_fixture(friday);
        store.record_run(&pending).await.unwrap();

        let (changes_tx, _) = tokio::sync::broadcast::channel(8);
        let env = Arc::new(BootRecoveryEnv {
            paths: Arc::new(CollectorPathsSlot::new()),
            connected: Mutex::new(false),
            command,
            executions,
            changes: changes_tx.clone(),
        });
        let clock = Clock::fake(kst(monday, 8, 30, 0));
        let service = AccumulateService::new(store.clone(), clock.clone(), env.clone(), None);
        let mut events = service.subscribe_events();
        let handle = service.spawn_scheduler();

        settle_scheduler().await;
        assert_eq!(store.pending_runs_on(friday).await.unwrap().len(), 1);

        *env.connected.lock().unwrap() = true;
        if wake_via_account_change {
            let _ = changes_tx.send(server::trading::AccountChanged { account_ref: DEFAULT_ACCOUNT.into(), fill: None });
        } else {
            clock.jump(60);
        }

        let settled = wait_for_run(&mut events).await;
        assert_eq!(settled.trading_day, friday);
        assert_eq!(settled.outcome, Outcome::Filled);
        assert_eq!((settled.filled_quantity, settled.filled_amount_won), (2, Won(100_000)));
        assert!(store.pending_runs_on(friday).await.unwrap().is_empty());

        drop(service);
        handle.await.unwrap();
    }
}
