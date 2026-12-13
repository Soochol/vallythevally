use std::collections::HashMap;
use std::sync::{Arc, OnceLock, Weak};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::accumulate::{AccumulatePlan, AccumulateRunRecord, AccumulateRunReply, SignedAccumulateRule};
use contract::audit::{AuditEvent, OrderAuditOrigin};
use contract::documents::DocumentKind;
use contract::gateway::{IdempotencyKey, OrderVenue};
use contract::session::ApiErrorBody;
use contract::ticket::AccountId;
use domain::KstDate;
use serde::{Deserialize, Serialize};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{AccumulateClaim, ClaimOrigin, ClaimOutcome};

pub const MAX_RUN_HISTORY: usize = 100;
const ACCUMULATE_BODY_LIMIT: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateClaimRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub plan: AccumulatePlan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAccumulateClaimReply {
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub plan: AccumulatePlan,
    pub idempotency_key: IdempotencyKey,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateReleaseClaimRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppAccumulateRunRequest {
    pub origin: OrderAuditOrigin,
    pub rule_id: contract::accumulate::AccumulateRuleId,
    pub run_date: String,
    pub reply: AccumulateRunReply,
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/accumulate/claims", post(claim_app_run).delete(release_app_claim).options(preflight_claims))
        .route("/v1/accumulate/runs", get(runs).post(record_app_run).options(preflight_runs))
        .layer(DefaultBodyLimit::max(ACCUMULATE_BODY_LIMIT))
}

async fn preflight_claims(State(state): Shared, headers: HeaderMap) -> Response {
    let requested = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|value| value.to_str().ok());
    if requested.is_some_and(|method| method.eq_ignore_ascii_case("DELETE")) {
        state.vault_preflight(&headers, "DELETE")
    } else {
        state.vault_preflight(&headers, "POST")
    }
}

async fn preflight_runs(State(state): Shared, headers: HeaderMap) -> Response {
    let requested = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|value| value.to_str().ok());
    if requested.is_some_and(|method| method.eq_ignore_ascii_case("GET")) {
        state.vault_preflight(&headers, "GET")
    } else {
        state.vault_preflight(&headers, "POST")
    }
}

type ClaimSlotKey = (AccountId, String, String);

fn claim_slot_lock(key: ClaimSlotKey) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<std::sync::Mutex<HashMap<ClaimSlotKey, Weak<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let mut map = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    map.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    map.insert(key, Arc::downgrade(&lock));
    lock
}

fn conflict_response(code: &'static str, message: &'static str) -> Response {
    (StatusCode::CONFLICT, Json(ApiErrorBody { code: code.to_owned(), message: message.to_owned() })).into_response()
}

fn require_valid_run_date(run_date: &str) -> Result<(), ApiError> {
    KstDate::parse_yyyymmdd(run_date).map(|_| ()).ok_or_else(|| ApiError::invalid_request("실행 날짜 형식이 맞지 않습니다"))
}

