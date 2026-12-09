use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::audit::{AuditEvent, OrderAuditResult, OrderResolvedBy};
use contract::device::{DevicePublicKey, DeviceSignature, check_signed_at};
use contract::gateway::SignedOrderSwitch;
use contract::gateway::IdempotencyKey;
use contract::order_diagnostic::OrderDiagnosticRequest;
use contract::orders_user::{
    ORDER_BATCH_MAX, ORDER_LEDGER_RESULT_KEYS_MAX, OrderAuditResultRequest, OrderIntentBatchItem, OrderIntentBatchReply, OrderIntentLedgerReply, OrderIntentOpenList, OrderIntentReply, OrderIntentRequest, OrderIntentState, OrderLedgerRefusal, OrderLedgerSnapshot, OrderLedgerView, OrderResultBatchItem, OrderResultBatchReply, OrderResultLedgerReply, OrderSendStartRequest,
};
use contract::ticket::AccountId;
use serde::Deserialize;

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{NewOrderIntent, OrderDiagnosticOutcome, OrderIntentOutcome, OrderResultOutcome, OrderSendStartOutcome, SessionRecord};

const ORDER_BODY_LIMIT: usize = 8192;
const ORDER_BATCH_BODY_LIMIT: usize = 4 * ORDER_BODY_LIMIT;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/orders/intent", post(intent).options(preflight_post))
        .route("/v1/orders/result", post(result).options(preflight_post))
        .route("/v1/orders/send-started", post(send_started).options(preflight_post))
        .route("/v1/orders/diagnostic", post(diagnostic).options(preflight_post))
        .route("/v1/orders/switch", post(switch).options(preflight_post))
        .route("/v1/orders/unresolved", get(unresolved).options(preflight_get))
        .route("/v1/orders/ledger", get(ledger).options(preflight_get))
        .layer(DefaultBodyLimit::max(ORDER_BODY_LIMIT))
        .merge(batch_routes())
}

fn batch_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/orders/intents", post(intents).options(preflight_post))
        .route("/v1/orders/results", post(results).options(preflight_post))
        .layer(DefaultBodyLimit::max(ORDER_BATCH_BODY_LIMIT))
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

#[derive(Debug, Default, Deserialize)]
struct LedgerFlag {
    #[serde(default)]
    ledger: Option<String>,
}

impl LedgerFlag {
    fn wanted(&self) -> bool {
        self.ledger.as_deref() == Some("1")
    }
}

struct Written<T> {
    account: AccountId,
    key: IdempotencyKey,
    outcome: T,
}

fn ledger_refusal(error: &ApiError, ledger: OrderLedgerSnapshot, result: Option<OrderAuditResult>) -> Response {
    (error.status(), Json(OrderLedgerRefusal { code: error.code().to_owned(), message: error.message().to_owned(), ledger, result })).into_response()
}

async fn intent(State(state): Shared, headers: HeaderMap, Query(flag): Query<LedgerFlag>, body: Bytes) -> Response {
    let response = match intent_inner(&state, &headers, &body).await {
        Ok(written) => intent_reply(&state, written, flag.wanted()).await.unwrap_or_else(IntoResponse::into_response),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

fn intent_state(outcome: OrderIntentOutcome) -> Result<OrderIntentState, ApiError> {
    match outcome {
        OrderIntentOutcome::Recorded => Ok(OrderIntentState::Recorded),
        OrderIntentOutcome::Duplicate => Ok(OrderIntentState::Duplicate),
        OrderIntentOutcome::Conflict => Err(ApiError::idempotency_conflict()),
        OrderIntentOutcome::UnknownPending => Err(ApiError::unknown_pending()),
    }
}

async fn intent_reply(state: &AppState, written: Written<OrderIntentOutcome>, with_ledger: bool) -> Result<Response, ApiError> {
    let decided = intent_state(written.outcome);
    if !with_ledger {
        return decided.map(|state| Json(OrderIntentReply { state }).into_response());
    }
    let read = state.store.order_ledger(written.account, std::slice::from_ref(&written.key), state.clock.now_ms()).await?;
    Ok(match decided {
        Ok(intent_state) => Json(OrderIntentLedgerReply { state: intent_state, result: read.result_of(&written.key).cloned(), ledger: read.snapshot }).into_response(),
        Err(refusal) => ledger_refusal(&refusal, read.snapshot, None),
    })
}

async fn intent_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<Written<OrderIntentOutcome>, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Order)?;
    let request: OrderIntentRequest = parse_body(body)?;
    user_seat(&request)?;
    let device_key = session_device_key(&record)?;
    let intent = signed_intent(state, device_key, request)?;
    let key = intent.key.clone();
    let outcome = state.store.record_order_intent(record.account, Some(device_key.fingerprint()), intent, state.clock.now_ms()).await?;
    Ok(Written { account: record.account, key, outcome })
}

fn user_seat(request: &OrderIntentRequest) -> Result<(), ApiError> {
    if request.origin.is_user_seat() { Ok(()) } else { Err(ApiError::invalid_request("웹 또는 앱 자리만 기록할 수 있습니다")) }
}

