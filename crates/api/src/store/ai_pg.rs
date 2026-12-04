use super::PgStore;
use super::ai::{
    AI_BUDGET_RETENTION_MONTHS, AI_EVENT_RETENTION_MS, AI_OPS_TOP, AI_RESERVATION_TTL_MS, AiAdmission, AiBudget, AiDay, AiLimitOverride, AiOpsDay, AiOpsSummary, AiOpsTop,
    AiQuotaKey, AiRefusal, AiReserveRequest, AiSpend, AiSpent, AiTier, AiUsage, DayCounters, day_refusal, effective_limits, first_row_refusal, month_refusal, short_hex,
};
use contract::ticket::AccountId;
use sqlx::{PgConnection, Row};
use std::collections::BTreeMap;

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

async fn month_spent(connection: &mut PgConnection, key: &AiQuotaKey, day: AiDay) -> Result<AiSpent, sqlx::Error> {
    let sql = format!(
        "SELECT COALESCE(SUM(calls), 0)::bigint AS calls, COALESCE(SUM{TOKENS}, 0)::bigint AS tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost FROM ai_usage_days WHERE quota_key = $1 AND day BETWEEN ({EPOCH} + $2::int) AND ({EPOCH} + $3::int)"
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day.month_start().0).bind(day.0).fetch_one(&mut *connection).await?;
    Ok(AiSpent { calls: row.get("calls"), tokens: row.get("tokens"), cost_micros: row.get("cost") })
}

async fn day_counters(connection: &mut PgConnection, key: &AiQuotaKey, day: AiDay) -> Result<Option<DayCounters>, sqlx::Error> {
    let sql = format!("SELECT calls::bigint AS calls, {TOKENS}::bigint AS tokens, held_calls::bigint AS held_calls, last_reserved_at_ms FROM ai_usage_days WHERE quota_key = $1 AND day = ({EPOCH} + $2::int)");
    let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day.0).fetch_optional(&mut *connection).await?;
    Ok(row.map(|row| DayCounters { calls: row.get("calls"), tokens: row.get("tokens"), held_calls: row.get("held_calls"), last_reserved_at_ms: row.get("last_reserved_at_ms") }))
}

