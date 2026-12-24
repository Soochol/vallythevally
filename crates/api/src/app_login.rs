use crate::app::{AppState, Shared, login_busy_page, redirect, with_cookie};
use crate::error::ApiError;
use crate::idp::AuthorizeParams;
use crate::secrets::{Secret, random_string, s256_challenge, sha256};
use crate::store::{PENDING_LOGIN_SECONDS, PendingLogin, SESSION_ABSOLUTE_SECONDS};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, RawQuery, State};
use axum::http::header::{ACCEPT, CACHE_CONTROL, CONTENT_TYPE, LOCATION, ORIGIN, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use contract::audit::AuditEvent;
use contract::session::{ApiErrorBody, LoginProvider};
use contract::ticket::AccountId;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use subtle::ConstantTimeEq;
use url::Url;

const HANDOFF_CODE_SECONDS: i64 = 60;
const LOGIN_COOKIE_SECONDS: u32 = PENDING_LOGIN_SECONDS as u32;
const BODY_LIMIT: usize = 4096;
const STATE_MIN_LEN: usize = 16;
const STATE_MAX_LEN: usize = 128;
const CHALLENGE_LEN: usize = 43;
const VERIFIER_MIN_LEN: usize = 43;
const VERIFIER_MAX_LEN: usize = 128;
const MIN_LOOPBACK_PORT: u16 = 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LoopbackPort(u16);

impl LoopbackPort {
    fn parse(raw: &str) -> Option<Self> {
        if raw.is_empty() || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let port: u16 = raw.parse().ok()?;
        (port >= MIN_LOOPBACK_PORT).then_some(Self(port))
    }

    fn get(self) -> u16 {
        self.0
    }
}

#[derive(Clone)]
struct AppStateToken(String);

impl AppStateToken {
    fn parse(raw: &str) -> Option<Self> {
        let valid = (STATE_MIN_LEN..=STATE_MAX_LEN).contains(&raw.len()) && is_unreserved(raw);
        valid.then(|| Self(raw.to_owned()))
    }

    fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone)]
struct CodeChallenge(String);

impl CodeChallenge {
    fn parse(raw: &str) -> Option<Self> {
        let valid = raw.len() == CHALLENGE_LEN && is_base64url(raw);
        valid.then(|| Self(raw.to_owned()))
    }

    fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone)]
pub(crate) struct AppHandoff {
    port: LoopbackPort,
    state: AppStateToken,
    challenge: CodeChallenge,
    ends_at: i64,
}

#[derive(Serialize, Deserialize)]
struct StoredHandoff {
    port: u16,
    state: String,
    challenge: String,
    ends_at: i64,
}

impl AppHandoff {
    pub(crate) fn to_stored(&self) -> String {
        let stored = StoredHandoff { port: self.port.get(), state: self.state.as_str().to_owned(), challenge: self.challenge.as_str().to_owned(), ends_at: self.ends_at };
        serde_json::to_string(&stored).expect("앱 넘겨주기 직렬화")
    }

    pub(crate) fn from_stored(text: &str) -> Option<Self> {
        let stored: StoredHandoff = serde_json::from_str(text).ok()?;
        Some(Self { port: LoopbackPort::parse(&stored.port.to_string())?, state: AppStateToken::parse(&stored.state)?, challenge: CodeChallenge::parse(&stored.challenge)?, ends_at: stored.ends_at })
    }

    pub(crate) fn ends_by(stored: Option<&str>, latest: i64) -> i64 {
        stored.and_then(Self::from_stored).map_or(latest, |handoff| latest.min(handoff.ends_at))
    }
}

struct PendingAppRow {
    provider: LoginProvider,
    browser_hash: Vec<u8>,
    nonce: String,
    idp_code_verifier: Option<Secret>,
    handoff: AppHandoff,
}

struct HandoffCodeRow {
    account: AccountId,
    provider: LoginProvider,
    challenge: CodeChallenge,
    expires_at: i64,
}

#[derive(Default)]
struct AppLoginTables {
    pending: HashMap<String, PendingAppRow>,
    codes: HashMap<Vec<u8>, HandoffCodeRow>,
}

#[derive(Default)]
pub(crate) struct AppLogin(Mutex<AppLoginTables>);