fn signed_intent(state: &AppState, device_key: DevicePublicKey, request: OrderIntentRequest) -> Result<NewOrderIntent, ApiError> {
    let order = request.order;
    check_signature(state, device_key, order.device_key, order.signed_at_ms, &order.signing_input(), &order.signature)?;
    Ok(NewOrderIntent { key: order.idempotency_key, command: order.command, origin: request.origin })
}

fn parse_batch<T: serde::de::DeserializeOwned>(body: &Bytes) -> Result<Vec<T>, ApiError> {
    let requests: Vec<T> = parse_body(body)?;
    if requests.is_empty() || requests.len() > ORDER_BATCH_MAX {
        return Err(ApiError::invalid_request("묶음은 1건에서 20건까지입니다"));
    }
    Ok(requests)
}

async fn intents(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match intents_inner(&state, &headers, &body).await {
        Ok(reply) => Json(reply).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn intents_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<OrderIntentBatchReply, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Order)?;
    let requests: Vec<OrderIntentRequest> = parse_batch(body)?;
    let device_key = session_device_key(&record)?;
    let mut keys = Vec::with_capacity(requests.len());
    let mut accepted = Vec::with_capacity(requests.len());
    let mut screened = Vec::with_capacity(requests.len());
    for request in requests {
        keys.push(request.order.idempotency_key.clone());
        screened.push(user_seat(&request).and_then(|()| signed_intent(state, device_key, request)).map(|intent| accepted.push(intent)));
    }
    let outcomes = state.store.record_order_intents(record.account, Some(device_key.fingerprint()), accepted, state.clock.now_ms()).await?;
    let read = state.store.order_ledger(record.account, &keys, state.clock.now_ms()).await?;
    let mut outcomes = outcomes.into_iter();
    let mut items = Vec::with_capacity(keys.len());
    for (idempotency_key, screened) in keys.into_iter().zip(screened) {
        let decided = match screened {
            Ok(()) => intent_state(outcomes.next().ok_or_else(ApiError::internal)?),
            Err(refusal) => Err(refusal),
        };
        items.push(match decided {
            Ok(intent_state) => OrderIntentBatchItem::Accepted { result: read.result_of(&idempotency_key).cloned(), idempotency_key, state: intent_state },
            Err(refusal) => OrderIntentBatchItem::Refused { idempotency_key, code: refusal.code().to_owned() },
        });
    }
    Ok(OrderIntentBatchReply { items, ledger: read.snapshot })
}

async fn results(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match results_inner(&state, &headers, &body).await {
        Ok(reply) => Json(reply).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

fn batchable_result(request: &OrderAuditResultRequest) -> Result<(), ApiError> {
    match (&request.result, &request.resolution) {
        (OrderAuditResult::Resolved { by: OrderResolvedBy::User, .. }, _) | (_, Some(_)) => Err(ApiError::invalid_request("사용자 확정은 한 건씩 보냅니다")),
        _ => Ok(()),
    }
}

async fn results_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<OrderResultBatchReply, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Order)?;
    let requests: Vec<OrderAuditResultRequest> = parse_batch(body)?;
    let device_key = record.device_key.map(|key| key.fingerprint());
    let accepted: Vec<(IdempotencyKey, OrderAuditResult)> = requests.iter().filter(|request| batchable_result(request).is_ok()).map(|request| (request.idempotency_key.clone(), request.result.clone())).collect();
    let keys: Vec<IdempotencyKey> = requests.iter().map(|request| request.idempotency_key.clone()).collect();
    let outcomes = state.store.record_order_results(record.account, device_key, accepted, state.clock.now_ms()).await?;
    let read = state.store.order_ledger(record.account, &keys, state.clock.now_ms()).await?;
    let mut outcomes = outcomes.into_iter();
    let mut items = Vec::with_capacity(requests.len());
    for request in requests {
        let screened = batchable_result(&request);
        let idempotency_key = request.idempotency_key;
        let adopted = read.result_of(&idempotency_key).cloned();
        let refusal = match screened {
            Err(refusal) => Some((refusal, None)),
            Ok(()) => match outcomes.next().ok_or_else(ApiError::internal)? {
                OrderResultOutcome::Recorded => None,
                OrderResultOutcome::NotFound => Some((ApiError::order_intent_not_found(), None)),
                OrderResultOutcome::Conflict => Some((ApiError::result_conflict(), adopted.clone())),
            },
        };
        items.push(match refusal {
            None => OrderResultBatchItem::Recorded { idempotency_key, result: adopted.unwrap_or(request.result) },
            Some((refusal, result)) => OrderResultBatchItem::Refused { idempotency_key, code: refusal.code().to_owned(), result },
        });
    }
    Ok(OrderResultBatchReply { items, ledger: read.snapshot })
}

