use crate::app::{AppState, Shared, cookie_value, parse_body, with_cookie};
use crate::error::ApiError;
use crate::mail::{LoginMail, Quota};
use crate::secrets::{random_string, sha256};
use crate::sign_in::{Destination, OfferSecret};
use crate::store::email_login_sqlite::{EMAIL_LOGIN_SECONDS, EmailProof, EmailVerification, NewEmailLogin, SendSlot};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use contract::email_login::{EmailLoginCode, EmailLoginRequest, EmailLoginSent, EmailLoginToken, LoginProgress};
use contract::session::LoginProvider;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;

const BODY_LIMIT: usize = 4096;
const TOKEN_LENGTH: usize = 43;
const CODE_LENGTH: usize = 6;
const EMAIL_MAX_LENGTH: usize = 254;
const EMAIL_LOCAL_MAX_LENGTH: usize = 64;
const RETURN_TO_MAX_LENGTH: usize = 512;

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/v1/email-login", post(request_login))
        .route("/v1/email-login/code", post(enter_code))
        .route("/v1/email-login/link", post(open_link))
        .route("/v1/email-login/this-device", post(use_this_device))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

fn normalized_email(raw: &str) -> Option<String> {
    let email = raw.trim().to_ascii_lowercase();
    let (local, domain) = email.split_once('@')?;
    let usable = email.len() <= EMAIL_MAX_LENGTH
        && email.bytes().all(|byte| byte.is_ascii_graphic())
        && local.len() <= EMAIL_LOCAL_MAX_LENGTH
        && domain.contains('.')
        && domain.split('.').all(|label| !label.is_empty() && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
        && email.parse::<lettre::Address>().is_ok();
    usable.then_some(email)
}

fn safe_return_to(raw: &str) -> String {
    let path = raw.split(['?', '#']).next().unwrap_or_default();
    let usable = raw.starts_with('/')
        && !raw.starts_with("//")
        && !raw.starts_with("/\\")
        && raw.len() <= RETURN_TO_MAX_LENGTH
        && !raw.chars().any(char::is_control)
        && path.trim_end_matches('/') != "/login";
    if usable { raw.to_owned() } else { "/".to_owned() }
}

fn code_of(token: &str) -> String {
    let digest = sha256(&format!("tikk-email-code:{token}"));
    let number = digest.iter().take(8).fold(0u64, |number, byte| (number << 8) | u64::from(*byte));
    format!("{:06}", number % 1_000_000)
}

fn link_hash(token: &str) -> Vec<u8> {
    sha256(&format!("tikk-email-link:{token}"))
}

fn code_check_hash(browser_secret: &str, code: &str) -> Vec<u8> {
    sha256(&format!("tikk-email-code-check:{browser_secret}:{code}"))
}

fn client_hash(client: IpAddr) -> Vec<u8> {
    let network = match client {
        IpAddr::V4(address) => IpAddr::V4(address),
        IpAddr::V6(address) => {
            let [a, b, c, d, ..] = address.segments();
            IpAddr::V6(Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
        }
    };
    sha256(&format!("tikk-email-client:{network}"))
}

impl AppState {
    fn browser_secret(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, self.email_cookie_name).filter(|secret| secret.len() == TOKEN_LENGTH)
    }
}

pub(crate) struct OutgoingLogin {
    pub(crate) email: String,
    pub(crate) return_to: String,
    pub(crate) app_handoff: Option<String>,
    pub(crate) offer_hash: Option<Vec<u8>>,
    pub(crate) connecting: Option<LoginProvider>,
}

pub(crate) async fn send_login(state: &AppState, headers: &HeaderMap, outgoing: OutgoingLogin) -> Result<(Response, i64), ApiError> {
    let delivery = state.mail.as_ref().ok_or_else(ApiError::provider_disabled)?;
    let browser_secret = state.browser_secret(headers).unwrap_or_else(|| random_string(32));
    let token = random_string(32);
    let code = code_of(&token);
    let now = state.clock.now_secs();
    let login = NewEmailLogin {
        email_hash: sha256(&format!("tikk-email-address:{}", outgoing.email)),
        client_hash: client_hash(state.admission.client_ip(headers).unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))),
        browser_hash: sha256(&browser_secret),
        link_hash: link_hash(&token),
        code_hash: code_check_hash(&browser_secret, &code),
        return_to: outgoing.return_to,
        app_handoff: outgoing.app_handoff,
        offer_hash: outgoing.offer_hash,
        email: outgoing.email.clone(),
    };
    let daily_limit = state.store.mail_limit().await?.map_or(delivery.daily_limit, |limit| limit.daily_limit);
    let (expires_at, send) = match state.store.reserve_email_login(login, now, daily_limit).await? {
        SendSlot::Reserved { expires_at, send } => (expires_at, send),
        SendSlot::Limited { retry_at } => return Err(ApiError::mail_limited((retry_at - now).max(1))),
    };
    let link = format!("{}/login#token={token}", state.config.public_url.origin());
    let mail = LoginMail { to: outgoing.email, code, link, connecting: outgoing.connecting };
    if let Err(failure) = delivery.mailer.send(mail).await {
        tracing::warn!(reason = failure.reason, "로그인 메일을 보내지 못했습니다");
        state.store.discard_email_login(link_hash(&token), (failure.quota == Quota::Unused).then_some(send)).await?;
        return Err(ApiError::mail_failed());
    }
    let cookie = state.cookie(state.email_cookie_name, &browser_secret, EMAIL_LOGIN_SECONDS);
    Ok((with_cookie(Json(EmailLoginSent { expires_at }).into_response(), &cookie), expires_at))
}