async fn runs(State(state): Shared, headers: HeaderMap) -> Response {
    let response = match runs_inner(&state, &headers).await {
        Ok(records) => Json(records).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn runs_inner(state: &AppState, headers: &HeaderMap) -> Result<Vec<AccumulateRunRecord>, ApiError> {
    state.require_optional_app_or_vault_origin(headers)?;
    let (_, session) = state.session(headers).await?;
    Ok(state.store.accumulate_runs(session.account, MAX_RUN_HISTORY).await?)
}

async fn active_rule(state: &AppState, account: AccountId, rule_id: &contract::accumulate::AccumulateRuleId, now_ms: i64) -> Result<SignedAccumulateRule, ApiError> {
    let document = state.store.document(account, DocumentKind::AccumulateRules, rule_id.as_str()).await?.filter(|doc| !doc.deleted).ok_or_else(ApiError::document_not_found)?;
    let signed: SignedAccumulateRule = document
        .body
        .and_then(|value| serde_json::from_value(value).ok())
        .ok_or_else(|| ApiError::invalid_request("모으기 규칙 형식이 맞지 않습니다"))?;
    if signed.rule.id != *rule_id {
        return Err(ApiError::invalid_request("모으기 규칙이 맞지 않습니다"));
    }
    if !signed.rule.active_at(now_ms) {
        return Err(ApiError::invalid_request("만료된 모으기 규칙입니다"));
    }
    Ok(signed)
}

async fn claim_app_run(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match claim_app_run_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn claim_app_run_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateClaimRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 회차를 선점할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;
    if request.plan.venue != OrderVenue::Krx {
        return Err(ApiError::invalid_request("모으기 주문 거래소는 KRX여야 합니다"));
    }
    let now_ms = state.clock.now_ms();
    let signed = active_rule(state, session.account, &request.rule_id, now_ms).await?;
    if signed.rule.order_for(&request.plan).is_err() {
        return Err(ApiError::invalid_request("규칙 범위를 벗어난 모으기 계획입니다"));
    }
    let idempotency_key = signed.rule.run_key(&request.run_date).ok_or_else(|| ApiError::invalid_request("실행 날짜 형식이 맞지 않습니다"))?;

    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    if state.store.accumulate_run_recorded(session.account, request.rule_id.as_str(), &request.run_date).await? {
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let plan = match state.store.claim_accumulate_run(session.account, request.rule_id.as_str(), &request.run_date, AccumulateClaim { plan: request.plan, origin: ClaimOrigin::App, claimant: session.device_key.map(|key| key.fingerprint()) }, None, now_ms).await? {
        ClaimOutcome::Claimed(plan) => plan,
        ClaimOutcome::OwnedByOther(_) => return Ok(conflict_response("already_claimed", "이 회차는 이미 선점되었습니다")),
    };
    Ok(Json(AppAccumulateClaimReply { rule_id: request.rule_id, run_date: request.run_date, plan, idempotency_key }).into_response())
}

async fn release_app_claim(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match release_app_claim_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn release_app_claim_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateReleaseClaimRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 선점을 해제할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;
    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    let released = state.store.release_app_accumulate_claim(session.account, request.rule_id.as_str(), &request.run_date).await?;
    Ok(Json(serde_json::json!({ "released": released })).into_response())
}

async fn record_app_run(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match record_app_run_inner(&state, &headers, &body).await {
        Ok(reply) => reply,
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn record_app_run_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Response, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, session) = state.session(headers).await?;
    let request: AppAccumulateRunRequest = parse_body(body)?;
    if request.origin != OrderAuditOrigin::App {
        return Err(ApiError::invalid_request("앱 자리에서만 모으기 실행을 기록할 수 있습니다"));
    }
    require_valid_run_date(&request.run_date)?;

    let slot = claim_slot_lock((session.account, request.rule_id.as_str().to_owned(), request.run_date.clone()));
    let _guard = slot.lock().await;
    let now_ms = state.clock.now_ms();
    if let Some(found) = state
        .store
        .accumulate_runs(session.account, MAX_RUN_HISTORY)
        .await?
        .into_iter()
        .find(|run| run.rule_id == request.rule_id && run.run_date == request.run_date)
    {
        if found.reply == request.reply {
            return Ok(Json(found).into_response());
        }
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let existing_claim = state.store.accumulate_claim(session.account, request.rule_id.as_str(), &request.run_date).await?;
    let app_claimed = existing_claim.is_some_and(|claim| claim.origin == ClaimOrigin::App);
    if !app_claimed {
        active_rule(state, session.account, &request.rule_id, now_ms).await?;
    }
    match &request.reply {
        AccumulateRunReply::Accepted { .. } | AccumulateRunReply::Refused { .. } => {
            if !app_claimed {
                return Ok(conflict_response("claim_required", "앱 선점이 없는 회차는 주문 실행 결과를 기록할 수 없습니다"));
            }
        }
        AccumulateRunReply::Skipped { .. } => {
            if existing_claim.is_some() && !app_claimed {
                return Ok(conflict_response("already_claimed", "서버가 선점한 회차는 앱이 건너뜀으로 기록할 수 없습니다"));
            }
        }
    }
    let record = AccumulateRunRecord { rule_id: request.rule_id, run_date: request.run_date, at_ms: now_ms, reply: request.reply };
    if !state.store.record_accumulate_run(session.account, record.clone()).await? {
        return Ok(conflict_response("already_recorded", "이 회차는 이미 실행 기록이 있습니다"));
    }
    let device_key = session.device_key.map(|key| key.fingerprint());
    state
        .store
        .append_audit(
            session.account,
            now_ms,
            device_key,
            AuditEvent::AccumulateRun { rule_id: record.rule_id.clone(), run_date: record.run_date.clone(), reply: record.reply.clone() },
        )
        .await?;
    Ok(Json(record).into_response())
}
