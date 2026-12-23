use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use contract::ops::{OpsQueryLanes, OpsSurface};
use browser_contract::UnixSeconds;
use server::collector::wire::CollectorLaneHealth;
use server::shared_reads::{CollectorAskFailure, CollectorCoverage, CollectorDisk, CollectorStatusPage, DaemonJudgment, collector_failure_message, read_collector_coverage, read_collector_disk, read_collector_status};

use super::OpsRouter;
use super::single_flight::SingleFlight;
use crate::app::{AppState, Shared};
use crate::clock::Clock;
use crate::error::ApiError;

pub const OPS_COLLECTOR_STATUS_CACHE_MS: i64 = 5_000;
pub const OPS_COLLECTOR_FILES_CACHE_MS: i64 = 30_000;
const FAILURE_CACHE_MS: i64 = 5_000;

struct Unavailable {
    failure: CollectorAskFailure,
    retry_at_ms: i64,
}

struct Reused<T> {
    flight: SingleFlight<Result<T, CollectorAskFailure>>,
    ttl_ms: i64,
    timeout: Duration,
}

impl<T: Clone + Send + Sync + 'static> Reused<T> {
    fn for_ms(ttl_ms: i64, timeout: Duration) -> Self {
        Self { flight: SingleFlight::new(), ttl_ms, timeout }
    }

    async fn get(&self, clock: &dyn Clock, read: impl Future<Output = Result<T, CollectorAskFailure>> + Send + 'static) -> Result<T, Unavailable> {
        let now_ms = clock.now_ms();
        let ttl_ms = self.ttl_ms;
        let timeout = self.timeout;
        let lifetime = move |answer: &Result<T, CollectorAskFailure>| if answer.is_ok() { ttl_ms } else { FAILURE_CACHE_MS };
        let read = async move { tokio::time::timeout(timeout, read).await.unwrap_or(Err(CollectorAskFailure::Silent)) };
        let (read_at_ms, answer) = self.flight.get(now_ms, lifetime, read).await.unwrap_or((now_ms, Err(CollectorAskFailure::Silent)));
        let retry_at_ms = read_at_ms + lifetime(&answer);
        answer.map_err(|failure| Unavailable { failure, retry_at_ms })
    }
}

pub(super) struct CollectorViews {
    status: Reused<CollectorStatusPage>,
    last_seen: Mutex<Option<CollectorStatusPage>>,
    coverage: Reused<CollectorCoverage>,
    disk: Reused<CollectorDisk>,
}

impl CollectorViews {
    pub(super) fn new(socket_timeout: Duration) -> Self {
        Self {
            status: Reused::for_ms(OPS_COLLECTOR_STATUS_CACHE_MS, socket_timeout),
            last_seen: Mutex::new(None),
            coverage: Reused::for_ms(OPS_COLLECTOR_FILES_CACHE_MS, socket_timeout),
            disk: Reused::for_ms(OPS_COLLECTOR_FILES_CACHE_MS, socket_timeout),
        }
    }

    async fn status_now(self: &Arc<Self>, state: &AppState, socket: PathBuf) -> Result<CollectorStatusPage, Unavailable> {
        let now_secs = state.clock.now_secs();
        self.status.get(state.clock.as_ref(), status_page(self.clone(), socket, now_secs)).await
    }

    pub(super) async fn query_lanes(self: &Arc<Self>, state: &AppState) -> Option<OpsQueryLanes> {
        let page = self.status_now(state, socket_of(state)?).await.ok()?;
        if page.judgment != DaemonJudgment::Healthy {
            return None;
        }
        let lanes = page.status?.query_pool?.lanes;
        let counted = |wanted: fn(&CollectorLaneHealth) -> bool| u32::try_from(lanes.iter().filter(|lane| wanted(&lane.health)).count()).unwrap_or(u32::MAX);
        Some(OpsQueryLanes { open: counted(|health| matches!(health, CollectorLaneHealth::Open)), cooling: counted(|health| matches!(health, CollectorLaneHealth::Cooling { .. })) })
    }
}

fn socket_of(state: &AppState) -> Option<PathBuf> {
    state.operator_config().collector_socket.clone()
}

fn without_socket() -> Response {
    ApiError::not_prepared("시세 수신 현황이 아직 준비되지 않았습니다").into_response()
}

fn answered<T: serde::Serialize>(state: &AppState, answer: Result<T, Unavailable>) -> Response {
    match answer {
        Ok(body) => Json(body).into_response(),
        Err(Unavailable { failure, retry_at_ms }) => ApiError::retry_later(StatusCode::SERVICE_UNAVAILABLE, "collector_unavailable", collector_failure_message(failure), state.clock.now_ms(), retry_at_ms).into_response(),
    }
}

fn is_path_terminator(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '"' | '\'' | ')' | ']' | '}' | ',' | ';')
}

fn is_unix_segment_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-')
}

