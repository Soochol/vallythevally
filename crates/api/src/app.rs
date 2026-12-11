use crate::admission::{AccountWrite, Admission, GuardSettings};
use crate::admission::signup::Entry;
use crate::clock::Clock;
use crate::config::ApiConfig;
use crate::error::ApiError;
use crate::idp::{AuthorizeParams, CodeGrant, IdpClient};
use crate::secrets::{Secret, random_bytes, random_string, s256_challenge, sha256};
use crate::store::{CellSlot, DeviceBind, NewPendingLogin, PendingLoginSlot, SESSION_ABSOLUTE_SECONDS, SessionRecord, Store};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, RawQuery, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, COOKIE, LOCATION, ORIGIN, RETRY_AFTER, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use contract::audit::{AuditEvent, AuditPage, MAX_AUDIT_PAGE, TICKET_REFUSAL_AUDIT_WINDOW_MS};
use contract::device::{DeviceKeyBinding, check_signed_at};
use contract::secret::SecretText;
use contract::serving::ServingPorts;
use contract::session::{LoginProvider, SessionView};
use contract::ticket::{Audience, TicketClaims, TicketGrant, TicketId, TicketPublicKey, TicketRequest, TicketSigner};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;

const SESSION_TOKEN_LENGTH: usize = 43;
const LOGIN_COOKIE_SECONDS: u32 = 600;
const BODY_LIMIT: usize = 4096;
const CONNECTOR_TOKEN_MAX: usize = 256;

pub(crate) struct AppState {
    pub(crate) store: Store,
    pub(crate) idp: IdpClient,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) config: ApiConfig,
    signer: TicketSigner,
    session_cookie_name: &'static str,
    login_cookie_prefix: &'static str,
    pub(crate) gateway: Option<Arc<dyn crate::accumulate::AccumulateGateway>>,
    read_limits: crate::read_limit::ReadLimits,
    pub(crate) vault_reads: crate::vault_blob::VaultReads,
    pub(crate) app_login: crate::app_login::AppLogin,
    pub(crate) shutdown: tokio::sync::watch::Receiver<bool>,
    pub(crate) assist: crate::script_assist::Assist,
    connector: Option<Arc<dyn crate::connector::ConnectorVerifier>>,
    reads: Option<Arc<shared_reads::Reads>>,
    pub(crate) admission: Admission,
    pub(crate) ports: ServingPorts,
}

impl AppState {
    pub(crate) fn revoke_feed(&self, account: contract::ticket::AccountId) {
        if let Some(gate) = self.ports.account_gate.get() {
            gate.revoke(account);
        }
    }

    pub(crate) fn configured_max_accounts(&self) -> u32 {
        self.config.max_accounts
    }

    pub(crate) fn cells(&self) -> crate::config::CellPlan {
        self.config.cells
    }

    pub(crate) fn roles(&self) -> crate::roles::Roles<'_> {
        crate::roles::Roles { operators: &self.config.operator.accounts, catalog_editors: &self.config.catalog_editors }
    }

    pub(crate) fn operator_config(&self) -> &crate::config::OperatorConfig {
        &self.config.operator
    }

    pub(crate) fn max_accounts(&self) -> u32 {
        self.config.max_accounts
    }

    pub(crate) fn shared_reads(&self) -> Option<&shared_reads::Reads> {
        self.reads.as_deref()
    }

    pub(crate) fn rejected_reads(&self, class: crate::read_limit::ReadClass) -> u64 {
        self.read_limits.rejected(class)
    }

    pub(crate) fn is_catalog_editor(&self, account: contract::ticket::AccountId) -> bool {
        self.roles().is_catalog_editor(account)
    }

    pub(crate) fn catalog_token(&self) -> Option<&Secret> {
        self.config.catalog_token.as_ref()
    }
}

pub(crate) type Shared = State<Arc<AppState>>;

pub fn router(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>) -> Router {
    router_with_reads(config, store, signer, clock, None)
}

struct StoreDocuments(Store);

