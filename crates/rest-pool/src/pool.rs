use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use domain::KstTime;
use server::clock::Clock;
use server::kiwoom::api::MarketRequest;
use server::kiwoom::rest::{ContKey, KiwoomError, MergeScope, Page, Priority};
use server::kiwoom::transport::Transport;
use tokio::sync::watch;

use crate::breaker::{Admission, Breaker, Health, Outcome};
use crate::lane::{Lane, LaneId, LaneSpec};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PoolSettings {
    pub total_per_second: Option<u32>,
    pub max_in_flight_per_lane: usize,
}

impl Default for PoolSettings {
    fn default() -> PoolSettings {
        PoolSettings { total_per_second: Some(5), max_in_flight_per_lane: 8 }
    }
}

#[derive(Debug)]
pub struct Pooled<T> {
    pub lane: LaneId,
    pub value: T,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PoolError {
    Busy,
    Cooling { until: KstTime },
    NoToken,
    Halted,
    LaneLost,
    Kiwoom(KiwoomError),
}

fn refusal(admissions: &[Admission]) -> PoolError {
    if admissions.iter().any(|admission| matches!(admission, Admission::Room | Admission::Full)) {
        return PoolError::Busy;
    }
    let cooling_until = admissions.iter().filter_map(|admission| match admission {
        Admission::Cooling { until } => Some(*until),
        _ => None,
    });
    if let Some(until) = cooling_until.min() {
        return PoolError::Cooling { until };
    }
    if !admissions.is_empty() && admissions.iter().all(|admission| *admission == Admission::Halted) {
        return PoolError::Halted;
    }
    PoolError::NoToken
}

fn continuation_refusal(admission: Admission) -> PoolError {
    match admission {
        Admission::Room | Admission::Full => PoolError::Busy,
        Admission::Cooling { until } => PoolError::Cooling { until },
        Admission::NoToken | Admission::Halted => PoolError::LaneLost,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneReport {
    pub name: String,
    pub health: Health,
    pub in_flight: usize,
}

struct LaneState {
    in_flight: usize,
    breaker: Breaker,
}

struct Lanes {
    states: Vec<LaneState>,
    cursor: usize,
}

pub struct RestPool {
    lanes: Vec<Lane>,
    shared: Mutex<Lanes>,
    clock: Clock,
    max_in_flight: usize,
    halted: watch::Sender<bool>,
}

struct Reservation<'a> {
    pool: &'a RestPool,
    index: usize,
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        self.pool.lock().states[self.index].in_flight -= 1;
    }
}

enum Sent<T> {
    Answered(Pooled<T>),
    Refused(KiwoomError),
    LaneClosed,
    Failed(KiwoomError),
}

impl RestPool {
    pub fn new(specs: Vec<LaneSpec>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
        let lanes: Vec<Lane> = specs.into_iter().map(|spec| Lane::new(spec, transport.clone(), clock.clone(), settings.total_per_second)).collect();
        let states = lanes.iter().map(|_| LaneState { in_flight: 0, breaker: Breaker::new() }).collect();
        RestPool { lanes, shared: Mutex::new(Lanes { states, cursor: 0 }), clock, max_in_flight: settings.max_in_flight_per_lane.max(1), halted: watch::channel(false).0 }
    }

    fn lock(&self) -> MutexGuard<'_, Lanes> {
        self.shared.lock().expect("차선 표 잠금")
    }

    pub fn report(&self) -> Vec<LaneReport> {
        let now = self.clock.now();
        let lanes = self.lock();
        self.lanes.iter().zip(&lanes.states).map(|(lane, state)| LaneReport { name: lane.name.clone(), health: state.breaker.health_at(now), in_flight: state.in_flight }).collect()
    }

    pub fn outage(&self) -> Option<PoolError> {
        let now = self.clock.now();
        let admissions: Vec<Admission> = self.lock().states.iter().map(|state| state.breaker.admission(now, 0, usize::MAX)).collect();
        match refusal(&admissions) {
            PoolError::Busy => None,
            outage => Some(outage),
        }
    }

    fn unresolved(&self, shared: Option<KiwoomError>) -> PoolError {
        self.outage().unwrap_or_else(|| shared.map_or(PoolError::Busy, PoolError::Kiwoom))
    }

    pub async fn until_halted(&self) {
        let mut halted = self.halted.subscribe();
        let _ = halted.wait_for(|halted| *halted).await;
    }

