use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::header::{CONNECTION, HOST, RETRY_AFTER, TRANSFER_ENCODING};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use http_body_util::BodyExt;
use hyper::client::conn::http1::SendRequest;
use hyper_util::rt::TokioIo;
use browser_contract::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, UnixSeconds};
use market_time::Clock;
use broker_io::market_source::health::HealthPhase;
use server::saved_bars::SavedBars;
use tokio::net::UnixStream;
use tower::ServiceExt;

const ANSWER_LIMIT: Duration = Duration::from_secs(30);
const RETRY_AFTER_SECS: i64 = 3;
const IDLE_CONNECTIONS: usize = 16;
const SOURCE_HEALTH: HeaderName = HeaderName::from_static("x-tikk-source-health");
const POOL_PRIMARY_NAME: &str = "kiwoom";
const BROWSER_PRIMARY_NAME: &str = "primary";
const HOP_BY_HOP: [HeaderName; 3] = [CONNECTION, TRANSFER_ENCODING, HeaderName::from_static("keep-alive")];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuerySettings {
    pub socket: PathBuf,
    pub per_second: u32,
    pub burst: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct AnsweredWithoutSource;

#[derive(Clone)]
pub struct SourceAdmission(Arc<dyn Fn() -> Option<Response> + Send + Sync>);

impl SourceAdmission {
    pub fn new(refusal: impl Fn() -> Option<Response> + Send + Sync + 'static) -> SourceAdmission {
        SourceAdmission(Arc::new(refusal))
    }

    pub(crate) fn refusal(&self) -> Option<Response> {
        (self.0)()
    }
}

fn without_source(mut response: Response) -> Response {
    response.extensions_mut().insert(AnsweredWithoutSource);
    response
}

pub(crate) struct QueryForward {
    settings: QuerySettings,
    idle: Mutex<Vec<SendRequest<Body>>>,
    clock: Clock,
    saved: Option<SavedBars>,
    source_phase: Mutex<Option<(HealthPhase, i64)>>,
}

const BARS_PATH: &str = "/api/bars";
pub(crate) const RANKINGS_PATH: &str = "/api/rankings";

struct PoolRequest<'a> {
    method: Method,
    target: &'a str,
    body: Bytes,
}

fn neutral_source_health(headers: &mut HeaderMap) -> Option<HealthPhase> {
    let value = headers.remove(SOURCE_HEALTH)?;
    let phase = value
        .to_str()
        .ok()
        .and_then(|text| text.split(';').filter_map(|entry| entry.trim().split_once('=')).find(|(name, _)| *name == POOL_PRIMARY_NAME || *name == BROWSER_PRIMARY_NAME))
        .and_then(|(_, phase)| HealthPhase::from_label(phase.trim()));
    if let Some(phase) = phase
        && let Ok(neutral) = HeaderValue::from_str(&format!("{BROWSER_PRIMARY_NAME}={}", phase.label()))
    {
        headers.insert(SOURCE_HEALTH, neutral);
    }
    phase
}

async fn buffered(response: Response) -> (axum::http::response::Parts, axum::body::Bytes) {
    let (mut parts, body) = response.into_parts();
    let bytes = body.collect().await.map(|collected| collected.to_bytes()).unwrap_or_default();
    parts.headers.remove(axum::http::header::CONTENT_LENGTH);
    (parts, bytes)
}

fn connection_options(headers: &HeaderMap) -> Vec<String> {
    headers.get_all(CONNECTION).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).map(|option| option.trim().to_ascii_lowercase()).filter(|option| !option.is_empty()).collect()
}

impl QueryForward {
    pub(crate) fn new(settings: QuerySettings, clock: Clock) -> QueryForward {
        QueryForward { settings, idle: Mutex::default(), clock, saved: None, source_phase: Mutex::default() }
    }

    pub(crate) fn settings(&self) -> &QuerySettings {
        &self.settings
    }

