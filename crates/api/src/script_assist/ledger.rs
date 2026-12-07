use crate::clock::Clock;
use crate::store::Store;
use crate::store::ai::{AiAdmission, AiLimits, AiQuotaKey, AiReserveRequest, AiUsage, assist_limits, assist_spent, effective_limits, kst_time};
use domain::KstTime;
use futures_util::future::BoxFuture;
use server::script_assist::ledger::{Admission, AssistLedger, BudgetState, Hold, LedgerFailure, Pacing, QuotaKey, ReservationId, Spend};
use server::script_assist::next_day_start;
use server::script_assist::usage::AssistUsage;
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

impl StoreLedger {
    pub fn new(store: Store, clock: Arc<dyn Clock>, defaults: AiLimits, budget: Budget) -> StoreLedger {
        StoreLedger { store, clock, defaults, budget }
    }

    pub(crate) fn usage_of(&self, usage: AiUsage) -> AssistUsage {
        let limits = effective_limits(self.defaults, usage.limits).unwrap_or(AiLimits { day_calls: 0, month_calls: 0, day_tokens: 0, month_tokens: 0, min_interval_ms: self.defaults.min_interval_ms });
        AssistUsage { spent: assist_spent(usage.day, usage.month), limits: assist_limits(&limits) }
    }
}

impl AssistLedger for StoreLedger {
    fn usage<'a>(&'a self, key: &'a QuotaKey, now: KstTime) -> BoxFuture<'a, Result<AssistUsage, LedgerFailure>> {
        Box::pin(async move {
            let usage = self.store.ai_usage(parse_quota_key(key)?, now.unix() * 1000).await.map_err(failure)?;
            Ok(self.usage_of(usage))
        })
    }

    fn reserve<'a>(&'a self, key: &'a QuotaKey, hold: Hold, _now: KstTime, pacing: Pacing) -> BoxFuture<'a, Result<Admission, LedgerFailure>> {
        Box::pin(async move {
            let now_ms = self.clock.now_ms();
            let defaults = match pacing {
                Pacing::Enforced => self.defaults,
                Pacing::Exempt => AiLimits { min_interval_ms: 0, ..self.defaults },
            };
            let request = AiReserveRequest { key: parse_quota_key(key)?, now_ms, hold, defaults, budget_micros: self.budget.daily_micros };
            Ok(match self.store.ai_reserve(request).await.map_err(failure)? {
                AiAdmission::Held { reservation, usage } => Admission::Held { reservation: ReservationId(reservation), usage: self.usage_of(usage) },
                AiAdmission::Refused(refusal) => Admission::Refused(refusal),
            })
        })
    }

    fn settle<'a>(&'a self, reservation: ReservationId, spend: Spend, _now: KstTime) -> BoxFuture<'a, Result<(), LedgerFailure>> {
        Box::pin(async move {
            let now_ms = self.clock.now_ms();
            self.store.ai_settle(reservation.0, spend, now_ms).await.map_err(failure)?;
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
                return Ok(BudgetState::Exhausted { retry_at: next_day_start(kst_time(now_ms)) });
            }
            Ok(BudgetState::Open)
        })
    }
}
