use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use domain::{KstDate, KstTime, StockCode, TimeOfDay, Venue};
use futures::future::BoxFuture;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, broadcast, watch};

use super::evaluate::{AccountStatus, Evaluation, EvaluationInput, QuoteSnapshot, SymbolStatus, evaluate, reference_price, settled_carry};
use super::notify::notify_if_needed;
use super::schedule::{due_on, scheduled_time};
use super::store::{AccumulateStore, RecordRunOutcome, RunOutcomeUpdate, StoreError};
use super::types::{AccumulateRule, AccumulateRun, AccumulateSettings, Basis, NewRun, OrderKind, Outcome, RuleMode, RunTrigger, SkipReason, Won};
use crate::alert::AlertSink;
use crate::api::{self, ExcludeKind, OrderCommandState, OrderRejectReason, OrderSide, OrderType};
use crate::calendar::is_trading_day as calendar_is_trading_day;
use crate::clock::Clock;
use crate::market::hub::HubHandle;
use crate::market_source::{MarketSource, Priority};
use crate::shared_data::CollectorPathsSlot;
use crate::symbols::SymbolDirectory;
use crate::trading::{AccountChanged, AccountReadiness, Accounts, PlacedOrder, TradingError};

const MAX_PLAIN_RULE_ID_IN_COMMAND: usize = 51;
const MAX_HASHED_PREFIX_LEN: usize = 32;
const SETTLE_RETRY_SECS: i64 = 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AccumulateEvent {
    Changed,
    RunRecorded(AccumulateRun),
}

pub trait AccumulateEnv: Send + Sync + 'static {
    fn is_trading_day(&self, day: KstDate) -> bool;
    fn account_readiness<'a>(&'a self, account_ref: &'a str) -> BoxFuture<'a, AccountReadiness>;
    fn symbol_status<'a>(&'a self, code: StockCode) -> BoxFuture<'a, SymbolStatus>;
    fn quote<'a>(&'a self, code: StockCode, order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot>;
    fn buying_power<'a>(&'a self, account_ref: &'a str, code: StockCode, price_won: Won) -> BoxFuture<'a, Option<Won>>;
    fn place_order<'a>(&'a self, input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>>;
    fn order_command<'a>(&'a self, command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>>;
    fn executions_on<'a>(&'a self, account_ref: &'a str, day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>>;
    fn owns_key_for_account<'a>(&'a self, _account_ref: &'a str) -> BoxFuture<'a, bool> {
        Box::pin(async { true })
    }
    fn subscribe_account_changes(&self) -> Option<broadcast::Receiver<AccountChanged>> {
        None
    }
}

pub struct LiveAccumulateEnv {
    collector_paths: Arc<CollectorPathsSlot>,
    accounts: Arc<Accounts>,
    symbols: Arc<SymbolDirectory>,
    hub: HubHandle,
    source: Arc<dyn MarketSource>,
}

impl LiveAccumulateEnv {
    pub fn new(
        collector_paths: Arc<CollectorPathsSlot>,
        accounts: Arc<Accounts>,
        symbols: Arc<SymbolDirectory>,
        hub: HubHandle,
        source: Arc<dyn MarketSource>,
    ) -> LiveAccumulateEnv {
        LiveAccumulateEnv { collector_paths, accounts, symbols, hub, source }
    }

    async fn resolve_account_ref(&self, account_ref: &str) -> String {
        self.accounts.canonical_account_ref(account_ref).await.unwrap_or_else(|| account_ref.to_owned())
    }
}

impl AccumulateEnv for LiveAccumulateEnv {
    fn is_trading_day(&self, day: KstDate) -> bool {
        calendar_is_trading_day(&self.collector_paths.snapshot(), day)
    }

    fn account_readiness<'a>(&'a self, account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
        Box::pin(async move {
            let resolved = self.resolve_account_ref(account_ref).await;
            self.accounts.readiness(&resolved).await
        })
    }

    fn symbol_status<'a>(&'a self, code: StockCode) -> BoxFuture<'a, SymbolStatus> {
        Box::pin(async move {
            let halted = self
                .symbols
                .updates()
                .borrow()
                .as_ref()
                .is_some_and(|dir| dir.screener_listing().iter().any(|item| item.code == code && item.excludable_as.contains(&ExcludeKind::TradingHalted)));
            let vi_active = self.hub.is_krx_vi_active(code).await;
            SymbolStatus { halted, vi_active }
        })
    }

    fn quote<'a>(&'a self, code: StockCode, order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot> {
        Box::pin(async move {
            let current_won = self
                .source
                .day_summary(code, Venue::Krx, Priority::Order)
                .await
                .ok()
                .and_then(|summary| summary.price_won)
                .filter(|&price| price > 0)
                .map(Won);
            let best_ask_won = if order_kind == OrderKind::BestLimit {
                self.source
                    .order_book(code, Venue::Krx, Priority::Order)
                    .await
                    .ok()
                    .and_then(|book| book.asks.iter().map(|level| level.price).filter(|&price| price > 0).min())
                    .map(Won)
            } else {
                None
            };
            QuoteSnapshot { current_won, best_ask_won }
        })
    }

    fn buying_power<'a>(&'a self, account_ref: &'a str, code: StockCode, price_won: Won) -> BoxFuture<'a, Option<Won>> {
        Box::pin(async move {
            let resolved = self.resolve_account_ref(account_ref).await;
            self.accounts
                .orderable(Some(&resolved), code, OrderSide::Buy, price_won.get())
                .await
                .ok()
                .map(|orderable| Won(orderable.amount))
        })
    }

    fn place_order<'a>(&'a self, mut input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>> {
        Box::pin(async move {
            if let Some(account) = input.account.as_deref() {
                input.account = Some(self.resolve_account_ref(account).await);
            }
            self.accounts.place_with_detail(input).await
        })
    }

    fn order_command<'a>(&'a self, command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>> {
        Box::pin(async move { self.accounts.command_with_detail(command_id).await.ok() })
    }

    fn executions_on<'a>(&'a self, account_ref: &'a str, day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>> {
        Box::pin(async move {
            let resolved = self.resolve_account_ref(account_ref).await;
            self.accounts.executions_on(Some(&resolved), day).await.map(|reply| reply.executions)
        })
    }

    fn owns_key_for_account<'a>(&'a self, account_ref: &'a str) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let resolved = self.resolve_account_ref(account_ref).await;
            self.accounts.owns_key_for_account(&resolved).await
        })
    }

    fn subscribe_account_changes(&self) -> Option<broadcast::Receiver<AccountChanged>> {
        Some(self.accounts.subscribe_changes())
    }
}

