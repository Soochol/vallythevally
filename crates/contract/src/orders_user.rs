use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::audit::{AuditEvent, OrderAuditOrigin, OrderAuditResult, OrderIntentKind, UNRESOLVED_ORDER_WINDOW_MS, claimed_order_nos};
use crate::gateway::{IdempotencyKey, OrderCommand, OrderNo, SignedOrder, SignedOrderResolution};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentRequest {
    pub order: SignedOrder,
    pub origin: OrderAuditOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderIntentState {
    Recorded,
    Duplicate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentReply {
    pub state: OrderIntentState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderAuditResultRequest {
    pub idempotency_key: IdempotencyKey,
    pub result: OrderAuditResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resolution: Option<SignedOrderResolution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentOpen {
    pub origin: OrderAuditOrigin,
    pub idempotency_key: IdempotencyKey,
    pub command: OrderCommand,
    #[ts(type = "number")]
    pub at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentOpenList {
    pub orders: Vec<OrderIntentOpen>,
    pub claimed: Vec<OrderNo>,
}

pub fn open_order_intents<'a>(events: impl IntoIterator<Item = (i64, &'a AuditEvent)>, now_ms: i64) -> Vec<OrderIntentOpen> {
    let mut open: Vec<OrderIntentOpen> = Vec::new();
    for (at_ms, event) in events {
        match event {
            AuditEvent::OrderIntent { idempotency_key, command } => push_open(&mut open, OrderAuditOrigin::Gateway, idempotency_key, command, at_ms),
            AuditEvent::UserOrderIntent { origin, idempotency_key, command } => push_open(&mut open, *origin, idempotency_key, command, at_ms),
            AuditEvent::OrderResult { idempotency_key, result } => {
                open.retain(|order| order.idempotency_key != *idempotency_key || !result.settles(OrderIntentKind::of(&order.command)));
            }
            _ => {}
        }
    }
    open.retain(|order| now_ms.saturating_sub(order.at_ms) <= UNRESOLVED_ORDER_WINDOW_MS);
    open
}

fn push_open(open: &mut Vec<OrderIntentOpen>, origin: OrderAuditOrigin, key: &IdempotencyKey, command: &OrderCommand, at_ms: i64) {
    if OrderIntentKind::of(command).is_place() && !open.iter().any(|order| order.idempotency_key == *key) {
        open.push(OrderIntentOpen { origin, idempotency_key: key.clone(), command: command.clone(), at_ms });
    }
}

pub fn open_order_intent_list<'a>(events: impl IntoIterator<Item = (i64, &'a AuditEvent)> + Clone, now_ms: i64) -> OrderIntentOpenList {
    OrderIntentOpenList { orders: open_order_intents(events.clone(), now_ms), claimed: claimed_order_nos(events, now_ms) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Broker;
    use crate::audit::OrderResolvedBy;
    use crate::gateway::{BrokerAccountNo, BrokerAccountRef, OrderPrice, OrderSide, OrderVenue};

    fn key(text: &str) -> IdempotencyKey {
        IdempotencyKey::parse(text).unwrap()
    }

    fn place() -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: crate::SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
    }

    #[test]
    fn open_intents_carry_their_origin_and_a_settling_result_closes_them() {
        let events = [
            (1, AuditEvent::OrderIntent { idempotency_key: key("order-key-000000001"), command: place() }),
            (2, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-000000002"), command: place() }),
            (3, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::App, idempotency_key: key("order-key-000000003"), command: place() }),
            (4, AuditEvent::OrderResult { idempotency_key: key("order-key-000000003"), result: OrderAuditResult::Unknown }),
            (5, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::App, idempotency_key: key("order-key-000000004"), command: place() }),
            (6, AuditEvent::OrderResult { idempotency_key: key("order-key-000000004"), result: OrderAuditResult::Resolved { order_no: None, by: OrderResolvedBy::User } }),
        ];
        let open = open_order_intents(events.iter().map(|(at, event)| (*at, event)), 10);
        let seen: Vec<_> = open.iter().map(|order| (order.idempotency_key.as_str().to_owned(), order.origin)).collect();
        assert_eq!(
            seen,
            vec![("order-key-000000001".to_owned(), OrderAuditOrigin::Gateway), ("order-key-000000002".to_owned(), OrderAuditOrigin::Web), ("order-key-000000003".to_owned(), OrderAuditOrigin::App)]
        );
    }

    #[test]
    fn the_gateway_list_ignores_user_origin_intents() {
        let events = [(1, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-000000002"), command: place() })];
        assert!(crate::audit::unresolved_orders(events.iter().map(|(at, event)| (*at, event)), 10).is_empty());
    }

    #[test]
    fn open_intents_exclude_amend_and_cancel_even_without_a_result() {
        let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() };
        let symbol = crate::SymbolCode::parse("005930").unwrap();
        let amend = OrderCommand::Amend { target: target.clone(), symbol: symbol.clone(), original_order_no: OrderNo::parse("11").unwrap(), price: OrderPrice::Limit { price: 70_500 }, quantity: 1 };
        let cancel = OrderCommand::Cancel { target, symbol, original_order_no: OrderNo::parse("12").unwrap(), quantity: None };
        let events = [
            (1, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-000000001"), command: amend }),
            (2, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::App, idempotency_key: key("order-key-000000002"), command: cancel }),
            (3, AuditEvent::OrderResult { idempotency_key: key("order-key-000000002"), result: OrderAuditResult::Unknown }),
            (4, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-000000003"), command: place() }),
            (5, AuditEvent::OrderResult { idempotency_key: key("order-key-000000003"), result: OrderAuditResult::Unknown }),
        ];
        let open = open_order_intents(events.iter().map(|(at, event)| (*at, event)), 10);
        let keys: Vec<_> = open.iter().map(|order| order.idempotency_key.as_str()).collect();
        assert_eq!(keys, vec!["order-key-000000003"]);
    }
}
