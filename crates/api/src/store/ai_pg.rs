use super::PgStore;
use super::ai::{
    AI_BUDGET_RETENTION_MONTHS, AI_EVENT_RETENTION_MS, AI_RESERVATION_TTL_MS, AiAdmission, AiBudget, AiLimitOverride, AiQuotaKey, AiReserveRequest, AiSpent, AiTier, AiUsage, DayCounters, admission_refusal,
    amounts, attempt_column, budget_refusal, day_number, day_of, effective_limits, expired_spend, first_row_refusal, months_back, quota_refusal, signed,
};
use contract::ticket::AccountId;
use domain::KstDate;
use server::script_assist::ledger::{Refusal, Spend};
use sqlx::{PgConnection, Row};

const EPOCH: &str = "DATE '1970-01-01'";
const TOKENS: &str = "(input_tokens + cache_read_tokens + cache_write_tokens + output_tokens)";
const EXPIRY_BATCH: i64 = 200;

fn quota_key(bytes: Vec<u8>) -> Option<AiQuotaKey> {
    bytes.try_into().ok().map(AiQuotaKey::from_bytes)
}

async fn limit_override(connection: &mut PgConnection, key: &AiQuotaKey) -> Result<Option<AiLimitOverride>, sqlx::Error> {
    let row = sqlx::query("SELECT tier, day_calls::bigint AS day_calls, month_calls::bigint AS month_calls, day_tokens, month_tokens FROM ai_limits WHERE quota_key = $1")
        .bind(key.as_bytes().as_slice())
        .fetch_optional(&mut *connection)
        .await?;
    Ok(row.map(|row| AiLimitOverride {
        tier: AiTier::parse(row.get::<&str, _>("tier")).unwrap_or(AiTier::Blocked),
        day_calls: row.get("day_calls"),
        month_calls: row.get("month_calls"),
        day_tokens: row.get("day_tokens"),
        month_tokens: row.get("month_tokens"),
    }))
}

async fn month_spent(connection: &mut PgConnection, key: &AiQuotaKey, day: KstDate) -> Result<AiSpent, sqlx::Error> {
    let sql = format!(
        "SELECT COALESCE(SUM(calls), 0)::bigint AS calls, COALESCE(SUM{TOKENS}, 0)::bigint AS tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost FROM ai_usage_days WHERE quota_key = $1 AND day BETWEEN ({EPOCH} + $2::int) AND ({EPOCH} + $3::int)"
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day_number(day.first_of_month())).bind(day_number(day)).fetch_one(&mut *connection).await?;
    Ok(AiSpent { calls: row.get("calls"), tokens: row.get("tokens"), cost_micros: row.get("cost") })
}

async fn day_counters(connection: &mut PgConnection, key: &AiQuotaKey, day: KstDate) -> Result<Option<DayCounters>, sqlx::Error> {
    let sql = format!("SELECT calls::bigint AS calls, {TOKENS}::bigint AS tokens, held_calls::bigint AS held_calls, last_reserved_at_ms FROM ai_usage_days WHERE quota_key = $1 AND day = ({EPOCH} + $2::int)");
    let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day_number(day)).fetch_optional(&mut *connection).await?;
    Ok(row.map(|row| DayCounters { calls: row.get("calls"), tokens: row.get("tokens"), held_calls: row.get("held_calls"), last_reserved_at_ms: row.get("last_reserved_at_ms") }))
}

