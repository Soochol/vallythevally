use contract::gateway::{AfterHoursSession, FillCost, OrderFunding};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Broker, KstDate, UnixSeconds, Venue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingFillNotice {
    pub order_no: Option<String>,
    #[ts(type = "number | null")]
    pub quantity: Option<u64>,
    #[ts(type = "number | null")]
    pub cumulative_quantity: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrderSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrdersState {
    Off,
    On,
    FileUnusable,
    AccountChanged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrdersStatus {
    pub state: OrdersState,
    pub account_ref: Option<String>,
    pub account_tail: Option<String>,
    pub message: String,
    pub accounts: Vec<OrdersAccount>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrdersAccount {
    pub key_id: String,
    pub broker: Broker,
    pub alias: String,
    pub market: bool,
    pub state: OrdersState,
    pub account_ref: Option<String>,
    pub account_tail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrdersAccountCheck {
    pub broker: Broker,
    pub account_tail: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingAccountNumber {
    pub account_number: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingHolding {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub sellable_quantity: u64,
    #[ts(type = "number")]
    pub average_price: u64,
    #[ts(type = "number")]
    pub current_price: u64,
    #[ts(type = "number")]
    pub evaluation_profit: i64,
    #[ts(type = "number | null")]
    pub profit_rate_centi: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingBalance {
    pub account_ref: String,
    pub holdings: Vec<TradingHolding>,
    pub credit_holdings: Vec<TradingHolding>,
    #[ts(type = "number")]
    pub total_purchase: i64,
    #[ts(type = "number")]
    pub total_evaluation: i64,
    #[ts(type = "number")]
    pub total_profit: i64,
    #[ts(type = "number | null")]
    pub estimated_asset: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingOpenOrder {
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub open_quantity: u64,
    pub status: String,
    pub ordered_at: String,
    pub original_order_no: Option<String>,
    pub venue: Venue,
    #[serde(default)]
    pub credit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after_hours: Option<AfterHoursSession>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub stop_price: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingOpenOrders {
    pub account_ref: String,
    pub orders: Vec<TradingOpenOrder>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingOrderable {
    pub account_ref: String,
    pub code: String,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub amount: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub cash_amount: u64,
    #[ts(type = "number")]
    pub cash_quantity: u64,
    #[ts(type = "number | null")]
    pub margin_amount: Option<u64>,
    #[ts(type = "number | null")]
    pub margin_quantity: Option<u64>,
    #[ts(type = "number | null")]
    pub deposit: Option<u64>,
    #[ts(type = "number")]
    pub unpaid: u64,
    pub stock_rate: Option<f64>,
    pub account_rate: Option<f64>,
    pub applied_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingCreditOrderable {
    pub account_ref: String,
    pub code: String,
    #[ts(type = "number")]
    pub price: u64,
    pub eligible: bool,
    #[ts(type = "number")]
    pub amount: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    pub deposit_rate: Option<f64>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingFunds {
    pub account_ref: String,
    #[ts(type = "number")]
    pub deposit: i64,
    #[ts(type = "number")]
    pub next_day_deposit: i64,
    #[ts(type = "number")]
    pub settled_deposit: i64,
    #[ts(type = "number | null")]
    pub withdrawable: Option<i64>,
    #[ts(type = "number | null")]
    pub loan: Option<u64>,
    pub collateral_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingExecution {
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub price: u64,
    pub time: String,
    pub venue: Venue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cost: Option<FillCost>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingExecutions {
    pub account_ref: String,
    pub day: KstDate,
    pub executions: Vec<TradingExecution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingExecutionDay {
    pub day: KstDate,
    pub executions: Vec<TradingExecution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingExecutionHistory {
    pub account_ref: String,
    pub today: KstDate,
    pub from: KstDate,
    pub to: KstDate,
    pub days: Vec<TradingExecutionDay>,
    #[ts(type = "number")]
    pub pending_days: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrderCommandKind {
    Buy,
    Sell,
    Modify,
    Cancel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrderCommandState {
    Prepared,
    Sending,
    Accepted,
    Rejected,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrderRejectReason {
    OrdersOff,
    NotConnected,
    AuthBlocked,
    AccountChanged,
    UnknownPending,
    InvalidOrder,
    UnknownSymbol,
    HighValueUnconfirmed,
    OverSingleOrderCap,
    OffTick,
    OutOfLimit,
    LimitsUnavailable,
    SellOverSellable,
    BuyOverBuyingPower,
    NxtUnavailable,
    MockKrxOnly,
    OrderNotFound,
    NotSent,
    KiwoomRejected,
    KiwoomUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderCommand {
    pub command_id: String,
    pub account_ref: String,
    pub kind: OrderCommandKind,
    pub code: Option<String>,
    pub venue: Option<Venue>,
    #[ts(type = "number | null")]
    pub quantity: Option<u64>,
    #[ts(type = "number | null")]
    pub price: Option<u64>,
    pub target_order_no: Option<String>,
    pub state: OrderCommandState,
    pub reason: Option<OrderRejectReason>,
    pub order_no: Option<String>,
    pub reconciled: bool,
    pub created_at: UnixSeconds,
    pub updated_at: UnixSeconds,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OrderType {
    #[default]
    Limit,
    Market,
    BestLimit,
    StopLimit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderPlaceInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<String>,
    pub command_id: String,
    pub code: String,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub quantity: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub price: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub stop_price: Option<u64>,
    #[serde(default)]
    #[ts(as = "Option<OrderType>", optional)]
    pub order_type: OrderType,
    pub venue: Option<Venue>,
    #[serde(default)]
    pub confirm_high_value: bool,
    #[serde(default)]
    #[ts(as = "Option<OrderFunding>", optional)]
    pub funding: OrderFunding,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after_hours: Option<AfterHoursSession>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderModifyInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<String>,
    pub command_id: String,
    pub order_no: String,
    #[ts(type = "number")]
    pub price: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub stop_price: Option<u64>,
    #[serde(default)]
    pub confirm_high_value: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderCancelInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<String>,
    pub command_id: String,
    pub order_no: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderCommands {
    pub account_ref: String,
    pub blocked: bool,
    pub commands: Vec<OrderCommand>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderReconciliation {
    pub account_ref: String,
    #[ts(type = "number")]
    pub cleared: u64,
    pub open_orders: Vec<TradingOpenOrder>,
    pub executions: Vec<TradingExecution>,
}