async fn result(State(state): Shared, headers: HeaderMap, Query(flag): Query<LedgerFlag>, body: Bytes) -> Response {
    let response = match result_inner(&state, &headers, &body).await {
        Ok((written, incoming)) => result_reply(&state, written, incoming, flag.wanted()).await.unwrap_or_else(IntoResponse::into_response),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn result_reply(state: &AppState, written: Written<OrderResultOutcome>, incoming: OrderAuditResult, with_ledger: bool) -> Result<Response, ApiError> {
    let refusal = match written.outcome {
        OrderResultOutcome::Recorded => None,
        OrderResultOutcome::NotFound => return Err(ApiError::order_intent_not_found()),
        OrderResultOutcome::Conflict => Some(ApiError::result_conflict()),
    };
    if !with_ledger {
        return refusal.map_or(Ok(StatusCode::NO_CONTENT.into_response()), Err);
    }
    let read = state.store.order_ledger(written.account, std::slice::from_ref(&written.key), state.clock.now_ms()).await?;
    let adopted = read.result_of(&written.key).cloned();
    Ok(match refusal {
        None => Json(OrderResultLedgerReply { result: adopted.unwrap_or(incoming), ledger: read.snapshot }).into_response(),
        Some(refusal) => ledger_refusal(&refusal, read.snapshot, adopted),
    })
}

async fn result_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<(Written<OrderResultOutcome>, OrderAuditResult), ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Order)?;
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
    let outcome = state.store.record_order_result(record.account, device_key, &request.idempotency_key, request.result.clone(), state.clock.now_ms()).await?;
    Ok((Written { account: record.account, key: request.idempotency_key, outcome }, request.result))
}

async fn send_started(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match send_started_inner(&state, &headers, &body).await {
        Ok(status) => status.into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn send_started_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<StatusCode, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    let request: OrderSendStartRequest = parse_body(body)?;
    match state.store.mark_order_send_started(record.account, &request.idempotency_key, state.clock.now_ms()).await? {
        OrderSendStartOutcome::Marked => Ok(StatusCode::NO_CONTENT),
        OrderSendStartOutcome::Closed => Err(ApiError::order_intent_closed()),
        OrderSendStartOutcome::NotFound => Err(ApiError::order_intent_not_found()),
    }
}

async fn diagnostic(State(state): Shared, headers: HeaderMap, body: Bytes) -> Response {
    let response = match diagnostic_inner(&state, &headers, &body).await {
        Ok(status) => status.into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn diagnostic_inner(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<StatusCode, ApiError> {
    state.require_app_or_vault_origin_json(headers)?;
    let (_, record) = state.session(headers).await?;
    state.admit_write(record.account, crate::admission::AccountWrite::Order)?;
    let request: OrderDiagnosticRequest = parse_body(body)?;
    let device_key = record.device_key.map(|key| key.fingerprint());
    match state.store.record_order_diagnostic(record.account, device_key, &request.idempotency_key, request.diagnostic, state.clock.now_ms()).await? {
        OrderDiagnosticOutcome::Recorded | OrderDiagnosticOutcome::Repeated => Ok(StatusCode::NO_CONTENT),
        OrderDiagnosticOutcome::NotFound => Err(ApiError::order_intent_not_found()),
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
    let read = state.store.order_ledger(record.account, &[], state.clock.now_ms()).await?;
    Ok(OrderIntentOpenList { orders: read.snapshot.open, claimed: read.snapshot.claimed })
}

#[derive(Debug, Default, Deserialize)]
struct LedgerQuery {
    #[serde(default)]
    results: Option<String>,
}

fn asked_keys(results: Option<&str>) -> Result<Vec<IdempotencyKey>, ApiError> {
    let mut keys: Vec<IdempotencyKey> = Vec::new();
    for text in results.unwrap_or_default().split(',').filter(|text| !text.is_empty()) {
        let key = IdempotencyKey::parse(text).map_err(|_| ApiError::invalid_request("멱등 키 형식이 맞지 않습니다"))?;
        if keys.contains(&key) {
            continue;
        }
        if keys.len() == ORDER_LEDGER_RESULT_KEYS_MAX {
            return Err(ApiError::invalid_request("결과를 묻는 키가 너무 많습니다"));
        }
        keys.push(key);
    }
    Ok(keys)
}

async fn ledger(State(state): Shared, headers: HeaderMap, Query(query): Query<LedgerQuery>) -> Response {
    let response = match ledger_inner(&state, &headers, &query).await {
        Ok(view) => Json(view).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

async fn ledger_inner(state: &AppState, headers: &HeaderMap, query: &LedgerQuery) -> Result<OrderLedgerView, ApiError> {
    state.require_optional_app_or_vault_origin(headers)?;
    let (_, record) = state.session(headers).await?;
    let asked = asked_keys(query.results.as_deref())?;
    let read = state.store.order_ledger(record.account, &asked, state.clock.now_ms()).await?;
    Ok(OrderLedgerView { version: read.snapshot.version, open: read.snapshot.open, claimed: read.snapshot.claimed, results: read.results })
}