pub fn deterministic_command_id(rule_id: &str, trading_day: KstDate) -> String {
    let day = trading_day.yyyymmdd();
    let is_safe = !rule_id.is_empty() && rule_id.len() <= MAX_PLAIN_RULE_ID_IN_COMMAND && rule_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if is_safe {
        return format!("acc-{rule_id}-{day}");
    }
    let prefix: String = rule_id
        .bytes()
        .filter(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
        .take(MAX_HASHED_PREFIX_LEN)
        .map(char::from)
        .collect();
    let digest = Sha256::digest(rule_id.as_bytes());
    let mut hash_hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hash_hex, "{byte:02x}");
    }
    if prefix.is_empty() {
        format!("acc-{hash_hex}-{day}")
    } else {
        format!("acc-{prefix}-{hash_hex}-{day}")
    }
}

pub fn map_reject_reason(reason: Option<OrderRejectReason>) -> SkipReason {
    match reason {
        Some(
            OrderRejectReason::OrdersOff
            | OrderRejectReason::NotConnected
            | OrderRejectReason::AuthBlocked
            | OrderRejectReason::AccountChanged
            | OrderRejectReason::UnknownPending,
        ) => SkipReason::AccountUnavailable,
        Some(OrderRejectReason::BuyOverBuyingPower) => SkipReason::InsufficientCash,
        Some(OrderRejectReason::HighValueUnconfirmed) => SkipReason::NeedsConfirmation,
        _ => SkipReason::BrokerRejected,
    }
}

fn map_trading_error(error: &TradingError) -> (Outcome, SkipReason) {
    match error {
        TradingError::Off
        | TradingError::FileUnusable(_)
        | TradingError::AccountChanged
        | TradingError::UnknownAccount
        | TradingError::UnknownKey
        | TradingError::NoKisAccount
        | TradingError::KisNotConnected => (Outcome::Skipped, SkipReason::AccountUnavailable),
        TradingError::BadRequest(_)
        | TradingError::Unreadable(_)
        | TradingError::SameAccount(_)
        | TradingError::CommandNotFound
        | TradingError::TailMismatch => (Outcome::Skipped, SkipReason::BrokerRejected),
        TradingError::Kiwoom(_) | TradingError::Kis(_) | TradingError::Journal(_) => (Outcome::Failed, SkipReason::UnknownOutcome),
    }
}

fn order_place_input(rule: &AccumulateRule, command_id: String, quantity: NonZeroU64, price_won: Won, order_kind: OrderKind) -> api::OrderPlaceInput {
    let (order_type, price) = match order_kind {
        OrderKind::Market => (OrderType::Market, None),
        OrderKind::LimitCurrent => (OrderType::Limit, Some(price_won.get())),
        OrderKind::BestLimit => (OrderType::BestLimit, None),
    };
    api::OrderPlaceInput {
        account: Some(rule.account_ref.clone()),
        command_id,
        code: rule.code.as_str().to_owned(),
        side: OrderSide::Buy,
        quantity: quantity.get(),
        price,
        order_type,
        venue: Some(api::Venue::Krx),
        confirm_high_value: false,
    }
}

fn same_order_no(a: &str, b: &str) -> bool {
    let a = a.trim().trim_start_matches('0');
    let b = b.trim().trim_start_matches('0');
    !a.is_empty() && a == b
}

fn aggregate_fills(order_no: &str, executions: &[api::TradingExecution]) -> (u64, Won) {
    let mut qty = 0u64;
    let mut amt = 0u64;
    for execution in executions {
        if execution.side == OrderSide::Buy && same_order_no(&execution.order_no, order_no) {
            qty = qty.saturating_add(execution.quantity);
            amt = amt.saturating_add(execution.quantity.saturating_mul(execution.price));
        }
    }
    (qty, Won(amt))
}

fn rule_budget_for_settlement(rule: &AccumulateRule) -> Won {
    match rule.basis {
        Basis::Amount(base) => {
            if rule.carry_enabled {
                base.saturating_add(rule.carry_won)
            } else {
                base
            }
        }
        Basis::Quantity(_) => Won::ZERO,
    }
}

struct RunnerCore {
    store: AccumulateStore,
    clock: Clock,
    env: Arc<dyn AccumulateEnv>,
    alert_sink: RwLock<Option<Arc<dyn AlertSink>>>,
    closed_days: RwLock<HashSet<KstDate>>,
    closed_days_loaded: AtomicBool,
    events: broadcast::Sender<AccumulateEvent>,
    serialize: Mutex<()>,
}

pub struct AccumulateService {
    core: Arc<RunnerCore>,
    wake: watch::Sender<u64>,
}

impl AccumulateService {
    pub fn new(store: AccumulateStore, clock: Clock, env: Arc<dyn AccumulateEnv>, alert_sink: Option<Arc<dyn AlertSink>>) -> Arc<AccumulateService> {
        let (wake, _) = watch::channel(0u64);
        let (events, _) = broadcast::channel(64);
        let core = Arc::new(RunnerCore {
            store,
            clock,
            env,
            alert_sink: RwLock::new(alert_sink),
            closed_days: RwLock::new(HashSet::new()),
            closed_days_loaded: AtomicBool::new(false),
            events,
            serialize: Mutex::new(()),
        });
        Arc::new(AccumulateService { core, wake })
    }

    pub fn store(&self) -> &AccumulateStore {
        &self.core.store
    }

    pub fn is_trading_day(&self, day: KstDate) -> bool {
        self.core.is_trading_day(day)
    }

    pub async fn hydrate_closed_days(&self) -> Result<(), StoreError> {
        self.core.ensure_closed_days_loaded().await
    }

    pub fn set_alert_sink(&self, sink: Option<Arc<dyn AlertSink>>) {
        *self.core.alert_sink.write().expect("알림 싱크 잠금") = sink;
    }

    pub fn notify_changed(&self) {
        self.wake.send_modify(|version| *version = version.wrapping_add(1));
        let _ = self.core.events.send(AccumulateEvent::Changed);
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<AccumulateEvent> {
        self.core.events.subscribe()
    }

    pub async fn run_due_once(&self) -> Result<Vec<AccumulateRun>, StoreError> {
        self.core.run_due_once_at(self.core.clock.now()).await
    }

    pub async fn sync_fills_once(&self) -> Result<Vec<AccumulateRun>, StoreError> {
        let today = self.core.clock.now().kst_date();
        self.core.reconcile_pending_on(today, false).await
    }

    pub async fn settle_eod_once(&self) -> Result<Vec<AccumulateRun>, StoreError> {
        let today = self.core.clock.now().kst_date();
        self.core.reconcile_pending_on(today, true).await
    }

    pub async fn dry_run_once(&self, rule_id: &str) -> Result<Option<AccumulateRun>, StoreError> {
        self.core.dry_run_once(rule_id).await
    }

    pub fn spawn_scheduler(&self) -> tokio::task::JoinHandle<()> {
        let core = self.core.clone();
        let wake_rx = self.wake.subscribe();
        tokio::spawn(scheduler_loop(core, wake_rx))
    }
}

fn missed_cutoff(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::hms(15, 16, 0).expect("15:16은 유효한 시각이다"))
}

