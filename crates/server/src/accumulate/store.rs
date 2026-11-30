use std::fmt;
use std::num::NonZeroU64;

use domain::{KstDate, StockCode};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use super::types::{
    AccumulateRule, AccumulateRun, AccumulateSettings, AtMinute, Basis, Cycle, DayOfMonth, MonthDay, NewRun, OrderKind, Outcome, RuleMode, RunFilter, RunTrigger, SkipReason, Weekdays, Won,
};
use crate::calendar::{date_yyyymmdd_u32, parse_yyyymmdd_u32};
use crate::db::AppDb;

const DEFAULT_RUN_LIMIT: u32 = 50;
const MAX_RUN_LIMIT: u32 = 201;

#[derive(Debug)]
pub struct StoreError(pub String);

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "주식 모으기 저장소를 읽거나 쓰지 못했습니다: {}", self.0)
    }
}

impl std::error::Error for StoreError {}

impl From<sqlx::Error> for StoreError {
    fn from(e: sqlx::Error) -> Self {
        StoreError(e.to_string())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RecordRunOutcome {
    Recorded(AccumulateRun),
    AlreadyScheduled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunOutcomeUpdate<'a> {
    pub outcome: Outcome,
    pub reason: Option<SkipReason>,
    pub filled_quantity: u64,
    pub filled_amount_won: Won,
    pub command_id: Option<&'a str>,
    pub notified: bool,
    pub now: i64,
}

fn mode_to_db(mode: RuleMode) -> &'static str {
    match mode {
        RuleMode::DryRun => "dry_run",
        RuleMode::Live => "live",
    }
}

fn mode_from_db(raw: &str) -> Result<RuleMode, StoreError> {
    match raw {
        "dry_run" => Ok(RuleMode::DryRun),
        "live" => Ok(RuleMode::Live),
        other => Err(StoreError(format!("알 수 없는 실행 모드입니다: {other}"))),
    }
}

fn basis_to_db(basis: Basis) -> (&'static str, i64, i64) {
    match basis {
        Basis::Amount(won) => ("amount", won.get() as i64, 0),
        Basis::Quantity(qty) => ("quantity", 0, qty.get() as i64),
    }
}

fn basis_from_db(raw: &str, amount_won: i64, quantity: i64) -> Result<Basis, StoreError> {
    match raw {
        "amount" => {
            let won = u64::try_from(amount_won).ok().map(Won).and_then(Basis::amount);
            won.ok_or_else(|| StoreError(format!("올바르지 않은 정액 금액입니다: {amount_won}")))
        }
        "quantity" => {
            let qty = u64::try_from(quantity).ok().and_then(NonZeroU64::new);
            qty.map(Basis::Quantity).ok_or_else(|| StoreError(format!("올바르지 않은 정량 수량입니다: {quantity}")))
        }
        other => Err(StoreError(format!("알 수 없는 매수 기준입니다: {other}"))),
    }
}

fn cycle_to_db(cycle: Cycle) -> (&'static str, i64, i64) {
    match cycle {
        Cycle::Daily => ("daily", 0, 0),
        Cycle::Weekly(days) => ("weekly", i64::from(days.bits()), 0),
        Cycle::Monthly(MonthDay::Last) => ("monthly", 0, 0),
        Cycle::Monthly(MonthDay::Day(day)) => ("monthly", 0, i64::from(day.get())),
    }
}

fn cycle_from_db(raw: &str, weekdays: i64, month_day: i64) -> Result<Cycle, StoreError> {
    match raw {
        "daily" => Ok(Cycle::Daily),
        "weekly" => {
            let bits = u8::try_from(weekdays).ok().and_then(Weekdays::from_bits);
            bits.map(Cycle::Weekly).ok_or_else(|| StoreError(format!("올바르지 않은 요일 비트입니다: {weekdays}")))
        }
        "monthly" => {
            if month_day == 0 {
                Ok(Cycle::Monthly(MonthDay::Last))
            } else {
                let day = u8::try_from(month_day).ok().and_then(DayOfMonth::new);
                day.map(|d| Cycle::Monthly(MonthDay::Day(d))).ok_or_else(|| StoreError(format!("올바르지 않은 매월 실행일입니다: {month_day}")))
            }
        }
        other => Err(StoreError(format!("알 수 없는 주기입니다: {other}"))),
    }
}

fn order_kind_to_db(kind: OrderKind) -> &'static str {
    match kind {
        OrderKind::Market => "market",
        OrderKind::LimitCurrent => "limit_current",
        OrderKind::BestLimit => "best_limit",
    }
}