impl AppLogin {
    fn tables(&self) -> MutexGuard<'_, AppLoginTables> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn insert_pending(&self, idp_state: String, row: PendingAppRow, now: i64, limit: u32) -> bool {
        let mut tables = self.tables();
        tables.pending.retain(|_, existing| existing.handoff.ends_at > now);
        tables.codes.retain(|_, existing| existing.expires_at > now);
        if tables.pending.len() >= limit as usize || tables.pending.contains_key(&idp_state) {
            return false;
        }
        tables.pending.insert(idp_state, row);
        true
    }

    pub(crate) fn take_pending(&self, provider: LoginProvider, idp_state: &str, browser_secret: &str, now: i64) -> Option<(PendingLogin, AppHandoff)> {
        let mut tables = self.tables();
        tables.pending.retain(|_, row| row.handoff.ends_at > now);
        let row = tables.pending.get(idp_state)?;
        if row.provider != provider || !bool::from(row.browser_hash.ct_eq(&sha256(browser_secret))) || row.handoff.ends_at <= now {
            return None;
        }
        let row = tables.pending.remove(idp_state)?;
        Some((PendingLogin { nonce: row.nonce, idp_code_verifier: row.idp_code_verifier, offer_hash: None }, row.handoff))
    }

    fn peek_email_pending(&self, id: &str, browser_secret: &str, now: i64) -> Option<AppHandoff> {
        let mut tables = self.tables();
        tables.pending.retain(|_, row| row.handoff.ends_at > now);
        let row = tables.pending.get(id)?;
        let matches = row.provider == LoginProvider::Email && bool::from(row.browser_hash.ct_eq(&sha256(browser_secret)));
        matches.then(|| row.handoff.clone())
    }

    fn issue_code(&self, account: AccountId, provider: LoginProvider, challenge: CodeChallenge, now: i64, limit: u32) -> Option<String> {
        let mut tables = self.tables();
        tables.codes.retain(|_, row| row.expires_at > now);
        if tables.codes.len() >= limit as usize {
            return None;
        }
        let code = random_string(32);
        let hash = sha256(&code);
        if tables.codes.contains_key(&hash) {
            return None;
        }
        tables.codes.insert(hash, HandoffCodeRow { account, provider, challenge, expires_at: now + HANDOFF_CODE_SECONDS });
        Some(code)
    }

    fn take_code(&self, code: &str, now: i64) -> Option<HandoffCodeRow> {
        let mut tables = self.tables();
        tables.codes.retain(|_, row| row.expires_at > now);
        let row = tables.codes.remove(&sha256(code))?;
        (row.expires_at > now).then_some(row)
    }

    pub(crate) fn handoff_location(
        &self,
        handoff: AppHandoff,
        provider: LoginProvider,
        admission: Result<AccountId, &'static str>,
        now: i64,
        limit: u32,
    ) -> Option<String> {
        match admission {
            Err(reason) => Some(loopback_done_url(handoff.port, &[("error", reason), ("state", handoff.state.as_str())])),
            Ok(account) => {
                let code = self.issue_code(account, provider, handoff.challenge, now, limit)?;
                tracing::info!(provider = provider.as_str(), account = %account.to_base64url(), "앱 로그인 코드 발급");
                Some(loopback_done_url(handoff.port, &[("code", &code), ("state", handoff.state.as_str())]))
            }
        }
    }
}

