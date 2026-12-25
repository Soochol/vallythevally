pub use broker_core::seats::{BookVenue, VenueBook};
pub use browser_contract::MarketQuery;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Command {
    SetHostCapabilities {
        kis: bool,
        #[serde(default)]
        toss: bool,
    },
    AddKey { id: BrokerKeyFingerprint, key: BrokerKey },
    RemoveKey { id: BrokerKeyFingerprint },
    SetKeyDisabled { id: BrokerKeyFingerprint, disabled: bool },
    KeyInUseElsewhere { id: BrokerKeyFingerprint },
    TokenRejected { id: BrokerKeyFingerprint },
    IpRejected { id: BrokerKeyFingerprint },
    RetryKey { id: BrokerKeyFingerprint },
    WantSymbols {
        symbols: Vec<SymbolCode>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        held: Vec<SymbolCode>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        book_symbols: Vec<SymbolCode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        windows: Option<usize>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        venue_books: Vec<VenueBook>,
    },
    WantVi { wanted: bool },
    CallRest { request: u64, key: BrokerKeyFingerprint, api_id: String, body: String, continue_key: Option<String> },
    Reconnect,
    PlaceOrder {
        key: IdempotencyKey,
        command: OrderCommand,
        #[serde(default)]
        confirm_high_value: bool,
    },
    WithdrawOrder { key: IdempotencyKey },
    ResolveOrder { key: IdempotencyKey, order_no: Option<OrderNo> },
    ReviveOrders { orders: Vec<RevivedOrder>, claimed: Vec<OrderNo> },
    SyncOrders {
        orders: Vec<RevivedOrder>,
        claimed: Vec<OrderNo>,
        #[serde(default)]
        announce: bool,
    },
    QueryAccount { request: u64, target: BrokerAccountRef, query: AccountQuery },
    QueryMarket { request: u64, query: MarketQuery },
    CancelMarketQuery { request: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AccountQuery {
    Balance,
    Holdings,
    OpenOrders,
    Fills,
    FillsRange { from: String, to: String },
    OrderEvents { day: String },
    RealizedSales { from: String, to: String },
    BuyingPower { symbol: SymbolCode, price: u32 },
    CreditBuyingPower { symbol: SymbolCode, price: u32 },
    Funds,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevivedOrder {
    pub key: IdempotencyKey,
    pub command: OrderCommand,
    pub at_ms: i64,
    pub send_started: bool,
    #[serde(default)]
    pub confirm_high_value: bool,
}
