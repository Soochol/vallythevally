use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::{Feed, IndexCode, KstDate, KstTime};
use futures::stream::{self, BufferUnordered, StreamExt};
use server::clock::Clock;
use server::history::{DailyBar, MinuteBar, MinuteDay, MinuteOfDay};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::client::FetchError;
use crate::history::run::FetchContext;
use crate::history::schedule::in_working_window;
use crate::history::wire::{HistoryCursor, HistoryFetchRequest, HistoryFetchResponse, HistoryPayload, HistoryRequestKind};

pub const MAX_LANE_LOST_RESTARTS: usize = 3;
pub const MAX_DISTINCT_LANE_LOST_RESTARTS: usize = 64;
pub const STATUS_HEARTBEAT_SECS: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PagedStatus {
    Completed,
    UnknownSymbol,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchStop {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
    Aborted,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunnerStop {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
}

impl RunnerStop {
    pub fn is_daily_limit(&self) -> bool {
        matches!(self, RunnerStop::DailyLimit(_))
    }
}

pub fn check_can_continue(
    calendar: Option<&Calendar>,
    clock: &Clock,
    shutdown: &watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<(), FetchStop> {
    if aborted.load(Ordering::Relaxed) {
        return Err(FetchStop::Aborted);
    }
    if *shutdown.borrow() {
        return Err(FetchStop::Shutdown);
    }
    if let Some(cal) = calendar
        && !in_working_window(cal, clock.now())
    {
        return Err(FetchStop::WindowClosed);
    }
    Ok(())
}

pub struct PagedFetch<'a> {
    pub ctx: &'a FetchContext<'a>,
    pub calendar: Option<&'a Calendar>,
    pub kind: HistoryRequestKind,
    pub aborted: &'a AtomicBool,
}

pub async fn fetch_paged_async<Acc, OnRestart, Step, StepFut>(
    fetch: PagedFetch<'_>,
    shutdown: &mut watch::Receiver<bool>,
    mut acc: Acc,
    mut on_restart: OnRestart,
    mut step: Step,
) -> (Acc, Result<PagedStatus, FetchStop>)
where
    OnRestart: FnMut(&mut Acc),
    Step: FnMut(Acc, HistoryFetchResponse) -> StepFut,
    StepFut: Future<Output = (Acc, Result<bool, FetchStop>)>,
{
    let PagedFetch { ctx, calendar, kind, aborted } = fetch;
    let mut lost_lanes: BTreeSet<String> = BTreeSet::new();
    let mut repeat_restarts = 0usize;
    'attempt: loop {
        let mut cursor: Option<HistoryCursor> = None;
        loop {
            if let Err(stop) = check_can_continue(calendar, ctx.clock, shutdown, aborted) {
                return (acc, Err(stop));
            }
            let req = HistoryFetchRequest { kind: kind.clone(), cursor: cursor.clone() };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let next = response.next.clone();
                    let (next_acc, done_res) = step(acc, response).await;
                    acc = next_acc;
                    let done = match done_res {
                        Ok(done) => done,
                        Err(err) => return (acc, Err(err)),
                    };
                    if done || next.is_none() {
                        return (acc, Ok(PagedStatus::Completed));
                    }
                    cursor = next;
                }
                Err(FetchError::UnknownSymbol) => return (acc, Ok(PagedStatus::UnknownSymbol)),
                Err(FetchError::LaneLost(_)) => {
                    let new_lane = cursor
                        .as_ref()
                        .is_some_and(|c| !c.lane.is_empty() && lost_lanes.insert(c.lane.clone()));
                    let can_retry = if new_lane {
                        lost_lanes.len() <= MAX_DISTINCT_LANE_LOST_RESTARTS
                    } else {
                        repeat_restarts += 1;
                        repeat_restarts <= MAX_LANE_LOST_RESTARTS
                    };
                    if can_retry {
                        on_restart(&mut acc);
                        continue 'attempt;
                    }
                    return (acc, Err(FetchStop::Failed("연속조회 재시도 한도를 넘었습니다".to_owned())));
                }
                Err(FetchError::DailyLimit(msg)) => return (acc, Err(FetchStop::DailyLimit(msg))),
                Err(err) => return (acc, Err(FetchStop::Failed(err.to_string()))),
            }
        }
    }
}