async fn settle_in(connection: &mut PgConnection, reservation: i64, spend: &AiSpend, now_ms: i64) -> Result<bool, sqlx::Error> {
    let held = sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_reservations WHERE id = $1 RETURNING quota_key, (day - {EPOCH})::int AS day, held_tokens, held_micros")))
        .bind(reservation)
        .fetch_optional(&mut *connection)
        .await?;
    let Some(held) = held else { return Ok(false) };
    let key: Vec<u8> = held.get("quota_key");
    let day: i32 = held.get("day");
    let held_tokens: i64 = held.get("held_tokens");
    let held_micros: i64 = held.get("held_micros");
    let (input, cache_read, cache_write, output, cost) = spend.amounts(held_tokens, held_micros);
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
    .bind(spend.attempt_column())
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
        let day = AiDay::of(now_ms);
        let mut connection = self.pool.acquire().await?;
        let month = month_spent(&mut connection, &key, day).await?;
        let sql = format!("SELECT calls::bigint AS calls, {TOKENS}::bigint AS tokens, cost_micros FROM ai_usage_days WHERE quota_key = $1 AND day = ({EPOCH} + $2::int)");
        let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(key.as_bytes().as_slice()).bind(day.0).fetch_optional(&mut *connection).await?;
        let today = row.map_or_else(AiSpent::default, |row| AiSpent { calls: row.get("calls"), tokens: row.get("tokens"), cost_micros: row.get("cost_micros") });
        Ok(AiUsage { day: today, month })
    }

    pub async fn ai_reserve(&self, request: AiReserveRequest) -> Result<AiAdmission, sqlx::Error> {
        let AiReserveRequest { key, now_ms, hold, defaults, budget_micros } = request;
        let day = AiDay::of(now_ms);
        let mut transaction = self.pool.begin().await?;
        let Some(limits) = effective_limits(defaults, limit_override(&mut transaction, &key).await?) else {
            return Ok(AiAdmission::Refused(AiRefusal::Blocked));
        };
        if let Some(refusal) = first_row_refusal(&limits, hold, budget_micros, now_ms) {
            return Ok(AiAdmission::Refused(refusal));
        }
        let upsert = format!(
            "INSERT INTO ai_usage_days AS u (quota_key, day, held_calls, held_tokens, held_micros, last_reserved_at_ms) VALUES ($1, {EPOCH} + $2::int, 1, $3::bigint, $4::bigint, $5::bigint) ON CONFLICT (quota_key, day) DO UPDATE SET held_calls = u.held_calls + 1, held_tokens = u.held_tokens + EXCLUDED.held_tokens, held_micros = u.held_micros + EXCLUDED.held_micros, last_reserved_at_ms = EXCLUDED.last_reserved_at_ms WHERE u.held_calls = 0 AND u.last_reserved_at_ms <= $5::bigint - $6::bigint AND u.calls + 1 <= $7::bigint AND u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens < $8::bigint RETURNING u.calls::bigint AS calls, (u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens)::bigint AS tokens, u.cost_micros AS cost"
        );
        let today = sqlx::query(sqlx::AssertSqlSafe(upsert))
            .bind(key.as_bytes().as_slice())
            .bind(day.0)
            .bind(hold.tokens)
            .bind(hold.micros)
            .bind(now_ms)
            .bind(limits.min_interval_ms)
            .bind(limits.day_calls)
            .bind(limits.day_tokens)
            .fetch_optional(&mut *transaction)
            .await?;
        let Some(today) = today else {
            let refusal = match day_counters(&mut transaction, &key, day).await? {
                Some(row) => day_refusal(&row, &limits, now_ms),
                None => None,
            };
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(refusal.unwrap_or(AiRefusal::InFlight)));
        };
        let today = AiSpent { calls: today.get("calls"), tokens: today.get("tokens"), cost_micros: today.get("cost") };
        let month = month_spent(&mut transaction, &key, day).await?;
        if let Some(refusal) = month_refusal(month.calls, month.tokens, &limits) {
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(refusal));
        }
        let budget = sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO ai_budget_days AS b (day, held_micros) VALUES ({EPOCH} + $1::int, $2::bigint) ON CONFLICT (day) DO UPDATE SET held_micros = b.held_micros + EXCLUDED.held_micros WHERE b.cost_micros + b.held_micros + EXCLUDED.held_micros <= $3::bigint RETURNING b.held_micros"
        )))
        .bind(day.0)
        .bind(hold.micros)
        .bind(budget_micros)
        .fetch_optional(&mut *transaction)
        .await?;
        if budget.is_none() {
            transaction.rollback().await?;
            return Ok(AiAdmission::Refused(AiRefusal::Budget));
        }
        let reservation: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "INSERT INTO ai_reservations (quota_key, day, held_tokens, held_micros, created_at_ms, expires_at_ms) VALUES ($1, {EPOCH} + $2::int, $3::bigint, $4::bigint, $5::bigint, $5::bigint + {AI_RESERVATION_TTL_MS}) RETURNING id"
        )))
        .bind(key.as_bytes().as_slice())
        .bind(day.0)
        .bind(hold.tokens)
        .bind(hold.micros)
        .bind(now_ms)
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(AiAdmission::Held { reservation, usage: AiUsage { day: today, month } })
    }

    pub async fn ai_settle(&self, reservation: i64, spend: AiSpend, now_ms: i64) -> Result<bool, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        let settled = settle_in(&mut transaction, reservation, &spend, now_ms).await?;
        transaction.commit().await?;
        Ok(settled)
    }

    pub async fn ai_budget(&self, now_ms: i64) -> Result<AiBudget, sqlx::Error> {
        let row = sqlx::query(sqlx::AssertSqlSafe(format!("SELECT cost_micros, held_micros, calls::bigint AS calls FROM ai_budget_days WHERE day = {EPOCH} + $1::int")))
            .bind(AiDay::of(now_ms).0)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.map_or_else(AiBudget::default, |row| AiBudget { cost_micros: row.get("cost_micros"), held_micros: row.get("held_micros"), calls: row.get("calls") }))
    }

    pub async fn ai_claim_budget_alert(&self, now_ms: i64, alert_percent: i64, budget_micros: i64) -> Result<bool, sqlx::Error> {
        let claimed = sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE ai_budget_days SET alerted_at_ms = $2 WHERE day = {EPOCH} + $1::int AND alerted_at_ms IS NULL AND (cost_micros + held_micros) * 100 >= $3::bigint * $4::bigint"
        )))
        .bind(AiDay::of(now_ms).0)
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
                if self.ai_settle(*id, AiSpend::expired(), now_ms).await? {
                    settled_total += 1;
                }
            }
            if i64::try_from(ids.len()).unwrap_or(i64::MAX) < EXPIRY_BATCH {
                break;
            }
        }
        let day = AiDay::of(now_ms);
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_usage_days WHERE day < {EPOCH} + $1::int"))).bind(day.months_back(1).0).execute(&self.pool).await?;
        sqlx::query("DELETE FROM ai_events WHERE at_ms < $1").bind(now_ms - AI_EVENT_RETENTION_MS).execute(&self.pool).await?;
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM ai_budget_days WHERE day < {EPOCH} + $1::int"))).bind(day.months_back(AI_BUDGET_RETENTION_MONTHS).0).execute(&self.pool).await?;
        Ok(settled_total)
    }

    pub async fn ai_ops_summary(&self, days: u32, now_ms: i64) -> Result<AiOpsSummary, sqlx::Error> {
        let first = AiDay::of(now_ms).0 - i32::try_from(days.saturating_sub(1)).unwrap_or(0);
        let day_rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT (day - {EPOCH})::int AS day, COUNT(*)::bigint AS calls, SUM(input_tokens)::bigint AS input, SUM(cache_read_tokens)::bigint AS cache_read, SUM(cache_write_tokens)::bigint AS cache_write, SUM(output_tokens)::bigint AS output, SUM(cost_micros)::bigint AS cost FROM ai_events WHERE day >= {EPOCH} + $1::int GROUP BY day ORDER BY day"
        )))
        .bind(first)
        .fetch_all(&self.pool)
        .await?;
        let days = day_rows
            .iter()
            .map(|row| AiOpsDay {
                day: AiDay(row.get("day")),
                calls: row.get("calls"),
                input_tokens: row.get("input"),
                cache_read_tokens: row.get("cache_read"),
                cache_write_tokens: row.get("cache_write"),
                output_tokens: row.get("output"),
                cost_micros: row.get("cost"),
            })
            .collect();
        let top_rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT quota_key, COUNT(*)::bigint AS calls, SUM(cost_micros)::bigint AS cost FROM ai_events WHERE day >= {EPOCH} + $1::int GROUP BY quota_key ORDER BY cost DESC, quota_key LIMIT {AI_OPS_TOP}"
        )))
        .bind(first)
        .fetch_all(&self.pool)
        .await?;
        let keys: Vec<Vec<u8>> = top_rows.iter().map(|row| row.get("quota_key")).collect();
        let outcome_rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT quota_key, outcome, COUNT(*)::bigint AS n FROM ai_events WHERE day >= {EPOCH} + $1::int AND quota_key = ANY($2) GROUP BY quota_key, outcome"
        )))
        .bind(first)
        .bind(&keys)
        .fetch_all(&self.pool)
        .await?;
        let top = top_rows
            .iter()
            .map(|row| {
                let key: Vec<u8> = row.get("quota_key");
                let outcomes = outcome_rows
                    .iter()
                    .filter(|outcome| outcome.get::<Vec<u8>, _>("quota_key") == key)
                    .map(|outcome| (outcome.get::<String, _>("outcome"), outcome.get::<i64, _>("n")))
                    .collect::<BTreeMap<_, _>>();
                AiOpsTop { quota_key: short_hex(&key), calls: row.get("calls"), cost_micros: row.get("cost"), outcomes }
            })
            .collect();
        let status_rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT upstream_status::int AS status, COUNT(*)::bigint AS n FROM ai_events WHERE day >= {EPOCH} + $1::int AND upstream_status IS NOT NULL GROUP BY upstream_status"
        )))
        .bind(first)
        .fetch_all(&self.pool)
        .await?;
        let upstream_statuses = status_rows.iter().filter_map(|row| Some((u16::try_from(row.get::<i32, _>("status")).ok()?, row.get::<i64, _>("n")))).collect();
        let latency = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY latency_ms)::bigint AS p50, percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms)::bigint AS p95 FROM ai_events WHERE day >= {EPOCH} + $1::int AND latency_ms > 0"
        )))
        .bind(first)
        .fetch_one(&self.pool)
        .await?;
        Ok(AiOpsSummary { days, top, upstream_statuses, latency_p50_ms: latency.get("p50"), latency_p95_ms: latency.get("p95") })
    }
}
