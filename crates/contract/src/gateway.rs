use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::broker_profile::TradingCapabilities;
use crate::device::{DevicePublicKey, DeviceSignature};
use crate::{Broker, DecodeError, SymbolCode};

pub const IDEMPOTENCY_KEY_BYTES: std::ops::RangeInclusive<usize> = 16..=64;
pub const BROKER_ACCOUNT_MAX_BYTES: usize = 20;
pub const ORDER_NO_MAX_BYTES: usize = 128;

pub fn order_no_limit_module() -> String {
    format!("export const ORDER_NO_MAX_LENGTH = {ORDER_NO_MAX_BYTES};\n")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(transparent)]
#[ts(export, export_to = "contract/")]
pub struct RequestId(pub u32);

fn bounded_text(text: &str, field: &'static str, bytes: std::ops::RangeInclusive<usize>, allowed: impl Fn(u8) -> bool) -> Result<String, DecodeError> {
    if bytes.contains(&text.len()) && text.bytes().all(allowed) { Ok(text.to_owned()) } else { Err(DecodeError::BadText { field }) }
}

macro_rules! checked_text {
    ($name:ident, $field:literal, $bytes:expr, $allowed:expr) => {
        #[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
        #[serde(try_from = "String", into = "String")]
        #[ts(export, export_to = "contract/", type = "string")]
        pub struct $name(String);

        impl $name {
            pub fn parse(text: &str) -> Result<Self, DecodeError> {
                bounded_text(text, $field, $bytes, $allowed).map($name)
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = DecodeError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                $name::parse(&value)
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }
    };
}

checked_text!(BrokerAccountNo, "brokerAccount", 1..=BROKER_ACCOUNT_MAX_BYTES, |b: u8| b.is_ascii_digit() || b == b'-');
checked_text!(IdempotencyKey, "idempotencyKey", IDEMPOTENCY_KEY_BYTES, |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
checked_text!(OrderNo, "orderNo", 1..=ORDER_NO_MAX_BYTES, |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct BrokerAccountRef {
    pub broker: Broker,
    pub broker_account: BrokerAccountNo,
}

pub fn same_account_digits(left: &str, right: &str) -> bool {
    left.trim().bytes().filter(|&byte| byte != b'-').eq(right.trim().bytes().filter(|&byte| byte != b'-'))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderVenue {
    Krx,
    Nxt,
    Sor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderPrice {
    Limit { price: u32 },
    Market,
    BestLimit,
    AfterHoursClose { session: AfterHoursSession },
    StopLimit { trigger: u32, limit: u32 },
}

impl OrderPrice {
    pub const fn limit_price(self) -> Option<u32> {
        match self {
            OrderPrice::Limit { price } => Some(price),
            OrderPrice::StopLimit { limit, .. } => Some(limit),
            OrderPrice::Market | OrderPrice::BestLimit | OrderPrice::AfterHoursClose { .. } => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AfterHoursSession {
    Pre,
    Post,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderFunding {
    #[default]
    Cash,
    CashMargin,
    Credit,
}

impl OrderFunding {
    pub fn is_cash(&self) -> bool {
        matches!(self, OrderFunding::Cash)
    }

    pub fn is_credit(&self) -> bool {
        matches!(self, OrderFunding::Credit)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum OrderCommand {
    Place {
        target: BrokerAccountRef,
        symbol: SymbolCode,
        side: OrderSide,
        venue: OrderVenue,
        price: OrderPrice,
        quantity: u32,
        #[serde(default, skip_serializing_if = "OrderFunding::is_cash")]
        #[ts(as = "Option<OrderFunding>", optional)]
        funding: OrderFunding,
    },
    Amend {
        target: BrokerAccountRef,
        symbol: SymbolCode,
        original_order_no: OrderNo,
        price: OrderPrice,
        quantity: u32,
    },
    Cancel {
        target: BrokerAccountRef,
        symbol: SymbolCode,
        original_order_no: OrderNo,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        quantity: Option<u32>,
    },
}

fn price_text(price: OrderPrice) -> String {
    match price {
        OrderPrice::Limit { price } => format!("limit:{price}"),
        OrderPrice::Market => "market".to_owned(),
        OrderPrice::BestLimit => "best_limit".to_owned(),
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Pre } => "after_hours_close:pre".to_owned(),
        OrderPrice::AfterHoursClose { session: AfterHoursSession::Post } => "after_hours_close:post".to_owned(),
        OrderPrice::StopLimit { trigger, limit } => format!("stop_limit:{trigger}:{limit}"),
    }
}

impl OrderCommand {
    pub fn target(&self) -> &BrokerAccountRef {
        match self {
            OrderCommand::Place { target, .. } | OrderCommand::Amend { target, .. } | OrderCommand::Cancel { target, .. } => target,
        }
    }

    pub fn signing_input(&self, idempotency_key: &IdempotencyKey, signed_at_ms: i64) -> String {
        let mut out = format!("tikk-order-v1\n{}\n{}\n", idempotency_key.as_str(), signed_at_ms);
        let target = self.target();
        let _ = write!(out, "{}\n{}\n", target.broker.label(), target.broker_account.as_str());
        let _ = match self {
            OrderCommand::Place { symbol, side, venue, price, quantity, funding, .. } => {
                let side = match side {
                    OrderSide::Buy => "buy",
                    OrderSide::Sell => "sell",
                };
                let venue = match venue {
                    OrderVenue::Krx => "krx",
                    OrderVenue::Nxt => "nxt",
                    OrderVenue::Sor => "sor",
                };
                let suffix = match funding {
                    OrderFunding::Cash => "",
                    OrderFunding::CashMargin => "\ncash_margin",
                    OrderFunding::Credit => "\ncredit",
                };
                write!(out, "place\n{symbol}\n{side}\n{venue}\n{}\n{quantity}{suffix}", price_text(*price))
            }
            OrderCommand::Amend { symbol, original_order_no, price, quantity, .. } => {
                write!(out, "amend\n{symbol}\n{}\n{}\n{quantity}", original_order_no.as_str(), price_text(*price))
            }
            OrderCommand::Cancel { symbol, original_order_no, quantity, .. } => {
                let quantity = quantity.map_or_else(|| "all".to_owned(), |q| q.to_string());
                write!(out, "cancel\n{symbol}\n{}\n{quantity}", original_order_no.as_str())
            }
        };
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct SignedOrder {
    #[ts(type = "string")]
    pub device_key: DevicePublicKey,
    pub command: OrderCommand,
    pub idempotency_key: IdempotencyKey,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl SignedOrder {
    pub fn signing_input(&self) -> String {
        self.command.signing_input(&self.idempotency_key, self.signed_at_ms)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct SignedOrderSwitch {
    #[ts(type = "string")]
    pub device_key: DevicePublicKey,
    pub enabled: bool,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl SignedOrderSwitch {
    pub fn signing_input(enabled: bool, signed_at_ms: i64) -> String {
        format!("tikk-order-switch-v1\n{}\n{signed_at_ms}", if enabled { "on" } else { "off" })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct SignedOrderResolution {
    #[ts(type = "string")]
    pub device_key: DevicePublicKey,
    pub idempotency_key: IdempotencyKey,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub order_no: Option<OrderNo>,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl SignedOrderResolution {
    pub fn signing_input_of(idempotency_key: &IdempotencyKey, order_no: Option<&OrderNo>, signed_at_ms: i64) -> String {
        format!("tikk-order-resolve-v1\n{}\n{}\n{signed_at_ms}", idempotency_key.as_str(), order_no.map_or("none", OrderNo::as_str))
    }

    pub fn signing_input(&self) -> String {
        Self::signing_input_of(&self.idempotency_key, self.order_no.as_ref(), self.signed_at_ms)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum LeaseUntil {
    GracePeriod,
    MarketClose,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum GatewayCall {
    Balance { target: BrokerAccountRef },
    Holdings { target: BrokerAccountRef },
    OpenOrders { target: BrokerAccountRef },
    WatchAccount { target: BrokerAccountRef },
    UnwatchAccount { target: BrokerAccountRef },
    Order { order: SignedOrder },
    OrderSwitch { switch: SignedOrderSwitch },
    Lease { until: LeaseUntil },
    Accounts,
    BuyingPower { target: BrokerAccountRef, symbol: SymbolCode, price: u32 },
    CreditBuyingPower { target: BrokerAccountRef, symbol: SymbolCode, price: u32 },
    Funds { target: BrokerAccountRef },
    Fills { target: BrokerAccountRef },
    FillsRange { target: BrokerAccountRef, from: String, to: String },
    OrderEvents { target: BrokerAccountRef, day: String },
    RealizedSales { target: BrokerAccountRef, from: String, to: String },
    Bars { symbol: SymbolCode, venue: BarVenue, period: String, cursor: Option<String> },
    ResolveOrder { resolution: SignedOrderResolution },
    Detach,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct BuyingPower {
    #[ts(type = "number")]
    pub cash_won: u64,
    #[ts(type = "number")]
    pub cash_quantity: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub margin_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub margin_quantity: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub deposit_won: Option<u64>,
    #[ts(type = "number")]
    pub unpaid_won: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stock_rate_centi: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account_rate_centi: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub applied_rate_centi: Option<u32>,
}

impl BuyingPower {
    pub fn margin_available(&self) -> bool {
        self.margin_won.is_some()
            && self.margin_quantity.is_some()
            && self.account_rate_centi.is_none_or(|rate| rate < 10_000)
            && self.applied_rate_centi.is_none_or(|rate| rate < 10_000)
            && (self.account_rate_centi.is_some() || self.margin_won.is_some_and(|margin| margin > self.cash_won))
    }

    pub fn cash_margin_limit_won(&self) -> u64 {
        match self.margin_won {
            Some(margin_won) if self.margin_available() => margin_won,
            _ => self.cash_won,
        }
    }

    pub fn cash_margin_limit_quantity(&self) -> u64 {
        match self.margin_quantity {
            Some(margin_quantity) if self.margin_available() => margin_quantity,
            _ => self.cash_quantity,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct CreditBuyingPower {
    pub eligible: bool,
    #[ts(type = "number")]
    pub amount_won: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deposit_rate_centi: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccountFunds {
    #[ts(type = "number")]
    pub deposit_won: i64,
    #[ts(type = "number")]
    pub next_day_deposit_won: i64,
    #[ts(type = "number")]
    pub settled_deposit_won: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub withdrawable_won: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub loan_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub collateral_rate_centi: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum BarVenue {
    Combined,
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct GatewayBar {
    #[ts(type = "number")]
    pub t: i64,
    #[ts(type = "number")]
    pub open_centi: u64,
    #[ts(type = "number")]
    pub high_centi: u64,
    #[ts(type = "number")]
    pub low_centi: u64,
    #[ts(type = "number")]
    pub close_centi: u64,
    #[ts(type = "number")]
    pub volume: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct FillDay {
    pub day: String,
    pub items: Vec<Fill>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct Fill {
    pub order_no: OrderNo,
    pub symbol: SymbolCode,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub quantity: u64,
    pub price: u32,
    #[ts(type = "number")]
    pub filled_at_ms: i64,
    pub venue: OrderVenue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cost: Option<FillCost>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct FillCost {
    #[ts(type = "number")]
    pub fee: u64,
    #[ts(type = "number")]
    pub tax: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct GatewayAccount {
    pub target: BrokerAccountRef,
    pub label: String,
    pub capabilities: TradingCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccountBalance {
    #[ts(type = "number")]
    pub purchase_won: i64,
    #[ts(type = "number")]
    pub evaluation_won: i64,
    #[ts(type = "number")]
    pub profit_won: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub asset_won: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct Holding {
    pub symbol: SymbolCode,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub sellable_quantity: u64,
    pub average_price: u32,
    pub current_price: u32,
    #[ts(type = "number")]
    pub evaluation_won: i64,
    #[ts(type = "number")]
    pub profit_won: i64,
    pub credit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub loan_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpenOrder {
    pub order_no: OrderNo,
    pub symbol: SymbolCode,
    pub side: OrderSide,
    pub price: OrderPrice,
    pub quantity: u32,
    pub remaining_quantity: u32,
    #[ts(type = "number")]
    pub placed_at_ms: i64,
    #[serde(default)]
    pub credit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub route: Option<OrderVenue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OrderChange {
    Placed {
        price: u32,
        #[ts(type = "number")]
        quantity: u64,
    },
    Filled {
        price: u32,
        #[ts(type = "number")]
        quantity: u64,
    },
    Withdrawn {
        #[ts(type = "number")]
        quantity: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OrderEvent {
    pub order_no: OrderNo,
    pub symbol: SymbolCode,
    pub side: OrderSide,
    #[ts(type = "number")]
    pub at_ms: i64,
    pub change: OrderChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct RealizedSale {
    pub day: String,
    pub symbol: SymbolCode,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub buy_won: i64,
    #[ts(type = "number")]
    pub sell_won: i64,
    #[ts(type = "number")]
    pub fee_won: i64,
    #[ts(type = "number")]
    pub tax_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum UnservedPast {
    RefusedDay { day: String },
    ServedFrom { day: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum GatewayReply {
    Balance { balance: AccountBalance },
    Holdings { items: Vec<Holding> },
    OpenOrders { items: Vec<OpenOrder> },
    OrderAccepted { order_no: OrderNo, duplicate: bool },
    OrderSwitch { enabled: bool },
    Lease { until: LeaseUntil },
    Accounts { items: Vec<GatewayAccount>, order_switch: bool },
    BuyingPower { power: BuyingPower },
    CreditBuyingPower { power: CreditBuyingPower },
    Funds { funds: AccountFunds },
    Fills { items: Vec<Fill> },
    FillsRange {
        days: Vec<FillDay>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        unserved: Option<UnservedPast>,
    },
    OrderEvents { day: String, items: Vec<OrderEvent> },
    RealizedSales { items: Vec<RealizedSale> },
    Bars { bars: Vec<GatewayBar>, current: Option<GatewayBar>, next: Option<String>, unknown_symbol: bool },
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum GatewayErrorCode {
    NotConnected,
    KeyInUse,
    UnknownBrokerAccount,
    OrderSwitchOff,
    BadSignature,
    StaleSignature,
    IdempotencyConflict,
    RateLimited,
    TokenInvalid,
    AuthBlocked,
    AuthUncertain,
    BusinessRejected,
    BrokerUnavailable,
    Unsupported,
    UnknownPending,
    EnvelopeRejected,
    InvalidKeys,
    CellFull,
    OverCashLimit,
    NotSent,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct GatewayError {
    pub code: GatewayErrorCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub retry_at_ms: Option<i64>,
    pub manual_action_required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum GatewayOutcome {
    Ok { reply: GatewayReply },
    Err { error: GatewayError },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct GatewayResponse {
    pub id: RequestId,
    pub outcome: GatewayOutcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum AccountUpdate {
    OrderChanged {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        order_no: Option<OrderNo>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "number")]
        filled_quantity: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        order: Option<AccountUpdateOrder>,
    },
    BalanceChanged {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        holding: Option<AccountUpdateHolding>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum AccountUpdateOrderState {
    Accepted,
    Filled,
    ChangeRequested,
    Cancelled,
    Amended,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccountUpdateOrder {
    pub order_no: OrderNo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub original_order_no: Option<OrderNo>,
    pub symbol: SymbolCode,
    pub side: OrderSide,
    pub price: OrderPrice,
    pub quantity: u32,
    pub remaining_quantity: u32,
    pub state: AccountUpdateOrderState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fill_price: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fill_no: Option<String>,
    #[serde(default)]
    pub credit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccountUpdateHolding {
    pub symbol: SymbolCode,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub sellable_quantity: u64,
    pub average_price: u32,
    #[serde(default)]
    pub credit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub loan_date: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum BrokerSessionState {
    Connected,
    Reconnecting,
    AuthBlocked,
    KeyInUseElsewhere,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum BrokerRefusal {
    IpNotRegistered,
    KeyRejected,
    BrokerDown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_no_accepts_toss_opaque_ids_with_underscores_up_to_128_bytes() {
        let toss_id = "bAGzNvMOOTa5Uy0xVzYNbxDJ3Qpobwau4jDF3hyZZGWbpHm7wha8CFZc7aXVOWAl";
        assert_eq!(OrderNo::parse(toss_id).unwrap().as_str(), toss_id);
        assert_eq!(OrderNo::parse("ord_123-ABC").unwrap().as_str(), "ord_123-ABC");
        assert!(OrderNo::parse(&"a".repeat(128)).is_ok());
        assert!(OrderNo::parse(&"a".repeat(129)).is_err());
        assert!(OrderNo::parse("ord 123").is_err());
    }
}