fn eod_settle_time(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::hms(15, 40, 0).expect("15:40은 유효한 시각이다"))
}

fn next_day_check(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day.add_days(1), TimeOfDay::hms(0, 0, 5).expect("00:00:05는 유효한 시각이다"))
}

enum ScheduledStep {
    None,
    Recorded(AccumulateRun),
    MarketClosed,
}

impl RunnerCore {
    fn alert_sink(&self) -> Option<Arc<dyn AlertSink>> {
        self.alert_sink.read().expect("알림 싱크 읽기 잠금").clone()
    }

    async fn ensure_closed_days_loaded(&self) -> Result<(), StoreError> {
        if self.closed_days_loaded.load(Ordering::Acquire) {
            return Ok(());
        }
        let persisted = self.store.list_closed_days().await?;
        {
            let mut guard = self.closed_days.write().expect("휴장일 캐시 쓰기 잠금");
            guard.extend(persisted);
        }
        self.closed_days_loaded.store(true, Ordering::Release);
        Ok(())
    }

    fn is_trading_day(&self, day: KstDate) -> bool {
        !self.closed_days.read().expect("휴장일 캐시 읽기 잠금").contains(&day) && self.env.is_trading_day(day)
    }

    async fn mark_closed_day(&self, day: KstDate, now: i64) -> Result<(), StoreError> {
        self.store.mark_closed_day(day, now).await?;
        self.closed_days.write().expect("휴장일 캐시 쓰기 잠금").insert(day);
        Ok(())
    }

    async fn evaluate_rule(&self, rule: &AccumulateRule, settings: AccumulateSettings, today_live_spent_won: Won) -> Evaluation {
        let empty_quote = QuoteSnapshot { current_won: None, best_ask_won: None };
        let clear_symbol = SymbolStatus { halted: false, vi_active: false };
        if settings.paused {
            return evaluate(&EvaluationInput {
                rule,
                settings,
                today_live_spent_won,
                quote: empty_quote,
                account: AccountStatus { available: false, buying_power_won: Won::ZERO, confirm_won: Won::ZERO },
                symbol: clear_symbol,
            });
        }

        let readiness = self.env.account_readiness(&rule.account_ref).await;
        if !readiness.available {
            return evaluate(&EvaluationInput {
                rule,
                settings,
                today_live_spent_won,
                quote: empty_quote,
                account: AccountStatus { available: false, buying_power_won: Won::ZERO, confirm_won: Won(readiness.confirm_won) },
                symbol: clear_symbol,
            });
        }

        let symbol = self.env.symbol_status(rule.code).await;
        if symbol.halted || symbol.vi_active {
            return evaluate(&EvaluationInput {
                rule,
                settings,
                today_live_spent_won,
                quote: empty_quote,
                account: AccountStatus { available: true, buying_power_won: Won(u64::MAX), confirm_won: Won(readiness.confirm_won) },
                symbol,
            });
        }

        let quote = self.env.quote(rule.code, rule.order_kind).await;
        let precheck = evaluate(&EvaluationInput {
            rule,
            settings,
            today_live_spent_won,
            quote,
            account: AccountStatus { available: true, buying_power_won: Won(u64::MAX), confirm_won: Won(readiness.confirm_won) },
            symbol,
        });
        if matches!(precheck, Evaluation::Skip { .. }) {
            return precheck;
        }

        let Some(ref_price) = reference_price(rule.order_kind, quote) else {
            return precheck;
        };
        match self.env.buying_power(&rule.account_ref, rule.code, ref_price).await {
            Some(buying_power_won) => evaluate(&EvaluationInput {
                rule,
                settings,
                today_live_spent_won,
                quote,
                account: AccountStatus { available: true, buying_power_won, confirm_won: Won(readiness.confirm_won) },
                symbol,
            }),
            None => evaluate(&EvaluationInput {
                rule,
                settings,
                today_live_spent_won,
                quote,
                account: AccountStatus { available: false, buying_power_won: Won::ZERO, confirm_won: Won(readiness.confirm_won) },
                symbol,
            }),
        }
    }

    async fn settle_past_pending_days(&self, today: KstDate) -> Result<(), StoreError> {
        let past_days = self.store.pending_days_before(today).await?;
        for day in past_days {
            self.reconcile_pending_on(day, true).await?;
        }
        Ok(())
    }

    async fn run_due_once_at(&self, now: KstTime) -> Result<Vec<AccumulateRun>, StoreError> {
        let _guard = self.serialize.lock().await;
        self.ensure_closed_days_loaded().await?;
        let today = now.kst_date();
        if !self.is_trading_day(today) {
            return Ok(Vec::new());
        }
        let cutoff = missed_cutoff(today);
        let ran_today: HashSet<String> = self.store.scheduled_rule_ids_on(today).await?.into_iter().collect();
        let mut candidates: Vec<AccumulateRule> = self
            .store
            .list_rules()
            .await?
            .into_iter()
            .filter(|rule| {
                rule.enabled
                    && !ran_today.contains(&rule.id)
                    && due_on(rule.cycle, today, |day| self.is_trading_day(day))
                    && rule.created_at <= scheduled_time(today, rule.at_minute).unix()
            })
            .collect();
        candidates.sort_by(|a, b| a.at_minute.cmp(&b.at_minute).then_with(|| a.created_at.cmp(&b.created_at)).then_with(|| a.id.cmp(&b.id)));

        let mut recorded = Vec::new();
        for rule in candidates {
            let step_now = self.clock.now().max(now);
            let run_at = scheduled_time(today, rule.at_minute);
            if step_now >= cutoff {
                if let Some(run) = self.record_missed(&rule, today, step_now).await? {
                    recorded.push(run);
                }
            } else if step_now >= run_at {
                match self.execute_scheduled_rule(&rule, today, step_now).await? {
                    ScheduledStep::Recorded(run) => recorded.push(run),
                    ScheduledStep::MarketClosed => break,
                    ScheduledStep::None => {}
                }
            }
        }
        Ok(recorded)
    }

