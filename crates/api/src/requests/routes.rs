use super::model::{
    CreateMessagePayload, CreateRequestPayload, MyRequestListResponse, OpsRequestFilter, OpsRequestListResponse, OpsRequestSummaryResponse, RequestDetailView, RequestImageView,
    UpdateOpsRequestStatusPayload,
};
use super::policy::{DEFAULT_USER_AUTHOR_NAME, REQUEST_RATE_LIMIT_MESSAGE, validate_body, validate_create_request};
use super::store::{self, RequestWriteError};
use crate::app::{AppState, Shared, parse_body};
use crate::community::image::{ImageError, ImageFormat, sanitize_image};
use crate::error::ApiError;
use crate::store::SessionRecord;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::header::{CONTENT_TYPE, HeaderName};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use std::sync::Arc;

const IMAGE_UPLOAD_BODY_LIMIT: usize = 6 * 1024 * 1024;
const REQUEST_JSON_BODY_LIMIT: usize = 64 * 1024;
const X_CONTENT_TYPE_OPTIONS: HeaderName = HeaderName::from_static("x-content-type-options");

pub(crate) fn routes() -> Router<Arc<AppState>> {
    let image_uploads = Router::new()
        .route("/v1/requests/images", post(upload_image))
        .layer(DefaultBodyLimit::max(IMAGE_UPLOAD_BODY_LIMIT));

    let requests = Router::new()
        .route("/v1/requests", get(list_my_requests).post(create_request))
        .route("/v1/requests/images/{id}", get(get_image))
        .route("/v1/requests/{id}", get(get_my_request).delete(delete_my_request))
        .route("/v1/requests/{id}/read", post(mark_my_request_read))
        .route("/v1/requests/{id}/messages", post(append_my_message))
        .route("/v1/ops/requests", get(ops_list_requests))
        .route("/v1/ops/requests/summary", get(ops_summary))
        .route("/v1/ops/requests/{id}", get(ops_get_request))
        .route("/v1/ops/requests/{id}/replies", post(ops_reply_request))
        .route("/v1/ops/requests/{id}/status", post(ops_update_status).patch(ops_update_status))
        .layer(DefaultBodyLimit::max(REQUEST_JSON_BODY_LIMIT));

    requests.merge(image_uploads)
}

fn map_write_error(error: RequestWriteError) -> ApiError {
    match error {
        RequestWriteError::NotFound => ApiError::not_found(),
        RequestWriteError::Invalid(message) => ApiError::invalid_request(message),
        RequestWriteError::RateLimited { wait_ms } => ApiError::too_many_requests_with_message(wait_ms, REQUEST_RATE_LIMIT_MESSAGE),
        RequestWriteError::Database(db) => ApiError::from(db),
    }
}

fn resolve_author_name(record: &SessionRecord) -> String {
    record
        .profile
        .nickname
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(DEFAULT_USER_AUTHOR_NAME)
        .to_owned()
}

fn require_operator_role(state: &AppState, session: &SessionRecord) -> Result<(), ApiError> {
    if !state.roles().is_operator(session.account) {
        return Err(ApiError::operator_forbidden());
    }
    Ok(())
}

async fn upload_image(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<RequestImageView>), ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin(&headers)?;
    let content_type = headers.get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).ok_or_else(ApiError::unsupported_image_type)?;
    let format = ImageFormat::from_content_type(content_type).ok_or_else(ApiError::unsupported_image_type)?;
    let clean = sanitize_image(format, &body).map_err(|error| match error {
        ImageError::TooLarge => ApiError::payload_too_large("이미지는 5MiB 이하여야 합니다"),
        ImageError::Invalid(reason) => ApiError::invalid_request(reason),
    })?;
    let stored = store::store_request_image(&state.store, session.account, clean.format.mime(), clean.bytes, clean.width, clean.height, state.clock.now_ms()).await?;
    Ok((StatusCode::CREATED, Json(stored)))
}

async fn get_image(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let is_operator = state.roles().is_operator(session.account);
    let (mime, bytes) = store::load_request_image(&state.store, &id, session.account, is_operator)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let mime_header = HeaderValue::from_str(&mime).map_err(|_| ApiError::internal())?;
    Ok((StatusCode::OK, [(CONTENT_TYPE, mime_header), (X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"))], bytes).into_response())
}

async fn list_my_requests(State(state): Shared, headers: HeaderMap) -> Result<Json<MyRequestListResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let list = store::list_my_requests(&state.store, session.account).await?;
    Ok(Json(list))
}

async fn create_request(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<RequestDetailView>), ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    let payload: CreateRequestPayload = parse_body(&body)?;
    let validated = validate_create_request(payload).map_err(ApiError::invalid_request)?;
    let author_name = resolve_author_name(&session);
    let created = store::create_request(&state.store, session.account, author_name, validated, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn get_my_request(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<RequestDetailView>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let detail = store::get_my_request(&state.store, session.account, &id).await?.ok_or_else(ApiError::not_found)?;
    Ok(Json(detail))
}

async fn mark_my_request_read(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    store::mark_my_request_read(&state.store, session.account, id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn append_my_message(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<RequestDetailView>), ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    let payload: CreateMessagePayload = parse_body(&body)?;
    let clean_body = validate_body(&payload.body).map_err(ApiError::invalid_request)?;
    let author_name = resolve_author_name(&session);
    let updated = store::append_user_message(&state.store, session.account, author_name, id, clean_body, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok((StatusCode::CREATED, Json(updated)))
}

async fn delete_my_request(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    store::delete_my_request(&state.store, session.account, id).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpsRequestsQuery {
    filter: Option<String>,
}

async fn ops_list_requests(State(state): Shared, Query(query): Query<OpsRequestsQuery>, headers: HeaderMap) -> Result<Json<OpsRequestListResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    require_operator_role(&state, &session)?;
    let filter = match query.filter.as_deref() {
        None | Some("") => OpsRequestFilter::Todo,
        Some(raw) => OpsRequestFilter::parse(raw).ok_or_else(|| ApiError::invalid_request("알 수 없는 요청 필터입니다"))?,
    };
    let list = store::ops_list_requests(&state.store, filter).await?;
    Ok(Json(list))
}

async fn ops_summary(State(state): Shared, headers: HeaderMap) -> Result<Json<OpsRequestSummaryResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    require_operator_role(&state, &session)?;
    let summary = store::ops_summary(&state.store).await?;
    Ok(Json(summary))
}

async fn ops_get_request(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<RequestDetailView>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    require_operator_role(&state, &session)?;
    let detail = store::ops_get_request(&state.store, &id).await?.ok_or_else(ApiError::not_found)?;
    Ok(Json(detail))
}

async fn ops_reply_request(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<RequestDetailView>), ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    require_operator_role(&state, &session)?;
    let payload: CreateMessagePayload = parse_body(&body)?;
    let clean_body = validate_body(&payload.body).map_err(ApiError::invalid_request)?;
    let (detail, live_record) = store::ops_reply_request(&state.store, session.account, id, clean_body, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    state.live_hub.publish(live_record);
    Ok((StatusCode::CREATED, Json(detail)))
}

async fn ops_update_status(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<Json<RequestDetailView>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    require_operator_role(&state, &session)?;
    let payload: UpdateOpsRequestStatusPayload = parse_body(&body)?;
    let detail = store::ops_update_status(&state.store, id, payload.action, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(Json(detail))
}
