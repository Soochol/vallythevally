use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::audit::AuditEvent;
use contract::device::{DeviceKeyFingerprint, check_signed_at};
use contract::key_owner::{GatewayKeyOwnerBeat, GatewayKeyOwnerClaim, KeyOwnerBeat, KeyOwnerBeatReply, KeyOwnerChange, KeyOwnerClaim, KeyOwnerClaimed, KeyOwnerConflict, KeyOwnerErrorCode, KeyOwnerPlace, KeyOwnerView};
use contract::ticket::AccountId;

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerRequest, KeyOwnerTransition};

const KEY_OWNER_BODY_LIMIT: usize = 4096;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/key-owners", get(list))
        .route("/v1/key-owners/claim", post(claim))
        .route("/v1/key-owners/beat", post(beat))
        .route("/v1/key-owners/release", post(release))
        .route("/internal/v1/key-owners/claim", post(gateway_claim))
        .route("/internal/v1/key-owners/beat", post(gateway_beat))
        .route("/internal/v1/key-owners/release", post(gateway_release))
        .layer(DefaultBodyLimit::max(KEY_OWNER_BODY_LIMIT))
}

fn conflict(code: KeyOwnerErrorCode, place: Option<KeyOwnerPlace>, since_ms: Option<i64>) -> Response {
    (StatusCode::CONFLICT, Json(KeyOwnerConflict { code, place, since_ms })).into_response()
}

fn key_in_use(requester: AccountId, holder: AccountId, place: KeyOwnerPlace, since_ms: i64) -> Response {
    if requester == holder { conflict(KeyOwnerErrorCode::KeyInUse, Some(place), Some(since_ms)) } else { conflict(KeyOwnerErrorCode::KeyInUse, None, None) }
}

fn key_owner_audit(request: &KeyOwnerRequest, place: KeyOwnerPlace, change: KeyOwnerChange) -> AuditEvent {
    AuditEvent::KeyOwner { broker: request.broker, key_fingerprint_prefix: request.key_fingerprint.audit_prefix(), place, change }
}

async fn record_transition(state: &AppState, request: &KeyOwnerRequest, now_ms: i64, transition: KeyOwnerTransition) -> Result<(), ApiError> {
    match transition {
        KeyOwnerTransition::Refreshed => {}
        KeyOwnerTransition::Opened => state.store.append_audit(request.account, now_ms, request.device_key, key_owner_audit(request, request.place, KeyOwnerChange::Claimed)).await?,
        KeyOwnerTransition::Replaced(prior) if prior.stale => {
            state.store.append_audit(prior.account, now_ms, None, key_owner_audit(request, prior.place, KeyOwnerChange::Stale)).await?;
            state.store.append_audit(request.account, now_ms, request.device_key, key_owner_audit(request, request.place, KeyOwnerChange::Claimed)).await?;
        }
        KeyOwnerTransition::Replaced(_) => state.store.append_audit(request.account, now_ms, request.device_key, key_owner_audit(request, request.place, KeyOwnerChange::TookOver)).await?,
    }
    Ok(())
}

async fn finish_claim(state: &AppState, request: &KeyOwnerRequest, now_ms: i64, outcome: KeyOwnerClaimOutcome) -> Result<Response, ApiError> {
    match outcome {
        KeyOwnerClaimOutcome::Owned(transition) => {
            record_transition(state, request, now_ms, transition).await?;
            Ok(Json(KeyOwnerClaimed::owned()).into_response())
        }
        KeyOwnerClaimOutcome::Held { account, place, since_ms } => Ok(key_in_use(request.account, account, place, since_ms)),
    }
}

async fn beat_key(state: &AppState, account: AccountId, beat: &KeyOwnerBeat, beaten: impl FnOnce(i64) -> Response) -> Result<Response, ApiError> {
    let outcome = state.store.beat_key_owner(account, beat.broker, &beat.key_fingerprint, &beat.holder, state.clock.now_ms()).await?;
    Ok(match outcome {
        KeyOwnerBeatOutcome::Beat { order_version } => beaten(order_version),
        KeyOwnerBeatOutcome::TakenOver => conflict(KeyOwnerErrorCode::TakenOver, None, None),
        KeyOwnerBeatOutcome::NotOwner => conflict(KeyOwnerErrorCode::NotOwner, None, None),
    })
}