fn order_kind_from_db(raw: &str) -> Result<OrderKind, StoreError> {
    match raw {
        "market" => Ok(OrderKind::Market),
        "limit_current" => Ok(OrderKind::LimitCurrent),
        "best_limit" => Ok(OrderKind::BestLimit),
        other => Err(StoreError(format!("알 수 없는 호가 방식입니다: {other}"))),
    }
}

fn trigger_to_db(trigger: RunTrigger) -> &'static str {
    match trigger {
        RunTrigger::Scheduled => "scheduled",
        RunTrigger::Manual => "manual",
    }
}

fn trigger_from_db(raw: &str) -> Result<RunTrigger, StoreError> {
    match raw {
        "scheduled" => Ok(RunTrigger::Scheduled),
        "manual" => Ok(RunTrigger::Manual),
        other => Err(StoreError(format!("알 수 없는 실행 구분입니다: {other}"))),
    }
}

fn outcome_to_db(outcome: Outcome) -> &'static str {
    match outcome {
        Outcome::Pending => "pending",
        Outcome::Filled => "filled",
        Outcome::DryRun => "dry_run",
        Outcome::Skipped => "skipped",
        Outcome::Failed => "failed",
    }
}

fn outcome_from_db(raw: &str) -> Result<Outcome, StoreError> {
    match raw {
        "pending" => Ok(Outcome::Pending),
        "filled" => Ok(Outcome::Filled),
        "dry_run" => Ok(Outcome::DryRun),
        "skipped" => Ok(Outcome::Skipped),
        "failed" => Ok(Outcome::Failed),
        other => Err(StoreError(format!("알 수 없는 실행 결과입니다: {other}"))),
    }
}

fn reason_to_db(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::Paused => "paused",
        SkipReason::AccountUnavailable => "account_unavailable",
        SkipReason::Halted => "halted",
        SkipReason::ViActive => "vi_active",
        SkipReason::NoPrice => "no_price",
        SkipReason::OverPriceCap => "over_price_cap",
        SkipReason::UnderOneShare => "under_one_share",
        SkipReason::OverDailyLimit => "over_daily_limit",
        SkipReason::NeedsConfirmation => "needs_confirmation",
        SkipReason::InsufficientCash => "insufficient_cash",
        SkipReason::Unfilled => "unfilled",
        SkipReason::Missed => "missed",
        SkipReason::LiveNotReady => "live_not_ready",
        SkipReason::BrokerRejected => "broker_rejected",
        SkipReason::UnknownOutcome => "unknown_outcome",
    }
}

fn reason_from_db(raw: &str) -> Result<SkipReason, StoreError> {
    match raw {
        "paused" => Ok(SkipReason::Paused),
        "account_unavailable" => Ok(SkipReason::AccountUnavailable),
        "halted" => Ok(SkipReason::Halted),
        "vi_active" => Ok(SkipReason::ViActive),
        "no_price" => Ok(SkipReason::NoPrice),
        "over_price_cap" => Ok(SkipReason::OverPriceCap),
        "under_one_share" => Ok(SkipReason::UnderOneShare),
        "over_daily_limit" => Ok(SkipReason::OverDailyLimit),
        "needs_confirmation" => Ok(SkipReason::NeedsConfirmation),
        "insufficient_cash" => Ok(SkipReason::InsufficientCash),
        "unfilled" => Ok(SkipReason::Unfilled),
        "missed" => Ok(SkipReason::Missed),
        "live_not_ready" => Ok(SkipReason::LiveNotReady),
        "broker_rejected" => Ok(SkipReason::BrokerRejected),
        "unknown_outcome" => Ok(SkipReason::UnknownOutcome),
        other => Err(StoreError(format!("알 수 없는 스킵·실패 사유입니다: {other}"))),
    }
}

fn non_negative(value: i64, field: &str) -> Result<u64, StoreError> {
    u64::try_from(value).map_err(|_| StoreError(format!("음수 값이 저장돼 있습니다({field}): {value}")))
}

