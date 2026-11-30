mod decide;

pub use decide::{Decision, DocumentRow, Mutation, decide};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{AccountChange, DocumentOutcome, Store};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use contract::documents::{DocumentChange, DocumentChanges, DocumentConflict, DocumentDelete, DocumentKind, DocumentWrite, DrawingPatch, MAX_CHANGES_PAGE, StoredDocument};
use contract::ticket::AccountId;
use futures_util::Stream;
use serde::Deserialize;
use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

pub const DOCUMENT_BODY_LIMIT: usize = 1024 * 1024 + 64 * 1024;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/documents/{kind}", get(list))
        .route("/v1/documents/{kind}/{id}", get(read).put(write).delete(remove).patch(patch))
        .route("/v1/document-changes", get(changes))
        .route("/v1/document-events", get(events))
        .layer(DefaultBodyLimit::max(DOCUMENT_BODY_LIMIT))
}

fn kind_of(raw: &str) -> Result<DocumentKind, ApiError> {
    DocumentKind::parse(raw).ok_or_else(ApiError::not_found)
}

fn key_of(raw_kind: &str, id: &str) -> Result<DocumentKind, ApiError> {
    let kind = kind_of(raw_kind)?;
    if !kind.accepts_id(id) {
        return Err(ApiError::invalid_request("문서 id 형식이 맞지 않습니다"));
    }
    Ok(kind)
}

async fn list(State(state): Shared, Path(kind): Path<String>, headers: HeaderMap) -> Result<Json<Vec<StoredDocument>>, ApiError> {
    let kind = kind_of(&kind)?;
    let (_, session) = state.session(&headers).await?;
    Ok(Json(state.store.documents(session.account, kind).await?))
}

async fn read(State(state): Shared, Path((kind, id)): Path<(String, String)>, headers: HeaderMap) -> Result<Json<StoredDocument>, ApiError> {
    let kind = key_of(&kind, &id)?;
    let (_, session) = state.session(&headers).await?;
    state.store.document(session.account, kind, &id).await?.map(Json).ok_or_else(ApiError::document_not_found)
}

async fn mutate(state: &AppState, headers: &HeaderMap, kind: &str, id: &str, mutation: impl FnOnce() -> Result<Mutation, ApiError>) -> Result<Response, ApiError> {
    state.require_same_origin_json(headers)?;
    let kind = key_of(kind, id)?;
    let (_, session) = state.session(headers).await?;
    let mutation = mutation()?;
    Ok(match state.store.mutate_document(session.account, kind, id, mutation, state.clock.now_ms()).await? {
        DocumentOutcome::Written(document) => Json(document).into_response(),
        DocumentOutcome::Conflict(latest) => (StatusCode::CONFLICT, Json(DocumentConflict { code: "version_conflict".to_owned(), latest })).into_response(),
        DocumentOutcome::NotFound => ApiError::document_not_found().into_response(),
        DocumentOutcome::Invalid(reason) => ApiError::invalid_request(reason).into_response(),
        DocumentOutcome::AccountFull => ApiError::account_documents_full().into_response(),
    })
}

async fn write(State(state): Shared, Path((kind, id)): Path<(String, String)>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    mutate(&state, &headers, &kind, &id, || {
        let request: DocumentWrite = parse_body(&body)?;
        Ok(Mutation::Put { read_version: request.read_version, body: request.body })
    })
    .await
}

async fn remove(State(state): Shared, Path((kind, id)): Path<(String, String)>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    mutate(&state, &headers, &kind, &id, || {
        let request: DocumentDelete = parse_body(&body)?;
        Ok(Mutation::Delete { read_version: request.read_version })
    })
    .await
}

async fn patch(State(state): Shared, Path((kind, id)): Path<(String, String)>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    mutate(&state, &headers, &kind, &id, || {
        let request: DrawingPatch = parse_body(&body)?;
        Ok(Mutation::Patch { base_version: request.base_version, ops: request.ops })
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangesQuery {
    #[serde(default)]
    after: i64,
    limit: Option<usize>,
}

async fn changes(State(state): Shared, Query(query): Query<ChangesQuery>, headers: HeaderMap) -> Result<Json<DocumentChanges>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let limit = query.limit.unwrap_or(MAX_CHANGES_PAGE).clamp(1, MAX_CHANGES_PAGE);
    Ok(Json(state.store.changes(session.account, query.after, limit).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EventsQuery {
    after: Option<i64>,
}

struct Feed {
    store: Store,
    account: AccountId,
    receiver: broadcast::Receiver<AccountChange>,
    pending: VecDeque<DocumentChange>,
    last: i64,
}

impl Feed {
    async fn catch_up(&mut self) -> Result<(), sqlx::Error> {
        let mut cursor = self.last;
        loop {
            let page = self.store.changes(self.account, cursor, MAX_CHANGES_PAGE).await?;
            cursor = page.cursor;
            self.pending.extend(page.changes);
            if !page.more {
                return Ok(());
            }
        }
    }

    async fn next(mut self) -> Option<(Result<Event, Infallible>, Feed)> {
        loop {
            if let Some(change) = self.pending.pop_front() {
                if change.seq <= self.last {
                    continue;
                }
                self.last = change.seq;
                let event = Event::default().id(change.seq.to_string()).event("change").json_data(&change).ok()?;
                return Some((Ok(event), self));
            }
            match self.receiver.recv().await {
                Ok(AccountChange { account, change }) if account == self.account => self.pending.push_back(change),
                Ok(_) => {}
                Err(RecvError::Lagged(_)) => self.catch_up().await.ok()?,
                Err(RecvError::Closed) => return None,
            }
        }
    }
}

async fn events(State(state): Shared, Query(query): Query<EventsQuery>, headers: HeaderMap) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let resume = headers.get("last-event-id").and_then(|value| value.to_str().ok()).and_then(|value| value.parse().ok());
    let receiver = state.store.subscribe_changes();
    let mut feed = Feed { store: state.store.clone(), account: session.account, receiver, pending: VecDeque::new(), last: query.after.or(resume).unwrap_or(0) };
    feed.catch_up().await?;
    Ok(Sse::new(futures_util::stream::unfold(feed, Feed::next)).keep_alive(KeepAlive::default()))
}
