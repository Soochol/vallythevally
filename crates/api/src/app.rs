use crate::admission::{AccountWrite, Admission, GuardSettings};
use crate::admission::signup::Entry;
use crate::mail::EmailDelivery;
use crate::sign_in::OfferSecret;
use crate::store::login_sqlite::{Arrival, Arrived, Linking, VerifiedMethod};
use crate::store::FieldUpdate;
use crate::clock::Clock;
use crate::config::ApiConfig;
use crate::error::ApiError;
use crate::idp::{AuthorizeParams, CodeGrant, IdpClient, IdpIdentity};
use crate::secrets::{Secret, random_bytes, random_string, s256_challenge, sha256};
use crate::store::{DeviceBind, NewPendingLogin, PendingLoginSlot, SessionRecord, SignupSettings, Store};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, RawQuery, Request, State};
use axum::handler::Handler;
use axum::http::header::{ALLOW, CACHE_CONTROL, CONTENT_TYPE, COOKIE, LOCATION, ORIGIN, RETRY_AFTER, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post};
use axum::{Json, Router};
use browser_contract::VisitorAccess;
use contract::audit::{AuditEvent, AuditPage, MAX_AUDIT_PAGE, TICKET_REFUSAL_AUDIT_WINDOW_MS};
use contract::device::{DeviceKeyBinding, check_signed_at};
use contract::documents::SCREEN_ACCOUNT_HEADER;
use contract::secret::SecretText;
use contract::session::{LoginProvider, SessionView};
use contract::ticket::{AccountId, Audience, TicketClaims, TicketGrant, TicketHolder, TicketId, TicketPublicKey, TicketRequest, TicketSigner};
use serde::Serialize;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;

const SESSION_TOKEN_LENGTH: usize = 43;
const LOGIN_COOKIE_SECONDS: u32 = 600;
const BODY_LIMIT: usize = 4096;
const CONNECTOR_TOKEN_MAX: usize = 256;
const PURGE_EVERY: Duration = Duration::from_secs(60);

pub(crate) struct AppState {
    pub(crate) store: Store,
    pub(crate) idp: IdpClient,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) config: ApiConfig,
    signer: TicketSigner,
    session_cookie_name: &'static str,
    login_cookie_prefix: &'static str,
    pub(crate) email_cookie_name: &'static str,
    pub(crate) offer_cookie_name: &'static str,
    pub(crate) mail: Option<EmailDelivery>,
    read_limits: crate::read_limit::ReadLimits,
    pub(crate) vault_reads: crate::vault_blob::VaultReads,
    pub(crate) app_login: crate::app_login::AppLogin,
    pub(crate) live_hub: crate::community::LiveHub,
    pub(crate) shutdown: tokio::sync::watch::Receiver<bool>,
    pub(crate) assist: crate::script_assist::Assist,
    connector: Option<Arc<dyn crate::connector::ConnectorVerifier>>,
    reads: Option<Arc<shared_reads::Reads>>,
    pub(crate) admission: Admission,
    pub(crate) hub_link: Option<crate::ops::HubLink>,
}

impl AppState {
    pub(crate) fn configured_max_accounts(&self) -> u32 {
        self.config.max_accounts
    }

    pub(crate) fn effective_max_accounts(&self, settings: SignupSettings) -> u32 {
        settings.max_accounts.unwrap_or(self.config.max_accounts)
    }

    pub(crate) fn visitor_access(&self) -> VisitorAccess {
        self.store.visitor_access().unwrap_or(self.config.visitor_access)
    }

