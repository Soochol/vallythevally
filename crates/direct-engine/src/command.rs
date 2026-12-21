pub use broker_core::seats::{BookVenue, VenueBook};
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
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum MarketQuery {
    Bars {
        symbol: String,
        venue: Option<browser_contract::Venue>,
        period: browser_contract::Period,
        before: Option<i64>,
        limit: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        regular_hours: bool,
    },
    Trades { symbol: String, venue: browser_contract::Venue, limit: u32, pages: u32, min_amount: u64 },
    OrderBook { symbol: String, venue: browser_contract::Venue },
    DaySummary { symbol: String, venue: browser_contract::Venue },
    KrxClose { symbol: String },
    Fundamentals { symbol: String },
    ProgramTrades {
        symbol: String,
        pages: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor: Option<String>,
    },
    ForeignHoldings { symbol: String, from: String, to: String },
    InvestorNetShares { symbol: String, from: String, to: String },
    InvestorDays { symbol: String, from: String, to: String, unit: browser_contract::InvestorUnit },
    KiwoomThemes { period_days: u8, venue: browser_contract::Venue },
    KiwoomThemeMembers { code: String, period_days: u8, venue: browser_contract::Venue },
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
