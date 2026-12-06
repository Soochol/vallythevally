use contract::envelope::BrokerKeyFingerprint;
use serde::{Deserialize, Serialize};

use crate::call::HttpResult;
use crate::command::Command;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Input {
    Command(Command),
    Http { id: u64, result: HttpResult },
    WsOpened { key: BrokerKeyFingerprint },
    WsFrame { key: BrokerKeyFingerprint, text: String },
    WsClosed { key: BrokerKeyFingerprint },
    Tick,
}
