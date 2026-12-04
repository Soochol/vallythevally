use crate::clock::Clock;
use crate::store::Store;
use crate::store::ai::{AiAdmission, AiCharge, AiDay, AiHold, AiLimits, AiOutcome, AiQuotaKey, AiRefusal, AiQuotaScope, AiReserveRequest, AiSpend, AiSpent, AiUsage};
use domain::KstTime;
use futures_util::future::BoxFuture;
use server::script_assist::ledger::{Admission, AssistLedger, AttemptOutcome, BudgetState, Charge, Hold, LedgerFailure, QuotaKey, QuotaScope, Refusal, ReservationId, Spend};
use server::script_assist::usage::{AssistLimits, AssistSpent, AssistUsage};
use std::sync::Arc;

#[derive(Debug, Clone, Copy)]
pub struct Budget {
    pub daily_micros: i64,
    pub warn_percent: i64,
}

pub struct StoreLedger {
    store: Store,
    clock: Arc<dyn Clock>,
    defaults: AiLimits,
    budget: Budget,
}

fn failure(error: impl std::fmt::Display) -> LedgerFailure {
    LedgerFailure(error.to_string())
}

pub fn quota_key_text(key: AiQuotaKey) -> QuotaKey {
    QuotaKey::new(key.as_bytes().iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn parse_quota_key(key: &QuotaKey) -> Result<AiQuotaKey, LedgerFailure> {
    let text = key.as_str();
    let mut bytes = [0u8; 32];
    if text.len() != 64 || !text.is_ascii() {
        return Err(failure("AI 한도 키 형식이 맞지 않습니다"));
    }
    for (index, slot) in bytes.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).map_err(failure)?;
    }
    Ok(AiQuotaKey::from_bytes(bytes))
}

fn saturating(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
}

