use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::header::{AUTHORIZATION, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use contract::SymbolCode;
use contract::documents::{DocumentConflict, DocumentKind, DocumentWrite, SINGLETON_DOCUMENT_ID, StoredDocument};
use contract::heatmap_catalog::{
    CatalogConflict, CatalogReasonSource, CatalogSymbolReason, CatalogTheme, HeatmapCatalog, HeatmapCatalogChanges, HeatmapCatalogPublish, MAX_CATALOG_BODY_BYTES, MAX_CATALOG_NOTE_CHARS,
    MAX_CATALOG_REASON_CHARS, MAX_CATALOG_SOURCE_NAME_CHARS, MAX_CATALOG_SOURCE_URL_CHARS,
};
use contract::ticket::AccountId;

use crate::app::{AppState, Shared, parse_body};
use crate::documents::{DOCUMENT_BODY_LIMIT, Mutation};
use crate::error::ApiError;
use crate::store::{CatalogPublishOutcome, CatalogPublisher, DocumentOutcome};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    let workspace = Router::new()
        .route("/internal/v1/heatmap/workspace", get(read_workspace).put(write_workspace))
        .layer(DefaultBodyLimit::max(DOCUMENT_BODY_LIMIT));
    Router::new()
        .route("/v1/heatmap/catalog", get(read_public).put(publish_public))
        .route("/v1/heatmap/catalog/changes", get(read_changes))
        .route("/internal/v1/heatmap/catalog", get(read_internal).put(publish_internal))
        .layer(DefaultBodyLimit::max(MAX_CATALOG_BODY_BYTES))
        .route("/internal/v1/symbols", get(search_symbols))
        .route("/internal/v1/symbols/{code}", get(read_symbol))
        .merge(workspace)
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

pub(crate) fn check_heatmap_themes(themes: &browser_contract::HeatmapThemes) -> Result<(), ApiError> {
    server::setup_documents::check_heatmap_themes(themes)
        .map_err(|refusal| ApiError::invalid_request_message(refusal.reason()))
}

fn check_catalog_themes(themes: &[CatalogTheme]) -> Result<(), ApiError> {
    server::setup_documents::validate_heatmap_themes(
        themes.iter().map(|theme| (theme.id.as_str(), theme.name.as_str(), theme.symbols.iter().map(|code| code.as_str()))),
    )
    .map_err(|refusal| ApiError::invalid_request_message(refusal.reason()))
}

pub(crate) fn require_catalog_token(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let Some(expected) = state.catalog_token() else { return Err(ApiError::not_found()) };
    if !service_env::bearer_matches(headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()), expected.expose()) {
        return Err(ApiError::unauthorized());
    }
    Ok(())
}

fn normalize_reason_source(source: CatalogReasonSource) -> Result<CatalogReasonSource, ApiError> {
    let name = source.name.trim();
    if name.is_empty() || name.chars().any(char::is_control) || name.chars().count() > MAX_CATALOG_SOURCE_NAME_CHARS {
        return Err(ApiError::invalid_request("출처 이름은 1~40자여야 합니다"));
    }
    let raw_url = source.url.trim();
    if raw_url.is_empty() || raw_url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) || raw_url.chars().count() > MAX_CATALOG_SOURCE_URL_CHARS {
        return Err(ApiError::invalid_request("출처 URL 형식이 맞지 않습니다"));
    }
    let parsed = url::Url::parse(raw_url).map_err(|_| ApiError::invalid_request("출처 URL 형식이 맞지 않습니다"))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none_or(str::is_empty) || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ApiError::invalid_request("출처 URL은 https 주소여야 합니다"));
    }
    Ok(CatalogReasonSource { name: name.to_owned(), url: raw_url.to_owned() })
}

fn normalize_reasons(themes: &[CatalogTheme], reasons: Vec<CatalogSymbolReason>) -> Result<Vec<CatalogSymbolReason>, ApiError> {
    let members: HashSet<(&str, &str)> = themes
        .iter()
        .flat_map(|theme| theme.symbols.iter().map(move |symbol| (theme.name.as_str(), symbol.as_str())))
        .collect();
    let mut seen: HashSet<(String, SymbolCode)> = HashSet::with_capacity(reasons.len());
    let mut normalized = Vec::with_capacity(reasons.len());
    for item in reasons {
        let theme = item.theme.trim();
        if !members.contains(&(theme, item.symbol.as_str())) {
            return Err(ApiError::invalid_request("게시할 테마에 없는 종목의 사유입니다"));
        }
        if !seen.insert((theme.to_owned(), item.symbol.clone())) {
            return Err(ApiError::invalid_request("같은 종목의 사유가 중복되었습니다"));
        }
        let reason = item.reason.trim();
        if reason.is_empty() || reason.chars().any(char::is_control) || reason.chars().count() > MAX_CATALOG_REASON_CHARS {
            return Err(ApiError::invalid_request("편입 사유는 1~200자여야 합니다"));
        }
        let source = item.source.map(normalize_reason_source).transpose()?;
        normalized.push(CatalogSymbolReason { theme: theme.to_owned(), symbol: item.symbol, reason: reason.to_owned(), source });
    }
    Ok(normalized)
}

fn parse_since(query: &HashMap<String, String>) -> Result<i64, ApiError> {
    let raw = query.get("since").ok_or_else(|| ApiError::invalid_request("since 기준 버전이 필요합니다"))?;
    let since = raw.parse::<i64>().map_err(|_| ApiError::invalid_request("since는 0 이상의 정수여야 합니다"))?;
    if since < 0 {
        return Err(ApiError::invalid_request("since는 0 이상의 정수여야 합니다"));
    }
    Ok(since)
}

