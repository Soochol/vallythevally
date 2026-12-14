use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::KstTime;
use browser_contract::{ApiError, ApiErrorCode, ApiErrorReason};
use market_time::Clock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::watch;

use crate::history::wire::{
    ERROR_KIND_DAILY_LIMIT, ERROR_KIND_HEADER, ERROR_KIND_LANE_LOST, FETCH_PATH, HistoryFetchRequest, HistoryFetchResponse,
};

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HTTP_BODY_BYTES: usize = 32 * 1024 * 1024;
const COOLING_BACKOFF_SECS: [i64; 4] = [1, 2, 5, 10];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    Cooling { retry_at: Option<KstTime>, message: String },
    DailyLimit(String),
    LaneLost(String),
    UnknownSymbol,
    Unreachable(String),
    Protocol(String),
    Failed(String),
}

impl fmt::Display for FetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FetchError::Cooling { retry_at: Some(at), message } => write!(f, "{message} ({at} 이후 재시도)"),
            FetchError::Cooling { retry_at: None, message } => f.write_str(message),
            FetchError::DailyLimit(message) => write!(f, "일일 한도 초과: {message}"),
            FetchError::LaneLost(message) => write!(f, "연속조회 차선 유실: {message}"),
            FetchError::UnknownSymbol => f.write_str("없는 종목입니다"),
            FetchError::Unreachable(message) => f.write_str(message),
            FetchError::Protocol(message) => f.write_str(message),
            FetchError::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for FetchError {}

struct RawHttpResponse {
    status: u16,
    error_kind: Option<String>,
    body: Vec<u8>,
}

fn decode_chunked(mut raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    while let Some(end) = raw.windows(2).position(|window| window == b"\r\n") {
        let header = std::str::from_utf8(&raw[..end]).map_err(|error| error.to_string())?;
        let size_hex = header.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16).map_err(|error| error.to_string())?;
        raw = &raw[end + 2..];
        if size == 0 {
            return Ok(out);
        }
        let total = out.len().checked_add(size).ok_or_else(|| "chunked 크기 오버플로".to_owned())?;
        if total > MAX_HTTP_BODY_BYTES {
            return Err("chunked 응답 본문이 최대 크기를 넘었습니다".to_owned());
        }
        let needed = size.checked_add(2).ok_or_else(|| "chunked 크기 오버플로".to_owned())?;
        if raw.len() < needed {
            return Err("chunked 응답 본문이 잘렸습니다".to_owned());
        }
        if &raw[size..needed] != b"\r\n" {
            return Err("chunked 응답 줄바꿈이 올바르지 않습니다".to_owned());
        }
        out.extend_from_slice(&raw[..size]);
        raw = &raw[needed..];
    }
    Err("chunked 응답 끝을 찾지 못했습니다".to_owned())
}

async fn unix_http_post(socket: &Path, target: &str, body: &[u8], timeout: Duration) -> Result<RawHttpResponse, FetchError> {
    let call = async {
        let mut stream = UnixStream::connect(socket)
            .await
            .map_err(|error| FetchError::Unreachable(format!("조회 풀 소켓({})에 연결하지 못했습니다: {error}", socket.display())))?;
        let head_text = format!(
            "POST {target} HTTP/1.1\r\nHost: query\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        stream
            .write_all(head_text.as_bytes())
            .await
            .map_err(|error| FetchError::Unreachable(format!("조회 풀 소켓에 요청을 쓰지 못했습니다: {error}")))?;
        stream
            .write_all(body)
            .await
            .map_err(|error| FetchError::Unreachable(format!("조회 풀 소켓에 본문을 쓰지 못했습니다: {error}")))?;
        let mut reply = Vec::new();
        stream
            .take(MAX_HTTP_BODY_BYTES as u64)
            .read_to_end(&mut reply)
            .await
            .map_err(|error| FetchError::Unreachable(format!("조회 풀 소켓 응답을 읽지 못했습니다: {error}")))?;
        let split = reply
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .ok_or_else(|| FetchError::Protocol("조회 풀 HTTP 응답 구분자가 없습니다".to_owned()))?;
        let head = std::str::from_utf8(&reply[..split])
            .map_err(|error| FetchError::Protocol(format!("조회 풀 HTTP 헤더가 UTF-8이 아닙니다: {error}")))?;
        let status: u16 = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .ok_or_else(|| FetchError::Protocol("조회 풀 HTTP 상태 코드를 읽지 못했습니다".to_owned()))?;
        let mut chunked = false;
        let mut error_kind = None;
        for line in head.lines().skip(1) {
            if let Some((name, value)) = line.split_once(':') {
                let lower = name.trim().to_ascii_lowercase();
                if lower == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
                    chunked = true;
                } else if lower == ERROR_KIND_HEADER {
                    error_kind = Some(value.trim().to_owned());
                }
            }
        }
        let payload = &reply[split + 4..];
        let decoded = if chunked {
            decode_chunked(payload).map_err(FetchError::Protocol)?
        } else {
            payload.to_vec()
        };
        Ok(RawHttpResponse { status, error_kind, body: decoded })
    };
    tokio::time::timeout(timeout, call)
        .await
        .map_err(|_| FetchError::Unreachable(format!("조회 풀 소켓({}) 응답이 시간 제한({}초)을 넘었습니다", socket.display(), timeout.as_secs())))?
}

