use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, UnixSeconds};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateRuleMode {
    DryRun,
    Live,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateBasis {
    Amount,
    Quantity,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateCycle {
    Daily,
    Weekly,
    Monthly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateWeekday {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateOrderKind {
    Market,
    LimitCurrent,
    BestLimit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateRunTrigger {
    Scheduled,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateOutcome {
    Pending,
    Filled,
    DryRun,
    Skipped,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AccumulateSkipReason {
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AccumulateRule {
    pub id: String,
    pub code: String,
    pub symbol_name: Option<String>,
    pub account_ref: String,
    pub mode: AccumulateRuleMode,
    pub basis: AccumulateBasis,
    #[ts(type = "number")]
    pub amount_won: u64,
    #[ts(type = "number")]
    pub quantity: u64,
    pub carry_enabled: bool,
    #[ts(type = "number")]
    pub carry_won: u64,
    pub cycle: AccumulateCycle,
    pub weekdays: Vec<AccumulateWeekday>,
    pub month_day: Option<u8>,
    pub at_minute: u16,
    pub order_kind: AccumulateOrderKind,
    #[ts(type = "number | null")]
    pub price_cap_won: Option<u64>,
    pub enabled: bool,
    #[ts(type = "number")]
    pub total_quantity: u64,
    #[ts(type = "number")]
    pub total_cost_won: u64,
    pub next_run_at: Option<UnixSeconds>,
    pub created_at: UnixSeconds,
    pub updated_at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AccumulateRun {
    #[ts(type = "number")]
    pub id: i64,
    pub rule_id: String,
    pub trading_day: KstDate,
    pub trigger: AccumulateRunTrigger,
    pub outcome: AccumulateOutcome,
    pub reason: Option<AccumulateSkipReason>,
    pub code: String,
    pub symbol_name: Option<String>,
    pub account_ref: String,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub price_won: u64,
    #[ts(type = "number")]
    pub amount_won: u64,
    #[ts(type = "number")]
    pub filled_quantity: u64,
    #[ts(type = "number")]
    pub filled_amount_won: u64,
    pub command_id: Option<String>,
    pub notified: bool,
    pub created_at: UnixSeconds,
    pub updated_at: UnixSeconds,
}

fn default_accumulate_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AccumulateRuleInput {
    pub code: String,
    pub account_ref: String,
    #[serde(default)]
    #[ts(optional)]
    pub mode: Option<AccumulateRuleMode>,
    #[serde(default)]
    pub confirm_live: bool,
    pub basis: AccumulateBasis,
    #[serde(default)]
    #[ts(optional, type = "number")]
    pub amount_won: Option<u64>,
    #[serde(default)]
    #[ts(optional, type = "number")]
    pub quantity: Option<u64>,
    #[serde(default = "default_accumulate_true")]
    pub carry_enabled: bool,
    pub cycle: AccumulateCycle,
    #[serde(default)]
    pub weekdays: Vec<AccumulateWeekday>,
    #[serde(default)]
    pub month_day: Option<u8>,
    pub at_minute: u16,
    pub order_kind: AccumulateOrderKind,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub price_cap_won: Option<u64>,
    #[serde(default = "default_accumulate_true")]
    pub enabled: bool,
}
