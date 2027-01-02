use contract::ops::OpsUsageCeilings;
use axum::Json;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use contract::session::ApiErrorBody;
use std::borrow::Cow;

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: Cow<'static, str>,
    retry_after_secs: Option<i64>,
    retry_at_secs: Option<i64>,
}

#[derive(serde::Serialize)]
struct TimedErrorBody {
    #[serde(flatten)]
    body: ApiErrorBody,
    #[serde(rename = "retryAt")]
    retry_at: i64,
}

impl ApiError {
    const fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self { status, code, message: Cow::Borrowed(message), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn retry_later(status: StatusCode, code: &'static str, message: impl Into<Cow<'static, str>>, now_ms: i64, retry_at_ms: i64) -> Self {
        let retry_at = (retry_at_ms + 999).div_euclid(1000);
        let wait = (retry_at - now_ms.div_euclid(1000)).max(1);
        Self { status, code, message: message.into(), retry_after_secs: Some(wait), retry_at_secs: Some(retry_at) }
    }

    pub const fn not_prepared(message: &'static str) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_prepared", message)
    }

    pub const fn status(&self) -> StatusCode {
        self.status
    }

    pub const fn code(&self) -> &'static str {
        self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    pub const fn invalid_request(message: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }

    pub fn invalid_request_message(message: impl Into<Cow<'static, str>>) -> Self {
        Self { status: StatusCode::BAD_REQUEST, code: "invalid_request", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn limits_out_of_range(ceiling: u32) -> Self {
        let message = format!("방문자 몫은 1 이상이고 전체 상한보다 작아야 하며, 전체 상한은 {ceiling}까지입니다");
        Self { status: StatusCode::BAD_REQUEST, code: "limits_out_of_range", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn assist_budget_out_of_range(ceiling_micros: i64) -> Self {
        let message = format!("하루 예산은 0달러보다 크고 {}달러 이하여야 합니다", ceiling_micros / 1_000_000);
        Self { status: StatusCode::BAD_REQUEST, code: "assist_budget_out_of_range", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub const fn assist_key_missing() -> Self {
        Self::new(StatusCode::CONFLICT, "assist_key_missing", "이 서버에는 AI 공급자 키가 없어 바꿀 수 없습니다")
    }

    pub fn feed_limits_out_of_range(ceilings: OpsUsageCeilings) -> Self {
        let message = format!("방문자 종목은 1에서 {}까지, 같은 주소의 방문자 연결은 1에서 {}까지, 계정당 연결은 1에서 {}까지입니다", ceilings.visitor_symbols, ceilings.visitor_connections_per_address, ceilings.connections_per_account);
        Self { status: StatusCode::BAD_REQUEST, code: "feed_limits_out_of_range", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn assist_calls_out_of_range(ceilings: OpsUsageCeilings) -> Self {
        let message = format!("하루 횟수는 1에서 {}까지, 한 달 횟수는 1에서 {}까지이고, 하루 횟수는 한 달 횟수보다 클 수 없습니다", ceilings.assist_day_calls, ceilings.assist_month_calls);
        Self { status: StatusCode::BAD_REQUEST, code: "assist_calls_out_of_range", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn mail_limit_out_of_range(ceilings: OpsUsageCeilings) -> Self {
        let message = format!("24시간 발송 수는 1에서 {}까지입니다", ceilings.mail_daily);
        Self { status: StatusCode::BAD_REQUEST, code: "mail_limit_out_of_range", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub const fn mail_server_missing() -> Self {
        Self::new(StatusCode::CONFLICT, "mail_server_missing", "이 서버에는 메일 서버 설정이 없어 바꿀 수 없습니다")
    }

    pub const fn hub_limits_unreadable() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "hub_limits_unreadable", "실시간 허브의 지금 상한을 읽지 못해 저장하지 않았습니다. 잠시 뒤 다시 시도해 주세요")
    }

    pub const fn provider_not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "provider_not_found", "지원하지 않는 로그인 방식입니다")
    }

    pub const fn provider_disabled() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "provider_disabled", "비활성화된 로그인 방식입니다")
    }

    pub const fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "없는 길입니다")
    }

    pub const fn method_not_allowed() -> Self {
        Self::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "허용하지 않는 메서드입니다")
    }

    pub const fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", "로그인이 필요합니다")
    }

    pub const fn forbidden() -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", "이 출처의 요청만 받습니다")
    }

    pub const fn catalog_forbidden() -> Self {
        Self::new(StatusCode::FORBIDDEN, "catalog_forbidden", "추천 테마를 게시할 권한이 없습니다")
    }

    pub const fn operator_forbidden() -> Self {
        Self::new(StatusCode::FORBIDDEN, "operator_forbidden", "운영자만 사용할 수 있습니다")
    }

    pub const fn forbidden_action(message: &'static str) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", message)
    }

    pub fn sanctioned(message: impl Into<Cow<'static, str>>) -> Self {
        Self { status: StatusCode::FORBIDDEN, code: "sanctioned", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub fn chat_paused(message: impl Into<Cow<'static, str>>) -> Self {
        Self { status: StatusCode::FORBIDDEN, code: "chat_paused", message: message.into(), retry_after_secs: None, retry_at_secs: None }
    }

    pub const fn nickname_required() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "nickname_required", "닉네임을 먼저 설정해 주세요")
    }

    pub const fn conflict(code: &'static str, message: &'static str) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }

    pub const fn account_changed() -> Self {
        Self::conflict("account_changed", "다른 계정으로 로그인되어 있습니다")
    }

    pub const fn unsupported_image_type() -> Self {
        Self::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type", "PNG, JPEG, WebP 이미지만 올릴 수 있습니다")
    }

    pub const fn payload_too_large(message: &'static str) -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", message)
    }

    pub const fn unsupported_media_type() -> Self {
        Self::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type", "본문은 application/json이어야 합니다")
    }

    pub const fn bad_signature() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "bad_signature", "기기 서명이 맞지 않습니다")
    }

    pub const fn stale_signature() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "stale_signature", "기기 서명 시각이 허용 범위 밖입니다")
    }

    pub const fn replayed_signature() -> Self {
        Self::new(StatusCode::CONFLICT, "replayed_signature", "이미 쓴 기기 서명입니다")
    }

    pub const fn device_key_required() -> Self {
        Self::new(StatusCode::CONFLICT, "device_key_required", "세션에 기기 서명 키가 없습니다")
    }

    pub const fn device_key_bound() -> Self {
        Self::new(StatusCode::CONFLICT, "device_key_bound", "세션에 다른 기기 서명 키가 묶여 있습니다")
    }

    pub const fn idempotency_conflict() -> Self {
        Self::new(StatusCode::CONFLICT, "idempotency_conflict", "같은 주문 키로 다른 주문이 이미 기록되어 있습니다")
    }

    pub const fn unknown_pending() -> Self {
        Self::new(StatusCode::CONFLICT, "unknown_pending", "결과를 확인하는 주문이 있어 새 주문을 잠시 막았습니다. 취소는 할 수 있습니다")
    }

    pub const fn order_intent_not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "order_intent_not_found", "기록된 주문 의도가 없습니다")
    }

    pub const fn order_intent_closed() -> Self {
        Self::new(StatusCode::CONFLICT, "order_intent_closed", "이미 닫혔거나 만료된 주문이라 보내지 않습니다")
    }

    pub const fn result_conflict() -> Self {
        Self::new(StatusCode::CONFLICT, "result_conflict", "이 주문에는 다른 결과가 이미 기록되어 있습니다")
    }

    pub fn mail_limited(wait_secs: i64) -> Self {
        Self {
            retry_after_secs: Some(wait_secs),
            ..Self::new(StatusCode::TOO_MANY_REQUESTS, "mail_limited", "메일을 여러 번 보냈습니다. 잠시 뒤 다시 받아 주세요.")
        }
    }

    pub const fn mail_failed() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "mail_failed", "메일을 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.")
    }

    pub const fn login_busy() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "login_busy", "로그인 요청이 많아 잠시 받지 않습니다. 잠시 뒤 다시 시작해 주세요.")
    }

    pub const fn connector_unavailable() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "connector_unavailable", "지금은 앱 로그인을 확인할 수 없습니다")
    }

    pub const fn account_limit() -> Self {
        Self::new(StatusCode::FORBIDDEN, "account_limit", "가입 인원이 가득 찼습니다. 자리가 나면 다시 열립니다.")
    }

    pub const fn signup_paused() -> Self {
        Self::new(StatusCode::FORBIDDEN, "signup_paused", "지금은 새 가입을 잠시 받지 않습니다. 이미 가입한 계정은 그대로 로그인할 수 있습니다.")
    }

    pub const fn account_not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "account_not_found", "계정이 없습니다")
    }

    pub const fn legal_not_ready() -> Self {
        Self::new(StatusCode::CONFLICT, "legal_not_ready", "운영 주체 정보가 채워지기 전에는 가입 상한을 100 이상으로 올릴 수 없습니다")
    }

    pub const fn too_many_requests() -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.")
    }

    pub fn too_many_requests_after(wait_ms: i64) -> Self {
        Self { retry_after_secs: Some(((wait_ms + 999) / 1_000).max(1)), ..Self::too_many_requests() }
    }

    pub fn too_many_requests_with_message(wait_ms: i64, message: &'static str) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code: "rate_limited",
            message: Cow::Borrowed(message),
            retry_after_secs: Some(((wait_ms + 999) / 1_000).max(1)),
            retry_at_secs: None,
        }
    }

    pub fn too_many_requests_until(retry_at_ms: i64) -> Self {
        Self { retry_at_secs: Some((retry_at_ms + 999).div_euclid(1000)), ..Self::too_many_requests() }
    }

    pub const fn vault_reads_exhausted() -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "vault_reads_exhausted", "금고 묶음 내려받기가 한 시간 한도를 넘었습니다")
    }

    pub const fn document_not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "document_not_found", "문서가 없습니다")
    }

    pub const fn account_documents_full() -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, "account_documents_full", "계정 문서 전체 크기 상한을 넘습니다")
    }

    pub const fn from_rejection(status: StatusCode) -> Self {
        match status.as_u16() {
            413 => Self::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", "본문이 너무 큽니다"),
            _ => Self::new(StatusCode::BAD_REQUEST, "invalid_request", "요청을 처리할 수 없습니다"),
        }
    }

    pub const fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "서버 오류입니다")
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        if matches!(&error, sqlx::Error::Database(database) if database.message().contains("account_closing")) {
            return Self::account_not_found();
        }
        tracing::error!(%error, "저장소 오류");
        Self::internal()
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ApiErrorBody { code: self.code.to_owned(), message: self.message.into_owned() };
        let mut response = match self.retry_at_secs {
            Some(retry_at) => (self.status, Json(TimedErrorBody { body, retry_at })).into_response(),
            None => (self.status, Json(body)).into_response(),
        };
        if let Some(seconds) = self.retry_after_secs
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response.headers_mut().insert(RETRY_AFTER, value);
        }
        response
    }
}
