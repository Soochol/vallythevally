use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::handler::Handler;
use axum::http::header::ALLOW;
use axum::http::{HeaderMap, Method};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodRouter, any};
use axum::{Extension, Json, Router};
use contract::ops::{MAX_ASSIST_DAILY_BUDGET_MICROS, MAX_REALTIME_CONNECTIONS, OpsAssistCalls, OpsAssistChange, OpsAssistControl, OpsFeedLimits, OpsMailControl, OpsMailLimit, OpsRealtimeLimits, OpsServiceSettings, OpsSignup, OpsVisitorAccessChange, USAGE_CEILINGS};

use super::operators_only;
use super::status::StatusBoard;
use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::roles::RequireRole;
use crate::settings::DEFAULT_MAIL_DAILY_LIMIT;
use crate::store::SettingsEditor;

const SERVICE_SETTINGS_BODY_LIMIT: usize = 1024;

async fn only(State(allowed): State<Method>, request: Request, next: Next) -> Response {
    if *request.method() != allowed {
        return ([(ALLOW, allowed.as_str().to_owned())], ApiError::method_not_allowed()).into_response();
    }
    next.run(request).await
}

fn operator_route<H, T>(app: &Arc<AppState>, method: Method, handler: H) -> MethodRouter<Arc<AppState>>
where
    H: Handler<T, Arc<AppState>>,
    T: 'static,
{
    any(handler.layer(from_fn_with_state(method, only)).layer(from_fn_with_state(app.clone(), operators_only)))
}

pub(super) fn routes(app: Arc<AppState>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/ops/service-settings", operator_route(&app, Method::GET, read))
        .route("/v1/ops/visitor-access", operator_route(&app, Method::POST, change_visitor_access))
        .route("/v1/ops/signup", operator_route(&app, Method::POST, change_signup))
        .route("/v1/ops/realtime-limits", operator_route(&app, Method::POST, change_realtime_limits))
        .route("/v1/ops/assist", operator_route(&app, Method::POST, change_assist))
        .route("/v1/ops/feed-limits", operator_route(&app, Method::POST, change_feed_limits))
        .route("/v1/ops/assist-calls", operator_route(&app, Method::POST, change_assist_calls))
        .route("/v1/ops/mail-limit", operator_route(&app, Method::POST, change_mail_limit))
        .layer(DefaultBodyLimit::max(SERVICE_SETTINGS_BODY_LIMIT))
}

fn editor(operator: RequireRole) -> SettingsEditor {
    SettingsEditor { account: operator.account, device_key: operator.device_key }
}

async fn feed_limits(state: &AppState) -> Result<Option<OpsFeedLimits>, ApiError> {
    Ok(match state.store.feed_limits().await? {
        Some(stored) => Some(stored),
        None => match &state.hub_link {
            Some(hub) => hub.feed_limits_in_use().await,
            None => None,
        },
    })
}

fn configured_mail_limit(state: &AppState) -> OpsMailLimit {
    OpsMailLimit { daily_limit: state.mail.as_ref().map_or(DEFAULT_MAIL_DAILY_LIMIT, |delivery| delivery.daily_limit) }
}

async fn view(state: &AppState) -> Result<Json<OpsServiceSettings>, ApiError> {
    let signup = state.store.signup_settings().await?;
    let assist = state.assist.settings(&state.store).await?;
    Ok(Json(OpsServiceSettings {
        visitor_access: state.visitor_access(),
        signup: OpsSignup { gate: signup.gate, max_accounts: state.effective_max_accounts(signup) },
        realtime_limits: state.store.realtime_limits().await?,
        realtime_connections_ceiling: MAX_REALTIME_CONNECTIONS,
        feed_limits: feed_limits(state).await?,
        assist_calls: state.assist.calls(&state.store).await?,
        mail: OpsMailControl { server_configured: state.mail.is_some(), daily_limit: state.store.mail_limit().await?.unwrap_or_else(|| configured_mail_limit(state)).daily_limit },
        usage_ceilings: USAGE_CEILINGS,
        assist: OpsAssistControl {
            enabled: assist.enabled,
            daily_budget_micros: assist.daily_budget_micros,
            key_configured: state.assist.key_configured(),
            daily_budget_ceiling_micros: MAX_ASSIST_DAILY_BUDGET_MICROS,
        },
    }))
}

async fn read(State(state): Shared) -> Result<Json<OpsServiceSettings>, ApiError> {
    view(&state).await
}

async fn change_visitor_access(State(state): Shared, Extension(operator): Extension<RequireRole>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let change: OpsVisitorAccessChange = parse_body(&body)?;
    state.store.set_visitor_access(change.visitor_access, state.config.visitor_access, operator.account, operator.device_key, state.clock.now_ms()).await?;
    tracing::info!(access = change.visitor_access.as_str(), "방문자 공개 범위 변경");
    view(&state).await
}

