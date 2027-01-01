use super::model::{
    OpsReleaseNotesResponse, ReleaseImageResponse, ReleaseMarkRequest, ReleaseNoteWrite, ReleaseNotesResponse, ReleaseVersion, clean_items,
};
use super::store::{self, FirstState, NoteChange};
use crate::app::{AppState, Shared, parse_body};
use crate::community::image::{ImageError, ImageFormat, sanitize_image};
use crate::error::ApiError;
use crate::heatmap_catalog::require_catalog_token;
use crate::store::SessionRecord;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, HeaderName};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use std::sync::Arc;

const IMAGE_BODY_LIMIT: usize = 6 * 1024 * 1024;
const JSON_BODY_LIMIT: usize = 64 * 1024;
const X_CONTENT_TYPE_OPTIONS: HeaderName = HeaderName::from_static("x-content-type-options");

pub(crate) fn routes() -> Router<Arc<AppState>> {
    let images = Router::new()
        .route("/v1/ops/release-notes/images", post(upload_image))
        .route("/internal/v1/release-notes/images", post(add_image))
        .layer(DefaultBodyLimit::max(IMAGE_BODY_LIMIT));
    Router::new()
        .route("/v1/release-notes", get(list))
        .route("/v1/release-notes/marks", post(mark))
        .route("/v1/release-notes/images/{id}", get(read_image))
        .route("/v1/ops/release-notes", get(ops_list))
        .route("/v1/ops/release-notes/{version}", put(ops_save).delete(ops_delete))
        .route("/v1/ops/release-notes/{version}/publish", post(ops_publish))
        .route("/v1/ops/release-notes/{version}/retract", post(ops_retract))
        .route("/internal/v1/release-notes/{version}/draft", put(add_draft))
        .route("/internal/v1/release-notes/{version}/publish", put(add_published))
        .layer(DefaultBodyLimit::max(JSON_BODY_LIMIT))
        .merge(images)
}

fn version_of(text: &str) -> Result<ReleaseVersion, ApiError> {
    ReleaseVersion::parse(text).ok_or_else(|| ApiError::invalid_request("버전은 2027.1.2 또는 2027.1.2.2처럼 적어야 합니다"))
}

async fn operator(state: &AppState, headers: &HeaderMap) -> Result<SessionRecord, ApiError> {
    let (_, session) = state.session(headers).await?;
    if !state.roles().is_operator(session.account) {
        return Err(ApiError::operator_forbidden());
    }
    Ok(session)
}

fn answer(change: NoteChange) -> Result<StatusCode, ApiError> {
    match change {
        NoteChange::Done => Ok(StatusCode::NO_CONTENT),
        NoteChange::NotFound => Err(ApiError::not_found()),
        NoteChange::Empty => Err(ApiError::invalid_request("내용이 하나 이상 있어야 올릴 수 있습니다")),
        NoteChange::Published => Err(ApiError::conflict("already_published", "이미 올린 글입니다")),
    }
}

async fn list(State(state): Shared, headers: HeaderMap) -> Result<Json<ReleaseNotesResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let releases = store::published(&state.store).await?;
    let marks = store::marks(&state.store, session.account).await?;
    Ok(Json(ReleaseNotesResponse { releases, read_through_ms: marks.read_through_ms, popup_through_ms: marks.popup_through_ms }))
}

async fn mark(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    let (_, session) = state.session(&headers).await?;
    state.require_same_origin_json(&headers)?;
    let request: ReleaseMarkRequest = parse_body(&body)?;
    store::mark(&state.store, session.account, request.mark, request.through_ms.clamp(0, state.clock.now_ms())).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn read_image(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    state.session(&headers).await?;
    let (mime, bytes) = store::image(&state.store, &id).await?.ok_or_else(ApiError::not_found)?;
    let mime = HeaderValue::from_str(&mime).map_err(|_| ApiError::internal())?;
    Ok((
        StatusCode::OK,
        [
            (CONTENT_TYPE, mime),
            (X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
            (CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable")),
        ],
        bytes,
    )
        .into_response())
}

async fn ops_list(State(state): Shared, headers: HeaderMap) -> Result<Json<OpsReleaseNotesResponse>, ApiError> {
    operator(&state, &headers).await?;
    Ok(Json(OpsReleaseNotesResponse { releases: store::all(&state.store).await? }))
}

async fn ops_save(State(state): Shared, Path(version): Path<String>, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    operator(&state, &headers).await?;
    state.require_same_origin_json(&headers)?;
    let version = version_of(&version)?;
    let request: ReleaseNoteWrite = parse_body(&body)?;
    let items = clean_items(request.items).map_err(ApiError::invalid_request)?;
    store::save(&state.store, version, request.big, items, state.clock.now_ms()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ops_delete(State(state): Shared, Path(version): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    operator(&state, &headers).await?;
    state.require_same_origin(&headers)?;
    answer(store::delete_draft(&state.store, version_of(&version)?).await?)
}

async fn ops_publish(State(state): Shared, Path(version): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let session = operator(&state, &headers).await?;
    state.require_same_origin_json(&headers)?;
    let version = version_of(&version)?;
    tracing::info!(version = version.text, "업데이트 글 올림");
    answer(store::publish(&state.store, version, session.account, state.clock.now_ms()).await?)
}

async fn ops_retract(State(state): Shared, Path(version): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    operator(&state, &headers).await?;
    state.require_same_origin_json(&headers)?;
    answer(store::retract(&state.store, version_of(&version)?).await?)
}

async fn upload_image(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<ReleaseImageResponse>), ApiError> {
    operator(&state, &headers).await?;
    state.require_same_origin(&headers)?;
    keep_image(&state, &headers, &body).await
}

async fn add_image(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<ReleaseImageResponse>), ApiError> {
    require_catalog_token(&state, &headers)?;
    keep_image(&state, &headers, &body).await
}

async fn keep_image(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<(StatusCode, Json<ReleaseImageResponse>), ApiError> {
    let format = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(ImageFormat::from_content_type)
        .ok_or_else(ApiError::unsupported_image_type)?;
    let clean = sanitize_image(format, body).map_err(|error| match error {
        ImageError::TooLarge => ApiError::payload_too_large("이미지는 5MiB 이하여야 합니다"),
        ImageError::Invalid(reason) => ApiError::invalid_request(reason),
    })?;
    let id = store::save_image(&state.store, clean.format.mime(), clean.bytes, state.clock.now_ms()).await?;
    Ok((StatusCode::CREATED, Json(ReleaseImageResponse { id })))
}

async fn add_draft(State(state): Shared, Path(version): Path<String>, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    add_from_deploy(&state, &version, &headers, &body, FirstState::Draft).await
}

async fn add_published(State(state): Shared, Path(version): Path<String>, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    add_from_deploy(&state, &version, &headers, &body, FirstState::Published).await
}

async fn add_from_deploy(state: &AppState, version: &str, headers: &HeaderMap, body: &Bytes, first: FirstState) -> Result<StatusCode, ApiError> {
    require_catalog_token(state, headers)?;
    let version = version_of(version)?;
    let request: ReleaseNoteWrite = parse_body(body)?;
    let items = clean_items(request.items).map_err(ApiError::invalid_request)?;
    if first == FirstState::Published && items.is_empty() {
        return answer(NoteChange::Empty);
    }
    let added = store::add(&state.store, version, request.big, items, first, state.clock.now_ms()).await?;
    Ok(if added { StatusCode::CREATED } else { StatusCode::OK })
}
