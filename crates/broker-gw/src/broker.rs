use std::future::Future;

use contract::envelope::BrokerKey;
use contract::gateway::GatewayErrorCode;
use contract::secret::SecretText;

#[derive(Debug)]
pub struct IssuedToken {
    pub access_token: SecretText,
    pub approval_key: Option<SecretText>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrokerFailure {
    Rejected(GatewayErrorCode),
    Unavailable,
}

impl BrokerFailure {
    pub const fn code(self) -> GatewayErrorCode {
        match self {
            BrokerFailure::Rejected(code) => code,
            BrokerFailure::Unavailable => GatewayErrorCode::BrokerUnavailable,
        }
    }
}

pub trait BrokerPort: Send + Sync {
    fn issue_token(&self, key: &BrokerKey) -> impl Future<Output = Result<IssuedToken, BrokerFailure>> + Send;
}
