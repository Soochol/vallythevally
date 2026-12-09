use broker_core::health::{Evidence, Mono, Witness};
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

pub fn kis_fault_evidence(failure: &Failure, witness: Witness, at: Mono) -> Option<Evidence> {
    match (failure.category(), failure.status()) {
        (KisCategory::Transient, Some(503)) => Some(Evidence::strong_fault(witness, at)),
        (KisCategory::Transient, _) => Some(Evidence::weak_fault(witness, at)),
        _ => None,
    }
}

pub fn kis_served(witness: Witness, at: Mono) -> Evidence {
    Evidence::served(witness, at)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use broker_core::health::EvidenceStrength;

    use crate::error::judge_market;

    use super::*;

    const WITNESS: Witness = Witness(7);

    fn at(secs: u64) -> Mono {
        Mono::from_duration(Duration::from_secs(secs))
    }

    fn strength_of(status: u16, body: &str) -> Option<EvidenceStrength> {
        let failure = judge_market(status, body).unwrap();
        kis_fault_evidence(&failure, WITNESS, at(1)).map(|evidence| evidence.strength)
    }

    #[test]
    fn a_503_is_strong_and_any_other_5xx_is_weak() {
        assert_eq!(strength_of(503, ""), Some(EvidenceStrength::Strong));
        assert_eq!(strength_of(502, "<html></html>"), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(504, ""), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(500, "{}"), Some(EvidenceStrength::Weak));
    }

    #[test]
    fn rate_limits_auth_and_business_rejections_are_not_upstream_evidence() {
        assert_eq!(strength_of(200, "{\"rt_cd\":\"1\",\"msg_cd\":\"APBK0013\"}"), None);
        assert_eq!(strength_of(500, "{\"msg_cd\":\"EGW00201\"}"), None);
        assert_eq!(strength_of(401, "{\"msg_cd\":\"EGW00121\"}"), None);
    }

    #[test]
    fn a_served_answer_keeps_the_witness() {
        let served = kis_served(WITNESS, at(3));
        assert_eq!((served.witness, served.at), (WITNESS, at(3)));
    }
}
