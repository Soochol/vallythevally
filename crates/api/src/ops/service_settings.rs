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
use contract::ops::{MAX_ASSIST_DAILY_BUDGET_MICROS, MAX_REALTIME_CONNECTIONS, OpsAssistChange, OpsAssistControl, OpsRealtimeLimits, OpsServiceSettings, OpsSignup, OpsVisitorAccessChange};

use super::operators_only;
use super::status::StatusBoard;
use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::roles::RequireRole;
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
        .layer(DefaultBodyLimit::max(SERVICE_SETTINGS_BODY_LIMIT))
}

async fn view(state: &AppState) -> Result<Json<OpsServiceSettings>, ApiError> {
    let signup = state.store.signup_settings().await?;
    let assist = state.assist.settings(&state.store).await?;
    Ok(Json(OpsServiceSettings {
        visitor_access: state.visitor_access(),
        signup: OpsSignup { gate: signup.gate, max_accounts: state.effective_max_accounts(signup) },
        realtime_limits: state.store.realtime_limits().await?,
        realtime_connections_ceiling: MAX_REALTIME_CONNECTIONS,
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
    let editor = SettingsEditor { account: operator.account, device_key: operator.device_key };
    state.store.set_realtime_limits(limits, in_use, editor, state.clock.now_ms()).await?;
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
    let editor = SettingsEditor { account: operator.account, device_key: operator.device_key };
    state.store.change_assist_settings(change, state.assist.configured(), editor, state.clock.now_ms()).await?;
    tracing::info!(enabled = change.enabled, daily_budget_micros = change.daily_budget_micros, "AI 보조 설정 변경");
    board.forget();
    view(&state).await
}
