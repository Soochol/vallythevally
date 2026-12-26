use base64::Engine;
use contract::SymbolCode;
use contract::gateway::{IdempotencyKey, OrderNo, OrderPrice, OrderSide};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{TossError, TossErrorCategory, classify_http_error};
use crate::wire::TOSS_CLIENT_ORDER_ID_MAX_LEN;

pub fn client_order_id_for(key: &IdempotencyKey) -> String {
    let text = key.as_str();
    if text.len() <= TOSS_CLIENT_ORDER_ID_MAX_LEN {
        return text.to_owned();
    }
    let digest = Sha256::digest(text.as_bytes());
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
    encoded[..TOSS_CLIENT_ORDER_ID_MAX_LEN].to_owned()
}

#[derive(Serialize)]
struct PlaceRequest<'a> {
    #[serde(rename = "clientOrderId")]
    client_order_id: &'a str,
    symbol: &'a str,
    side: &'static str,
    #[serde(rename = "orderType")]
    order_type: &'static str,
    #[serde(rename = "timeInForce")]
    time_in_force: &'static str,
    quantity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    price: Option<String>,
    #[serde(rename = "confirmHighValueOrder")]
    confirm_high_value_order: bool,
}

pub fn place_request_body(symbol: &SymbolCode, side: OrderSide, price: OrderPrice, quantity: u32, client_order_id: &str, confirm_high_value: bool) -> Option<String> {
    let (order_type, price_str) = match price {
        OrderPrice::Limit { price } => ("LIMIT", Some(price.to_string())),
        OrderPrice::Market => ("MARKET", None),
        OrderPrice::BestLimit | OrderPrice::AfterHoursClose { .. } | OrderPrice::StopLimit { .. } => return None,
    };
    let side_str = match side {
        OrderSide::Buy => "BUY",
        OrderSide::Sell => "SELL",
    };
    let request = PlaceRequest {
        client_order_id,
        symbol: symbol.as_str(),
        side: side_str,
        order_type,
        time_in_force: "DAY",
        quantity: quantity.to_string(),
        price: price_str,
        confirm_high_value_order: confirm_high_value,
    };
    Some(serde_json::to_string(&request).expect("주문 요청은 JSON으로 직렬화된다"))
}

#[derive(Serialize)]
struct ModifyRequest {
    #[serde(rename = "orderType")]
    order_type: &'static str,
    quantity: String,
    price: String,
    #[serde(rename = "confirmHighValueOrder")]
    confirm_high_value_order: bool,
}

pub fn modify_request_body(price: OrderPrice, quantity: u32, confirm_high_value: bool) -> Option<String> {
    let OrderPrice::Limit { price } = price else { return None };
    let request = ModifyRequest {
        order_type: "LIMIT",
        quantity: quantity.to_string(),
        price: price.to_string(),
        confirm_high_value_order: confirm_high_value,
    };
    Some(serde_json::to_string(&request).expect("정정 요청은 JSON으로 직렬화된다"))
}

pub fn cancel_request_body() -> &'static str {
    "{}"
}

#[derive(Deserialize)]
struct OrderAckEnvelope {
    result: OrderAckResult,
}

#[derive(Deserialize)]
struct OrderAckResult {
    #[serde(rename = "orderId")]
    order_id: String,
}