async fn release_key(state: &AppState, account: AccountId, device_key: Option<DeviceKeyFingerprint>, release: &KeyOwnerBeat) -> Result<Response, ApiError> {
    if let Some(place) = state.store.release_key_owner(account, release.broker, &release.key_fingerprint, &release.holder).await? {
        let event = AuditEvent::KeyOwner { broker: release.broker, key_fingerprint_prefix: release.key_fingerprint.audit_prefix(), place, change: KeyOwnerChange::Released };
        state.store.append_audit(account, state.clock.now_ms(), device_key, event).await?;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn claim(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, record) = state.session(&headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::KeyOwnerClaim)?;
    let claim: KeyOwnerClaim = parse_body(&body)?;
    if !claim.place.is_user_seat() {
        return Err(ApiError::invalid_request("웹 또는 앱 자리만 요청할 수 있습니다"));
    }
    let device_key = record.device_key.ok_or_else(ApiError::device_key_required)?;
    check_signed_at(claim.signed_at_ms, state.clock.now_ms()).map_err(|_| ApiError::stale_signature())?;
    let signed = KeyOwnerClaim::signing_input(claim.broker, &claim.key_fingerprint, claim.place, &claim.holder, claim.takeover, claim.signed_at_ms);
    if !device_key.verify(signed.as_bytes(), &claim.signature) {
        return Err(ApiError::bad_signature());
    }
    let request = KeyOwnerRequest { account: record.account, broker: claim.broker, key_fingerprint: claim.key_fingerprint, place: claim.place, holder: claim.holder, takeover: claim.takeover, device_key: Some(device_key.fingerprint()) };
    let now_ms = state.clock.now_ms();
    let outcome = state.store.claim_key_owner(request.clone(), now_ms).await?;
    finish_claim(&state, &request, now_ms, outcome).await
}

async fn beat(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let (_, record) = state.session(&headers).await?;
    let beat: KeyOwnerBeat = parse_body(&body)?;
    beat_key(&state, record.account, &beat, |order_version| Json(KeyOwnerBeatReply { order_version }).into_response()).await
}

async fn release(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let (_, record) = state.session(&headers).await?;
    let release: KeyOwnerBeat = parse_body(&body)?;
    release_key(&state, record.account, record.device_key.map(|key| key.fingerprint()), &release).await
}

async fn list(State(state): Shared, headers: HeaderMap) -> Result<Json<Vec<KeyOwnerView>>, ApiError> {
    let (_, record) = state.session(&headers).await?;
    Ok(Json(state.store.key_owners(record.account).await?))
}

fn unknown_account_or_internal(error: sqlx::Error) -> ApiError {
    match &error {
        sqlx::Error::Database(database) if database.is_foreign_key_violation() => ApiError::not_found(),
        _ => ApiError::from(error),
    }
}

async fn gateway_claim(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_internal(&headers)?;
    let claim: GatewayKeyOwnerClaim = parse_body(&body)?;
    if claim.place != KeyOwnerPlace::Gateway {
        return Err(ApiError::invalid_request("게이트웨이 자리만 요청할 수 있습니다"));
    }
    let request = KeyOwnerRequest { account: claim.account, broker: claim.broker, key_fingerprint: claim.key_fingerprint, place: claim.place, holder: claim.holder, takeover: claim.takeover, device_key: None };
    let now_ms = state.clock.now_ms();
    let outcome = state.store.claim_key_owner(request.clone(), now_ms).await.map_err(unknown_account_or_internal)?;
    finish_claim(&state, &request, now_ms, outcome).await
}

async fn gateway_beat(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_internal(&headers)?;
    let beat: GatewayKeyOwnerBeat = parse_body(&body)?;
    beat_key(&state, beat.account, &KeyOwnerBeat { broker: beat.broker, key_fingerprint: beat.key_fingerprint, holder: beat.holder }, |_| StatusCode::NO_CONTENT.into_response()).await
}

async fn gateway_release(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_internal(&headers)?;
    let release: GatewayKeyOwnerBeat = parse_body(&body)?;
    release_key(&state, release.account, None, &KeyOwnerBeat { broker: release.broker, key_fingerprint: release.key_fingerprint, holder: release.holder }).await
}
