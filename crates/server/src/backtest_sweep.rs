use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::header;
use axum::response::Response;
use backtest::{Market, Strategy};
use script::graph::ParamId;
use script::program::{Param, Program};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::backtest_run::{BODY_LIMIT, BacktestMetrics, BacktestService, EditionBars, metrics_of};
use crate::compute_gate::{CancelOnDrop, Stop, locked, resolve_owner};
use crate::http::{ApiFailure, AppState};
use crate::screener::Screener;
use crate::screener::memory::Edition;
use crate::user_routes::read_json;

pub const MAX_AXIS_VALUES: usize = 15;
pub const FREE_AXIS_VALUES: usize = 11;
pub const SWEEP_BATCH: usize = 4;
pub const SWEEP_TIME_LIMIT: Duration = Duration::from_secs(180);
pub const NDJSON: &str = "application/x-ndjson";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SweepSegment {
    #[default]
    All,
    InSample,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SweepRequest {
    pub source: String,
    pub x: u16,
    #[serde(default)]
    pub y: Option<u16>,
    #[serde(default)]
    #[ts(optional)]
    pub session: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub segment: Option<SweepSegment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SweepAxis {
    pub id: u16,
    pub label: String,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum SweepEvent {
    Started { x: SweepAxis, y: Option<SweepAxis>, cells: u32, generation: u32 },
    Cell { x: u32, y: u32, metrics: Option<Box<BacktestMetrics>>, error: Option<String> },
    Done { cells: u32, elapsed_ms: u32 },
    Stopped { reason: String, cells: u32 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Cell {
    pub x: usize,
    pub y: usize,
    pub params: Vec<(ParamId, f64)>,
}

pub(crate) fn round6(value: f64) -> f64 {
    (value * 1e6).round() / 1e6
}

pub fn axis_values(param: &Param) -> Vec<f64> {
    let integral = [param.low, param.high, param.default].iter().all(|v| v.fract() == 0.0);
    let all: Vec<f64> = match param.step.filter(|s| *s > 0.0) {
        Some(step) => {
            let count = ((param.high - param.low) / step + 1e-9).floor() as usize + 1;
            (0..count.min(100_000)).map(|k| round6(param.low + step * k as f64)).filter(|v| *v <= param.high + 1e-9).collect()
        }
        None if integral && param.high - param.low + 1.0 <= FREE_AXIS_VALUES as f64 => (param.low as i64..=param.high as i64).map(|v| v as f64).collect(),
        None => {
            let span = param.high - param.low;
            let mut values: Vec<f64> = (0..FREE_AXIS_VALUES).map(|k| param.low + span * k as f64 / (FREE_AXIS_VALUES - 1) as f64).map(|v| if integral { v.round() } else { round6(v) }).collect();
            values.dedup();
            values
        }
    };
    if all.len() <= MAX_AXIS_VALUES {
        return all;
    }
    let last = all.len() - 1;
    let mut picked: Vec<f64> = (0..MAX_AXIS_VALUES).map(|i| all[(i * last + (MAX_AXIS_VALUES - 1) / 2) / (MAX_AXIS_VALUES - 1)]).collect();
    picked.dedup();
    picked
}

pub fn coarse_first(columns: usize, rows: usize) -> Vec<(usize, usize)> {
    let mut seen = vec![false; columns * rows];
    let mut order = Vec::with_capacity(columns * rows);
    let widest = columns.max(rows).next_power_of_two();
    let mut stride = widest;
    while stride >= 1 {
        for y in (0..rows).step_by(stride) {
            for x in (0..columns).step_by(stride) {
                if !std::mem::replace(&mut seen[y * columns + x], true) {
                    order.push((x, y));
                }
            }
        }
        stride /= 2;
    }
    order
}

pub fn cells(program: &Program, x: u16, y: Option<u16>) -> Result<(SweepAxis, Option<SweepAxis>, Vec<Cell>), String> {
    let axis = |id: u16| -> Result<(SweepAxis, ParamId), String> {
        let param = program.params.get(usize::from(id)).ok_or_else(|| format!("param #{id}{} 코드에 없습니다", josa::particle(&id.to_string(), "이", "가")))?;
        let label = param.label.clone().or_else(|| param.name.clone()).unwrap_or_else(|| format!("param #{id}"));
        Ok((SweepAxis { id, label, values: axis_values(param) }, param.id))
    };
    if y == Some(x) {
        return Err("두 축에 같은 param을 고를 수 없습니다".into());
    }
    let (x_axis, x_id) = axis(x)?;
    let y_axis = y.map(axis).transpose()?;
    let rows = y_axis.as_ref().map_or(1, |(a, _)| a.values.len());
    let order = coarse_first(x_axis.values.len(), rows);
    let cells = order
        .into_iter()
        .map(|(cx, cy)| {
            let mut params = vec![(x_id, x_axis.values[cx])];
            if let Some((axis, id)) = &y_axis {
                params.push((*id, axis.values[cy]));
            }
            Cell { x: cx, y: cy, params }
        })
        .collect();
    Ok((x_axis, y_axis.map(|(a, _)| a), cells))
}

pub type Outcome = Result<BacktestMetrics, String>;

fn cell_metrics(rules: &backtest::Rules, simulation: &backtest::Simulation, segment: SweepSegment) -> Outcome {
    match segment {
        SweepSegment::All => {
            let depth = backtest::metrics::drawdown(&simulation.equity);
            let months = backtest::metrics::monthly(&simulation.dates, &simulation.equity, rules.capital);
            Ok(metrics_of(&backtest::metrics::metrics(simulation, rules.capital, rules.periods_per_year(), &depth, &months)))
        }
        SweepSegment::InSample => {
            let Some(split) = rules.effective_holdout().split_index(&simulation.dates) else {
                return Err("표본 안·밖 구간을 나눌 수 없습니다. `holdout(...)` 기준일이나 기간을 확인하세요".into());
            };
            let split_day = simulation.dates[split];
            Ok(metrics_of(&backtest::metrics::segment(simulation, rules.capital, rules.periods_per_year(), None, Some(split_day))))
        }
    }
}

pub fn run_batch(edition: &Edition, program: &Program, batch: &[Cell], segment: SweepSegment, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<Outcome>, Stop> {
    let strategies: Vec<Result<Strategy, String>> = batch.iter().map(|cell| Strategy::with_params(program.clone(), &cell.params).map_err(|e| e.to_string())).collect();
    let valid: Vec<usize> = (0..batch.len()).filter(|&k| strategies[k].is_ok()).collect();
    let Some(&first) = valid.first() else {
        return Ok(strategies.into_iter().map(|s| Err(s.err().unwrap_or_default())).collect());
    };
    let base = strategies[first].as_ref().map_err(|_| Stop::Cancelled)?;
    if base.has_cross() {
        let mut outcomes = Vec::with_capacity(batch.len());
        for strategy in &strategies {
            outcomes.push(match strategy {
                Ok(strategy) => {
                    let series_used = strategy.program().series_used();
                    let narrowed = crate::backtest_run::narrowed_rules(edition, strategy.rules(), &series_used);
                    let rules = narrowed.as_ref().unwrap_or(strategy.rules());
                    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(Stop::Cancelled) };
                    let signals = crate::backtest_input::compute_signals(&prepared, strategy, should_stop)?;
                    let simulation = crate::backtest_run::verdict::simulate_raw_ref(rules, &prepared, &signals, should_stop)?;
                    cell_metrics(rules, &simulation, segment)
                }
                Err(why) => Err(why.clone()),
            });
        }
        return Ok(outcomes);
    }
    let Some(prepared) = crate::backtest_input::prepare(edition, base) else { return Err(Stop::Cancelled) };
    let cell_params: Vec<Vec<(ParamId, f64)>> = valid.iter().map(|&k| batch[k].params.clone()).collect();
    let signals: Vec<(usize, Vec<Result<backtest::Signals, backtest::StrategyError>>)> = crate::backtest_input::parallel(&prepared.stocks, should_stop, |s| {
        let data = prepared.data(s);
        (s, base.sweep_signals(&prepared.stock(s, &data), &data.frames(), &cell_params))
    })?;
    let (bars, codes, calendar) = (prepared.bars, &prepared.codes, &prepared.calendar);
    let mut per_cell: Vec<Vec<(usize, backtest::Signals)>> = valid.iter().map(|_| Vec::with_capacity(signals.len())).collect();
    for (s, outcomes) in signals {
        for (slot, outcome) in outcomes.into_iter().enumerate() {
            if let Ok(signals) = outcome {
                per_cell[slot].push((s, signals));
            }
        }
    }
    let narrowed: Vec<Option<backtest::Rules>> = strategies.iter().map(|s| s.as_ref().ok().and_then(|s| crate::backtest_run::narrowed_rules(edition, s.rules(), &s.program().series_used()))).collect();
    let stop_reason = Mutex::new(None);
    let simulated: Vec<Result<backtest::Simulation, backtest::BacktestError>> = std::thread::scope(|scope| {
        let handles: Vec<_> = valid
            .iter()
            .zip(per_cell)
            .map(|(&k, signals)| {
                let (strategies, codes, calendar, stop_reason, sale_taxed, boards, narrowed) = (&strategies, &codes, &calendar, &stop_reason, &prepared.sale_taxed, &prepared.boards, &narrowed);
                scope.spawn(move || {
                    let strategy = strategies[k].as_ref().expect("고른 칸은 전략이 있다");
                    let mut markets: Vec<Market<EditionBars>> = signals
                        .into_iter()
                        .map(|(s, signals)| {
                            let range = bars.range(s);
                            Market { bars: EditionBars { code: &codes[s], days: bars.cells(range.clone()), bars, start: range.start, taxed: sale_taxed[s], board: boards[s] }, signals }
                        })
                        .collect();
                    backtest::simulate_raw(narrowed[k].as_ref().unwrap_or(strategy.rules()), calendar, &mut markets, &|| match should_stop() {
                        Some(stop) => {
                            *locked(stop_reason) = Some(stop);
                            true
                        }
                        None => false,
                    })
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap_or(Err(backtest::BacktestError::Stopped))).collect()
    });
    if let Some(stop) = *locked(&stop_reason) {
        return Err(stop);
    }
    let mut simulations: HashMap<usize, Result<backtest::Simulation, backtest::BacktestError>> = valid.iter().copied().zip(simulated).collect();
    Ok(strategies
        .into_iter()
        .enumerate()
        .map(|(k, strategy)| match strategy {
            Err(why) => Err(why),
            Ok(strategy) => match simulations.remove(&k) {
                Some(Ok(simulation)) => cell_metrics(narrowed[k].as_ref().unwrap_or(strategy.rules()), &simulation, segment),
                Some(Err(e)) => Err(e.to_string()),
                None => Err("이 칸을 계산하지 못했습니다".into()),
            },
        })
        .collect())
}

impl BacktestService {
    fn claim_sweep(&self, owner: &str) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(previous) = locked(&self.sweeps).insert(owner.to_string(), cancel.clone()) {
            previous.store(true, Ordering::SeqCst);
        }
        cancel
    }
}

fn line(event: &SweepEvent) -> Bytes {
    let mut text = serde_json::to_vec(event).expect("스윕 사건은 언제나 직렬화된다");
    text.push(b'\n');
    Bytes::from(text)
}

pub struct SweepJob {
    pub program: Program,
    pub cells: Vec<Cell>,
    pub segment: SweepSegment,
}

pub async fn drive(service: Arc<BacktestService>, edition: Arc<Edition>, job: SweepJob, cancel: Arc<AtomicBool>, time_limit: Duration, send: tokio::sync::mpsc::Sender<SweepEvent>) {
    drive_queued(service, edition, job, None, cancel, time_limit, send).await;
}

pub(crate) async fn drive_queued(service: Arc<BacktestService>, edition: Arc<Edition>, job: SweepJob, mut queued: Option<crate::backtest_run::QueuedSweep>, cancel: Arc<AtomicBool>, time_limit: Duration, send: tokio::sync::mpsc::Sender<SweepEvent>) {
    let started = Instant::now();
    let deadline = started + time_limit;
    let program = Arc::new(job.program);
    let segment = job.segment;
    let mut done = 0u32;
    let stop_of = |flag: &AtomicBool| if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None };
    for batch in job.cells.chunks(SWEEP_BATCH) {
        if let Some(stop) = stop_of(&cancel) {
            let _ = send.send(stopped(stop, done, time_limit)).await;
            return;
        }
        let permit = tokio::select! {
            permit = service.permit_counted(queued.take()) => permit,
            _ = send.closed() => {
                cancel.store(true, Ordering::SeqCst);
                return;
            }
            _ = cancelled(&cancel) => {
                let _ = send.send(stopped(Stop::Cancelled, done, time_limit)).await;
                return;
            }
        };
        let Some(_permit) = permit else { return };
        let (edition, program, batch_cells, flag) = (edition.clone(), program.clone(), batch.to_vec(), cancel.clone());
        let outcome = tokio::task::spawn_blocking(move || run_batch(&edition, &program, &batch_cells, segment, &|| if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None })).await;
        let outcomes = match outcome {
            Ok(Ok(outcomes)) => outcomes,
            Ok(Err(stop)) => {
                let _ = send.send(stopped(stop, done, time_limit)).await;
                return;
            }
            Err(_) => {
                let _ = send.send(SweepEvent::Stopped { reason: "스윕 작업이 끝나지 못했습니다".into(), cells: done }).await;
                return;
            }
        };
        for (cell, outcome) in batch.iter().zip(outcomes) {
            let (metrics, error) = match outcome {
                Ok(metrics) => (Some(Box::new(metrics)), None),
                Err(why) => (None, Some(why)),
            };
            done += 1;
            if send.send(SweepEvent::Cell { x: cell.x as u32, y: cell.y as u32, metrics, error }).await.is_err() {
                cancel.store(true, Ordering::SeqCst);
                return;
            }
        }
    }
    let _ = send.send(SweepEvent::Done { cells: done, elapsed_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32 }).await;
}

async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn stopped(stop: Stop, cells: u32, limit: Duration) -> SweepEvent {
    let reason = match stop {
        Stop::Cancelled => "취소했거나 새 스윕이 들어와 멈췄습니다".to_string(),
        Stop::TimeLimit => format!("스윕 시간 한도 {}초를 넘어 멈췄습니다", limit.as_secs()),
    };
    SweepEvent::Stopped { reason, cells }
}

pub async fn sweep_from(screener: &Screener, service: &Arc<BacktestService>, body: Body, owner_of: impl FnOnce(Option<&str>) -> Result<String, ApiFailure>) -> Result<Response, ApiFailure> {
    let request: SweepRequest = read_json(body, BODY_LIMIT, "스윕 본문").await?;
    let owner = owner_of(request.session.as_deref())?;
    let program = crate::backtest_run::compile_program(&request.source)?;
    let (x, y, cells) = cells(&program, request.x, request.y).map_err(ApiFailure::bad_request)?;
    crate::backtest_run::refuse_minute(&Strategy::with_params(program.clone(), &[]).map_err(|e| ApiFailure::bad_request(e.to_string()))?)?;
    let segment = request.segment.unwrap_or_default();
    let edition = screener.current_edition().await?;
    let queued = service.queue_sweep("스윕")?;
    let cancel = service.claim_sweep(&owner);
    let (send, receive) = tokio::sync::mpsc::channel::<SweepEvent>(64);
    let started = SweepEvent::Started { x, y, cells: cells.len() as u32, generation: edition.generation().min(u64::from(u32::MAX)) as u32 };
    let _ = send.send(started).await;
    tokio::spawn(drive_queued(service.clone(), edition, SweepJob { program, cells, segment }, Some(queued), cancel.clone(), SWEEP_TIME_LIMIT, send));
    let guard = CancelOnDrop(cancel);
    let stream = futures::stream::unfold((receive, guard), |(mut receive, guard)| async move { receive.recv().await.map(|event| (Ok::<Bytes, Infallible>(line(&event)), (receive, guard))) });
    Ok(Response::builder().header(header::CONTENT_TYPE, NDJSON).header(header::CACHE_CONTROL, "no-store").body(Body::from_stream(stream)).expect("스윕 응답 머리는 언제나 맞다"))
}

pub async fn sweep(State(st): State<Arc<AppState>>, body: Body) -> Result<Response, ApiFailure> {
    sweep_from(&st.screener, &st.backtest, body, |session| Ok(resolve_owner(session))).await
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::backtest_run::compute;
    use crate::backtest_run::tests::{market, open_days};

    const SOURCE: &str = "strategy(\"스윕\", capital=100000000)\nfast = param(5, 3, 9, step=2, label=\"빠른 선\")\nloss = param(8, 4, 12, step=4, label=\"손절\")\nbuy(when=cross_up(sma(close, fast), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, fast), sma(close, 20)))\nstop_loss(loss)\n";

    fn param(low: f64, high: f64, default: f64, step: Option<f64>) -> Param {
        let program = script::compile(&format!("n = param({default}, {low}, {high}{})\nbuy(when=close > n)\n", step.map_or_else(String::new, |s| format!(", step={s}")))).unwrap();
        program.params[0].clone()
    }

    #[test]
    fn a_missing_param_is_named_with_the_particle_its_number_takes() {
        let program = script::compile(SOURCE).unwrap();
        assert_eq!(cells(&program, 6, None).unwrap_err(), "param #6이 코드에 없습니다");
        assert_eq!(cells(&program, 9, None).unwrap_err(), "param #9가 코드에 없습니다");
    }

    #[test]
    fn axis_values_follow_the_step_keep_both_ends_and_stay_whole_for_whole_params() {
        assert_eq!(axis_values(&param(10.0, 30.0, 20.0, Some(5.0))), [10.0, 15.0, 20.0, 25.0, 30.0]);
        assert_eq!(axis_values(&param(1.0, 2.0, 1.5, Some(0.25))), [1.0, 1.25, 1.5, 1.75, 2.0]);
        let many = axis_values(&param(10.0, 180.0, 60.0, Some(5.0)));
        assert_eq!((many.len(), many[0], *many.last().unwrap()), (MAX_AXIS_VALUES, 10.0, 180.0));
        assert!(many.iter().all(|v| (v - 10.0) % 5.0 == 0.0), "고른 값도 step 위에 있다: {many:?}");
        assert_eq!(axis_values(&param(3.0, 8.0, 5.0, None)), [3.0, 4.0, 5.0, 6.0, 7.0, 8.0]);
        let whole = axis_values(&param(10.0, 200.0, 20.0, None));
        assert!(whole.len() <= FREE_AXIS_VALUES && whole.iter().all(|v| v.fract() == 0.0) && whole[0] == 10.0 && *whole.last().unwrap() == 200.0, "{whole:?}");
        assert_eq!(axis_values(&param(0.0, 1.0, 0.5, None)).len(), FREE_AXIS_VALUES);
    }

    #[test]
    fn the_coarse_grid_comes_first_and_every_cell_comes_once() {
        let order = coarse_first(5, 3);
        assert_eq!(order.len(), 15);
        let mut sorted = order.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), 15);
        assert_eq!(&order[..2], &[(0, 0), (4, 0)]);
        assert_eq!(&order[2..6], &[(2, 0), (0, 2), (2, 2), (4, 2)]);
        assert_eq!(coarse_first(1, 1), [(0, 0)]);
    }

    #[test]
    fn the_axes_must_be_two_different_params_of_the_code() {
        let program = script::compile(SOURCE).unwrap();
        assert!(cells(&program, 0, Some(0)).is_err());
        assert!(cells(&program, 0, Some(7)).is_err());
        let (x, y, all) = cells(&program, 0, Some(1)).unwrap();
        assert_eq!((x.label.as_str(), x.values.clone(), y.clone().unwrap().values), ("빠른 선", vec![3.0, 5.0, 7.0, 9.0], vec![4.0, 8.0, 12.0]));
        assert_eq!(all.len(), 12);
        let (_, none, row) = cells(&program, 1, None).unwrap();
        assert!(none.is_none());
        assert_eq!(row.iter().map(|c| c.params.clone()).collect::<Vec<_>>(), [vec![(ParamId(1), 4.0)], vec![(ParamId(1), 12.0)], vec![(ParamId(1), 8.0)]], "끝 값부터, 그 사이를 나중에");
    }

    #[test]
    fn every_sweep_cell_equals_a_single_run_with_the_same_values() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let edition = Edition::load(&store).unwrap();
        let program = script::compile(SOURCE).unwrap();
        let (_, _, all) = cells(&program, 0, Some(1)).unwrap();
        let never = || None;
        let mut swept = Vec::new();
        for batch in all.chunks(SWEEP_BATCH) {
            swept.extend(batch.iter().cloned().zip(run_batch(&edition, &program, batch, SweepSegment::All, &never).unwrap()));
        }
        assert_eq!(swept.len(), 12);
        let mut distinct = std::collections::HashSet::new();
        for (cell, outcome) in swept {
            let single = compute(&edition, &Strategy::with_params(program.clone(), &cell.params).unwrap(), &never).unwrap();
            let metrics = outcome.unwrap();
            assert_eq!(metrics, single.metrics, "칸 {:?}", cell.params);
            distinct.insert(format!("{:?}", metrics.total_return));
        }
        assert!(distinct.len() > 3, "param이 결과를 바꾸는 시험이어야 한다: {distinct:?}");
    }

    async fn events_of(cancel_after: Option<usize>, cancel_first: bool) -> (Vec<SweepEvent>, usize) {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 260);
        let (_dir, store) = market(6, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let program = script::compile(SOURCE).unwrap();
        let (_, _, all) = cells(&program, 0, Some(1)).unwrap();
        let total = all.len();
        let cancel = Arc::new(AtomicBool::new(cancel_first));
        let (send, mut receive) = tokio::sync::mpsc::channel(1);
        let task = tokio::spawn(drive(Arc::new(BacktestService::default()), edition, SweepJob { program, cells: all, segment: SweepSegment::All }, cancel.clone(), SWEEP_TIME_LIMIT, send));
        let mut events = Vec::new();
        while let Some(event) = receive.recv().await {
            if matches!(event, SweepEvent::Cell { .. }) && Some(events.iter().filter(|e| matches!(e, SweepEvent::Cell { .. })).count() + 1) == cancel_after {
                cancel.store(true, Ordering::SeqCst);
            }
            events.push(event);
        }
        task.await.unwrap();
        (events, total)
    }

    #[tokio::test]
    async fn a_sweep_streams_every_cell_then_done() {
        let (events, total) = events_of(None, false).await;
        assert_eq!(events.iter().filter(|e| matches!(e, SweepEvent::Cell { metrics: Some(_), .. })).count(), total);
        assert!(matches!(events.last(), Some(SweepEvent::Done { cells, .. }) if *cells as usize == total));
    }

    #[tokio::test]
    async fn cancelling_leaves_the_remaining_cells_uncomputed() {
        let (events, total) = events_of(Some(1), false).await;
        let computed = events.iter().filter(|e| matches!(e, SweepEvent::Cell { .. })).count();
        assert_eq!(computed, SWEEP_BATCH, "취소한 묶음까지만 계산하고 남은 {}칸은 계산하지 않는다", total - computed);
        assert!(matches!(events.last(), Some(SweepEvent::Stopped { cells, .. }) if *cells as usize == SWEEP_BATCH));
        let (events, _) = events_of(None, true).await;
        assert_eq!(events, [SweepEvent::Stopped { reason: "취소했거나 새 스윕이 들어와 멈췄습니다".into(), cells: 0 }]);
    }

    async fn waiting_sweep(service: &Arc<BacktestService>, owner_cancel: Arc<AtomicBool>) -> (tokio::task::JoinHandle<()>, tokio::sync::mpsc::Receiver<SweepEvent>) {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 260);
        let (_dir, store) = market(6, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let program = script::compile(SOURCE).unwrap();
        let (_, _, all) = cells(&program, 0, Some(1)).unwrap();
        let (send, receive) = tokio::sync::mpsc::channel(64);
        let task = tokio::spawn(drive(service.clone(), edition, SweepJob { program, cells: all, segment: SweepSegment::All }, owner_cancel, SWEEP_TIME_LIMIT, send));
        while service.waiting_count() == 0 {
            tokio::task::yield_now().await;
        }
        (task, receive)
    }

    #[tokio::test]
    async fn a_sweep_waiting_for_a_slot_fills_the_queue_so_other_accounts_are_refused() {
        let service = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT).with_queue_limit(1));
        let held = service.occupy().await;
        let (task, receive) = waiting_sweep(&service, Arc::new(AtomicBool::new(false))).await;
        assert_eq!(service.waiting_count(), 1);
        let refused = service.queue_sweep("스윕").err().unwrap().into_body();
        assert_eq!(refused.code, crate::api::ApiErrorCode::KiwoomUnavailable);
        drop(receive);
        task.await.unwrap();
        assert_eq!(service.waiting_count(), 0);
        drop(held);
    }

    #[tokio::test]
    async fn a_sweep_admitted_on_a_free_slot_keeps_it_so_no_other_run_can_push_the_queue_past_the_limit() {
        let service = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT).with_queue_limit(1));
        let first = service.queue_sweep("스윕").unwrap();
        let second = service.queue_sweep("스윕").unwrap();
        assert!(service.permits.try_acquire().is_err(), "예약한 빈 자리는 다른 실행이 가져가지 못한다");
        assert_eq!(service.waiting_count(), 1);
        assert!(service.queue_sweep("스윕").is_err(), "세 번째 스윕은 대기열이 가득 차 거절된다");
        drop((first, second));
        assert_eq!(service.waiting_count(), 0);
        assert!(service.permits.try_acquire().is_ok(), "쓰지 않고 버린 예약은 자리를 돌려준다");
    }

    #[tokio::test]
    async fn a_sweep_admitted_on_a_free_slot_runs_on_that_slot_and_gives_it_back() {
        let service = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT).with_queue_limit(1));
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 260);
        let (_dir, store) = market(6, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let program = script::compile(SOURCE).unwrap();
        let (_, _, all) = cells(&program, 0, Some(1)).unwrap();
        let queued = service.queue_sweep("스윕").unwrap();
        let (send, mut receive) = tokio::sync::mpsc::channel(64);
        drive_queued(service.clone(), edition, SweepJob { program, cells: all, segment: SweepSegment::All }, Some(queued), Arc::new(AtomicBool::new(false)), SWEEP_TIME_LIMIT, send).await;
        let mut finished = false;
        while let Some(event) = receive.recv().await {
            finished |= matches!(event, SweepEvent::Done { .. });
        }
        assert!(finished);
        assert_eq!(service.waiting_count(), 0);
        assert!(service.permits.try_acquire().is_ok());
    }

    #[tokio::test]
    async fn sweeps_started_together_never_queue_past_the_limit() {
        let service = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT).with_queue_limit(2));
        let held = service.occupy().await;
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 260);
        let (_dir, store) = market(6, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let program = script::compile(SOURCE).unwrap();
        let (_, _, all) = cells(&program, 0, Some(1)).unwrap();
        let mut tasks = Vec::new();
        let mut receivers = Vec::new();
        let mut admitted = 0;
        for _ in 0..5 {
            let Ok(queued) = service.queue_sweep("스윕") else { continue };
            admitted += 1;
            let (send, receive) = tokio::sync::mpsc::channel(64);
            receivers.push(receive);
            tasks.push(tokio::spawn(drive_queued(service.clone(), edition.clone(), SweepJob { program: program.clone(), cells: all.clone(), segment: SweepSegment::All }, Some(queued), Arc::new(AtomicBool::new(false)), SWEEP_TIME_LIMIT, send)));
        }
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        assert_eq!((admitted, service.waiting_count()), (2, 2));
        drop(receivers);
        for task in tasks {
            task.await.unwrap();
        }
        assert_eq!(service.waiting_count(), 0);
        drop(held);
    }

    #[tokio::test]
    async fn a_disconnect_or_a_newer_sweep_stops_a_sweep_that_is_still_waiting_for_a_slot() {
        let service = Arc::new(BacktestService::new(1, crate::backtest_run::TIME_LIMIT).with_queue_limit(1));
        let held = service.occupy().await;
        let (task, receive) = waiting_sweep(&service, Arc::new(AtomicBool::new(false))).await;
        drop(receive);
        tokio::time::timeout(Duration::from_secs(5), task).await.expect("끊긴 스윕은 자리를 기다리지 않는다").unwrap();
        assert_eq!(service.waiting_count(), 0);
        let replaced = Arc::new(AtomicBool::new(false));
        let (task, mut receive) = waiting_sweep(&service, replaced.clone()).await;
        replaced.store(true, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(5), task).await.expect("새 스윕이 들어오면 기다리던 스윕이 멈춘다").unwrap();
        assert!(matches!(receive.recv().await, Some(SweepEvent::Stopped { cells: 0, .. })));
        assert_eq!(service.waiting_count(), 0);
        drop(held);
    }

    #[tokio::test]
    async fn in_sample_sweep_cell_equals_verdict_in_sample() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let never = || None;
        let service = BacktestService::default();

        for source in [
            format!("{SOURCE}holdout(30)\n"),
            format!("{SOURCE}holdout(from=\"{}\")\n", days[180]),
            "k = param(2, 1, 3, step=1)\nbuy(when=rank_top(roc(close, 10), k), rank=roc(close, 10))\ntime_stop(5)\nholdout(30)\n".to_string(),
        ] {
            let program = script::compile(&source).unwrap();
            let y = (program.params.len() >= 2).then_some(1);
            let (_, _, all) = cells(&program, 0, y).unwrap();
            let mut swept = Vec::new();
            for batch in all.chunks(SWEEP_BATCH) {
                swept.extend(batch.iter().cloned().zip(run_batch(&edition, &program, batch, SweepSegment::InSample, &never).unwrap()));
            }
            for (cell, outcome) in swept {
                let params = cell.params.iter().map(|&(id, value)| crate::backtest_run::BacktestParamValue { id: id.0, value }).collect();
                let verdict = service.verdict(edition.clone(), crate::backtest_run::BacktestRequest { source: source.clone(), params, session: None }, "sweep").await.unwrap();
                assert_eq!(outcome.unwrap(), verdict.in_sample, "칸 {:?}", cell.params);
            }
        }
    }

    #[test]
    fn sweep_request_defaults_segment_to_all() {
        let omitted: SweepRequest = serde_json::from_str(r#"{"source":"x","x":0}"#).unwrap();
        assert_eq!(omitted.segment.unwrap_or_default(), SweepSegment::All);
        let in_sample: SweepRequest = serde_json::from_str(r#"{"source":"x","x":0,"segment":"in_sample"}"#).unwrap();
        assert_eq!(in_sample.segment, Some(SweepSegment::InSample));
        let all: SweepRequest = serde_json::from_str(r#"{"source":"x","x":0,"segment":"all"}"#).unwrap();
        assert_eq!(all.segment, Some(SweepSegment::All));
    }
}