fn signed(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

impl StoreLedger {
    pub fn new(store: Store, clock: Arc<dyn Clock>, defaults: AiLimits, budget: Budget) -> StoreLedger {
        StoreLedger { store, clock, defaults, budget }
    }

    fn assist_limits(&self) -> AssistLimits {
        AssistLimits { day_calls: saturating(self.defaults.day_calls), month_calls: saturating(self.defaults.month_calls), day_tokens: saturating(self.defaults.day_tokens), month_tokens: saturating(self.defaults.month_tokens) }
    }

    fn usage_of(&self, usage: AiUsage) -> AssistUsage {
        let AiUsage { day: AiSpent { calls: day_calls, tokens: day_tokens, .. }, month: AiSpent { calls: month_calls, tokens: month_tokens, .. } } = usage;
        AssistUsage {
            spent: AssistSpent { day_calls: saturating(day_calls), month_calls: saturating(month_calls), day_tokens: saturating(day_tokens), month_tokens: saturating(month_tokens) },
            limits: self.assist_limits(),
        }
    }
}

fn kst(ms: i64) -> KstTime {
    KstTime::from_unix(ms.div_euclid(1000) + i64::from(ms.rem_euclid(1000) > 0))
}

fn refusal_of(refusal: AiRefusal, now_ms: i64) -> Refusal {
    let day = AiDay::of(now_ms);
    match refusal {
        AiRefusal::InFlight => Refusal::InFlight,
        AiRefusal::TooSoon { retry_at_ms } => Refusal::TooSoon { retry_at: kst(retry_at_ms) },
        AiRefusal::Quota(scope) => {
            let (scope, until) = match scope {
                AiQuotaScope::DayCalls => (QuotaScope::DayCalls, day.next_start_ms()),
                AiQuotaScope::DayTokens => (QuotaScope::DayTokens, day.next_start_ms()),
                AiQuotaScope::MonthCalls => (QuotaScope::MonthCalls, day.next_month_start_ms()),
                AiQuotaScope::MonthTokens => (QuotaScope::MonthTokens, day.next_month_start_ms()),
            };
            Refusal::Quota { scope, retry_at: kst(until) }
        }
        AiRefusal::Budget => Refusal::Budget { retry_at: kst(day.next_start_ms()) },
        AiRefusal::Blocked => Refusal::Blocked,
    }
}

fn outcome_of(outcome: AttemptOutcome) -> AiOutcome {
    match outcome {
        AttemptOutcome::Compiled => AiOutcome::Compiled,
        AttemptOutcome::CompileFailed => AiOutcome::CompileFailed,
        AttemptOutcome::Refused => AiOutcome::Refused,
        AttemptOutcome::Cut => AiOutcome::Cut,
        AttemptOutcome::Unreadable => AiOutcome::Unreadable,
        AttemptOutcome::UpstreamError => AiOutcome::UpstreamError,
        AttemptOutcome::Timeout => AiOutcome::Timeout,
        AttemptOutcome::Cancelled => AiOutcome::Cancelled,
    }
}

fn spend_of(spend: Spend) -> AiSpend {
    let charge = match spend.charge {
        Charge::Actual { tokens, micros } => AiCharge::Actual { input: signed(tokens.input), cache_read: signed(tokens.cache_read), cache_write: signed(tokens.cache_write), output: signed(tokens.output), cost_micros: signed(micros) },
        Charge::AsHeld => AiCharge::AsHeld,
    };
    AiSpend { model: spend.model, charge, outcome: outcome_of(spend.outcome), attempt: spend.attempt, latency_ms: spend.latency_ms, upstream_status: spend.upstream_status }
}

impl AssistLedger for StoreLedger {
    fn usage<'a>(&'a self, key: &'a QuotaKey, now: KstTime) -> BoxFuture<'a, Result<AssistUsage, LedgerFailure>> {
        Box::pin(async move {
            let usage = self.store.ai_usage(parse_quota_key(key)?, now.unix() * 1000).await.map_err(failure)?;
            Ok(self.usage_of(usage))
        })
    }

    fn reserve<'a>(&'a self, key: &'a QuotaKey, hold: Hold, _now: KstTime) -> BoxFuture<'a, Result<Admission, LedgerFailure>> {
        Box::pin(async move {
            let now_ms = self.clock.now_ms();
            let request = AiReserveRequest { key: parse_quota_key(key)?, now_ms, hold: AiHold { tokens: signed(hold.tokens), micros: signed(hold.micros) }, defaults: self.defaults, budget_micros: self.budget.daily_micros };
            Ok(match self.store.ai_reserve(request).await.map_err(failure)? {
                AiAdmission::Held { reservation, usage } => Admission::Held { reservation: ReservationId(reservation), usage: self.usage_of(usage) },
                AiAdmission::Refused(refusal) => Admission::Refused(refusal_of(refusal, now_ms)),
            })
        })
    }

    fn settle<'a>(&'a self, reservation: ReservationId, spend: Spend, _now: KstTime) -> BoxFuture<'a, Result<(), LedgerFailure>> {
        Box::pin(async move {
            let now_ms = self.clock.now_ms();
            self.store.ai_settle(reservation.0, spend_of(spend), now_ms).await.map_err(failure)?;
            if self.store.ai_claim_budget_alert(now_ms, self.budget.warn_percent, self.budget.daily_micros).await.map_err(failure)? {
                tracing::warn!(percent = self.budget.warn_percent, budget_micros = self.budget.daily_micros, "AI 보조 하루 예산이 경고 비율에 닿았습니다");
            }
            Ok(())
        })
    }

    fn budget_state<'a>(&'a self, now: KstTime) -> BoxFuture<'a, Result<BudgetState, LedgerFailure>> {
        Box::pin(async move {
            let now_ms = now.unix() * 1000;
            let spent = self.store.ai_budget(now_ms).await.map_err(failure)?;
            if spent.cost_micros + spent.held_micros >= self.budget.daily_micros {
                return Ok(BudgetState::Exhausted { retry_at: kst(AiDay::of(now_ms).next_start_ms()) });
            }
            Ok(BudgetState::Open)
        })
    }
}