impl shared_reads::AccountDocuments for StoreDocuments {
    fn heatmap_themes(&self, account: contract::ticket::AccountId) -> shared_reads::DocumentFuture<'_> {
        Box::pin(async move {
            let found = self.0.document(account, contract::documents::DocumentKind::HeatmapThemes, contract::documents::SINGLETON_DOCUMENT_ID).await.map_err(|error| error.to_string())?;
            Ok(found.and_then(|document| document.body))
        })
    }
}

pub fn router_with_reads(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, reads: Option<Arc<shared_reads::Reads>>) -> Router {
    router_with_gateway(config, store, signer, clock, reads, None)
}

pub fn router_with_gateway(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, reads: Option<Arc<shared_reads::Reads>>, gateway: Option<Arc<dyn crate::accumulate::AccumulateGateway>>) -> Router {
    router_with_shutdown(config, store, signer, clock, reads, gateway, tokio::sync::watch::channel(false).1)
}

pub struct Extras {
    pub reads: Option<Arc<shared_reads::Reads>>,
    pub gateway: Option<Arc<dyn crate::accumulate::AccumulateGateway>>,
    pub shutdown: tokio::sync::watch::Receiver<bool>,
    pub assist: crate::script_assist::Assist,
    pub connector: Option<Arc<dyn crate::connector::ConnectorVerifier>>,
}

pub fn router_with_shutdown(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, reads: Option<Arc<shared_reads::Reads>>, gateway: Option<Arc<dyn crate::accumulate::AccumulateGateway>>, shutdown: tokio::sync::watch::Receiver<bool>) -> Router {
    router_with_assist(config, store, signer, clock, Extras { reads, gateway, shutdown, assist: crate::script_assist::Assist::disabled(), connector: None })
}

pub fn router_with_assist(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras) -> Router {
    router_admitting(config, store, signer, clock, extras, Admission::unlimited(), ServingPorts::default())
}

pub fn router_with_guard(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras, guard: GuardSettings) -> Router {
    router_with_ports(config, store, signer, clock, extras, guard, ServingPorts::default())
}

pub fn router_with_ports(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras, guard: GuardSettings, ports: ServingPorts) -> Router {
    router_admitting(config, store, signer, clock, extras, Admission::limited(guard), ports)
}

fn router_admitting(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras, admission: Admission, ports: ServingPorts) -> Router {
    let Extras { reads, gateway, shutdown, assist, connector } = extras;
    let reads_router = reads.as_ref().map(|reads| reads.router(Some(Arc::new(StoreDocuments(store.clone())))));
    let secure = config.public_url.is_secure();
    let source_budget = reads.as_deref().and_then(shared_reads::Reads::query_settings).map(|query| crate::read_limit::SourceBudget { per_second: query.per_second, burst: query.burst });
    let state = Arc::new(AppState {
        store,
        idp: IdpClient::new(&config),
        clock,
        config,
        signer,
        session_cookie_name: if secure { "__Host-tikk_session" } else { "tikk_session" },
        login_cookie_prefix: if secure { "__Host-tikk_login_" } else { "tikk_login_" },
        gateway,
        read_limits: crate::read_limit::ReadLimits::with_source_budget(source_budget.unwrap_or_default()),
        vault_reads: crate::vault_blob::VaultReads::default(),
        app_login: crate::app_login::AppLogin::default(),
        shutdown,
        assist,
        connector,
        reads,
        admission,
        ports,
    });
    crate::script_assist::spawn_sweeper(&state);
    let signed_in_reads = reads_router.map(|reads| reads.route_layer(axum::middleware::from_fn_with_state(state.clone(), signed_in)));
    let app = Router::new()
        .route("/api/server-mode", get(server_mode))
        .route("/v1/auth/{provider}/start", get(start_login))
        .route("/v1/session/{provider}/start", get(start_login))
        .route("/v1/auth/{provider}/callback", get(callback))
        .route("/v1/session", get(current_session))
        .route("/v1/session/connector", post(connector_session))
        .route("/v1/session/logout", post(logout))
        .route("/v1/account", delete(delete_account))
        .route("/v1/device-key", post(bind_device_key))
        .route("/v1/tickets", post(issue_ticket))
        .route("/v1/ticket-key", get(ticket_key))
        .route("/internal/v1/health", get(health))
        .route("/v1/audit", get(audit))
        .route("/internal/v1/audit", post(gateway_audit))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .merge(crate::documents::routes())
        .merge(crate::accumulate::routes().layer(axum::middleware::from_fn_with_state(state.clone(), accumulate_lease_gate)))
        .merge(crate::internal_orders::routes())
        .merge(crate::gateway_drain::routes())
        .merge(crate::key_owner::routes())
        .merge(crate::orders_user::routes())
        .merge(crate::vault_blob::routes())
        .merge(crate::app_login::routes())
        .merge(crate::heatmap_catalog::routes())
        .merge(crate::script_assist::routes())
        .merge(crate::ops::routes(state.clone()))
        .merge(crate::admission::signup::routes())
        .fallback(|| async { ApiError::not_found() })
        .method_not_allowed_fallback(|| async { ApiError::method_not_allowed() })
        .with_state(state.clone());
    let routes = match signed_in_reads {
        Some(reads) => reads.method_not_allowed_fallback(|| async { server::shared_reads::method_not_allowed() }).merge(app),
        None => app,
    };
    routes
        .layer(axum::middleware::from_fn_with_state(state, crate::admission::gate))
        .layer(axum::middleware::map_response(no_store))
}