    pub(crate) fn roles(&self) -> crate::roles::Roles<'_> {
        crate::roles::Roles { operators: &self.config.operator.accounts, catalog_editors: &self.config.catalog_editors }
    }

    pub(crate) fn operator_config(&self) -> &crate::config::OperatorConfig {
        &self.config.operator
    }

    pub(crate) fn shared_reads(&self) -> Option<&shared_reads::Reads> {
        self.reads.as_deref()
    }

    pub(crate) fn rejected_reads(&self, class: crate::read_limit::ReadClass) -> u64 {
        self.read_limits.rejected(class)
    }

    fn client_address(&self, headers: &HeaderMap) -> IpAddr {
        self.admission.client_ip(headers).unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))
    }

    pub(crate) fn anonymous_subject(&self, headers: &HeaderMap) -> crate::read_limit::ReadSubject {
        self.anonymous_subject_at(self.visitor_access(), headers)
    }

    fn anonymous_subject_at(&self, access: VisitorAccess, headers: &HeaderMap) -> crate::read_limit::ReadSubject {
        let address = self.client_address(headers);
        match access {
            VisitorAccess::Closed => crate::read_limit::ReadSubject::Anonymous(address),
            VisitorAccess::Charts | VisitorAccess::Realtime => crate::read_limit::ReadSubject::Visitor(crate::admission::visitor_network(address)),
        }
    }

    pub(crate) fn admit_read_limit(&self, subject: crate::read_limit::ReadSubject, class: crate::read_limit::ReadClass) -> Result<(), (i64, i64)> {
        let now_ms = self.clock.now_ms();
        let Err(retry_at_ms) = self.read_limits.admit(subject, class, now_ms) else {
            return Ok(());
        };
        if self.read_limits.claim_rejection_warning(subject, class, now_ms) {
            match subject {
                crate::read_limit::ReadSubject::Account(account) => {
                    tracing::warn!(account = %account_fingerprint(account), class = class.label(), "계정 읽기 한도로 거절했습니다");
                }
                crate::read_limit::ReadSubject::Anonymous(ip) | crate::read_limit::ReadSubject::Visitor(ip) => {
                    tracing::warn!(client = %crate::admission::client_fingerprint(ip), class = class.label(), "익명 읽기 한도로 거절했습니다");
                }
            }
        }
        let spread_ms = if class.is_fetched_by_open_windows() { self.read_limits.next_retry_spread_ms() } else { 0 };
        Err((now_ms, retry_at_ms + spread_ms))
    }

    pub(crate) fn check_read_limit(&self, subject: crate::read_limit::ReadSubject, class: crate::read_limit::ReadClass) -> Option<Response> {
        let (now_ms, retry_at_ms) = self.admit_read_limit(subject, class).err()?;
        Some(read_limited(class, now_ms, retry_at_ms))
    }

    pub(crate) fn is_catalog_editor(&self, account: contract::ticket::AccountId) -> bool {
        self.roles().is_catalog_editor(account)
    }

    pub(crate) fn catalog_token(&self) -> Option<&Secret> {
        self.config.catalog_token.as_ref()
    }

    fn grant(&self, holder: TicketHolder, audience: Audience, now_ms: i64) -> Result<Json<TicketGrant>, ApiError> {
        let claims = TicketClaims::new(audience, holder, TicketId::from_bytes(random_bytes()), now_ms.div_euclid(1000)).map_err(|_| ApiError::internal())?;
        Ok(Json(TicketGrant { ticket: SecretText::new(self.signer.sign(&claims)), audience, expires_at: claims.expires_at() }))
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

    fn recommended_themes(&self) -> shared_reads::DocumentFuture<'_> {
        Box::pin(async move {
            let catalog = self.0.heatmap_catalog().await.map_err(|error| error.to_string())?;
            Ok(Some(serde_json::json!({ "revision": catalog.version, "themes": catalog.themes })))
        })
    }

    fn custom_indicator<'a>(&'a self, account: contract::ticket::AccountId, id: &'a str) -> shared_reads::DocumentFuture<'a> {
        Box::pin(async move {
            let found = self.0.document(account, contract::documents::DocumentKind::CustomIndicators, id).await.map_err(|error| error.to_string())?;
            Ok(found.and_then(|document| document.body))
        })
    }
}

pub fn router_with_reads(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, reads: Option<Arc<shared_reads::Reads>>) -> Router {
    router_with_shutdown(config, store, signer, clock, reads, tokio::sync::watch::channel(false).1)
}

pub struct Extras {
    pub reads: Option<Arc<shared_reads::Reads>>,
    pub shutdown: tokio::sync::watch::Receiver<bool>,
    pub assist: crate::script_assist::Assist,
    pub connector: Option<Arc<dyn crate::connector::ConnectorVerifier>>,
    pub mail: Option<EmailDelivery>,
}

pub fn router_with_shutdown(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, reads: Option<Arc<shared_reads::Reads>>, shutdown: tokio::sync::watch::Receiver<bool>) -> Router {
    router_with_assist(config, store, signer, clock, Extras { reads, shutdown, assist: crate::script_assist::Assist::disabled(), connector: None, mail: None })
}

pub fn router_with_assist(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras) -> Router {
    router_admitting(config, store, signer, clock, extras, Admission::unlimited())
}

