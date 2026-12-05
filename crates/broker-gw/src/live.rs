use std::sync::Arc;

use contract::Broker;
use contract::envelope::BrokerKey;
use contract::gateway::{BrokerRefusal, GatewayErrorCode};
use contract::secret::SecretText;
use serde::Deserialize;
use server::config::Secret;
use server::kis::error::{Category as KisCategory, judge_issue, judge_market};
use server::kis::transport::{HttpRequest as KisRequest, Method, Transport as KisTransport};
use server::kiwoom::api::Endpoint;
use server::kiwoom::error::{Category as KiwoomCategory, CodeKey, judge};
use server::kiwoom::rest::ContKey;
use server::kiwoom::transport::{HttpRequest as KiwoomRequest, Transport as KiwoomTransport};
use server::kiwoom::wire::{TokenResponse, parse_kst_datetime};
use server::trading::{KisTradingApiId, TradingApiId};

use crate::broker::{AccountPort, BrokerFailure, BrokerPort, IssuedToken};

pub const KIS_TOKEN_PATH: &str = "/oauth2/tokenP";
pub const KIS_APPROVAL_PATH: &str = "/oauth2/Approval";
const KIS_CUSTOMER_TYPE: &str = "P";
const KIS_MORE_PAGES: [&str; 2] = ["F", "M"];

#[derive(Clone)]
pub struct Transports {
    pub kiwoom: Arc<dyn KiwoomTransport>,
    pub kis: Arc<dyn KisTransport>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallFailure {
    RateLimited { allowance: Option<u32> },
    Refused(GatewayErrorCode),
    UpstreamDown,
    Lost,
}

impl CallFailure {
    pub const fn code(self) -> GatewayErrorCode {
        match self {
            CallFailure::RateLimited { .. } => GatewayErrorCode::RateLimited,
            CallFailure::Refused(code) => code,
            CallFailure::UpstreamDown | CallFailure::Lost => GatewayErrorCode::BrokerUnavailable,
        }
    }
}

pub struct Page {
    pub body: String,
    pub next: Option<String>,
}

pub fn kiwoom_code(category: KiwoomCategory) -> GatewayErrorCode {
    match category {
        KiwoomCategory::RateLimit => GatewayErrorCode::RateLimited,
        KiwoomCategory::TokenInvalid => GatewayErrorCode::TokenInvalid,
        KiwoomCategory::AuthBlocked => GatewayErrorCode::AuthBlocked,
        KiwoomCategory::AuthIndeterminate => GatewayErrorCode::AuthUncertain,
        KiwoomCategory::BusinessRejected => GatewayErrorCode::BusinessRejected,
        KiwoomCategory::Unsupported => GatewayErrorCode::Unsupported,
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::UpstreamDown => GatewayErrorCode::BrokerUnavailable,
        _ => GatewayErrorCode::Unknown,
    }
}

pub fn kis_code(category: KisCategory) -> GatewayErrorCode {
    match category {
        KisCategory::RateLimited => GatewayErrorCode::RateLimited,
        KisCategory::TokenInvalid => GatewayErrorCode::TokenInvalid,
        KisCategory::IssueLimited => GatewayErrorCode::RateLimited,
        KisCategory::AuthBlocked => GatewayErrorCode::AuthBlocked,
        KisCategory::BusinessRejected => GatewayErrorCode::BusinessRejected,
        KisCategory::InUseElsewhere => GatewayErrorCode::KeyInUse,
        KisCategory::Unknown | KisCategory::SeatsExceeded => GatewayErrorCode::Unknown,
    }
}

pub fn kiwoom_refusal(failure: &server::kiwoom::error::Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KiwoomCategory::AuthBlocked if failure.detail() == Some(CodeKey::Rest(8050)) => Some(BrokerRefusal::IpNotRegistered),
        KiwoomCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::UpstreamDown => Some(BrokerRefusal::BrokerDown),
        _ if failure.http_status().is_some_and(|status| status >= 500) => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}

pub fn kis_refusal(failure: &server::kis::error::Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KisCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        _ if failure.status().is_some_and(|status| status >= 500) => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}

fn is_maintenance_reply(failure: &server::kiwoom::error::Failure, status: u16, body: &str) -> bool {
    let body = body.trim_start();
    match failure.category() {
        KiwoomCategory::UpstreamDown => true,
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::Unknown => matches!(status, 502..=504) || body.is_empty() || body.starts_with('<'),
        _ => false,
    }
}

fn kst_unix(text: &str) -> Option<i64> {
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    parse_kst_datetime(&digits).map(domain::KstTime::unix)
}

#[derive(Deserialize)]
struct KisToken {
    access_token: String,
    #[serde(default)]
    access_token_token_expired: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX))
}

