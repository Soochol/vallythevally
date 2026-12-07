use std::fmt;

use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::IdempotencyKey;
use contract::secret::SecretText;
use serde::{Deserialize, Serialize};

use crate::event::EngineEvent;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpCall {
    pub id: u64,
    pub path: String,
    pub api_id: String,
    pub token: Option<SecretText>,
    pub body: SecretText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_key: Option<IdempotencyKey>,
}

impl fmt::Debug for HttpCall {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpCall").field("id", &self.id).field("path", &self.path).field("api_id", &self.api_id).finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailStage {
    Connect,
    AwaitResponse,
    ReadBody,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum HttpResult {
    Answered {
        status: u16,
        body: String,
        #[serde(default)]
        next_key: Option<String>,
    },
    Failed { stage: FailStage, timed_out: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Output {
    Http(HttpCall),
    WsOpen { key: BrokerKeyFingerprint },
    WsSend { key: BrokerKeyFingerprint, text: SecretText },
    WsClose { key: BrokerKeyFingerprint },
    Event(EngineEvent),
}