pub fn router_with_guard(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras, guard: GuardSettings) -> Router {
    router_admitting(config, store, signer, clock, extras, Admission::limited(guard))
}

fn router_admitting(config: ApiConfig, store: Store, signer: TicketSigner, clock: Arc<dyn Clock>, extras: Extras, admission: Admission) -> Router {
    let Extras { reads, shutdown, assist, connector, mail } = extras;
    let reads_router = reads.as_ref().map(|reads| reads.router(Some(Arc::new(StoreDocuments(store.clone())))));
    let secure = config.public_url.is_secure();
    let hub_link = config.operator.feed_internal_url.as_ref().map(|internal| crate::ops::HubLink::new(internal, config.operator.hub_timeout));
    let source_budget = reads.as_deref().and_then(shared_reads::Reads::query_settings).map(|query| crate::read_limit::SourceBudget { per_second: query.per_second, burst: query.burst });
    let state = Arc::new(AppState {
        store,
        idp: IdpClient::new(&config),
        clock,
        config,
        signer,
        session_cookie_name: if secure { "__Host-tikk_session" } else { "tikk_session" },
        login_cookie_prefix: if secure { "__Host-tikk_login_" } else { "tikk_login_" },
        email_cookie_name: if secure { "__Host-tikk_email" } else { "tikk_email" },
        offer_cookie_name: if secure { "__Host-tikk_link" } else { "tikk_link" },
        mail,
        read_limits: crate::read_limit::ReadLimits::with_source_budget(source_budget.unwrap_or_default()),
        vault_reads: crate::vault_blob::VaultReads::default(),
        app_login: crate::app_login::AppLogin::default(),
        live_hub: crate::community::LiveHub::default(),
        shutdown,
        assist,
        connector,
        reads,
        admission,
        hub_link,
    });
    crate::script_assist::spawn_sweeper(&state);
    spawn_purger(&state);
    crate::ops::spawn_hub_limits(&state);
    crate::ops::spawn_traffic(&state);
    crate::ops::spawn_feed_lag(&state);
    let authorized_reads = reads_router.map(|reads| reads.route_layer(axum::middleware::from_fn_with_state(state.clone(), authorize_reads)));
    let app = Router::new()
        .route("/api/server-mode", get(server_mode))
        .route("/v1/auth/{provider}/start", get(start_login))
        .route("/v1/session/{provider}/start", get(start_login))
        .route("/v1/auth/{provider}/callback", get(callback))
        .route("/v1/session", get(current_session))
        .route("/v1/session/connector", post(connector_session))
        .route("/v1/session/logout", post(logout))
        .route("/v1/session/logout-others", post(logout_others))
        .route("/v1/account", delete(delete_account))
        .route("/v1/device-key", post(bind_device_key))
        .route("/v1/tickets", post(issue_ticket))
        .route("/v1/ticket-key", get(ticket_key))
        .route("/internal/v1/health", get(health))
        .route("/v1/audit", get(audit))
        .route("/v1/visitor-tickets", any(visitor_tickets))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .merge(crate::documents::routes())
        .merge(crate::internal_orders::routes())
        .merge(crate::key_owner::routes())
        .merge(crate::orders_user::routes())
        .merge(crate::vault_blob::routes())
        .merge(crate::app_login::routes())
        .merge(crate::sign_in::routes())
        .merge(crate::email_login::routes())
        .merge(crate::login_link::routes())
        .merge(crate::heatmap_catalog::routes())
        .merge(crate::script_assist::routes())
        .merge(crate::ops::routes(state.clone()))
        .merge(crate::community::routes())
        .merge(crate::requests::routes())
        .merge(crate::release_notes::routes())
        .merge(crate::admission::signup::routes())
        .fallback(|| async { ApiError::not_found() })
        .method_not_allowed_fallback(|| async { ApiError::method_not_allowed() })
        .with_state(state.clone());
    let routes = match authorized_reads {
        Some(reads) => reads.method_not_allowed_fallback(|| async { server::shared_reads::method_not_allowed() }).merge(app),
        None => app,
    };
    routes
        .layer(axum::middleware::from_fn_with_state(state, crate::admission::gate))
        .layer(axum::middleware::map_response(no_store))
        .layer(axum::middleware::from_fn_with_state(server::http_log::HttpLogConfig::default(), server::http_log::observe))
}

