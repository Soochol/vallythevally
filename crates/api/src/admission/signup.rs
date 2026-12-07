use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{AccountSlot, SignupGate, SignupSettings, TermsVersion};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use serde::{Deserialize, Deserializer, Serialize};
use std::sync::Arc;

pub(crate) const TERMS_VERSION: &str = "2026-12-07";
pub(crate) const ACCOUNTS_NEEDING_LEGAL_NOTICE: u32 = 100;
const SIGNUP_BODY_LIMIT: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Entry {
    Account(AccountId),
    Paused,
    Full,
}

pub(crate) async fn enter(state: &AppState, provider: LoginProvider, subject: &str, now_secs: i64) -> Result<Entry, sqlx::Error> {
    let signup = state.store.signup_settings().await?;
    let max_accounts = match signup.gate {
        SignupGate::Open => signup.max_accounts.unwrap_or(state.configured_max_accounts()),
        SignupGate::Paused => 0,
    };
    Ok(match state.store.account_for_identity(provider, subject, now_secs, max_accounts).await? {
        AccountSlot::Existing(account) => Entry::Account(account),
        AccountSlot::Created(account) => {
            let version = TermsVersion::parse(TERMS_VERSION).expect("약관 버전 상수");
            state.store.record_terms_acceptance(account, &version, now_secs).await?;
            Entry::Account(account)
        }
        AccountSlot::Full => match signup.gate {
            SignupGate::Open => Entry::Full,
            SignupGate::Paused => Entry::Paused,
        },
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

fn require_operator(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    if state.admission.came_through_ingress(headers) {
        return Err(ApiError::not_found());
    }
    state.require_internal(headers)
}

async fn view(state: &AppState, settings: SignupSettings) -> Result<Json<SignupView>, ApiError> {
    Ok(Json(SignupView {
        signup: settings.gate.as_str(),
        max_accounts: settings.max_accounts.unwrap_or(state.configured_max_accounts()),
        accounts: state.store.account_count().await?,
        legal_ready: state.admission.legal_ready(),
    }))
}

async fn read(State(state): Shared, headers: HeaderMap) -> Result<Json<SignupView>, ApiError> {
    require_operator(&state, &headers)?;
    let settings = state.store.signup_settings().await?;
    view(&state, settings).await
}

async fn change(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<SignupView>, ApiError> {
    require_operator(&state, &headers)?;
    let change: SignupChange = parse_body(&body)?;
    let gate = change.signup.as_deref().map(|text| SignupGate::parse(text).ok_or_else(|| ApiError::invalid_request("signup은 open 또는 paused입니다"))).transpose()?;
    let raised_too_far = change.max_accounts.flatten().is_some_and(|max| max >= ACCOUNTS_NEEDING_LEGAL_NOTICE);
    if raised_too_far && !state.admission.legal_ready() {
        return Err(ApiError::legal_not_ready());
    }
    let _one_change_at_a_time = state.admission.signup_changes.lock().await;
    let current = state.store.signup_settings().await?;
    let next = SignupSettings { gate: gate.unwrap_or(current.gate), max_accounts: change.max_accounts.unwrap_or(current.max_accounts) };
    state.store.set_signup_settings(next, state.clock.now_secs()).await?;
    tracing::info!(signup = next.gate.as_str(), max_accounts = ?next.max_accounts, "가입 설정 변경");
    view(&state, next).await
}
