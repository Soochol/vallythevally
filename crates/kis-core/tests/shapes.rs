use contract::gateway::{BrokerAccountNo, BrokerAccountRef, BrokerRefusal, GatewayErrorCode};
use contract::Broker;
use kis_core::account::kis_account_parts;
use kis_core::classify::{kis_code, kis_refusal};
use kis_core::error::{Category, judge_issue};
use kis_core::wire::{KIS_FILL_NOTICE_TR, KIS_TOKEN_PATH, kis_account_matches};

fn target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

#[test]
fn the_account_is_split_into_cano_and_product_and_a_short_form_notice_matches() {
    let parts = kis_account_parts(&BrokerAccountNo::parse("1234567801").unwrap()).unwrap();
    assert_eq!((parts.cano.as_str(), parts.product.as_str()), ("12345678", "01"));
    assert!(kis_account_matches("12345678", &target("1234567801")));
    assert!(kis_account_matches("1234567801", &target("1234567801")));
    assert!(!kis_account_matches("87654321", &target("1234567801")));
    assert!(!kis_account_matches("", &target("1234567801")));
}

#[test]
fn a_judged_issue_failure_maps_to_the_gateway_code_and_refusal() {
    assert_eq!(kis_code(Category::RateLimited), GatewayErrorCode::RateLimited);
    assert_eq!(kis_code(Category::IssueLimited), GatewayErrorCode::RateLimited);
    assert_eq!(kis_code(Category::InUseElsewhere), GatewayErrorCode::KeyInUse);
    assert_eq!(kis_code(Category::SeatsExceeded), GatewayErrorCode::Unknown);
    let down = judge_issue(503, "").unwrap();
    assert_eq!(kis_refusal(&down), Some(BrokerRefusal::BrokerDown));
    assert_eq!(KIS_TOKEN_PATH, "/oauth2/tokenP");
    assert_eq!(KIS_FILL_NOTICE_TR, "H0STCNI0");
}
