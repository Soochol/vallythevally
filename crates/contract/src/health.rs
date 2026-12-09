use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::gateway::BrokerAccountNo;
use crate::key_owner::KeyOwnerFingerprint;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum HealthState {
    Ok,
    Degraded,
    Down,
    Paused,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum HealthCause {
    Upstream,
    Scheduled,
    Limited,
    Auth,
    Ours,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/", rename = "HealthCapState")]
pub struct CapState {
    pub state: HealthState,
    #[ts(type = "number")]
    pub since: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub retry_at: Option<i64>,
    pub cause: HealthCause,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum HealthSource {
    Shared,
    Own {
        key: KeyOwnerFingerprint,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "string")]
        account: Option<BrokerAccountNo>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/", rename = "HealthSourceStatus")]
pub struct SourceHealth {
    pub source: HealthSource,
    pub stream: CapState,
    pub query: CapState,
    pub trade: CapState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct HealthSnapshot {
    #[ts(type = "number")]
    pub seq: u64,
    #[ts(type = "number")]
    pub at: i64,
    pub sources: Vec<SourceHealth>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cap(state: HealthState, retry_at: Option<i64>) -> CapState {
        CapState { state, since: 1_000, retry_at, cause: HealthCause::Upstream }
    }

    #[test]
    fn a_snapshot_round_trips_with_snake_case_names_and_camel_case_fields() {
        let snapshot = HealthSnapshot {
            seq: 7,
            at: 2_000,
            sources: vec![SourceHealth { source: HealthSource::Shared, stream: cap(HealthState::Ok, None), query: cap(HealthState::Down, Some(3_000)), trade: cap(HealthState::Unknown, None) }],
        };
        let text = serde_json::to_string(&snapshot).unwrap();
        assert!(text.contains("\"source\":{\"kind\":\"shared\"}"), "{text}");
        assert!(text.contains("\"retryAt\":3000"), "{text}");
        assert!(text.contains("\"state\":\"down\""), "{text}");
        assert!(!text.contains("\"retryAt\":null"), "{text}");
        assert_eq!(serde_json::from_str::<HealthSnapshot>(&text).unwrap(), snapshot);
    }

    #[test]
    fn an_own_source_names_the_key_and_leaves_the_account_out_when_there_is_none() {
        let key = KeyOwnerFingerprint::parse(&"ab".repeat(32)).unwrap();
        let own = HealthSource::Own { key, account: None };
        let text = serde_json::to_string(&own).unwrap();
        assert_eq!(text, format!("{{\"kind\":\"own\",\"key\":\"{}\"}}", "ab".repeat(32)));
        assert_eq!(serde_json::from_str::<HealthSource>(&text).unwrap(), own);
    }

    #[test]
    fn no_field_carries_a_broker_name() {
        let declarations = [CapState::decl(), HealthSource::decl(), SourceHealth::decl(), HealthSnapshot::decl()];
        for declaration in declarations {
            for forbidden in ["broker", "kiwoom", "kis"] {
                assert!(!declaration.to_lowercase().contains(forbidden), "{declaration}");
            }
        }
    }
}