pub fn parse_order_ack(body: &str) -> Result<OrderNo, TossError> {
    match serde_json::from_str::<OrderAckEnvelope>(body) {
        Ok(envelope) => OrderNo::parse(envelope.result.order_id.trim())
            .map_err(|_| TossError::new(None, TossErrorCategory::Unknown, None, None, None, None)),
        Err(_) => {
            let classified = classify_http_error(400, body);
            if classified.code.is_some() {
                Err(classified)
            } else {
                Err(TossError::new(None, TossErrorCategory::Unknown, None, None, None, None))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use contract::gateway::AfterHoursSession;
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn client_order_id_preserves_short_keys_and_hashes_long_keys_deterministically() {
        let short = IdempotencyKey::parse("order-key-0123456789").unwrap();
        assert_eq!(client_order_id_for(&short), "order-key-0123456789");

        let exact = IdempotencyKey::parse(&"a".repeat(36)).unwrap();
        assert_eq!(client_order_id_for(&exact), "a".repeat(36));

        let long1 = IdempotencyKey::parse(&"k".repeat(64)).unwrap();
        let long2 = IdempotencyKey::parse(&format!("{}x", "k".repeat(63))).unwrap();
        let id1 = client_order_id_for(&long1);
        let id1_again = client_order_id_for(&long1);
        let id2 = client_order_id_for(&long2);
        assert_eq!(id1, id1_again);
        assert_ne!(id1, id2);
        assert_eq!(id1.len(), 36);
        assert!(id1.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    }

    #[test]
    fn place_modify_and_cancel_request_bodies_match_toss_schema() {
        let symbol = SymbolCode::parse("005930").unwrap();
        let limit: Value = serde_json::from_str(&place_request_body(&symbol, OrderSide::Buy, OrderPrice::Limit { price: 70_000 }, 10, "cid-1", false).unwrap()).unwrap();
        assert_eq!(limit, json!({
            "clientOrderId": "cid-1",
            "symbol": "005930",
            "side": "BUY",
            "orderType": "LIMIT",
            "timeInForce": "DAY",
            "quantity": "10",
            "price": "70000",
            "confirmHighValueOrder": false
        }));

        let market: Value = serde_json::from_str(&place_request_body(&symbol, OrderSide::Sell, OrderPrice::Market, 5, "cid-2", true).unwrap()).unwrap();
        assert_eq!(market, json!({
            "clientOrderId": "cid-2",
            "symbol": "005930",
            "side": "SELL",
            "orderType": "MARKET",
            "timeInForce": "DAY",
            "quantity": "5",
            "confirmHighValueOrder": true
        }));
        assert!(market.get("price").is_none());

        assert!(place_request_body(&symbol, OrderSide::Buy, OrderPrice::BestLimit, 1, "cid-3", false).is_none());
        assert!(place_request_body(&symbol, OrderSide::Buy, OrderPrice::AfterHoursClose { session: AfterHoursSession::Post }, 1, "cid-4", false).is_none());
        assert!(place_request_body(&symbol, OrderSide::Buy, OrderPrice::StopLimit { trigger: 70_000, limit: 70_500 }, 1, "cid-5", false).is_none());
        assert!(modify_request_body(OrderPrice::StopLimit { trigger: 70_000, limit: 70_500 }, 15, false).is_none());

        let modify: Value = serde_json::from_str(&modify_request_body(OrderPrice::Limit { price: 71_000 }, 15, false).unwrap()).unwrap();
        assert_eq!(modify, json!({"orderType": "LIMIT", "quantity": "15", "price": "71000", "confirmHighValueOrder": false}));
        assert!(modify_request_body(OrderPrice::Market, 15, false).is_none());
        assert_eq!(cancel_request_body(), "{}");
    }

    #[test]
    fn parse_order_ack_reads_long_order_id_and_surfaces_errors() {
        let id = "bAGzNvMOOTa5Uy0xVzYNbxDJ3Qpobwau4jDF3hyZZGWbpHm7wha8CFZc7aXVOWAl";
        let ack = parse_order_ack(&format!(r#"{{"result":{{"orderId":"{id}","clientOrderId":"cid-1"}}}}"#)).unwrap();
        assert_eq!(ack.as_str(), id);

        let err = parse_order_ack(r#"{"error":{"requestId":"r1","code":"opposite-pending-order-exists","message":"x"}}"#).unwrap_err();
        assert_eq!(err.category, TossErrorCategory::OppositePendingOrder);

        assert!(parse_order_ack("not json").is_err());
    }
}
