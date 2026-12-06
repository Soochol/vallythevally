use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::audit::{AuditEvent, OrderAuditResult, OrderResolvedBy};
use contract::device::{DevicePublicKey, DeviceSignature, check_signed_at};
use contract::gateway::SignedOrderSwitch;
use contract::orders_user::{OrderAuditResultRequest, OrderIntentOpenList, OrderIntentReply, OrderIntentRequest, OrderIntentState, open_order_intent_list};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::internal_orders::scan_order_events;
use crate::store::{NewOrderIntent, OrderIntentOutcome, OrderResultOutcome, SessionRecord};

const ORDER_BODY_LIMIT: usize = 8192;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/orders/intent", post(intent).options(preflight_post))
        .route("/v1/orders/result", post(result).options(preflight_post))
        .route("/v1/orders/switch", post(switch).options(preflight_post))
        .route("/v1/orders/unresolved", get(unresolved).options(preflight_get))
        .layer(DefaultBodyLimit::max(ORDER_BODY_LIMIT))
}

async fn preflight_post(State(state): Shared, headers: HeaderMap) -> Response {
    state.vault_preflight(&headers, "POST")
}

async fn preflight_get(State(state): Shared, headers: HeaderMap) -> Response {
    state.vault_preflight(&headers, "GET")
}

fn session_device_key(record: &SessionRecord) -> Result<DevicePublicKey, ApiError> {
    record.device_key.ok_or_else(ApiError::device_key_required)
}

fn check_signature(state: &AppState, session_key: DevicePublicKey, body_key: DevicePublicKey, signed_at_ms: i64, signing_input: &str, signature: &DeviceSignature) -> Result<(), ApiError> {
    if body_key != session_key {
        return Err(ApiError::bad_signature());
    }
    check_signed_at(signed_at_ms, state.clock.now_ms()).map_err(|_| ApiError::stale_signature())?;
    if !session_key.verify(signing_input.as_bytes(), signature) {
        return Err(ApiError::bad_signature());
    }
    Ok(())
}

async fn intent(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match intent_inner(&state, &headers, &body).await {
        Ok(reply) => Json(reply).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn intent_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<OrderIntentReply, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    let request: OrderIntentRequest = parse_body(body)?;
    if !request.origin.is_user_seat() {
        return Err(ApiError::invalid_request("웹 또는 앱 자리만 기록할 수 있습니다"));
    }
    let device_key = session_device_key(&record)?;
    let order = request.order;
    check_signature(state, device_key, order.device_key, order.signed_at_ms, &order.signing_input(), &order.signature)?;
    let intent = NewOrderIntent { key: order.idempotency_key, command: order.command, origin: request.origin };
    let outcome = state.store.record_order_intent(record.account, Some(device_key.fingerprint()), intent, state.clock.now_ms()).await?;
    match outcome {
        OrderIntentOutcome::Recorded => Ok(OrderIntentReply { state: OrderIntentState::Recorded }),
        OrderIntentOutcome::Duplicate => Ok(OrderIntentReply { state: OrderIntentState::Duplicate }),
        OrderIntentOutcome::Conflict => Err(ApiError::idempotency_conflict()),
        OrderIntentOutcome::UnknownPending => Err(ApiError::unknown_pending()),
    }
}

async fn result(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match result_inner(&state, &headers, &body).await {
        Ok(status) => status.into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn result_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<StatusCode, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    let request: OrderAuditResultRequest = parse_body(body)?;
    match (&request.result, &request.resolution) {
        (OrderAuditResult::Resolved { order_no, by: OrderResolvedBy::User }, Some(resolution)) => {
            if resolution.idempotency_key != request.idempotency_key || resolution.order_no != *order_no {
                return Err(ApiError::invalid_request("확정 서명이 이 결과와 맞지 않습니다"));
            }
            check_signature(state, session_device_key(&record)?, resolution.device_key, resolution.signed_at_ms, &resolution.signing_input(), &resolution.signature)?;
        }
        (OrderAuditResult::Resolved { by: OrderResolvedBy::User, .. }, None) => return Err(ApiError::invalid_request("사용자 확정에는 기기 서명이 필요합니다")),
        (_, Some(_)) => return Err(ApiError::invalid_request("기기 서명은 사용자 확정에만 붙입니다")),
        (_, None) => {}
    }
    let device_key = record.device_key.map(|key| key.fingerprint());
    match state.store.record_order_result(record.account, device_key, &request.idempotency_key, request.result, state.clock.now_ms()).await? {
        OrderResultOutcome::Recorded => Ok(StatusCode::NO_CONTENT),
        OrderResultOutcome::NotFound => Err(ApiError::order_intent_not_found()),
        OrderResultOutcome::Conflict => Err(ApiError::result_conflict()),
    }
}

async fn switch(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match switch_inner(&state, &headers, &body).await {
        Ok(status) => status.into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn switch_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<StatusCode, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    let switch: SignedOrderSwitch = parse_body(body)?;
    let device_key = session_device_key(&record)?;
    check_signature(state, device_key, switch.device_key, switch.signed_at_ms, &SignedOrderSwitch::signing_input(switch.enabled, switch.signed_at_ms), &switch.signature)?;
    state.store.append_audit(record.account, state.clock.now_ms(), Some(device_key.fingerprint()), AuditEvent::OrderSwitch { enabled: switch.enabled }).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unresolved(State(state): Shared, headers: HeaderMap) -> Response {
    let response = match unresolved_inner(&state, &headers).await {
        Ok(list) => Json(list).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn unresolved_inner(state: &AppState, headers: &HeaderMap) -> Result<OrderIntentOpenList, ApiError> {
    state.require_optional_app_or_vault_origin(headers)?;
    let (_, record) = state.session(headers).await?;
    let now_ms = state.clock.now_ms();
    let events = scan_order_events(state, record.account, now_ms).await?;
    Ok(open_order_intent_list(events.iter().map(|(at_ms, event)| (*at_ms, event)), now_ms))
}
