use broker_core::account::{OrderOrigin, venue_code};
use contract::SymbolCode;
use contract::gateway::{OrderPrice, OrderSide, OrderVenue};
use serde_json::{Value, json};

use crate::account::KisAccountParts;
use crate::api_id::KisTradingApiId;
use crate::wire::{KIS_BEST_LIMIT, KIS_CANCEL, KIS_LIMIT, KIS_MARKET, KIS_REVISE};

pub const ORDINARY_SELL: &str = "01";
pub const KIS_CREDIT_BUY_TYPE: &str = "21";
pub const KIS_CREDIT_SELL_TYPE: &str = "25";

fn kis_price_fields(price: OrderPrice) -> Option<(&'static str, String)> {
    match price {
        OrderPrice::Limit { price } => Some((KIS_LIMIT, price.to_string())),
        OrderPrice::Market => Some((KIS_MARKET, "0".to_owned())),
        OrderPrice::BestLimit => Some((KIS_BEST_LIMIT, "0".to_owned())),
        OrderPrice::AfterHoursClose { .. } | OrderPrice::StopLimit { .. } => None,
    }
}

pub fn place_request(account: &KisAccountParts, symbol: &SymbolCode, side: OrderSide, venue: OrderVenue, price: OrderPrice, quantity: u32) -> Option<(KisTradingApiId, Value)> {
    let (division, unit_price) = kis_price_fields(price)?;
    let api = if side == OrderSide::Buy { KisTradingApiId::CashBuy } else { KisTradingApiId::CashSell };
    Some((
        api,
        json!({
            "CANO": account.cano,
            "ACNT_PRDT_CD": account.product,
            "PDNO": symbol.as_str(),
            "ORD_DVSN": division,
            "ORD_QTY": quantity.to_string(),
            "ORD_UNPR": unit_price,
            "EXCG_ID_DVSN_CD": venue_code(venue),
            "SLL_TYPE": if side == OrderSide::Sell { ORDINARY_SELL } else { "" },
            "CNDT_PRIC": "",
        }),
    ))
}

pub fn credit_buy_request(account: &KisAccountParts, symbol: &SymbolCode, venue: OrderVenue, price: OrderPrice, quantity: u32, loan_date_yyyymmdd: &str) -> Option<(KisTradingApiId, Value)> {
    let (division, unit_price) = kis_price_fields(price)?;
    Some((
        KisTradingApiId::CreditBuy,
        json!({
            "CANO": account.cano,
            "ACNT_PRDT_CD": account.product,
            "PDNO": symbol.as_str(),
            "CRDT_TYPE": KIS_CREDIT_BUY_TYPE,
            "LOAN_DT": loan_date_yyyymmdd,
            "ORD_DVSN": division,
            "ORD_QTY": quantity.to_string(),
            "ORD_UNPR": unit_price,
            "EXCG_ID_DVSN_CD": venue_code(venue),
            "SLL_TYPE": "",
            "CNDT_PRIC": "",
        }),
    ))
}

pub fn credit_sell_request(account: &KisAccountParts, symbol: &SymbolCode, venue: OrderVenue, price: OrderPrice, quantity: u32, loan_date_yyyymmdd: &str) -> Option<(KisTradingApiId, Value)> {
    let (division, unit_price) = kis_price_fields(price)?;
    Some((
        KisTradingApiId::CreditSell,
        json!({
            "CANO": account.cano,
            "ACNT_PRDT_CD": account.product,
            "PDNO": symbol.as_str(),
            "CRDT_TYPE": KIS_CREDIT_SELL_TYPE,
            "LOAN_DT": loan_date_yyyymmdd,
            "ORD_DVSN": division,
            "ORD_QTY": quantity.to_string(),
            "ORD_UNPR": unit_price,
            "EXCG_ID_DVSN_CD": venue_code(venue),
            "SLL_TYPE": ORDINARY_SELL,
            "CNDT_PRIC": "",
        }),
    ))
}

fn revise_cancel_request(account: &KisAccountParts, origin: &OrderOrigin, kind: &str, quantity: u32, price: u32) -> Option<(KisTradingApiId, Value)> {
    let branch = origin.branch.as_deref().map(str::trim).filter(|branch| !branch.is_empty())?;
    let whole = if quantity >= origin.remaining { "Y" } else { "N" };
    Some((
        KisTradingApiId::ReviseCancel,
        json!({
            "CANO": account.cano,
            "ACNT_PRDT_CD": account.product,
            "KRX_FWDG_ORD_ORGNO": branch,
            "ORGN_ODNO": origin.order_no.as_str(),
            "ORD_DVSN": KIS_LIMIT,
            "RVSE_CNCL_DVSN_CD": kind,
            "ORD_QTY": quantity.to_string(),
            "ORD_UNPR": price.to_string(),
            "QTY_ALL_ORD_YN": whole,
            "EXCG_ID_DVSN_CD": origin.route,
        }),
    ))
}

pub fn amend_request(account: &KisAccountParts, origin: &OrderOrigin, quantity: u32, price: u32) -> Option<(KisTradingApiId, Value)> {
    revise_cancel_request(account, origin, KIS_REVISE, quantity, price)
}

pub fn cancel_request(account: &KisAccountParts, origin: &OrderOrigin, quantity: u32) -> Option<(KisTradingApiId, Value)> {
    revise_cancel_request(account, origin, KIS_CANCEL, quantity, 0)
}

