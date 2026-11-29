use std::collections::HashSet;
use std::sync::{Arc, RwLock};

use domain::{KstDate, KstTime, StockCode, TimeOfDay, Venue};
use futures::future::BoxFuture;
use tokio::sync::{Mutex, broadcast, watch};

use super::evaluate::{AccountStatus, Evaluation, EvaluationInput, QuoteSnapshot, SymbolStatus, evaluate, reference_price};
use super::notify::notify_if_needed;
use super::schedule::{due_on, scheduled_time};
use super::store::{AccumulateStore, RecordRunOutcome, RunOutcomeUpdate, StoreError};
use super::types::{AccumulateRule, AccumulateRun, AccumulateSettings, NewRun, OrderKind, Outcome, RuleMode, RunTrigger, SkipReason, Won};
use crate::alert::AlertSink;
use crate::api::{ExcludeKind, OrderSide};
use crate::calendar::is_trading_day as calendar_is_trading_day;
use crate::clock::Clock;
use crate::market::hub::HubHandle;
use crate::market_source::{MarketSource, Priority};
use crate::shared_data::CollectorPathsSlot;
use crate::symbols::SymbolDirectory;
use crate::trading::{AccountReadiness, Accounts};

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
}

impl AccumulateEnv for LiveAccumulateEnv {
    fn is_trading_day(&self, day: KstDate) -> bool {
        calendar_is_trading_day(&self.collector_paths.snapshot(), day)
    }

    fn account_readiness<'a>(&'a self, account_ref: &'a str) -> BoxFuture<'a, AccountReadiness> {
        Box::pin(async move { self.accounts.readiness(account_ref).await })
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
            self.accounts
                .orderable(Some(account_ref), code, OrderSide::Buy, price_won.get())
                .await
                .ok()
                .map(|orderable| Won(orderable.amount))
        })
    }
}

struct RunnerCore {
    store: AccumulateStore,
    clock: Clock,
    env: Arc<dyn AccumulateEnv>,
    alert_sink: RwLock<Option<Arc<dyn AlertSink>>>,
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
            events,
            serialize: Mutex::new(()),
        });
        Arc::new(AccumulateService { core, wake })
    }

    pub fn store(&self) -> &AccumulateStore {
        &self.core.store
    }

    pub fn is_trading_day(&self, day: KstDate) -> bool {
        self.core.env.is_trading_day(day)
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
        self.core.run_due_once().await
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

fn next_day_check(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day.add_days(1), TimeOfDay::hms(0, 0, 5).expect("00:00:05는 유효한 시각이다"))
}

impl RunnerCore {
    fn alert_sink(&self) -> Option<Arc<dyn AlertSink>> {
        self.alert_sink.read().expect("알림 싱크 읽기 잠금").clone()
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

    async fn run_due_once(&self) -> Result<Vec<AccumulateRun>, StoreError> {
        let _guard = self.serialize.lock().await;
        let now = self.clock.now();
        let today = now.kst_date();
        if !self.env.is_trading_day(today) {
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
                    && due_on(rule.cycle, today, |day| self.env.is_trading_day(day))
                    && rule.created_at <= scheduled_time(today, rule.at_minute).unix()
            })
            .collect();
        candidates.sort_by(|a, b| a.at_minute.cmp(&b.at_minute).then_with(|| a.created_at.cmp(&b.created_at)).then_with(|| a.id.cmp(&b.id)));

        let mut recorded = Vec::new();
        for rule in candidates {
            let step_now = self.clock.now();
            let run_at = scheduled_time(today, rule.at_minute);
            if step_now >= cutoff {
                if let Some(run) = self.record_missed(&rule, today, step_now).await? {
                    recorded.push(run);
                }
            } else if step_now >= run_at
                && let Some(run) = self.execute_scheduled_rule(&rule, today, step_now).await?
            {
                recorded.push(run);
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

    async fn execute_scheduled_rule(&self, rule: &AccumulateRule, today: KstDate, now: KstTime) -> Result<Option<AccumulateRun>, StoreError> {
        if self.store.has_scheduled_run(&rule.id, today).await? {
            return Ok(None);
        }
        let settings = self.store.get_settings().await?;
        let today_live_spent = self.store.today_live_spent_won(today).await?;
        let decision = self.evaluate_rule(rule, settings, today_live_spent).await;
        let stamp = now.unix();

        let (new_run, progress_update): (NewRun, Option<(u64, Won, Option<Won>)>) = match decision {
            Evaluation::DryRun { quantity, price_won, amount_won, carry_after } => (
                NewRun {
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
                },
                Some((quantity.get(), amount_won, Some(carry_after))),
            ),
            Evaluation::Skip { reason, price_won, carry_after } => (
                NewRun {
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
                },
                carry_after.map(|carry| (0, Won::ZERO, Some(carry))),
            ),
            Evaluation::PlaceOrder { quantity, price_won, amount_won, .. } => (
                NewRun {
                    rule_id: rule.id.clone(),
                    trading_day: today,
                    trigger: RunTrigger::Scheduled,
                    outcome: Outcome::Skipped,
                    reason: Some(SkipReason::LiveNotReady),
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
                None,
            ),
        };

        let RecordRunOutcome::Recorded(mut run) = self.store.record_run(&new_run).await? else {
            return Ok(None);
        };

        if let Some((add_qty, add_cost, carry)) = progress_update {
            self.store.apply_scheduled_progress(&rule.id, add_qty, add_cost, carry, stamp).await?;
        }

        let sink = self.alert_sink();
        if notify_if_needed(sink.as_ref(), &run, rule.mode, now).await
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

        let _ = self.events.send(AccumulateEvent::RunRecorded(run.clone()));
        Ok(Some(run))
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

    async fn next_wake_time(&self) -> Result<KstTime, StoreError> {
        let now = self.clock.now();
        let today = now.kst_date();
        let fallback = next_day_check(today);
        if !self.env.is_trading_day(today) {
            return Ok(fallback);
        }
        let ran_today: HashSet<String> = self.store.scheduled_rule_ids_on(today).await?.into_iter().collect();
        let earliest = self
            .store
            .list_rules()
            .await?
            .into_iter()
            .filter(|rule| rule.enabled && !ran_today.contains(&rule.id) && due_on(rule.cycle, today, |day| self.env.is_trading_day(day)))
            .map(|rule| (rule.created_at, scheduled_time(today, rule.at_minute)))
            .filter(|&(created_at, run_at)| created_at <= run_at.unix() && run_at > now)
            .map(|(_, run_at)| run_at)
            .min();
        Ok(earliest.map_or(fallback, |at| at.min(fallback)))
    }
}

async fn scheduler_loop(core: Arc<RunnerCore>, mut wake_rx: watch::Receiver<u64>) {
    loop {
        let _ = *wake_rx.borrow_and_update();
        if let Err(error) = core.run_due_once().await {
            tracing::warn!(%error, "주식 모으기 예정 실행을 처리하지 못했습니다");
        }
        let next_wake = match core.next_wake_time().await {
            Ok(at) => at,
            Err(error) => {
                tracing::warn!(%error, "주식 모으기 다음 실행 시각을 계산하지 못했습니다");
                core.clock.now().plus_secs(60)
            }
        };
        tokio::select! {
            _ = core.clock.sleep_until(next_wake) => {}
            changed = wake_rx.changed() => {
                if changed.is_err() {
                    return;
                }
            }
        }
    }
}
