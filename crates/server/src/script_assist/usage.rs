use domain::{KstDate, KstTime, TimeOfDay};
use serde::Serialize;
use sqlx::Row;
use ts_rs::TS;

use super::ledger::QuotaScope;
use super::pricing::TokenUse;
use crate::db::AppDb;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AssistLimits {
    pub day_calls: u32,
    pub month_calls: u32,
    pub day_tokens: u32,
    pub month_tokens: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AssistSpent {
    pub day_calls: u32,
    pub month_calls: u32,
    pub day_tokens: u32,
    pub month_tokens: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AssistUsage {
    pub spent: AssistSpent,
    pub limits: AssistLimits,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub scope: QuotaScope,
    pub until: KstTime,
}

fn yyyymmdd(day: KstDate) -> i64 {
    i64::from(day.year()) * 10_000 + i64::from(day.month()) * 100 + i64::from(day.day())
}

fn clamp(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
}

pub async fn spent(db: &AppDb, user: &str, today: KstDate) -> Result<AssistSpent, sqlx::Error> {
    let row = sqlx::query(
        "SELECT COALESCE(SUM(CASE WHEN day = ?3 THEN calls END), 0) AS day_calls,
                COALESCE(SUM(calls), 0) AS month_calls,
                COALESCE(SUM(CASE WHEN day = ?3 THEN input_tokens + cache_read_tokens + cache_write_tokens + output_tokens END), 0) AS day_tokens,
                COALESCE(SUM(input_tokens + cache_read_tokens + cache_write_tokens + output_tokens), 0) AS month_tokens
         FROM llm_usage WHERE user_id = ?1 AND day BETWEEN ?2 AND ?3",
    )
    .bind(user)
    .bind(yyyymmdd(today.first_of_month()))
    .bind(yyyymmdd(today))
    .fetch_one(db.read())
    .await?;
    Ok(AssistSpent {
        day_calls: clamp(row.try_get("day_calls")?),
        month_calls: clamp(row.try_get("month_calls")?),
        day_tokens: clamp(row.try_get("day_tokens")?),
        month_tokens: clamp(row.try_get("month_tokens")?),
    })
}

pub async fn limits_for(db: &AppDb, user: &str, defaults: AssistLimits) -> Result<AssistLimits, sqlx::Error> {
    let row = sqlx::query("SELECT day_calls, month_calls, day_tokens, month_tokens FROM llm_limits WHERE user_id = ?").bind(user).fetch_optional(db.read()).await?;
    let Some(row) = row else { return Ok(defaults) };
    let pick = |name: &str, fallback: u32| -> Result<u32, sqlx::Error> { Ok(row.try_get::<Option<i64>, _>(name)?.map_or(fallback, clamp)) };
    Ok(AssistLimits {
        day_calls: pick("day_calls", defaults.day_calls)?,
        month_calls: pick("month_calls", defaults.month_calls)?,
        day_tokens: pick("day_tokens", defaults.day_tokens)?,
        month_tokens: pick("month_tokens", defaults.month_tokens)?,
    })
}

pub async fn record(db: &AppDb, user: &str, today: KstDate, tokens: TokenUse, cost_micros: u64) -> Result<(), sqlx::Error> {
    let stored = |value: u64| i64::try_from(value).unwrap_or(i64::MAX);
    let mut tx = db.begin_write().await?;
    sqlx::query(
        "INSERT INTO llm_usage (user_id, day, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, day) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
           cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens, cost_micros = cost_micros + excluded.cost_micros",
    )
    .bind(user)
    .bind(yyyymmdd(today))
    .bind(stored(tokens.input))
    .bind(stored(tokens.output))
    .bind(stored(tokens.cache_read))
    .bind(stored(tokens.cache_write))
    .bind(stored(cost_micros))
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

pub fn blocked(spent: AssistSpent, limits: AssistLimits, now: KstTime) -> Option<Blocked> {
    let midnight = TimeOfDay::hms(0, 0, 0).unwrap_or_else(|| now.kst_time_of_day());
    let tomorrow = KstTime::from_kst_civil(now.kst_date().add_days(1), midnight);
    let next_month = KstTime::from_kst_civil(now.kst_date().first_of_next_month(), midnight);
    if spent.month_calls >= limits.month_calls {
        return Some(Blocked { scope: QuotaScope::MonthCalls, until: next_month });
    }
    if spent.month_tokens >= limits.month_tokens {
        return Some(Blocked { scope: QuotaScope::MonthTokens, until: next_month });
    }
    if spent.day_calls >= limits.day_calls {
        return Some(Blocked { scope: QuotaScope::DayCalls, until: tomorrow });
    }
    if spent.day_tokens >= limits.day_tokens {
        return Some(Blocked { scope: QuotaScope::DayTokens, until: tomorrow });
    }
    None
}
