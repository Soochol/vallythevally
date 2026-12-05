use std::future::Future;

use contract::Broker;
use contract::broker_profile::TradingCapabilities;
use contract::envelope::BrokerKey;
use contract::gateway::{BrokerRefusal, GatewayErrorCode};
use contract::secret::SecretText;

#[derive(Debug)]
pub struct IssuedToken {
    pub access_token: SecretText,
    pub approval_key: Option<SecretText>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrokerFailure {
    Rejected { code: GatewayErrorCode, refusal: Option<BrokerRefusal> },
    UpstreamDown,
    Unavailable,
}

impl BrokerFailure {
    pub const fn code(self) -> GatewayErrorCode {
        match self {
            BrokerFailure::Rejected { code, .. } => code,
            BrokerFailure::UpstreamDown | BrokerFailure::Unavailable => GatewayErrorCode::BrokerUnavailable,
        }
    }

    pub const fn refusal(self) -> Option<BrokerRefusal> {
        match self {
            BrokerFailure::Rejected { refusal, .. } => refusal,
            BrokerFailure::UpstreamDown | BrokerFailure::Unavailable => Some(BrokerRefusal::BrokerDown),
        }
    }
}

pub trait BrokerPort: Send + Sync {
    fn issue_token(&self, key: &BrokerKey) -> impl Future<Output = Result<IssuedToken, BrokerFailure>> + Send;
}

pub trait AccountPort: Send + Sync {
    fn trading_capabilities(&self, broker: Broker) -> TradingCapabilities {
        broker.profile().trading
    }

    fn kiwoom_call(&self, tr: server::trading::TradingApiId, token: &SecretText, body: &str, next: Option<&str>) -> impl Future<Output = Result<crate::live::Page, crate::live::CallFailure>> + Send {
        let _ = (tr, token, body, next);
        async { Err(crate::live::CallFailure::Refused(GatewayErrorCode::Unsupported)) }
    }

    fn kiwoom_chart(&self, api: server::kiwoom::api::ApiId, token: &SecretText, body: &str, next: Option<&str>) -> impl Future<Output = Result<crate::live::Page, crate::live::CallFailure>> + Send {
        let _ = (api, token, body, next);
        async { Err(crate::live::CallFailure::Refused(GatewayErrorCode::Unsupported)) }
    }

    fn kis_call(&self, api: server::trading::KisTradingApiId, credentials: crate::live::KisCredentials<'_>, query: Vec<(&'static str, String)>, next_page: bool) -> impl Future<Output = Result<crate::live::Page, crate::live::CallFailure>> + Send {
        let _ = (api, credentials, query, next_page);
        async { Err(crate::live::CallFailure::Refused(GatewayErrorCode::Unsupported)) }
    }

    fn kis_write(&self, api: server::trading::KisTradingApiId, credentials: crate::live::KisCredentials<'_>, body: String) -> impl Future<Output = Result<crate::live::Page, crate::live::CallFailure>> + Send {
        let _ = (api, credentials, body);
        async { Err(crate::live::CallFailure::Refused(GatewayErrorCode::Unsupported)) }
    }

    fn kis_approval(&self, app_key: &SecretText, app_secret: &SecretText) -> impl Future<Output = Result<SecretText, crate::live::CallFailure>> + Send {
        let _ = (app_key, app_secret);
        async { Err(crate::live::CallFailure::Refused(GatewayErrorCode::Unsupported)) }
    }
}