fn rule_from_row(row: &SqliteRow) -> Result<AccumulateRule, StoreError> {
    let code_raw: String = row.try_get("code")?;
    let code = StockCode::parse(&code_raw).map_err(|_| StoreError(format!("올바르지 않은 종목코드입니다: {code_raw}")))?;
    let mode = mode_from_db(&row.try_get::<String, _>("mode")?)?;
    let basis = basis_from_db(&row.try_get::<String, _>("basis")?, row.try_get("amount_won")?, row.try_get("quantity")?)?;
    let cycle = cycle_from_db(&row.try_get::<String, _>("cycle")?, row.try_get("weekdays")?, row.try_get("month_day")?)?;
    let at_minute_raw: i64 = row.try_get("at_minute")?;
    let at_minute = u16::try_from(at_minute_raw).ok().and_then(AtMinute::new).ok_or_else(|| StoreError(format!("올바르지 않은 실행 시각입니다: {at_minute_raw}")))?;
    let order_kind = order_kind_from_db(&row.try_get::<String, _>("order_kind")?)?;
    let price_cap_won = row
        .try_get::<Option<i64>, _>("price_cap_won")?
        .map(|v| non_negative(v, "price_cap_won").map(Won))
        .transpose()?;
    Ok(AccumulateRule {
        id: row.try_get("id")?,
        code,
        account_ref: row.try_get("account_ref")?,
        mode,
        basis,
        carry_enabled: row.try_get::<i64, _>("carry_enabled")? == 1,
        carry_won: Won(non_negative(row.try_get("carry_won")?, "carry_won")?),
        cycle,
        at_minute,
        order_kind,
        price_cap_won,
        enabled: row.try_get::<i64, _>("enabled")? == 1,
        total_quantity: non_negative(row.try_get("total_quantity")?, "total_quantity")?,
        total_cost_won: Won(non_negative(row.try_get("total_cost_won")?, "total_cost_won")?),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn run_from_row(row: &SqliteRow) -> Result<AccumulateRun, StoreError> {
    let day_raw: i64 = row.try_get("trading_day")?;
    let trading_day = u32::try_from(day_raw).ok().and_then(parse_yyyymmdd_u32).ok_or_else(|| StoreError(format!("올바르지 않은 관측일입니다: {day_raw}")))?;
    let code_raw: String = row.try_get("code")?;
    let code = StockCode::parse(&code_raw).map_err(|_| StoreError(format!("올바르지 않은 종목코드입니다: {code_raw}")))?;
    let reason = row.try_get::<Option<String>, _>("reason")?.map(|raw| reason_from_db(&raw)).transpose()?;
    Ok(AccumulateRun {
        id: row.try_get("id")?,
        rule_id: row.try_get("rule_id")?,
        trading_day,
        trigger: trigger_from_db(&row.try_get::<String, _>("trigger")?)?,
        outcome: outcome_from_db(&row.try_get::<String, _>("outcome")?)?,
        reason,
        code,
        account_ref: row.try_get("account_ref")?,
        quantity: non_negative(row.try_get("quantity")?, "quantity")?,
        price_won: Won(non_negative(row.try_get("price_won")?, "price_won")?),
        amount_won: Won(non_negative(row.try_get("amount_won")?, "amount_won")?),
        filled_quantity: non_negative(row.try_get("filled_quantity")?, "filled_quantity")?,
        filled_amount_won: Won(non_negative(row.try_get("filled_amount_won")?, "filled_amount_won")?),
        command_id: row.try_get("command_id")?,
        notified: row.try_get::<i64, _>("notified")? == 1,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

#[derive(Clone)]
pub struct AccumulateStore {
    db: AppDb,
}

impl AccumulateStore {
    pub fn new(db: AppDb) -> AccumulateStore {
        AccumulateStore { db }
    }

    pub async fn get_settings(&self) -> Result<AccumulateSettings, StoreError> {
        let row = sqlx::query("SELECT paused, daily_limit_won, updated_at FROM accumulate_settings WHERE id = 1").fetch_one(self.db.read()).await?;
        Ok(AccumulateSettings {
            paused: row.try_get::<i64, _>("paused")? == 1,
            daily_limit_won: Won(non_negative(row.try_get("daily_limit_won")?, "daily_limit_won")?),
            updated_at: row.try_get("updated_at")?,
        })
    }

    pub async fn update_settings(&self, paused: bool, daily_limit_won: Won, now: i64) -> Result<AccumulateSettings, StoreError> {
        let mut tx = self.db.begin_write().await?;
        sqlx::query("UPDATE accumulate_settings SET paused = ?, daily_limit_won = ?, updated_at = ? WHERE id = 1")
            .bind(i64::from(paused))
            .bind(daily_limit_won.get() as i64)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(AccumulateSettings { paused, daily_limit_won, updated_at: now })
    }

    pub async fn list_rules(&self) -> Result<Vec<AccumulateRule>, StoreError> {
        let rows = sqlx::query("SELECT * FROM accumulate_rules ORDER BY created_at ASC, id ASC").fetch_all(self.db.read()).await?;
        rows.iter().map(rule_from_row).collect()
    }

    pub async fn get_rule(&self, id: &str) -> Result<Option<AccumulateRule>, StoreError> {
        let row = sqlx::query("SELECT * FROM accumulate_rules WHERE id = ?").bind(id).fetch_optional(self.db.read()).await?;
        row.as_ref().map(rule_from_row).transpose()
    }

    pub async fn create_rule(&self, rule: &AccumulateRule) -> Result<AccumulateRule, StoreError> {
        let (basis_kind, amount_won, quantity) = basis_to_db(rule.basis);
        let (cycle_kind, weekdays, month_day) = cycle_to_db(rule.cycle);
        let mut tx = self.db.begin_write().await?;
        sqlx::query(
            "INSERT INTO accumulate_rules \
             (id, code, account_ref, mode, basis, amount_won, quantity, carry_enabled, carry_won, cycle, weekdays, month_day, at_minute, order_kind, price_cap_won, enabled, total_quantity, total_cost_won, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&rule.id)
        .bind(rule.code.as_str())
        .bind(&rule.account_ref)
        .bind(mode_to_db(rule.mode))
        .bind(basis_kind)
        .bind(amount_won)
        .bind(quantity)
        .bind(i64::from(rule.carry_enabled))
        .bind(rule.carry_won.get() as i64)
        .bind(cycle_kind)
        .bind(weekdays)
        .bind(month_day)
        .bind(i64::from(rule.at_minute.minutes()))
        .bind(order_kind_to_db(rule.order_kind))
        .bind(rule.price_cap_won.map(|w| w.get() as i64))
        .bind(i64::from(rule.enabled))
        .bind(rule.total_quantity as i64)
        .bind(rule.total_cost_won.get() as i64)
        .bind(rule.created_at)
        .bind(rule.updated_at)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.get_rule(&rule.id).await?.ok_or_else(|| StoreError("저장한 규칙을 읽지 못했습니다".to_owned()))
    }

    pub async fn update_rule(&self, rule: &AccumulateRule) -> Result<Option<AccumulateRule>, StoreError> {
        let (basis_kind, amount_won, quantity) = basis_to_db(rule.basis);
        let (cycle_kind, weekdays, month_day) = cycle_to_db(rule.cycle);
        let mut tx = self.db.begin_write().await?;
        let changed = sqlx::query(
            "UPDATE accumulate_rules SET \
             code = ?, account_ref = ?, basis = ?, amount_won = ?, quantity = ?, carry_enabled = ?, carry_won = ?, \
             cycle = ?, weekdays = ?, month_day = ?, at_minute = ?, order_kind = ?, price_cap_won = ?, enabled = ?, updated_at = ? \
             WHERE id = ?",
        )
        .bind(rule.code.as_str())
        .bind(&rule.account_ref)
        .bind(basis_kind)
        .bind(amount_won)
        .bind(quantity)
        .bind(i64::from(rule.carry_enabled))
        .bind(rule.carry_won.get() as i64)
        .bind(cycle_kind)
        .bind(weekdays)
        .bind(month_day)
        .bind(i64::from(rule.at_minute.minutes()))
        .bind(order_kind_to_db(rule.order_kind))
        .bind(rule.price_cap_won.map(|w| w.get() as i64))
        .bind(i64::from(rule.enabled))
        .bind(rule.updated_at)
        .bind(&rule.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tx.commit().await?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_rule(&rule.id).await
    }

    pub async fn set_rule_mode(&self, id: &str, mode: RuleMode, account_ref: Option<&str>, now: i64) -> Result<Option<AccumulateRule>, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let Some(existing_mode_raw) = sqlx::query_scalar::<_, String>("SELECT mode FROM accumulate_rules WHERE id = ?").bind(id).fetch_optional(&mut *tx).await? else {
            return Ok(None);
        };
        let existing_mode = mode_from_db(&existing_mode_raw)?;
        if existing_mode == RuleMode::DryRun && mode == RuleMode::Live {
            sqlx::query("UPDATE accumulate_rules SET mode = 'live', account_ref = COALESCE(?, account_ref), total_quantity = 0, total_cost_won = 0, updated_at = ? WHERE id = ?")
                .bind(account_ref)
                .bind(now)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        } else {
            sqlx::query("UPDATE accumulate_rules SET mode = ?, account_ref = COALESCE(?, account_ref), updated_at = ? WHERE id = ?")
                .bind(mode_to_db(mode))
                .bind(account_ref)
                .bind(now)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.get_rule(id).await
    }

    pub async fn apply_scheduled_progress(&self, id: &str, add_quantity: u64, add_cost_won: Won, carry_won: Option<Won>, now: i64) -> Result<Option<AccumulateRule>, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let changed = match carry_won {
            Some(carry) => sqlx::query("UPDATE accumulate_rules SET total_quantity = total_quantity + ?, total_cost_won = total_cost_won + ?, carry_won = ?, updated_at = ? WHERE id = ?")
                .bind(add_quantity as i64)
                .bind(add_cost_won.get() as i64)
                .bind(carry.get() as i64)
                .bind(now)
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected(),
            None => sqlx::query("UPDATE accumulate_rules SET total_quantity = total_quantity + ?, total_cost_won = total_cost_won + ?, updated_at = ? WHERE id = ?")
                .bind(add_quantity as i64)
                .bind(add_cost_won.get() as i64)
                .bind(now)
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected(),
        };
        tx.commit().await?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_rule(id).await
    }

    pub async fn delete_rule(&self, id: &str) -> Result<bool, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let changed = sqlx::query("DELETE FROM accumulate_rules WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
        tx.commit().await?;
        Ok(changed > 0)
    }

    pub async fn record_run(&self, run: &NewRun) -> Result<RecordRunOutcome, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let result = sqlx::query(
            "INSERT INTO accumulate_runs \
             (rule_id, trading_day, trigger, outcome, reason, code, account_ref, quantity, price_won, amount_won, filled_quantity, filled_amount_won, command_id, notified, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&run.rule_id)
        .bind(i64::from(date_yyyymmdd_u32(run.trading_day)))
        .bind(trigger_to_db(run.trigger))
        .bind(outcome_to_db(run.outcome))
        .bind(run.reason.map(reason_to_db))
        .bind(run.code.as_str())
        .bind(&run.account_ref)
        .bind(run.quantity as i64)
        .bind(run.price_won.get() as i64)
        .bind(run.amount_won.get() as i64)
        .bind(run.filled_quantity as i64)
        .bind(run.filled_amount_won.get() as i64)
        .bind(&run.command_id)
        .bind(i64::from(run.notified))
        .bind(run.created_at)
        .bind(run.updated_at)
        .execute(&mut *tx)
        .await;
        let inserted = match result {
            Ok(done) => done.last_insert_rowid(),
            Err(sqlx::Error::Database(db_err)) if run.trigger == RunTrigger::Scheduled && db_err.is_unique_violation() => {
                return Ok(RecordRunOutcome::AlreadyScheduled);
            }
            Err(other) => return Err(other.into()),
        };
        let row = sqlx::query("SELECT * FROM accumulate_runs WHERE id = ?").bind(inserted).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok(RecordRunOutcome::Recorded(run_from_row(&row)?))
    }

    pub async fn get_run(&self, id: i64) -> Result<Option<AccumulateRun>, StoreError> {
        let row = sqlx::query("SELECT * FROM accumulate_runs WHERE id = ?").bind(id).fetch_optional(self.db.read()).await?;
        row.as_ref().map(run_from_row).transpose()
    }

    pub async fn delete_run(&self, id: i64) -> Result<bool, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let changed = sqlx::query("DELETE FROM accumulate_runs WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
        tx.commit().await?;
        Ok(changed > 0)
    }

    pub async fn update_run_outcome(&self, id: i64, update: RunOutcomeUpdate<'_>) -> Result<Option<AccumulateRun>, StoreError> {
        let mut tx = self.db.begin_write().await?;
        let changed = sqlx::query(
            "UPDATE accumulate_runs SET outcome = ?, reason = ?, filled_quantity = ?, filled_amount_won = ?, command_id = COALESCE(?, command_id), notified = CASE WHEN ? = 1 THEN 1 ELSE notified END, updated_at = ? WHERE id = ?",
        )
        .bind(outcome_to_db(update.outcome))
        .bind(update.reason.map(reason_to_db))
        .bind(update.filled_quantity as i64)
        .bind(update.filled_amount_won.get() as i64)
        .bind(update.command_id)
        .bind(i64::from(update.notified))
        .bind(update.now)
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tx.commit().await?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_run(id).await
    }

    pub async fn has_scheduled_run(&self, rule_id: &str, trading_day: KstDate) -> Result<bool, StoreError> {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM accumulate_runs WHERE rule_id = ? AND trading_day = ? AND trigger = 'scheduled')")
            .bind(rule_id)
            .bind(i64::from(date_yyyymmdd_u32(trading_day)))
            .fetch_one(self.db.read())
            .await?;
        Ok(exists)
    }

    pub async fn scheduled_rule_ids_on(&self, trading_day: KstDate) -> Result<Vec<String>, StoreError> {
        let rows: Vec<String> = sqlx::query_scalar("SELECT rule_id FROM accumulate_runs WHERE trading_day = ? AND trigger = 'scheduled'")
            .bind(i64::from(date_yyyymmdd_u32(trading_day)))
            .fetch_all(self.db.read())
            .await?;
        Ok(rows)
    }

    pub async fn pending_runs_on(&self, trading_day: KstDate) -> Result<Vec<AccumulateRun>, StoreError> {
        let rows = sqlx::query("SELECT * FROM accumulate_runs WHERE trading_day = ? AND trigger = 'scheduled' AND outcome = 'pending' ORDER BY id ASC")
            .bind(i64::from(date_yyyymmdd_u32(trading_day)))
            .fetch_all(self.db.read())
            .await?;
        rows.iter().map(run_from_row).collect()
    }

    pub async fn pending_days_before(&self, trading_day: KstDate) -> Result<Vec<KstDate>, StoreError> {
        let rows: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT trading_day FROM accumulate_runs WHERE trading_day < ? AND trigger = 'scheduled' AND outcome = 'pending' ORDER BY trading_day ASC")
            .bind(i64::from(date_yyyymmdd_u32(trading_day)))
            .fetch_all(self.db.read())
            .await?;
        rows.into_iter()
            .map(|raw| u32::try_from(raw).ok().and_then(parse_yyyymmdd_u32).ok_or_else(|| StoreError(format!("올바르지 않은 관측일입니다: {raw}"))))
            .collect()
    }

    pub async fn today_live_spent_won(&self, trading_day: KstDate) -> Result<Won, StoreError> {
        let sum: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(CASE WHEN outcome = 'filled' THEN filled_amount_won ELSE amount_won END), 0) \
             FROM accumulate_runs WHERE trading_day = ? AND trigger = 'scheduled' AND outcome IN ('pending', 'filled')",
        )
        .bind(i64::from(date_yyyymmdd_u32(trading_day)))
        .fetch_one(self.db.read())
        .await?;
        Ok(Won(non_negative(sum, "today_live_spent_won")?))
    }

    pub async fn month_filled_won(&self, year: i32, month: u8) -> Result<Won, StoreError> {
        let start = i64::from(year.cast_unsigned() * 10_000 + u32::from(month) * 100 + 1);
        let end = i64::from(year.cast_unsigned() * 10_000 + u32::from(month) * 100 + 31);
        let sum: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(filled_amount_won), 0) \
             FROM accumulate_runs WHERE trading_day BETWEEN ? AND ? AND trigger = 'scheduled' AND outcome = 'filled'",
        )
        .bind(start)
        .bind(end)
        .fetch_one(self.db.read())
        .await?;
        Ok(Won(non_negative(sum, "month_filled_won")?))
    }

    pub async fn list_runs(&self, filter: &RunFilter) -> Result<Vec<AccumulateRun>, StoreError> {
        let limit = i64::from(if filter.limit == 0 { DEFAULT_RUN_LIMIT } else { filter.limit.min(MAX_RUN_LIMIT) });
        let outcome = filter.outcome.map(outcome_to_db);
        let rows = sqlx::query(
            "SELECT * FROM accumulate_runs \
             WHERE (? IS NULL OR rule_id = ?) \
               AND (? IS NULL OR outcome = ?) \
               AND (? IS NULL OR id < ?) \
             ORDER BY id DESC LIMIT ?",
        )
        .bind(&filter.rule_id)
        .bind(&filter.rule_id)
        .bind(outcome)
        .bind(outcome)
        .bind(filter.before_id)
        .bind(filter.before_id)
        .bind(limit)
        .fetch_all(self.db.read())
        .await?;
        rows.iter().map(run_from_row).collect()
    }

    pub async fn mark_closed_day(&self, trading_day: KstDate, now: i64) -> Result<(), StoreError> {
        let mut tx = self.db.begin_write().await?;
        sqlx::query("INSERT OR IGNORE INTO accumulate_closed_days (trading_day, recorded_at) VALUES (?, ?)")
            .bind(i64::from(date_yyyymmdd_u32(trading_day)))
            .bind(now)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn list_closed_days(&self) -> Result<Vec<KstDate>, StoreError> {
        let rows: Vec<i64> = sqlx::query_scalar("SELECT trading_day FROM accumulate_closed_days ORDER BY trading_day ASC")
            .fetch_all(self.db.read())
            .await?;
        rows.into_iter()
            .map(|raw| u32::try_from(raw).ok().and_then(parse_yyyymmdd_u32).ok_or_else(|| StoreError(format!("올바르지 않은 휴장일입니다: {raw}"))))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use domain::Weekday;

    use super::*;

    async fn test_store() -> (tempfile::TempDir, AccumulateStore) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        (dir, AccumulateStore::new(db))
    }

    fn sample_rule(id: &str) -> AccumulateRule {
        AccumulateRule {
            id: id.into(),
            code: StockCode::parse("069500").unwrap(),
            account_ref: "acc-kiwoom-12".into(),
            mode: RuleMode::DryRun,
            basis: Basis::Amount(Won(100_000)),
            carry_enabled: true,
            carry_won: Won(12_350),
            cycle: Cycle::Weekly(Weekdays::from_weekdays(&[Weekday::Mon, Weekday::Thu]).unwrap()),
            at_minute: AtMinute::from_hm(9, 5).unwrap(),
            order_kind: OrderKind::Market,
            price_cap_won: Some(Won(40_000)),
            enabled: true,
            total_quantity: 10,
            total_cost_won: Won(340_000),
            created_at: 100,
            updated_at: 100,
        }
    }

    fn sample_run(rule_id: &str, day: KstDate, trigger: RunTrigger, outcome: Outcome) -> NewRun {
        NewRun {
            rule_id: rule_id.into(),
            trading_day: day,
            trigger,
            outcome,
            reason: None,
            code: StockCode::parse("069500").unwrap(),
            account_ref: "acc-kiwoom-12".into(),
            quantity: 3,
            price_won: Won(34_000),
            amount_won: Won(102_000),
            filled_quantity: if outcome == Outcome::Filled { 3 } else { 0 },
            filled_amount_won: if outcome == Outcome::Filled { Won(102_000) } else { Won::ZERO },
            command_id: None,
            notified: false,
            created_at: 200,
            updated_at: 200,
        }
    }

    #[tokio::test]
    async fn settings_and_rules_round_trip_and_mode_switch_resets_virtual_totals_only() {
        let (_dir, store) = test_store().await;

        let defaults = store.get_settings().await.unwrap();
        assert_eq!(defaults, AccumulateSettings::default());

        let updated = store.update_settings(true, Won(2_500_000), 500).await.unwrap();
        assert_eq!(updated, AccumulateSettings { paused: true, daily_limit_won: Won(2_500_000), updated_at: 500 });
        assert_eq!(store.get_settings().await.unwrap(), updated);

        let created = store.create_rule(&sample_rule("r1")).await.unwrap();
        assert_eq!(created, sample_rule("r1"));

        let live = store.set_rule_mode("r1", RuleMode::Live, None, 600).await.unwrap().unwrap();
        assert_eq!(live.mode, RuleMode::Live);
        assert_eq!(live.total_quantity, 0);
        assert_eq!(live.total_cost_won, Won::ZERO);
        assert_eq!(live.carry_won, Won(12_350));

        let progressed = store.apply_scheduled_progress("r1", 3, Won(102_000), Some(Won(10_350)), 700).await.unwrap().unwrap();
        assert_eq!((progressed.total_quantity, progressed.total_cost_won, progressed.carry_won), (3, Won(102_000), Won(10_350)));
    }

    #[tokio::test]
    async fn scheduled_unique_index_blocks_duplicate_day_while_manual_runs_remain_unblocked() {
        let (_dir, store) = test_store().await;
        store.create_rule(&sample_rule("r1")).await.unwrap();
        let day = KstDate::new(2026, 11, 30).unwrap();

        let first = store.record_run(&sample_run("r1", day, RunTrigger::Scheduled, Outcome::DryRun)).await.unwrap();
        assert!(matches!(first, RecordRunOutcome::Recorded(_)));

        let second = store.record_run(&sample_run("r1", day, RunTrigger::Scheduled, Outcome::Skipped)).await.unwrap();
        assert_eq!(second, RecordRunOutcome::AlreadyScheduled);
        assert!(store.has_scheduled_run("r1", day).await.unwrap());

        let manual1 = store.record_run(&sample_run("r1", day, RunTrigger::Manual, Outcome::DryRun)).await.unwrap();
        let manual2 = store.record_run(&sample_run("r1", day, RunTrigger::Manual, Outcome::DryRun)).await.unwrap();
        assert!(matches!(manual1, RecordRunOutcome::Recorded(_)));
        assert!(matches!(manual2, RecordRunOutcome::Recorded(_)));

        let all = store.list_runs(&RunFilter::default()).await.unwrap();
        assert_eq!(all.len(), 3);
    }

    #[tokio::test]
    async fn deleting_a_rule_keeps_run_history_and_daily_monthly_totals_track_live_only() {
        let (_dir, store) = test_store().await;
        store.create_rule(&sample_rule("r1")).await.unwrap();
        store.create_rule(&sample_rule("r2")).await.unwrap();
        let day = KstDate::new(2026, 11, 30).unwrap();

        let RecordRunOutcome::Recorded(pending) = store.record_run(&sample_run("r1", day, RunTrigger::Scheduled, Outcome::Pending)).await.unwrap() else {
            panic!("pending 저장 실패");
        };
        store.record_run(&sample_run("r2", day, RunTrigger::Scheduled, Outcome::DryRun)).await.unwrap();
        store.record_run(&sample_run("r1", day, RunTrigger::Manual, Outcome::Filled)).await.unwrap();

        assert_eq!(store.today_live_spent_won(day).await.unwrap(), Won(102_000));
        assert_eq!(store.month_filled_won(2026, 11).await.unwrap(), Won::ZERO);

        store
            .update_run_outcome(
                pending.id,
                RunOutcomeUpdate {
                    outcome: Outcome::Filled,
                    reason: None,
                    filled_quantity: 2,
                    filled_amount_won: Won(68_000),
                    command_id: Some("acc-r1-20261130"),
                    notified: false,
                    now: 300,
                },
            )
            .await
            .unwrap();
        assert_eq!(store.today_live_spent_won(day).await.unwrap(), Won(68_000));
        assert_eq!(store.month_filled_won(2026, 11).await.unwrap(), Won(68_000));

        assert!(store.delete_rule("r1").await.unwrap());
        let kept = store.list_runs(&RunFilter { rule_id: Some("r1".into()), ..RunFilter::default() }).await.unwrap();
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].code.as_str(), "069500");
        assert_eq!(kept[0].account_ref, "acc-kiwoom-12");

        let page1 = store.list_runs(&RunFilter { limit: 2, ..RunFilter::default() }).await.unwrap();
        assert_eq!(page1.len(), 2);
        let page2 = store.list_runs(&RunFilter { before_id: Some(page1[1].id), limit: 2, ..RunFilter::default() }).await.unwrap();
        assert_eq!(page2.len(), 1);
    }

    #[tokio::test]
    async fn sqlite_checks_reject_invalid_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        for bad_sql in [
            "INSERT INTO accumulate_rules (id, code, account_ref, mode, basis, amount_won, quantity, carry_enabled, carry_won, cycle, weekdays, month_day, at_minute, order_kind, price_cap_won, enabled, total_quantity, total_cost_won, created_at, updated_at) VALUES ('b1', '005930', 'a1', 'dry_run', 'amount', 999, 0, 1, 0, 'daily', 0, 0, 545, 'market', NULL, 1, 0, 0, 1, 1)",
            "INSERT INTO accumulate_rules (id, code, account_ref, mode, basis, amount_won, quantity, carry_enabled, carry_won, cycle, weekdays, month_day, at_minute, order_kind, price_cap_won, enabled, total_quantity, total_cost_won, created_at, updated_at) VALUES ('b2', '005930', 'a1', 'dry_run', 'amount', 10000, 0, 1, 0, 'daily', 0, 0, 544, 'market', NULL, 1, 0, 0, 1, 1)",
            "INSERT INTO accumulate_rules (id, code, account_ref, mode, basis, amount_won, quantity, carry_enabled, carry_won, cycle, weekdays, month_day, at_minute, order_kind, price_cap_won, enabled, total_quantity, total_cost_won, created_at, updated_at) VALUES ('b3', '005930', 'a1', 'dry_run', 'amount', 10000, 0, 1, 0, 'weekly', 0, 0, 545, 'market', NULL, 1, 0, 0, 1, 1)",
            "INSERT INTO accumulate_rules (id, code, account_ref, mode, basis, amount_won, quantity, carry_enabled, carry_won, cycle, weekdays, month_day, at_minute, order_kind, price_cap_won, enabled, total_quantity, total_cost_won, created_at, updated_at) VALUES ('b4', '005930', 'a1', 'dry_run', 'amount', 10000, 0, 1, 0, 'monthly', 0, 29, 545, 'market', NULL, 1, 0, 0, 1, 1)",
        ] {
            let mut tx = db.begin_write().await.unwrap();
            assert!(sqlx::query(bad_sql).execute(&mut *tx).await.is_err(), "{bad_sql}");
        }
    }

    #[tokio::test]
    async fn closed_days_round_trip_and_deduplicate() {
        let (_dir, store) = test_store().await;
        let d1 = KstDate::new(2026, 11, 30).unwrap();
        let d2 = KstDate::new(2026, 12, 25).unwrap();
        store.mark_closed_day(d2, 100).await.unwrap();
        store.mark_closed_day(d1, 200).await.unwrap();
        store.mark_closed_day(d1, 300).await.unwrap();
        assert_eq!(store.list_closed_days().await.unwrap(), vec![d1, d2]);
    }
}
