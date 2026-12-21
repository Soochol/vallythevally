use contract::SymbolCode;
use contract::envelope::BrokerKeyFingerprint;
use contract::ingest::MarketData;
use contract::audit::OrderResolvedBy;
use contract::order_diagnostic::OrderDiagnostic;
use contract::gateway::{AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerSessionState, GatewayOutcome, IdempotencyKey, OrderNo};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PoolView {
    Running,
    IpRegistrationNeeded { since_ms: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockView {
    TokenRejected,
    TokenLost,
    InUseElsewhere,
    IpBlocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum KeyView {
    Issuing,
    Ready,
    Disabled,
    Waiting,
    Unsupported,
    Blocked { reason: BlockView, since_ms: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum EngineEvent {
    Key { key: BrokerKeyFingerprint, view: KeyView },
    KeyAccount { key: BrokerKeyFingerprint, account: BrokerAccountNo },
    Seats { subscribe: Vec<(SymbolCode, BrokerKeyFingerprint)>, release: Vec<(SymbolCode, BrokerKeyFingerprint)>, overflow: Vec<SymbolCode>, pool: PoolView },
    Session { key: BrokerKeyFingerprint, state: BrokerSessionState },
    Market { key: BrokerKeyFingerprint, data: Vec<MarketData> },
    Account { target: BrokerAccountRef, update: AccountUpdate },
    OrderResult { key: IdempotencyKey, outcome: GatewayOutcome },
    OrderUnresolved { key: IdempotencyKey },
    OrderManual { key: IdempotencyKey },
    OrderDiagnostic { key: IdempotencyKey, diagnostic: OrderDiagnostic },
    OrderRefusal { key: IdempotencyKey, text: String },
    OrderResolved { key: IdempotencyKey, order_no: Option<OrderNo>, by: OrderResolvedBy },
    OrderOutsideEngine { key: IdempotencyKey },
    AccountQueryResult {
        request: u64,
        outcome: GatewayOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    MarketQueryResult { request: u64, outcome: MarketQueryOutcome },
    RestResult { request: u64, outcome: RestOutcome },
    InvalidSymbols { symbols: Vec<SymbolCode> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum MarketQueryOutcome {
    Ok { json: String },
    Err { reason: MarketQueryError },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketQueryError {
    NotConnected,
    RateLimited,
    BrokerUnavailable,
    BeyondDirectRange,
    InvalidRequest,
    UnknownSymbol,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestRefusal {
    UnknownApi,
    NotConnected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum RestOutcome {
    Answered { status: u16, body: String, next_key: Option<String> },
    Unreached { timed_out: bool },
    Refused { reason: RestRefusal },
}
