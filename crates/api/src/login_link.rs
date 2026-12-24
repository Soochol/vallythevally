use crate::app::{AppState, Shared, parse_body, with_cookie};
use crate::email_login::{OutgoingLogin, send_login};
use crate::error::ApiError;
use crate::sign_in::{Destination, OfferSecret, offer_id};
use crate::store::login_sqlite::Arrived;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::email_login::{LoginLinkChoice, LoginLinkOffer, LoginProgress};
use contract::session::LoginProvider;
use std::sync::Arc;

const BODY_LIMIT: usize = 1024;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/login-link", get(offer))
        .route("/v1/login-link/new-account", post(new_account))
        .route("/v1/login-link/email", post(connect_by_email))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

async fn offer(State(state): Shared, headers: HeaderMap) -> Result<Json<LoginLinkOffer>, ApiError> {
    let (offer_hash, offer) = state.current_offer(&headers).await?.ok_or_else(ApiError::not_found)?;
    let candidates = offer.candidate_providers();
    Ok(Json(LoginLinkOffer { id: offer_id(&offer_hash), verified: offer.method.provider, email: offer.email, candidates }))
}

async fn new_account(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let choice: LoginLinkChoice = parse_body(&body)?;
    let expired = || Json(LoginProgress::Expired).into_response();
    let Some(offer_hash) = state.offer_hash(&headers).filter(|offer_hash| offer_id(offer_hash) == choice.id) else { return Ok(expired()) };
    let Some((offer, arrived)) = state.store.accept_offer_as_new_account(offer_hash, state.signup_rules(state.clock.now_secs())).await? else { return Ok(expired()) };
    let destination = Destination { return_to: offer.return_to, app_handoff: offer.app_handoff };
    let response = state.progress(arrived, destination, offer.method.provider, &OfferSecret::generate()).await?;
    Ok(match arrived {
        Arrived::Account(_) => with_cookie(response, &state.cleared_offer_cookie()),
        Arrived::Offered | Arrived::Paused | Arrived::Full => response,
    })
}

async fn connect_by_email(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let choice: LoginLinkChoice = parse_body(&body)?;
    let (offer_hash, offer) = state.chosen_offer(&headers, &choice.id).await?.ok_or_else(ApiError::not_found)?;
    if offer.method.provider == LoginProvider::Email {
        return Err(ApiError::invalid_request("외부 로그인 계정으로 확인해 주세요"));
    }
    let outgoing = OutgoingLogin {
        email: offer.email.to_ascii_lowercase(),
        return_to: offer.return_to,
        app_handoff: offer.app_handoff,
        offer_hash: Some(offer_hash),
        connecting: Some(offer.method.provider),
    };
    let (response, expires_at) = send_login(&state, &headers, outgoing).await?;
    Ok(match state.kept_offer_cookie(&headers, expires_at - state.clock.now_secs()) {
        Some(cookie) => with_cookie(response, &cookie),
        None => response,
    })
}