async fn accumulate_lease_gate(State(state): Shared, request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let grants_lease = request.method() == axum::http::Method::PUT && request.uri().path() == "/v1/accumulate/lease";
    if grants_lease && state.config.accumulate == crate::settings::ScheduledRuns::Off {
        return ApiError::accumulate_off().into_response();
    }
    next.run(request).await
}

async fn signed_in(State(state): Shared, request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let mut request = request;
    match state.session(request.headers()).await {
        Ok((_, record)) => {
            let class = crate::read_limit::ReadClass::of(request.uri().path());
            let now_ms = state.clock.now_ms();
            if let Err(retry_at_ms) = state.read_limits.admit(record.account, class, now_ms) {
                if state.read_limits.claim_rejection_warning(record.account, class, now_ms) {
                    tracing::warn!(account = %account_fingerprint(record.account), class = class.label(), "계정 읽기 한도로 거절했습니다");
                }
                let spread_ms = if class.is_fetched_by_open_windows() { state.read_limits.next_retry_spread_ms() } else { 0 };
                return read_limited(class, now_ms, retry_at_ms + spread_ms);
            }
            request.extensions_mut().insert(shared_reads::ReadAccount(record.account));
            let response = next.run(request).await;
            if response.status().is_success() && response.extensions().get::<shared_reads::AnsweredWithoutSource>().is_some() {
                state.read_limits.refund(record.account, class);
            }
            response
        }
        Err(error) => error.into_response(),
    }
}