impl Transports {
    pub fn live() -> Result<Transports, reqwest::Error> {
        Ok(Transports {
            kiwoom: Arc::new(server::kiwoom::transport::ReqwestTransport::new(server::config::KIWOOM_BASE_URL.to_owned())?),
            kis: Arc::new(server::kis::transport::ReqwestTransport::new(server::config::KIS_BASE_URL.to_owned())?),
        })
    }

    async fn issue_kiwoom(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": key.app_key.expose(), "secretkey": key.app_secret.expose() }).to_string();
        let request = KiwoomRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body: Secret::new(body) };
        let response = self.kiwoom.send(request).await.map_err(|_| BrokerFailure::Unavailable)?;
        if let Err(failure) = judge(Endpoint::ISSUE, response.status, &response.body) {
            if is_maintenance_reply(&failure, response.status, &response.body) {
                return Err(BrokerFailure::UpstreamDown);
            }
            let code = if failure.category() == KiwoomCategory::Unknown && failure.http_status().is_some_and(|status| status >= 500) {
                GatewayErrorCode::BrokerUnavailable
            } else {
                kiwoom_code(failure.category())
            };
            return Err(BrokerFailure::Rejected { code, refusal: kiwoom_refusal(&failure) });
        }
        let parsed: TokenResponse = serde_json::from_str(&response.body).map_err(|_| BrokerFailure::Unavailable)?;
        let expires_at = kst_unix(&parsed.expires_dt).ok_or(BrokerFailure::Unavailable)?;
        if parsed.token.is_empty() {
            return Err(BrokerFailure::Unavailable);
        }
        Ok(IssuedToken { access_token: SecretText::new(parsed.token), approval_key: None, expires_at })
    }

    async fn issue_kis(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": key.app_key.expose(), "appsecret": key.app_secret.expose() }).to_string();
        let request = KisRequest { method: Method::Post, path: KIS_TOKEN_PATH, headers: Vec::new(), query: Vec::new(), body: Some(Secret::new(body)) };
        let response = self.kis.send(request).await.map_err(|_| BrokerFailure::Unavailable)?;
        if let Some(failure) = judge_issue(response.status, &response.body) {
            let code = if failure.category() == KisCategory::Unknown && failure.status().is_some_and(|status| status >= 500) {
                GatewayErrorCode::BrokerUnavailable
            } else {
                kis_code(failure.category())
            };
            return Err(BrokerFailure::Rejected { code, refusal: kis_refusal(&failure) });
        }
        let parsed: KisToken = serde_json::from_str(&response.body).map_err(|_| BrokerFailure::Unavailable)?;
        let expires_at = parsed.access_token_token_expired.as_deref().and_then(kst_unix).or_else(|| parsed.expires_in.filter(|secs| *secs > 0).map(|secs| now_unix() + secs)).ok_or(BrokerFailure::Unavailable)?;
        if parsed.access_token.is_empty() {
            return Err(BrokerFailure::Unavailable);
        }
        Ok(IssuedToken { access_token: SecretText::new(parsed.access_token), approval_key: None, expires_at })
    }

    pub async fn send_kiwoom(&self, tr: TradingApiId, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        self.send_kiwoom_to(Endpoint::Trading(tr), token, body, next).await
    }

    pub async fn send_kiwoom_to(&self, endpoint: Endpoint, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        let request = KiwoomRequest { api_id: endpoint, token: Some(Secret::new(token.expose().to_owned())), cont: next.map(ContKey::new), body: Secret::new(body.to_owned()) };
        let response = self.kiwoom.send(request).await.map_err(|_| CallFailure::Lost)?;
        match judge(endpoint, response.status, &response.body) {
            Ok(_) => Ok(Page { body: response.body, next: response.next_key.filter(|key| !key.is_empty()) }),
            Err(failure) if failure.category() == KiwoomCategory::RateLimit => Err(CallFailure::RateLimited { allowance: failure.rate_allowance() }),
            Err(failure) if is_maintenance_reply(&failure, response.status, &response.body) => Err(CallFailure::UpstreamDown),
            Err(failure) if matches!(failure.category(), KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::Unknown) => Err(CallFailure::Lost),
            Err(failure) => Err(CallFailure::Refused(kiwoom_code(failure.category()))),
        }
    }

    pub async fn send_kis(&self, api: KisTradingApiId, credentials: KisCredentials<'_>, query: Vec<(&'static str, String)>, next_page: bool, body: Option<String>) -> Result<Page, CallFailure> {
        let headers = vec![
            ("appkey", Secret::new(credentials.app_key.expose().to_owned())),
            ("appsecret", Secret::new(credentials.app_secret.expose().to_owned())),
            ("authorization", Secret::new(format!("Bearer {}", credentials.access_token.expose()))),
            ("tr_id", Secret::new(api.tr_id().to_owned())),
            ("custtype", Secret::new(KIS_CUSTOMER_TYPE.to_owned())),
            ("tr_cont", Secret::new(if next_page { "N" } else { "" }.to_owned())),
        ];
        let method = if body.is_some() { Method::Post } else { Method::Get };
        let request = KisRequest { method, path: api.path(), headers, query, body: body.map(Secret::new) };
        let response = self.kis.send(request).await.map_err(|_| CallFailure::Lost)?;
        match judge_market(response.status, &response.body) {
            None => {
                let more = response.tr_cont.as_deref().is_some_and(|flag| KIS_MORE_PAGES.contains(&flag));
                Ok(Page { body: response.body, next: more.then(String::new) })
            }
            Some(failure) if failure.category() == KisCategory::RateLimited => Err(CallFailure::RateLimited { allowance: None }),
            Some(failure) if failure.category() == KisCategory::Unknown => Err(CallFailure::Lost),
            Some(failure) => Err(CallFailure::Refused(kis_code(failure.category()))),
        }
    }
}

