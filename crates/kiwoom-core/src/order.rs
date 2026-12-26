use contract::SymbolCode;
use contract::gateway::{AfterHoursSession, OrderNo, OrderPrice, OrderSide, OrderVenue};
use serde_json::{Value, json};

use crate::api_id::TradingApiId;

pub const TRADE_LIMIT: &str = "0";
pub const TRADE_MARKET: &str = "3";
pub const TRADE_BEST_LIMIT: &str = "6";
pub const TRADE_PRE_MARKET_CLOSE: &str = "61";
pub const TRADE_POST_MARKET_CLOSE: &str = "81";
pub const TRADE_STOP_LIMIT: &str = "28";
pub const CREDIT_DEAL_LOAN: &str = "33";
pub const CREDIT_DEAL_COMBINED: &str = "99";
pub const CREDIT_COMBINED_LOAN_DATE: &str = "99991231";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreditSellDeal<'a> {
    Single { loan_date: &'a str },
    Combined,
}

fn trade_fields(price: OrderPrice) -> (&'static str, String) {
    match price {
        OrderPrice::Limit { price } => (TRADE_LIMIT, price.to_string()),
        OrderPrice::Market => (TRADE_MARKET, String::new()),
        OrderPrice::BestLimit => (TRADE_BEST_LIMIT, String::new()),
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre } => (TRADE_PRE_MARKET_CLOSE, String::new()),
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Post } => (TRADE_POST_MARKET_CLOSE, String::new()),
        OrderPrice::StopLimit { limit, .. } => (TRADE_STOP_LIMIT, limit.to_string()),
    }
}

fn with_trigger(mut body: Value, field: &str, price: OrderPrice) -> Value {
    if let OrderPrice::StopLimit { trigger, .. } = price {
        body[field] = Value::String(trigger.to_string());
    }
    body
}

fn order_venue_code(venue: OrderVenue, price: OrderPrice) -> &'static str {
    match price {
        OrderPrice::AfterHoursClose { .. } | OrderPrice::StopLimit { .. } => broker_core::account::venue_code(OrderVenue::Krx),
        _ => broker_core::account::venue_code(venue),
    }
}

pub fn place_request(symbol: &SymbolCode, side: OrderSide, venue: OrderVenue, price: OrderPrice, quantity: u32) -> (TradingApiId, Value) {
    let (trade_type, unit_price) = trade_fields(price);
    let api = if side == OrderSide::Buy { TradingApiId::Kt10000 } else { TradingApiId::Kt10001 };
    (api, with_trigger(json!({ "dmst_stex_tp": order_venue_code(venue, price), "stk_cd": symbol.as_str(), "ord_qty": quantity.to_string(), "ord_uv": unit_price, "trde_tp": trade_type }), "cond_uv", price))
}

pub fn credit_buy_request(symbol: &SymbolCode, venue: OrderVenue, price: OrderPrice, quantity: u32) -> (TradingApiId, Value) {
    let (trade_type, unit_price) = trade_fields(price);
    (TradingApiId::Kt10006, with_trigger(json!({ "dmst_stex_tp": order_venue_code(venue, price), "stk_cd": symbol.as_str(), "ord_qty": quantity.to_string(), "ord_uv": unit_price, "trde_tp": trade_type }), "cond_uv", price))
}

pub fn credit_sell_request(symbol: &SymbolCode, venue: OrderVenue, price: OrderPrice, quantity: u32, deal: CreditSellDeal<'_>) -> (TradingApiId, Value) {
    let (trade_type, unit_price) = trade_fields(price);
    let (deal_type, loan_date) = match deal {
        CreditSellDeal::Single { loan_date } => (CREDIT_DEAL_LOAN, loan_date),
        CreditSellDeal::Combined => (CREDIT_DEAL_COMBINED, CREDIT_COMBINED_LOAN_DATE),
    };
    let body = json!({
        "dmst_stex_tp": order_venue_code(venue, price),
        "stk_cd": symbol.as_str(),
        "ord_qty": quantity.to_string(),
        "ord_uv": unit_price,
        "trde_tp": trade_type,
        "crd_deal_tp": deal_type,
        "crd_loan_dt": loan_date,
    });
    (TradingApiId::Kt10007, with_trigger(body, "cond_uv", price))
}

