use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

use domain::{KstDate, KstTime};
use futures::future::BoxFuture;

use super::ledger::{Admission, AssistLedger, BudgetState, Charge, Hold, LedgerFailure, Pacing, QuotaKey, Refusal, ReservationId, Spend};
use super::pricing::TokenUse;
use super::usage::{self, AssistLimits, AssistUsage};
use crate::db::AppDb;

struct Held {
    key: String,
    day: KstDate,
    hold: Hold,
}

#[derive(Default)]
struct State {
    next: i64,
    held: HashMap<ReservationId, Held>,
    in_flight: HashSet<String>,
    last_reserved: HashMap<String, i64>,
}

pub struct SqliteLedger {
    db: AppDb,
    defaults: AssistLimits,
    min_interval_secs: i64,
    state: Mutex<State>,
}

fn failure(error: sqlx::Error) -> LedgerFailure {
    LedgerFailure(format!("AI 사용량을 읽거나 적지 못했습니다: {error}"))
}

impl SqliteLedger {
    pub fn new(db: AppDb, defaults: AssistLimits, min_interval_secs: i64) -> SqliteLedger {
        SqliteLedger { db, defaults, min_interval_secs, state: Mutex::new(State::default()) }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn release(&self, key: &str) {
        self.state().in_flight.remove(key);
    }

    async fn usage_of(&self, key: &str, now: KstTime) -> Result<AssistUsage, LedgerFailure> {
        let limits = usage::limits_for(&self.db, key, self.defaults).await.map_err(failure)?;
        let spent = usage::spent(&self.db, key, now.kst_date()).await.map_err(failure)?;
        Ok(AssistUsage { spent, limits })
    }

    fn claim(&self, key: &str, now: KstTime, pacing: Pacing) -> Result<(), Refusal> {
        let mut state = self.state();
        if state.in_flight.contains(key) {
            return Err(Refusal::InFlight);
        }
        if pacing == Pacing::Enforced {
            if let Some(earliest) = state.last_reserved.get(key).map(|at| at + self.min_interval_secs).filter(|&at| at > now.unix()) {
                return Err(Refusal::TooSoon { retry_at: KstTime::from_unix(earliest) });
            }
        }
        state.in_flight.insert(key.to_owned());
        state.last_reserved.insert(key.to_owned(), now.unix());
        Ok(())
    }
}

impl AssistLedger for SqliteLedger {
    fn usage<'a>(&'a self, key: &'a QuotaKey, now: KstTime) -> BoxFuture<'a, Result<AssistUsage, LedgerFailure>> {
        Box::pin(async move { self.usage_of(key.as_str(), now).await })
    }

    fn reserve<'a>(&'a self, key: &'a QuotaKey, hold: Hold, now: KstTime, pacing: Pacing) -> BoxFuture<'a, Result<Admission, LedgerFailure>> {
        Box::pin(async move {
            if let Err(refusal) = self.claim(key.as_str(), now, pacing) {
                return Ok(Admission::Refused(refusal));
            }
            let usage = match self.usage_of(key.as_str(), now).await {
                Ok(usage) => usage,
                Err(error) => {
                    self.release(key.as_str());
                    return Err(error);
                }
            };
            if let Some(blocked) = usage::blocked(usage.spent, usage.limits, now) {
                self.release(key.as_str());
                return Ok(Admission::Refused(Refusal::Quota { scope: blocked.scope, retry_at: blocked.until }));
            }
            let mut state = self.state();
            state.next += 1;
            let reservation = ReservationId(state.next);
            state.held.insert(reservation, Held { key: key.as_str().to_owned(), day: now.kst_date(), hold });
            Ok(Admission::Held { reservation, usage })
        })
    }

    fn settle<'a>(&'a self, reservation: ReservationId, spend: Spend, _now: KstTime) -> BoxFuture<'a, Result<(), LedgerFailure>> {
        Box::pin(async move {
            let Some(held) = self.state().held.remove(&reservation) else { return Ok(()) };
            let (tokens, micros) = match spend.charge {
                Charge::Actual { tokens, micros } => (tokens, micros),
                Charge::AsHeld => (TokenUse { input: held.hold.tokens, ..TokenUse::default() }, held.hold.micros),
            };
            let recorded = usage::record(&self.db, &held.key, held.day, tokens, micros).await.map_err(failure);
            self.release(&held.key);
            recorded
        })
    }

    fn budget_state<'a>(&'a self, _now: KstTime) -> BoxFuture<'a, Result<BudgetState, LedgerFailure>> {
        Box::pin(async { Ok(BudgetState::Open) })
    }
}
