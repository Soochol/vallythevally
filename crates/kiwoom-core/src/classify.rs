use broker_core::health::{Evidence, Mono, Witness};
use contract::gateway::{BrokerRefusal, GatewayErrorCode};

use crate::api_id::Endpoint;
use crate::error::{Category as KiwoomCategory, CodeKey, Failure, Note};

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

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

pub fn kiwoom_witness(endpoint: Endpoint) -> Witness {
    let hash = endpoint.as_str().bytes().fold(FNV_OFFSET, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME));
    Witness(hash)
}

pub fn kiwoom_served(endpoint: Endpoint, at: Mono) -> Evidence {
    Evidence::served(kiwoom_witness(endpoint), at)
}

pub fn kiwoom_fault_evidence(failure: &Failure, at: Mono) -> Option<Evidence> {
    let witness = kiwoom_witness(failure.api_id());
    match failure.category() {
        KiwoomCategory::UpstreamDown => match failure.http_status() {
            Some(502 | 504) => Some(Evidence::weak_fault(witness, at)),
            Some(503) => Some(Evidence::strong_fault(witness, at)),
            _ if matches!(failure.note(), Note::NotJson { .. }) => Some(Evidence::strong_fault(witness, at)),
            _ => Some(Evidence::weak_fault(witness, at)),
        },
        KiwoomCategory::Transient => Some(Evidence::weak_fault(witness, at)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use broker_core::health::{Admission, EvidenceOutcome, EvidenceStrength, HealthState, NoJitter, QUERY_POLICY, RequestHealth, RetryPermit, ScheduledWindows, WallAnchor};
    use contract::Broker;

    use crate::api_id::ApiId;
    use crate::error::judge;
    use crate::transport::TransportError;

    use super::*;

    const MAINTENANCE_HTML: &str = "<html><body>maintenance</body></html>";

    fn at(secs: u64) -> Mono {
        Mono::from_duration(Duration::from_secs(secs))
    }

    fn strength_of(status: u16, body: &str) -> Option<EvidenceStrength> {
        let failure = judge(ApiId::Ka10004, status, body).unwrap_err();
        kiwoom_fault_evidence(&failure, at(1)).map(|evidence| evidence.strength)
    }

    #[test]
    fn a_gateway_502_or_504_is_weak_even_with_an_html_body_and_503_is_strong() {
        assert_eq!(strength_of(502, MAINTENANCE_HTML), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(504, ""), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(502, "{}"), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(503, "{}"), Some(EvidenceStrength::Strong));
        assert_eq!(strength_of(503, MAINTENANCE_HTML), Some(EvidenceStrength::Strong));
    }

    #[test]
    fn a_maintenance_page_with_http_200_an_empty_body_or_plain_text_is_strong() {
        assert_eq!(strength_of(200, MAINTENANCE_HTML), Some(EvidenceStrength::Strong));
        assert_eq!(strength_of(200, ""), Some(EvidenceStrength::Strong));
        assert_eq!(strength_of(200, "service unavailable"), Some(EvidenceStrength::Strong));
    }

    #[test]
    fn timeouts_truncated_bodies_and_other_5xx_are_weak() {
        let timeout = Failure::transport(ApiId::Ka10004, TransportError::refused());
        assert_eq!(kiwoom_fault_evidence(&timeout, at(1)).map(|evidence| evidence.strength), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(200, "{\"return_code\":0,"), Some(EvidenceStrength::Weak));
        assert_eq!(strength_of(500, "{}"), Some(EvidenceStrength::Weak));
    }

    #[test]
    fn rate_limits_auth_and_schema_failures_are_not_upstream_evidence() {
        assert_eq!(strength_of(429, "{}"), None);
        assert_eq!(strength_of(200, "{\"return_code\":5,\"return_msg\":\"[8005]\"}"), None);
        assert_eq!(strength_of(200, "{\"foo\":1}"), None);
    }

    #[test]
    fn the_witness_is_the_endpoint_and_never_the_canary() {
        let witnesses: Vec<Witness> = [ApiId::Ka10004, ApiId::Ka10081, ApiId::Ka10099, ApiId::Au10001].into_iter().map(|id| kiwoom_witness(id.into())).collect();
        for (index, witness) in witnesses.iter().enumerate() {
            assert_ne!(*witness, Witness::CANARY);
            assert!(!witnesses[..index].contains(witness));
        }
        assert_eq!(kiwoom_witness(ApiId::Ka10004.into()), kiwoom_witness(ApiId::Ka10004.into()));
    }

    #[test]
    fn a_served_answer_carries_the_same_witness_as_its_failures() {
        let served = kiwoom_served(ApiId::Ka10004.into(), at(5));
        assert_eq!((served.witness, served.outcome, served.at), (kiwoom_witness(ApiId::Ka10004.into()), EvidenceOutcome::Served, at(5)));
    }

    fn machine() -> RequestHealth {
        let windows = ScheduledWindows::none(WallAnchor::new(Mono::ZERO, 0));
        let mut query = RequestHealth::new(Broker::Kiwoom, &QUERY_POLICY, windows, at(100));
        query.mark_known(at(100));
        query
    }

    #[test]
    fn one_502_with_an_html_body_closes_nothing_and_lets_the_other_trs_through() {
        let mut query = machine();
        let failure = judge(ApiId::Ka10004, 502, MAINTENANCE_HTML).unwrap_err();
        let verdict = query.observe(kiwoom_fault_evidence(&failure, at(101)).unwrap(), &mut NoJitter);
        assert_eq!(verdict.changed, None);
        assert!(matches!(verdict.retry, RetryPermit::Granted { .. }));
        assert_eq!(query.state().state, HealthState::Ok);
        assert_eq!(query.admit(kiwoom_witness(ApiId::Ka10081.into()), at(102)), Admission::Allow);
    }

    #[test]
    fn a_503_maintenance_answer_is_down_at_once() {
        let mut query = machine();
        let failure = judge(ApiId::Ka10004, 503, MAINTENANCE_HTML).unwrap_err();
        let verdict = query.observe(kiwoom_fault_evidence(&failure, at(101)).unwrap(), &mut NoJitter);
        assert_eq!(verdict.changed.map(|state| state.state), Some(HealthState::Down));
    }

    #[test]
    fn two_502s_from_two_different_trs_are_down_but_two_from_the_same_tr_are_not() {
        let mut same = machine();
        let first = judge(ApiId::Ka10004, 502, "").unwrap_err();
        same.observe(kiwoom_fault_evidence(&first, at(101)).unwrap(), &mut NoJitter);
        let repeat = same.observe(kiwoom_fault_evidence(&first, at(102)).unwrap(), &mut NoJitter);
        assert_eq!(repeat.changed, None);

        let mut different = machine();
        let other = judge(ApiId::Ka10081, 502, "").unwrap_err();
        different.observe(kiwoom_fault_evidence(&first, at(101)).unwrap(), &mut NoJitter);
        let both = different.observe(kiwoom_fault_evidence(&other, at(105)).unwrap(), &mut NoJitter);
        assert_eq!(both.changed.map(|state| state.state), Some(HealthState::Down));
    }
}
