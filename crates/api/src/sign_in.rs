use crate::admission::signup::TERMS_VERSION;
use crate::app::{AppState, Shared, cookie_value, login_busy_page, redirect, with_cookie};
use crate::app_login::AppHandoff;
use crate::error::ApiError;
use crate::secrets::{random_string, sha256};
use crate::store::login_sqlite::{Arrived, LOGIN_OFFER_SECONDS, LoginOffer, SignupRules};
use crate::store::{SESSION_ABSOLUTE_SECONDS, TermsVersion};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use contract::audit::AuditEvent;
use contract::email_login::{LoginMethods, LoginProgress, SignupRefusal};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use std::sync::Arc;
use url::Url;

pub(crate) struct Destination {
    pub(crate) return_to: String,
    pub(crate) app_handoff: Option<String>,
}

pub(crate) struct OfferSecret(String);

impl OfferSecret {
    pub(crate) fn generate() -> OfferSecret {
        OfferSecret(random_string(32))
    }

    pub(crate) fn hash(&self) -> Vec<u8> {
        sha256(&self.0)
    }
}

pub(crate) fn offer_id(offer_hash: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(offer_hash)
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/v1/login-methods", get(login_methods))
}

async fn login_methods(State(state): Shared) -> Json<LoginMethods> {
    let methods = [LoginProvider::Email, LoginProvider::Google, LoginProvider::Naver].into_iter().filter(|provider| state.offers_login(*provider)).collect();
    Json(LoginMethods { methods })
}

impl AppState {
    pub(crate) fn offers_login(&self, provider: LoginProvider) -> bool {
        match provider {
            LoginProvider::Email => self.mail.is_some(),
            LoginProvider::Google | LoginProvider::Naver => self.idp.is_enabled(provider),
        }
    }

    pub(crate) fn signup_rules(&self, now: i64) -> SignupRules {
        SignupRules { now, default_max_accounts: self.configured_max_accounts(), terms_version: TermsVersion::parse(TERMS_VERSION).expect("약관 버전 상수") }
    }

    pub(crate) fn offer_cookie(&self, secret: &OfferSecret) -> String {
        self.cookie(self.offer_cookie_name, &secret.0, LOGIN_OFFER_SECONDS)
    }

    pub(crate) fn kept_offer_cookie(&self, headers: &HeaderMap, max_age: i64) -> Option<String> {
        let secret = cookie_value(headers, self.offer_cookie_name)?;
        Some(self.cookie(self.offer_cookie_name, &secret, max_age))
    }

    pub(crate) fn cleared_offer_cookie(&self) -> String {
        self.cookie(self.offer_cookie_name, "", 0)
    }

    pub(crate) fn offer_hash(&self, headers: &HeaderMap) -> Option<Vec<u8>> {
        cookie_value(headers, self.offer_cookie_name).map(|secret| sha256(&secret))
    }

    pub(crate) async fn current_offer(&self, headers: &HeaderMap) -> Result<Option<(Vec<u8>, LoginOffer)>, ApiError> {
        let Some(hash) = self.offer_hash(headers) else { return Ok(None) };
        let offer = self.store.login_offer(&hash, self.clock.now_secs()).await?;
        Ok(offer.map(|offer| (hash, offer)))
    }

    pub(crate) async fn chosen_offer(&self, headers: &HeaderMap, id: &str) -> Result<Option<(Vec<u8>, LoginOffer)>, ApiError> {
        Ok(self.current_offer(headers).await?.filter(|(offer_hash, _)| offer_id(offer_hash) == id))
    }

    pub(crate) async fn open_session(&self, account: AccountId, provider: LoginProvider) -> Result<String, ApiError> {
        let session = random_string(32);
        self.store.insert_session(&session, account, provider, self.clock.now_secs()).await?;
        self.store.append_audit(account, self.clock.now_ms(), None, AuditEvent::Login { provider }).await?;
        tracing::info!(provider = provider.as_str(), account = %account.to_base64url(), "로그인");
        Ok(self.session_cookie(&session, SESSION_ABSOLUTE_SECONDS))
    }

    fn app_location(&self, stored: &str, provider: LoginProvider, outcome: Result<AccountId, &'static str>) -> Option<String> {
        let handoff = AppHandoff::from_stored(stored)?;
        self.app_login.handoff_location(handoff, provider, outcome, self.clock.now_secs(), self.config.pending_login_limit)
    }

    pub(crate) fn app_redirect(&self, stored: &str, provider: LoginProvider, outcome: Result<AccountId, &'static str>) -> Response {
        self.app_location(stored, provider, outcome).map_or_else(login_busy_page, |location| redirect(&location))
    }

    pub(crate) async fn progress(&self, arrived: Arrived, destination: Destination, provider: LoginProvider, offer: &OfferSecret) -> Result<Response, ApiError> {
        let outcome = match arrived {
            Arrived::Account(account) => Ok(account),
            Arrived::Offered => return Ok(with_cookie(Json(LoginProgress::ChooseLink).into_response(), &self.offer_cookie(offer))),
            Arrived::Paused => Err(SignupRefusal::SignupPaused),
            Arrived::Full => Err(SignupRefusal::AccountLimit),
        };
        if let Some(stored) = destination.app_handoff.as_deref() {
            let location = self.app_location(stored, provider, outcome.map_err(refusal_code)).ok_or_else(ApiError::login_busy)?;
            return Ok(Json(LoginProgress::AppHandoff { location }).into_response());
        }
        match outcome {
            Ok(account) => {
                let session = self.open_session(account, provider).await?;
                Ok(with_cookie(Json(LoginProgress::SignedIn { return_to: destination.return_to }).into_response(), &session))
            }
            Err(reason) => Ok(Json(LoginProgress::Refused { reason }).into_response()),
        }
    }

    pub(crate) async fn signed_in_redirect(&self, account: AccountId, provider: LoginProvider, return_to: &str, app_handoff: Option<&str>) -> Result<Response, ApiError> {
        if let Some(stored) = app_handoff {
            return Ok(self.app_redirect(stored, provider, Ok(account)));
        }
        let landing = Url::parse(self.config.public_url.origin()).and_then(|origin| origin.join(return_to)).map_err(|_| ApiError::internal())?;
        let session = self.open_session(account, provider).await?;
        Ok(with_cookie(redirect(landing.as_str()), &session))
    }
}

pub(crate) fn refusal_code(refusal: SignupRefusal) -> &'static str {
    match refusal {
        SignupRefusal::AccountLimit => "account_limit",
        SignupRefusal::SignupPaused => "signup_paused",
    }
}
