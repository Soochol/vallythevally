use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use domain::KstTime;
use market_time::Clock;
use broker_io::kiwoom::api::MarketRequest;
use broker_io::kiwoom::rest::{ContKey, KiwoomError, MergeScope, Page, Priority};
use broker_io::kiwoom::transport::Transport;
use tokio::sync::{Notify, watch};

use crate::breaker::{Admission, Breaker, CoolingCause, Health, Outcome};
use crate::lane::{Lane, LaneId, LaneSpec};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PoolSettings {
    pub total_per_second: Option<u32>,
    pub max_in_flight_per_lane: usize,
    pub shared_percent: u32,
}

impl Default for PoolSettings {
    fn default() -> PoolSettings {
        PoolSettings { total_per_second: Some(5), max_in_flight_per_lane: 8, shared_percent: 15 }
    }
}

impl PoolSettings {
    fn shared_guarantee(&self, lanes: usize) -> usize {
        let capacity = lanes * self.max_in_flight_per_lane.max(1);
        (capacity * self.shared_percent.min(100) as usize).div_ceil(100).max(1)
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
    pub cooling_cause: Option<CoolingCause>,
    pub in_flight: usize,
    pub stopped_paths: usize,
    pub path_gates: usize,
}

struct LaneState {
    in_flight: usize,
    shared_in_flight: usize,
    breaker: Breaker,
}

impl LaneState {
    fn admission(&self, now: KstTime, share: Share, max_in_flight: usize) -> Admission {
        match (share, self.breaker.admission(now, self.in_flight, usize::MAX)) {
            (Share::Screen, Admission::Room) if self.in_flight - self.shared_in_flight >= max_in_flight => Admission::Full,
            (_, admission) => admission,
        }
    }
}

struct Lanes {
    states: Vec<LaneState>,
    cursor: usize,
    shared_in_flight: usize,
}

pub struct RestPool {
    lanes: Vec<Lane>,
    shared: Mutex<Lanes>,
    clock: Clock,
    max_in_flight: usize,
    shared_guarantee: usize,
    freed: Notify,
    halted: watch::Sender<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Share {
    Screen,
    Shared,
}

impl Share {
    fn sent_at(self, asked: Priority) -> Priority {
        match self {
            Share::Shared => Priority::ScreenBulk,
            Share::Screen => asked,
        }
    }
}

enum Refusal {
    Pool(PoolError),
    SharedFull,
}

struct Reservation<'a> {
    pool: &'a RestPool,
    index: usize,
    share: Share,
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        let mut lanes = self.pool.lock();
        lanes.states[self.index].in_flight -= 1;
        if self.share == Share::Shared {
            lanes.states[self.index].shared_in_flight -= 1;
            lanes.shared_in_flight -= 1;
        }
        drop(lanes);
        self.pool.freed.notify_waiters();
    }
}

enum Sent<T> {
    Answered(Pooled<T>),
    Refused(KiwoomError),
    LaneClosed(Admission),
    Failed(KiwoomError, Admission),
}

impl RestPool {
    pub fn new(specs: Vec<LaneSpec>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
        let lanes: Vec<Lane> = specs.into_iter().map(|spec| Lane::new(spec, transport.clone(), clock.clone(), settings.total_per_second)).collect();
        Self::from_lanes(lanes, clock, settings)
    }

    pub fn unpaced(specs: Vec<LaneSpec>, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
        let lanes: Vec<Lane> = specs.into_iter().map(|spec| Lane::new_unpaced(spec, transport.clone(), clock.clone())).collect();
        Self::from_lanes(lanes, clock, settings)
    }

    fn from_lanes(lanes: Vec<Lane>, clock: Clock, settings: PoolSettings) -> RestPool {
        let states = lanes.iter().map(|_| LaneState { in_flight: 0, shared_in_flight: 0, breaker: Breaker::new() }).collect();
        let shared_guarantee = settings.shared_guarantee(lanes.len());
        RestPool { lanes, shared: Mutex::new(Lanes { states, cursor: 0, shared_in_flight: 0 }), clock, max_in_flight: settings.max_in_flight_per_lane.max(1), shared_guarantee, freed: Notify::new(), halted: watch::channel(false).0 }
    }