fn scrub_filesystem_paths(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0usize;
    while idx < input.len() {
        let rest = &input[idx..];
        let prev = input[..idx].chars().next_back();
        let boundary = prev.is_none_or(|ch| !ch.is_alphanumeric() && ch != '/' && ch != '\\' && ch != ':');
        if boundary && rest.starts_with("~/") {
            let end = rest.find(is_path_terminator).unwrap_or(rest.len());
            out.push_str("(경로 생략)");
            idx += end;
            continue;
        }
        if boundary && bytes.len() >= idx + 3 && bytes[idx].is_ascii_alphabetic() && bytes[idx + 1] == b':' && bytes[idx + 2] == b'\\' {
            let end = rest.find(is_path_terminator).unwrap_or(rest.len());
            out.push_str("(경로 생략)");
            idx += end;
            continue;
        }
        if boundary && rest.starts_with('/') {
            let end = rest.find(is_path_terminator).unwrap_or(rest.len());
            let token = &rest[..end];
            if let Some(after_first) = token.strip_prefix('/')
                && let Some((first_seg, tail)) = after_first.split_once('/')
                && !first_seg.is_empty()
                && first_seg.chars().all(is_unix_segment_char)
                && !tail.is_empty()
            {
                out.push_str("(경로 생략)");
                idx += end;
                continue;
            }
        }
        let ch = rest.chars().next().expect("idx < len");
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

fn replace_ascii_case_insensitive(input: &str, needle_lower: &str, replacement: &str, whole_word: bool) -> String {
    let lower = input.to_ascii_lowercase();
    let needle_len = needle_lower.len();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0usize;
    while idx < input.len() {
        if lower[idx..].starts_with(needle_lower) {
            let end = idx + needle_len;
            let left_ok = !whole_word || input[..idx].chars().next_back().is_none_or(|c| !c.is_ascii_alphanumeric());
            let right_ok = !whole_word || input[end..].chars().next().is_none_or(|c| !c.is_ascii_alphanumeric());
            if left_ok && right_ok {
                out.push_str(replacement);
                idx = end;
                continue;
            }
        }
        let ch = input[idx..].chars().next().expect("idx < len");
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

#[derive(serde::Deserialize)]
struct ForbiddenTerm {
    term: String,
    neutral: String,
}

static FORBIDDEN_PUBLIC_COPY: LazyLock<Vec<ForbiddenTerm>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../web/src/lib/forbiddenPublicCopy.json")).expect("저장소의 금지어 목록")
});

fn sanitize_ops_text(text: &str) -> String {
    let mut cleaned = scrub_filesystem_paths(text);
    for broker in ["한국투자증권", "키움증권"] {
        cleaned = cleaned.replace(broker, "시세 원천");
    }
    for forbidden in FORBIDDEN_PUBLIC_COPY.iter() {
        cleaned = cleaned.replace(&forbidden.term, &forbidden.neutral);
    }
    cleaned = replace_ascii_case_insensitive(&cleaned, "koreainvestment", "시세 원천", false);
    cleaned = replace_ascii_case_insensitive(&cleaned, "kiwoom", "시세 원천", false);
    replace_ascii_case_insensitive(&cleaned, "kis", "시세 원천", true)
}

fn sanitize_status_page(mut page: CollectorStatusPage) -> CollectorStatusPage {
    if let Some(status) = page.status.as_mut() {
        for alert in &mut status.alerts {
            alert.message = sanitize_ops_text(&alert.message);
        }
        if let Some(day) = status.observation_day.as_mut() {
            for reason in &mut day.reasons {
                *reason = sanitize_ops_text(reason);
            }
        }
    }
    page
}

async fn status_page(views: Arc<CollectorViews>, socket: PathBuf, now_secs: i64) -> Result<CollectorStatusPage, CollectorAskFailure> {
    let judgment = match read_collector_status(&socket, UnixSeconds(now_secs)).await {
        Ok(page) => {
            let page = sanitize_status_page(page);
            *views.last_seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(page.clone());
            return Ok(page);
        }
        Err(CollectorAskFailure::Down) => DaemonJudgment::Down,
        Err(CollectorAskFailure::VersionMismatch) => DaemonJudgment::VersionMismatch,
        Err(failure) => return Err(failure),
    };
    let last_seen = views.last_seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    Ok(match last_seen {
        Some(page) => CollectorStatusPage { judgment, ..page },
        None => CollectorStatusPage { judgment, status: None, sent_at: None, received_at: None },
    })
}

async fn status(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    let page = views.status_now(&state, socket).await;
    answered(&state, page)
}

async fn coverage(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    let answer = views.coverage.get(state.clock.as_ref(), async move { read_collector_coverage(&socket).await }).await;
    answered(&state, answer)
}

async fn disk(views: Arc<CollectorViews>, state: Arc<AppState>) -> Response {
    let Some(socket) = socket_of(&state) else { return without_socket() };
    let answer = views.disk.get(state.clock.as_ref(), async move { read_collector_disk(&socket).await }).await;
    answered(&state, answer)
}

pub(super) fn routes(router: OpsRouter, views: Arc<CollectorViews>) -> OpsRouter {
    let (for_status, for_coverage, for_disk) = (views.clone(), views.clone(), views);
    router
        .get(OpsSurface::Collector, "/v1/ops/collector/status", move |State(state): Shared| status(for_status.clone(), state))
        .get(OpsSurface::Collector, "/v1/ops/collector/coverage", move |State(state): Shared| coverage(for_coverage.clone(), state))
        .get(OpsSurface::Collector, "/v1/ops/collector/disk", move |State(state): Shared| disk(for_disk.clone(), state))
}