async fn authorize_reads(State(state): Shared, request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let mut request = request;
    let subject = match state.optional_session(request.headers()).await {
        Ok(Some((_, record))) => {
            request.extensions_mut().insert(shared_reads::ReadAccount(record.account));
            crate::read_limit::ReadSubject::Account(record.account)
        }
        Ok(None) => {
            let (method, uri) = (request.method(), request.uri());
            let access = state.visitor_access();
            let open = crate::public_home_reads::is_public_home_read(method, uri.path(), uri.query()) || crate::visitor_reads::is_visitor_read(access, method, uri.path());
            if !open {
                return ApiError::unauthorized().into_response();
            }
            state.anonymous_subject_at(access, request.headers())
        }
        Err(error) => return error.into_response(),
    };
    let class = crate::read_limit::ReadClass::of(request.uri().path());
    if let Some(response) = state.check_read_limit(subject, class) {
        return response;
    }
    let source_state = state.clone();
    request.extensions_mut().insert(shared_reads::SourceAdmission::new(move || source_state.check_read_limit(subject, crate::read_limit::ReadClass::Operator)));
    let response = next.run(request).await;
    if response.status().is_success() && response.extensions().get::<shared_reads::AnsweredWithoutSource>().is_some() {
        state.read_limits.refund(subject, class);
    }
    response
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

pub(crate) type RetryCause = (browser_contract::ApiErrorCode, Option<browser_contract::ApiErrorReason>);

pub(crate) const RATE_LIMITED: RetryCause = (browser_contract::ApiErrorCode::KiwoomUnavailable, Some(browser_contract::ApiErrorReason::RateLimited));
const ACCOUNT_READ_LIMITED: RetryCause = (browser_contract::ApiErrorCode::KiwoomUnavailable, Some(browser_contract::ApiErrorReason::AccountReadLimit));

pub(crate) fn retry_later(status: StatusCode, (code, reason): RetryCause, message: &str, now_ms: i64, retry_at_ms: i64) -> Response {
    let retry_at = (retry_at_ms + 999).div_euclid(1000);
    let body = browser_contract::ApiError {
        error: browser_contract::ApiErrorBody {
            code,
            message: message.to_owned(),
            reason,
            retry_at: Some(browser_contract::UnixSeconds(retry_at)),
            manual_action_required: false,
            link_closure: browser_contract::LinkClosure::NotClosed,
        },
    };
    let mut response = (status, Json(body)).into_response();
    let wait = (retry_at - now_ms.div_euclid(1000)).max(1);
    if let Ok(value) = HeaderValue::from_str(&wait.to_string()) {
        response.headers_mut().insert(RETRY_AFTER, value);
    }
    response
}

async fn server_mode(State(state): Shared) -> Json<browser_contract::ServerMode> {
    let calendar = match state.reads.as_deref() {
        Some(reads) => reads.calendar_snapshot_async(reads.clock_now().kst_date()).await,
        None => server::calendar::CalendarSnapshot::weekdays_only(domain::KstTime::from_unix(state.clock.now_secs()).kst_date()),
    };
    let visitor_access = Some(state.visitor_access()).filter(|access| *access != VisitorAccess::Closed);
    Json(browser_contract::ServerMode { visitor_access, ..calendar.server_mode(browser_contract::ServerModeKind::Public) })
}

async fn health(State(state): Shared) -> Response {
    Json(serde_json::json!({ "storage": state.store.storage_stats() })).into_response()
}

async fn no_store(response: Response) -> Response {
    let plain_client_error = response.status().is_client_error()
        && response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|value| value.starts_with("text/plain"));
    let mut response = if plain_client_error { ApiError::from_rejection(response.status()).into_response() } else { response };
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(crate) fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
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

    pub(crate) fn cookie(&self, name: &str, value: &str, max_age: i64) -> String {
        format!("{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{}", self.secure_suffix())
    }

    pub(crate) fn login_cookie(&self, idp_state: &str, value: &str, max_age: u32) -> String {
        self.cookie(&format!("{}{idp_state}", self.login_cookie_prefix), value, i64::from(max_age))
    }

    pub(crate) fn session_cookie(&self, value: &str, max_age: i64) -> String {
        self.cookie(self.session_cookie_name, value, max_age)
    }

    pub(crate) fn login_cookie_value(&self, headers: &HeaderMap, idp_state: &str) -> Option<String> {
        cookie_value(headers, &format!("{}{idp_state}", self.login_cookie_prefix))
    }

    fn session_token(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, self.session_cookie_name).filter(|token| token.len() == SESSION_TOKEN_LENGTH)
    }

    pub(crate) async fn optional_session(&self, headers: &HeaderMap) -> Result<Option<(String, SessionRecord)>, ApiError> {
        let Some(token) = self.session_token(headers) else { return Ok(None) };
        let Some(record) = self.store.touch_session(&token, self.clock.now_secs()).await? else { return Ok(None) };
        Ok(Some((token, record)))
    }

    pub(crate) async fn session(&self, headers: &HeaderMap) -> Result<(String, SessionRecord), ApiError> {
        let (token, session) = self.optional_session(headers).await?.ok_or_else(ApiError::unauthorized)?;
        if let Some(value) = headers.get(SCREEN_ACCOUNT_HEADER) {
            let screen = value.to_str().ok().and_then(|text| AccountId::from_base64url(text).ok()).ok_or_else(|| ApiError::invalid_request("계정 형식이 맞지 않습니다"))?;
            if screen != session.account {
                return Err(ApiError::account_changed());
            }
        }
        Ok((token, session))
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

    pub(crate) fn require_same_origin(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let same_origin = headers.get(ORIGIN).and_then(|value| value.to_str().ok()) == Some(self.config.public_url.origin());
        if !same_origin {
            return Err(ApiError::forbidden());
        }
        Ok(())
    }

    pub(crate) fn require_same_origin_json(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        self.require_same_origin(headers)?;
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

    pub(crate) fn login_page(&self) -> String {
        format!("{}/login", self.config.public_url.origin())
    }

    fn login_page_refusing(&self, refusal: Refusal) -> String {
        format!("{}?login=error&reason={}", self.login_page(), refusal.code())
    }
}

pub(crate) async fn wait_for_shutdown(shutdown: &mut tokio::sync::watch::Receiver<bool>) {
    if shutdown.wait_for(|stop| *stop).await.is_err() {
        std::future::pending::<()>().await;
    }
}

fn spawn_purger(state: &Arc<AppState>) {
    let weak = Arc::downgrade(state);
    let mut shutdown = state.shutdown.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(PURGE_EVERY);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown) => return,
                _ = ticker.tick() => {}
            }
            let Some(state) = weak.upgrade() else { return };
            purge_once(&state).await;
        }
    });
}

