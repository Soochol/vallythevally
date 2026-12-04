use super::MemoryStore;
use super::ai::{
    AI_BUDGET_RETENTION_MONTHS, AI_EVENT_RETENTION_MS, AI_OPS_TOP, AI_RESERVATION_TTL_MS, AiAdmission, AiBudget, AiDay, AiLimitOverride, AiOpsDay, AiOpsSummary, AiOpsTop, AiQuotaKey, AiRefusal,
    AiReserveRequest, AiSpend, AiSpent, AiUsage, DayCounters, day_refusal, effective_limits, first_row_refusal, month_refusal, nearest_rank, short_hex,
};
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
    day: AiDay,
    held_tokens: i64,
    held_micros: i64,
    expires_at_ms: i64,
}

struct Event {
    at_ms: i64,
    day: AiDay,
    key: AiQuotaKey,
    outcome: &'static str,
    upstream_status: Option<u16>,
    input: i64,
    cache_read: i64,
    cache_write: i64,
    output: i64,
    cost_micros: i64,
    latency_ms: u32,
}

#[derive(Default)]
pub(super) struct AiTables {
    usage: HashMap<(AiQuotaKey, AiDay), UsageRow>,
    budget: HashMap<AiDay, BudgetRow>,
    reservations: BTreeMap<i64, Reservation>,
    next_reservation: i64,
    limits: HashMap<AiQuotaKey, AiLimitOverride>,
    events: Vec<Event>,
}

impl AiTables {
    fn month_spent(&self, key: AiQuotaKey, day: AiDay) -> AiSpent {
        let mut total = AiSpent::default();
        for (row_key, row_day) in self.usage.keys() {
            if *row_key == key && *row_day >= day.month_start() && *row_day <= day {
                let spent = self.usage[&(*row_key, *row_day)].spent();
                total.calls += spent.calls;
                total.tokens += spent.tokens;
                total.cost_micros += spent.cost_micros;
            }
        }
        total
    }

    fn settle(&mut self, reservation: i64, spend: &AiSpend, now_ms: i64) -> bool {
        let Some(held) = self.reservations.remove(&reservation) else { return false };
        let (input, cache_read, cache_write, output, cost) = spend.amounts(held.held_tokens, held.held_micros);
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
        self.events.push(Event {
            at_ms: now_ms,
            day: held.day,
            key: held.key,
            outcome: spend.outcome.as_str(),
            upstream_status: spend.upstream_status,
            input,
            cache_read,
            cache_write,
            output,
            cost_micros: cost,
            latency_ms: spend.latency_ms,
        });
        true
    }
}

impl MemoryStore {
    pub fn ai_set_limits(&self, key: AiQuotaKey, limits: AiLimitOverride) {
        self.ai().limits.insert(key, limits);
    }

    pub fn ai_usage(&self, key: AiQuotaKey, now_ms: i64) -> AiUsage {
        let ai = self.ai();
        let day = AiDay::of(now_ms);
        AiUsage { day: ai.usage.get(&(key, day)).map(UsageRow::spent).unwrap_or_default(), month: ai.month_spent(key, day) }
    }

    pub fn ai_reserve(&self, request: AiReserveRequest) -> AiAdmission {
        let AiReserveRequest { key, now_ms, hold, defaults, budget_micros } = request;
        let day = AiDay::of(now_ms);
        let mut ai = self.ai();
        let Some(limits) = effective_limits(defaults, ai.limits.get(&key).copied()) else { return AiAdmission::Refused(AiRefusal::Blocked) };
        if let Some(refusal) = first_row_refusal(&limits, hold, budget_micros, now_ms) {
            return AiAdmission::Refused(refusal);
        }
        let counters = ai.usage.get(&(key, day)).map(UsageRow::counters).unwrap_or_default();
        if let Some(refusal) = day_refusal(&counters, &limits, now_ms) {
            return AiAdmission::Refused(refusal);
        }
        let month = ai.month_spent(key, day);
        if let Some(refusal) = month_refusal(month.calls, month.tokens, &limits) {
            return AiAdmission::Refused(refusal);
        }
        let budget = ai.budget.entry(day).or_default();
        if budget.cost_micros + budget.held_micros + hold.micros > budget_micros {
            return AiAdmission::Refused(AiRefusal::Budget);
        }
        budget.held_micros += hold.micros;
        let row = ai.usage.entry((key, day)).or_default();
        row.held_calls += 1;
        row.held_tokens += hold.tokens;
        row.held_micros += hold.micros;
        row.last_reserved_at_ms = now_ms;
        let today = row.spent();
        ai.next_reservation += 1;
        let reservation = ai.next_reservation;
        ai.reservations.insert(reservation, Reservation { key, day, held_tokens: hold.tokens, held_micros: hold.micros, expires_at_ms: now_ms + AI_RESERVATION_TTL_MS });
        AiAdmission::Held { reservation, usage: AiUsage { day: today, month } }
    }