    async fn record_missed(&self, rule: &AccumulateRule, today: KstDate, now: KstTime) -> Result<Option<AccumulateRun>, StoreError> {
        let stamp = now.unix();
        let new_run = NewRun {
            rule_id: rule.id.clone(),
            trading_day: today,
            trigger: RunTrigger::Scheduled,
            outcome: Outcome::Skipped,
            reason: Some(SkipReason::Missed),
            code: rule.code,
            account_ref: rule.account_ref.clone(),
            quantity: 0,
            price_won: Won::ZERO,
            amount_won: Won::ZERO,
            filled_quantity: 0,
            filled_amount_won: Won::ZERO,
            command_id: None,
            notified: false,
            created_at: stamp,
            updated_at: stamp,
        };
        match self.store.record_run(&new_run).await? {
            RecordRunOutcome::AlreadyScheduled => Ok(None),
            RecordRunOutcome::Recorded(run) => {
                let _ = self.events.send(AccumulateEvent::RunRecorded(run.clone()));
                Ok(Some(run))
            }
        }
    }

    async fn maybe_notify_and_mark(&self, mut run: AccumulateRun, mode: RuleMode, now: KstTime) -> Result<AccumulateRun, StoreError> {
        let sink = self.alert_sink();
        if !run.notified
            && notify_if_needed(sink.as_ref(), &run, mode, now).await
            && let Some(updated) = self
                .store
                .update_run_outcome(
                    run.id,
                    RunOutcomeUpdate {
                        outcome: run.outcome,
                        reason: run.reason,
                        filled_quantity: run.filled_quantity,
                        filled_amount_won: run.filled_amount_won,
                        command_id: run.command_id.as_deref(),
                        notified: true,
                        now: self.clock.now().unix(),
                    },
                )
                .await?
        {
            run = updated;
        }
        Ok(run)
    }

    async fn transition_terminal(
        &self,
        run: &AccumulateRun,
        mode: RuleMode,
        outcome: Outcome,
        reason: Option<SkipReason>,
        now: KstTime,
    ) -> Result<AccumulateRun, StoreError> {
        let updated = self
            .store
            .update_run_outcome(
                run.id,
                RunOutcomeUpdate {
                    outcome,
                    reason,
                    filled_quantity: run.filled_quantity,
                    filled_amount_won: run.filled_amount_won,
                    command_id: run.command_id.as_deref(),
                    notified: run.notified,
                    now: now.unix(),
                },
            )
            .await?
            .unwrap_or_else(|| run.clone());
        let final_run = self.maybe_notify_and_mark(updated, mode, now).await?;
        let _ = self.events.send(AccumulateEvent::RunRecorded(final_run.clone()));
        Ok(final_run)
    }

    async fn execute_scheduled_rule(&self, rule: &AccumulateRule, today: KstDate, now: KstTime) -> Result<ScheduledStep, StoreError> {
        if self.store.has_scheduled_run(&rule.id, today).await? {
            return Ok(ScheduledStep::None);
        }
        let settings = self.store.get_settings().await?;
        let today_live_spent = self.store.today_live_spent_won(today).await?;
        let decision = self.evaluate_rule(rule, settings, today_live_spent).await;
        let stamp = now.unix();

        match decision {
            Evaluation::DryRun { quantity, price_won, amount_won, carry_after } => {
                let new_run = NewRun {
                    rule_id: rule.id.clone(),
                    trading_day: today,
                    trigger: RunTrigger::Scheduled,
                    outcome: Outcome::DryRun,
                    reason: None,
                    code: rule.code,
                    account_ref: rule.account_ref.clone(),
                    quantity: quantity.get(),
                    price_won,
                    amount_won,
                    filled_quantity: 0,
                    filled_amount_won: Won::ZERO,
                    command_id: None,
                    notified: false,
                    created_at: stamp,
                    updated_at: stamp,
                };
                let RecordRunOutcome::Recorded(run) = self.store.record_run(&new_run).await? else {
                    return Ok(ScheduledStep::None);
                };
                self.store.apply_scheduled_progress(&rule.id, quantity.get(), amount_won, Some(carry_after), stamp).await?;
                let _ = self.events.send(AccumulateEvent::RunRecorded(run.clone()));
                Ok(ScheduledStep::Recorded(run))
            }
            Evaluation::Skip { reason, price_won, carry_after } => {
                let new_run = NewRun {
                    rule_id: rule.id.clone(),
                    trading_day: today,
                    trigger: RunTrigger::Scheduled,
                    outcome: Outcome::Skipped,
                    reason: Some(reason),
                    code: rule.code,
                    account_ref: rule.account_ref.clone(),
                    quantity: 0,
                    price_won,
                    amount_won: Won::ZERO,
                    filled_quantity: 0,
                    filled_amount_won: Won::ZERO,
                    command_id: None,
                    notified: false,
                    created_at: stamp,
                    updated_at: stamp,
                };
                let RecordRunOutcome::Recorded(run) = self.store.record_run(&new_run).await? else {
                    return Ok(ScheduledStep::None);
                };
                if let Some(carry) = carry_after {
                    self.store.apply_scheduled_progress(&rule.id, 0, Won::ZERO, Some(carry), stamp).await?;
                }
                let final_run = self.maybe_notify_and_mark(run, rule.mode, now).await?;
                let _ = self.events.send(AccumulateEvent::RunRecorded(final_run.clone()));
                Ok(ScheduledStep::Recorded(final_run))
            }
            Evaluation::PlaceOrder { quantity, price_won, amount_won, order_kind, .. } => {
                let command_id = deterministic_command_id(&rule.id, today);
                let pending = NewRun {
                    rule_id: rule.id.clone(),
                    trading_day: today,
                    trigger: RunTrigger::Scheduled,
                    outcome: Outcome::Pending,
                    reason: None,
                    code: rule.code,
                    account_ref: rule.account_ref.clone(),
                    quantity: quantity.get(),
                    price_won,
                    amount_won,
                    filled_quantity: 0,
                    filled_amount_won: Won::ZERO,
                    command_id: Some(command_id.clone()),
                    notified: false,
                    created_at: stamp,
                    updated_at: stamp,
                };
                let RecordRunOutcome::Recorded(run) = self.store.record_run(&pending).await? else {
                    return Ok(ScheduledStep::None);
                };
                if !self.env.owns_key_for_account(&rule.account_ref).await {
                    let after = self.clock.now();
                    let final_run = self.transition_terminal(&run, rule.mode, Outcome::Skipped, Some(SkipReason::AccountUnavailable), after).await?;
                    return Ok(ScheduledStep::Recorded(final_run));
                }
                let input = order_place_input(rule, command_id, quantity, price_won, order_kind);
                let after = self.clock.now();
                match self.env.place_order(input).await {
                    Ok(PlacedOrder { command, market_closed }) => match command.state {
                        OrderCommandState::Accepted => {
                            let _ = self.events.send(AccumulateEvent::RunRecorded(run.clone()));
                            Ok(ScheduledStep::Recorded(run))
                        }
                        OrderCommandState::Rejected if market_closed => {
                            self.store.delete_run(run.id).await?;
                            self.mark_closed_day(today, after.unix()).await?;
                            Ok(ScheduledStep::MarketClosed)
                        }
                        OrderCommandState::Rejected => {
                            let reason = map_reject_reason(command.reason);
                            let final_run = self.transition_terminal(&run, rule.mode, Outcome::Skipped, Some(reason), after).await?;
                            Ok(ScheduledStep::Recorded(final_run))
                        }
                        OrderCommandState::Unknown | OrderCommandState::Prepared | OrderCommandState::Sending => {
                            let final_run = self.transition_terminal(&run, rule.mode, Outcome::Failed, Some(SkipReason::UnknownOutcome), after).await?;
                            Ok(ScheduledStep::Recorded(final_run))
                        }
                    },
                    Err(error) => {
                        let (outcome, reason) = map_trading_error(&error);
                        let final_run = self.transition_terminal(&run, rule.mode, outcome, Some(reason), after).await?;
                        Ok(ScheduledStep::Recorded(final_run))
                    }
                }
            }
        }
    }

