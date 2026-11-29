use std::num::NonZeroU64;

use domain::{KstDate, StockCode, TimeOfDay, Weekday};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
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
            Some(v) => Some(Won(v)),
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
            Some(v) => Some(Won(v)),
            None => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MonthDay {
    Day(DayOfMonth),
    Last,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cycle {
    Daily,
    Weekly(Weekdays),
    Monthly(MonthDay),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Basis {
    Amount(Won),
    Quantity(NonZeroU64),
}

impl Basis {
    pub const fn amount(won: Won) -> Option<Basis> {
        if won.get() >= Won::MIN_RULE_AMOUNT.get() { Some(Basis::Amount(won)) } else { None }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum RuleMode {
    #[default]
    DryRun,
    Live,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum OrderKind {
    #[default]
    Market,
    LimitCurrent,
    BestLimit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RunTrigger {
    Scheduled,
    Manual,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Outcome {
    Pending,
    Filled,
    DryRun,
    Skipped,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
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
    LiveNotReady,
    BrokerRejected,
    UnknownOutcome,
}

impl SkipReason {
    pub const fn should_notify(self) -> bool {
        matches!(
            self,
            SkipReason::AccountUnavailable
                | SkipReason::Halted
                | SkipReason::ViActive
                | SkipReason::InsufficientCash
                | SkipReason::UnknownOutcome
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccumulateSettings {
    pub paused: bool,
    pub daily_limit_won: Won,
    pub updated_at: i64,
}

impl Default for AccumulateSettings {
    fn default() -> Self {
        AccumulateSettings { paused: false, daily_limit_won: Won::DEFAULT_DAILY_LIMIT, updated_at: 0 }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccumulateRule {
    pub id: String,
    pub code: StockCode,
    pub account_ref: String,
    pub mode: RuleMode,
    pub basis: Basis,
    pub carry_enabled: bool,
    pub carry_won: Won,
    pub cycle: Cycle,
    pub at_minute: AtMinute,
    pub order_kind: OrderKind,
    pub price_cap_won: Option<Won>,
    pub enabled: bool,
    pub total_quantity: u64,
    pub total_cost_won: Won,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccumulateRun {
    pub id: i64,
    pub rule_id: String,
    pub trading_day: KstDate,
    pub trigger: RunTrigger,
    pub outcome: Outcome,
    pub reason: Option<SkipReason>,
    pub code: StockCode,
    pub account_ref: String,
    pub quantity: u64,
    pub price_won: Won,
    pub amount_won: Won,
    pub filled_quantity: u64,
    pub filled_amount_won: Won,
    pub command_id: Option<String>,
    pub notified: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewRun {
    pub rule_id: String,
    pub trading_day: KstDate,
    pub trigger: RunTrigger,
    pub outcome: Outcome,
    pub reason: Option<SkipReason>,
    pub code: StockCode,
    pub account_ref: String,
    pub quantity: u64,
    pub price_won: Won,
    pub amount_won: Won,
    pub filled_quantity: u64,
    pub filled_amount_won: Won,
    pub command_id: Option<String>,
    pub notified: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunFilter {
    pub rule_id: Option<String>,
    pub outcome: Option<Outcome>,
    pub before_id: Option<i64>,
    pub limit: u32,
}
