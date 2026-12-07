use contract::session::LoginProvider;
use domain::{KstDate, KstTime};
use server::script_assist::ledger::{AttemptOutcome, Charge, Hold, Refusal, Spend};
use server::script_assist::usage::{self, AssistLimits, AssistSpent};
use server::script_assist::next_day_start;
use sha2::{Digest, Sha256};

pub const AI_RESERVATION_TTL_MS: i64 = 120_000;
pub const AI_EVENT_RETENTION_MS: i64 = 90 * 86_400_000;
pub const AI_BUDGET_RETENTION_MONTHS: i32 = 13;

pub fn kst_time(now_ms: i64) -> KstTime {
    KstTime::from_unix(now_ms.div_euclid(1000))
}

pub fn day_of(now_ms: i64) -> KstDate {
    kst_time(now_ms).kst_date()
}

pub fn day_number(day: KstDate) -> i32 {
    i32::try_from(day.days_since_epoch()).unwrap_or(i32::MAX)
}

pub fn months_back(day: KstDate, months: i32) -> KstDate {
    (0..months).fold(day.first_of_month(), |date, _| date.first_of_prev_month())
}

pub fn signed(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn saturating(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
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

#[derive(Debug, Clone, Copy)]
pub struct AiReserveRequest {
    pub key: AiQuotaKey,
    pub now_ms: i64,
    pub hold: Hold,
    pub defaults: AiLimits,
    pub budget_micros: i64,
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
    pub limits: Option<AiLimitOverride>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AiAdmission {
    Held { reservation: i64, usage: AiUsage },
    Refused(Refusal),
}

pub fn expired_spend() -> Spend {
    Spend { model: "unknown".to_owned(), charge: Charge::AsHeld, outcome: AttemptOutcome::Expired, attempt: 1, latency_ms: 0, upstream_status: None }
}

pub struct SpendAmounts {
    pub input: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub output: i64,
    pub cost_micros: i64,
}

pub fn amounts(spend: &Spend, held_tokens: i64, held_micros: i64) -> SpendAmounts {
    match spend.charge {
        Charge::Actual { tokens, micros } => SpendAmounts { input: signed(tokens.input), cache_read: signed(tokens.cache_read), cache_write: signed(tokens.cache_write), output: signed(tokens.output), cost_micros: signed(micros) },
        Charge::AsHeld => SpendAmounts { input: held_tokens, cache_read: 0, cache_write: 0, output: 0, cost_micros: held_micros },
    }
}

pub fn attempt_column(spend: &Spend) -> i16 {
    i16::from(spend.attempt.clamp(1, 3))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AiBudget {
    pub cost_micros: i64,
    pub held_micros: i64,
    pub calls: i64,
    pub alerted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DayCounters {
    pub calls: i64,
    pub tokens: i64,
    pub held_calls: i64,
    pub last_reserved_at_ms: i64,
}

pub fn assist_limits(limits: &AiLimits) -> AssistLimits {
    AssistLimits { day_calls: saturating(limits.day_calls), month_calls: saturating(limits.month_calls), day_tokens: saturating(limits.day_tokens), month_tokens: saturating(limits.month_tokens) }
}

pub fn assist_spent(day: AiSpent, month: AiSpent) -> AssistSpent {
    AssistSpent { day_calls: saturating(day.calls), month_calls: saturating(month.calls), day_tokens: saturating(day.tokens), month_tokens: saturating(month.tokens) }
}

pub fn pacing_refusal(row: &DayCounters, limits: &AiLimits, now_ms: i64) -> Option<Refusal> {
    if row.held_calls > 0 {
        return Some(Refusal::InFlight);
    }
    if row.last_reserved_at_ms > now_ms - limits.min_interval_ms {
        let retry_ms = row.last_reserved_at_ms + limits.min_interval_ms;
        return Some(Refusal::TooSoon { retry_at: KstTime::from_unix(retry_ms.div_euclid(1000) + i64::from(retry_ms.rem_euclid(1000) > 0)) });
    }
    None
}

pub fn quota_refusal(day: AiSpent, month: AiSpent, limits: &AiLimits, now_ms: i64) -> Option<Refusal> {
    usage::blocked(assist_spent(day, month), assist_limits(limits), kst_time(now_ms)).map(|blocked| Refusal::Quota { scope: blocked.scope, retry_at: blocked.until })
}

pub fn admission_refusal(row: &DayCounters, month: AiSpent, limits: &AiLimits, now_ms: i64) -> Option<Refusal> {
    pacing_refusal(row, limits, now_ms).or_else(|| quota_refusal(AiSpent { calls: row.calls, tokens: row.tokens, cost_micros: 0 }, month, limits, now_ms))
}

pub fn budget_refusal(now_ms: i64) -> Refusal {
    Refusal::Budget { retry_at: next_day_start(kst_time(now_ms)) }
}

pub fn first_row_refusal(limits: &AiLimits, hold: Hold, budget_micros: i64, now_ms: i64) -> Option<Refusal> {
    if let Some(refusal) = admission_refusal(&DayCounters::default(), AiSpent::default(), limits, now_ms) {
        return Some(refusal);
    }
    (signed(hold.micros) > budget_micros).then(|| budget_refusal(now_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use server::script_assist::ledger::QuotaScope;

    #[test]
    fn kst_days_and_months_follow_the_calendar() {
        let midnight_utc = 1_796_083_200_000_i64;
        let day = day_of(midnight_utc - 1);
        assert_eq!((day.year(), day.month(), day.day()), (2026, 12, 1));
        let before = day_of(midnight_utc - 9 * 3_600_000 - 1);
        assert_eq!((before.year(), before.month(), before.day()), (2026, 11, 30));
        assert_eq!(day_of(midnight_utc - 9 * 3_600_000), day);
        assert_eq!(months_back(day, 12), KstDate::new(2025, 12, 1).unwrap());
        assert_eq!(months_back(day, 1), KstDate::new(2026, 11, 1).unwrap());
        assert_eq!(day_number(KstDate::new(1970, 1, 1).unwrap()), 0);
    }

    #[test]
    fn the_quota_key_is_a_stable_identity_hash() {
        let a = AiQuotaKey::derive(LoginProvider::Google, "alice");
        assert_eq!(a, AiQuotaKey::derive(LoginProvider::Google, "alice"));
        assert_ne!(a, AiQuotaKey::derive(LoginProvider::Naver, "alice"));
        assert_ne!(a, AiQuotaKey::derive(LoginProvider::Google, "bob"));
        assert_eq!(a.short().len(), 8);
    }

    #[test]
    fn a_month_limit_wins_over_a_day_limit_when_both_are_spent() {
        let limits = AiLimits { day_calls: 1, month_calls: 1, day_tokens: 1_000, month_tokens: 1_000, min_interval_ms: 0 };
        let spent = AiSpent { calls: 1, tokens: 0, cost_micros: 0 };
        let refusal = quota_refusal(spent, spent, &limits, 1_796_083_200_000);
        assert!(matches!(refusal, Some(Refusal::Quota { scope: QuotaScope::MonthCalls, .. })));
    }
}
