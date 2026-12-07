use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::ai::{AiLimitOverride, AiTier, day_number, day_of};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::ticket::AccountId;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

const LIMITS_BODY_LIMIT: usize = 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LimitsChange {
    account: String,
    tier: String,
    day_calls: Option<u32>,
    month_calls: Option<u32>,
    day_tokens: Option<u32>,
    month_tokens: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BudgetView {
    day: i32,
    cost_micros: i64,
    held_micros: i64,
    calls: i64,
    alerted: bool,
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/internal/v1/ai/limits", post(change))
        .route("/internal/v1/ai/budget", get(budget))
        .layer(DefaultBodyLimit::max(LIMITS_BODY_LIMIT))
}

async fn budget(State(state): Shared, headers: HeaderMap) -> Result<Json<BudgetView>, ApiError> {
    crate::admission::require_operator(&state, &headers)?;
    let now_ms = state.clock.now_ms();
    let row = state.store.ai_budget(now_ms).await?;
    Ok(Json(BudgetView { day: day_number(day_of(now_ms)), cost_micros: row.cost_micros, held_micros: row.held_micros, calls: row.calls, alerted: row.alerted }))
}

async fn change(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    crate::admission::require_operator(&state, &headers)?;
    let change: LimitsChange = parse_body(&body)?;
    let account = AccountId::from_base64url(&change.account).map_err(|_| ApiError::invalid_request("계정 ID 형식이 맞지 않습니다"))?;
    let tier = AiTier::parse(&change.tier).ok_or_else(|| ApiError::invalid_request("tier는 free, plus, blocked 중 하나입니다"))?;
    let key = state.store.ai_quota_key_of(account).await?.ok_or_else(ApiError::account_not_found)?;
    let limits = AiLimitOverride {
        tier,
        day_calls: change.day_calls.map(i64::from),
        month_calls: change.month_calls.map(i64::from),
        day_tokens: change.day_tokens.map(i64::from),
        month_tokens: change.month_tokens.map(i64::from),
    };
    state.store.ai_set_limits(key, limits, state.clock.now_ms()).await?;
    tracing::info!(account = %change.account, tier = tier.as_str(), "AI 보조 한도 변경");
    Ok(StatusCode::NO_CONTENT)
}
