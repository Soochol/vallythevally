use std::fmt;

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TossErrorCategory {
    AuthRevoked,
    TokenExpired,
    AuthRejected,
    IpBlocked,
    OppositePendingOrder,
    RequestInProgress,
    RateLimited,
    BusinessRejected,
    Transient,
    Unknown,
}

impl TossErrorCategory {
    pub fn meaning(self) -> &'static str {
        match self {
            TossErrorCategory::AuthRevoked => "새 토큰 발급 등으로 인증이 무효화됨",
            TossErrorCategory::TokenExpired => "접근 토큰이 만료됨",
            TossErrorCategory::AuthRejected => "인증이 거절됨",
            TossErrorCategory::IpBlocked => "허용 IP가 등록되지 않음",
            TossErrorCategory::OppositePendingOrder => "반대 방향 미체결 주문이 있음",
            TossErrorCategory::RequestInProgress => "동일 주문 요청이 처리 중임",
            TossErrorCategory::RateLimited => "요청 한도를 초과함",
            TossErrorCategory::BusinessRejected => "업무 거절",
            TossErrorCategory::Transient => "일시 장애",
            TossErrorCategory::Unknown => "알 수 없는 응답",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossErrorBody {
    pub request_id: Option<String>,
    pub code: Option<String>,
    pub message: Option<String>,
    pub data: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossError {
    pub status: Option<u16>,
    pub category: TossErrorCategory,
    pub code: Option<String>,
    pub request_id: Option<String>,
    pub message: Option<String>,
    pub retry_after_ms: Option<i64>,
}

impl TossError {
    pub fn new(status: Option<u16>, category: TossErrorCategory, code: Option<String>, request_id: Option<String>, message: Option<String>, retry_after_ms: Option<i64>) -> TossError {
        TossError { status, category, code, request_id, message, retry_after_ms }
    }

    pub fn refusal_text(&self) -> Option<&str> {
        self.code.as_deref().and_then(refusal_message).or(self.message.as_deref())
    }
}

impl fmt::Display for TossError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "토스증권 응답 거절: {}", self.category.meaning())?;
        match (self.status, &self.code) {
            (Some(status), Some(code)) => write!(f, " (HTTP {status}, 코드 {code})"),
            (Some(status), None) => write!(f, " (HTTP {status})"),
            (None, Some(code)) => write!(f, " (코드 {code})"),
            (None, None) => Ok(()),
        }
    }
}

impl std::error::Error for TossError {}

pub fn refusal_message(code: &str) -> Option<&'static str> {
    match code {
        "opposite-pending-order-exists" => Some("반대 방향 미체결 주문이 있습니다"),
        "confirm-high-value-required" => Some("1억원 이상 주문은 확인이 필요합니다"),
        "investor-exchange-not-integrated" => Some("투자자지시 거래소를 통합(SOR)으로 설정해야 주문할 수 있습니다"),
        "insufficient-buying-power" => Some("주문 가능 금액이 부족합니다"),
        "outside-order-hours" | "order-hours-closed" => Some("현재 주문할 수 없는 시간입니다"),
        "stock-restricted" => Some("현재 주문이 제한된 종목입니다"),
        "price-out-of-range" => Some("주문 가격이 허용 범위를 벗어났습니다"),
        "invalid-tick-size" => Some("주문 가격이 호가 단위에 맞지 않습니다"),
        "max-order-amount-exceeded" => Some("최대 주문 가능 금액을 초과했습니다"),
        "account-restricted" => Some("계좌 상태가 주문을 허용하지 않습니다"),
        "prerequisite-required" => Some("주문 전 필요한 사전 자격 요건이 충족되지 않았습니다"),
        "idempotency-key-conflict" => Some("같은 주문 키로 다른 내용의 주문을 보낼 수 없습니다"),
        "already-filled" => Some("이미 체결된 주문입니다"),
        "already-canceled" => Some("이미 취소된 주문입니다"),
        "already-modified" => Some("이미 정정된 주문입니다"),
        "already-rejected" => Some("거부된 주문은 정정하거나 취소할 수 없습니다"),
        "order-not-found" => Some("주문을 찾을 수 없습니다"),
        "modify-restricted" => Some("정정할 수 없는 주문입니다"),
        "cancel-restricted" => Some("취소할 수 없는 주문입니다"),
        "request-in-progress" | "already-processing" => Some("같은 주문 요청이 처리 중입니다"),
        "token-revoked" | "auth-revoked" => Some("새 토큰이 발급되어 기존 토큰이 만료되었습니다"),
        "expired-token" => Some("토큰이 만료되었습니다"),
        "access_denied" => Some("허용 IP가 등록되지 않았습니다"),
        "rate-limit-exceeded" => Some("요청 한도를 초과했습니다"),
        "maintenance" => Some("토스증권 점검 중입니다"),
        _ => None,
    }
}

