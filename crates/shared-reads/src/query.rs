use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::header::{CONNECTION, HOST, RETRY_AFTER, TRANSFER_ENCODING};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use contract::ticket::AccountId;
use http_body_util::BodyExt;
use hyper::client::conn::http1::SendRequest;
use hyper_util::rt::TokioIo;
use server::api::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, UnixSeconds};
use server::clock::Clock;
use server::market_source::health::HealthPhase;
use server::saved_bars::SavedBars;
use tokio::net::UnixStream;
use tower::ServiceExt;

pub const QUERY_PATHS: [&str; 14] = [
    "/api/bars",
    "/api/bars/jump",
    "/api/quotes",
    "/api/symbols/{code}/day-summary",
    "/api/symbols/{code}/fundamentals",
    "/api/symbols/{code}/order-book",
    "/api/symbols/{code}/trades",
    "/api/symbols/{code}/trades/older",
    "/api/symbols/{code}/program-trades",
    "/api/symbols/{code}/foreign-holdings",
    "/api/symbols/{code}/investor-net-shares",
    "/api/symbols/{code}/investor-days",
    "/api/kiwoom-themes",
    "/api/kiwoom-themes/{code}",
];
const ANSWER_LIMIT: Duration = Duration::from_secs(30);
const RETRY_AFTER_SECS: i64 = 3;
const REFILL_SECS: i64 = 1;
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

struct Bucket {
    tokens: u32,
    at_unix: i64,
}

pub(crate) struct QueryForward {
    settings: QuerySettings,
    buckets: Mutex<HashMap<Option<AccountId>, Bucket>>,
    idle: Mutex<Vec<SendRequest<Body>>>,
    clock: Clock,
    saved: Option<SavedBars>,
    source_phase: Mutex<Option<(HealthPhase, i64)>>,
}

const BARS_PATH: &str = "/api/bars";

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
        QueryForward { settings, buckets: Mutex::default(), idle: Mutex::default(), clock, saved: None, source_phase: Mutex::default() }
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
        Some(axum::Json(page).into_response())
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

    fn admit(&self, account: Option<AccountId>) -> bool {
        let now = self.clock.now().unix();
        let rate = self.settings.per_second.max(1);
        let burst = self.settings.burst.max(1);
        let refilled_after = i64::from(burst.div_ceil(rate)).max(1);
        let mut buckets = self.buckets.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        buckets.retain(|_, bucket| now - bucket.at_unix < refilled_after);
        let bucket = buckets.entry(account).or_insert(Bucket { tokens: burst, at_unix: now });
        let elapsed = u32::try_from((now - bucket.at_unix).max(0)).unwrap_or(u32::MAX);
        bucket.tokens = bucket.tokens.saturating_add(elapsed.saturating_mul(rate)).min(burst);
        bucket.at_unix = now;
        let admitted = bucket.tokens >= 1;
        if admitted {
            bucket.tokens -= 1;
        }
        admitted
    }

    pub(crate) async fn answer(&self, account: Option<AccountId>, uri: &Uri) -> Response {
        if !self.admit(account) {
            return self.refusal(StatusCode::TOO_MANY_REQUESTS, ApiErrorCode::KiwoomUnavailable, ApiErrorReason::RateLimited, "조회가 너무 잦습니다. 잠시 뒤 다시 시도하세요", REFILL_SECS);
        }
        match tokio::time::timeout(ANSWER_LIMIT, self.forward(uri)).await {
            Ok(Ok(response)) => self.or_saved(uri, response).await,
            Ok(Err(error)) => {
                tracing::warn!(%error, socket = %self.settings.socket.display(), "조회 풀 소켓에 묻지 못했습니다");
                self.saved_bars(uri).await.unwrap_or_else(|| self.unavailable())
            }
            Err(_) => {
                tracing::warn!(socket = %self.settings.socket.display(), "조회 풀 소켓이 제때 답하지 않았습니다");
                self.saved_bars(uri).await.unwrap_or_else(|| self.unavailable())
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

    async fn forward(&self, uri: &Uri) -> Result<Response, String> {
        if let Some(sender) = self.idle_connection().await
            && let Ok(response) = self.ask(sender, uri).await
        {
            return Ok(response);
        }
        self.ask(self.new_connection().await?, uri).await
    }

    async fn ask(&self, mut sender: SendRequest<Body>, uri: &Uri) -> Result<Response, String> {
        let target = uri.path_and_query().map_or("/", |path| path.as_str());
        let request = Request::get(target).header(HOST, "query-pool").body(Body::empty()).map_err(|error| error.to_string())?;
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
        self.refusal(StatusCode::SERVICE_UNAVAILABLE, ApiErrorCode::KiwoomUnavailable, ApiErrorReason::KiwoomUnreachable, "시세 조회를 잠시 할 수 없습니다. 잠시 뒤 다시 시도하세요", RETRY_AFTER_SECS)
    }

    fn refusal(&self, status: StatusCode, code: ApiErrorCode, reason: ApiErrorReason, message: &str, retry_after_secs: i64) -> Response {
        let retry_at = UnixSeconds(self.clock.now().unix() + retry_after_secs);
        let body = ApiError { error: ApiErrorBody { code, message: message.to_owned(), reason: Some(reason), retry_at: Some(retry_at), manual_action_required: false, link_closure: server::api::LinkClosure::NotClosed } };
        let mut response = (status, axum::Json(body)).into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after_secs.to_string()) {
            response.headers_mut().insert(RETRY_AFTER, value);
        }
        response
    }
}

pub(crate) struct ProgramSplit {
    pub(crate) query: Arc<QueryForward>,
    pub(crate) local: axum::Router,
}

impl ProgramSplit {
    pub(crate) async fn answer(&self, account: Option<AccountId>, q: &HashMap<String, String>, mut request: Request<Body>) -> Response {
        if server::micro_series::asks_for_daily_program(q)
            && let Some(answered) = answered_by_kiwoom(self.query.answer(account, request.uri()).await)
        {
            return answered;
        }
        request.extensions_mut().clear();
        self.local.clone().oneshot(request).await.unwrap_or_else(|never| match never {})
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