async fn settle_in(connection: &mut PgConnection, reservation: i64, spend: &Spend, now_ms: i64) -> Result<bool, sqlx::Error> {
    let held = sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_reservations WHERE id = $1 RETURNING quota_key, (day - {EPOCH})::int AS day, held_tokens, held_micros")))
        .bind(reservation)
        .fetch_optional(&mut *connection)
        .await?;
    let Some(held) = held else { return Ok(false) };
    let key: Vec<u8> = held.get("quota_key");
    let day: i32 = held.get("day");
    let held_tokens: i64 = held.get("held_tokens");
    let held_micros: i64 = held.get("held_micros");
    let spent = amounts(spend, held_tokens, held_micros);
    let (input, cache_read, cache_write, output, cost) = (spent.input, spent.cache_read, spent.cache_write, spent.output, spent.cost_micros);
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE ai_usage_days SET held_calls = held_calls - 1, held_tokens = held_tokens - $3::bigint, held_micros = held_micros - $4::bigint, calls = calls + 1, input_tokens = input_tokens + $5::bigint, cache_read_tokens = cache_read_tokens + $6::bigint, cache_write_tokens = cache_write_tokens + $7::bigint, output_tokens = output_tokens + $8::bigint, cost_micros = cost_micros + $9::bigint WHERE quota_key = $1 AND day = ({EPOCH} + $2::int)"
    )))
    .bind(&key)
    .bind(day)
    .bind(held_tokens)
    .bind(held_micros)
    .bind(input)
    .bind(cache_read)
    .bind(cache_write)
    .bind(output)
    .bind(cost)
    .execute(&mut *connection)
    .await?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE ai_budget_days SET held_micros = held_micros - $2::bigint, cost_micros = cost_micros + $3::bigint, calls = calls + 1, input_tokens = input_tokens + $4::bigint, output_tokens = output_tokens + $5::bigint WHERE day = ({EPOCH} + $1::int)"
    )))
    .bind(day)
    .bind(held_micros)
    .bind(cost)
    .bind(input + cache_read + cache_write)
    .bind(output)
    .execute(&mut *connection)
    .await?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO ai_events (at_ms, day, quota_key, model, attempt, outcome, upstream_status, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_micros, latency_ms) VALUES ($1, {EPOCH} + $2::int, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)"
    )))
    .bind(now_ms)
    .bind(day)
    .bind(&key)
    .bind(&spend.model)
    .bind(attempt_column(spend))
    .bind(spend.outcome.as_str())
    .bind(spend.upstream_status.map(|status| status as i16))
    .bind(input)
    .bind(cache_read)
    .bind(cache_write)
    .bind(output)
    .bind(cost)
    .bind(i32::try_from(spend.latency_ms).unwrap_or(i32::MAX))
    .execute(&mut *connection)
    .await?;
    Ok(true)
}

