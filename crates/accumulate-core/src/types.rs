use std::num::NonZeroU64;

use contract::SymbolCode;
use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateOrderKind, AccumulateRule, AccumulateRuleId, AccumulateSkip};
use domain::{TimeOfDay, Weekday};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Won(pub u64);

impl Won {
    pub const ZERO: Won = Won(0);
    pub const MIN_RULE_AMOUNT: Won = Won(1_000);
    pub const DEFAULT_DAILY_LIMIT: Won = Won(1_000_000);

    pub const fn new(value: u64) -> Won {
        Won(value)
    }

    pub const fn get(self) -> u64 {
        self.0
    }

    pub const fn checked_add(self, rhs: Won) -> Option<Won> {
        match self.0.checked_add(rhs.0) {
            Some(value) => Some(Won(value)),
            None => None,
        }
    }

    pub const fn saturating_add(self, rhs: Won) -> Won {
        Won(self.0.saturating_add(rhs.0))
    }

    pub const fn saturating_sub(self, rhs: Won) -> Won {
        Won(self.0.saturating_sub(rhs.0))
    }

    pub const fn checked_mul(self, factor: u64) -> Option<Won> {
        match self.0.checked_mul(factor) {
            Some(value) => Some(Won(value)),
            None => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub struct AtMinute(u16);

impl AtMinute {
    pub const MIN: u16 = 9 * 60 + 5;
    pub const MAX: u16 = 15 * 60 + 15;
    pub const DEFAULT: AtMinute = AtMinute(Self::MIN);

    pub const fn new(minutes: u16) -> Option<AtMinute> {
        if minutes >= Self::MIN && minutes <= Self::MAX { Some(AtMinute(minutes)) } else { None }
    }

    pub const fn from_hm(hour: u8, minute: u8) -> Option<AtMinute> {
        if hour > 23 || minute > 59 {
            return None;
        }
        Self::new((hour as u16) * 60 + (minute as u16))
    }

    pub const fn minutes(self) -> u16 {
        self.0
    }

    pub const fn hour(self) -> u8 {
        (self.0 / 60) as u8
    }

    pub const fn minute(self) -> u8 {
        (self.0 % 60) as u8
    }

    pub fn time_of_day(self) -> TimeOfDay {
        TimeOfDay::hms(u32::from(self.hour()), u32::from(self.minute()), 0).expect("545..=915는 유효한 시각이다")
    }
}

impl Default for AtMinute {
    fn default() -> Self {
        Self::DEFAULT
    }
}

impl TryFrom<u16> for AtMinute {
    type Error = &'static str;

    fn try_from(value: u16) -> Result<Self, Self::Error> {
        AtMinute::new(value).ok_or("실행 시각은 09:05~15:15 범위여야 합니다")
    }
}

impl From<AtMinute> for u16 {
    fn from(value: AtMinute) -> Self {
        value.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct Weekdays(u8);

impl Weekdays {
    pub const MON: u8 = 1 << 0;
    pub const TUE: u8 = 1 << 1;
    pub const WED: u8 = 1 << 2;
    pub const THU: u8 = 1 << 3;
    pub const FRI: u8 = 1 << 4;
    pub const ALL: u8 = Self::MON | Self::TUE | Self::WED | Self::THU | Self::FRI;

    pub const fn from_bits(bits: u8) -> Option<Weekdays> {
        if bits == 0 || (bits & !Self::ALL) != 0 { None } else { Some(Weekdays(bits)) }
    }

    pub fn from_weekdays(days: &[Weekday]) -> Option<Weekdays> {
        let mut bits = 0u8;
        for day in days {
            bits |= Self::bit_of(*day)?;
        }
        Self::from_bits(bits)
    }

    pub const fn bits(self) -> u8 {
        self.0
    }

    pub const fn contains(self, day: Weekday) -> bool {
        match Self::bit_of(day) {
            Some(bit) => (self.0 & bit) != 0,
            None => false,
        }
    }

    pub fn to_weekdays(self) -> Vec<Weekday> {
        [Weekday::Mon, Weekday::Tue, Weekday::Wed, Weekday::Thu, Weekday::Fri]
            .into_iter()
            .filter(|day| self.contains(*day))
            .collect()
    }

    const fn bit_of(day: Weekday) -> Option<u8> {
        match day {
            Weekday::Mon => Some(Self::MON),
            Weekday::Tue => Some(Self::TUE),
            Weekday::Wed => Some(Self::WED),
            Weekday::Thu => Some(Self::THU),
            Weekday::Fri => Some(Self::FRI),
            Weekday::Sat | Weekday::Sun => None,
        }
    }
}

impl TryFrom<u8> for Weekdays {
    type Error = &'static str;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        Weekdays::from_bits(value).ok_or("요일 비트가 올바르지 않습니다")
    }
}

impl From<Weekdays> for u8 {
    fn from(value: Weekdays) -> Self {
        value.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct DayOfMonth(u8);

impl DayOfMonth {
    pub const MIN: u8 = 1;
    pub const MAX: u8 = 28;

    pub const fn new(day: u8) -> Option<DayOfMonth> {
        if day >= Self::MIN && day <= Self::MAX { Some(DayOfMonth(day)) } else { None }
    }

    pub const fn get(self) -> u8 {
        self.0
    }
}

impl TryFrom<u8> for DayOfMonth {
    type Error = &'static str;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        DayOfMonth::new(value).ok_or("매월 실행일은 1~28일이어야 합니다")
    }
}

impl From<DayOfMonth> for u8 {
    fn from(value: DayOfMonth) -> Self {
        value.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind", content = "day")]
pub enum MonthDay {
    Day(DayOfMonth),
    Last,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Cycle {
    Daily,
    Weekly { weekdays: Weekdays },
    Monthly { day: MonthDay },
}

impl Cycle {
    pub const fn from_contract(cycle: AccumulateCycle) -> Option<Cycle> {
        match cycle {
            AccumulateCycle::Daily => Some(Cycle::Daily),
            AccumulateCycle::Weekly { weekdays } => match Weekdays::from_bits(weekdays) {
                Some(valid) => Some(Cycle::Weekly { weekdays: valid }),
                None => None,
            },
            AccumulateCycle::Monthly { day: Some(day) } => match DayOfMonth::new(day) {
                Some(valid) => Some(Cycle::Monthly { day: MonthDay::Day(valid) }),
                None => None,
            },
            AccumulateCycle::Monthly { day: None } => Some(Cycle::Monthly { day: MonthDay::Last }),
        }
    }

    pub const fn to_contract(self) -> AccumulateCycle {
        match self {
            Cycle::Daily => AccumulateCycle::Daily,
            Cycle::Weekly { weekdays } => AccumulateCycle::Weekly { weekdays: weekdays.bits() },
            Cycle::Monthly { day: MonthDay::Day(day) } => AccumulateCycle::Monthly { day: Some(day.get()) },
            Cycle::Monthly { day: MonthDay::Last } => AccumulateCycle::Monthly { day: None },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Basis {
    Amount { won: Won },
    Quantity { shares: NonZeroU64 },
}

impl Basis {
    pub const fn amount(won: Won) -> Option<Basis> {
        if won.get() >= Won::MIN_RULE_AMOUNT.get() { Some(Basis::Amount { won }) } else { None }
    }

    pub const fn from_contract(basis: AccumulateBasis) -> Option<Basis> {
        match basis {
            AccumulateBasis::Amount { won } => Self::amount(Won::new(won)),
            AccumulateBasis::Quantity { shares } => match NonZeroU64::new(shares as u64) {
                Some(qty) => Some(Basis::Quantity { shares: qty }),
                None => None,
            },
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleMode {
    #[default]
    DryRun,
    Live,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderKind {
    #[default]
    Market,
    LimitCurrent,
    BestLimit,
}

impl From<AccumulateOrderKind> for OrderKind {
    fn from(value: AccumulateOrderKind) -> Self {
        match value {
            AccumulateOrderKind::Market => OrderKind::Market,
            AccumulateOrderKind::LimitCurrent => OrderKind::LimitCurrent,
            AccumulateOrderKind::BestLimit => OrderKind::BestLimit,
        }
    }
}

impl From<OrderKind> for AccumulateOrderKind {
    fn from(value: OrderKind) -> Self {
        match value {
            OrderKind::Market => AccumulateOrderKind::Market,
            OrderKind::LimitCurrent => AccumulateOrderKind::LimitCurrent,
            OrderKind::BestLimit => AccumulateOrderKind::BestLimit,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    Paused,
    AccountUnavailable,
    Halted,
    ViActive,
    NoPrice,
    OverPriceCap,
    UnderOneShare,
    OverDailyLimit,
    NeedsConfirmation,
    InsufficientCash,
    Unfilled,
    Missed,
    BrokerRejected,
    UnknownOutcome,
}

impl SkipReason {
    pub const fn to_contract_skip(self) -> AccumulateSkip {
        match self {
            SkipReason::NoPrice => AccumulateSkip::NoQuote,
            SkipReason::Missed => AccumulateSkip::Missed,
            SkipReason::AccountUnavailable | SkipReason::Paused => AccumulateSkip::OrderSwitchOff,
            SkipReason::Halted
            | SkipReason::ViActive
            | SkipReason::OverPriceCap
            | SkipReason::UnderOneShare
            | SkipReason::OverDailyLimit
            | SkipReason::NeedsConfirmation
            | SkipReason::InsufficientCash
            | SkipReason::Unfilled
            | SkipReason::BrokerRejected
            | SkipReason::UnknownOutcome => AccumulateSkip::OutOfRange,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccumulateSettings {
    pub paused: bool,
    pub daily_limit_won: Won,
}

impl Default for AccumulateSettings {
    fn default() -> Self {
        AccumulateSettings { paused: false, daily_limit_won: Won::DEFAULT_DAILY_LIMIT }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleConfig {
    pub id: AccumulateRuleId,
    pub symbol: SymbolCode,
    pub mode: RuleMode,
    pub basis: Basis,
    pub carry_enabled: bool,
    pub carry_won: Won,
    pub cycle: Cycle,
    pub at_minute: AtMinute,
    pub order_kind: OrderKind,
    pub price_cap_won: Option<Won>,
    pub enabled: bool,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
}

impl RuleConfig {
    pub fn from_contract(rule: &AccumulateRule, signed_at_ms: i64, mode: RuleMode) -> Option<RuleConfig> {
        let basis = Basis::from_contract(rule.basis)?;
        let cycle = Cycle::from_contract(rule.cycle)?;
        let at_minute = AtMinute::new(rule.at_minute)?;
        if rule.price_cap_won == Some(0) {
            return None;
        }
        Some(RuleConfig {
            id: rule.id.clone(),
            symbol: rule.symbol.clone(),
            mode,
            basis,
            carry_enabled: false,
            carry_won: Won::ZERO,
            cycle,
            at_minute,
            order_kind: OrderKind::from(rule.order_kind),
            price_cap_won: rule.price_cap_won.map(Won::new),
            enabled: true,
            created_at_ms: signed_at_ms,
            expires_at_ms: rule.expires_at_ms,
        })
    }

    pub const fn active_at(&self, now_ms: i64) -> bool {
        now_ms < self.expires_at_ms
    }

    pub const fn budget_won(&self) -> Won {
        match self.basis {
            Basis::Amount { won } => {
                if self.carry_enabled {
                    won.saturating_add(self.carry_won)
                } else {
                    won
                }
            }
            Basis::Quantity { .. } => Won::ZERO,
        }
    }
}

#[cfg(test)]
mod tests {
    use contract::Broker;
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef};

    use super::*;

    fn sample_contract_rule() -> AccumulateRule {
        AccumulateRule {
            id: AccumulateRuleId::parse("rule-0001").unwrap(),
            target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1234567890").unwrap() },
            symbol: SymbolCode::parse("005930").unwrap(),
            basis: AccumulateBasis::Amount { won: 150_000 },
            cycle: AccumulateCycle::Weekly { weekdays: Weekdays::MON | Weekdays::FRI },
            at_minute: 9 * 60 + 30,
            order_kind: AccumulateOrderKind::LimitCurrent,
            price_cap_won: Some(80_000),
            expires_at_ms: 2_000_000_000_000,
        }
    }

    #[test]
    fn validated_primitives_reject_out_of_range_values() {
        assert!(AtMinute::new(9 * 60 + 4).is_none());
        assert!(AtMinute::new(9 * 60 + 5).is_some());
        assert!(AtMinute::new(15 * 60 + 15).is_some());
        assert!(AtMinute::new(15 * 60 + 16).is_none());
        assert!(Weekdays::from_bits(0).is_none());
        assert!(Weekdays::from_bits(1 << 5).is_none());
        assert!(Weekdays::from_weekdays(&[Weekday::Sat]).is_none());
        assert!(DayOfMonth::new(0).is_none());
        assert!(DayOfMonth::new(29).is_none());
        assert!(Basis::amount(Won(999)).is_none());
        assert!(Basis::amount(Won(1_000)).is_some());
    }

    #[test]
    fn contract_rule_converts_and_round_trips_json() {
        let contract_rule = sample_contract_rule();
        let config = RuleConfig::from_contract(&contract_rule, 1_000, RuleMode::Live).unwrap();
        assert_eq!(config.cycle.to_contract(), contract_rule.cycle);
        assert_eq!(config.at_minute.minutes(), 9 * 60 + 30);
        assert_eq!(config.price_cap_won, Some(Won(80_000)));
        assert!(config.active_at(1_999_999_999_999));
        assert!(!config.active_at(2_000_000_000_000));

        let encoded = serde_json::to_string(&config).unwrap();
        let decoded: RuleConfig = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, config);

        let zero_cap = AccumulateRule { price_cap_won: Some(0), ..contract_rule };
        assert!(RuleConfig::from_contract(&zero_cap, 1_000, RuleMode::Live).is_none());
    }
}
