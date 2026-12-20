use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::audit::{OrderAuditOrigin, OrderAuditResult, OrderResolvedBy};
use crate::gateway::{IdempotencyKey, OrderCommand, OrderNo, SignedOrder, SignedOrderResolution};

pub const ORDER_LEDGER_RESULT_KEYS_MAX: usize = 32;
pub const ORDER_ANSWER_LATEST_MS: i64 = 22_150;
pub const ORDER_BATCH_MAX: usize = 20;

pub fn order_answer_limit_module() -> String {
    format!("export const ORDER_ANSWER_LATEST_MS = {ORDER_ANSWER_LATEST_MS};\n")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentRequest {
    pub order: SignedOrder,
    pub origin: OrderAuditOrigin,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub confirm_high_value: bool,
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

impl OrderAuditResultRequest {
    pub fn batchable(&self) -> bool {
        self.resolution.is_none() && !matches!(self.result, OrderAuditResult::Resolved { by: OrderResolvedBy::User, .. })
    }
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
    #[serde(default)]
    pub send_started: bool,
    #[serde(default)]
    pub unknown_reported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub answer_left_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub confirm_high_value: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderSendStartRequest {
    pub idempotency_key: IdempotencyKey,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentOpenList {
    pub orders: Vec<OrderIntentOpen>,
    pub claimed: Vec<OrderNo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderLedgerSnapshot {
    #[ts(type = "number")]
    pub version: i64,
    pub open: Vec<OrderIntentOpen>,
    pub claimed: Vec<OrderNo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderLedgerResult {
    pub idempotency_key: IdempotencyKey,
    pub result: OrderAuditResult,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderLedgerView {
    #[ts(type = "number")]
    pub version: i64,
    pub open: Vec<OrderIntentOpen>,
    pub claimed: Vec<OrderNo>,
    pub results: Vec<OrderLedgerResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentLedgerReply {
    pub state: OrderIntentState,
    pub ledger: OrderLedgerSnapshot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub result: Option<OrderAuditResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderResultLedgerReply {
    pub result: OrderAuditResult,
    pub ledger: OrderLedgerSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderLedgerRefusal {
    pub code: String,
    pub message: String,
    pub ledger: OrderLedgerSnapshot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub result: Option<OrderAuditResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(untagged, rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum OrderIntentBatchItem {
    Refused {
        idempotency_key: IdempotencyKey,
        code: String,
    },
    Accepted {
        idempotency_key: IdempotencyKey,
        state: OrderIntentState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        result: Option<OrderAuditResult>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderIntentBatchReply {
    pub items: Vec<OrderIntentBatchItem>,
    pub ledger: OrderLedgerSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(untagged, rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum OrderResultBatchItem {
    Refused {
        idempotency_key: IdempotencyKey,
        code: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        result: Option<OrderAuditResult>,
    },
    Recorded {
        idempotency_key: IdempotencyKey,
        result: OrderAuditResult,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderResultBatchReply {
    pub items: Vec<OrderResultBatchItem>,
    pub ledger: OrderLedgerSnapshot,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Broker;
    use crate::audit::AuditEvent;
    use crate::gateway::{BrokerAccountNo, BrokerAccountRef, OrderPrice, OrderSide, OrderVenue};

    fn key(text: &str) -> IdempotencyKey {
        IdempotencyKey::parse(text).unwrap()
    }

    #[test]
    fn an_open_row_from_a_server_without_the_send_start_mark_reads_as_unmarked() {
        let mut row = serde_json::to_value(OrderIntentOpen { origin: OrderAuditOrigin::App, idempotency_key: key("order-key-0000000001"), command: place(), at_ms: 5, send_started: true, unknown_reported: false, answer_left_ms: None, confirm_high_value: false }).unwrap();
        assert!(row.as_object().unwrap().get("confirmHighValue").is_none());
        row.as_object_mut().unwrap().remove("sendStarted");
        let parsed = serde_json::from_value::<OrderIntentOpen>(row).unwrap();
        assert!(!parsed.send_started);
        assert!(!parsed.confirm_high_value);
    }

    #[test]
    fn confirm_high_value_defaults_to_false_and_serializes_only_when_true() {
        let open_true = OrderIntentOpen { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-0000000003"), command: place(), at_ms: 5, send_started: true, unknown_reported: false, answer_left_ms: None, confirm_high_value: true };
        let open_value = serde_json::to_value(&open_true).unwrap();
        assert_eq!(open_value.get("confirmHighValue"), Some(&serde_json::json!(true)));
        assert_eq!(serde_json::from_value::<OrderIntentOpen>(open_value).unwrap(), open_true);

        let mut key_bytes = [0u8; 65];
        key_bytes[0] = 0x04;
        let signed = SignedOrder {
            device_key: crate::device::DevicePublicKey::parse(&key_bytes).unwrap(),
            command: place(),
            idempotency_key: key("order-key-0000000004"),
            signed_at_ms: 10,
            signature: crate::device::DeviceSignature::from_bytes([2u8; 64]),
        };
        let req_false = OrderIntentRequest { order: signed.clone(), origin: OrderAuditOrigin::Web, confirm_high_value: false };
        let req_false_value = serde_json::to_value(&req_false).unwrap();
        assert!(req_false_value.as_object().unwrap().get("confirmHighValue").is_none());
        assert_eq!(serde_json::from_value::<OrderIntentRequest>(req_false_value).unwrap(), req_false);

        let req_true = OrderIntentRequest { order: signed, origin: OrderAuditOrigin::Web, confirm_high_value: true };
        let req_true_value = serde_json::to_value(&req_true).unwrap();
        assert_eq!(req_true_value.get("confirmHighValue"), Some(&serde_json::json!(true)));
        assert_eq!(serde_json::from_value::<OrderIntentRequest>(req_true_value).unwrap(), req_true);
    }

    fn place() -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: crate::SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: crate::gateway::OrderFunding::Cash }
    }

    #[test]
    fn the_gateway_list_ignores_user_origin_intents() {
        let events = [(1, AuditEvent::UserOrderIntent { origin: OrderAuditOrigin::Web, idempotency_key: key("order-key-000000002"), command: place() })];
        assert!(crate::audit::unresolved_orders(events.iter().map(|(at, event)| (*at, event)), 10).is_empty());
    }

    #[test]
    fn a_ledger_reply_leaves_out_an_absent_result_and_keeps_the_version_a_number() {
        let reply = OrderIntentLedgerReply { state: OrderIntentState::Recorded, ledger: OrderLedgerSnapshot { version: 7, open: Vec::new(), claimed: Vec::new() }, result: None };
        assert_eq!(serde_json::to_value(&reply).unwrap(), serde_json::json!({ "state": "recorded", "ledger": { "version": 7, "open": [], "claimed": [] } }));
    }
}
