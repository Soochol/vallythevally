use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::header;
use axum::response::Response;
use axum::Extension;
use backtest::{Market, Stock, Strategy};
use script::graph::ParamId;
use script::program::{Param, Program};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api;
use crate::backtest_run::{BODY_LIMIT, BacktestMetrics, BacktestService, CancelOnDrop, EditionBars, OPERATOR_LANE, Stop, columns, date_of, domain_period, locked, metrics_of};
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::screener::memory::Edition;
use crate::user_routes::read_json;

pub const MAX_AXIS_VALUES: usize = 15;
pub const FREE_AXIS_VALUES: usize = 11;
pub const SWEEP_BATCH: usize = 4;
pub const SWEEP_TIME_LIMIT: Duration = Duration::from_secs(180);
pub const NDJSON: &str = "application/x-ndjson";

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
    Cell { x: u32, y: u32, metrics: Option<BacktestMetrics>, error: Option<String> },
    Done { cells: u32, elapsed_ms: u32 },
    Stopped { reason: String, cells: u32 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Cell {
    pub x: usize,
    pub y: usize,
    pub params: Vec<(ParamId, f64)>,
}

fn round6(value: f64) -> f64 {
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
        let param = program.params.get(usize::from(id)).ok_or_else(|| format!("param #{id}이 코드에 없습니다"))?;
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

pub fn run_batch(edition: &Edition, program: &Program, batch: &[Cell], should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<Outcome>, Stop> {
    let strategies: Vec<Result<Strategy, String>> = batch.iter().map(|cell| Strategy::with_params(program.clone(), &cell.params).map_err(|e| e.to_string())).collect();
    let valid: Vec<usize> = (0..batch.len()).filter(|&k| strategies[k].is_ok()).collect();
    let Some(&first) = valid.first() else {
        return Ok(strategies.into_iter().map(|s| Err(s.err().unwrap_or_default())).collect());
    };
    let base = strategies[first].as_ref().map_err(|_| Stop::Cancelled)?;
    let rules = base.rules();
    let period = domain_period(rules.period);
    let Some(bars) = edition.period_bars(period) else { return Err(Stop::Cancelled) };
    let calendar: Vec<backtest::Date> = edition.cell_last_days(period).into_iter().map(date_of).collect();
    let codes: Vec<String> = edition.stock_codes().map(|c| c.as_str().to_string()).collect();
    let stocks: Vec<usize> = (0..codes.len()).filter(|&s| !bars.range(s).is_empty()).collect();
    let cell_params: Vec<Vec<(ParamId, f64)>> = valid.iter().map(|&k| batch[k].params.clone()).collect();
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, 8);
    let chunk = stocks.len().div_ceil(workers).max(1);
    let stop_seen = AtomicBool::new(false);
    let signals: Vec<(usize, Vec<Result<backtest::Signals, backtest::StrategyError>>)> = std::thread::scope(|scope| {
        let handles: Vec<_> = stocks
            .chunks(chunk)
            .map(|part| {
                let (codes, stop_seen, cell_params) = (&codes, &stop_seen, &cell_params);
                scope.spawn(move || {
                    let mut out = Vec::with_capacity(part.len());
                    for &s in part {
                        if stop_seen.load(Ordering::Relaxed) || should_stop().is_some() {
                            stop_seen.store(true, Ordering::Relaxed);
                            break;
                        }
                        let range = bars.range(s);
                        let c = columns(bars, range.clone());
                        let stock = Stock { code: &codes[s], days: bars.cells(range), open: &c.open, high: &c.high, low: &c.low, close: &c.close, volume: &c.volume, value: &c.value };
                        out.push((s, base.sweep_signals(&stock, cell_params)));
                    }
                    out
                })
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    if let Some(stop) = should_stop() {
        return Err(stop);
    }
    let mut per_cell: Vec<Vec<(usize, backtest::Signals)>> = valid.iter().map(|_| Vec::with_capacity(signals.len())).collect();
    for (s, outcomes) in signals {
        for (slot, outcome) in outcomes.into_iter().enumerate() {
            if let Ok(signals) = outcome {
                per_cell[slot].push((s, signals));
            }
        }
    }
    let stop_reason = Mutex::new(None);
    let simulated: Vec<Result<backtest::Report, backtest::BacktestError>> = std::thread::scope(|scope| {
        let handles: Vec<_> = valid
            .iter()
            .zip(per_cell)
            .map(|(&k, signals)| {
                let (strategies, codes, calendar, stop_reason) = (&strategies, &codes, &calendar, &stop_reason);
                scope.spawn(move || {
                    let strategy = strategies[k].as_ref().expect("고른 칸은 전략이 있다");
                    let markets: Vec<Market<EditionBars>> = signals
                        .into_iter()
                        .map(|(s, signals)| {
                            let range = bars.range(s);
                            Market { bars: EditionBars { code: &codes[s], days: bars.cells(range.clone()), bars, start: range.start }, signals }
                        })
                        .collect();
                    backtest::simulate_markets(strategy.rules(), calendar, markets, &|| match should_stop() {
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
    let mut reports: HashMap<usize, Result<backtest::Report, backtest::BacktestError>> = valid.iter().copied().zip(simulated).collect();
    Ok(strategies
        .into_iter()
        .enumerate()
        .map(|(k, strategy)| match strategy {
            Err(why) => Err(why),
            Ok(_) => match reports.remove(&k) {
                Some(Ok(report)) => Ok(metrics_of(&report.metrics)),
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

pub async fn drive(service: Arc<BacktestService>, edition: Arc<Edition>, program: Program, cells: Vec<Cell>, cancel: Arc<AtomicBool>, time_limit: Duration, send: tokio::sync::mpsc::Sender<SweepEvent>) {
    let started = Instant::now();
    let deadline = started + time_limit;
    let program = Arc::new(program);
    let mut done = 0u32;
    let stop_of = |flag: &AtomicBool| if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None };
    for batch in cells.chunks(SWEEP_BATCH) {
        if let Some(stop) = stop_of(&cancel) {
            let _ = send.send(stopped(stop, done, time_limit)).await;
            return;
        }
        let Ok(_permit) = service.permits.acquire().await else { return };
        let (edition, program, batch_cells, flag) = (edition.clone(), program.clone(), batch.to_vec(), cancel.clone());
        let outcome = tokio::task::spawn_blocking(move || run_batch(&edition, &program, &batch_cells, &|| if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None })).await;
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
                Ok(metrics) => (Some(metrics), None),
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

fn stopped(stop: Stop, cells: u32, limit: Duration) -> SweepEvent {
    let reason = match stop {
        Stop::Cancelled => "취소했거나 새 스윕이 들어와 멈췄습니다".to_string(),
        Stop::TimeLimit => format!("스윕 시간 한도 {}초를 넘어 멈췄습니다", limit.as_secs()),
    };
    SweepEvent::Stopped { reason, cells }
}

pub async fn sweep(State(st): State<Arc<AppState>>, public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>, body: Body) -> Result<Response, ApiFailure> {
    let request: SweepRequest = read_json(body, BODY_LIMIT, "스윕 본문").await?;
    let owner = match (public, principal) {
        (Some(_), Some(Extension(principal))) => format!("account:{}", principal.key),
        (Some(_), None) => return Err(ApiFailure::new(api::ApiErrorCode::SignedOut, "로그인한 뒤 스윕을 실행할 수 있습니다")),
        (None, _) => request.session.as_deref().filter(|s| !s.is_empty() && s.len() <= 64).map_or_else(|| OPERATOR_LANE.to_string(), |s| format!("session:{s}")),
    };
    let program = script::compile(&request.source).map_err(|d| ApiFailure::bad_request(d.first().map_or_else(|| "코드에 오류가 있습니다".to_string(), |d| d.to_string())))?;
    let (x, y, cells) = cells(&program, request.x, request.y).map_err(ApiFailure::bad_request)?;
    Strategy::with_params(program.clone(), &[]).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let edition = st.screener.current_edition().await?;
    let cancel = st.backtest.claim_sweep(&owner);
    let (send, receive) = tokio::sync::mpsc::channel::<SweepEvent>(64);
    let started = SweepEvent::Started { x, y, cells: cells.len() as u32, generation: edition.generation().min(u64::from(u32::MAX)) as u32 };
    let _ = send.send(started).await;
    tokio::spawn(drive(st.backtest.clone(), edition, program, cells, cancel.clone(), SWEEP_TIME_LIMIT, send));
    let guard = CancelOnDrop(cancel);
    let stream = futures::stream::unfold((receive, guard), |(mut receive, guard)| async move { receive.recv().await.map(|event| (Ok::<Bytes, Infallible>(line(&event)), (receive, guard))) });
    Ok(Response::builder().header(header::CONTENT_TYPE, NDJSON).header(header::CACHE_CONTROL, "no-store").body(Body::from_stream(stream)).expect("스윕 응답 머리는 언제나 맞다"))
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
            swept.extend(batch.iter().cloned().zip(run_batch(&edition, &program, batch, &never).unwrap()));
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
        let task = tokio::spawn(drive(Arc::new(BacktestService::default()), edition, program, all, cancel.clone(), SWEEP_TIME_LIMIT, send));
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
}