impl PgStore {
    pub async fn ai_quota_key_of(&self, account: AccountId) -> Result<Option<AiQuotaKey>, sqlx::Error> {
        let bytes: Option<Vec<u8>> = sqlx::query_scalar("SELECT ai_quota_key FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        Ok(bytes.and_then(quota_key))
    }

    pub async fn ai_set_limits(&self, key: AiQuotaKey, limits: AiLimitOverride, now_ms: i64) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO ai_limits (quota_key, tier, day_calls, month_calls, day_tokens, month_tokens, updated_at_ms) VALUES ($1, $2, $3::int, $4::int, $5, $6, $7) ON CONFLICT (quota_key) DO UPDATE SET tier = EXCLUDED.tier, day_calls = EXCLUDED.day_calls, month_calls = EXCLUDED.month_calls, day_tokens = EXCLUDED.day_tokens, month_tokens = EXCLUDED.month_tokens, updated_at_ms = EXCLUDED.updated_at_ms",
        )
        .bind(key.as_bytes().as_slice())
        .bind(limits.tier.as_str())
        .bind(limits.day_calls)
        .bind(limits.month_calls)
        .bind(limits.day_tokens)
        .bind(limits.month_tokens)
        .bind(now_ms)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn ai_usage(&self, key: AiQuotaKey, now_ms: i64) -> Result<AiUsage, sqlx::Error> {
        let day = day_of(now_ms);
        let mut snapshot = self.read_snapshot().await?;
        let month = month_spent(&mut snapshot, &key, day).await?;
        let sql = format!("SELECT calls::bigint AS calls, {TOKENS}::bigint AS tokens, cost_micros FROM ai_usage_days WHERE quota_key = $1 AND day = ({EPOCH} + $2::int)");
        let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day_number(day)).fetch_optional(&mut *snapshot).await?;
        let limits = limit_override(&mut snapshot, &key).await?;
        snapshot.commit().await?;
        let today = row.map_or_else(AiSpent::default, |row| AiSpent { calls: row.get("calls"), tokens: row.get("tokens"), cost_micros: row.get("cost_micros") });
        Ok(AiUsage { day: today, month, limits })
    }

    pub async fn ai_reserve(&self, request: AiReserveRequest) -> Result<AiAdmission, sqlx::Error> {
        let AiReserveRequest { key, now_ms, hold, defaults, budget_micros } = request;
        let (held_tokens, held_micros) = (signed(hold.tokens), signed(hold.micros));
        let day = day_of(now_ms);
        let mut transaction = self.pool.begin().await?;
        let override_row = limit_override(&mut transaction, &key).await?;
        let Some(limits) = effective_limits(defaults, override_row) else {
            return Ok(AiAdmission::Refused(Refusal::Blocked));
        };
        if let Some(refusal) = first_row_refusal(&limits, hold, budget_micros, now_ms) {
            return Ok(AiAdmission::Refused(refusal));
        }
        let upsert = format!(
            "INSERT INTO ai_usage_days AS u (quota_key, day, held_calls, held_tokens, held_micros, last_reserved_at_ms) VALUES ($1, {EPOCH} + $2::int, 1, $3::bigint, $4::bigint, $5::bigint) ON CONFLICT (quota_key, day) DO UPDATE SET held_calls = u.held_calls + 1, held_tokens = u.held_tokens + EXCLUDED.held_tokens, held_micros = u.held_micros + EXCLUDED.held_micros, last_reserved_at_ms = EXCLUDED.last_reserved_at_ms WHERE u.held_calls = 0 AND u.last_reserved_at_ms <= $5::bigint - $6::bigint AND u.calls + 1 <= $7::bigint AND u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens < $8::bigint RETURNING u.calls::bigint AS calls, (u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens)::bigint AS tokens, u.cost_micros AS cost"
        );
        let today = sqlx::query(sqlx::AssertSqlSafe(upsert))
            .bind(key.as_bytes().as_slice())
            .bind(day_number(day))
            .bind(held_tokens)
            .bind(held_micros)
            .bind(now_ms)
            .bind(limits.min_interval_ms)
            .bind(limits.day_calls)
            .bind(limits.day_tokens)
            .fetch_optional(&mut *transaction)
            .await?;
        let Some(today) = today else {
            let month = month_spent(&mut transaction, &key, day).await?;
            let refusal = match day_counters(&mut transaction, &key, day).await? {
                Some(row) => admission_refusal(&row, month, &limits, now_ms),
                None => None,
            };
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(refusal.unwrap_or(Refusal::InFlight)));
        };
        let today = AiSpent { calls: today.get("calls"), tokens: today.get("tokens"), cost_micros: today.get("cost") };
        let month = month_spent(&mut transaction, &key, day).await?;
        if let Some(refusal) = quota_refusal(today, month, &limits, now_ms) {
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(refusal));
        }
        let budget = sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO ai_budget_days AS b (day, held_micros) VALUES ({EPOCH} + $1::int, $2::bigint) ON CONFLICT (day) DO UPDATE SET held_micros = b.held_micros + EXCLUDED.held_micros WHERE b.cost_micros + b.held_micros + EXCLUDED.held_micros <= $3::bigint RETURNING b.held_micros"
        )))
        .bind(day_number(day))
        .bind(held_micros)
        .bind(budget_micros)
        .fetch_optional(&mut *transaction)
        .await?;
        if budget.is_none() {
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(budget_refusal(now_ms)));
        }
        let reservation: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "INSERT INTO ai_reservations (quota_key, day, held_tokens, held_micros, created_at_ms, expires_at_ms) VALUES ($1, {EPOCH} + $2::int, $3::bigint, $4::bigint, $5::bigint, $5::bigint + {AI_RESERVATION_TTL_MS}) RETURNING id"
        )))
        .bind(key.as_bytes().as_slice())
        .bind(day_number(day))
        .bind(held_tokens)
        .bind(held_micros)
        .bind(now_ms)
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(AiAdmission::Held { reservation, usage: AiUsage { day: today, month, limits: override_row } })
    }

    pub async fn ai_settle(&self, reservation: i64, spend: Spend, now_ms: i64) -> Result<bool, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        let settled = settle_in(&mut transaction, reservation, &spend, now_ms).await?;
        transaction.commit().await?;
        Ok(settled)
    }

    pub async fn ai_budget(&self, now_ms: i64) -> Result<AiBudget, sqlx::Error> {
        let row = sqlx::query(sqlx::AssertSqlSafe(format!("SELECT cost_micros, held_micros, calls::bigint AS calls, alerted_at_ms IS NOT NULL AS alerted FROM ai_budget_days WHERE day = {EPOCH} + $1::int")))
            .bind(day_number(day_of(now_ms)))
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.map_or_else(AiBudget::default, |row| AiBudget { cost_micros: row.get("cost_micros"), held_micros: row.get("held_micros"), calls: row.get("calls"), alerted: row.get("alerted") }))
    }

    pub async fn ai_budget_month(&self, now_ms: i64) -> Result<contract::ops::OpsAssistUsage, sqlx::Error> {
        let day = day_of(now_ms);
        let row = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT COALESCE(SUM(calls), 0)::bigint AS calls, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros, COALESCE(SUM(held_micros), 0)::bigint AS held_micros FROM ai_budget_days WHERE day BETWEEN {EPOCH} + $1::int AND {EPOCH} + $2::int"
        )))
        .bind(day_number(day.first_of_month()))
        .bind(day_number(day))
        .fetch_one(&self.pool)
        .await?;
        Ok(contract::ops::OpsAssistUsage { calls: row.get("calls"), cost_micros: row.get("cost_micros"), held_micros: row.get("held_micros") })
    }

    pub async fn ai_claim_budget_alert(&self, now_ms: i64, alert_percent: i64, budget_micros: i64) -> Result<bool, sqlx::Error> {
        let claimed = sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE ai_budget_days SET alerted_at_ms = $2 WHERE day = {EPOCH} + $1::int AND alerted_at_ms IS NULL AND (cost_micros + held_micros) * 100 >= $3::bigint * $4::bigint"
        )))
        .bind(day_number(day_of(now_ms)))
        .bind(now_ms)
        .bind(alert_percent)
        .bind(budget_micros)
        .execute(&self.pool)
        .await?;
        Ok(claimed.rows_affected() == 1)
    }

    pub async fn ai_expire(&self, now_ms: i64) -> Result<u64, sqlx::Error> {
        let mut settled_total = 0;
        loop {
            let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM ai_reservations WHERE expires_at_ms < $1 ORDER BY id LIMIT $2").bind(now_ms).bind(EXPIRY_BATCH).fetch_all(&self.pool).await?;
            if ids.is_empty() {
                break;
            }
            for id in &ids {
                if self.ai_settle(*id, expired_spend(), now_ms).await? {
                    settled_total += 1;
                }
            }
            if i64::try_from(ids.len()).unwrap_or(i64::MAX) < EXPIRY_BATCH {
                break;
            }
        }
        let day = day_of(now_ms);
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_usage_days WHERE day < {EPOCH} + $1::int"))).bind(day_number(months_back(day, 1))).execute(&self.pool).await?;
        sqlx::query("DELETE FROM ai_events WHERE at_ms < $1").bind(now_ms - AI_EVENT_RETENTION_MS).execute(&self.pool).await?;
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_budget_days WHERE day < {EPOCH} + $1::int"))).bind(day_number(months_back(day, AI_BUDGET_RETENTION_MONTHS))).execute(&self.pool).await?;
        Ok(settled_total)
    }
}
