use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::roles::RequireRole;
use crate::store::{IdentityEntry, SignupGate, SignupSettings, TermsVersion};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use serde::{Deserialize, Deserializer, Serialize};
use std::sync::Arc;

pub(crate) const TERMS_VERSION: &str = "2026-12-25";
pub(crate) const ACCOUNTS_NEEDING_LEGAL_NOTICE: u32 = 100;
const SIGNUP_BODY_LIMIT: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Entry {
    Account(AccountId),
    Paused,
    Full,
}

pub(crate) async fn enter(state: &AppState, provider: LoginProvider, subject: &str, now_secs: i64) -> Result<Entry, sqlx::Error> {
    let version = TermsVersion::parse(TERMS_VERSION).expect("약관 버전 상수");
    Ok(match state.store.enter_identity(provider, subject, now_secs, state.configured_max_accounts(), &version).await? {
        IdentityEntry::Existing(account) | IdentityEntry::Created(account) => Entry::Account(account),
        IdentityEntry::Paused => Entry::Paused,
        IdentityEntry::Full => Entry::Full,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignupChange {
    signup: Option<String>,
    #[serde(default, deserialize_with = "present")]
    max_accounts: Option<Option<u32>>,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<u32>>, D::Error> {
    Option::<u32>::deserialize(deserializer).map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignupView {
    signup: &'static str,
    max_accounts: u32,
    accounts: i64,
    legal_ready: bool,
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/internal/v1/signup", get(read).post(change)).layer(DefaultBodyLimit::max(SIGNUP_BODY_LIMIT))
}

async fn view(state: &AppState, settings: SignupSettings) -> Result<Json<SignupView>, ApiError> {
    Ok(Json(SignupView {
        signup: settings.gate.as_str(),
        max_accounts: state.effective_max_accounts(settings),
        accounts: state.store.account_count().await?,
        legal_ready: state.admission.legal_ready(),
    }))
}

async fn read(State(state): Shared, headers: HeaderMap) -> Result<Json<SignupView>, ApiError> {
    state.require_internal(&headers)?;
    let settings = state.store.signup_settings().await?;
    view(&state, settings).await
}

pub(crate) async fn apply_change(state: &AppState, body: &Bytes, operator: Option<&RequireRole>) -> Result<SignupSettings, ApiError> {
    let change: SignupChange = parse_body(body)?;
    let gate = change.signup.as_deref().map(|text| SignupGate::parse(text).ok_or_else(|| ApiError::invalid_request("signup은 open 또는 paused입니다"))).transpose()?;
    let _one_change_at_a_time = state.admission.signup_changes.lock().await;
    let current = state.store.signup_settings().await?;
    let next = SignupSettings { gate: gate.unwrap_or(current.gate), max_accounts: change.max_accounts.unwrap_or(current.max_accounts) };
    let blocked_by_legal = !state.admission.legal_ready()
        && state.effective_max_accounts(next) >= ACCOUNTS_NEEDING_LEGAL_NOTICE
        && (change.max_accounts.is_some() || next.gate == SignupGate::Open);
    if blocked_by_legal {
        return Err(ApiError::legal_not_ready());
    }
    match operator {
        None => state.store.set_signup_settings(next, state.clock.now_secs()).await?,
        Some(operator) => state.store.set_signup_settings_by(next, state.configured_max_accounts(), operator.account, operator.device_key, state.clock.now_ms()).await?,
    }
    tracing::info!(signup = next.gate.as_str(), max_accounts = ?next.max_accounts, "가입 설정 변경");
    Ok(next)
}

async fn change(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<SignupView>, ApiError> {
    state.require_internal(&headers)?;
    let next = apply_change(&state, &body, None).await?;
    view(&state, next).await
}