pub async fn fetch_paged<Acc, Step>(
    ctx: &FetchContext<'_>,
    calendar: Option<&Calendar>,
    kind: HistoryRequestKind,
    unknown_as_empty: bool,
    shutdown: &mut watch::Receiver<bool>,
    aborted: &AtomicBool,
    mut step: Step,
) -> Result<Acc, FetchStop>
where
    Acc: Default,
    Step: FnMut(&mut Acc, HistoryFetchResponse) -> Result<bool, FetchStop>,
{
    let (acc, status) = fetch_paged_async(
        PagedFetch { ctx, calendar, kind, aborted },
        shutdown,
        Acc::default(),
        |acc| *acc = Acc::default(),
        |mut acc, response| {
            let res = step(&mut acc, response);
            async move { (acc, res) }
        },
    )
    .await;
    match status? {
        PagedStatus::Completed => Ok(acc),
        PagedStatus::UnknownSymbol if unknown_as_empty => Ok(Acc::default()),
        PagedStatus::UnknownSymbol => Err(FetchStop::Failed(FetchError::UnknownSymbol.to_string())),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteFetchPlan {
    pub feed: Feed,
    pub base_day: KstDate,
    pub stop_before_day: Option<KstDate>,
    pub max_day_inclusive: KstDate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinutePagesResult {
    pub days: Vec<MinuteDay>,
    pub reached_earliest: bool,
    pub oldest_complete_day: Option<KstDate>,
}

#[derive(Default)]
struct MinutePagesAcc {
    by_day: BTreeMap<KstDate, BTreeMap<MinuteOfDay, MinuteBar>>,
    dropped_boundary: Option<KstDate>,
}

pub async fn fetch_minute_pages(
    ctx: &FetchContext<'_>,
    calendar: Option<&Calendar>,
    plan: MinuteFetchPlan,
    shutdown: &mut watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<MinutePagesResult, FetchStop> {
    let MinuteFetchPlan { feed, base_day, stop_before_day, max_day_inclusive } = plan;
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Minute {
            code: code.as_str().to_owned(),
            venue,
            base: base_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexMinute {
            code: code.as_str().to_owned(),
            base: base_day.yyyymmdd(),
        },
    };
    let mut acc: MinutePagesAcc = fetch_paged(ctx, calendar, kind, true, shutdown, aborted, |acc: &mut MinutePagesAcc, response| {
        let has_next = response.next.is_some();
        let (rows, empty_response) = match response.payload {
            HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
        };
        let page_oldest = rows.iter().map(|(day, _)| *day).min();
        for (day, bar) in rows {
            if day <= max_day_inclusive {
                acc.by_day.entry(day).or_default().entry(bar.minute()).or_insert(bar);
            }
        }
        if empty_response || !has_next {
            return Ok(true);
        }
        if let Some(target) = stop_before_day
            && let Some(oldest) = page_oldest
            && oldest < target
        {
            acc.dropped_boundary = Some(oldest);
            return Ok(true);
        }
        Ok(false)
    })
    .await?;

    let reached_earliest = acc.dropped_boundary.is_none();
    if let Some(cut) = acc.dropped_boundary {
        acc.by_day.retain(|&day, _| day > cut);
    }

    let mut days = Vec::with_capacity(acc.by_day.len());
    for (day, bars_map) in acc.by_day {
        let bars: Vec<MinuteBar> = bars_map.into_values().collect();
        if !bars.is_empty() {
            days.push(MinuteDay::new(day, bars).map_err(|err| FetchStop::Failed(err.to_string()))?);
        }
    }

    let oldest_complete_day = if reached_earliest {
        days.first().map(MinuteDay::day)
    } else {
        let target = stop_before_day.expect("early stop requires stop_before_day");
        Some(days.first().map_or(target, |first| first.day().min(target)))
    };

    Ok(MinutePagesResult {
        days,
        reached_earliest,
        oldest_complete_day,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectorDailyFetch {
    pub bars: Vec<DailyBar>,
    pub reached_earliest: bool,
}

#[derive(Default)]
struct SectorDailyAcc {
    by_day: BTreeMap<KstDate, DailyBar>,
    reached_earliest: bool,
}

pub async fn fetch_sector_daily_pages(
    ctx: &FetchContext<'_>,
    calendar: Option<&Calendar>,
    code: IndexCode,
    base_day: KstDate,
    min_days: usize,
    shutdown: &mut watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<SectorDailyFetch, FetchStop> {
    let kind = HistoryRequestKind::IndexDaily {
        code: code.as_str().to_owned(),
        base: base_day.yyyymmdd(),
    };
    let (acc, status) = fetch_paged_async(
        PagedFetch { ctx, calendar, kind, aborted },
        shutdown,
        SectorDailyAcc::default(),
        |acc| *acc = SectorDailyAcc::default(),
        |mut acc, response| {
            let has_next = response.next.is_some();
            let result = match response.payload {
                HistoryPayload::Daily { rows, empty_response } => {
                    for bar in rows {
                        if bar.day <= base_day {
                            acc.by_day.entry(bar.day).or_insert(bar);
                        }
                    }
                    if empty_response || !has_next {
                        acc.reached_earliest = true;
                        Ok(true)
                    } else {
                        Ok(acc.by_day.len() >= min_days)
                    }
                }
                other => Err(FetchStop::Failed(format!("예상치 못한 업종 일봉 응답 형식: {other:?}"))),
            };
            async move { (acc, result) }
        },
    )
    .await;
    match status? {
        PagedStatus::Completed => Ok(SectorDailyFetch {
            bars: acc.by_day.into_values().collect(),
            reached_earliest: acc.reached_earliest,
        }),
        PagedStatus::UnknownSymbol => Ok(SectorDailyFetch {
            bars: Vec::new(),
            reached_earliest: true,
        }),
    }
}

pub struct ConcurrentRunner<Fut: Future> {
    stream: BufferUnordered<stream::Iter<std::vec::IntoIter<Fut>>>,
    aborted: Arc<AtomicBool>,
    stop: Option<RunnerStop>,
    last_heartbeat: i64,
}

pub fn start_concurrent<I, Fetch, Fut>(
    items: Vec<I>,
    ctx: &FetchContext<'_>,
    shutdown: &watch::Receiver<bool>,
    fetch: Fetch,
) -> ConcurrentRunner<Fut>
where
    Fetch: Fn(I, watch::Receiver<bool>, Arc<AtomicBool>) -> Fut,
    Fut: Future,
{
    let aborted = Arc::new(AtomicBool::new(false));
    let futs: Vec<Fut> = items
        .into_iter()
        .map(|item| fetch(item, shutdown.clone(), Arc::clone(&aborted)))
        .collect();
    ConcurrentRunner {
        stream: stream::iter(futs).buffer_unordered(ctx.max_in_flight.max(1)),
        aborted,
        stop: None,
        last_heartbeat: ctx.clock.now().unix(),
    }
}

impl<Fut: Future> ConcurrentRunner<Fut> {
    pub async fn next<Heartbeat>(&mut self, clock: &Clock, mut heartbeat: Heartbeat) -> Option<Fut::Output>
    where
        Heartbeat: FnMut(KstTime),
    {
        loop {
            let next_beat = KstTime::from_unix(self.last_heartbeat.saturating_add(STATUS_HEARTBEAT_SECS));
            tokio::select! {
                entry = self.stream.next() => {
                    let now = clock.now();
                    if now.unix().saturating_sub(self.last_heartbeat) >= STATUS_HEARTBEAT_SECS {
                        heartbeat(now);
                        self.last_heartbeat = now.unix();
                    }
                    return entry;
                }
                _ = clock.sleep_until(next_beat) => {
                    let now = clock.now();
                    if now.unix().saturating_sub(self.last_heartbeat) >= STATUS_HEARTBEAT_SECS {
                        heartbeat(now);
                        self.last_heartbeat = now.unix();
                    }
                }
            }
        }
    }

    pub fn record_stop(&mut self, stop: FetchStop) {
        match stop {
            FetchStop::Aborted | FetchStop::Failed(_) => {}
            FetchStop::DailyLimit(msg) => {
                self.aborted.store(true, Ordering::Relaxed);
                self.stop.get_or_insert(RunnerStop::DailyLimit(msg));
            }
            FetchStop::WindowClosed => {
                self.aborted.store(true, Ordering::Relaxed);
                self.stop.get_or_insert(RunnerStop::WindowClosed);
            }
            FetchStop::Shutdown => {
                self.aborted.store(true, Ordering::Relaxed);
                self.stop.get_or_insert(RunnerStop::Shutdown);
            }
        }
    }

    pub fn into_stop(self) -> Option<RunnerStop> {
        self.stop
    }
}
