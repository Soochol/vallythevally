use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::http::header::{CONTENT_TYPE, RETRY_AFTER};
use axum::http::{HeaderValue, Request, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use contract::ticket::AccountId;
use http_body_util::BodyExt;
use hyper_util::rt::TokioIo;
use server::api::{ApiError, ApiErrorBody, ApiErrorCode, ApiErrorReason, UnixSeconds};
use server::clock::Clock;
use tokio::net::UnixStream;
use tokio::time::Instant;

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuerySettings {
    pub socket: PathBuf,
    pub per_second: u32,
    pub burst: u32,
}

struct Bucket {
    tokens: f64,
    at: Instant,
}

pub(crate) struct QueryForward {
    settings: QuerySettings,
    buckets: Mutex<HashMap<AccountId, Bucket>>,
    clock: Clock,
}

impl QueryForward {
    pub(crate) fn new(settings: QuerySettings, clock: Clock) -> QueryForward {
        QueryForward { settings, buckets: Mutex::default(), clock }
    }

    fn admit(&self, account: &AccountId) -> Result<(), Duration> {
        let now = Instant::now();
        let rate = f64::from(self.settings.per_second.max(1));
        let burst = f64::from(self.settings.burst.max(1));
        let mut buckets = self.buckets.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        buckets.retain(|_, bucket| now.duration_since(bucket.at) < Duration::from_secs_f64(burst / rate).max(Duration::from_secs(1)));
        let bucket = buckets.entry(*account).or_insert(Bucket { tokens: burst, at: now });
        bucket.tokens = (bucket.tokens + now.duration_since(bucket.at).as_secs_f64() * rate).min(burst);
        bucket.at = now;
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            return Ok(());
        }
        Err(Duration::from_secs_f64((1.0 - bucket.tokens) / rate))
    }

    pub(crate) async fn answer(&self, account: &AccountId, uri: &Uri) -> Response {
        if let Err(wait) = self.admit(account) {
            return self.refusal(StatusCode::TOO_MANY_REQUESTS, ApiErrorCode::KiwoomUnavailable, ApiErrorReason::RateLimited, "조회가 너무 잦습니다. 잠시 뒤 다시 시도하세요", wait.as_secs().max(1) as i64);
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

    async fn forward(&self, uri: &Uri) -> Result<Response, String> {
        let stream = UnixStream::connect(&self.settings.socket).await.map_err(|error| error.to_string())?;
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(|error| error.to_string())?;
        tokio::spawn(connection);
        let target = uri.path_and_query().map_or("/", |path| path.as_str());
        let request = Request::get(target).header(axum::http::header::HOST, "query-pool").body(Body::empty()).map_err(|error| error.to_string())?;
        let answered = sender.send_request(request).await.map_err(|error| error.to_string())?;
        let (parts, body) = answered.into_parts();
        let bytes = body.collect().await.map_err(|error| error.to_string())?.to_bytes();
        let mut response = Response::new(Body::from(bytes));
        *response.status_mut() = parts.status;
        if let Some(kind) = parts.headers.get(CONTENT_TYPE) {
            response.headers_mut().insert(CONTENT_TYPE, kind.clone());
        }
        Ok(response)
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
