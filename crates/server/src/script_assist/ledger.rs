use domain::KstTime;
use futures::future::BoxFuture;
use serde::Serialize;
use ts_rs::TS;

use super::pricing::TokenUse;
use super::usage::AssistUsage;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct QuotaKey(String);

impl QuotaKey {
    pub fn new(value: impl Into<String>) -> QuotaKey {
        QuotaKey(value.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ReservationId(pub i64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hold {
    pub tokens: u64,
    pub micros: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum QuotaScope {
    DayCalls,
    DayTokens,
    MonthCalls,
    MonthTokens,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    InFlight,
    TooSoon { retry_at: KstTime },
    Quota { scope: QuotaScope, retry_at: KstTime },
    Budget { retry_at: KstTime },
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Admission {
    Held { reservation: ReservationId, usage: AssistUsage },
    Refused(Refusal),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttemptOutcome {
    Compiled,
    CompileFailed,
    Refused,
    Cut,
    Unreadable,
    UpstreamError,
    Timeout,
    Cancelled,
    Expired,
}

impl AttemptOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            AttemptOutcome::Compiled => "compiled",
            AttemptOutcome::CompileFailed => "compile_failed",
            AttemptOutcome::Refused => "refused",
            AttemptOutcome::Cut => "cut",
            AttemptOutcome::Unreadable => "unreadable",
            AttemptOutcome::UpstreamError => "upstream_error",
            AttemptOutcome::Timeout => "timeout",
            AttemptOutcome::Cancelled => "cancelled",
            AttemptOutcome::Expired => "expired",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pacing {
    Enforced,
    Exempt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Charge {
    Actual { tokens: TokenUse, micros: u64 },
    AsHeld,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spend {
    pub model: String,
    pub charge: Charge,
    pub outcome: AttemptOutcome,
    pub attempt: u8,
    pub latency_ms: u32,
    pub upstream_status: Option<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetState {
    Open,
    Exhausted { retry_at: KstTime },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerFailure(pub String);

impl LedgerFailure {
    pub const USER_REASON: &'static str = "AI 사용량을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요";
}

impl std::fmt::Display for LedgerFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub trait AssistLedger: Send + Sync {
    fn usage<'a>(&'a self, key: &'a QuotaKey, now: KstTime) -> BoxFuture<'a, Result<AssistUsage, LedgerFailure>>;
    fn reserve<'a>(&'a self, key: &'a QuotaKey, hold: Hold, now: KstTime, pacing: Pacing) -> BoxFuture<'a, Result<Admission, LedgerFailure>>;
    fn settle<'a>(&'a self, reservation: ReservationId, spend: Spend, now: KstTime) -> BoxFuture<'a, Result<(), LedgerFailure>>;
    fn budget_state<'a>(&'a self, now: KstTime) -> BoxFuture<'a, Result<BudgetState, LedgerFailure>>;
}