#[derive(Deserialize)]
struct ApiErrorEnvelope {
    error: ApiErrorField,
    #[serde(default)]
    error_description: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ApiErrorField {
    Object(ApiErrorObject),
    OAuth2Code(String),
}

#[derive(Deserialize)]
struct ApiErrorObject {
    #[serde(default, rename = "requestId")]
    request_id: Option<String>,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    data: Option<Value>,
}

const MAX_CODE_LEN: usize = 64;
const MAX_MESSAGE_CHARS: usize = 160;

fn clean_code(text: Option<&str>) -> Option<String> {
    let trimmed = text?.trim();
    let valid = !trimmed.is_empty() && trimmed.len() <= MAX_CODE_LEN && trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then(|| trimmed.to_owned())
}

fn clean_message(text: Option<&str>) -> Option<String> {
    let trimmed = text?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let capped: String = trimmed.chars().take(MAX_MESSAGE_CHARS).collect();
    let capped = capped.trim();
    (!capped.is_empty()).then(|| capped.to_owned())
}

fn retry_after_ms_from(data: Option<&Value>) -> Option<i64> {
    let secs = data?.get("retryAfterSeconds")?.as_i64()?;
    (secs >= 0).then(|| secs.saturating_mul(1_000))
}

pub fn parse_error_body(body: &str) -> Option<TossErrorBody> {
    let envelope = serde_json::from_str::<ApiErrorEnvelope>(body).ok()?;
    match envelope.error {
        ApiErrorField::Object(object) => Some(TossErrorBody {
            request_id: clean_code(object.request_id.as_deref()),
            code: clean_code(object.code.as_deref()),
            message: clean_message(object.message.as_deref()),
            data: object.data,
        }),
        ApiErrorField::OAuth2Code(code) => Some(TossErrorBody {
            request_id: None,
            code: clean_code(Some(&code)),
            message: clean_message(envelope.error_description.as_deref()),
            data: None,
        }),
    }
}

pub fn classify_http_error(status: u16, body: &str) -> TossError {
    let parsed = parse_error_body(body);
    let code = parsed.as_ref().and_then(|item| item.code.clone());
    let request_id = parsed.as_ref().and_then(|item| item.request_id.clone());
    let retry_after_ms = parsed.as_ref().and_then(|item| retry_after_ms_from(item.data.as_ref()));
    let category = match code.as_deref() {
        Some("token-revoked" | "auth-revoked") => TossErrorCategory::AuthRevoked,
        Some("expired-token") => TossErrorCategory::TokenExpired,
        Some("invalid-token" | "invalid_client" | "login-user-not-found" | "unauthorized_client" | "invalid_grant" | "forbidden") => TossErrorCategory::AuthRejected,
        Some("access_denied") => TossErrorCategory::IpBlocked,
        Some("opposite-pending-order-exists") => TossErrorCategory::OppositePendingOrder,
        Some("request-in-progress" | "already-processing") => TossErrorCategory::RequestInProgress,
        Some("rate-limit-exceeded") => TossErrorCategory::RateLimited,
        Some("maintenance") => TossErrorCategory::Transient,
        _ if status == 401 => TossErrorCategory::AuthRejected,
        _ if status == 403 => TossErrorCategory::IpBlocked,
        _ if status == 429 => TossErrorCategory::RateLimited,
        _ if status >= 500 => TossErrorCategory::Transient,
        _ if matches!(status, 400 | 404 | 409 | 422) => TossErrorCategory::BusinessRejected,
        _ => TossErrorCategory::Unknown,
    };
    let mapped_message = code.as_deref().and_then(refusal_message).map(str::to_owned);
    let server_message = matches!(category, TossErrorCategory::BusinessRejected | TossErrorCategory::OppositePendingOrder | TossErrorCategory::RequestInProgress)
        .then(|| parsed.as_ref().and_then(|item| item.message.clone()))
        .flatten();
    TossError::new(Some(status), category, code, request_id, mapped_message.or(server_message), retry_after_ms)
}

pub fn classify_ws_error(code: &str, message: &str) -> TossError {
    let clean = clean_code(Some(code));
    let category = match clean.as_deref() {
        Some("auth-revoked") => TossErrorCategory::AuthRevoked,
        Some("server-shutdown" | "internal-error") => TossErrorCategory::Transient,
        Some("rate-limit-exceeded") => TossErrorCategory::RateLimited,
        Some("too-many-topics" | "too-many" | "wrong-format" | "no-type" | "invalid-type" | "no-codes") => TossErrorCategory::BusinessRejected,
        _ => TossErrorCategory::Unknown,
    };
    let mapped = clean.as_deref().and_then(refusal_message).map(str::to_owned);
    let fallback = (category == TossErrorCategory::BusinessRejected).then(|| clean_message(Some(message))).flatten();
    TossError::new(None, category, clean, None, mapped.or(fallback), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_error_classifier_maps_auth_ip_conflict_rate_business_and_transient_codes() {
        let revoked = classify_http_error(401, r#"{"error":{"requestId":"r1","code":"token-revoked","message":"revoked"}}"#);
        assert_eq!((revoked.category, revoked.code.as_deref(), revoked.request_id.as_deref()), (TossErrorCategory::AuthRevoked, Some("token-revoked"), Some("r1")));

        let expired = classify_http_error(401, r#"{"error":{"requestId":"r2","code":"expired-token","message":"expired"}}"#);
        assert_eq!(expired.category, TossErrorCategory::TokenExpired);

        let rejected = classify_http_error(401, r#"{"error":"invalid_client","error_description":"Client authentication failed."}"#);
        assert_eq!((rejected.category, rejected.code.as_deref()), (TossErrorCategory::AuthRejected, Some("invalid_client")));

        let ip = classify_http_error(403, r#"{"error":"access_denied","error_description":"IP address not allowed"}"#);
        assert_eq!((ip.category, ip.refusal_text()), (TossErrorCategory::IpBlocked, Some("허용 IP가 등록되지 않았습니다")));

        let opposite = classify_http_error(409, r#"{"error":{"requestId":"r3","code":"opposite-pending-order-exists","message":"동일 종목에 반대 방향의 체결 대기 주문이 있습니다."}}"#);
        assert_eq!((opposite.category, opposite.refusal_text()), (TossErrorCategory::OppositePendingOrder, Some("반대 방향 미체결 주문이 있습니다")));

        let in_progress = classify_http_error(409, r#"{"error":{"requestId":"r4","code":"request-in-progress","message":"in progress"}}"#);
        assert_eq!(in_progress.category, TossErrorCategory::RequestInProgress);

        let limited = classify_http_error(429, r#"{"error":{"requestId":"r5","code":"rate-limit-exceeded","message":"too fast","data":{"retryAfterSeconds":3}}}"#);
        assert_eq!((limited.category, limited.retry_after_ms), (TossErrorCategory::RateLimited, Some(3_000)));

        for code in ["already-filled", "already-canceled", "already-modified", "already-rejected"] {
            let terminal = classify_http_error(409, &format!(r#"{{"error":{{"requestId":"r6","code":"{code}","message":"done"}}}}"#));
            assert_eq!(terminal.category, TossErrorCategory::BusinessRejected, "{code}");
            assert!(terminal.refusal_text().is_some(), "{code}");
        }

        let high_val = classify_http_error(400, r#"{"error":{"requestId":"r7","code":"confirm-high-value-required","message":"high value"}}"#);
        assert_eq!((high_val.category, high_val.refusal_text()), (TossErrorCategory::BusinessRejected, Some("1억원 이상 주문은 확인이 필요합니다")));

        let sor = classify_http_error(422, r#"{"error":{"requestId":"r8","code":"investor-exchange-not-integrated","message":"sor"}}"#);
        assert_eq!((sor.category, sor.refusal_text()), (TossErrorCategory::BusinessRejected, Some("투자자지시 거래소를 통합(SOR)으로 설정해야 주문할 수 있습니다")));

        let bp = classify_http_error(422, r#"{"error":{"requestId":"r9","code":"insufficient-buying-power","message":"bp"}}"#);
        assert_eq!((bp.category, bp.refusal_text()), (TossErrorCategory::BusinessRejected, Some("주문 가능 금액이 부족합니다")));

        let maint = classify_http_error(503, r#"{"error":{"requestId":"r10","code":"maintenance","message":"down"}}"#);
        assert_eq!(maint.category, TossErrorCategory::Transient);

        let err500 = classify_http_error(500, "<html>500</html>");
        assert_eq!(err500.category, TossErrorCategory::Transient);
    }

    #[test]
    fn ws_error_classifier_handles_revoked_shutdown_rate_and_topic_limit() {
        assert_eq!(classify_ws_error("auth-revoked", "token is no longer valid").category, TossErrorCategory::AuthRevoked);
        assert_eq!(classify_ws_error("server-shutdown", "restarting").category, TossErrorCategory::Transient);
        assert_eq!(classify_ws_error("rate-limit-exceeded", "slow down").category, TossErrorCategory::RateLimited);
        assert_eq!(classify_ws_error("too-many-topics", "max 100").category, TossErrorCategory::BusinessRejected);
        assert_eq!(classify_ws_error("unrecognized", "what").category, TossErrorCategory::Unknown);
    }
}