    pub(crate) fn source_phase(&self) -> Option<(HealthPhase, i64)> {
        *self.source_phase.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn answering_saved_bars(mut self, saved: SavedBars) -> QueryForward {
        self.saved = Some(saved);
        self
    }

    async fn saved_bars(&self, uri: &Uri) -> Option<Response> {
        let saved = self.saved.as_ref().filter(|_| uri.path() == BARS_PATH)?;
        let axum::extract::Query(query) = axum::extract::Query::<HashMap<String, String>>::try_from_uri(uri).ok()?;
        let page = server::saved_bars::answer_query(saved, &query).await?;
        Some(without_source(axum::Json(page).into_response()))
    }

    async fn or_saved(&self, uri: &Uri, response: Response) -> Response {
        if response.status() != StatusCode::SERVICE_UNAVAILABLE || uri.path() != BARS_PATH || self.saved.is_none() {
            return response;
        }
        let (parts, bytes) = buffered(response).await;
        let answers = serde_json::from_slice::<ApiError>(&bytes).is_ok_and(|failure| server::saved_bars::forwarded_failure_answers_with_saved(&failure.error));
        if answers && let Some(saved) = self.saved_bars(uri).await {
            return saved;
        }
        Response::from_parts(parts, Body::from(bytes))
    }

    pub(crate) async fn answer(&self, uri: &Uri) -> Response {
        let target = uri.path_and_query().map_or("/", |path| path.as_str());
        match self.forward_in_time(&PoolRequest { method: Method::GET, target, body: Bytes::new() }).await {
            Some(response) => self.or_saved(uri, response).await,
            None => self.saved_bars(uri).await.unwrap_or_else(|| self.unavailable()),
        }
    }

    pub(crate) async fn answer_ranking(&self, body: Bytes) -> Response {
        self.forward_in_time(&PoolRequest { method: Method::POST, target: RANKINGS_PATH, body }).await.unwrap_or_else(|| self.unavailable())
    }

    async fn forward_in_time(&self, asked: &PoolRequest<'_>) -> Option<Response> {
        match tokio::time::timeout(ANSWER_LIMIT, self.forward(asked)).await {
            Ok(Ok(response)) => Some(response),
            Ok(Err(error)) => {
                tracing::warn!(%error, socket = %self.settings.socket.display(), "조회 풀 소켓에 묻지 못했습니다");
                None
            }
            Err(_) => {
                tracing::warn!(socket = %self.settings.socket.display(), "조회 풀 소켓이 제때 답하지 않았습니다");
                None
            }
        }
    }

    async fn idle_connection(&self) -> Option<SendRequest<Body>> {
        loop {
            let mut sender = self.idle.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pop()?;
            if sender.ready().await.is_ok() {
                return Some(sender);
            }
        }
    }

    async fn new_connection(&self) -> Result<SendRequest<Body>, String> {
        let stream = UnixStream::connect(&self.settings.socket).await.map_err(|error| error.to_string())?;
        let (sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(|error| error.to_string())?;
        tokio::spawn(connection);
        Ok(sender)
    }

    fn keep(&self, sender: SendRequest<Body>) {
        let mut idle = self.idle.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !sender.is_closed() && idle.len() < IDLE_CONNECTIONS {
            idle.push(sender);
        }
    }

    async fn forward(&self, asked: &PoolRequest<'_>) -> Result<Response, String> {
        if let Some(sender) = self.idle_connection().await
            && let Ok(response) = self.ask(sender, asked).await
        {
            return Ok(response);
        }
        self.ask(self.new_connection().await?, asked).await
    }

    async fn ask(&self, mut sender: SendRequest<Body>, asked: &PoolRequest<'_>) -> Result<Response, String> {
        let request = Request::builder().method(asked.method.clone()).uri(asked.target).header(HOST, "query-pool").body(Body::from(asked.body.clone())).map_err(|error| error.to_string())?;
        let answered = sender.send_request(request).await.map_err(|error| error.to_string())?;
        let (mut parts, body) = answered.into_parts();
        let bytes = body.collect().await.map_err(|error| error.to_string())?.to_bytes();
        let listed = connection_options(&parts.headers);
        if !listed.iter().any(|option| option == "close") {
            self.keep(sender);
        }
        for hop in HOP_BY_HOP.iter().cloned().chain(listed.iter().filter_map(|option| HeaderName::from_bytes(option.as_bytes()).ok())) {
            parts.headers.remove(hop);
        }
        parts.headers.remove(axum::http::header::CONTENT_LENGTH);
        if let Some(phase) = neutral_source_health(&mut parts.headers) {
            *self.source_phase.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((phase, self.clock.now().unix()));
        }
        Ok(Response::from_parts(parts, Body::from(bytes)))
    }

    fn unavailable(&self) -> Response {
        let retry_at = UnixSeconds(self.clock.now().unix() + RETRY_AFTER_SECS);
        let body = ApiError { error: ApiErrorBody { code: ApiErrorCode::KiwoomUnavailable, message: "시세 조회를 잠시 할 수 없습니다. 잠시 뒤 다시 시도하세요".to_owned(), reason: Some(ApiErrorReason::KiwoomUnreachable), retry_at: Some(retry_at), manual_action_required: false, link_closure: browser_contract::LinkClosure::NotClosed } };
        let mut response = (StatusCode::SERVICE_UNAVAILABLE, axum::Json(body)).into_response();
        response.headers_mut().insert(RETRY_AFTER, HeaderValue::from(RETRY_AFTER_SECS));
        response
    }
}

pub(crate) struct ProgramSplit {
    pub(crate) query: Arc<QueryForward>,
    pub(crate) local: axum::Router,
}

impl ProgramSplit {
    pub(crate) async fn answer(&self, q: &HashMap<String, String>, mut request: Request<Body>) -> Response {
        let asks_pool = server::micro_series::asks_for_daily_program(q);
        if asks_pool
            && let Some(answered) = answered_by_kiwoom(self.query.answer(request.uri()).await)
        {
            return answered;
        }
        request.extensions_mut().clear();
        let local = self.local.clone().oneshot(request).await.unwrap_or_else(|never| match never {});
        if asks_pool { local } else { without_source(local) }
    }
}

fn answered_by_kiwoom(mut response: Response) -> Option<Response> {
    let from_kiwoom = response.status().is_success() && response.headers_mut().remove(server::micro_series::ANSWERED_BY_KIWOOM).is_some();
    from_kiwoom.then_some(response)
}

#[cfg(test)]
mod tests {
    use axum::http::header::CONTENT_LENGTH;

    use super::*;

    #[tokio::test]
    async fn a_body_that_cannot_be_read_leaves_no_stale_content_length_behind() {
        let broken = Body::from_stream(futures::stream::iter([Err::<axum::body::Bytes, std::io::Error>(std::io::Error::other("끊김"))]));
        let response = Response::builder().status(StatusCode::SERVICE_UNAVAILABLE).header(CONTENT_LENGTH, "512").body(broken).unwrap();
        let (parts, bytes) = buffered(response).await;
        assert!(bytes.is_empty());
        assert!(parts.headers.get(CONTENT_LENGTH).is_none());
    }

    #[tokio::test]
    async fn a_readable_body_is_kept_and_its_length_is_recomputed_by_the_server() {
        let response = Response::builder().header(CONTENT_LENGTH, "999").body(Body::from("abc")).unwrap();
        let (parts, bytes) = buffered(response).await;
        assert_eq!(&bytes[..], b"abc");
        assert!(parts.headers.get(CONTENT_LENGTH).is_none());
    }
}