fn account_fingerprint(account: contract::ticket::AccountId) -> String {
    sha256(&account.to_base64url()).iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn read_limited(class: crate::read_limit::ReadClass, now_ms: i64, retry_at_ms: i64) -> Response {
    let message = match class {
        crate::read_limit::ReadClass::Operator => "시세 조회가 너무 잦습니다. 잠시 뒤 다시 묻습니다",
        crate::read_limit::ReadClass::Shared => "공용 자료 조회가 너무 잦습니다. 잠시 뒤 다시 묻습니다",
        crate::read_limit::ReadClass::Backtest => "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요",
        crate::read_limit::ReadClass::BacktestSweep => "민감도 스윕 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요",
        crate::read_limit::ReadClass::PatternSearch => "유사 패턴 검색이 너무 잦습니다. 잠시 뒤 다시 검색하세요",
        crate::read_limit::ReadClass::Ops => "운영 조회가 너무 잦습니다. 잠시 뒤 다시 묻습니다",
    };
    let cause = if class.is_fetched_by_open_windows() { ACCOUNT_READ_LIMITED } else { RATE_LIMITED };
    retry_later(StatusCode::TOO_MANY_REQUESTS, cause, message, now_ms, retry_at_ms)
}

pub(crate) type RetryCause = (server::api::ApiErrorCode, Option<server::api::ApiErrorReason>);

pub(crate) const RATE_LIMITED: RetryCause = (server::api::ApiErrorCode::KiwoomUnavailable, Some(server::api::ApiErrorReason::RateLimited));
const ACCOUNT_READ_LIMITED: RetryCause = (server::api::ApiErrorCode::KiwoomUnavailable, Some(server::api::ApiErrorReason::AccountReadLimit));

pub(crate) fn retry_later(status: StatusCode, (code, reason): RetryCause, message: &str, now_ms: i64, retry_at_ms: i64) -> Response {
    let retry_at = (retry_at_ms + 999).div_euclid(1000);
    let body = server::api::ApiError {
        error: server::api::ApiErrorBody {
            code,
            message: message.to_owned(),
            reason,
            retry_at: Some(server::api::UnixSeconds(retry_at)),
            manual_action_required: false,
            link_closure: server::api::LinkClosure::NotClosed,
        },
    };
    let mut response = (status, Json(body)).into_response();
    let wait = (retry_at - now_ms.div_euclid(1000)).max(1);
    if let Ok(value) = HeaderValue::from_str(&wait.to_string()) {
        response.headers_mut().insert(RETRY_AFTER, value);
    }
    response
}

async fn server_mode(State(state): Shared) -> Json<server::public::ServerMode> {
    let calendar = match state.reads.as_deref() {
        Some(reads) => reads.calendar_snapshot_async(reads.clock_now().kst_date()).await,
        None => server::calendar::CalendarSnapshot::weekdays_only(domain::KstTime::from_unix(state.clock.now_secs()).kst_date()),
    };
    Json(server::public::ServerMode::new(server::public::ServerModeKind::Public, calendar))
}

async fn health(State(state): Shared) -> Response {
    Json(serde_json::json!({ "gatewayScheduler": state.gateway.is_some(), "cells": state.cells().cells(), "storage": state.store.storage_stats() })).into_response()
}

async fn no_store(response: Response) -> Response {
    let plain_client_error = response.status().is_client_error()
        && response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|value| value.starts_with("text/plain"));
    let mut response = if plain_client_error { ApiError::from_rejection(response.status()).into_response() } else { response };
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(cookie_name, _)| *cookie_name == name)
        .map(|(_, value)| value.to_owned())
}

pub(crate) fn redirect(location: &str) -> Response {
    match HeaderValue::from_str(location) {
        Ok(value) => (StatusCode::FOUND, [(LOCATION, value)]).into_response(),
        Err(_) => ApiError::internal().into_response(),
    }
}

pub(crate) fn with_cookie(mut response: Response, cookie: &str) -> Response {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().append(SET_COOKIE, value);
    }
    response
}