async fn request_login(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    if state.mail.is_none() {
        return Err(ApiError::provider_disabled());
    }
    let request: EmailLoginRequest = parse_body(&body)?;
    let email = normalized_email(&request.email).ok_or_else(|| ApiError::invalid_request("이메일 주소 형식이 맞지 않습니다"))?;
    let app_handoff = match request.app_login.as_deref() {
        None => None,
        Some(id) => Some(state.pending_app_email_login(&headers, id).ok_or_else(|| ApiError::invalid_request("앱에서 로그인을 다시 시작해 주세요"))?),
    };
    let outgoing = OutgoingLogin { email, return_to: safe_return_to(&request.return_to), app_handoff, offer_hash: None, connecting: None };
    Ok(send_login(&state, &headers, outgoing).await?.0)
}

async fn verify(state: &AppState, proof: EmailProof, token: Option<&str>) -> Result<Response, ApiError> {
    let offer = OfferSecret::generate();
    let verification = state.store.verify_email_login(proof, offer.hash(), state.signup_rules(state.clock.now_secs())).await?;
    let progress = match verification {
        EmailVerification::Verified { arrived, return_to, app_handoff } => {
            return state.progress(arrived, Destination { return_to, app_handoff }, LoginProvider::Email, &offer).await;
        }
        EmailVerification::OtherBrowser => LoginProgress::OtherBrowser { code: token.map(code_of).ok_or_else(ApiError::internal)? },
        EmailVerification::WrongCode { attempts_left } => LoginProgress::WrongCode { attempts_left },
        EmailVerification::CodeSpent => LoginProgress::CodeSpent,
        EmailVerification::CodeBlockedToday => LoginProgress::CodeBlockedToday,
        EmailVerification::Expired => LoginProgress::Expired,
    };
    Ok(Json(progress).into_response())
}

async fn enter_code(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    state.require_same_origin_json(&headers)?;
    let request: EmailLoginCode = parse_body(&body)?;
    if request.code.len() != CODE_LENGTH || !request.code.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ApiError::invalid_request("숫자 6자리를 넣어 주세요"));
    }
    let Some(browser_secret) = state.browser_secret(&headers) else { return Ok(Json(LoginProgress::Expired).into_response()) };
    let proof = EmailProof::Code { browser_hash: sha256(&browser_secret), code_hash: code_check_hash(&browser_secret, &request.code) };
    verify(&state, proof, None).await
}

fn parsed_token(state: &AppState, headers: &HeaderMap, body: &Bytes) -> Result<String, ApiError> {
    state.require_same_origin_json(headers)?;
    let request: EmailLoginToken = parse_body(body)?;
    if request.token.len() != TOKEN_LENGTH {
        return Err(ApiError::invalid_request("링크 형식이 맞지 않습니다"));
    }
    Ok(request.token)
}

async fn open_link(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let token = parsed_token(&state, &headers, &body)?;
    let proof = EmailProof::Link { link_hash: link_hash(&token), browser_hash: state.browser_secret(&headers).map(|secret| sha256(&secret)) };
    verify(&state, proof, Some(&token)).await
}

async fn use_this_device(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let token = parsed_token(&state, &headers, &body)?;
    verify(&state, EmailProof::ThisDevice { link_hash: link_hash(&token) }, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_with_a_dotted_domain_are_accepted_and_lowercased() {
        assert_eq!(normalized_email("  Name.Tag+x@Example.CO.kr "), Some("name.tag+x@example.co.kr".to_owned()));
        for bad in ["", "name", "@example.com", "name@", "name@localhost", "a b@example.com", "name@exa mple.com", "name@@example.com", "name@.com", "이름@example.com", "name@[127.0.0.1]", "a,b@example.com"] {
            assert_eq!(normalized_email(bad), None, "{bad}");
        }
    }

    #[test]
    fn return_to_stays_inside_the_site() {
        for kept in ["/", "/chart?symbol=005930", "/market#top", "/loginhelp"] {
            assert_eq!(safe_return_to(kept), kept);
        }
        let too_long = format!("/{}", "a".repeat(RETURN_TO_MAX_LENGTH));
        for refused in ["", "chart", "https://evil.example", "//evil.example", "/\\evil.example", "/a\nb", "/\t/evil", "/login", "/login/", "/login?app=1", "/login#token=x", too_long.as_str()] {
            assert_eq!(safe_return_to(refused), "/", "{refused:?}");
        }
    }

    #[test]
    fn ipv6_clients_share_a_slot_per_64_prefix() {
        let parse = |text: &str| client_hash(text.parse().unwrap());
        assert_eq!(parse("2001:db8:1:2::1"), parse("2001:db8:1:2:ffff:ffff:ffff:ffff"));
        assert_ne!(parse("2001:db8:1:2::1"), parse("2001:db8:1:3::1"));
        assert_ne!(parse("203.0.113.1"), parse("203.0.113.2"));
    }
}