pub(crate) async fn purge_once(state: &AppState) {
    let as_of_ms = state.clock.now_ms();
    if let Err(error) = state.store.purge_expired(state.clock.now_secs()).await {
        tracing::warn!(%error, "만료 세션과 로그인 대기를 치우지 못했습니다");
    }
    if let Err(error) = crate::community::store::purge_expired_chat(&state.store, state.clock.now_ms()).await {
        tracing::warn!(%error, "만료 커뮤니티 채팅을 치우지 못했습니다");
    }
    if let Err(error) = crate::community::store::purge_expired_reports(&state.store, state.clock.now_ms()).await {
        tracing::warn!(%error, "만료 커뮤니티 신고 기록을 치우지 못했습니다");
    }
    if let Err(error) = crate::requests::store::purge_expired_requests(&state.store, state.clock.now_ms()).await {
        tracing::warn!(%error, "만료 요청사항 기록을 치우지 못했습니다");
    }
    state.store.finish_purge_round(as_of_ms);
}

async fn start_login(State(state): Shared, Path(provider): Path<String>, RawQuery(raw): RawQuery, headers: HeaderMap) -> Result<Response, ApiError> {
    let provider = state.enabled_provider(&provider)?;
    let now = state.clock.now_secs();
    let chosen = url::form_urlencoded::parse(raw.unwrap_or_default().as_bytes()).find_map(|(key, value)| (key == "link").then(|| value.into_owned()));
    let offer_hash = match chosen {
        Some(id) => {
            let Some((offer_hash, _)) = state.chosen_offer(&headers, &id).await? else { return Ok(redirect(&state.login_page_refusing(Refusal::LinkExpired))) };
            Some(offer_hash)
        }
        None => None,
    };
    let idp_state = random_string(32);
    let browser_secret = random_string(32);
    let nonce = random_string(32);
    let idp_code_verifier = match provider {
        LoginProvider::Google => Some(random_string(32)),
        LoginProvider::Naver | LoginProvider::Email => None,
    };
    let code_challenge = idp_code_verifier.as_deref().map(s256_challenge);
    let pending = NewPendingLogin { idp_state: &idp_state, provider, browser_secret: &browser_secret, nonce: &nonce, idp_code_verifier: idp_code_verifier.as_deref() };
    if state.store.insert_pending_login_for(pending, offer_hash, now, state.config.pending_login_limit).await? == PendingLoginSlot::Full {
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
    LinkMismatch,
    LinkExpired,
}

impl Refusal {
    fn code(self) -> &'static str {
        match self {
            Refusal::Cancelled => "cancelled",
            Refusal::IdpFailed => "idp_failed",
            Refusal::AccountLimit => "account_limit",
            Refusal::SignupPaused => "signup_paused",
            Refusal::LinkMismatch => "link_mismatch",
            Refusal::LinkExpired => "link_expired",
        }
    }
}