#[cfg(test)]
mod tests {
    use contract::gateway::{AfterHoursSession, OrderNo};

    use super::*;

    fn account() -> KisAccountParts {
        KisAccountParts { cano: "50012356".to_owned(), product: "01".to_owned() }
    }

    fn origin(remaining: u32, branch: Option<&str>) -> OrderOrigin {
        OrderOrigin {
            order_no: OrderNo::parse("0000123").unwrap(),
            symbol: SymbolCode::parse("005930").unwrap(),
            remaining,
            route: "NXT",
            branch: branch.map(str::to_owned),
            credit: false,
        }
    }

    #[test]
    fn place_requests_select_buy_or_sell_tr_and_encode_price_kind_and_sell_type() {
        let code = SymbolCode::parse("005930").unwrap();
        let (api, body) = place_request(&account(), &code, OrderSide::Buy, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 3).unwrap();
        assert_eq!(api, KisTradingApiId::CashBuy);
        assert_eq!(body, json!({"CANO": "50012356", "ACNT_PRDT_CD": "01", "PDNO": "005930", "ORD_DVSN": "00", "ORD_QTY": "3", "ORD_UNPR": "70000", "EXCG_ID_DVSN_CD": "KRX", "SLL_TYPE": "", "CNDT_PRIC": ""}));
        let (api, body) = place_request(&account(), &code, OrderSide::Sell, OrderVenue::Sor, OrderPrice::Market, 2).unwrap();
        assert_eq!(api, KisTradingApiId::CashSell);
        assert_eq!((body["ORD_DVSN"].as_str(), body["ORD_UNPR"].as_str(), body["SLL_TYPE"].as_str(), body["EXCG_ID_DVSN_CD"].as_str()), (Some("01"), Some("0"), Some("01"), Some("SOR")));
        assert_eq!(place_request(&account(), &code, OrderSide::Buy, OrderVenue::Nxt, OrderPrice::BestLimit, 1).unwrap().1["ORD_DVSN"], "03");
    }

    #[test]
    fn an_after_hours_close_order_has_no_kis_request() {
        let code = SymbolCode::parse("005930").unwrap();
        for session in [AfterHoursSession::Pre, AfterHoursSession::Post] {
            let price = OrderPrice::AfterHoursClose { session };
            assert!(place_request(&account(), &code, OrderSide::Buy, OrderVenue::Krx, price, 1).is_none());
            assert!(credit_buy_request(&account(), &code, OrderVenue::Krx, price, 1, "20261215").is_none());
            assert!(credit_sell_request(&account(), &code, OrderVenue::Krx, price, 1, "20261210").is_none());
        }
    }

    #[test]
    fn amend_and_cancel_require_branch_and_mark_whole_remainder_when_covering_remaining() {
        assert!(amend_request(&account(), &origin(5, None), 3, 70_500).is_none());
        assert!(cancel_request(&account(), &origin(5, Some("  ")), 5).is_none());
        let (api, partial) = amend_request(&account(), &origin(5, Some("91252")), 3, 70_500).unwrap();
        assert_eq!(api, KisTradingApiId::ReviseCancel);
        assert_eq!(partial, json!({"CANO": "50012356", "ACNT_PRDT_CD": "01", "KRX_FWDG_ORD_ORGNO": "91252", "ORGN_ODNO": "0000123", "ORD_DVSN": "00", "RVSE_CNCL_DVSN_CD": "01", "ORD_QTY": "3", "ORD_UNPR": "70500", "QTY_ALL_ORD_YN": "N", "EXCG_ID_DVSN_CD": "NXT"}));
        let (api, full_cancel) = cancel_request(&account(), &origin(5, Some("91252")), 5).unwrap();
        assert_eq!(api, KisTradingApiId::ReviseCancel);
        assert_eq!((full_cancel["RVSE_CNCL_DVSN_CD"].as_str(), full_cancel["ORD_UNPR"].as_str(), full_cancel["QTY_ALL_ORD_YN"].as_str()), (Some("02"), Some("0"), Some("Y")));
    }

    #[test]
    fn credit_buy_and_sell_requests_use_credit_trs_and_loan_fields() {
        let code = SymbolCode::parse("005930").unwrap();
        let (api, buy) = credit_buy_request(&account(), &code, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 3, "20261215").unwrap();
        assert_eq!(api, KisTradingApiId::CreditBuy);
        assert_eq!(buy, json!({"CANO": "50012356", "ACNT_PRDT_CD": "01", "PDNO": "005930", "CRDT_TYPE": "21", "LOAN_DT": "20261215", "ORD_DVSN": "00", "ORD_QTY": "3", "ORD_UNPR": "70000", "EXCG_ID_DVSN_CD": "KRX", "SLL_TYPE": "", "CNDT_PRIC": ""}));

        let (api, sell) = credit_sell_request(&account(), &code, OrderVenue::Sor, OrderPrice::Market, 2, "20261210").unwrap();
        assert_eq!(api, KisTradingApiId::CreditSell);
        assert_eq!(sell, json!({"CANO": "50012356", "ACNT_PRDT_CD": "01", "PDNO": "005930", "CRDT_TYPE": "25", "LOAN_DT": "20261210", "ORD_DVSN": "01", "ORD_QTY": "2", "ORD_UNPR": "0", "EXCG_ID_DVSN_CD": "SOR", "SLL_TYPE": "01", "CNDT_PRIC": ""}));
    }
}