async fn publish(state: &AppState, body: &Bytes, publisher: CatalogPublisher) -> Result<Response, ApiError> {
    let request: HeatmapCatalogPublish = parse_body(body)?;
    if request.base_version < 0 {
        return Err(ApiError::invalid_request("기준 버전은 0 이상이어야 합니다"));
    }
    let note = normalize_note(request.note)?;
    check_catalog_themes(&request.themes)?;
    let reasons = normalize_reasons(&request.themes, request.reasons)?;
    let now_ms = state.clock.now_ms();
    match state.store.publish_heatmap_catalog(request.base_version, request.themes, note, reasons, publisher, now_ms).await? {
        CatalogPublishOutcome::Published(catalog) => Ok((StatusCode::OK, [(ETAG, etag_header(catalog.version))], Json(catalog)).into_response()),
        CatalogPublishOutcome::Conflict(latest) => Ok((StatusCode::CONFLICT, Json(CatalogConflict { code: "version_conflict".to_owned(), latest })).into_response()),
    }
}

async fn read_public(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    let (_, _) = state.session(&headers).await?;
    Ok(catalog_response(&headers, state.store.heatmap_catalog().await?))
}

async fn read_changes(State(state): Shared, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Result<Json<HeatmapCatalogChanges>, ApiError> {
    let (_, _) = state.session(&headers).await?;
    let since = parse_since(&query)?;
    Ok(Json(state.store.heatmap_catalog_changes(since).await?))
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

fn workspace_account(state: &AppState, headers: &HeaderMap) -> Result<AccountId, ApiError> {
    require_catalog_token(state, headers)?;
    state.operator_config().catalog_workspace.ok_or_else(ApiError::not_found)
}

async fn read_workspace(State(state): Shared, headers: HeaderMap) -> Result<Json<StoredDocument>, ApiError> {
    let account = workspace_account(&state, &headers)?;
    state.store.document(account, DocumentKind::HeatmapThemes, SINGLETON_DOCUMENT_ID).await?.map(Json).ok_or_else(ApiError::document_not_found)
}

async fn write_workspace(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let account = workspace_account(&state, &headers)?;
    let request: DocumentWrite = parse_body(&body)?;
    let themes: browser_contract::HeatmapThemes = serde_json::from_value(request.body.clone()).map_err(|_| ApiError::invalid_request("히트맵 테마 형식이 맞지 않습니다"))?;
    check_heatmap_themes(&themes)?;
    let mutation = Mutation::Put { read_version: request.read_version, body: request.body };
    Ok(match state.store.mutate_document(account, DocumentKind::HeatmapThemes, SINGLETON_DOCUMENT_ID, mutation, state.clock.now_ms()).await? {
        DocumentOutcome::Written(document) => Json(document).into_response(),
        DocumentOutcome::Conflict(latest) => (StatusCode::CONFLICT, Json(DocumentConflict { code: "version_conflict".to_owned(), latest })).into_response(),
        DocumentOutcome::Gone => (StatusCode::CONFLICT, Json(DocumentConflict { code: "document_gone".to_owned(), latest: None })).into_response(),
        DocumentOutcome::NotFound => ApiError::document_not_found().into_response(),
        DocumentOutcome::Invalid(reason) => ApiError::invalid_request(reason).into_response(),
        DocumentOutcome::AccountFull => ApiError::account_documents_full().into_response(),
    })
}

fn symbols_not_prepared() -> Response {
    ApiError::not_prepared("종목 사전이 아직 준비되지 않았습니다").into_response()
}

fn flat_failure(failure: server::shared_reads::ReadFailure) -> Response {
    let (status, body) = failure.into_status_and_body();
    let code = serde_json::to_value(body.code).ok().and_then(|code| code.as_str().map(str::to_owned)).unwrap_or_else(|| "internal".to_owned());
    (status, Json(contract::session::ApiErrorBody { code, message: body.message })).into_response()
}

async fn search_symbols(State(state): Shared, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Result<Response, ApiError> {
    require_catalog_token(&state, &headers)?;
    let Some(reads) = state.shared_reads() else { return Ok(symbols_not_prepared()) };
    let filter = match server::shared_reads::search_filter(&query) {
        Ok(filter) => filter,
        Err(failure) => return Ok(flat_failure(failure)),
    };
    let wanted = query.get("q").map_or("", String::as_str);
    if broker_io::market_source::normalize(wanted).is_empty() {
        return Ok(Json(Vec::<browser_contract::SymbolInfo>::new()).into_response());
    }
    Ok(match reads.directory() {
        Ok(directory) => Json(server::shared_reads::search_in(directory.as_ref(), wanted, filter)).into_response(),
        Err(failure) => flat_failure(failure),
    })
}

async fn read_symbol(State(state): Shared, headers: HeaderMap, Path(code): Path<String>) -> Result<Response, ApiError> {
    require_catalog_token(&state, &headers)?;
    let Some(reads) = state.shared_reads() else { return Ok(symbols_not_prepared()) };
    let found = server::shared_reads::parse_symbol(&code).and_then(|symbol| server::shared_reads::symbol_in(reads.directory()?.as_ref(), symbol, &code));
    Ok(match found {
        Ok(info) => Json(info).into_response(),
        Err(failure) => flat_failure(failure),
    })
}