fn classify_api_error(error_kind: Option<&str>, api: ApiError) -> FetchError {
    let body = api.error;
    if error_kind == Some(ERROR_KIND_DAILY_LIMIT) {
        return FetchError::DailyLimit(body.message);
    }
    if error_kind == Some(ERROR_KIND_LANE_LOST) {
        return FetchError::LaneLost(body.message);
    }
    if body.code == ApiErrorCode::UnknownSymbol {
        return FetchError::UnknownSymbol;
    }
    if body.message.contains("[1701]") || body.message.contains("[1702]") {
        return FetchError::DailyLimit(body.message);
    }
    if body.reason == Some(ApiErrorReason::InvalidRequest) && body.message.contains("커서") {
        return FetchError::LaneLost(body.message);
    }
    let retry_at = body.retry_at.map(|ts| KstTime::from_unix(ts.0));
    if retry_at.is_some()
        || matches!(body.reason, Some(ApiErrorReason::RateLimited | ApiErrorReason::KiwoomUnreachable | ApiErrorReason::KiwoomTimeout))
    {
        return FetchError::Cooling { retry_at, message: body.message };
    }
    FetchError::Failed(body.message)
}

#[derive(Debug, Clone)]
pub struct HistoryClient {
    query_socket: PathBuf,
    http_timeout: Duration,
}

impl HistoryClient {
    pub fn new(query_socket: PathBuf) -> Self {
        HistoryClient {
            query_socket,
            http_timeout: DEFAULT_HTTP_TIMEOUT,
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.http_timeout = timeout;
        self
    }

    pub async fn fetch(&self, request: &HistoryFetchRequest) -> Result<HistoryFetchResponse, FetchError> {
        let body = serde_json::to_vec(request)
            .map_err(|error| FetchError::Protocol(format!("히스토리 요청 직렬화에 실패했습니다: {error}")))?;
        let response = unix_http_post(&self.query_socket, FETCH_PATH, &body, self.http_timeout).await?;
        if (200..300).contains(&response.status) {
            return serde_json::from_slice(&response.body)
                .map_err(|error| FetchError::Protocol(format!("히스토리 응답 JSON을 읽지 못했습니다: {error}")));
        }
        if let Ok(api_error) = serde_json::from_slice::<ApiError>(&response.body) {
            return Err(classify_api_error(response.error_kind.as_deref(), api_error));
        }
        let text = String::from_utf8_lossy(&response.body);
        Err(FetchError::Protocol(format!("조회 풀 HTTP {} 응답: {}", response.status, text.trim())))
    }

    pub async fn fetch_with_cooling_retry(
        &self,
        request: &HistoryFetchRequest,
        clock: &Clock,
        shutdown: &mut watch::Receiver<bool>,
        max_attempts: usize,
    ) -> Result<HistoryFetchResponse, FetchError> {
        let attempts = max_attempts.max(1);
        for attempt in 0..attempts {
            if *shutdown.borrow() {
                return Err(FetchError::Failed("종료 요청으로 히스토리 조회를 중단했습니다".to_owned()));
            }
            match self.fetch(request).await {
                Ok(response) => return Ok(response),
                Err(FetchError::Cooling { retry_at, message }) => {
                    if attempt + 1 < attempts {
                        let now = clock.now();
                        let target = match retry_at {
                            Some(until) if until > now => until,
                            _ => now.plus_secs(COOLING_BACKOFF_SECS[attempt.min(COOLING_BACKOFF_SECS.len() - 1)]),
                        };
                        tokio::select! {
                            _ = clock.sleep_until(target) => {}
                            _ = shutdown.wait_for(|stop| *stop) => {
                                return Err(FetchError::Failed(format!("종료 요청으로 재시도를 중단했습니다: {message}")));
                            }
                        }
                    } else {
                        return Err(FetchError::Cooling { retry_at, message });
                    }
                }
                Err(error) => return Err(error),
            }
        }
        unreachable!("attempts is always at least 1")
    }
}

#[cfg(test)]
mod tests {
    use browser_contract::{ApiErrorBody, LinkClosure, UnixSeconds};