    async fn reconcile_pending_on(&self, day: KstDate, finalize_eod: bool) -> Result<Vec<AccumulateRun>, StoreError> {
        let _guard = self.serialize.lock().await;
        self.ensure_closed_days_loaded().await?;
        let pending = self.store.pending_runs_on(day).await?;
        if pending.is_empty() {
            return Ok(Vec::new());
        }

        let mut executions_by_account: HashMap<String, Option<Vec<api::TradingExecution>>> = HashMap::new();
        for run in &pending {
            if !executions_by_account.contains_key(&run.account_ref) {
                let fetched = self.env.executions_on(&run.account_ref, day).await.ok();
                executions_by_account.insert(run.account_ref.clone(), fetched);
            }
        }

        let mut updated_runs = Vec::new();
        let now = self.clock.now();
        for run in pending {
            let cmd = match run.command_id.as_deref() {
                Some(command_id) => self.env.order_command(command_id).await,
                None => None,
            };
            if let Some(placed) = &cmd {
                match placed.command.state {
                    OrderCommandState::Unknown => {
                        let final_run = self.transition_terminal(&run, RuleMode::Live, Outcome::Failed, Some(SkipReason::UnknownOutcome), now).await?;
                        updated_runs.push(final_run);
                        continue;
                    }
                    OrderCommandState::Rejected if placed.market_closed => {
                        self.store.delete_run(run.id).await?;
                        self.mark_closed_day(day, now.unix()).await?;
                        continue;
                    }
                    OrderCommandState::Rejected => {
                        let reason = map_reject_reason(placed.command.reason);
                        let final_run = self.transition_terminal(&run, RuleMode::Live, Outcome::Skipped, Some(reason), now).await?;
                        updated_runs.push(final_run);
                        continue;
                    }
                    OrderCommandState::Accepted | OrderCommandState::Prepared | OrderCommandState::Sending => {}
                }
            }

            let Some(order_no) = cmd.as_ref().and_then(|placed| placed.command.order_no.as_deref()) else {
                if finalize_eod {
                    let final_run = self.transition_terminal(&run, RuleMode::Live, Outcome::Failed, Some(SkipReason::UnknownOutcome), now).await?;
                    updated_runs.push(final_run);
                }
                continue;
            };

            let Some(Some(executions)) = executions_by_account.get(&run.account_ref) else {
                continue;
            };
            let (filled_qty, filled_amt) = aggregate_fills(order_no, executions);
            if let Some(updated) = self.apply_fill_state(&run, filled_qty, filled_amt, finalize_eod, now).await? {
                updated_runs.push(updated);
            }
        }
        Ok(updated_runs)
    }

    async fn apply_fill_state(
        &self,
        run: &AccumulateRun,
        filled_qty: u64,
        filled_amt: Won,
        finalize_eod: bool,
        now: KstTime,
    ) -> Result<Option<AccumulateRun>, StoreError> {
        if filled_qty > 0 && (filled_qty >= run.quantity || finalize_eod) {
            let Some(updated) = self
                .store
                .update_run_outcome(
                    run.id,
                    RunOutcomeUpdate {
                        outcome: Outcome::Filled,
                        reason: None,
                        filled_quantity: filled_qty,
                        filled_amount_won: filled_amt,
                        command_id: run.command_id.as_deref(),
                        notified: run.notified,
                        now: now.unix(),
                    },
                )
                .await?
            else {
                return Ok(None);
            };
            if let Some(rule) = self.store.get_rule(&run.rule_id).await? {
                let budget = rule_budget_for_settlement(&rule);
                let carry_after = settled_carry(&rule, budget, filled_amt);
                self.store.apply_scheduled_progress(&rule.id, filled_qty, filled_amt, Some(carry_after), now.unix()).await?;
            }
            let _ = self.events.send(AccumulateEvent::RunRecorded(updated.clone()));
            return Ok(Some(updated));
        }

        if finalize_eod {
            let Some(updated) = self
                .store
                .update_run_outcome(
                    run.id,
                    RunOutcomeUpdate {
                        outcome: Outcome::Skipped,
                        reason: Some(SkipReason::Unfilled),
                        filled_quantity: 0,
                        filled_amount_won: Won::ZERO,
                        command_id: run.command_id.as_deref(),
                        notified: run.notified,
                        now: now.unix(),
                    },
                )
                .await?
            else {
                return Ok(None);
            };
            if let Some(rule) = self.store.get_rule(&run.rule_id).await? {
                let budget = rule_budget_for_settlement(&rule);
                let carry_after = settled_carry(&rule, budget, Won::ZERO);
                self.store.apply_scheduled_progress(&rule.id, 0, Won::ZERO, Some(carry_after), now.unix()).await?;
            }
            let _ = self.events.send(AccumulateEvent::RunRecorded(updated.clone()));
            return Ok(Some(updated));
        }

        if filled_qty > run.filled_quantity || filled_amt != run.filled_amount_won {
            let Some(updated) = self
                .store
                .update_run_outcome(
                    run.id,
                    RunOutcomeUpdate {
                        outcome: Outcome::Pending,
                        reason: None,
                        filled_quantity: filled_qty,
                        filled_amount_won: filled_amt,
                        command_id: run.command_id.as_deref(),
                        notified: run.notified,
                        now: now.unix(),
                    },
                )
                .await?
            else {
                return Ok(None);
            };
            let _ = self.events.send(AccumulateEvent::RunRecorded(updated.clone()));
            return Ok(Some(updated));
        }

        Ok(None)
    }