async fn callback(State(state): Shared, Path(provider): Path<String>, RawQuery(raw): RawQuery, headers: HeaderMap) -> Result<Response, ApiError> {
    let provider = state.enabled_provider(&provider)?;
    let query: HashMap<String, String> = url::form_urlencoded::parse(raw.unwrap_or_default().as_bytes()).into_owned().collect();
    let Some(idp_state) = query.get("state") else { return Ok(login_error_page()) };
    let Some(browser_secret) = state.login_cookie_value(&headers, idp_state) else { return Ok(login_error_page()) };
    let now = state.clock.now_secs();
    let (pending, app_handoff) = match state.app_login.take_pending(provider, idp_state, &browser_secret, now) {
        Some((pending, handoff)) => (pending, Some(handoff.to_stored())),
        None => {
            let Some(pending) = state.store.take_pending_login(provider, idp_state, &browser_secret, now).await? else { return Ok(login_error_page()) };
            (pending, None)
        }
    };
    let clear = state.login_cookie(idp_state, "", 0);
    let identity = if query.contains_key("error") {
        Err(Refusal::Cancelled)
    } else if let Some(code) = query.get("code") {
        let grant = CodeGrant { code, state: idp_state, nonce: &pending.nonce, code_verifier: pending.idp_code_verifier.as_ref().map(Secret::expose), now_secs: now };
        state.idp.identity(provider, grant).await.map_err(|failure| {
            tracing::warn!(provider = provider.as_str(), reason = failure.0, "IdP 로그인 실패");
            Refusal::IdpFailed
        })
    } else {
        Err(Refusal::IdpFailed)
    };
    let response = match (identity, pending.offer_hash) {
        (Ok(identity), Some(offer_hash)) => connect_identity(&state, provider, identity, offer_hash).await?,
        (Ok(identity), None) => sign_in_identity(&state, provider, identity, app_handoff).await?,
        (Err(refusal), Some(_)) => redirect(&state.login_page_refusing(refusal)),
        (Err(refusal), None) => refused_redirect(&state, provider, app_handoff.as_deref(), refusal),
    };
    Ok(with_cookie(response, &clear))
}

fn refused_redirect(state: &AppState, provider: LoginProvider, app_handoff: Option<&str>, refusal: Refusal) -> Response {
    match app_handoff {
        Some(stored) => state.app_redirect(stored, provider, Err(refusal.code())),
        None => redirect(&state.landing(Some(refusal))),
    }
}

async fn sign_in_identity(state: &AppState, provider: LoginProvider, identity: IdpIdentity, app_handoff: Option<String>) -> Result<Response, ApiError> {
    let set = |field: &FieldUpdate| match field {
        FieldUpdate::Set(value) => Some(value.clone()),
        FieldUpdate::Clear | FieldUpdate::Keep => None,
    };
    let offer = OfferSecret::generate();
    let arrival = Arrival {
        method: VerifiedMethod { provider, subject: identity.subject },
        email: set(&identity.profile.email),
        nickname: set(&identity.profile.nickname),
        return_to: "/".to_owned(),
        app_handoff: app_handoff.clone(),
        offer_hash: offer.hash(),
    };
    Ok(match state.store.arrive(arrival, state.signup_rules(state.clock.now_secs())).await? {
        Arrived::Account(account) => {
            state.store.update_profile(account, identity.profile).await?;
            state.signed_in_redirect(account, provider, "/", app_handoff.as_deref()).await?
        }
        Arrived::Offered => with_cookie(redirect(&state.login_page()), &state.offer_cookie(&offer)),
        Arrived::Paused => refused_redirect(state, provider, app_handoff.as_deref(), Refusal::SignupPaused),
        Arrived::Full => refused_redirect(state, provider, app_handoff.as_deref(), Refusal::AccountLimit),
    })
}

