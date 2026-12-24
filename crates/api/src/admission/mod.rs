mod buckets;
pub(crate) mod signup;
#[cfg(test)]
mod tests;

use crate::app::Shared;
use crate::config::ConfigError;
use crate::error::ApiError;
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use buckets::{Limiter, PRUNE_ABOVE_BUCKETS, Rate};
use contract::ticket::AccountId;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

const CLIENT_IP_HEADER_NAME: &str = "TIKK_API_CLIENT_IP_HEADER";
const LEGAL_READY_NAME: &str = "TIKK_API_LEGAL_READY";

static REQUESTS_PER_IP: [Rate; 1] = [Rate::per_second(50, 200)];
static LOGINS_PER_IP: [Rate; 2] = [Rate::per_minute(10), Rate::per_hour(60)];
static DOCUMENT_WRITES: [Rate; 1] = [Rate::per_second(5, 30)];
static VAULT_WRITES: [Rate; 1] = [Rate::per_minute(6)];
static KEY_OWNER_CLAIMS: [Rate; 1] = [Rate::per_minute(12)];
static ORDER_WRITES: [Rate; 1] = [Rate::per_second(10, 50)];
static ACCOUNT_DELETES: [Rate; 1] = [Rate::per_hour(3)];
static VISITOR_TICKETS_PER_IP: [Rate; 1] = [Rate::per_second(1, 30)];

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
pub(crate) enum AccountWrite {
    Document,
    Vault,
    KeyOwnerClaim,
    Order,
    AccountDelete,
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
    visitor_tickets: Limiter<IpAddr>,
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
            visitor_tickets: Limiter::new(&VISITOR_TICKETS_PER_IP),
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
    NotFound,
    Request { retry_at_ms: i64, wait_ms: i64 },
    LoginPage { wait_ms: i64 },
}

pub(crate) struct Admission {
    limits: Option<Limits>,
    settings: GuardSettings,
    refused_requests: AtomicU64,
    warned_at_ms: Mutex<HashMap<IpAddr, i64>>,
    pub(crate) signup_changes: tokio::sync::Mutex<()>,
}

impl Admission {
    pub(crate) fn unlimited() -> Admission {
        Admission { limits: None, settings: GuardSettings::default(), refused_requests: AtomicU64::new(0), warned_at_ms: Mutex::default(), signup_changes: tokio::sync::Mutex::new(()) }
    }

    pub(crate) fn limited(settings: GuardSettings) -> Admission {
        Admission { limits: Some(Limits::new()), settings, refused_requests: AtomicU64::new(0), warned_at_ms: Mutex::default(), signup_changes: tokio::sync::Mutex::new(()) }
    }

    pub(crate) fn refused_requests(&self) -> u64 {
        self.refused_requests.load(Ordering::Relaxed)
    }

    fn note_refused_request(&self, address: IpAddr, path: &str, now_ms: i64) {
        self.refused_requests.fetch_add(1, Ordering::Relaxed);
        let mut warned = self.warned_at_ms.lock().expect("IP 한도 경고 잠금");
        if warned.len() > PRUNE_ABOVE_BUCKETS {
            warned.retain(|_, at_ms| now_ms - *at_ms < crate::read_limit::REJECTION_WARN_EVERY_MS);
        }
        if warned.get(&address).is_some_and(|at_ms| now_ms - *at_ms < crate::read_limit::REJECTION_WARN_EVERY_MS) {
            return;
        }
        warned.insert(address, now_ms);
        drop(warned);
        tracing::warn!(client = %client_fingerprint(address), route = %route_of(path), "IP 요청 한도로 거절했습니다");
    }

    pub(crate) fn legal_ready(&self) -> bool {
        self.settings.legal_ready
    }

    pub(crate) fn came_through_ingress(&self, headers: &HeaderMap) -> bool {
        self.settings.client_ip_header.as_ref().is_some_and(|name| headers.contains_key(name))
    }

    pub(crate) fn client_ip(&self, headers: &HeaderMap) -> Option<IpAddr> {
        let name = self.settings.client_ip_header.as_ref()?;
        let line = headers.get_all(name).iter().next_back()?.to_str().ok()?;
        line.rsplit(',').next()?.trim().parse::<IpAddr>().ok().map(|address| address.to_canonical())
    }

    pub(crate) fn admit_write(&self, account: AccountId, write: AccountWrite, now_ms: i64) -> Result<(), ApiError> {
        let Some(limits) = &self.limits else { return Ok(()) };
        limits.account(write).admit(account, now_ms).map_err(ApiError::too_many_requests_after)
    }

    pub(crate) fn admit_visitor_ticket(&self, network: IpAddr, now_ms: i64) -> Result<(), ApiError> {
        let Some(limits) = &self.limits else { return Ok(()) };
        limits.visitor_tickets.admit(network, now_ms).map_err(ApiError::too_many_requests_after)
    }

    fn check(&self, now_ms: i64, method: &Method, path: &str, headers: &HeaderMap) -> Result<(), Refused> {
        if path.starts_with("/internal/") && self.came_through_ingress(headers) {
            return Err(Refused::NotFound);
        }
        let Some(limits) = &self.limits else { return Ok(()) };
        if let Some(address) = self.client_ip(headers) {
            let login = matches!(*method, Method::GET | Method::HEAD).then(|| LoginStep::of(path)).flatten();
            limits.requests.admit(address, now_ms).map_err(|wait_ms| {
                self.note_refused_request(address, path, now_ms);
                match login {
                    Some(_) => Refused::LoginPage { wait_ms },
                    None => Refused::Request { retry_at_ms: now_ms + wait_ms, wait_ms },
                }
            })?;
            if let Some(step) = login {
                limits.login(step).admit(address, now_ms).map_err(|wait_ms| Refused::LoginPage { wait_ms })?;
            }
        }
        Ok(())
    }
}

pub(crate) fn visitor_network(address: IpAddr) -> IpAddr {
    match address {
        IpAddr::V4(_) => address,
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & (u128::MAX << 64))),
    }
}

pub(crate) fn client_fingerprint(address: IpAddr) -> String {
    crate::secrets::sha256(&address.to_string()).iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

fn route_of(path: &str) -> String {
    path.split('/').take(3).collect::<Vec<_>>().join("/")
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
    match state.admission.check(state.clock.now_ms(), &parts.method, parts.uri.path(), &parts.headers) {
        Ok(()) => next.run(Request::from_parts(parts, body)).await,
        Err(Refused::NotFound) => ApiError::not_found().into_response(),
        Err(Refused::Request { retry_at_ms, wait_ms }) => state.vault_cors(&parts.headers, retry_after(ApiError::too_many_requests_until(retry_at_ms).into_response(), wait_ms)),
        Err(Refused::LoginPage { wait_ms }) => retry_after(login_limited_page(), wait_ms),
    }
}