    fn update_breaker(&self, index: usize, change: impl FnOnce(&mut Breaker)) {
        let mut lanes = self.lock();
        change(&mut lanes.states[index].breaker);
        let all_halted = !lanes.states.is_empty() && lanes.states.iter().all(|state| state.breaker.health_at(self.clock.now()) == Health::Halted);
        self.halted.send_if_modified(|halted| std::mem::replace(halted, all_halted) != all_halted);
    }

    pub fn refresh_tokens(&self) {
        let now = self.clock.now();
        for (index, lane) in self.lanes.iter().enumerate() {
            if let Some(present) = lane.refresh(now) {
                self.update_breaker(index, |breaker| breaker.token_present(present));
            }
        }
    }

    pub async fn follow_token_files(&self, every: Duration) {
        let mut ticks = tokio::time::interval(every);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            self.refresh_tokens();
        }
    }

    fn reserve(&self, skip: Option<usize>) -> Result<Reservation<'_>, PoolError> {
        let now = self.clock.now();
        let mut lanes = self.lock();
        let count = lanes.states.len();
        let mut admissions = Vec::with_capacity(count);
        let mut chosen: Option<usize> = None;
        for offset in 0..count {
            let index = (lanes.cursor + offset) % count;
            if Some(index) == skip {
                continue;
            }
            let state = &lanes.states[index];
            let admission = state.breaker.admission(now, state.in_flight, self.max_in_flight);
            if admission == Admission::Room && chosen.is_none_or(|best| state.in_flight < lanes.states[best].in_flight) {
                chosen = Some(index);
            }
            admissions.push(admission);
        }
        let Some(index) = chosen else {
            return Err(refusal(&admissions));
        };
        lanes.cursor = (index + 1) % count;
        lanes.states[index].in_flight += 1;
        Ok(Reservation { pool: self, index })
    }

    fn reserve_lane(&self, lane: LaneId) -> Result<Reservation<'_>, PoolError> {
        let now = self.clock.now();
        let mut lanes = self.lock();
        let state = lanes.states.get_mut(lane.0).ok_or(PoolError::LaneLost)?;
        match state.breaker.admission(now, state.in_flight, usize::MAX) {
            Admission::Room => {
                state.in_flight += 1;
                Ok(Reservation { pool: self, index: lane.0 })
            }
            closed => Err(continuation_refusal(closed)),
        }
    }

    fn continuation_trouble(&self, lane: LaneId) -> PoolError {
        let now = self.clock.now();
        let lanes = self.lock();
        let admission = lanes.states[lane.0].breaker.admission(now, 0, usize::MAX);
        match admission {
            Admission::Room => PoolError::Busy,
            closed => continuation_refusal(closed),
        }
    }

    async fn send<R: MarketRequest>(&self, reservation: Reservation<'_>, req: &R, cont: Option<&ContKey>, priority: Priority, scope: MergeScope) -> Sent<Page<R::Response>> {
        let lane = &self.lanes[reservation.index];
        let result = lane.rest.call(req, cont, priority, scope).await;
        let outcome = Outcome::of(result.as_ref().map(|_| ()));
        let now = self.clock.now();
        self.update_breaker(reservation.index, |breaker| breaker.record(outcome, now));
        let id = LaneId(reservation.index);
        drop(reservation);
        match result {
            Ok(value) => Sent::Answered(Pooled { lane: id, value }),
            Err(_) if matches!(outcome, Outcome::TokenLost | Outcome::Halted | Outcome::Gated { .. }) => Sent::LaneClosed,
            Err(error) if outcome.worth_another_lane() => Sent::Failed(error),
            Err(error) => Sent::Refused(error),
        }
    }

    pub async fn call<R: MarketRequest>(&self, req: &R, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let first = self.reserve(None)?;
        let tried = first.index;
        let shared = match self.send(first, req, None, priority, scope).await {
            Sent::Answered(page) => return Ok(page),
            Sent::Refused(error) => return Err(PoolError::Kiwoom(error)),
            Sent::LaneClosed => None,
            Sent::Failed(error) => Some(error),
        };
        let Ok(second) = self.reserve(Some(tried)) else { return Err(self.unresolved(shared)) };
        match self.send(second, req, None, priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) => Err(PoolError::Kiwoom(error)),
            Sent::LaneClosed => Err(self.unresolved(shared)),
            Sent::Failed(error) => Err(self.unresolved(Some(error))),
        }
    }

    pub async fn call_on<R: MarketRequest>(&self, lane: LaneId, req: &R, cont: &ContKey, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let reservation = self.reserve_lane(lane)?;
        match self.send(reservation, req, Some(cont), priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) | Sent::Failed(error) => Err(PoolError::Kiwoom(error)),
            Sent::LaneClosed => Err(self.continuation_trouble(lane)),
        }
    }
}