    pub fn ai_settle(&self, reservation: i64, spend: AiSpend, now_ms: i64) -> bool {
        self.ai().settle(reservation, &spend, now_ms)
    }

    pub fn ai_budget(&self, now_ms: i64) -> AiBudget {
        let ai = self.ai();
        ai.budget.get(&AiDay::of(now_ms)).map(|row| AiBudget { cost_micros: row.cost_micros, held_micros: row.held_micros, calls: row.calls }).unwrap_or_default()
    }

    pub fn ai_claim_budget_alert(&self, now_ms: i64, alert_percent: i64, budget_micros: i64) -> bool {
        let mut ai = self.ai();
        let Some(row) = ai.budget.get_mut(&AiDay::of(now_ms)) else { return false };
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
            if ai.settle(id, &AiSpend::expired(), now_ms) {
                settled += 1;
            }
        }
        let day = AiDay::of(now_ms);
        ai.usage.retain(|(_, row_day), _| *row_day >= day.months_back(1));
        ai.events.retain(|event| event.at_ms >= now_ms - AI_EVENT_RETENTION_MS);
        ai.budget.retain(|row_day, _| *row_day >= day.months_back(AI_BUDGET_RETENTION_MONTHS));
        settled
    }

    pub fn ai_ops_summary(&self, days: u32, now_ms: i64) -> AiOpsSummary {
        let ai = self.ai();
        let first = AiDay(AiDay::of(now_ms).0 - i32::try_from(days.saturating_sub(1)).unwrap_or(0));
        let events: Vec<&Event> = ai.events.iter().filter(|event| event.day >= first).collect();
        let mut per_day: BTreeMap<AiDay, AiOpsDay> = BTreeMap::new();
        let mut per_key: HashMap<AiQuotaKey, AiOpsTop> = HashMap::new();
        let mut upstream_statuses: BTreeMap<u16, i64> = BTreeMap::new();
        let mut latencies = Vec::new();
        for event in events {
            let day = per_day.entry(event.day).or_insert(AiOpsDay { day: event.day, calls: 0, input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0, cost_micros: 0 });
            day.calls += 1;
            day.input_tokens += event.input;
            day.cache_read_tokens += event.cache_read;
            day.cache_write_tokens += event.cache_write;
            day.output_tokens += event.output;
            day.cost_micros += event.cost_micros;
            let top = per_key.entry(event.key).or_insert_with(|| AiOpsTop { quota_key: short_hex(event.key.as_bytes()), calls: 0, cost_micros: 0, outcomes: BTreeMap::new() });
            top.calls += 1;
            top.cost_micros += event.cost_micros;
            *top.outcomes.entry(event.outcome.to_owned()).or_default() += 1;
            if let Some(status) = event.upstream_status {
                *upstream_statuses.entry(status).or_default() += 1;
            }
            if event.latency_ms > 0 {
                latencies.push(i64::from(event.latency_ms));
            }
        }
        let mut ranked: Vec<(AiQuotaKey, AiOpsTop)> = per_key.into_iter().collect();
        ranked.sort_by(|(left_key, left), (right_key, right)| right.cost_micros.cmp(&left.cost_micros).then(left_key.cmp(right_key)));
        latencies.sort_unstable();
        AiOpsSummary {
            days: per_day.into_values().collect(),
            top: ranked.into_iter().take(AI_OPS_TOP).map(|(_, top)| top).collect(),
            upstream_statuses,
            latency_p50_ms: nearest_rank(&latencies, 50),
            latency_p95_ms: nearest_rank(&latencies, 95),
        }
    }
}