    async fn dry_run_once(&self, rule_id: &str) -> Result<Option<AccumulateRun>, StoreError> {
        let _guard = self.serialize.lock().await;
        let Some(mut rule) = self.store.get_rule(rule_id).await? else {
            return Ok(None);
        };
        rule.mode = RuleMode::DryRun;
        let now = self.clock.now();
        let today = now.kst_date();
        let settings = self.store.get_settings().await?;
        let today_live_spent = self.store.today_live_spent_won(today).await?;
        let decision = self.evaluate_rule(&rule, settings, today_live_spent).await;
        let stamp = now.unix();

        let new_run = match decision {
            Evaluation::DryRun { quantity, price_won, amount_won, .. } => NewRun {
                rule_id: rule.id.clone(),
                trading_day: today,
                trigger: RunTrigger::Manual,
                outcome: Outcome::DryRun,
                reason: None,
                code: rule.code,
                account_ref: rule.account_ref.clone(),
                quantity: quantity.get(),
                price_won,
                amount_won,
                filled_quantity: 0,
                filled_amount_won: Won::ZERO,
                command_id: None,
                notified: false,
                created_at: stamp,
                updated_at: stamp,
            },
            Evaluation::Skip { reason, price_won, .. } => NewRun {
                rule_id: rule.id.clone(),
                trading_day: today,
                trigger: RunTrigger::Manual,
                outcome: Outcome::Skipped,
                reason: Some(reason),
                code: rule.code,
                account_ref: rule.account_ref.clone(),
                quantity: 0,
                price_won,
                amount_won: Won::ZERO,
                filled_quantity: 0,
                filled_amount_won: Won::ZERO,
                command_id: None,
                notified: false,
                created_at: stamp,
                updated_at: stamp,
            },
            Evaluation::PlaceOrder { .. } => unreachable!("수동 모의 실행은 DryRun 모드로만 평가한다"),
        };

        let RecordRunOutcome::Recorded(run) = self.store.record_run(&new_run).await? else {
            return Ok(None);
        };
        let _ = self.events.send(AccumulateEvent::RunRecorded(run.clone()));
        Ok(Some(run))
    }

    async fn next_wake_time_from(&self, now: KstTime) -> Result<KstTime, StoreError> {
        self.ensure_closed_days_loaded().await?;
        let today = now.kst_date();
        let mut next = next_day_check(today);
        let has_past_pending = !self.store.pending_days_before(today).await?.is_empty();
        let has_today_pending = !self.store.pending_runs_on(today).await?.is_empty();
        if has_past_pending || (has_today_pending && now >= eod_settle_time(today)) {
            next = next.min(now.plus_secs(SETTLE_RETRY_SECS));
        } else if has_today_pending {
            let settle_at = eod_settle_time(today);
            if settle_at > now {
                next = next.min(settle_at);
            }
        }
        if !self.is_trading_day(today) {
            return Ok(next);
        }
        let ran_today: HashSet<String> = self.store.scheduled_rule_ids_on(today).await?.into_iter().collect();
        let earliest = self
            .store
            .list_rules()
            .await?
            .into_iter()
            .filter(|rule| rule.enabled && !ran_today.contains(&rule.id) && due_on(rule.cycle, today, |day| self.is_trading_day(day)))
            .map(|rule| (rule.created_at, scheduled_time(today, rule.at_minute)))
            .filter(|&(created_at, run_at)| created_at <= run_at.unix())
            .map(|(_, run_at)| run_at)
            .min();
        Ok(earliest.map_or(next, |at| at.min(next)))
    }
}

enum AccountNotice {
    Fill,
    Changed,
}

async fn recv_account_notice(changes: &mut Option<broadcast::Receiver<AccountChanged>>) -> AccountNotice {
    let Some(rx) = changes.as_mut() else {
        return std::future::pending().await;
    };
    match rx.recv().await {
        Ok(AccountChanged { fill: Some(_), .. }) | Err(broadcast::error::RecvError::Lagged(_)) => AccountNotice::Fill,
        Ok(AccountChanged { fill: None, .. }) => AccountNotice::Changed,
        Err(broadcast::error::RecvError::Closed) => {
            *changes = None;
            std::future::pending().await
        }
    }
}

