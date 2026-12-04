use contract::session::LoginProvider;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const AI_RESERVATION_TTL_MS: i64 = 120_000;
pub const AI_EVENT_RETENTION_MS: i64 = 90 * DAY_MS;
pub const AI_BUDGET_RETENTION_MONTHS: i32 = 13;

const DAY_MS: i64 = 86_400_000;
const KST_OFFSET_MS: i64 = 9 * 3_600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AiDay(pub i32);

impl AiDay {
    pub fn of(now_ms: i64) -> AiDay {
        AiDay(i32::try_from((now_ms + KST_OFFSET_MS).div_euclid(DAY_MS)).unwrap_or(i32::MAX))
    }

    pub fn civil(self) -> (i32, u32, u32) {
        let shifted = i64::from(self.0) + 719_468;
        let era = shifted.div_euclid(146_097);
        let day_of_era = shifted.rem_euclid(146_097);
        let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
        let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let month_index = (5 * day_of_year + 2) / 153;
        let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
        let month = if month_index < 10 { month_index + 3 } else { month_index - 9 } as u32;
        let year = (year_of_era + era * 400 + i64::from(month <= 2)) as i32;
        (year, month, day)
    }

    pub fn from_civil(year: i32, month: u32, day: u32) -> AiDay {
        let year = i64::from(year) - i64::from(month <= 2);
        let era = year.div_euclid(400);
        let year_of_era = year.rem_euclid(400);
        let month_shifted = if month > 2 { month - 3 } else { month + 9 };
        let day_of_year = (153 * i64::from(month_shifted) + 2) / 5 + i64::from(day) - 1;
        let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
        AiDay(i32::try_from(era * 146_097 + day_of_era - 719_468).unwrap_or(i32::MAX))
    }

    pub fn month_start(self) -> AiDay {
        let (year, month, _) = self.civil();
        AiDay::from_civil(year, month, 1)
    }

    pub fn months_back(self, months: i32) -> AiDay {
        let (year, month, _) = self.civil();
        let index = year * 12 + (month as i32 - 1) - months;
        AiDay::from_civil(index.div_euclid(12), (index.rem_euclid(12) + 1) as u32, 1)
    }

    pub fn start_ms(self) -> i64 {
        i64::from(self.0) * DAY_MS - KST_OFFSET_MS
    }

    pub fn next_start_ms(self) -> i64 {
        AiDay(self.0 + 1).start_ms()
    }

    pub fn next_month_start_ms(self) -> i64 {
        let (year, month, _) = self.civil();
        let index = year * 12 + month as i32;
        AiDay::from_civil(index.div_euclid(12), (index.rem_euclid(12) + 1) as u32, 1).start_ms()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AiQuotaKey([u8; 32]);

impl std::fmt::Debug for AiQuotaKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "AiQuotaKey({})", self.short())
    }
}

impl AiQuotaKey {
    pub fn derive(provider: LoginProvider, subject: &str) -> AiQuotaKey {
        AiQuotaKey(Sha256::digest(format!("tikk-ai-quota:{}:{subject}", provider.as_str()).as_bytes()).into())
    }