impl AppState {
    fn secure_suffix(&self) -> &'static str {
        if self.config.public_url.is_secure() { "; Secure" } else { "" }
    }

    pub(crate) fn login_cookie(&self, idp_state: &str, value: &str, max_age: u32) -> String {
        format!("{}{idp_state}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{}", self.login_cookie_prefix, self.secure_suffix())
    }

    pub(crate) fn session_cookie(&self, value: &str, max_age: i64) -> String {
        format!("{}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{}", self.session_cookie_name, self.secure_suffix())
    }

    fn session_token(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, self.session_cookie_name).filter(|token| token.len() == SESSION_TOKEN_LENGTH)
    }

    pub(crate) async fn session(&self, headers: &HeaderMap) -> Result<(String, SessionRecord), ApiError> {
        let token = self.session_token(headers).ok_or_else(ApiError::unauthorized)?;
        let record = self.store.touch_session(&token, self.clock.now_secs()).await?.ok_or_else(ApiError::unauthorized)?;
        Ok((token, record))
    }

    pub(crate) fn enabled_provider(&self, raw: &str) -> Result<LoginProvider, ApiError> {
        let provider = LoginProvider::parse(raw).ok_or_else(ApiError::provider_not_found)?;
        if !self.idp.is_enabled(provider) {
            return Err(ApiError::provider_disabled());
        }
        Ok(provider)
    }

    pub(crate) fn vault_cors(&self, headers: &HeaderMap, mut response: Response) -> Response {
        let Some(vault) = self.config.vault_origin.as_deref() else { return response };
        if headers.get(ORIGIN).and_then(|value| value.to_str().ok()) != Some(vault) {
            return response;
        }
        if let Ok(origin) = HeaderValue::from_str(vault) {
            let out = response.headers_mut();
            out.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
            out.insert(header::ACCESS_CONTROL_ALLOW_CREDENTIALS, HeaderValue::from_static("true"));
            out.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
        response
    }

    pub(crate) fn vault_preflight(&self, headers: &HeaderMap, allowed_method: &'static str) -> Response {
        let Some(vault) = self.config.vault_origin.as_deref() else {
            return ApiError::method_not_allowed().into_response();
        };
        if headers.get(ORIGIN).and_then(|value| value.to_str().ok()) != Some(vault) {
            return ApiError::forbidden().into_response();
        }
        let requested_method = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|value| value.to_str().ok());
        if requested_method.is_some_and(|method| !method.eq_ignore_ascii_case(allowed_method)) {
            return ApiError::method_not_allowed().into_response();
        }
        let mut response = self.vault_cors(headers, StatusCode::NO_CONTENT.into_response());
        let out = response.headers_mut();
        out.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static(allowed_method));
        out.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("content-type"));
        out.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        out.insert(header::VARY, HeaderValue::from_static("Origin, Access-Control-Request-Method, Access-Control-Request-Headers"));
        response
    }

    pub(crate) fn admit_write(&self, account: contract::ticket::AccountId, write: AccountWrite) -> Result<(), ApiError> {
        self.admission.admit_write(account, write, self.clock.now_ms())
    }

    pub(crate) fn require_internal(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        if self.admission.came_through_ingress(headers) {
            return Err(ApiError::not_found());
        }
        let Some(expected) = self.config.internal_token.as_ref() else { return Err(ApiError::not_found()) };
        if !service_env::bearer_matches(headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()), expected.expose()) {
            return Err(ApiError::unauthorized());
        }
        Ok(())
    }

    fn is_vault_origin(&self, origin: &str) -> bool {
        self.config.vault_origin.as_deref() == Some(origin)
    }

    fn require_json_content_type(headers: &HeaderMap) -> Result<(), ApiError> {
        let is_json = headers
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .is_some_and(|essence| essence.trim().eq_ignore_ascii_case("application/json"));
        if !is_json {
            return Err(ApiError::unsupported_media_type());
        }
        Ok(())
    }

    pub(crate) fn require_same_origin_json(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let same_origin = headers.get(ORIGIN).and_then(|value| value.to_str().ok()) == Some(self.config.public_url.origin());
        if !same_origin {
            return Err(ApiError::forbidden());
        }
        Self::require_json_content_type(headers)
    }

    pub(crate) fn require_app_or_vault_origin_json(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let allowed = headers
            .get(ORIGIN)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|origin| origin == self.config.public_url.origin() || self.is_vault_origin(origin));
        if !allowed {
            return Err(ApiError::forbidden());
        }
        Self::require_json_content_type(headers)
    }

    pub(crate) fn require_optional_app_or_vault_origin(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let Some(raw) = headers.get(ORIGIN) else { return Ok(()) };
        let allowed = raw.to_str().ok().is_some_and(|origin| origin == self.config.public_url.origin() || self.is_vault_origin(origin));
        if !allowed {
            return Err(ApiError::forbidden());
        }
        Ok(())
    }

    fn landing(&self, refusal: Option<Refusal>) -> String {
        match refusal {
            None => format!("{}/", self.config.public_url.origin()),
            Some(refusal) => format!("{}/?login=error&reason={}", self.config.public_url.origin(), refusal.code()),
        }
    }
}

