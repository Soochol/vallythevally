use contract::gateway::{BrokerRefusal, GatewayErrorCode};

use crate::error::{Category as KiwoomCategory, CodeKey, Failure};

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

pub fn kiwoom_refusal(failure: &Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KiwoomCategory::AuthBlocked if failure.detail() == Some(CodeKey::Rest(8050)) => Some(BrokerRefusal::IpNotRegistered),
        KiwoomCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::UpstreamDown => Some(BrokerRefusal::BrokerDown),
        _ if failure.http_status().is_some_and(|status| status >= 500) => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}

pub fn is_maintenance_reply(failure: &Failure, status: u16, body: &str) -> bool {
    let body = body.trim_start();
    match failure.category() {
        KiwoomCategory::UpstreamDown => true,
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::Unknown => failure.detail().is_none() && (matches!(status, 502..=504) || body.is_empty() || body.starts_with('<')),
        _ => false,
    }
}
