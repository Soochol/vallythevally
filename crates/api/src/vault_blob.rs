use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode, header::USER_AGENT};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use contract::audit::{AuditEvent, VaultSyncAction};
use contract::client_device::ClientDevice;
use contract::device::{DevicePublicKey, DeviceSignature, check_signed_at};
use contract::ticket::AccountId;
use contract::vault_blob::{MAX_VAULT_BLOB_BODY_BYTES, VAULT_BLOB_READS_PER_HOUR, VAULT_BLOB_SIGNATURE_HEADER, VAULT_BLOB_SIGNED_AT_HEADER, VaultBlobConflict, VaultBlobDelete, VaultBlobPut, VaultBlobView, vault_blob_read_signing_input};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{SessionRecord, VaultBlobWrite};

const HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Default)]
pub(crate) struct VaultReads(Mutex<HashMap<AccountId, VecDeque<i64>>>);

impl VaultReads {
    fn admit(&self, account: AccountId, now_ms: i64) -> bool {
        let mut reads = self.0.lock().expect("금고 내려받기 한도 잠금");
        reads.retain(|_, times| times.back().is_some_and(|last| now_ms - last < HOUR_MS));
        let times = reads.entry(account).or_default();
        while times.front().is_some_and(|first| now_ms - first >= HOUR_MS) {
            times.pop_front();
        }
        if times.len() >= VAULT_BLOB_READS_PER_HOUR {
            return false;
        }
        times.push_back(now_ms);
        true
    }
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/v1/vault-blob", get(read).put(write).delete(remove)).layer(DefaultBodyLimit::max(MAX_VAULT_BLOB_BODY_BYTES))
}

async fn signed(state: &AppState, token: &str, record: &SessionRecord, signed_at_ms: i64, signature: &DeviceSignature, message: &str) -> Result<DevicePublicKey, ApiError> {
    let device_key = record.device_key.ok_or_else(ApiError::device_key_required)?;
    check_signed_at(signed_at_ms, state.clock.now_ms()).map_err(|_| ApiError::stale_signature())?;
    if !device_key.verify(message.as_bytes(), signature) {
        return Err(ApiError::bad_signature());
    }
    if !state.store.advance_mark(token, crate::store::SignatureMark::Vault, signed_at_ms).await? {
        return Err(ApiError::replayed_signature());
    }
    Ok(device_key)
}

fn client_device(headers: &HeaderMap) -> Option<ClientDevice> {
    headers.get(USER_AGENT).and_then(|value| value.to_str().ok()).map(ClientDevice::from_user_agent)
}

fn conflict(latest: Option<VaultBlobView>) -> Response {
    let latest_version = latest.map(|view| view.blob.version);
    (StatusCode::CONFLICT, Json(VaultBlobConflict { code: "version_conflict".to_owned(), latest_version })).into_response()
}

async fn read(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    let (token, record) = state.session(&headers).await?;
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let signed_at_ms = header(VAULT_BLOB_SIGNED_AT_HEADER).and_then(|text| text.parse::<i64>().ok()).ok_or_else(ApiError::bad_signature)?;
    let signature = header(VAULT_BLOB_SIGNATURE_HEADER).and_then(|text| DeviceSignature::from_base64url(text).ok()).ok_or_else(ApiError::bad_signature)?;
    let device_key = signed(&state, &token, &record, signed_at_ms, &signature, &vault_blob_read_signing_input(signed_at_ms)).await?;
    let now_ms = state.clock.now_ms();
    let Some(view) = state.store.vault_blob(record.account).await? else { return Err(ApiError::not_found()) };
    if !state.vault_reads.admit(record.account, now_ms) {
        return Err(ApiError::vault_reads_exhausted());
    }
    state.store.append_audit(record.account, now_ms, Some(device_key.fingerprint()), AuditEvent::VaultSync { action: VaultSyncAction::Downloaded, device: client_device(&headers) }).await?;
    Ok(Json(view).into_response())
}

async fn write(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (token, record) = state.session(&headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Vault)?;
    let put: VaultBlobPut = parse_body(&body)?;
    let device_key = signed(&state, &token, &record, put.signed_at_ms, &put.signature, &VaultBlobPut::signing_input(put.read_version, &put.blob, put.signed_at_ms)).await?;
    put.blob.check(put.read_version).map_err(|error| ApiError::invalid_request(error.message()))?;
    let now_ms = state.clock.now_ms();
    match state.store.put_vault_blob(record.account, put.read_version, put.blob.clone(), now_ms).await? {
        VaultBlobWrite::Written => {
            let action = if put.read_version == 0 { VaultSyncAction::Enabled } else { VaultSyncAction::Uploaded };
            state.store.append_audit(record.account, now_ms, Some(device_key.fingerprint()), AuditEvent::VaultSync { action, device: None }).await?;
            Ok(Json(VaultBlobView { blob: put.blob, updated_at_ms: now_ms }).into_response())
        }
        VaultBlobWrite::Conflict(latest) => Ok(conflict(latest)),
        VaultBlobWrite::AccountNotFound => Err(ApiError::account_not_found()),
    }
}

async fn remove(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (token, record) = state.session(&headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Vault)?;
    let delete: VaultBlobDelete = parse_body(&body)?;
    let device_key = signed(&state, &token, &record, delete.signed_at_ms, &delete.signature, &VaultBlobDelete::signing_input(delete.read_version, delete.signed_at_ms)).await?;
    match state.store.delete_vault_blob(record.account, delete.read_version).await? {
        VaultBlobWrite::Written => {
            state.store.append_audit(record.account, state.clock.now_ms(), Some(device_key.fingerprint()), AuditEvent::VaultSync { action: VaultSyncAction::Disabled, device: None }).await?;
            Ok(StatusCode::NO_CONTENT.into_response())
        }
        VaultBlobWrite::Conflict(latest) => Ok(conflict(latest)),
        VaultBlobWrite::AccountNotFound => Err(ApiError::account_not_found()),
    }
}