#[derive(Clone, Copy)]
pub struct KisCredentials<'a> {
    pub app_key: &'a SecretText,
    pub app_secret: &'a SecretText,
    pub access_token: &'a SecretText,
}

impl BrokerPort for Transports {
    async fn issue_token(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        match key.broker {
            Broker::Kiwoom => self.issue_kiwoom(key).await,
            Broker::Kis => self.issue_kis(key).await,
        }
    }
}

impl AccountPort for Transports {
    async fn kiwoom_call(&self, tr: TradingApiId, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        self.send_kiwoom(tr, token, body, next).await
    }

    async fn kiwoom_chart(&self, api: server::kiwoom::api::ApiId, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        self.send_kiwoom_to(Endpoint::Market(api), token, body, next).await
    }

    async fn kis_call(&self, api: KisTradingApiId, credentials: KisCredentials<'_>, query: Vec<(&'static str, String)>, next_page: bool) -> Result<Page, CallFailure> {
        self.send_kis(api, credentials, query, next_page, None).await
    }

    async fn kis_write(&self, api: KisTradingApiId, credentials: KisCredentials<'_>, body: String) -> Result<Page, CallFailure> {
        self.send_kis(api, credentials, Vec::new(), false, Some(body)).await
    }

    async fn kis_approval(&self, app_key: &SecretText, app_secret: &SecretText) -> Result<SecretText, CallFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": app_key.expose(), "secretkey": app_secret.expose() }).to_string();
        let request = KisRequest { method: Method::Post, path: KIS_APPROVAL_PATH, headers: Vec::new(), query: Vec::new(), body: Some(Secret::new(body)) };
        let response = self.kis.send(request).await.map_err(|_| CallFailure::Lost)?;
        if let Some(failure) = judge_issue(response.status, &response.body) {
            return Err(CallFailure::Refused(kis_code(failure.category())));
        }
        #[derive(Deserialize)]
        struct Approval {
            approval_key: String,
        }
        let parsed: Approval = serde_json::from_str(&response.body).map_err(|_| CallFailure::Lost)?;
        if parsed.approval_key.is_empty() {
            return Err(CallFailure::Lost);
        }
        Ok(SecretText::new(parsed.approval_key))
    }
}
