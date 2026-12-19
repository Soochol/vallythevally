use contract::SymbolCode;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, BrokerRefusal, GatewayErrorCode, OrderPrice, OrderSide, OrderVenue};
use contract::Broker;
use kis_core::account::{KisOpenOrdersPage, kis_account_parts, kis_order_origins};
use kis_core::api_id::KisTradingApiId;
use kis_core::auth::{approval_request_body, parse_approval_response, parse_token_response, rest_headers, token_request_body};
use kis_core::classify::{kis_code, kis_refusal};
use kis_core::error::{Category, judge_issue};
use kis_core::order::{amend_request, cancel_request, credit_buy_request, credit_sell_request, place_request};
use kis_core::query::{KisCursor, balance_query, buying_power_query, credit_buying_power_query, fills_query, has_more_pages, open_orders_query, page_cursor, path_with_query};
use kis_core::wire::{KIS_FILL_NOTICE_TR, KIS_TOKEN_PATH, kis_account_matches};
use kis_core::ws::{KisWsFrame, NoticeCipher, fill_notice_subscribe_message, parse_ws_frame};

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
    assert_eq!(kis_code(down.category()), GatewayErrorCode::BrokerUnavailable);
    let crowded = judge_issue(500, r#"{"error_code":"EGW00133"}"#).unwrap();
    assert_eq!((crowded.category(), kis_refusal(&crowded)), (Category::IssueLimited, None));
    assert_eq!(KIS_TOKEN_PATH, "/oauth2/tokenP");
    assert_eq!(KIS_FILL_NOTICE_TR, "H0STCNI0");
}

#[test]
fn auth_order_query_and_notice_helpers_compose_into_wire_shapes() {
    let parts = kis_account_parts(&BrokerAccountNo::parse("5001235601").unwrap()).unwrap();
    assert!(token_request_body("K", "S").contains("\"appsecret\":\"S\""));
    assert!(approval_request_body("K", "S").contains("\"secretkey\":\"S\""));
    let issued = parse_token_response(r#"{"access_token":"TOK","expires_in":3600}"#, 10_000).unwrap();
    assert_eq!(issued.expires_ms, 3_610_000);
    let approval = parse_approval_response(r#"{"approval_key":"APPR"}"#).unwrap();
    let headers = rest_headers("K", "S", issued.token().expose(), KisTradingApiId::Balance.tr_id(), false);
    assert!(headers.contains(&("tr_id", "TTTC8434R".into())));

    let symbol = SymbolCode::parse("005930").unwrap();
    let (api, body) = place_request(&parts, &symbol, OrderSide::Buy, OrderVenue::Sor, OrderPrice::Limit { price: 70_000 }, 2).unwrap();
    assert_eq!((api, body["PDNO"].as_str(), body["ORD_QTY"].as_str()), (KisTradingApiId::CashBuy, Some("005930"), Some("2")));
    let (cb_api, cb_body) = credit_buy_request(&parts, &symbol, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 2, "20261215").unwrap();
    assert_eq!((cb_api, cb_body["CRDT_TYPE"].as_str()), (KisTradingApiId::CreditBuy, Some("21")));
    let (cs_api, cs_body) = credit_sell_request(&parts, &symbol, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 2, "20261210").unwrap();
    assert_eq!((cs_api, cs_body["CRDT_TYPE"].as_str()), (KisTradingApiId::CreditSell, Some("25")));

    let open_page: KisOpenOrdersPage = serde_json::from_str(r#"{"output":[{"odno":"0000101","pdno":"005930","psbl_qty":"4","ord_gno_brno":"91252","excg_id_dvsn_cd":"KRX"}],"ctx_area_fk100":"FK","ctx_area_nk100":"NK"}"#).unwrap();
    let origin = kis_order_origins(&[open_page]).unwrap().pop().unwrap();
    let (rev_api, rev_body) = amend_request(&parts, &origin, 4, 71_000).unwrap();
    assert_eq!((rev_api, rev_body["QTY_ALL_ORD_YN"].as_str()), (KisTradingApiId::ReviseCancel, Some("Y")));
    let (cxl_api, cxl_body) = cancel_request(&parts, &origin, 2).unwrap();
    assert_eq!((cxl_api, cxl_body["QTY_ALL_ORD_YN"].as_str()), (KisTradingApiId::ReviseCancel, Some("N")));

    let cursor = page_cursor(r#"{"ctx_area_fk100":"FK","ctx_area_nk100":"NK"}"#).unwrap();
    assert_eq!(cursor, KisCursor { fk100: "FK".into(), nk100: "NK".into() });
    assert!(has_more_pages(Some("M")));
    assert!(path_with_query(KisTradingApiId::Balance.path(), &balance_query(&parts, &cursor)).contains("CTX_AREA_FK100=FK"));
    assert!(path_with_query(KisTradingApiId::Revisable.path(), &open_orders_query(&parts, &cursor)).contains("INQR_DVSN_1=0"));
    assert!(path_with_query(KisTradingApiId::DailyFills.path(), &fills_query(&parts, "20261207", "20261207", &cursor)).contains("INQR_STRT_DT=20261207"));
    assert!(path_with_query(KisTradingApiId::Buyable.path(), &buying_power_query(&parts, &symbol, 70_000)).contains("ORD_UNPR=70000"));
    assert!(path_with_query(KisTradingApiId::CreditBuyable.path(), &credit_buying_power_query(&parts, &symbol, 70_000)).contains("CRDT_TYPE=21"));

    let sub = fill_notice_subscribe_message(approval.expose(), "user1");
    assert!(sub.expose().contains("H0STCNI0"));
    let cipher = NoticeCipher::new("FAKE-NOTICE-KEY-0123456789abcdef".into(), "FAKE-NOTICE-IV-0".into()).unwrap();
    assert_eq!(parse_ws_frame(r#"{"header":{"tr_id":"PINGPONG"}}"#, Some(&cipher)), KisWsFrame::Ping);
}
