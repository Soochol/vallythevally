use std::sync::Arc;

use contract::envelope::BrokerKey;
use contract::gateway::GatewayErrorCode;
use contract::secret::SecretText;
use server::kis::transport::Transport as KisTransport;
use server::kiwoom::api::Endpoint;
use server::kiwoom::transport::Transport as KiwoomTransport;
use server::trading::{KisTradingApiId, TradingApiId};

use crate::adapter::{AnyAdapter, BrokerAdapter};
use crate::broker::{AccountPort, BrokerFailure, BrokerPort, IssuedToken};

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

impl Transports {
    pub fn live() -> Result<Transports, reqwest::Error> {
        Ok(Transports {
            kiwoom: Arc::new(server::kiwoom::transport::ReqwestTransport::new(server::config::KIWOOM_BASE_URL.to_owned())?),
            kis: Arc::new(server::kis::transport::ReqwestTransport::new(server::config::KIS_BASE_URL.to_owned())?),
        })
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
        AnyAdapter::of(key.broker).issue_token(self, key).await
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
        self.approve_kis(app_key, app_secret).await
    }
}
