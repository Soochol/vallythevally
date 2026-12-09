use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::gateway::{GatewayErrorCode, IdempotencyKey};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderAnswerStage {
    AwaitResponse,
    ReadBody,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderBrokerFault {
    UpstreamDown,
    Transient,
    Protocol,
    Unclassified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum OrderUnknownCause {
    NoResponse { stage: OrderAnswerStage, timed_out: bool, resends: u8 },
    UnreadableAck { status: u16, resends: u8 },
    BrokerFault { fault: OrderBrokerFault, status: u16, resends: u8 },
    ManyCandidates,
    LookupFailed { code: GatewayErrorCode, failures: u8 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderDiagnostic {
    pub cause: OrderUnknownCause,
    pub elapsed_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OrderDiagnosticRequest {
    pub idempotency_key: IdempotencyKey,
    pub diagnostic: OrderDiagnostic,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_diagnostic_request_carries_only_closed_words_and_numbers() {
        let text = r#"{"idempotencyKey":"order-key-000000001","diagnostic":{"cause":{"type":"no_response","stage":"await_response","timedOut":false,"resends":1},"elapsedMs":4100}}"#;
        let request: OrderDiagnosticRequest = serde_json::from_str(text).unwrap();
        assert_eq!(request.diagnostic.cause, OrderUnknownCause::NoResponse { stage: OrderAnswerStage::AwaitResponse, timed_out: false, resends: 1 });
        assert_eq!(serde_json::to_string(&request).unwrap(), text);
    }

    #[test]
    fn free_text_cannot_ride_along_with_a_diagnostic() {
        for text in [
            r#"{"cause":{"type":"many_candidates"},"elapsedMs":1,"message":"x"}"#,
            r#"{"cause":{"type":"unreadable_ack","status":200,"resends":0,"body":"x"},"elapsedMs":1}"#,
            r#"{"cause":{"type":"lookup_failed","code":"x","failures":3},"elapsedMs":1}"#,
        ] {
            assert!(serde_json::from_str::<OrderDiagnostic>(text).is_err(), "{text}");
        }
    }
}