pub fn amend_request(route: &str, original: &OrderNo, symbol: &SymbolCode, quantity: u32, price: OrderPrice, credit: bool) -> Option<(TradingApiId, Value)> {
    let api = if credit { TradingApiId::Kt10008 } else { TradingApiId::Kt10002 };
    let body = json!({ "dmst_stex_tp": route, "orig_ord_no": original.as_str(), "stk_cd": symbol.as_str(), "mdfy_qty": quantity.to_string(), "mdfy_uv": price.limit_price()?.to_string() });
    Some((api, with_trigger(body, "mdfy_cond_uv", price)))
}

pub fn cancel_request(route: &str, original: &OrderNo, symbol: &SymbolCode, quantity: u32, credit: bool) -> (TradingApiId, Value) {
    let api = if credit { TradingApiId::Kt10009 } else { TradingApiId::Kt10003 };
    (api, json!({ "dmst_stex_tp": route, "orig_ord_no": original.as_str(), "stk_cd": symbol.as_str(), "cncl_qty": quantity.to_string() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_limit_buy_uses_the_buy_tr_and_a_market_sell_leaves_the_unit_price_empty() {
        let code = SymbolCode::parse("005930").unwrap();
        let (api, body) = place_request(&code, OrderSide::Buy, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 3);
        assert_eq!(api, TradingApiId::Kt10000);
        assert_eq!(body, json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "70000", "trde_tp": "0"}));
        let (api, body) = place_request(&code, OrderSide::Sell, OrderVenue::Sor, OrderPrice::Market, 1);
        assert_eq!(api, TradingApiId::Kt10001);
        assert_eq!(body, json!({"dmst_stex_tp": "SOR", "stk_cd": "005930", "ord_qty": "1", "ord_uv": "", "trde_tp": "3"}));
        assert_eq!(place_request(&code, OrderSide::Buy, OrderVenue::Nxt, OrderPrice::BestLimit, 1).1["trde_tp"], "6");
    }

    #[test]
    fn an_amend_names_the_route_the_original_order_sits_on_and_a_cancel_carries_the_quantity_to_cancel() {
        let code = SymbolCode::parse("005930").unwrap();
        let original = OrderNo::parse("0000123").unwrap();
        let (api, body) = amend_request("KRX", &original, &code, 4, OrderPrice::Limit { price: 70_500 }, false).unwrap();
        assert_eq!(api, TradingApiId::Kt10002);
        assert_eq!(body, json!({"dmst_stex_tp": "KRX", "orig_ord_no": "0000123", "stk_cd": "005930", "mdfy_qty": "4", "mdfy_uv": "70500"}));
        let (api, body) = cancel_request("SOR", &original, &code, 2, false);
        assert_eq!(api, TradingApiId::Kt10003);
        assert_eq!(body, json!({"dmst_stex_tp": "SOR", "orig_ord_no": "0000123", "stk_cd": "005930", "cncl_qty": "2"}));
        let (api, _) = amend_request("KRX", &original, &code, 4, OrderPrice::Limit { price: 70_500 }, true).unwrap();
        assert_eq!(api, TradingApiId::Kt10008);
        let (api, _) = cancel_request("SOR", &original, &code, 2, true);
        assert_eq!(api, TradingApiId::Kt10009);
    }

    #[test]
    fn credit_buy_and_sell_requests_pick_credit_trs_and_loan_deal_fields() {
        let code = SymbolCode::parse("005930").unwrap();
        let (api, body) = credit_buy_request(&code, OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, 3);
        assert_eq!(api, TradingApiId::Kt10006);
        assert_eq!(body, json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "70000", "trde_tp": "0"}));

        let (api, single) = credit_sell_request(&code, OrderVenue::Nxt, OrderPrice::Limit { price: 71_000 }, 2, CreditSellDeal::Single { loan_date: "20261210" });
        assert_eq!(api, TradingApiId::Kt10007);
        assert_eq!(single, json!({"dmst_stex_tp": "NXT", "stk_cd": "005930", "ord_qty": "2", "ord_uv": "71000", "trde_tp": "0", "crd_deal_tp": "33", "crd_loan_dt": "20261210"}));

        let (api, combined) = credit_sell_request(&code, OrderVenue::Sor, OrderPrice::Market, 5, CreditSellDeal::Combined);
        assert_eq!(api, TradingApiId::Kt10007);
        assert_eq!(combined, json!({"dmst_stex_tp": "SOR", "stk_cd": "005930", "ord_qty": "5", "ord_uv": "", "trde_tp": "3", "crd_deal_tp": "99", "crd_loan_dt": "99991231"}));
    }

    #[test]
    fn a_stop_limit_place_carries_the_trigger_and_limit_on_krx_whatever_the_venue() {
        let code = SymbolCode::parse("005930").unwrap();
        let price = OrderPrice::StopLimit { trigger: 197_000, limit: 198_000 };
        let cash = json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "198000", "trde_tp": "28", "cond_uv": "197000"});
        let mut credit_sell = cash.clone();
        credit_sell["crd_deal_tp"] = json!("33");
        credit_sell["crd_loan_dt"] = json!("20261210");
        for venue in [OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor] {
            assert_eq!(place_request(&code, OrderSide::Buy, venue, price, 3), (TradingApiId::Kt10000, cash.clone()));
            assert_eq!(place_request(&code, OrderSide::Sell, venue, price, 3), (TradingApiId::Kt10001, cash.clone()));
            assert_eq!(credit_buy_request(&code, venue, price, 3), (TradingApiId::Kt10006, cash.clone()));
            assert_eq!(credit_sell_request(&code, venue, price, 3, CreditSellDeal::Single { loan_date: "20261210" }), (TradingApiId::Kt10007, credit_sell.clone()));
        }
    }

    #[test]
    fn a_stop_limit_amend_carries_the_new_trigger_and_limit_and_a_market_amend_has_no_request() {
        let code = SymbolCode::parse("005930").unwrap();
        let original = OrderNo::parse("0000123").unwrap();
        let price = OrderPrice::StopLimit { trigger: 176_000, limit: 175_000 };
        let expected = json!({"dmst_stex_tp": "KRX", "orig_ord_no": "0000123", "stk_cd": "005930", "mdfy_qty": "4", "mdfy_uv": "175000", "mdfy_cond_uv": "176000"});
        assert_eq!(amend_request("KRX", &original, &code, 4, price, false), Some((TradingApiId::Kt10002, expected.clone())));
        assert_eq!(amend_request("KRX", &original, &code, 4, price, true), Some((TradingApiId::Kt10008, expected)));
        assert_eq!(amend_request("KRX", &original, &code, 4, OrderPrice::Market, false), None);
    }

    #[test]
    fn an_after_hours_close_order_sends_the_session_trade_type_an_empty_unit_price_and_krx_whatever_the_venue() {
        let code = SymbolCode::parse("005930").unwrap();
        for venue in [OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor] {
            for (session, trade_type) in [(AfterHoursSession::Pre, "61"), (AfterHoursSession::Post, "81")] {
                let price = OrderPrice::AfterHoursClose { session };
                let expected = json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "", "trde_tp": trade_type});
                let (api, body) = place_request(&code, OrderSide::Buy, venue, price, 3);
                assert_eq!((api, body), (TradingApiId::Kt10000, expected.clone()));
                let (api, body) = place_request(&code, OrderSide::Sell, venue, price, 3);
                assert_eq!((api, body), (TradingApiId::Kt10001, expected.clone()));
                let (api, body) = credit_buy_request(&code, venue, price, 3);
                assert_eq!((api, body), (TradingApiId::Kt10006, expected));
                let (api, body) = credit_sell_request(&code, venue, price, 3, CreditSellDeal::Combined);
                let mut credit = json!({"dmst_stex_tp": "KRX", "stk_cd": "005930", "ord_qty": "3", "ord_uv": "", "trde_tp": trade_type});
                credit["crd_deal_tp"] = json!("99");
                credit["crd_loan_dt"] = json!("99991231");
                assert_eq!((api, body), (TradingApiId::Kt10007, credit));
            }
        }
    }
}
