mod buckets;
pub(crate) mod signup;
#[cfg(test)]
mod tests;

use crate::app::{AppState, Shared};
use crate::config::ConfigError;
use crate::error::ApiError;
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use buckets::{Limiter, Rate};
use contract::ticket::AccountId;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};

const CLIENT_IP_HEADER_NAME: &str = "TIKK_API_CLIENT_IP_HEADER";
const LEGAL_READY_NAME: &str = "TIKK_API_LEGAL_READY";

static REQUESTS_PER_IP: [Rate; 1] = [Rate::per_second(50, 50)];
static LOGINS_PER_IP: [Rate; 2] = [Rate::per_minute(10), Rate::per_hour(60)];
static DOCUMENT_WRITES: [Rate; 1] = [Rate::per_second(5, 30)];
static VAULT_WRITES: [Rate; 1] = [Rate::per_minute(6)];
static KEY_OWNER_CLAIMS: [Rate; 1] = [Rate::per_minute(12)];
static ORDER_WRITES: [Rate; 1] = [Rate::per_second(10, 50)];
static ACCOUNT_DELETES: [Rate; 1] = [Rate::per_hour(3)];

#[derive(Debug, Clone, Default)]
pub struct GuardSettings {
    pub client_ip_header: Option<HeaderName>,
    pub legal_ready: bool,
}

