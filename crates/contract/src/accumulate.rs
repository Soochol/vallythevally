use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::device::{DeviceKeyFingerprint, DevicePublicKey, DeviceSignature};
use crate::envelope::BrokerKey;
use crate::gateway::{BrokerAccountRef, GatewayError, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use crate::ticket::{AccountId, CellId};
use crate::{DecodeError, SymbolCode};

pub const ACCUMULATE_RULE_ID_BYTES: std::ops::RangeInclusive<usize> = 8..=40;
pub const MIN_ACCUMULATE_AMOUNT_WON: u64 = 1_000;
pub const MAX_ACCUMULATE_AMOUNT_WON: u64 = 100_000_000;
pub const MAX_ACCUMULATE_SHARES: u32 = 100_000;
pub const ACCUMULATE_FIRST_MINUTE: u16 = 9 * 60 + 5;
pub const ACCUMULATE_LAST_MINUTE: u16 = 15 * 60 + 15;
pub const MAX_ACCUMULATE_RULE_LIFETIME_MS: i64 = 366 * 24 * 60 * 60 * 1000;
pub const MAX_MONTH_DAY: u8 = 28;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, export_to = "contract/", type = "string")]
pub struct AccumulateRuleId(String);

impl AccumulateRuleId {
    pub fn parse(text: &str) -> Result<AccumulateRuleId, DecodeError> {
        let valid = ACCUMULATE_RULE_ID_BYTES.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if valid { Ok(AccumulateRuleId(text.to_owned())) } else { Err(DecodeError::BadText { field: "ruleId" }) }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for AccumulateRuleId {
    type Error = DecodeError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        AccumulateRuleId::parse(&value)
    }
}

impl From<AccumulateRuleId> for String {
    fn from(value: AccumulateRuleId) -> Self {
        value.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum AccumulateBasis {
    Amount {
        #[ts(type = "number")]
        won: u64,
    },
    Quantity { shares: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum AccumulateCycle {
    Daily,
    Weekly { weekdays: u8 },
    Monthly { day: Option<u8> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum AccumulateOrderKind {
    Market,
    LimitCurrent,
    BestLimit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct AccumulateRule {
    pub id: AccumulateRuleId,
    pub target: BrokerAccountRef,
    pub symbol: SymbolCode,
    pub basis: AccumulateBasis,
    pub cycle: AccumulateCycle,
    pub at_minute: u16,
    pub order_kind: AccumulateOrderKind,
    #[ts(type = "number | null")]
    pub price_cap_won: Option<u64>,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccumulateRuleError {
    AmountOutOfRange,
    QuantityOutOfRange,
    NoWeekday,
    BadMonthDay,
    MinuteOutOfRange,
    ZeroPriceCap,
    BadExpiry,
    WrongId,
    UnknownDeviceKey,
    BadSignature,
}

impl AccumulateRuleError {
    pub fn message(self) -> &'static str {
        match self {
            AccumulateRuleError::AmountOutOfRange => "회당 금액은 1,000원 이상 1억 원 이하입니다",
            AccumulateRuleError::QuantityOutOfRange => "회당 수량은 1주 이상 100,000주 이하입니다",
            AccumulateRuleError::NoWeekday => "매주 실행은 요일을 하나 이상 골라야 합니다",
            AccumulateRuleError::BadMonthDay => "매월 실행일은 1~28일 또는 말일입니다",
            AccumulateRuleError::MinuteOutOfRange => "실행 시각은 09:05~15:15입니다",
            AccumulateRuleError::ZeroPriceCap => "상한가는 0보다 커야 합니다",
            AccumulateRuleError::BadExpiry => "만료는 서명 뒤 366일 안이어야 합니다",
            AccumulateRuleError::WrongId => "규칙 id가 문서 id와 다릅니다",
            AccumulateRuleError::UnknownDeviceKey => "이 계정에 등록되지 않은 기기 키로 서명했습니다",
            AccumulateRuleError::BadSignature => "규칙 서명이 맞지 않습니다",
        }
    }
}

const WEEKDAY_BITS: u8 = 0b0001_1111;

impl AccumulateRule {
    pub fn check(&self, signed_at_ms: i64) -> Result<(), AccumulateRuleError> {
        match self.basis {
            AccumulateBasis::Amount { won } if !(MIN_ACCUMULATE_AMOUNT_WON..=MAX_ACCUMULATE_AMOUNT_WON).contains(&won) => return Err(AccumulateRuleError::AmountOutOfRange),
            AccumulateBasis::Quantity { shares } if !(1..=MAX_ACCUMULATE_SHARES).contains(&shares) => return Err(AccumulateRuleError::QuantityOutOfRange),
            _ => {}
        }
        match self.cycle {
            AccumulateCycle::Weekly { weekdays } if weekdays == 0 || weekdays & !WEEKDAY_BITS != 0 => return Err(AccumulateRuleError::NoWeekday),
            AccumulateCycle::Monthly { day: Some(day) } if !(1..=MAX_MONTH_DAY).contains(&day) => return Err(AccumulateRuleError::BadMonthDay),
            _ => {}
        }
        if !(ACCUMULATE_FIRST_MINUTE..=ACCUMULATE_LAST_MINUTE).contains(&self.at_minute) {
            return Err(AccumulateRuleError::MinuteOutOfRange);
        }
        if self.price_cap_won == Some(0) {
            return Err(AccumulateRuleError::ZeroPriceCap);
        }
        let lifetime = self.expires_at_ms.checked_sub(signed_at_ms);
        if signed_at_ms <= 0 || lifetime.is_none_or(|lifetime| lifetime <= 0 || lifetime > MAX_ACCUMULATE_RULE_LIFETIME_MS) {
            return Err(AccumulateRuleError::BadExpiry);
        }
        Ok(())
    }

    pub fn signing_input(&self, signed_at_ms: i64) -> String {
        let mut out = format!("tikk-accumulate-rule-v1\n{}\n{}\n{}\n{}\n", self.id.as_str(), self.target.broker.label(), self.target.broker_account.as_str(), self.symbol.as_str());
        let _ = match self.basis {
            AccumulateBasis::Amount { won } => writeln!(out, "amount\n{won}"),
            AccumulateBasis::Quantity { shares } => writeln!(out, "quantity\n{shares}"),
        };
        let _ = match self.cycle {
            AccumulateCycle::Daily => writeln!(out, "daily"),
            AccumulateCycle::Weekly { weekdays } => writeln!(out, "weekly\n{weekdays}"),
            AccumulateCycle::Monthly { day: Some(day) } => writeln!(out, "monthly\n{day}"),
            AccumulateCycle::Monthly { day: None } => writeln!(out, "monthly\nlast"),
        };
        let order_kind = match self.order_kind {
            AccumulateOrderKind::Market => "market",
            AccumulateOrderKind::LimitCurrent => "limit_current",
            AccumulateOrderKind::BestLimit => "best_limit",
        };
        let cap = self.price_cap_won.map_or_else(|| "none".to_owned(), |cap| cap.to_string());
        let _ = write!(out, "{}\n{order_kind}\n{cap}\n{}\n{signed_at_ms}", self.at_minute, self.expires_at_ms);
        out
    }

    pub fn active_at(&self, now_ms: i64) -> bool {
        now_ms < self.expires_at_ms
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct SignedAccumulateRule {
    pub rule: AccumulateRule,
    #[ts(type = "string")]
    pub device_key: DeviceKeyFingerprint,
    #[ts(type = "number")]
    pub signed_at_ms: i64,
    #[ts(type = "string")]
    pub signature: DeviceSignature,
}

impl SignedAccumulateRule {
    pub fn signing_input(&self) -> String {
        self.rule.signing_input(self.signed_at_ms)
    }

    #[cfg(feature = "sign")]
    pub fn verify(&self, key: &DevicePublicKey) -> Result<(), AccumulateRuleError> {
        self.rule.check(self.signed_at_ms)?;
        if key.fingerprint() != self.device_key {
            return Err(AccumulateRuleError::UnknownDeviceKey);
        }
        if !key.verify(self.signing_input().as_bytes(), &self.signature) {
            return Err(AccumulateRuleError::BadSignature);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct AccumulatePlan {
    pub quantity: u32,
    pub price: OrderPrice,
    #[ts(type = "number")]
    pub reference_price_won: u64,
    pub venue: OrderVenue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum AccumulateSkip {
    NoLease,
    NoQuote,
    Missed,
    OrderSwitchOff,
    RuleExpired,
    BadRule,
    OutOfRange,
    CellsFull,
}

impl AccumulateRule {
    pub fn order_for(&self, plan: &AccumulatePlan) -> Result<OrderCommand, AccumulateSkip> {
        let limit = match (self.order_kind, plan.price) {
            (AccumulateOrderKind::Market, OrderPrice::Market) | (AccumulateOrderKind::BestLimit, OrderPrice::BestLimit) => None,
            (AccumulateOrderKind::LimitCurrent, OrderPrice::Limit { price }) if price > 0 => Some(u64::from(price)),
            _ => return Err(AccumulateSkip::OutOfRange),
        };
        let unit = limit.unwrap_or(0).max(plan.reference_price_won);
        let capped = self.price_cap_won.is_none_or(|cap| unit <= cap);
        let within = match self.basis {
            AccumulateBasis::Amount { won } => u64::from(plan.quantity).checked_mul(unit).is_some_and(|cost| cost <= won),
            AccumulateBasis::Quantity { shares } => plan.quantity <= shares,
        };
        if plan.quantity == 0 || plan.reference_price_won == 0 || !capped || !within {
            return Err(AccumulateSkip::OutOfRange);
        }
        Ok(OrderCommand::Place { target: self.target.clone(), symbol: self.symbol.clone(), side: OrderSide::Buy, venue: plan.venue, price: plan.price, quantity: plan.quantity })
    }

    pub fn run_key(&self, run_date: &str) -> Option<IdempotencyKey> {
        IdempotencyKey::parse(&format!("acc-{}-{run_date}", self.id.as_str())).ok()
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LeaseBundle {
    pub keys: Vec<BrokerKey>,
    pub order_allowed: bool,
}

impl std::fmt::Debug for LeaseBundle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LeaseBundle").field("keys", &self.keys.len()).field("order_allowed", &self.order_allowed).finish()
    }
}

#[cfg(feature = "sign")]
impl LeaseBundle {
    pub fn valid(&self) -> bool {
        crate::envelope::validate_keys(&self.keys).is_ok()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct AccumulateRunRequest {
    #[ts(type = "string")]
    pub account: AccountId,
    pub cell: CellId,
    #[ts(type = "string")]
    pub device_key: DevicePublicKey,
    pub lease: String,
    pub rule: SignedAccumulateRule,
    pub plan: AccumulatePlan,
    pub run_date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum AccumulateRunReply {
    Accepted { order_no: OrderNo, duplicate: bool },
    Skipped { reason: AccumulateSkip },
    Refused { error: GatewayError },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct AccumulateLeaseGrant {
    pub envelope: String,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccumulateLeaseView {
    #[ts(type = "number")]
    pub expires_at_ms: i64,
    #[ts(type = "string")]
    pub device_key: DeviceKeyFingerprint,
    #[ts(type = "number")]
    pub granted_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct AccumulateRunRecord {
    pub rule_id: AccumulateRuleId,
    pub run_date: String,
    #[ts(type = "number")]
    pub at_ms: i64,
    pub reply: AccumulateRunReply,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatewayRevoke {
    pub account: AccountId,
}
