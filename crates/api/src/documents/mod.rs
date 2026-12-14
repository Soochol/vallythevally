mod decide;

pub use decide::{Decision, DocumentMeta, DocumentRow, Mutation, decide, needs_current_body, recreated_above};

use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::store::{ChangeSubscription, DocumentOutcome};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use contract::accumulate::{AccumulateRuleError, SignedAccumulateRule};
use contract::documents::{DocumentChange, DocumentChanges, DocumentConflict, DocumentDelete, DocumentKind, DocumentWrite, DrawingPatch, MAX_CHANGES_PAGE, StoredDocument};
use contract::ticket::AccountId;
use futures_util::Stream;
use serde::Deserialize;
use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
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
    state.admit_write(session.account, crate::admission::AccountWrite::Document)?;
    let mutation = mutation()?;
    if let Mutation::Put { body, .. } = &mutation {
        match kind {
            DocumentKind::AccumulateRules => verified_rule(state, session.account, id, body).await?,
            DocumentKind::HeatmapThemes => verified_heatmap_themes(body)?,
            DocumentKind::SimilarPatterns => server::shared_reads::check_similar_pattern_document(id, body).map_err(ApiError::invalid_request_message)?,
            DocumentKind::Strategies => server::shared_reads::check_strategy_document(id, body).map_err(ApiError::invalid_request_message)?,
            DocumentKind::Journal => contract::documents::check_journal_month(id, body).map(|_| ()).map_err(ApiError::invalid_request_message)?,
            _ => {}
        }
    }
    Ok(match state.store.mutate_document(session.account, kind, id, mutation, state.clock.now_ms()).await? {
        DocumentOutcome::Written(document) => Json(document).into_response(),
        DocumentOutcome::Conflict(latest) => (StatusCode::CONFLICT, Json(DocumentConflict { code: "version_conflict".to_owned(), latest })).into_response(),
        DocumentOutcome::Gone => (StatusCode::CONFLICT, Json(DocumentConflict { code: "document_gone".to_owned(), latest: None })).into_response(),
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

async fn verified_rule(state: &AppState, account: AccountId, id: &str, body: &serde_json::Value) -> Result<(), ApiError> {
    let signed: SignedAccumulateRule = serde_json::from_value(body.clone()).map_err(|_| ApiError::invalid_request("모으기 규칙 형식이 맞지 않습니다"))?;
    let refuse = |error: AccumulateRuleError| ApiError::invalid_request(error.message());
    if signed.rule.id.as_str() != id {
        return Err(refuse(AccumulateRuleError::WrongId));
    }
    let key = state.store.device_key(account, signed.device_key).await?.ok_or_else(ApiError::device_key_required)?;
    signed.verify(&key).map_err(refuse)
}

fn verified_heatmap_themes(body: &serde_json::Value) -> Result<(), ApiError> {
    let themes: browser_contract::HeatmapThemes = serde_json::from_value(body.clone()).map_err(|_| ApiError::invalid_request("히트맵 테마 형식이 맞지 않습니다"))?;
    crate::heatmap_catalog::check_heatmap_themes(&themes)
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

pub const SESSION_RECHECK: Duration = Duration::from_secs(30);

struct Feed {
    state: Arc<AppState>,
    session: String,
    account: AccountId,
    receiver: ChangeSubscription,
    recheck: tokio::time::Interval,
    pending: VecDeque<DocumentChange>,
    last: i64,
    resync_head: Option<i64>,
    ended: bool,
    shutdown: tokio::sync::watch::Receiver<bool>,
}

fn session_recheck() -> tokio::time::Interval {
    let mut interval = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_RECHECK, SESSION_RECHECK);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    interval
}

async fn stopping(shutdown: &mut tokio::sync::watch::Receiver<bool>) {
    if shutdown.wait_for(|stop| *stop).await.is_err() {
        std::future::pending::<()>().await;
    }
}

enum Wake {
    Signal(Result<DocumentChange, RecvError>),
    Recheck,
    Stop,
}

async fn wake(receiver: &mut ChangeSubscription, recheck: &mut tokio::time::Interval, shutdown: &mut tokio::sync::watch::Receiver<bool>) -> Wake {
    tokio::select! {
        biased;
        () = stopping(shutdown) => Wake::Stop,
        _ = recheck.tick() => Wake::Recheck,
        signal = receiver.recv() => Wake::Signal(signal),
    }
}

impl Feed {
    async fn catch_up(&mut self) -> Result<(), sqlx::Error> {
        let mut cursor = self.last;
        loop {
            let page = self.state.store.changes(self.account, cursor, MAX_CHANGES_PAGE).await?;
            if page.resync {
                self.pending.clear();
                self.last = page.head;
                self.resync_head = Some(page.head);
                return Ok(());
            }
            cursor = page.cursor;
            self.last = self.last.min(page.head);
            self.pending.extend(page.changes);
            if !page.more {
                return Ok(());
            }
        }
    }

    async fn session_alive(&self) -> bool {
        matches!(self.state.store.touch_session(&self.session, self.state.clock.now_secs()).await, Ok(Some(record)) if record.account == self.account)
    }

    async fn next(mut self) -> Option<(Result<Event, Infallible>, Feed)> {
        loop {
            if *self.shutdown.borrow() || self.ended {
                return None;
            }
            if let Some(head) = self.resync_head.take() {
                self.ended = true;
                let event = Event::default().id(head.to_string()).event("resync").data("{}");
                return Some((Ok(event), self));
            }
            if let Some(change) = self.pending.pop_front() {
                if change.seq <= self.last {
                    continue;
                }
                if !self.session_alive().await {
                    return None;
                }
                self.last = change.seq;
                let event = Event::default().id(change.seq.to_string()).event("change").json_data(&change).ok()?;
                return Some((Ok(event), self));
            }
            let signal = match wake(&mut self.receiver, &mut self.recheck, &mut self.shutdown).await {
                Wake::Stop => return None,
                Wake::Recheck => {
                    if !self.session_alive().await {
                        return None;
                    }
                    continue;
                }
                Wake::Signal(signal) => signal,
            };
            match signal {
                Ok(change) => {
                    if change.seq > self.last + 1 {
                        self.catch_up().await.ok()?;
                    } else {
                        self.pending.push_back(change);
                    }
                }
                Err(RecvError::Lagged(_)) => self.catch_up().await.ok()?,
                Err(RecvError::Closed) => return None,
            }
        }
    }
}

async fn events(State(state): Shared, Query(query): Query<EventsQuery>, headers: HeaderMap) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let (token, session) = state.session(&headers).await?;
    let resume = headers.get("last-event-id").and_then(|value| value.to_str().ok()).and_then(|value| value.parse().ok());
    let receiver = state.store.subscribe_changes(session.account);
    let mut feed = Feed { state: state.clone(), session: token, account: session.account, receiver, recheck: session_recheck(), pending: VecDeque::new(), resync_head: None, ended: false, last: resume.or(query.after).unwrap_or(0), shutdown: state.shutdown.clone() };
    feed.catch_up().await?;
    Ok(Sse::new(futures_util::stream::unfold(feed, Feed::next)).keep_alive(KeepAlive::default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{AccountChange, ChangeHub};

    const TEST_ACCOUNT: AccountId = AccountId::from_bytes([1; 16]);

    fn sample_change(seq: i64) -> AccountChange {
        AccountChange {
            account: TEST_ACCOUNT,
            change: DocumentChange { seq, kind: DocumentKind::Layouts, id: "a".to_owned(), version: seq, deleted: false },
        }
    }

    #[tokio::test(start_paused = true)]
    async fn recheck_fires_twice_in_sixty_seconds_even_with_frequent_signals() {
        let hub = ChangeHub::default();
        let mut rx = hub.subscribe(TEST_ACCOUNT);
        let (stop, mut shutdown) = tokio::sync::watch::channel(false);
        let mut recheck = session_recheck();
        let task = tokio::spawn(async move {
            let mut rechecks = 0usize;
            let mut signals = 0usize;
            loop {
                match wake(&mut rx, &mut recheck, &mut shutdown).await {
                    Wake::Recheck => rechecks += 1,
                    Wake::Signal(Ok(_)) => signals += 1,
                    Wake::Signal(Err(_)) => panic!("채널이 닫히지 않아야 한다"),
                    Wake::Stop => return (rechecks, signals),
                }
            }
        });
        for seq in 1..=6 {
            tokio::time::sleep(Duration::from_secs(10)).await;
            hub.announce(sample_change(seq));
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
        stop.send(true).unwrap();
        let (rechecks, signals) = task.await.unwrap();
        assert_eq!((rechecks, signals), (2, 6));
    }

    #[tokio::test(start_paused = true)]
    async fn recheck_precedes_queued_signal_when_due() {
        let hub = ChangeHub::default();
        let mut rx = hub.subscribe(TEST_ACCOUNT);
        let (_stop, mut shutdown) = tokio::sync::watch::channel(false);
        let mut recheck = session_recheck();
        tokio::time::advance(SESSION_RECHECK).await;
        hub.announce(sample_change(1));
        assert!(matches!(wake(&mut rx, &mut recheck, &mut shutdown).await, Wake::Recheck));
        assert!(matches!(wake(&mut rx, &mut recheck, &mut shutdown).await, Wake::Signal(Ok(_))));
    }

    #[tokio::test(start_paused = true)]
    async fn shutdown_precedes_due_recheck_and_queued_signal() {
        let hub = ChangeHub::default();
        let mut rx = hub.subscribe(TEST_ACCOUNT);
        let (stop, mut shutdown) = tokio::sync::watch::channel(false);
        let mut recheck = session_recheck();
        tokio::time::advance(SESSION_RECHECK).await;
        hub.announce(sample_change(1));
        stop.send(true).unwrap();
        assert!(matches!(wake(&mut rx, &mut recheck, &mut shutdown).await, Wake::Stop));
    }
}