    use super::*;

    fn api_err(code: ApiErrorCode, reason: Option<ApiErrorReason>, retry_at: Option<i64>, message: &str) -> ApiError {
        ApiError {
            error: ApiErrorBody {
                code,
                message: message.to_owned(),
                reason,
                retry_at: retry_at.map(UnixSeconds),
                manual_action_required: false,
                link_closure: LinkClosure::NotClosed,
            },
        }
    }

    #[test]
    fn decodes_chunked_transfer_encoding_and_rejects_overflow_or_bad_crlf() {
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(raw).unwrap(), b"hello world");
        assert!(decode_chunked(b"5\r\nhi").is_err());
        assert!(decode_chunked(b"ffffffffffffffff\r\nabc").is_err());
        assert!(decode_chunked(b"fffffffffffffffe\r\nabc").is_err());
        assert!(decode_chunked(b"5\r\nhelloXX0\r\n\r\n").is_err());
    }

    #[test]
    fn classifies_api_errors_into_typed_fetch_errors() {
        let cooling = classify_api_error(
            None,
            api_err(ApiErrorCode::KiwoomUnavailable, Some(ApiErrorReason::KiwoomUnreachable), Some(1_796_000_060), "쉬는 중"),
        );
        assert_eq!(
            cooling,
            FetchError::Cooling { retry_at: Some(KstTime::from_unix(1_796_000_060)), message: "쉬는 중".to_owned() }
        );

        let per_second = classify_api_error(
            None,
            api_err(ApiErrorCode::KiwoomUnavailable, Some(ApiErrorReason::RateLimited), None, "[1700] 초당 조회 건수 초과"),
        );
        assert_eq!(
            per_second,
            FetchError::Cooling { retry_at: None, message: "[1700] 초당 조회 건수 초과".to_owned() }
        );

        let daily_limit = classify_api_error(
            Some(ERROR_KIND_DAILY_LIMIT),
            api_err(ApiErrorCode::KiwoomUnavailable, Some(ApiErrorReason::RateLimited), None, "초과"),
        );
        assert_eq!(daily_limit, FetchError::DailyLimit("초과".to_owned()));

        let daily_limit_from_code = classify_api_error(
            None,
            api_err(ApiErrorCode::KiwoomUnavailable, Some(ApiErrorReason::RateLimited), None, "[1702] 일일 한도"),
        );
        assert_eq!(daily_limit_from_code, FetchError::DailyLimit("[1702] 일일 한도".to_owned()));

        let lane_lost = classify_api_error(
            Some(ERROR_KIND_LANE_LOST),
            api_err(ApiErrorCode::KiwoomUnavailable, Some(ApiErrorReason::InvalidRequest), None, "커서 유실"),
        );
        assert_eq!(lane_lost, FetchError::LaneLost("커서 유실".to_owned()));

        let unknown = classify_api_error(None, api_err(ApiErrorCode::UnknownSymbol, None, None, "없음"));
        assert_eq!(unknown, FetchError::UnknownSymbol);
    }
}