    pub fn from_bytes(bytes: [u8; 32]) -> AiQuotaKey {
        AiQuotaKey(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    pub fn short(&self) -> String {
        short_hex(&self.0)
    }
}

pub(crate) fn short_hex(bytes: &[u8]) -> String {
    bytes.iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AiLimits {
    pub day_calls: i64,
    pub month_calls: i64,
    pub day_tokens: i64,
    pub month_tokens: i64,
    pub min_interval_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiTier {
    Free,
    Plus,
    Blocked,
}

impl AiTier {
    pub const fn as_str(self) -> &'static str {
        match self {
            AiTier::Free => "free",
            AiTier::Plus => "plus",
            AiTier::Blocked => "blocked",
        }
    }

    pub fn parse(text: &str) -> Option<AiTier> {
        match text {
            "free" => Some(AiTier::Free),
            "plus" => Some(AiTier::Plus),
            "blocked" => Some(AiTier::Blocked),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AiLimitOverride {
    pub tier: AiTier,
    pub day_calls: Option<i64>,
    pub month_calls: Option<i64>,
    pub day_tokens: Option<i64>,
    pub month_tokens: Option<i64>,
}

impl AiLimitOverride {
    pub const fn tier(tier: AiTier) -> AiLimitOverride {
        AiLimitOverride { tier, day_calls: None, month_calls: None, day_tokens: None, month_tokens: None }
    }
}

pub fn effective_limits(defaults: AiLimits, row: Option<AiLimitOverride>) -> Option<AiLimits> {
    let Some(row) = row else { return Some(defaults) };
    if row.tier == AiTier::Blocked {
        return None;
    }
    Some(AiLimits {
        day_calls: row.day_calls.unwrap_or(defaults.day_calls),
        month_calls: row.month_calls.unwrap_or(defaults.month_calls),
        day_tokens: row.day_tokens.unwrap_or(defaults.day_tokens),
        month_tokens: row.month_tokens.unwrap_or(defaults.month_tokens),
        min_interval_ms: defaults.min_interval_ms,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AiHold {
    pub tokens: i64,
    pub micros: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct AiReserveRequest {
    pub key: AiQuotaKey,
    pub now_ms: i64,
    pub hold: AiHold,
    pub defaults: AiLimits,
    pub budget_micros: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiQuotaScope {
    DayCalls,
    DayTokens,
    MonthCalls,
    MonthTokens,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiRefusal {
    InFlight,
    TooSoon { retry_at_ms: i64 },
    Quota(AiQuotaScope),
    Budget,
    Blocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AiSpent {
    pub calls: i64,
    pub tokens: i64,
    pub cost_micros: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AiUsage {
    pub day: AiSpent,
    pub month: AiSpent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiAdmission {
    Held { reservation: i64, usage: AiUsage },
    Refused(AiRefusal),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiOutcome {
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

impl AiOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            AiOutcome::Compiled => "compiled",
            AiOutcome::CompileFailed => "compile_failed",
            AiOutcome::Refused => "refused",
            AiOutcome::Cut => "cut",
            AiOutcome::Unreadable => "unreadable",
            AiOutcome::UpstreamError => "upstream_error",
            AiOutcome::Timeout => "timeout",
            AiOutcome::Cancelled => "cancelled",
            AiOutcome::Expired => "expired",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiCharge {
    Actual { input: i64, cache_read: i64, cache_write: i64, output: i64, cost_micros: i64 },
    AsHeld,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiSpend {
    pub model: String,
    pub charge: AiCharge,
    pub outcome: AiOutcome,
    pub attempt: u8,
    pub latency_ms: u32,
    pub upstream_status: Option<u16>,
}

impl AiSpend {
    pub fn expired() -> AiSpend {
        AiSpend { model: "unknown".to_owned(), charge: AiCharge::AsHeld, outcome: AiOutcome::Expired, attempt: 1, latency_ms: 0, upstream_status: None }
    }

    pub(crate) fn amounts(&self, held_tokens: i64, held_micros: i64) -> (i64, i64, i64, i64, i64) {
        match self.charge {
            AiCharge::Actual { input, cache_read, cache_write, output, cost_micros } => (input, cache_read, cache_write, output, cost_micros),
            AiCharge::AsHeld => (held_tokens, 0, 0, 0, held_micros),
        }
    }

    pub(crate) fn attempt_column(&self) -> i16 {
        i16::from(self.attempt.clamp(1, 3))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AiBudget {
    pub cost_micros: i64,
    pub held_micros: i64,
    pub calls: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiOpsDay {
    pub day: AiDay,
    pub calls: i64,
    pub input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub cost_micros: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiOpsTop {
    pub quota_key: String,
    pub calls: i64,
    pub cost_micros: i64,
    pub outcomes: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AiOpsSummary {
    pub days: Vec<AiOpsDay>,
    pub top: Vec<AiOpsTop>,
    pub upstream_statuses: BTreeMap<u16, i64>,
    pub latency_p50_ms: Option<i64>,
    pub latency_p95_ms: Option<i64>,
}

pub const AI_OPS_TOP: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DayCounters {
    pub calls: i64,
    pub tokens: i64,
    pub held_calls: i64,
    pub last_reserved_at_ms: i64,
}

pub fn day_refusal(row: &DayCounters, limits: &AiLimits, now_ms: i64) -> Option<AiRefusal> {
    if row.held_calls > 0 {
        return Some(AiRefusal::InFlight);
    }
    if row.last_reserved_at_ms > now_ms - limits.min_interval_ms {
        return Some(AiRefusal::TooSoon { retry_at_ms: row.last_reserved_at_ms + limits.min_interval_ms });
    }
    if row.calls + 1 > limits.day_calls {
        return Some(AiRefusal::Quota(AiQuotaScope::DayCalls));
    }
    if row.tokens >= limits.day_tokens {
        return Some(AiRefusal::Quota(AiQuotaScope::DayTokens));
    }
    None
}

pub fn month_refusal(calls: i64, tokens: i64, limits: &AiLimits) -> Option<AiRefusal> {
    if calls + 1 > limits.month_calls {
        return Some(AiRefusal::Quota(AiQuotaScope::MonthCalls));
    }
    if tokens >= limits.month_tokens {
        return Some(AiRefusal::Quota(AiQuotaScope::MonthTokens));
    }
    None
}

pub fn first_row_refusal(limits: &AiLimits, hold: AiHold, budget_micros: i64, now_ms: i64) -> Option<AiRefusal> {
    if hold.tokens < 0 || hold.micros < 0 {
        return Some(AiRefusal::Quota(AiQuotaScope::DayTokens));
    }
    if let Some(refusal) = day_refusal(&DayCounters::default(), limits, now_ms) {
        return Some(refusal);
    }
    if let Some(refusal) = month_refusal(0, 0, limits) {
        return Some(refusal);
    }
    (hold.micros > budget_micros).then_some(AiRefusal::Budget)
}

pub fn nearest_rank(sorted: &[i64], fraction_percent: usize) -> Option<i64> {
    if sorted.is_empty() {
        return None;
    }
    let rank = (sorted.len() * fraction_percent).div_ceil(100).max(1);
    Some(sorted[rank - 1])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kst_days_and_months_follow_the_calendar() {
        let midnight_utc = 1_796_083_200_000_i64;
        let day = AiDay::of(midnight_utc - 1);
        assert_eq!(day.civil(), (2026, 12, 1));
        assert_eq!(AiDay::of(midnight_utc - 9 * 3_600_000 - 1).civil(), (2026, 11, 30));
        assert_eq!(AiDay::of(midnight_utc - 9 * 3_600_000).civil(), (2026, 12, 1));
        assert_eq!(day.month_start().civil(), (2026, 12, 1));
        assert_eq!(day.months_back(12).civil(), (2025, 12, 1));
        assert_eq!(day.months_back(1).civil(), (2026, 11, 1));
        assert_eq!(AiDay::from_civil(1970, 1, 1), AiDay(0));
        assert_eq!(AiDay::of(day.next_month_start_ms()).civil(), (2027, 1, 1));
        assert_eq!(AiDay::of(day.next_start_ms()).civil(), (2026, 12, 2));
        assert_eq!(AiDay::of(day.next_start_ms() - 1), day);
    }

    #[test]
    fn the_quota_key_is_a_stable_identity_hash() {
        let a = AiQuotaKey::derive(LoginProvider::Google, "alice");
        assert_eq!(a, AiQuotaKey::derive(LoginProvider::Google, "alice"));
        assert_ne!(a, AiQuotaKey::derive(LoginProvider::Naver, "alice"));
        assert_ne!(a, AiQuotaKey::derive(LoginProvider::Google, "bob"));
        assert_eq!(a.short().len(), 8);
    }
}
