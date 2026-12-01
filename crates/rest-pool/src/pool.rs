use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use server::clock::Clock;
use server::kiwoom::api::MarketRequest;
use server::kiwoom::rest::{ContKey, KiwoomError, MergeScope, Page, Priority};
use server::kiwoom::transport::Transport;

use crate::breaker::{Breaker, Health, Outcome};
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
    Unavailable,
    LaneLost,
    Kiwoom(KiwoomError),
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
    LaneTrouble(KiwoomError),
}

impl RestPool {
    pub fn new(specs: Vec<LaneSpec>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
        let lanes: Vec<Lane> = specs.into_iter().map(|spec| Lane::new(spec, transport.clone(), clock.clone(), settings.total_per_second)).collect();
        let states = lanes.iter().map(|_| LaneState { in_flight: 0, breaker: Breaker::new() }).collect();
        RestPool { lanes, shared: Mutex::new(Lanes { states, cursor: 0 }), clock, max_in_flight: settings.max_in_flight_per_lane.max(1) }
    }

    fn lock(&self) -> MutexGuard<'_, Lanes> {
        self.shared.lock().expect("차선 표 잠금")
    }

    pub fn report(&self) -> Vec<LaneReport> {
        let lanes = self.lock();
        self.lanes.iter().zip(&lanes.states).map(|(lane, state)| LaneReport { name: lane.name.clone(), health: state.breaker.health(), in_flight: state.in_flight }).collect()
    }

    pub fn outage(&self) -> Option<PoolError> {
        let now = self.clock.now();
        let serving = self.lock().states.iter().any(|state| match state.breaker.health() {
            Health::Open | Health::Probing => true,
            Health::Cooling { until } => until <= now,
            Health::NoToken | Health::Halted => false,
        });
        (!serving).then_some(PoolError::Unavailable)
    }

    pub fn refresh_tokens(&self) {
        let now = self.clock.now();
        for (index, lane) in self.lanes.iter().enumerate() {
            if let Some(present) = lane.refresh(now) {
                self.lock().states[index].breaker.token_present(present);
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
        let mut admitted = false;
        let mut chosen: Option<usize> = None;
        for offset in 0..count {
            let index = (lanes.cursor + offset) % count;
            let state = &mut lanes.states[index];
            if Some(index) == skip || !state.breaker.admits(now, state.in_flight) {
                continue;
            }
            admitted = true;
            let in_flight = state.in_flight;
            if in_flight < self.max_in_flight && chosen.is_none_or(|best| in_flight < lanes.states[best].in_flight) {
                chosen = Some(index);
            }
        }
        let Some(index) = chosen else {
            return Err(if admitted { PoolError::Busy } else { PoolError::Unavailable });
        };
        lanes.cursor = (index + 1) % count;
        lanes.states[index].in_flight += 1;
        Ok(Reservation { pool: self, index })
    }

    fn reserve_lane(&self, lane: LaneId) -> Option<Reservation<'_>> {
        let now = self.clock.now();
        let mut lanes = self.lock();
        let state = lanes.states.get_mut(lane.0)?;
        if !state.breaker.admits(now, state.in_flight) {
            return None;
        }
        state.in_flight += 1;
        Some(Reservation { pool: self, index: lane.0 })
    }

    async fn send<R: MarketRequest>(&self, reservation: Reservation<'_>, req: &R, cont: Option<&ContKey>, priority: Priority, scope: MergeScope) -> Sent<Page<R::Response>> {
        let lane = &self.lanes[reservation.index];
        let result = lane.rest.call(req, cont, priority, scope).await;
        let outcome = Outcome::of(result.as_ref().map(|_| ()));
        self.lock().states[reservation.index].breaker.record(outcome, self.clock.now());
        let id = LaneId(reservation.index);
        drop(reservation);
        match result {
            Ok(value) => Sent::Answered(Pooled { lane: id, value }),
            Err(error) if outcome.worth_another_lane() => Sent::LaneTrouble(error),
            Err(error) => Sent::Refused(error),
        }
    }

    pub async fn call<R: MarketRequest>(&self, req: &R, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let first = self.reserve(None)?;
        let tried = first.index;
        let trouble = match self.send(first, req, None, priority, scope).await {
            Sent::Answered(page) => return Ok(page),
            Sent::Refused(error) => return Err(PoolError::Kiwoom(error)),
            Sent::LaneTrouble(error) => error,
        };
        let Ok(second) = self.reserve(Some(tried)) else { return Err(PoolError::Kiwoom(trouble)) };
        match self.send(second, req, None, priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) | Sent::LaneTrouble(error) => Err(PoolError::Kiwoom(error)),
        }
    }

    pub async fn call_on<R: MarketRequest>(&self, lane: LaneId, req: &R, cont: &ContKey, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let reservation = self.reserve_lane(lane).ok_or(PoolError::LaneLost)?;
        match self.send(reservation, req, Some(cont), priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) => Err(PoolError::Kiwoom(error)),
            Sent::LaneTrouble(_) => Err(PoolError::LaneLost),
        }
    }
}
