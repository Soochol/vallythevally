use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::header::{AUTHORIZATION, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use contract::heatmap_catalog::{CatalogConflict, CatalogTheme, HeatmapCatalog, HeatmapCatalogPublish, MAX_CATALOG_BODY_BYTES, MAX_CATALOG_NOTE_CHARS};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{CatalogPublishOutcome, CatalogPublisher};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/heatmap/catalog", get(read_public).put(publish_public))
        .route("/internal/v1/heatmap/catalog", get(read_internal).put(publish_internal))
        .layer(DefaultBodyLimit::max(MAX_CATALOG_BODY_BYTES))
}

fn etag_text(version: i64) -> String {
    format!("\"c{version}\"")
}

fn etag_header(version: i64) -> HeaderValue {
    HeaderValue::from_str(&etag_text(version)).expect("카탈로그 ETag는 ASCII다")
}

fn etag_matches(headers: &HeaderMap, current: &str) -> bool {
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(','))
        .map(str::trim)
        .any(|tag| tag == "*" || tag == current || tag.strip_prefix("W/") == Some(current))
}

fn catalog_response(headers: &HeaderMap, catalog: HeatmapCatalog) -> Response {
    let etag = etag_text(catalog.version);
    let header = etag_header(catalog.version);
    if etag_matches(headers, &etag) {
        return (StatusCode::NOT_MODIFIED, [(ETAG, header)]).into_response();
    }
    (StatusCode::OK, [(ETAG, header)], Json(catalog)).into_response()
}

fn normalize_note(note: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(note) = note else { return Ok(None) };
    let trimmed = note.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_CATALOG_NOTE_CHARS {
        return Err(ApiError::invalid_request("메모는 40자까지입니다"));
    }
    Ok(Some(trimmed.to_owned()))
}

pub(crate) async fn check_heatmap_themes(themes: &server::api::HeatmapThemes) -> Result<(), ApiError> {
    let Err(failure) = server::shared_reads::check_heatmap_themes(themes) else { return Ok(()) };
    let message = axum::body::to_bytes(failure.into_response().into_body(), 8192)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice::<server::api::ApiError>(&bytes).ok())
        .map(|body| body.error.message);
    Err(match message {
        Some(message) => ApiError::invalid_request_message(message),
        None => ApiError::invalid_request("히트맵 테마 형식이 맞지 않습니다"),
    })
}

async fn check_catalog_themes(themes: &[CatalogTheme]) -> Result<(), ApiError> {
    let wrapped = server::api::HeatmapThemes {
        themes: themes
            .iter()
            .map(|theme| server::api::HeatmapTheme {
                id: theme.id.clone(),
                name: theme.name.clone(),
                symbols: theme.symbols.iter().map(|code| server::api::SymbolCode(code.as_str().to_owned())).collect(),
            })
            .collect(),
        revision: server::api::Revision(0),
    };
    check_heatmap_themes(&wrapped).await
}

fn require_catalog_token(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let Some(expected) = state.catalog_token() else { return Err(ApiError::not_found()) };
    if !service_env::bearer_matches(headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()), expected.expose()) {
        return Err(ApiError::unauthorized());
    }
    Ok(())
}

async fn publish(state: &AppState, body: &Bytes, publisher: CatalogPublisher) -> Result<Response, ApiError> {
    let request: HeatmapCatalogPublish = parse_body(body)?;
    if request.base_version < 0 {
        return Err(ApiError::invalid_request("기준 버전은 0 이상이어야 합니다"));
    }
    let note = normalize_note(request.note)?;
    check_catalog_themes(&request.themes).await?;
    let now_ms = state.clock.now_ms();
    match state.store.publish_heatmap_catalog(request.base_version, request.themes, note, publisher, now_ms).await? {
        CatalogPublishOutcome::Published(catalog) => Ok((StatusCode::OK, [(ETAG, etag_header(catalog.version))], Json(catalog)).into_response()),
        CatalogPublishOutcome::Conflict(latest) => Ok((StatusCode::CONFLICT, Json(CatalogConflict { code: "version_conflict".to_owned(), latest })).into_response()),
    }
}

async fn read_public(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    let (_, _) = state.session(&headers).await?;
    Ok(catalog_response(&headers, state.store.heatmap_catalog().await?))
}

async fn publish_public(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    if !state.is_catalog_editor(session.account) {
        return Err(ApiError::catalog_forbidden());
    }
    publish(&state, &body, CatalogPublisher::Session { account: session.account, device_key: session.device_key.map(|key| key.fingerprint()) }).await
}

async fn read_internal(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    require_catalog_token(&state, &headers)?;
    Ok(catalog_response(&headers, state.store.heatmap_catalog().await?))
}

async fn publish_internal(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    require_catalog_token(&state, &headers)?;
    publish(&state, &body, CatalogPublisher::Cli).await
}
