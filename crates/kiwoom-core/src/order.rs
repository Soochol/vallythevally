use contract::SymbolCode;
use contract::gateway::{OrderNo, OrderPrice, OrderSide, OrderVenue};
use serde_json::{Value, json};

use crate::api_id::TradingApiId;

pub const TRADE_LIMIT: &str = "0";
pub const TRADE_MARKET: &str = "3";
pub const TRADE_BEST_LIMIT: &str = "6";

pub fn place_request(symbol: &SymbolCode, side: OrderSide, venue: OrderVenue, price: OrderPrice, quantity: u32) -> (TradingApiId, Value) {
    let (trade_type, unit_price) = match price {
        OrderPrice::Limit { price } => (TRADE_LIMIT, price.to_string()),
        OrderPrice::Market => (TRADE_MARKET, String::new()),
        OrderPrice::BestLimit => (TRADE_BEST_LIMIT, String::new()),
    };
    let api = if side == OrderSide::Buy { TradingApiId::Kt10000 } else { TradingApiId::Kt10001 };
    (api, json!({ "dmst_stex_tp": broker_core::account::venue_code(venue), "stk_cd": symbol.as_str(), "ord_qty": quantity.to_string(), "ord_uv": unit_price, "trde_tp": trade_type }))
}

pub fn amend_request(route: &str, original: &OrderNo, symbol: &SymbolCode, quantity: u32, price: u32) -> (TradingApiId, Value) {
    (TradingApiId::Kt10002, json!({ "dmst_stex_tp": route, "orig_ord_no": original.as_str(), "stk_cd": symbol.as_str(), "mdfy_qty": quantity.to_string(), "mdfy_uv": price.to_string() }))
}

pub fn cancel_request(route: &str, original: &OrderNo, symbol: &SymbolCode, quantity: u32) -> (TradingApiId, Value) {
    (TradingApiId::Kt10003, json!({ "dmst_stex_tp": route, "orig_ord_no": original.as_str(), "stk_cd": symbol.as_str(), "cncl_qty": quantity.to_string() }))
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
        let (api, body) = amend_request("KRX", &original, &code, 4, 70_500);
        assert_eq!(api, TradingApiId::Kt10002);
        assert_eq!(body, json!({"dmst_stex_tp": "KRX", "orig_ord_no": "0000123", "stk_cd": "005930", "mdfy_qty": "4", "mdfy_uv": "70500"}));
        let (api, body) = cancel_request("SOR", &original, &code, 2);
        assert_eq!(api, TradingApiId::Kt10003);
        assert_eq!(body, json!({"dmst_stex_tp": "SOR", "orig_ord_no": "0000123", "stk_cd": "005930", "cncl_qty": "2"}));
    }
}
