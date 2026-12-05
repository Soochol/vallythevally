use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{IdempotencyKey, OrderCommand};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Command {
    AddKey { id: BrokerKeyFingerprint, key: BrokerKey },
    RemoveKey { id: BrokerKeyFingerprint },
    SetKeyDisabled { id: BrokerKeyFingerprint, disabled: bool },
    KeyInUseElsewhere { id: BrokerKeyFingerprint },
    RetryKey { id: BrokerKeyFingerprint },
    WantSymbols { symbols: Vec<SymbolCode> },
    Reconnect,
    SetOrderSwitch { enabled: bool, signed_at_ms: i64 },
    PlaceOrder { key: IdempotencyKey, command: OrderCommand },
}