async fn connect_identity(state: &AppState, provider: LoginProvider, identity: IdpIdentity, offer_hash: Vec<u8>) -> Result<Response, ApiError> {
    let now = state.clock.now_secs();
    let (app_handoff, return_to) = state.store.login_offer(&offer_hash, now).await?.map_or_else(|| (None, "/".to_owned()), |offer| (offer.app_handoff, offer.return_to));
    let method = VerifiedMethod { provider, subject: identity.subject };
    let account = match state.store.link_offer(method, offer_hash, now).await? {
        Linking::Linked(account) => account,
        Linking::OfferGone => return Ok(redirect(&state.login_page_refusing(Refusal::LinkExpired))),
        Linking::OtherAccount => return Ok(redirect(&state.login_page_refusing(Refusal::LinkMismatch))),
    };
    state.store.update_profile(account, identity.profile).await?;
    let response = state.signed_in_redirect(account, provider, &return_to, app_handoff.as_deref()).await?;
    Ok(with_cookie(response, &state.cleared_offer_cookie()))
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
    state.store.insert_session(&session, account, identity.provider, now).await?;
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
        linked_providers: record.linked_providers.clone(),
        created_at: record.created_at,
        device_key_bound: record.device_key.is_some(),
        catalog_editor: roles.contains(&contract::ops::Role::CatalogEditor),
        roles,
        nickname: record.profile.nickname.clone(),
        chosen_nickname: record.chosen_nickname.clone(),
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
        }
    }
    Ok(clearing(&state))
}

async fn logout_others(State(state): Shared, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (token, record) = state.session(&headers).await?;
    let revoked = state.store.revoke_other_sessions(&token, record.account, record.device_key.map(|key| key.fingerprint()), state.clock.now_ms()).await?;
    if revoked { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::unauthorized()) }
}

async fn delete_account(State(state): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, record) = state.session(&headers).await?;
    state.admit_write(record.account, AccountWrite::AccountDelete)?;
    state.store.delete_account(record.account).await?;
    tracing::info!(account = %record.account.to_base64url(), "계정 삭제");
    Ok(clearing(&state))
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
    let device_key = record.device_key.ok_or_else(ApiError::device_key_required)?;
    let now_ms = state.clock.now_ms();
    check_signed_at(request.signed_at_ms, now_ms).map_err(|_| ApiError::stale_signature())?;
    let signed = TicketRequest::signing_input(request.audience, request.signed_at_ms);
    if !device_key.verify(signed.as_bytes(), &request.signature) {
        if state.store.claim_refusal_audit(&token, now_ms, TICKET_REFUSAL_AUDIT_WINDOW_MS).await? {
            state.store.append_audit(record.account, now_ms, Some(device_key.fingerprint()), AuditEvent::TicketRefused { audience: request.audience.into() }).await?;
        }
        return Err(ApiError::bad_signature());
    }
    if !state.store.advance_mark(&token, crate::store::SignatureMark::Ticket, request.signed_at_ms).await? {
        return Err(ApiError::replayed_signature());
    }
    state.grant(TicketHolder::Account { account: record.account, device_key: device_key.fingerprint() }, request.audience, now_ms)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct VisitorTicketRequest {}

async fn visitor_tickets(State(state): Shared, request: Request) -> Response {
    if state.visitor_access() != VisitorAccess::Realtime {
        return ApiError::not_found().into_response();
    }
    if request.method() != Method::POST {
        return ([(ALLOW, "POST")], ApiError::method_not_allowed()).into_response();
    }
    issue_visitor_ticket.call(request, state).await
}

async fn issue_visitor_ticket(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<TicketGrant>, ApiError> {
    state.require_same_origin_json(&headers).map_err(|_| ApiError::not_found())?;
    parse_body::<VisitorTicketRequest>(&body).map_err(|_| ApiError::not_found())?;
    let network = crate::admission::visitor_network(state.client_address(&headers));
    let now_ms = state.clock.now_ms();
    state.admission.admit_visitor_ticket(network, now_ms)?;
    state.grant(TicketHolder::Visitor(state.signer.visitor_address(network)), Audience::Rt, now_ms)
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
