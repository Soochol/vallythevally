use contract::gateway::{BrokerRefusal, GatewayErrorCode};
use kiwoom_core::api_id::{ApiId, Endpoint, TradingApiId};
use kiwoom_core::classify::{is_maintenance_reply, kiwoom_code, kiwoom_refusal};
use kiwoom_core::error::{Category, judge};
use kiwoom_core::wire::{AccountKind, WsControl, account_reg_message, issue_request_body, issue_request_credentials, parse_kst_datetime, signed};

#[test]
fn every_trading_tr_has_a_lowercase_id_and_an_order_or_account_path() {
    for id in [TradingApiId::Ka00001, TradingApiId::Kt00001, TradingApiId::Kt00018, TradingApiId::Ka10075, TradingApiId::Kt00011, TradingApiId::Kt00012, TradingApiId::Kt00007, TradingApiId::Kt00009, TradingApiId::Ka10073] {
        assert_eq!(id.path(), "/api/dostk/acnt");
        assert!(!id.is_order_write());
    }
    assert_eq!(TradingApiId::Kt20017.path(), "/api/dostk/stkinfo");
    assert!(!TradingApiId::Kt20017.is_order_write());
    for id in [TradingApiId::Kt10000, TradingApiId::Kt10001, TradingApiId::Kt10002, TradingApiId::Kt10003] {
        assert_eq!(id.path(), "/api/dostk/ordr");
        assert!(id.is_order_write());
    }
    for id in [TradingApiId::Kt10006, TradingApiId::Kt10007, TradingApiId::Kt10008, TradingApiId::Kt10009] {
        assert_eq!(id.path(), "/api/dostk/crdordr");
        assert!(id.is_order_write());
    }
    assert_eq!(TradingApiId::ORDER_WRITES.len(), 8);
    assert_eq!(Endpoint::from(TradingApiId::Kt10000).as_str(), "kt10000");
    assert_eq!(Endpoint::ISSUE, ApiId::Au10001);
    assert_eq!(Endpoint::from(TradingApiId::Kt10000).market(), None);
}

#[test]
fn a_judged_failure_maps_to_the_gateway_code_and_refusal() {
    let blocked = judge(Endpoint::ISSUE, 200, r#"{"return_code":3,"return_msg":"[8050:지정단말기 사용으로 인한 접근 거부]"}"#).unwrap_err();
    assert_eq!(blocked.category(), Category::AuthBlocked);
    assert_eq!(kiwoom_code(blocked.category()), GatewayErrorCode::AuthBlocked);
    assert_eq!(kiwoom_refusal(&blocked), Some(BrokerRefusal::IpNotRegistered));
    assert_eq!(kiwoom_code(Category::RateLimit), GatewayErrorCode::RateLimited);
    assert_eq!(kiwoom_code(Category::SymbolMismatch), GatewayErrorCode::Unknown);
    assert!(!is_maintenance_reply(&blocked, 200, "{}"));
}

#[test]
fn control_and_account_frames_keep_their_wire_names() {
    assert_eq!([WsControl::Login, WsControl::Reg, WsControl::Remove].map(WsControl::trnm), ["LOGIN", "REG", "REMOVE"]);
    assert_eq!(AccountKind::ALL.map(AccountKind::as_wire), ["00", "04"]);
    let message: serde_json::Value = serde_json::from_str(&account_reg_message()).unwrap();
    assert_eq!(message["trnm"], "REG");
    assert_eq!(message["data"][0]["type"], serde_json::json!(["00", "04"]));
    assert!(parse_kst_datetime("20261205093000").is_some());
    assert!(parse_kst_datetime("2026120509300").is_none());
}

#[test]
fn the_issue_request_body_is_written_and_read_by_one_codec() {
    let body = issue_request_body("APP-KEY", "APP-SECRET");
    let value: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value, serde_json::json!({ "grant_type": "client_credentials", "appkey": "APP-KEY", "secretkey": "APP-SECRET" }));
    assert_eq!(issue_request_credentials(&body), Some(("APP-KEY".to_owned(), "APP-SECRET".to_owned())));
    assert_eq!(issue_request_credentials("{}"), None);
}

#[test]
fn a_doubled_sign_reads_as_its_first_direction() {
    assert_eq!(signed("--123"), Ok(-123));
    assert_eq!(signed("+-123"), Ok(123));
    assert_eq!(signed("-0"), Ok(0));
    assert_eq!(signed(" +45 "), Ok(45));
    assert!(signed("").is_err());
    assert!(signed("1.5").is_err());
}
