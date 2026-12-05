use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo};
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
    ResolveOrder { key: IdempotencyKey, order_no: Option<OrderNo> },
    ReviveOrders { orders: Vec<RevivedOrder>, claimed: Vec<OrderNo> },
    QueryAccount { request: u64, target: BrokerAccountRef, query: AccountQuery },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AccountQuery {
    Balance,
    Holdings,
    OpenOrders,
    Fills,
    BuyingPower { symbol: SymbolCode, price: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevivedOrder {
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub at_ms: i64,
}