impl GuardSettings {
    pub fn from_values(values: &HashMap<String, String>, bind: SocketAddr) -> Result<GuardSettings, ConfigError> {
        let get = |name: &str| values.get(name).filter(|value| !value.is_empty()).map(String::as_str);
        let client_ip_header = get(CLIENT_IP_HEADER_NAME)
            .map(|value| value.parse::<HeaderName>().map_err(|_| ConfigError(format!("{CLIENT_IP_HEADER_NAME}는 HTTP 헤더 이름이어야 합니다"))))
            .transpose()?;
        if client_ip_header.is_some() && !bind.ip().is_loopback() {
            return Err(ConfigError(format!("{CLIENT_IP_HEADER_NAME}는 TIKK_API_BIND가 루프백일 때만 씁니다")));
        }
        let legal_ready = match get(LEGAL_READY_NAME) {
            None | Some("0") => false,
            Some("1") => true,
            Some(_) => return Err(ConfigError(format!("{LEGAL_READY_NAME}는 0 또는 1입니다"))),
        };
        Ok(GuardSettings { client_ip_header, legal_ready })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LoginStep {
    Start,
    Callback,
}

impl LoginStep {
    fn of(path: &str) -> Option<LoginStep> {
        let segments: Vec<&str> = path.split('/').collect();
        match segments.as_slice() {
            ["", "v1", "auth" | "session", _, "start"] => Some(LoginStep::Start),
            ["", "v1", "auth", _, "callback"] => Some(LoginStep::Callback),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AccountWrite {
    Document,
    Vault,
    KeyOwnerClaim,
    Order,
    AccountDelete,
}

impl AccountWrite {
    fn of(method: &Method, path: &str) -> Option<AccountWrite> {
        let changes = matches!(*method, Method::PUT | Method::PATCH | Method::DELETE);
        match path {
            "/v1/orders/intent" | "/v1/orders/result" if method == Method::POST => Some(AccountWrite::Order),
            "/v1/key-owners/claim" if method == Method::POST => Some(AccountWrite::KeyOwnerClaim),
            "/v1/vault-blob" if changes => Some(AccountWrite::Vault),
            "/v1/account" if method == Method::DELETE => Some(AccountWrite::AccountDelete),
            _ if changes && path.starts_with("/v1/documents/") => Some(AccountWrite::Document),
            _ => None,
        }
    }
}

struct Limits {
    requests: Limiter<IpAddr>,
    login_starts: Limiter<IpAddr>,
    login_callbacks: Limiter<IpAddr>,
    documents: Limiter<AccountId>,
    vault: Limiter<AccountId>,
    key_owner_claims: Limiter<AccountId>,
    orders: Limiter<AccountId>,
    account_deletes: Limiter<AccountId>,
}

impl Limits {
    fn new() -> Limits {
        Limits {
            requests: Limiter::new(&REQUESTS_PER_IP),
            login_starts: Limiter::new(&LOGINS_PER_IP),
            login_callbacks: Limiter::new(&LOGINS_PER_IP),
            documents: Limiter::new(&DOCUMENT_WRITES),
            vault: Limiter::new(&VAULT_WRITES),
            key_owner_claims: Limiter::new(&KEY_OWNER_CLAIMS),
            orders: Limiter::new(&ORDER_WRITES),
            account_deletes: Limiter::new(&ACCOUNT_DELETES),
        }
    }

    fn login(&self, step: LoginStep) -> &Limiter<IpAddr> {
        match step {
            LoginStep::Start => &self.login_starts,
            LoginStep::Callback => &self.login_callbacks,
        }
    }

    fn account(&self, write: AccountWrite) -> &Limiter<AccountId> {
        match write {
            AccountWrite::Document => &self.documents,
            AccountWrite::Vault => &self.vault,
            AccountWrite::KeyOwnerClaim => &self.key_owner_claims,
            AccountWrite::Order => &self.orders,
            AccountWrite::AccountDelete => &self.account_deletes,
        }
    }
}

enum Refused {
    Request { wait_ms: i64 },
    LoginPage { wait_ms: i64 },
}

pub(crate) struct Admission {
    limits: Option<Limits>,
    settings: GuardSettings,
    pub(crate) signup_changes: tokio::sync::Mutex<()>,
}

impl Admission {
    pub(crate) fn unlimited() -> Admission {
        Admission { limits: None, settings: GuardSettings::default(), signup_changes: tokio::sync::Mutex::new(()) }
    }

    pub(crate) fn limited(settings: GuardSettings) -> Admission {
        Admission { limits: Some(Limits::new()), settings, signup_changes: tokio::sync::Mutex::new(()) }
    }

    pub(crate) fn legal_ready(&self) -> bool {
        self.settings.legal_ready
    }

    pub(crate) fn came_through_ingress(&self, headers: &HeaderMap) -> bool {
        self.settings.client_ip_header.as_ref().is_some_and(|name| headers.contains_key(name))
    }

    fn client_ip(&self, headers: &HeaderMap) -> Option<IpAddr> {
        let name = self.settings.client_ip_header.as_ref()?;
        let line = headers.get_all(name).iter().next_back()?.to_str().ok()?;
        line.rsplit(',').next()?.trim().parse::<IpAddr>().ok().map(|address| address.to_canonical())
    }

    async fn check(&self, state: &AppState, method: &Method, path: &str, headers: &HeaderMap) -> Result<(), Refused> {
        let Some(limits) = &self.limits else { return Ok(()) };
        let now_ms = state.clock.now_ms();
        if let Some(address) = self.client_ip(headers) {
            limits.requests.admit(address, now_ms).map_err(|wait_ms| Refused::Request { wait_ms })?;
            if let Some(step) = LoginStep::of(path) {
                limits.login(step).admit(address, now_ms).map_err(|wait_ms| Refused::LoginPage { wait_ms })?;
            }
        }
        if let Some(write) = AccountWrite::of(method, path)
            && state.require_optional_app_or_vault_origin(headers).is_ok()
            && let Ok((_, record)) = state.session(headers).await
        {
            limits.account(write).admit(record.account, now_ms).map_err(|wait_ms| Refused::Request { wait_ms })?;
        }
        Ok(())
    }
}

pub(crate) fn require_operator(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    if state.admission.came_through_ingress(headers) {
        return Err(ApiError::not_found());
    }
    state.require_internal(headers)
}

fn retry_after(mut response: Response, wait_ms: i64) -> Response {
    let seconds = ((wait_ms + 999) / 1_000).max(1);
    if let Ok(value) = HeaderValue::from_str(&seconds.to_string()) {
        response.headers_mut().insert(RETRY_AFTER, value);
    }
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn login_limited_page() -> Response {
    let body = "<!doctype html><meta charset=\"utf-8\"><title>로그인 대기</title><p>요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.</p>";
    (StatusCode::TOO_MANY_REQUESTS, [(CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}

pub(crate) async fn gate(State(state): Shared, request: Request, next: Next) -> Response {
    let (parts, body) = request.into_parts();
    match state.admission.check(&state, &parts.method, parts.uri.path(), &parts.headers).await {
        Ok(()) => next.run(Request::from_parts(parts, body)).await,
        Err(Refused::Request { wait_ms }) => state.vault_cors(&parts.headers, retry_after(ApiError::too_many_requests().into_response(), wait_ms)),
        Err(Refused::LoginPage { wait_ms }) => retry_after(login_limited_page(), wait_ms),
    }
}