async fn start_login(State(state): Shared, Path(provider): Path<String>) -> Result<Response, ApiError> {
    let provider = state.enabled_provider(&provider)?;
    let now = state.clock.now_secs();
    state.store.purge_expired(now).await?;
    let idp_state = random_string(32);
    let browser_secret = random_string(32);
    let nonce = random_string(32);
    let idp_code_verifier = match provider {
        LoginProvider::Google => Some(random_string(32)),
        LoginProvider::Naver => None,
    };
    let code_challenge = idp_code_verifier.as_deref().map(s256_challenge);
    let pending = NewPendingLogin { idp_state: &idp_state, provider, browser_secret: &browser_secret, nonce: &nonce, idp_code_verifier: idp_code_verifier.as_deref() };
    if state.store.insert_pending_login(pending, now, state.config.pending_login_limit).await? == PendingLoginSlot::Full {
        return Ok(login_busy_page());
    }
    let authorize = state
        .idp
        .authorize_url(provider, AuthorizeParams { state: &idp_state, nonce: &nonce, code_challenge: code_challenge.as_deref() })
        .ok_or_else(ApiError::provider_disabled)?;
    Ok(with_cookie(redirect(authorize.as_str()), &state.login_cookie(&idp_state, &browser_secret, LOGIN_COOKIE_SECONDS)))
}

