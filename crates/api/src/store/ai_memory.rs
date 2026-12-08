use super::MemoryStore;
use super::ai::{
    AI_BUDGET_RETENTION_MONTHS, AI_RESERVATION_TTL_MS, AiAdmission, AiBudget, AiLimitOverride, AiQuotaKey, AiReserveRequest, AiSpent, AiUsage, DayCounters, admission_refusal, amounts,
    budget_refusal, day_of, effective_limits, expired_spend, first_row_refusal, months_back, signed,
};
use domain::KstDate;
use server::script_assist::ledger::{Refusal, Spend};
use std::collections::{BTreeMap, HashMap};

#[derive(Default, Clone, Copy)]
struct UsageRow {
    calls: i64,
    input: i64,
    cache_read: i64,
    cache_write: i64,
    output: i64,
    cost_micros: i64,
    held_calls: i64,
    held_tokens: i64,
    held_micros: i64,
    last_reserved_at_ms: i64,
}

impl UsageRow {
    fn tokens(&self) -> i64 {
        self.input + self.cache_read + self.cache_write + self.output
    }

    fn counters(&self) -> DayCounters {
        DayCounters { calls: self.calls, tokens: self.tokens(), held_calls: self.held_calls, last_reserved_at_ms: self.last_reserved_at_ms }
    }

    fn spent(&self) -> AiSpent {
        AiSpent { calls: self.calls, tokens: self.tokens(), cost_micros: self.cost_micros }
    }
}

#[derive(Default)]
struct BudgetRow {
    calls: i64,
    cost_micros: i64,
    held_micros: i64,
    alerted_at_ms: Option<i64>,
}

struct Reservation {
    key: AiQuotaKey,
    day: KstDate,
    held_tokens: i64,
    held_micros: i64,
    expires_at_ms: i64,
}

#[derive(Default)]
pub(super) struct AiTables {
    usage: HashMap<(AiQuotaKey, KstDate), UsageRow>,
    budget: HashMap<KstDate, BudgetRow>,
    reservations: BTreeMap<i64, Reservation>,
    next_reservation: i64,
    limits: HashMap<AiQuotaKey, AiLimitOverride>,
}

impl AiTables {
    fn month_spent(&self, key: AiQuotaKey, day: KstDate) -> AiSpent {
        let mut total = AiSpent::default();
        for (row_key, row_day) in self.usage.keys() {
            if *row_key == key && *row_day >= day.first_of_month() && *row_day <= day {
                let spent = self.usage[&(*row_key, *row_day)].spent();
                total.calls += spent.calls;
                total.tokens += spent.tokens;
                total.cost_micros += spent.cost_micros;
            }
        }
        total
    }

    fn settle(&mut self, reservation: i64, spend: &Spend) -> bool {
        let Some(held) = self.reservations.remove(&reservation) else { return false };
        let spent = amounts(spend, held.held_tokens, held.held_micros);
        let (input, cache_read, cache_write, output, cost) = (spent.input, spent.cache_read, spent.cache_write, spent.output, spent.cost_micros);
        let row = self.usage.entry((held.key, held.day)).or_default();
        row.held_calls -= 1;
        row.held_tokens -= held.held_tokens;
        row.held_micros -= held.held_micros;
        row.calls += 1;
        row.input += input;
        row.cache_read += cache_read;
        row.cache_write += cache_write;
        row.output += output;
        row.cost_micros += cost;
        let budget = self.budget.entry(held.day).or_default();
        budget.held_micros -= held.held_micros;
        budget.cost_micros += cost;
        budget.calls += 1;
        true
    }
}

impl MemoryStore {
    pub fn ai_set_limits(&self, key: AiQuotaKey, limits: AiLimitOverride) {
        self.ai().limits.insert(key, limits);
    }

    pub fn ai_usage(&self, key: AiQuotaKey, now_ms: i64) -> AiUsage {
        let ai = self.ai();
        let day = day_of(now_ms);
        AiUsage { day: ai.usage.get(&(key, day)).map(UsageRow::spent).unwrap_or_default(), month: ai.month_spent(key, day), limits: ai.limits.get(&key).copied() }
    }