async fn scheduler_loop(core: Arc<RunnerCore>, mut wake_rx: watch::Receiver<u64>) {
    let mut account_changes = core.env.subscribe_account_changes();
    loop {
        let _ = *wake_rx.borrow_and_update();
        let tick_now = core.clock.now();
        let today = tick_now.kst_date();
        let mut had_error = false;
        if let Err(error) = core.settle_past_pending_days(today).await {
            tracing::warn!(%error, "이전 관측일 주식 모으기 정산을 처리하지 못했습니다");
            had_error = true;
        }
        if let Err(error) = core.run_due_once_at(tick_now).await {
            tracing::warn!(%error, "주식 모으기 예정 실행을 처리하지 못했습니다");
            had_error = true;
        }
        if tick_now >= eod_settle_time(today)
            && let Err(error) = core.reconcile_pending_on(today, true).await
        {
            tracing::warn!(%error, "주식 모으기 장 마감 정산을 처리하지 못했습니다");
            had_error = true;
        }
        let next_wake = if had_error {
            core.clock.now().plus_secs(SETTLE_RETRY_SECS)
        } else {
            match core.next_wake_time_from(tick_now).await {
                Ok(at) => at,
                Err(error) => {
                    tracing::warn!(%error, "주식 모으기 다음 실행 시각을 계산하지 못했습니다");
                    core.clock.now().plus_secs(SETTLE_RETRY_SECS)
                }
            }
        };
        tokio::select! {
            _ = core.clock.sleep_until(next_wake) => {}
            changed = wake_rx.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            notice = recv_account_notice(&mut account_changes) => {
                if matches!(notice, AccountNotice::Fill) {
                    let fill_day = core.clock.now().kst_date();
                    if let Err(error) = core.reconcile_pending_on(fill_day, false).await {
                        tracing::warn!(%error, "주식 모으기 체결 대조를 처리하지 못했습니다");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_command_id_is_valid_and_collision_free() {
        let day = KstDate::new(2026, 11, 30).unwrap();
        assert_eq!(deterministic_command_id("r1", day), "acc-r1-20261130");

        let long_a = format!("{}_a", "x".repeat(60));
        let long_b = format!("{}_b", "x".repeat(60));
        let id_a = deterministic_command_id(&long_a, day);
        let id_b = deterministic_command_id(&long_b, day);
        assert_ne!(id_a, id_b);
        for id in [&id_a, &id_b, &deterministic_command_id("한글:규칙!", day)] {
            assert!((8..=64).contains(&id.len()), "{id}");
            assert!(id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'), "{id}");
        }
    }

    #[test]
    fn order_no_matching_handles_leading_zeros_and_sums_buy_fills_only() {
        let exec = |order_no: &str, side: OrderSide, quantity: u64, price: u64| api::TradingExecution {
            order_no: order_no.into(),
            code: "005930".into(),
            name: "삼성전자".into(),
            side,
            quantity,
            price,
            time: "09:05:10".into(),
            venue: api::Venue::Krx,
        };
        let executions = vec![
            exec("0000012345", OrderSide::Buy, 2, 50_000),
            exec("12345", OrderSide::Buy, 1, 51_000),
            exec("0000012345", OrderSide::Sell, 3, 52_000),
            exec("0000099999", OrderSide::Buy, 5, 50_000),
        ];
        assert_eq!(aggregate_fills("00012345", &executions), (3, Won(151_000)));
    }

    struct StubEnv {
        executions_fail: bool,
    }

    impl AccumulateEnv for StubEnv {
        fn is_trading_day(&self, _day: KstDate) -> bool {
            true
        }

        fn account_readiness<'a>(&'a self, _account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
            Box::pin(async { AccountReadiness { available: true, confirm_won: 100_000_000 } })
        }

        fn symbol_status<'a>(&'a self, _code: StockCode) -> BoxFuture<'a, SymbolStatus> {
            Box::pin(async { SymbolStatus { halted: false, vi_active: false } })
        }

        fn quote<'a>(&'a self, _code: StockCode, _order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot> {
            Box::pin(async { QuoteSnapshot { current_won: Some(Won(50_000)), best_ask_won: Some(Won(50_100)) } })
        }

        fn buying_power<'a>(&'a self, _account_ref: &'a str, _code: StockCode, _price_won: Won) -> BoxFuture<'a, Option<Won>> {
            Box::pin(async { Some(Won(10_000_000)) })
        }

        fn place_order<'a>(&'a self, _input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>> {
            Box::pin(async { Err(TradingError::Off) })
        }

        fn order_command<'a>(&'a self, command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>> {
            let command_id = command_id.to_owned();
            Box::pin(async move {
                Some(PlacedOrder {
                    command: api::OrderCommand {
                        command_id,
                        account_ref: "acc-1".into(),
                        kind: api::OrderCommandKind::Buy,
                        code: Some("005930".into()),
                        venue: Some(api::Venue::Krx),
                        quantity: Some(2),
                        price: Some(50_000),
                        target_order_no: None,
                        state: OrderCommandState::Accepted,
                        reason: None,
                        order_no: Some("0000123".into()),
                        reconciled: false,
                        created_at: api::UnixSeconds(0),
                        updated_at: api::UnixSeconds(0),
                    },
                    market_closed: false,
                })
            })
        }

        fn executions_on<'a>(&'a self, _account_ref: &'a str, _day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>> {
            let fail = self.executions_fail;
            Box::pin(async move { if fail { Err(TradingError::Off) } else { Ok(Vec::new()) } })
        }
    }

    fn test_rule(id: &str, created_at: i64, at_minute: super::super::types::AtMinute) -> AccumulateRule {
        AccumulateRule {
            id: id.into(),
            code: StockCode::parse("005930").unwrap(),
            account_ref: "acc-1".into(),
            basis: Basis::Amount(Won(100_000)),
            cycle: super::super::types::Cycle::Daily,
            at_minute,
            order_kind: OrderKind::Market,
            price_cap_won: None,
            carry_enabled: true,
            carry_won: Won::ZERO,
            mode: RuleMode::DryRun,
            enabled: true,
            total_quantity: 0,
            total_cost_won: Won::ZERO,
            created_at,
            updated_at: created_at,
        }
    }

    #[tokio::test]
    async fn boundary_tick_crossing_scheduled_minute_does_not_skip_to_next_day() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = AccumulateStore::new(db);
        let monday = KstDate::new(2026, 11, 30).unwrap();
        let clock = Clock::frozen(crate::clock::kst(monday, 9, 4, 59));
        let service = AccumulateService::new(store.clone(), clock.clone(), Arc::new(StubEnv { executions_fail: false }), None);

        let rule = test_rule("r-0905", crate::clock::kst(monday, 8, 0, 0).unix(), super::super::types::AtMinute::from_hm(9, 5).unwrap());
        store.create_rule(&rule).await.unwrap();

        let tick_now = service.core.clock.now();
        assert!(service.core.run_due_once_at(tick_now).await.unwrap().is_empty());

        clock.jump(1);
        let expected_run_at = crate::clock::kst(monday, 9, 5, 0);
        let wake = service.core.next_wake_time_from(tick_now).await.unwrap();
        assert_eq!(wake, expected_run_at);
        assert_eq!(service.core.next_wake_time_from(expected_run_at).await.unwrap(), expected_run_at);

        tokio::time::timeout(std::time::Duration::from_secs(1), service.core.clock.sleep_until(wake))
            .await
            .expect("경계 시각이 지났으면 즉시 깨어나야 한다");

        let runs = service.core.run_due_once_at(service.core.clock.now()).await.unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].rule_id, "r-0905");
        assert_eq!(runs[0].outcome, Outcome::DryRun);
        assert_eq!(service.core.next_wake_time_from(service.core.clock.now()).await.unwrap(), next_day_check(monday));
    }

    #[tokio::test]
    async fn boundary_tick_crossing_eod_settle_time_does_not_skip_to_next_day_and_does_not_busy_loop() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = AccumulateStore::new(db);
        let monday = KstDate::new(2026, 11, 30).unwrap();
        let clock = Clock::frozen(crate::clock::kst(monday, 15, 39, 59));
        let service = AccumulateService::new(store.clone(), clock.clone(), Arc::new(StubEnv { executions_fail: true }), None);

        let rule = test_rule("r-eod", crate::clock::kst(monday, 8, 0, 0).unix(), super::super::types::AtMinute::from_hm(9, 5).unwrap());
        store.create_rule(&rule).await.unwrap();
        let stamp = crate::clock::kst(monday, 9, 5, 0).unix();
        store
            .record_run(&NewRun {
                rule_id: rule.id.clone(),
                trading_day: monday,
                trigger: RunTrigger::Scheduled,
                outcome: Outcome::Pending,
                reason: None,
                code: rule.code,
                account_ref: rule.account_ref.clone(),
                quantity: 2,
                price_won: Won(50_000),
                amount_won: Won(100_000),
                filled_quantity: 0,
                filled_amount_won: Won::ZERO,
                command_id: Some("acc-r-eod-20261130".into()),
                notified: false,
                created_at: stamp,
                updated_at: stamp,
            })
            .await
            .unwrap();

        let tick_now = service.core.clock.now();
        assert!(tick_now < eod_settle_time(monday));

        clock.jump(1);
        let wake = service.core.next_wake_time_from(tick_now).await.unwrap();
        assert_eq!(wake, eod_settle_time(monday));
        tokio::time::timeout(std::time::Duration::from_secs(1), service.core.clock.sleep_until(wake))
            .await
            .expect("15:40 경계가 지났으면 즉시 깨어나야 한다");

        let eod_now = service.core.clock.now();
        assert!(service.core.reconcile_pending_on(monday, true).await.unwrap().is_empty());
        assert_eq!(service.core.next_wake_time_from(eod_now).await.unwrap(), eod_now.plus_secs(SETTLE_RETRY_SECS));
    }

    #[tokio::test]
    async fn scheduler_loop_settles_eod_across_1540_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = AccumulateStore::new(db);
        let monday = KstDate::new(2026, 11, 30).unwrap();
        let clock = Clock::frozen(crate::clock::kst(monday, 15, 39, 59));
        let service = AccumulateService::new(store.clone(), clock.clone(), Arc::new(StubEnv { executions_fail: false }), None);

        let rule = test_rule("r-eod-loop", crate::clock::kst(monday, 8, 0, 0).unix(), super::super::types::AtMinute::from_hm(9, 5).unwrap());
        store.create_rule(&rule).await.unwrap();
        let stamp = crate::clock::kst(monday, 9, 5, 0).unix();
        store
            .record_run(&NewRun {
                rule_id: rule.id.clone(),
                trading_day: monday,
                trigger: RunTrigger::Scheduled,
                outcome: Outcome::Pending,
                reason: None,
                code: rule.code,
                account_ref: rule.account_ref.clone(),
                quantity: 2,
                price_won: Won(50_000),
                amount_won: Won(100_000),
                filled_quantity: 0,
                filled_amount_won: Won::ZERO,
                command_id: Some("acc-r-eod-loop-20261130".into()),
                notified: false,
                created_at: stamp,
                updated_at: stamp,
            })
            .await
            .unwrap();

        let mut events = service.subscribe_events();
        let handle = service.spawn_scheduler();
        tokio::task::yield_now().await;
        clock.jump(1);

        let settled = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                if let Ok(AccumulateEvent::RunRecorded(run)) = events.recv().await {
                    return run;
                }
            }
        })
        .await
        .expect("15:40 정산 이벤트를 기다리다 시간이 지났습니다");
        assert_eq!(settled.rule_id, "r-eod-loop");
        assert_eq!(settled.outcome, Outcome::Skipped);
        assert_eq!(settled.reason, Some(SkipReason::Unfilled));

        drop(service);
        handle.await.unwrap();
    }

    struct NonOwnerEnv {
        placed: std::sync::atomic::AtomicUsize,
    }

    impl AccumulateEnv for NonOwnerEnv {
        fn is_trading_day(&self, _day: KstDate) -> bool {
            true
        }
        fn account_readiness<'a>(&'a self, _account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
            Box::pin(async { AccountReadiness { available: true, confirm_won: 100_000_000 } })
        }
        fn symbol_status<'a>(&'a self, _code: StockCode) -> BoxFuture<'a, SymbolStatus> {
            Box::pin(async { SymbolStatus { halted: false, vi_active: false } })
        }
        fn quote<'a>(&'a self, _code: StockCode, _order_kind: OrderKind) -> BoxFuture<'a, QuoteSnapshot> {
            Box::pin(async { QuoteSnapshot { current_won: Some(Won(50_000)), best_ask_won: Some(Won(50_000)) } })
        }
        fn buying_power<'a>(&'a self, _account_ref: &'a str, _code: StockCode, _price_won: Won) -> BoxFuture<'a, Option<Won>> {
            Box::pin(async { Some(Won(1_000_000)) })
        }
        fn place_order<'a>(&'a self, _input: api::OrderPlaceInput) -> BoxFuture<'a, Result<PlacedOrder, TradingError>> {
            self.placed.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Err(TradingError::Off) })
        }
        fn order_command<'a>(&'a self, _command_id: &'a str) -> BoxFuture<'a, Option<PlacedOrder>> {
            Box::pin(async { None })
        }
        fn executions_on<'a>(&'a self, _account_ref: &'a str, _day: KstDate) -> BoxFuture<'a, Result<Vec<api::TradingExecution>, TradingError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn owns_key_for_account<'a>(&'a self, _account_ref: &'a str) -> BoxFuture<'a, bool> {
            Box::pin(async { false })
        }
    }

    #[tokio::test]
    async fn scheduled_run_skips_without_placing_when_app_does_not_own_the_key() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = AccumulateStore::new(db);
        let monday = KstDate::new(2026, 11, 30).unwrap();
        let clock = Clock::frozen(crate::clock::kst(monday, 9, 5, 0));
        let env = Arc::new(NonOwnerEnv { placed: std::sync::atomic::AtomicUsize::new(0) });
        let service = AccumulateService::new(store.clone(), clock, env.clone(), None);

        let mut rule = test_rule("r-not-owner", crate::clock::kst(monday, 8, 0, 0).unix(), super::super::types::AtMinute::from_hm(9, 5).unwrap());
        rule.mode = RuleMode::Live;
        store.create_rule(&rule).await.unwrap();

        let step = service.core.execute_scheduled_rule(&rule, monday, service.core.clock.now()).await.unwrap();
        let ScheduledStep::Recorded(run) = step else { panic!("건너뜀 기록이 남아야 한다") };
        assert_eq!(env.placed.load(Ordering::SeqCst), 0, "키 주인이 아니면 주문을 보내지 않는다");
        assert_eq!(run.outcome, Outcome::Skipped);
        assert_eq!(run.reason, Some(SkipReason::AccountUnavailable));
        let recorded = store.list_runs(&crate::accumulate::RunFilter { rule_id: Some(rule.id.clone()), ..Default::default() }).await.unwrap();
        assert_eq!(recorded.len(), 1);
    }
}