impl AppState {
    pub(crate) fn pending_app_email_login(&self, headers: &HeaderMap, id: &str) -> Option<String> {
        if !(STATE_MIN_LEN..=STATE_MAX_LEN).contains(&id.len()) || !is_base64url(id) {
            return None;
        }
        let browser_secret = self.login_cookie_value(headers, id)?;
        self.app_login.peek_email_pending(id, &browser_secret, self.clock.now_secs()).map(|handoff| handoff.to_stored())
    }
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/app-login/start", get(start))
        .route("/v1/app-login/finish", post(finish))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

fn is_unreserved(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~'))
}

fn is_base64url(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_valid_verifier(value: &str) -> bool {
    (VERIFIER_MIN_LEN..=VERIFIER_MAX_LEN).contains(&value.len()) && is_unreserved(value)
}

fn loopback_done_url(port: LoopbackPort, pairs: &[(&str, &str)]) -> String {
    let mut url = Url::parse("http://127.0.0.1/done").expect("고정 루프백 주소");
    url.set_port(Some(port.get())).expect("루프백 주소는 포트를 받는다");
    url.query_pairs_mut().extend_pairs(pairs);
    url.into()
}

const FINISH_ERROR_HTML: &str = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>로그인 다시 시도</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f1115;color:#eef1f6}main{max-width:420px;padding:32px;border-radius:12px;background:#171a21;border:1px solid #282d39;text-align:center}h1{margin:0 0 12px;font-size:18px}p{margin:0 0 20px;font-size:14px;line-height:1.5;color:#aeb6c4}a{display:inline-block;padding:10px 18px;border-radius:8px;background:#2f6fed;color:#fff;text-decoration:none;font-size:14px;font-weight:600}</style></head><body><main><h1>로그인을 마무리하지 못했습니다</h1><p>인증 코드가 만료되었거나 올바르지 않습니다. 다시 로그인해 주세요.</p><a href=\"/\">처음으로 돌아가기</a></main></body></html>";

fn wants_html(headers: &HeaderMap) -> bool {
    headers
        .get(ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|accept| accept.to_ascii_lowercase().contains("text/html"))
}

fn invalid_grant_html() -> Response {
    (
        StatusCode::BAD_REQUEST,
        [
            (CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8")),
            (CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
        ],
        FINISH_ERROR_HTML,
    )
        .into_response()
}

fn invalid_grant(as_html: bool) -> Response {
    if as_html {
        return invalid_grant_html();
    }
    let body = ApiErrorBody { code: "invalid_grant".to_owned(), message: "코드를 쓸 수 없습니다".to_owned() };
    (StatusCode::BAD_REQUEST, Json(body)).into_response()
}

fn unsupported_finish_media_type() -> Response {
    let body = ApiErrorBody {
        code: "unsupported_media_type".to_owned(),
        message: "본문은 application/json 또는 application/x-www-form-urlencoded여야 합니다".to_owned(),
    };
    (StatusCode::UNSUPPORTED_MEDIA_TYPE, Json(body)).into_response()
}

fn see_other(location: &str) -> Response {
    match HeaderValue::from_str(location) {
        Ok(value) => (StatusCode::SEE_OTHER, [(LOCATION, value)]).into_response(),
        Err(_) => ApiError::internal().into_response(),
    }
}

fn unique_pairs(raw: &[u8]) -> Result<HashMap<String, String>, ApiError> {
    let mut map = HashMap::new();
    for (key, value) in url::form_urlencoded::parse(raw).into_owned() {
        if map.insert(key, value).is_some() {
            return Err(ApiError::invalid_request("중복된 매개변수가 있습니다"));
        }
    }
    Ok(map)
}

struct StartRequest {
    provider: String,
    handoff: AppHandoff,
}

impl StartRequest {
    fn parse(raw_query: Option<String>, now: i64) -> Result<Self, ApiError> {
        let query = unique_pairs(raw_query.unwrap_or_default().as_bytes())?;
        let provider = query.get("provider").filter(|value| !value.is_empty()).ok_or_else(|| ApiError::invalid_request("provider가 필요합니다"))?;
        let port = query
            .get("port")
            .and_then(|value| LoopbackPort::parse(value))
            .ok_or_else(|| ApiError::invalid_request("port는 1024~65535 정수여야 합니다"))?;
        let state = query
            .get("state")
            .and_then(|value| AppStateToken::parse(value))
            .ok_or_else(|| ApiError::invalid_request("state 형식이 맞지 않습니다"))?;
        let challenge = query
            .get("challenge")
            .and_then(|value| CodeChallenge::parse(value))
            .ok_or_else(|| ApiError::invalid_request("challenge 형식이 맞지 않습니다"))?;
        Ok(Self { provider: provider.clone(), handoff: AppHandoff { port, state, challenge, ends_at: now + PENDING_LOGIN_SECONDS } })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishRequest {
    code: String,
    verifier: String,
}

enum FinishContentType {
    Json,
    Form,
}

fn finish_content_type(headers: &HeaderMap) -> Option<FinishContentType> {
    let essence = headers.get(CONTENT_TYPE)?.to_str().ok()?.split(';').next()?.trim();
    if essence.eq_ignore_ascii_case("application/json") {
        Some(FinishContentType::Json)
    } else if essence.eq_ignore_ascii_case("application/x-www-form-urlencoded") {
        Some(FinishContentType::Form)
    } else {
        None
    }
}

fn parse_finish_body(kind: FinishContentType, body: &Bytes) -> Result<FinishRequest, ApiError> {
    let request = match kind {
        FinishContentType::Json => serde_json::from_slice::<FinishRequest>(body).map_err(|_| ApiError::invalid_request("본문 형식이 맞지 않습니다"))?,
        FinishContentType::Form => {
            let mut fields = unique_pairs(body)?;
            let code = fields.remove("code").ok_or_else(|| ApiError::invalid_request("code가 필요합니다"))?;
            let verifier = fields.remove("verifier").ok_or_else(|| ApiError::invalid_request("verifier가 필요합니다"))?;
            if !fields.is_empty() {
                return Err(ApiError::invalid_request("알 수 없는 필드가 있습니다"));
            }
            FinishRequest { code, verifier }
        }
    };
    if request.code.is_empty() || request.verifier.is_empty() {
        return Err(ApiError::invalid_request("code와 verifier가 필요합니다"));
    }
    Ok(request)
}

async fn start(State(state): Shared, RawQuery(raw): RawQuery) -> Result<Response, ApiError> {
    let now = state.clock.now_secs();
    let request = StartRequest::parse(raw, now)?;
    if LoginProvider::parse(&request.provider) == Some(LoginProvider::Email) {
        return start_email(&state, request.handoff, now);
    }
    let provider = state.enabled_provider(&request.provider)?;
    let idp_state = random_string(32);
    let browser_secret = random_string(32);
    let nonce = random_string(32);
    let idp_code_verifier = match provider {
        LoginProvider::Google => Some(random_string(32)),
        LoginProvider::Naver | LoginProvider::Email => None,
    };
    let idp_code_challenge = idp_code_verifier.as_deref().map(s256_challenge);
    let pending = PendingAppRow {
        provider,
        browser_hash: sha256(&browser_secret),
        nonce: nonce.clone(),
        idp_code_verifier: idp_code_verifier.map(Secret::new),
        handoff: request.handoff,
    };
    if !state.app_login.insert_pending(idp_state.clone(), pending, now, state.config.pending_login_limit) {
        return Ok(login_busy_page());
    }
    let authorize = state
        .idp
        .authorize_url(provider, AuthorizeParams { state: &idp_state, nonce: &nonce, code_challenge: idp_code_challenge.as_deref() })
        .ok_or_else(ApiError::provider_disabled)?;
    Ok(with_cookie(redirect(authorize.as_str()), &state.login_cookie(&idp_state, &browser_secret, LOGIN_COOKIE_SECONDS)))
}

fn start_email(state: &AppState, handoff: AppHandoff, now: i64) -> Result<Response, ApiError> {
    if !state.offers_login(LoginProvider::Email) {
        return Err(ApiError::provider_disabled());
    }
    let id = random_string(32);
    let browser_secret = random_string(32);
    let pending = PendingAppRow {
        provider: LoginProvider::Email,
        browser_hash: sha256(&browser_secret),
        nonce: String::new(),
        idp_code_verifier: None,
        handoff,
    };
    if !state.app_login.insert_pending(id.clone(), pending, now, state.config.pending_login_limit) {
        return Ok(login_busy_page());
    }
    let page = format!("{}?app={id}", state.login_page());
    Ok(with_cookie(redirect(&page), &state.login_cookie(&id, &browser_secret, LOGIN_COOKIE_SECONDS)))
}

async fn finish(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let same_origin = headers.get(ORIGIN).and_then(|value| value.to_str().ok()) == Some(state.config.public_url.origin());
    if !same_origin {
        return Err(ApiError::forbidden());
    }
    let Some(kind) = finish_content_type(&headers) else {
        return Ok(unsupported_finish_media_type());
    };
    let html_error = wants_html(&headers) || matches!(kind, FinishContentType::Form);
    let request = match parse_finish_body(kind, &body) {
        Ok(request) => request,
        Err(error) => {
            if wants_html(&headers) {
                return Ok(invalid_grant_html());
            }
            return Err(error);
        }
    };
    let now = state.clock.now_secs();
    let Some(record) = state.app_login.take_code(&request.code, now) else {
        return Ok(invalid_grant(html_error));
    };
    if !is_valid_verifier(&request.verifier) || !bool::from(s256_challenge(&request.verifier).as_bytes().ct_eq(record.challenge.as_str().as_bytes())) {
        return Ok(invalid_grant(html_error));
    }
    let session = random_string(32);
    if let Err(error) = state.store.insert_session(&session, record.account, record.provider, now).await {
        if error.as_database_error().is_some_and(|database| database.is_foreign_key_violation()) {
            return Ok(invalid_grant(html_error));
        }
        return Err(error.into());
    }
    if state.store.touch_session(&session, now).await?.is_none() {
        state.store.revoke_session(&session).await?;
        return Ok(invalid_grant(html_error));
    }
    state.store.append_audit(record.account, state.clock.now_ms(), None, AuditEvent::Login { provider: record.provider }).await?;
    tracing::info!(provider = record.provider.as_str(), account = %record.account.to_base64url(), "앱 로그인");
    let landing = format!("{}/", state.config.public_url.origin());
    Ok(with_cookie(see_other(&landing), &state.session_cookie(&session, SESSION_ABSOLUTE_SECONDS)))
}
