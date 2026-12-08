use contract::gateway::{BrokerRefusal, GatewayErrorCode};

use crate::error::{Category as KisCategory, Failure};

pub fn kis_code(category: KisCategory) -> GatewayErrorCode {
    match category {
        KisCategory::RateLimited => GatewayErrorCode::RateLimited,
        KisCategory::TokenInvalid => GatewayErrorCode::TokenInvalid,
        KisCategory::IssueLimited => GatewayErrorCode::RateLimited,
        KisCategory::AuthBlocked => GatewayErrorCode::AuthBlocked,
        KisCategory::BusinessRejected => GatewayErrorCode::BusinessRejected,
        KisCategory::InUseElsewhere => GatewayErrorCode::KeyInUse,
        KisCategory::Transient => GatewayErrorCode::BrokerUnavailable,
        KisCategory::Unknown | KisCategory::SeatsExceeded => GatewayErrorCode::Unknown,
    }
}

pub fn kis_refusal(failure: &Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KisCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        KisCategory::Transient => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}
