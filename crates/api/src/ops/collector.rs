use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use contract::ops::OpsSurface;
use server::api::{ApiErrorCode, UnixSeconds};
use server::shared_reads::{CollectorAskFailure, CollectorCoverage, CollectorDisk, CollectorStatusPage, DaemonJudgment, collector_failure_message, not_prepared, read_collector_coverage, read_collector_disk, read_collector_status};
use tokio::sync::Mutex;

use super::OpsRouter;
use crate::app::{AppState, Shared, retry_later};
use crate::clock::Clock;

pub const OPS_COLLECTOR_STATUS_CACHE_MS: i64 = 5_000;
pub const OPS_COLLECTOR_FILES_CACHE_MS: i64 = 30_000;
const SOCKET_TIMEOUT: Duration = Duration::from_secs(2);
const FAILURE_CACHE_MS: i64 = 5_000;

struct Unavailable {
    failure: CollectorAskFailure,
    retry_at_ms: i64,
}

struct Reused<T> {
    entry: Mutex<Option<(i64, Result<T, CollectorAskFailure>)>>,
    ttl_ms: i64,
}

impl<T: Clone> Reused<T> {
    fn for_ms(ttl_ms: i64) -> Self {
        Self { entry: Mutex::new(None), ttl_ms }
    }

    fn lifetime(&self, answer: &Result<T, CollectorAskFailure>) -> i64 {
        if answer.is_ok() { self.ttl_ms } else { FAILURE_CACHE_MS }
    }

    async fn get(&self, clock: &dyn Clock, read: impl Future<Output = Result<T, CollectorAskFailure>>) -> Result<T, Unavailable> {
        let mut entry = self.entry.lock().await;
        let now_ms = clock.now_ms();
        let (read_at_ms, answer) = match entry.take() {
            Some((read_at_ms, answer)) if (0..self.lifetime(&answer)).contains(&(now_ms - read_at_ms)) => (read_at_ms, answer),
            _ => (now_ms, tokio::time::timeout(SOCKET_TIMEOUT, read).await.unwrap_or(Err(CollectorAskFailure::Silent))),
        };
        let retry_at_ms = read_at_ms + self.lifetime(&answer);
        *entry = Some((read_at_ms, answer.clone()));
        answer.map_err(|failure| Unavailable { failure, retry_at_ms })
    }
}

struct CollectorViews {
    status: Reused<CollectorStatusPage>,
    last_seen: Mutex<Option<CollectorStatusPage>>,
    coverage: Reused<CollectorCoverage>,
    disk: Reused<CollectorDisk>,
}

fn socket_of(state: &AppState) -> Option<&std::path::Path> {
    state.operator_config().collector_socket.as_deref()
}

fn without_socket() -> Response {
    not_prepared("수집 현황이 아직 준비되지 않았습니다").into_response()
}

fn answered<T: serde::Serialize>(state: &AppState, answer: Result<T, Unavailable>) -> Response {
    match answer {
        Ok(body) => Json(body).into_response(),
        Err(Unavailable { failure, retry_at_ms }) => retry_later(StatusCode::SERVICE_UNAVAILABLE, (ApiErrorCode::CollectorUnavailable, None), collector_failure_message(failure), state.clock.now_ms(), retry_at_ms),
    }
}

async fn status_page(views: &CollectorViews, socket: &std::path::Path, now_secs: i64) -> Result<CollectorStatusPage, CollectorAskFailure> {
    let judgment = match read_collector_status(socket, UnixSeconds(now_secs)).await {
        Ok(page) => {
            *views.last_seen.lock().await = Some(page.clone());
            return Ok(page);
        }
        Err(CollectorAskFailure::Down) => DaemonJudgment::Down,
        Err(CollectorAskFailure::VersionMismatch) => DaemonJudgment::VersionMismatch,
        Err(failure) => return Err(failure),
    };
    let last_seen = views.last_seen.lock().await.clone();
    Ok(match last_seen {
        Some(page) => CollectorStatusPage { judgment, ..page },
        None => CollectorStatusPage { judgment, status: None, sent_at: None, received_at: None },
    })
}

async fn status(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    let page = views.status.get(state.clock.as_ref(), status_page(&views, socket, state.clock.now_secs())).await;
    answered(&state, page)
}

async fn coverage(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    answered(&state, views.coverage.get(state.clock.as_ref(), read_collector_coverage(socket)).await)
}

async fn disk(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    answered(&state, views.disk.get(state.clock.as_ref(), read_collector_disk(socket)).await)
}

pub(super) fn routes(router: OpsRouter) -> OpsRouter {
    let views = Arc::new(CollectorViews {
        status: Reused::for_ms(OPS_COLLECTOR_STATUS_CACHE_MS),
        last_seen: Mutex::new(None),
        coverage: Reused::for_ms(OPS_COLLECTOR_FILES_CACHE_MS),
        disk: Reused::for_ms(OPS_COLLECTOR_FILES_CACHE_MS),
    });
    let (for_status, for_coverage, for_disk) = (views.clone(), views.clone(), views);
    router
        .get(OpsSurface::Collector, "/v1/ops/collector/status", move |State(state): Shared| status(for_status.clone(), state))
        .get(OpsSurface::Collector, "/v1/ops/collector/coverage", move |State(state): Shared| coverage(for_coverage.clone(), state))
        .get(OpsSurface::Collector, "/v1/ops/collector/disk", move |State(state): Shared| disk(for_disk.clone(), state))
}
