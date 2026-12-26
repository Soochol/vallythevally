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
use contract::ops::{OpsServiceSettings, OpsSignup, OpsVisitorAccessChange};

use super::operators_only;
use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::roles::RequireRole;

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
        .layer(DefaultBodyLimit::max(SERVICE_SETTINGS_BODY_LIMIT))
}

async fn view(state: &AppState) -> Result<Json<OpsServiceSettings>, ApiError> {
    let signup = state.store.signup_settings().await?;
    Ok(Json(OpsServiceSettings { visitor_access: state.visitor_access(), signup: OpsSignup { gate: signup.gate, max_accounts: state.effective_max_accounts(signup) } }))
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