fn login_error_page() -> Response {
    let body = "<!doctype html><meta charset=\"utf-8\"><title>로그인 실패</title><p>로그인을 마치지 못했습니다. 처음 화면에서 로그인을 다시 시작하세요.</p>";
    (StatusCode::BAD_REQUEST, [(CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}

pub(crate) fn login_busy_page() -> Response {
    let body = "<!doctype html><meta charset=\"utf-8\"><title>로그인 대기</title><p>로그인 요청이 많아 잠시 받지 않습니다. 잠시 뒤 다시 시작하세요.</p>";
    (StatusCode::SERVICE_UNAVAILABLE, [(CONTENT_TYPE, "text/html; charset=utf-8"), (RETRY_AFTER, "60")], body).into_response()
}

#[derive(Clone, Copy)]
enum Refusal {
    Cancelled,
    IdpFailed,
    AccountLimit,
    SignupPaused,
}

impl Refusal {
    fn code(self) -> &'static str {
        match self {
            Refusal::Cancelled => "cancelled",
            Refusal::IdpFailed => "idp_failed",
            Refusal::AccountLimit => "account_limit",
            Refusal::SignupPaused => "signup_paused",
        }
    }
}

async fn callback(State(state): Shared, Path(provider): Path<String>, RawQuery(raw): RawQuery, headers: HeaderMap) -> Result<Response, ApiError> {
    let provider = state.enabled_provider(&provider)?;
    let query: HashMap<String, String> = url::form_urlencoded::parse(raw.unwrap_or_default().as_bytes()).into_owned().collect();
    let Some(idp_state) = query.get("state") else { return Ok(login_error_page()) };
    let Some(browser_secret) = cookie_value(&headers, &format!("{}{idp_state}", state.login_cookie_prefix)) else { return Ok(login_error_page()) };
    let now = state.clock.now_secs();
    let (pending, app_flow) = match state.app_login.take_pending(provider, idp_state, &browser_secret, now) {
        Some((pending, app_flow)) => (pending, Some(app_flow)),
        None => {
            let Some(pending) = state.store.take_pending_login(provider, idp_state, &browser_secret, now).await? else { return Ok(login_error_page()) };
            (pending, None)
        }
    };
    let clear = state.login_cookie(idp_state, "", 0);
    let admission = if query.contains_key("error") {
        Err(Refusal::Cancelled)
    } else if let Some(code) = query.get("code") {
        let grant = CodeGrant { code, state: idp_state, nonce: &pending.nonce, code_verifier: pending.idp_code_verifier.as_ref().map(Secret::expose), now_secs: now };
        match state.idp.identity(provider, grant).await {
            Ok(identity) => match crate::admission::signup::enter(&state, provider, &identity.subject, now).await? {
                Entry::Account(account) => {
                    state.store.update_profile(account, identity.profile).await?;
                    Ok(account)
                }
                Entry::Full => Err(Refusal::AccountLimit),
                Entry::Paused => Err(Refusal::SignupPaused),
            },
            Err(failure) => {
                tracing::warn!(provider = provider.as_str(), reason = failure.0, "IdP 로그인 실패");
                Err(Refusal::IdpFailed)
            }
        }
    } else {
        Err(Refusal::IdpFailed)
    };
    if let Some(app_flow) = app_flow {
        return Ok(with_cookie(state.app_login.complete_callback(app_flow, provider, admission.map_err(Refusal::code), now, state.config.pending_login_limit), &clear));
    }
    let response = match admission {
        Err(refusal) => redirect(&state.landing(Some(refusal))),
        Ok(account) => {
            let session = random_string(32);
            state.store.insert_session(&session, account, now).await?;
            state.store.append_audit(account, state.clock.now_ms(), None, AuditEvent::Login { provider }).await?;
            tracing::info!(provider = provider.as_str(), account = %account.to_base64url(), "로그인");
            with_cookie(redirect(&state.landing(None)), &state.session_cookie(&session, SESSION_ABSOLUTE_SECONDS))
        }
    };
    Ok(with_cookie(response, &clear))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectorSession {
    session_token: String,
    cookie_name: &'static str,
    device_key_bound: bool,
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?.trim();
    (!token.is_empty() && token.len() <= CONNECTOR_TOKEN_MAX).then_some(token)
}

async fn connector_session(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    let verifier = state.connector.as_ref().ok_or_else(ApiError::not_found)?;
    let token = bearer_token(&headers).ok_or_else(ApiError::unauthorized)?;
    let identity = verifier.verify(token).await.map_err(|failure| match failure {
        crate::connector::ConnectorFailure::Rejected => ApiError::unauthorized(),
        crate::connector::ConnectorFailure::Unavailable => ApiError::connector_unavailable(),
    })?;
    let now = state.clock.now_secs();
    let account = match crate::admission::signup::enter(&state, identity.provider, &identity.subject, now).await? {
        Entry::Account(account) => account,
        Entry::Full => return Err(ApiError::account_limit()),
        Entry::Paused => return Err(ApiError::signup_paused()),
    };
    let session = random_string(32);
    state.store.insert_session(&session, account, now).await?;
    state.store.append_audit(account, state.clock.now_ms(), None, AuditEvent::Login { provider: identity.provider }).await?;
    tracing::info!(provider = identity.provider.as_str(), account = %account.to_base64url(), "앱 로그인 교환");
    let body = ConnectorSession { session_token: session, cookie_name: state.session_cookie_name, device_key_bound: false };
    Ok(([(CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

fn view(state: &AppState, record: &SessionRecord) -> SessionView {
    let roles = state.roles().roles_of(record.account);
    SessionView {
        account: record.account,
        provider: record.provider,
        created_at: record.created_at,
        device_key_bound: record.device_key.is_some(),
        catalog_editor: roles.contains(&contract::ops::Role::CatalogEditor),
        roles,
        nickname: record.profile.nickname.clone(),
        email: record.profile.email.clone(),
    }
}

async fn current_session(State(state): Shared, headers: HeaderMap) -> Response {
    let response = match state.session(&headers).await {
        Ok((_, record)) => Json(view(&state, &record)).into_response(),
        Err(error) => error.into_response(),
    };
    state.vault_cors(&headers, response)
}

fn clearing(state: &AppState) -> Response {
    with_cookie(StatusCode::NO_CONTENT.into_response(), &state.session_cookie("", 0))
}

async fn logout(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    if let Some(token) = state.session_token(&headers) {
        let record = state.store.touch_session(&token, state.clock.now_secs()).await?;
        state.store.revoke_session(&token).await?;
        if let Some(record) = record {
            state.store.append_audit(record.account, state.clock.now_ms(), record.device_key.map(|key| key.fingerprint()), AuditEvent::Logout).await?;
            state.revoke_feed(record.account);
        }
    }
    Ok(clearing(&state))
}

async fn delete_account(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, record) = state.session(&headers).await?;
    state.admit_write(record.account, AccountWrite::AccountDelete)?;
    crate::accumulate::revoke_actor(&state, record.account).await.map_err(|_| ApiError::gateway_unavailable())?;
    state.store.delete_account(record.account).await?;
    state.revoke_feed(record.account);
    tracing::info!(account = %record.account.to_base64url(), "계정 삭제");
    Ok(clearing(&state))
}

async fn gateway_audit(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    state.require_internal(&headers)?;
    let record: contract::audit::GatewayAuditRecord = parse_body(&body)?;
    if !record.from_gateway() {
        return Err(ApiError::invalid_request("게이트웨이가 남기는 감사 사건이 아닙니다"));
    }
    state.store.record_gateway_audit(record.account, record.at_ms, record.device_key, record.event).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) fn parse_body<T: serde::de::DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|_| ApiError::invalid_request("본문 형식이 맞지 않습니다"))
}

async fn bind_device_key(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<SessionView>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (token, record) = state.session(&headers).await?;
    let binding: DeviceKeyBinding = parse_body(&body)?;
    check_signed_at(binding.signed_at_ms, state.clock.now_ms()).map_err(|_| ApiError::stale_signature())?;
    let key = binding.verified_key().ok_or_else(ApiError::bad_signature)?;
    let bound = state.store.bind_device_key(&token, key).await?;
    if matches!(bound, DeviceBind::Bound | DeviceBind::AlreadyBound) {
        state.store.register_device_key(record.account, key, state.clock.now_ms()).await?;
    }
    match bound {
        DeviceBind::Bound => {
            state.store.append_audit(record.account, state.clock.now_ms(), Some(key.fingerprint()), AuditEvent::DeviceKeyBound).await?;
            Ok(Json(SessionView { device_key_bound: true, ..view(&state, &record) }))
        }
        DeviceBind::AlreadyBound => Ok(Json(SessionView { device_key_bound: true, ..view(&state, &record) })),
        DeviceBind::OtherKeyBound => Err(ApiError::device_key_bound()),
        DeviceBind::NoSession => Err(ApiError::unauthorized()),
    }
}

async fn issue_ticket(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<TicketGrant>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (token, record) = state.session(&headers).await?;
    let request: TicketRequest = parse_body(&body)?;
    if request.audience == Audience::Gw && state.config.gateway_tickets == crate::config::GatewayTickets::Off {
        return Err(ApiError::gateway_off());
    }
    let device_key = record.device_key.ok_or_else(ApiError::device_key_required)?;
    let now_ms = state.clock.now_ms();
    check_signed_at(request.signed_at_ms, now_ms).map_err(|_| ApiError::stale_signature())?;
    let signed = TicketRequest::signing_input(request.audience, request.signed_at_ms);
    if !device_key.verify(signed.as_bytes(), &request.signature) {
        if state.store.claim_refusal_audit(&token, now_ms, TICKET_REFUSAL_AUDIT_WINDOW_MS).await? {
            state.store.append_audit(record.account, now_ms, Some(device_key.fingerprint()), AuditEvent::TicketRefused { audience: request.audience }).await?;
        }
        return Err(ApiError::bad_signature());
    }
    if !state.store.advance_mark(&token, crate::store::SignatureMark::Ticket, request.signed_at_ms).await? {
        return Err(ApiError::replayed_signature());
    }
    let cell = match request.audience {
        Audience::Rt => None,
        Audience::Gw => match state.store.assign_cell(record.account, state.config.cells).await? {
            CellSlot::Assigned(cell) => Some(cell),
            CellSlot::Full => return Err(ApiError::cells_full()),
        },
    };
    let claims = TicketClaims::new(request.audience, cell, record.account, device_key.fingerprint(), TicketId::from_bytes(random_bytes()), now_ms.div_euclid(1000))
        .map_err(|_| ApiError::internal())?;
    Ok(Json(TicketGrant { ticket: SecretText::new(state.signer.sign(&claims)), audience: request.audience, expires_at: claims.expires_at(), cell }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TicketKeyView {
    public_key: TicketPublicKey,
}

async fn ticket_key(State(state): Shared) -> Json<TicketKeyView> {
    Json(TicketKeyView { public_key: state.signer.public_key() })
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct AuditQuery {
    #[serde(default)]
    after: i64,
    limit: Option<usize>,
}

async fn audit(State(state): Shared, axum::extract::Query(query): axum::extract::Query<AuditQuery>, headers: HeaderMap) -> Result<Json<AuditPage>, ApiError> {
    let (_, record) = state.session(&headers).await?;
    let limit = query.limit.unwrap_or(MAX_AUDIT_PAGE).clamp(1, MAX_AUDIT_PAGE);
    Ok(Json(state.store.audit_page(record.account, query.after, limit).await?))
}
