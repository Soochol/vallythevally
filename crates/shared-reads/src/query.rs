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
use tokio::net::UnixStream;
use tower::ServiceExt;

pub const QUERY_PATHS: [&str; 13] = [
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
    "/api/kiwoom-themes",
    "/api/kiwoom-themes/{code}",
];
const ANSWER_LIMIT: Duration = Duration::from_secs(30);
const RETRY_AFTER_SECS: i64 = 3;
const REFILL_SECS: i64 = 1;
const IDLE_CONNECTIONS: usize = 16;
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
}

fn connection_options(headers: &HeaderMap) -> Vec<String> {
    headers.get_all(CONNECTION).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).map(|option| option.trim().to_ascii_lowercase()).filter(|option| !option.is_empty()).collect()
}

impl QueryForward {
    pub(crate) fn new(settings: QuerySettings, clock: Clock) -> QueryForward {
        QueryForward { settings, buckets: Mutex::default(), idle: Mutex::default(), clock }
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
            Ok(Ok(response)) => response,
            Ok(Err(error)) => {
                tracing::warn!(%error, socket = %self.settings.socket.display(), "조회 풀 소켓에 묻지 못했습니다");
                self.unavailable()
            }
            Err(_) => {
                tracing::warn!(socket = %self.settings.socket.display(), "조회 풀 소켓이 제때 답하지 않았습니다");
                self.unavailable()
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
        Ok(Response::from_parts(parts, Body::from(bytes)))
    }

    fn unavailable(&self) -> Response {
        self.refusal(StatusCode::SERVICE_UNAVAILABLE, ApiErrorCode::KiwoomUnavailable, ApiErrorReason::KiwoomUnreachable, "시세 조회를 잠시 할 수 없습니다. 잠시 뒤 다시 시도하세요", RETRY_AFTER_SECS)
    }

    fn refusal(&self, status: StatusCode, code: ApiErrorCode, reason: ApiErrorReason, message: &str, retry_after_secs: i64) -> Response {
        let retry_at = UnixSeconds(self.clock.now().unix() + retry_after_secs);
        let body = ApiError { error: ApiErrorBody { code, message: message.to_owned(), reason: Some(reason), retry_at: Some(retry_at), manual_action_required: false } };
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
            && let Some(answered) = answered_by_kiwoom(self.query.answer(account, request.uri()).await).await
        {
            return answered;
        }
        request.extensions_mut().clear();
        self.local.clone().oneshot(request).await.unwrap_or_else(|never| match never {})
    }
}

async fn answered_by_kiwoom(response: Response) -> Option<Response> {
    if response.status().is_server_error() {
        return None;
    }
    if !response.status().is_success() {
        return Some(response);
    }
    let (parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, usize::MAX).await.ok()?;
    let ready = serde_json::from_slice::<serde_json::Value>(&bytes).is_ok_and(|page| page["state"] == "ready");
    ready.then(|| Response::from_parts(parts, Body::from(bytes)))
}