async fn change_signup(State(state): Shared, Extension(operator): Extension<RequireRole>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    crate::admission::signup::apply_change(&state, &body, Some(&operator)).await?;
    view(&state).await
}

async fn change_realtime_limits(State(state): Shared, Extension(operator): Extension<RequireRole>, Extension(board): Extension<Arc<StatusBoard>>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let limits = serde_json::from_slice::<OpsRealtimeLimits>(&body).ok().filter(|limits| limits.is_allowed()).ok_or_else(|| ApiError::limits_out_of_range(MAX_REALTIME_CONNECTIONS))?;
    let in_use = match state.store.realtime_limits().await? {
        Some(stored) => stored,
        None => match &state.hub_link {
            Some(hub) => hub.limits_in_use().await,
            None => None,
        }
        .ok_or_else(ApiError::hub_limits_unreadable)?,
    };
    state.store.set_realtime_limits(limits, in_use, editor(operator), state.clock.now_ms()).await?;
    tracing::info!(max_connections = limits.max_connections, max_visitor_connections = limits.max_visitor_connections, "실시간 연결 상한 변경");
    if let Some(hub) = &state.hub_link
        && let Err(error) = hub.apply_stored(&state.store).await
    {
        tracing::warn!(%error, "실시간 연결 상한을 저장했지만 바로 적용하지 못했습니다");
    }
    board.forget();
    view(&state).await
}

async fn change_assist(State(state): Shared, Extension(operator): Extension<RequireRole>, Extension(board): Extension<Arc<StatusBoard>>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let change = serde_json::from_slice::<OpsAssistChange>(&body).ok().filter(|change| change.is_allowed()).ok_or_else(|| ApiError::assist_budget_out_of_range(MAX_ASSIST_DAILY_BUDGET_MICROS))?;
    if change.enabled == Some(true) && !state.assist.key_configured() {
        return Err(ApiError::assist_key_missing());
    }
    state.store.change_assist_settings(change, state.assist.configured(), editor(operator), state.clock.now_ms()).await?;
    tracing::info!(enabled = change.enabled, daily_budget_micros = change.daily_budget_micros, "AI 보조 설정 변경");
    board.forget();
    view(&state).await
}

async fn change_feed_limits(State(state): Shared, Extension(operator): Extension<RequireRole>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let limits = serde_json::from_slice::<OpsFeedLimits>(&body).ok().filter(|limits| limits.is_allowed()).ok_or_else(|| ApiError::feed_limits_out_of_range(USAGE_CEILINGS))?;
    let in_use = feed_limits(&state).await?.ok_or_else(ApiError::hub_limits_unreadable)?;
    state.store.set_feed_limits(limits, in_use, editor(operator), state.clock.now_ms()).await?;
    tracing::info!(visitor_symbols = limits.visitor_symbols, visitor_connections_per_address = limits.visitor_connections_per_address, connections_per_account = limits.connections_per_account, "실시간 사용 한도 변경");
    if let Some(hub) = &state.hub_link
        && let Err(error) = hub.apply_stored(&state.store).await
    {
        tracing::warn!(%error, "실시간 사용 한도를 저장했지만 바로 적용하지 못했습니다");
    }
    view(&state).await
}

async fn change_assist_calls(State(state): Shared, Extension(operator): Extension<RequireRole>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let calls = serde_json::from_slice::<OpsAssistCalls>(&body).ok().filter(|calls| calls.is_allowed()).ok_or_else(|| ApiError::assist_calls_out_of_range(USAGE_CEILINGS))?;
    if !state.assist.key_configured() {
        return Err(ApiError::assist_key_missing());
    }
    state.store.set_assist_calls(calls, state.assist.configured_calls(), editor(operator), state.clock.now_ms()).await?;
    tracing::info!(day_calls = calls.day_calls, month_calls = calls.month_calls, "AI 보조 사용 횟수 변경");
    view(&state).await
}

async fn change_mail_limit(State(state): Shared, Extension(operator): Extension<RequireRole>, headers: HeaderMap, body: Bytes) -> Result<Json<OpsServiceSettings>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let limit = serde_json::from_slice::<OpsMailLimit>(&body).ok().filter(|limit| limit.is_allowed()).ok_or_else(|| ApiError::mail_limit_out_of_range(USAGE_CEILINGS))?;
    if state.mail.is_none() {
        return Err(ApiError::mail_server_missing());
    }
    state.store.set_mail_limit(limit, configured_mail_limit(&state), editor(operator), state.clock.now_ms()).await?;
    tracing::info!(daily_limit = limit.daily_limit, "로그인 메일 발송 한도 변경");
    view(&state).await
}