    fn lock(&self) -> MutexGuard<'_, Lanes> {
        self.shared.lock().expect("차선 표 잠금")
    }

    pub fn report(&self) -> Vec<LaneReport> {
        let now = self.clock.now();
        let paths: Vec<(usize, usize)> = self
            .lanes
            .iter()
            .map(|lane| {
                let paths = lane.rest.gates().paths;
                let stopped = paths.iter().filter(|path| path.stopped).count();
                (stopped, paths.len() - stopped)
            })
            .collect();
        let lanes = self.lock();
        self.lanes
            .iter()
            .zip(&lanes.states)
            .zip(paths)
            .map(|((lane, state), (stopped_paths, path_gates))| LaneReport {
                name: lane.name.clone(),
                health: state.breaker.health_at(now),
                cooling_cause: state.breaker.cooling_cause_at(now),
                in_flight: state.in_flight,
                stopped_paths,
                path_gates,
            })
            .collect()
    }

    pub fn outage(&self) -> Option<PoolError> {
        let now = self.clock.now();
        let admissions: Vec<Admission> = self.lock().states.iter().map(|state| state.breaker.admission(now, 0, usize::MAX)).collect();
        match refusal(&admissions) {
            PoolError::Busy => None,
            outage => Some(outage),
        }
    }

    fn lanes_all_cooling_daily_limited(lanes: &Lanes, now: KstTime) -> bool {
        let mut has_cooling = false;
        for state in &lanes.states {
            match state.breaker.health_at(now) {
                Health::Open | Health::Probing => return false,
                Health::Cooling { .. } => {
                    if !state.breaker.daily_limited_at(now) {
                        return false;
                    }
                    has_cooling = true;
                }
                Health::NoToken | Health::Halted => {}
            }
        }
        has_cooling
    }

    pub fn all_cooling_lanes_daily_limited(&self) -> bool {
        let now = self.clock.now();
        let lanes = self.lock();
        Self::lanes_all_cooling_daily_limited(&lanes, now)
    }

    fn continuation_error(&self, lane: LaneId, closed: Admission) -> PoolError {
        if matches!(closed, Admission::Cooling { .. }) {
            let now = self.clock.now();
            let lanes = self.lock();
            let this_daily_limited = lanes.states.get(lane.0).is_some_and(|state| state.breaker.daily_limited_at(now));
            if this_daily_limited && !Self::lanes_all_cooling_daily_limited(&lanes, now) {
                return PoolError::LaneLost;
            }
        }
        continuation_refusal(closed)
    }

    fn unresolved(&self, shared: Option<KiwoomError>) -> PoolError {
        self.outage().unwrap_or_else(|| shared.map_or(PoolError::Busy, PoolError::Kiwoom))
    }

    pub async fn until_halted(&self) {
        let mut halted = self.halted.subscribe();
        let _ = halted.wait_for(|halted| *halted).await;
    }

    fn update_breaker(&self, index: usize, now: KstTime, change: impl FnOnce(&mut Breaker)) -> Admission {
        let mut lanes = self.lock();
        let before = lanes.states[index].breaker.admission(now, 0, usize::MAX);
        change(&mut lanes.states[index].breaker);
        let all_halted = !lanes.states.is_empty() && lanes.states.iter().all(|state| state.breaker.health_at(now) == Health::Halted);
        self.halted.send_if_modified(|halted| std::mem::replace(halted, all_halted) != all_halted);
        let after = lanes.states[index].breaker.admission(now, 0, usize::MAX);
        if after != before {
            self.freed.notify_waiters();
        }
        after
    }

    pub fn refresh_tokens(&self) {
        let now = self.clock.now();
        for (index, lane) in self.lanes.iter().enumerate() {
            if let Some(present) = lane.refresh(now) {
                self.update_breaker(index, now, |breaker| breaker.token_present(present));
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

    fn share_of(priority: Priority) -> Share {
        match priority {
            Priority::Background => Share::Shared,
            _ => Share::Screen,
        }
    }

    fn within_guarantee(&self, lanes: &Lanes, share: Share) -> Result<(), Refusal> {
        match share {
            Share::Shared if lanes.shared_in_flight >= self.shared_guarantee => Err(Refusal::SharedFull),
            _ => Ok(()),
        }
    }

    fn admit(lanes: &mut Lanes, index: usize, share: Share) {
        lanes.states[index].in_flight += 1;
        if share == Share::Shared {
            lanes.states[index].shared_in_flight += 1;
            lanes.shared_in_flight += 1;
        }
    }

    async fn when_free<'s>(&'s self, mut try_reserve: impl FnMut() -> Result<Reservation<'s>, Refusal>) -> Result<Reservation<'s>, PoolError> {
        loop {
            let freed = self.freed.notified();
            tokio::pin!(freed);
            freed.as_mut().enable();
            match try_reserve() {
                Ok(reservation) => return Ok(reservation),
                Err(Refusal::Pool(error)) => return Err(error),
                Err(Refusal::SharedFull) => freed.await,
            }
        }
    }

    fn reserve(&self, skip: Option<usize>, priority: Priority) -> Result<Reservation<'_>, Refusal> {
        let now = self.clock.now();
        let mut lanes = self.lock();
        let share = Self::share_of(priority);
        let count = lanes.states.len();
        let mut admissions = Vec::with_capacity(count);
        let mut chosen: Option<usize> = None;
        for offset in 0..count {
            let index = (lanes.cursor + offset) % count;
            if Some(index) == skip {
                continue;
            }
            let state = &lanes.states[index];
            let admission = state.admission(now, share, self.max_in_flight);
            if admission == Admission::Room && chosen.is_none_or(|best| state.in_flight < lanes.states[best].in_flight) {
                chosen = Some(index);
            }
            admissions.push(admission);
        }
        let Some(index) = chosen else {
            return Err(Refusal::Pool(refusal(&admissions)));
        };
        self.within_guarantee(&lanes, share)?;
        lanes.cursor = (index + 1) % count;
        Self::admit(&mut lanes, index, share);
        Ok(Reservation { pool: self, index, share })
    }

    fn reserve_lane(&self, lane: LaneId, priority: Priority) -> Result<Reservation<'_>, Refusal> {
        let now = self.clock.now();
        let mut lanes = self.lock();
        let state = lanes.states.get(lane.0).ok_or(Refusal::Pool(PoolError::LaneLost))?;
        match state.breaker.admission(now, state.in_flight, usize::MAX) {
            Admission::Room => {
                let share = Self::share_of(priority);
                self.within_guarantee(&lanes, share)?;
                Self::admit(&mut lanes, lane.0, share);
                Ok(Reservation { pool: self, index: lane.0, share })
            }
            Admission::Cooling { .. }
                if state.breaker.daily_limited_at(now) && !Self::lanes_all_cooling_daily_limited(&lanes, now) =>
            {
                Err(Refusal::Pool(PoolError::LaneLost))
            }
            closed => Err(Refusal::Pool(continuation_refusal(closed))),
        }
    }

    async fn send<R: MarketRequest>(&self, reservation: Reservation<'_>, req: &R, cont: Option<&ContKey>, priority: Priority, scope: MergeScope) -> Sent<Page<R::Response>> {
        let lane = &self.lanes[reservation.index];
        let result = lane.rest.call(req, cont, reservation.share.sent_at(priority), scope).await;
        let outcome = Outcome::of(result.as_ref().map(|_| ()));
        let now = self.clock.now();
        let after = self.update_breaker(reservation.index, now, |breaker| breaker.record(outcome, now));
        let id = LaneId(reservation.index);
        drop(reservation);
        match result {
            Ok(value) => Sent::Answered(Pooled { lane: id, value }),
            Err(_) if matches!(outcome, Outcome::TokenLost | Outcome::Halted | Outcome::Gated { .. } | Outcome::DailyLimited { .. }) => Sent::LaneClosed(after),
            Err(error) if outcome.worth_another_lane() => Sent::Failed(error, after),
            Err(error) => Sent::Refused(error),
        }
    }

    pub async fn call<R: MarketRequest>(&self, req: &R, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let first = self.when_free(|| self.reserve(None, priority)).await?;
        let tried = first.index;
        let shared = match self.send(first, req, None, priority, scope).await {
            Sent::Answered(page) => return Ok(page),
            Sent::Refused(error) => return Err(PoolError::Kiwoom(error)),
            Sent::LaneClosed(_) => None,
            Sent::Failed(error, _) => Some(error),
        };
        let Ok(second) = self.when_free(|| self.reserve(Some(tried), priority)).await else { return Err(self.unresolved(shared)) };
        match self.send(second, req, None, priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) => Err(PoolError::Kiwoom(error)),
            Sent::LaneClosed(_) => Err(self.unresolved(shared)),
            Sent::Failed(error, _) => Err(self.unresolved(Some(error))),
        }
    }

    pub async fn call_on<R: MarketRequest>(&self, lane: LaneId, req: &R, cont: &ContKey, priority: Priority, scope: MergeScope) -> Result<Pooled<Page<R::Response>>, PoolError> {
        let reservation = self.when_free(|| self.reserve_lane(lane, priority)).await?;
        match self.send(reservation, req, Some(cont), priority, scope).await {
            Sent::Answered(page) => Ok(page),
            Sent::Refused(error) => Err(PoolError::Kiwoom(error)),
            Sent::Failed(error, Admission::Room | Admission::Full) => Err(PoolError::Kiwoom(error)),
            Sent::Failed(_, closed) | Sent::LaneClosed(closed) => Err(self.continuation_error(lane, closed)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guarantee_is_the_rounded_up_share_of_every_slot() {
        let settings = PoolSettings::default();
        assert_eq!(settings.shared_guarantee(10), 12, "10차선 × 8칸의 15%");
        assert_eq!(settings.shared_guarantee(1), 2);
        assert_eq!(PoolSettings { shared_percent: 0, ..settings }.shared_guarantee(10), 1, "공용 요청이 끝없이 기다리지 않게 적어도 한 칸");
    }

    #[test]
    fn shared_work_rides_at_screen_bulk_priority() {
        assert_eq!(Share::Shared.sent_at(Priority::Background), Priority::ScreenBulk);
        assert_eq!(Share::Screen.sent_at(Priority::Screen), Priority::Screen);
    }

    struct UnusedTransport;

    impl Transport for UnusedTransport {
        fn send(&self, _req: broker_io::kiwoom::transport::HttpRequest) -> futures::future::BoxFuture<'static, Result<broker_io::kiwoom::transport::HttpResponse, broker_io::kiwoom::transport::TransportError>> {
            Box::pin(async { unreachable!() })
        }
    }

    fn pool_with_lanes(count: usize, now: KstTime) -> RestPool {
        let specs = (0..count)
            .map(|i| LaneSpec { name: format!("lane-{i}"), token_path: std::path::PathBuf::from(format!("/nonexistent/token-{i}")), credential: format!("cred-{i}") })
            .collect();
        RestPool::new(specs, Arc::new(UnusedTransport), Clock::frozen(now), PoolSettings::default())
    }

    #[tokio::test]
    async fn all_cooling_lanes_daily_limited_ignores_no_token_and_halted_siblings() {
        let now = KstTime::from_unix(1_796_000_000);
        let pool = pool_with_lanes(3, now);
        assert!(!pool.all_cooling_lanes_daily_limited());

        pool.update_breaker(0, now, |b| {
            b.token_present(true);
            b.record(Outcome::DailyLimited { until: Some(now.plus_secs(120)) }, now);
        });
        pool.update_breaker(1, now, |b| {
            b.token_present(true);
            b.record(Outcome::Halted, now);
        });
        assert!(pool.all_cooling_lanes_daily_limited());

        pool.update_breaker(2, now, |b| b.token_present(true));
        assert!(!pool.all_cooling_lanes_daily_limited());

        pool.update_breaker(2, now, |b| b.record(Outcome::DailyLimited { until: None }, now));
        assert!(pool.all_cooling_lanes_daily_limited());
    }

    #[tokio::test]
    async fn all_cooling_lanes_daily_limited_is_false_for_per_second_or_mixed_cooling() {
        let now = KstTime::from_unix(1_796_000_000);
        let pool = pool_with_lanes(2, now);

        pool.update_breaker(0, now, |b| {
            b.token_present(true);
            b.record(Outcome::Gated { until: now.plus_secs(60), cause: CoolingCause::RateLimited }, now);
        });
        assert!(!pool.all_cooling_lanes_daily_limited());

        pool.update_breaker(0, now, |b| {
            b.record(Outcome::DailyLimited { until: Some(now.plus_secs(60)) }, now);
        });
        pool.update_breaker(1, now, |b| {
            b.token_present(true);
            b.record(Outcome::Gated { until: now.plus_secs(60), cause: CoolingCause::RateLimited }, now);
        });
        assert!(!pool.all_cooling_lanes_daily_limited());
    }

    struct DailyLimitTransport;

    impl Transport for DailyLimitTransport {
        fn send(&self, _req: broker_io::kiwoom::transport::HttpRequest) -> futures::future::BoxFuture<'static, Result<broker_io::kiwoom::transport::HttpResponse, broker_io::kiwoom::transport::TransportError>> {
            Box::pin(async {
                Ok(broker_io::kiwoom::transport::HttpResponse {
                    status: 429,
                    next_key: None,
                    body: serde_json::json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도 초과]"}).to_string(),
                })
            })
        }
    }

    fn make_live_lane(root: &std::path::Path, name: &str) -> LaneSpec {
        let token_path = root.join(name).join("token.json");
        let credential = broker_io::kiwoom::token_file::credential_id(&format!("FAKE-{name}"));
        let lock = broker_io::instance::InstanceLock::acquire(&token_path.with_file_name("collector.lock")).unwrap();
        let saved = broker_io::kiwoom::token_file::Saved {
            credential: Some(credential.clone()),
            token: Some(broker_io::kiwoom::token_file::SavedToken {
                value: format!("TOKEN-{name}"),
                expires_dt: "20991231000000".to_owned(),
                issued_at: 1_796_000_000,
            }),
            last_request_at: 1_796_000_000,
            ..broker_io::kiwoom::token_file::Saved::default()
        };
        broker_io::kiwoom::token_file::TokenFile::new(token_path.clone(), &lock).save(&saved).unwrap();
        LaneSpec { name: name.to_owned(), token_path, credential }
    }

    #[tokio::test(start_paused = true)]
    async fn call_on_returns_lane_lost_on_daily_limit_when_sibling_open_and_cooling_when_all_daily_limited() {
        let root = tempfile::tempdir().unwrap();
        let now = KstTime::from_unix(1_796_000_000);
        let specs = vec![make_live_lane(root.path(), "lane-1"), make_live_lane(root.path(), "lane-2")];
        let pool = RestPool::new(specs, Arc::new(DailyLimitTransport), Clock::frozen(now), PoolSettings::default());
        pool.refresh_tokens();

        let req = broker_io::kiwoom::api::StockForeignHoldings::new(domain::StockCode::parse("005930").unwrap());
        let cont = ContKey::new("p2");

        let first = pool.call_on(LaneId(0), &req, &cont, Priority::Background, MergeScope::default()).await.unwrap_err();
        assert_eq!(first, PoolError::LaneLost);
        assert!(!pool.all_cooling_lanes_daily_limited());

        let reserved_again = pool.call_on(LaneId(0), &req, &cont, Priority::Background, MergeScope::default()).await.unwrap_err();
        assert_eq!(reserved_again, PoolError::LaneLost);

        let second = pool.call_on(LaneId(1), &req, &cont, Priority::Background, MergeScope::default()).await.unwrap_err();
        assert!(matches!(second, PoolError::Cooling { .. }), "{second:?}");
        assert!(pool.all_cooling_lanes_daily_limited());

        let after_both = pool.call_on(LaneId(0), &req, &cont, Priority::Background, MergeScope::default()).await.unwrap_err();
        assert!(matches!(after_both, PoolError::Cooling { .. }), "{after_both:?}");
    }

    struct ControlledInFlightTransport {
        hold_entered: Arc<Notify>,
        hold_release: Mutex<Option<tokio::sync::oneshot::Receiver<()>>>,
    }

    impl Transport for ControlledInFlightTransport {
        fn send(&self, req: broker_io::kiwoom::transport::HttpRequest) -> futures::future::BoxFuture<'static, Result<broker_io::kiwoom::transport::HttpResponse, broker_io::kiwoom::transport::TransportError>> {
            if req.cont.as_ref().map(|c| c.as_str()) == Some("hold") {
                let entered = Arc::clone(&self.hold_entered);
                let release = self.hold_release.lock().unwrap().take().expect("single held request");
                return Box::pin(async move {
                    entered.notify_one();
                    let _ = release.await;
                    Ok(broker_io::kiwoom::transport::HttpResponse {
                        status: 200,
                        next_key: None,
                        body: serde_json::json!({"return_code": 0, "return_msg": "정상", "stk_frgnr": []}).to_string(),
                    })
                });
            }
            Box::pin(async {
                Ok(broker_io::kiwoom::transport::HttpResponse {
                    status: 429,
                    next_key: None,
                    body: serde_json::json!({"return_code": 5, "return_msg": "[1701:일일 조회 한도 초과]"}).to_string(),
                })
            })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_in_flight_answer_after_daily_limit_keeps_call_on_returning_lane_lost() {
        let root = tempfile::tempdir().unwrap();
        let now = KstTime::from_unix(1_796_000_000);
        let specs = vec![make_live_lane(root.path(), "lane-1"), make_live_lane(root.path(), "lane-2")];
        let hold_entered = Arc::new(Notify::new());
        let (release_tx, release_rx) = tokio::sync::oneshot::channel();
        let transport = Arc::new(ControlledInFlightTransport {
            hold_entered: Arc::clone(&hold_entered),
            hold_release: Mutex::new(Some(release_rx)),
        });
        let settings = PoolSettings { total_per_second: None, max_in_flight_per_lane: 8, shared_percent: 100 };
        let pool = Arc::new(RestPool::new(specs, transport, Clock::frozen(now), settings));
        pool.refresh_tokens();

        let req_a = broker_io::kiwoom::api::StockForeignHoldings::new(domain::StockCode::parse("005930").unwrap());
        let req_b = broker_io::kiwoom::api::StockForeignHoldings::new(domain::StockCode::parse("000660").unwrap());
        let entered = hold_entered.notified();
        tokio::pin!(entered);
        entered.as_mut().enable();

        let pool_a = Arc::clone(&pool);
        let task_a = tokio::spawn(async move {
            pool_a.call_on(LaneId(0), &req_a, &ContKey::new("hold"), Priority::Background, MergeScope::default()).await
        });
        entered.await;

        let err_b = pool.call_on(LaneId(0), &req_b, &ContKey::new("limit"), Priority::Background, MergeScope::default()).await.unwrap_err();
        assert_eq!(err_b, PoolError::LaneLost);
        assert!(!pool.all_cooling_lanes_daily_limited());

        release_tx.send(()).unwrap();
        assert!(task_a.await.unwrap().is_ok());

        let after_answer = pool.call_on(LaneId(0), &req_b, &ContKey::new("after"), Priority::Background, MergeScope::default()).await.unwrap_err();
        assert_eq!(after_answer, PoolError::LaneLost);
        assert!(!pool.all_cooling_lanes_daily_limited());

        let lane2_err = pool.call_on(LaneId(1), &req_b, &ContKey::new("limit2"), Priority::Background, MergeScope::default()).await.unwrap_err();
        assert!(matches!(lane2_err, PoolError::Cooling { .. }), "{lane2_err:?}");
        assert!(pool.all_cooling_lanes_daily_limited());
    }
}