    pub fn ai_reserve(&self, request: AiReserveRequest) -> AiAdmission {
        let AiReserveRequest { key, now_ms, hold, defaults, budget_micros } = request;
        let (held_tokens, held_micros) = (signed(hold.tokens), signed(hold.micros));
        let day = day_of(now_ms);
        let mut ai = self.ai();
        let override_row = ai.limits.get(&key).copied();
        let Some(limits) = effective_limits(defaults, override_row) else { return AiAdmission::Refused(Refusal::Blocked) };
        if let Some(refusal) = first_row_refusal(&limits, hold, budget_micros, now_ms) {
            return AiAdmission::Refused(refusal);
        }
        let counters = ai.usage.get(&(key, day)).map(UsageRow::counters).unwrap_or_default();
        let month = ai.month_spent(key, day);
        if let Some(refusal) = admission_refusal(&counters, month, &limits, now_ms) {
            return AiAdmission::Refused(refusal);
        }
        let budget = ai.budget.entry(day).or_default();
        if budget.cost_micros + budget.held_micros + held_micros > budget_micros {
            return AiAdmission::Refused(budget_refusal(now_ms));
        }
        budget.held_micros += held_micros;
        let row = ai.usage.entry((key, day)).or_default();
        row.held_calls += 1;
        row.held_tokens += held_tokens;
        row.held_micros += held_micros;
        row.last_reserved_at_ms = now_ms;
        let today = row.spent();
        ai.next_reservation += 1;
        let reservation = ai.next_reservation;
        ai.reservations.insert(reservation, Reservation { key, day, held_tokens, held_micros, expires_at_ms: now_ms + AI_RESERVATION_TTL_MS });
        AiAdmission::Held { reservation, usage: AiUsage { day: today, month, limits: override_row } }
    }

    pub fn ai_settle(&self, reservation: i64, spend: Spend) -> bool {
        self.ai().settle(reservation, &spend)
    }

    pub fn ai_budget(&self, now_ms: i64) -> AiBudget {
        let ai = self.ai();
        ai.budget.get(&day_of(now_ms)).map(|row| AiBudget { cost_micros: row.cost_micros, held_micros: row.held_micros, calls: row.calls, alerted: row.alerted_at_ms.is_some() }).unwrap_or_default()
    }

    pub fn ai_budget_month(&self, now_ms: i64) -> contract::ops::OpsAssistUsage {
        let day = day_of(now_ms);
        let ai = self.ai();
        let this_month = ai.budget.iter().filter(|(row_day, _)| **row_day >= day.first_of_month() && **row_day <= day);
        this_month.fold(contract::ops::OpsAssistUsage { calls: 0, cost_micros: 0, held_micros: 0 }, |sum, (_, row)| contract::ops::OpsAssistUsage {
            calls: sum.calls + row.calls,
            cost_micros: sum.cost_micros + row.cost_micros,
            held_micros: sum.held_micros + row.held_micros,
        })
    }

    pub fn ai_claim_budget_alert(&self, now_ms: i64, alert_percent: i64, budget_micros: i64) -> bool {
        let mut ai = self.ai();
        let Some(row) = ai.budget.get_mut(&day_of(now_ms)) else { return false };
        if row.alerted_at_ms.is_some() || (row.cost_micros + row.held_micros) * 100 < alert_percent * budget_micros {
            return false;
        }
        row.alerted_at_ms = Some(now_ms);
        true
    }

    pub fn ai_expire(&self, now_ms: i64) -> u64 {
        let mut ai = self.ai();
        let expired: Vec<i64> = ai.reservations.iter().filter(|(_, held)| held.expires_at_ms < now_ms).map(|(id, _)| *id).collect();
        let mut settled = 0;
        for id in expired {
            if ai.settle(id, &expired_spend()) {
                settled += 1;
            }
        }
        let day = day_of(now_ms);
        ai.usage.retain(|(_, row_day), _| *row_day >= months_back(day, 1));
        ai.budget.retain(|row_day, _| *row_day >= months_back(day, AI_BUDGET_RETENTION_MONTHS));
        settled
    }
}
