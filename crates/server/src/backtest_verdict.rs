use std::collections::HashMap;
use std::sync::Mutex;

use backtest::{BacktestError, Market, Strategy};
use script::graph::ParamId;
use script::plan::ParamSet;
use script::program::Param;
use serde::Serialize;
use ts_rs::TS;

use crate::backtest_input::Prepared;
use crate::backtest_run::{BacktestMetrics, CachedRun, EditionBars, metrics_of, narrowed_rules};
use crate::backtest_sweep::{SWEEP_BATCH, axis_values};
use crate::compute_gate::{Stop, locked};
use crate::screener::memory::Edition;

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestNeighbor {
    pub dx: i8,
    pub dy: i8,
    pub in_sample: BacktestMetrics,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestVerdict {
    pub split_day: String,
    pub in_sample: BacktestMetrics,
    pub out_of_sample: BacktestMetrics,
    pub stressed: BacktestMetrics,
    pub neighbors: Vec<BacktestNeighbor>,
}

#[derive(Debug)]
pub(crate) enum VerdictError {
    Stopped(Stop),
    Unsplittable,
}

struct NeighborSpec {
    dx: i8,
    dy: i8,
    overrides: Vec<(ParamId, f64)>,
    rules: backtest::Rules,
}

struct SignalGroup {
    params: Vec<(ParamId, f64)>,
    indices: Vec<usize>,
}

fn round6(value: f64) -> f64 {
    (value * 1e6).round() / 1e6
}

fn step_of(param: &Param) -> f64 {
    if let Some(step) = param.step.filter(|s| *s > 0.0) {
        return step;
    }
    let values = axis_values(param);
    if values.len() < 2 {
        return 0.0;
    }
    let raw = (param.high - param.low) / (values.len() - 1) as f64;
    let integral = [param.low, param.high, param.default].iter().all(|v| v.fract() == 0.0);
    if integral { raw.round().max(1.0) } else { round6(raw) }
}

fn shifted(param: &Param, base: f64, delta: i8) -> Option<f64> {
    if delta == 0 {
        return Some(base);
    }
    let step = step_of(param);
    if step <= 0.0 {
        return None;
    }
    let integral = [param.low, param.high, param.default].iter().all(|v| v.fract() == 0.0);
    let raw = base + f64::from(delta) * step;
    let candidate = if integral { raw.round() } else { round6(raw) };
    if candidate < param.low - 1e-9 || candidate > param.high + 1e-9 {
        return None;
    }
    let clamped = candidate.clamp(param.low, param.high);
    ((clamped - base).abs() >= 1e-12).then_some(clamped)
}

fn neighbor_specs(strategy: &Strategy) -> Vec<NeighborSpec> {
    let program = strategy.program();
    let base = strategy.param_values();
    let offsets: &[(i8, i8)] = match program.params.len() {
        0 => &[],
        1 => &[(-1, 0), (1, 0)],
        _ => &[(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)],
    };
    let mut specs = Vec::with_capacity(offsets.len());
    for &(dx, dy) in offsets {
        let Some(vx) = shifted(&program.params[0], base[0], dx) else { continue };
        let vy = if program.params.len() >= 2 {
            let Some(v) = shifted(&program.params[1], base[1], dy) else { continue };
            Some(v)
        } else {
            None
        };
        let mut overrides: Vec<(ParamId, f64)> = base.iter().enumerate().map(|(i, &v)| (ParamId(i as u16), v)).collect();
        overrides[0].1 = vx;
        if let Some(v) = vy {
            overrides[1].1 = v;
        }
        if let Ok(rules) = strategy.rules_with_params(&overrides) {
            specs.push(NeighborSpec { dx, dy, overrides, rules });
        }
    }
    specs
}

fn signal_key(overrides: &[(ParamId, f64)], base: &[f64], signal_params: ParamSet) -> Vec<u64> {
    signal_params
        .ids()
        .map(|id| {
            let v = overrides.iter().rev().find(|(p, _)| *p == id).map_or(base[usize::from(id.0)], |(_, v)| *v);
            let normalized = if v == 0.0 { 0.0 } else { v };
            normalized.to_bits()
        })
        .collect()
}

fn markets_borrowing<'e, 's>(prepared: &'e Prepared<'e>, signals: &'s [(usize, backtest::Signals)]) -> Vec<Market<EditionBars<'e>, &'s backtest::Signals>> {
    let bars = prepared.bars;
    signals
        .iter()
        .map(|(s, sig)| {
            let range = bars.range(*s);
            Market {
                bars: EditionBars { code: &prepared.codes[*s], days: bars.cells(range.clone()), bars, start: range.start, taxed: prepared.sale_taxed[*s], board: prepared.boards[*s] },
                signals: sig,
            }
        })
        .collect()
}

fn simulate_raw_ref(rules: &backtest::Rules, prepared: &Prepared<'_>, signals: &[(usize, backtest::Signals)], should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<backtest::Simulation, Stop> {
    let stop_reason = Mutex::new(None);
    let mut markets = markets_borrowing(prepared, signals);
    match backtest::simulate_raw(rules, &prepared.calendar, &mut markets, &|| match should_stop() {
        Some(stop) => {
            *locked(&stop_reason) = Some(stop);
            true
        }
        None => false,
    }) {
        Ok(simulation) => Ok(simulation),
        Err(BacktestError::Stopped) => Err(locked(&stop_reason).unwrap_or(Stop::Cancelled)),
        Err(_) => Err(Stop::Cancelled),
    }
}

fn simulate_neighbor(edition: &Edition, prepared: &Prepared<'_>, spec: &NeighborSpec, signals: &[(usize, backtest::Signals)], series_used: &std::collections::BTreeSet<script::builtins::SeriesField>, split_day: backtest::Date, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<BacktestNeighbor, Stop> {
    let nr = narrowed_rules(edition, &spec.rules, series_used);
    let r = nr.as_ref().unwrap_or(&spec.rules);
    let sim = simulate_raw_ref(r, prepared, signals, should_stop)?;
    let seg = backtest::metrics::segment(&sim, r.capital, r.periods_per_year(), None, Some(split_day));
    Ok(BacktestNeighbor { dx: spec.dx, dy: spec.dy, in_sample: metrics_of(&seg) })
}

fn compute_signals(prepared: &Prepared<'_>, strategy: &Strategy, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<(usize, backtest::Signals)>, Stop> {
    let provided = if strategy.has_cross() { Some(crate::backtest_input::cross_columns(prepared, strategy, should_stop)?) } else { None };
    let order: Vec<usize> = (0..prepared.stocks.len()).collect();
    let signals: Vec<(usize, Result<backtest::Signals, backtest::StrategyError>)> = crate::backtest_input::parallel(&order, should_stop, |i| {
        let s = prepared.stocks[i];
        let data = prepared.data(s);
        let cross = provided.as_ref().map_or(&[][..], |p| p[i].as_slice());
        (s, strategy.signals_in(&prepared.stock(s, &data), &data.frames(), cross))
    })?;
    Ok(signals.into_iter().filter_map(|(s, out)| out.ok().map(|sig| (s, sig))).collect())
}

pub(crate) fn compute(edition: &Edition, strategy: &Strategy, cached: Option<&CachedRun>, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<(BacktestVerdict, Option<CachedRun>), VerdictError> {
    let series_used = strategy.program().series_used();
    let narrowed = narrowed_rules(edition, strategy.rules(), &series_used);
    let rules = narrowed.as_ref().unwrap_or(strategy.rules());
    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(VerdictError::Stopped(Stop::Cancelled)) };
    let fresh = match cached {
        Some(_) => None,
        None => {
            let signals = compute_signals(&prepared, strategy, should_stop).map_err(VerdictError::Stopped)?;
            let simulation = simulate_raw_ref(rules, &prepared, &signals, should_stop).map_err(VerdictError::Stopped)?;
            Some(CachedRun { simulation, signals })
        }
    };
    let active = cached.or(fresh.as_ref()).expect("캐시 또는 새 실행이 있다");
    let holdout = rules.effective_holdout();
    let Some(split) = holdout.split_index(&active.simulation.dates) else { return Err(VerdictError::Unsplittable) };
    let split_day = active.simulation.dates[split];
    let in_sample = metrics_of(&backtest::metrics::segment(&active.simulation, rules.capital, rules.periods_per_year(), None, Some(split_day)));
    let out_of_sample = metrics_of(&backtest::metrics::segment(&active.simulation, rules.capital, rules.periods_per_year(), Some(split_day), None));

    let specs = neighbor_specs(strategy);
    let base_values = strategy.param_values();
    let sig_params = strategy.signal_params();
    let base_key = signal_key(&[], &base_values, sig_params);
    let mut same_indices: Vec<usize> = Vec::new();
    let mut group_map: HashMap<Vec<u64>, usize> = HashMap::new();
    let mut diff_groups: Vec<SignalGroup> = Vec::new();
    for (idx, spec) in specs.iter().enumerate() {
        let key = signal_key(&spec.overrides, &base_values, sig_params);
        if key == base_key {
            same_indices.push(idx);
        } else if let Some(&slot) = group_map.get(&key) {
            diff_groups[slot].indices.push(idx);
        } else {
            group_map.insert(key, diff_groups.len());
            diff_groups.push(SignalGroup { params: spec.overrides.clone(), indices: vec![idx] });
        }
    }

    let stressed_rule = backtest::stressed_rules(rules);
    let mut neighbor_results: Vec<BacktestNeighbor> = Vec::with_capacity(specs.len());
    let (stressed, same_outcomes, diff_outcomes) = std::thread::scope(|scope| {
        let stress_handle = scope.spawn(|| {
            let sim = simulate_raw_ref(&stressed_rule, &prepared, &active.signals, should_stop)?;
            Ok::<BacktestMetrics, Stop>(metrics_of(&backtest::metrics::segment(&sim, stressed_rule.capital, stressed_rule.periods_per_year(), None, None)))
        });
        let same_handles: Vec<_> = same_indices
            .iter()
            .map(|&idx| {
                let (spec, prepared, signals, series_used) = (&specs[idx], &prepared, &active.signals, &series_used);
                scope.spawn(move || simulate_neighbor(edition, prepared, spec, signals, series_used, split_day, should_stop))
            })
            .collect();
        let diff_handle = scope.spawn(|| -> Result<Vec<BacktestNeighbor>, Stop> {
            let mut out = Vec::new();
            if diff_groups.is_empty() {
                return Ok(out);
            }
            if strategy.has_cross() {
                for group in &diff_groups {
                    let Ok(rep) = Strategy::with_params(strategy.program().clone(), &group.params) else { continue };
                    let signals = compute_signals(&prepared, &rep, should_stop)?;
                    let outcomes: Vec<Result<BacktestNeighbor, Stop>> = std::thread::scope(|inner| {
                        let handles: Vec<_> = group
                            .indices
                            .iter()
                            .map(|&idx| {
                                let (spec, prepared, signals, series_used) = (&specs[idx], &prepared, &signals, &series_used);
                                inner.spawn(move || simulate_neighbor(edition, prepared, spec, signals, series_used, split_day, should_stop))
                            })
                            .collect();
                        handles.into_iter().map(|h| h.join().unwrap_or(Err(Stop::Cancelled))).collect()
                    });
                    for outcome in outcomes {
                        out.push(outcome?);
                    }
                }
            } else {
                for chunk in diff_groups.chunks(SWEEP_BATCH) {
                    let batch_params: Vec<Vec<(ParamId, f64)>> = chunk.iter().map(|g| g.params.clone()).collect();
                    let swept: Vec<(usize, Vec<Result<backtest::Signals, backtest::StrategyError>>)> = crate::backtest_input::parallel(&prepared.stocks, should_stop, |s| {
                        let data = prepared.data(s);
                        (s, strategy.sweep_signals(&prepared.stock(s, &data), &data.frames(), &batch_params))
                    })?;
                    let mut per_group: Vec<Vec<(usize, backtest::Signals)>> = chunk.iter().map(|_| Vec::with_capacity(swept.len())).collect();
                    for (s, outcomes) in swept {
                        for (slot, outcome) in outcomes.into_iter().enumerate() {
                            if let Ok(sig) = outcome {
                                per_group[slot].push((s, sig));
                            }
                        }
                    }
                    let outcomes: Vec<Result<BacktestNeighbor, Stop>> = std::thread::scope(|inner| {
                        let mut handles = Vec::new();
                        for (slot, group) in chunk.iter().enumerate() {
                            let signals = &per_group[slot];
                            for &idx in &group.indices {
                                let (spec, prepared, series_used) = (&specs[idx], &prepared, &series_used);
                                handles.push(inner.spawn(move || simulate_neighbor(edition, prepared, spec, signals, series_used, split_day, should_stop)));
                            }
                        }
                        handles.into_iter().map(|h| h.join().unwrap_or(Err(Stop::Cancelled))).collect()
                    });
                    for outcome in outcomes {
                        out.push(outcome?);
                    }
                }
            }
            Ok(out)
        });
        let stressed = stress_handle.join().unwrap_or(Err(Stop::Cancelled));
        let same: Vec<Result<BacktestNeighbor, Stop>> = same_handles.into_iter().map(|h| h.join().unwrap_or(Err(Stop::Cancelled))).collect();
        let diff = diff_handle.join().unwrap_or(Err(Stop::Cancelled));
        (stressed, same, diff)
    });
    let stressed = stressed.map_err(VerdictError::Stopped)?;
    for outcome in same_outcomes {
        neighbor_results.push(outcome.map_err(VerdictError::Stopped)?);
    }
    neighbor_results.extend(diff_outcomes.map_err(VerdictError::Stopped)?);

    neighbor_results.sort_by_key(|n| (n.dy, n.dx));
    Ok((BacktestVerdict { split_day: split_day.to_string(), in_sample, out_of_sample, stressed, neighbors: neighbor_results }, fresh))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Instant;

    use domain::KstDate;

    use super::*;
    use crate::backtest_run::tests::{market, open_days};
    use crate::backtest_run::{BacktestRequest, BacktestResponse, BacktestService};

    const TWO_PARAM: &str = "strategy(\"판정시험\", capital=100000000)\nfast = param(5, 3, 9, step=2, label=\"빠른 선\")\nloss = param(8, 4, 12, step=4, label=\"손절\")\nbuy(when=cross_up(sma(close, fast), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, fast), sma(close, 20)))\nstop_loss(loss)\nholdout(30)\n";

    #[tokio::test]
    async fn verdict_splits_in_and_out_of_sample_stresses_costs_and_sweeps_eight_neighbors() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let service = BacktestService::default();
        let req = BacktestRequest { source: TWO_PARAM.into(), params: vec![], session: None };
        let BacktestResponse::Done { result, .. } = service.run(edition.clone(), req.clone(), "a").await.unwrap() else { panic!("실행 성공") };
        let verdict = service.verdict(edition.clone(), req.clone(), "a").await.unwrap();
        assert_eq!(verdict.split_day, days[210].to_string(), "300봉의 마지막 30%(90봉)는 210번째 봉부터");
        let composed = (1.0 + verdict.in_sample.total_return) * (1.0 + verdict.out_of_sample.total_return) - 1.0;
        assert!((composed - result.metrics.total_return).abs() < 1e-12, "구간 수익률 합성이 전체와 같다");
        assert_eq!(verdict.in_sample.trades + verdict.out_of_sample.trades, result.metrics.trades);
        assert_eq!(verdict.neighbors.len(), 8, "두 param이 경계 안이라 둘레 8칸 모두 나온다");
        let coords: Vec<(i8, i8)> = verdict.neighbors.iter().map(|n| (n.dx, n.dy)).collect();
        assert_eq!(coords, [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)]);

        let doubled_source = format!("{TWO_PARAM}costs(commission=0.03, slippage=0.2)\n");
        let BacktestResponse::Done { result: doubled, .. } = service.run(edition.clone(), BacktestRequest { source: doubled_source, params: vec![], session: None }, "b").await.unwrap() else { panic!() };
        assert_eq!(verdict.stressed, doubled.metrics, "비용·슬리피지 2배 지표가 직접 2배로 돌린 결과와 같다");

        let from_source = TWO_PARAM.replace("holdout(30)", &format!("holdout(from=\"{}\")", days[180]));
        let from_verdict = service.verdict(edition, BacktestRequest { source: from_source, params: vec![], session: None }, "c").await.unwrap();
        assert_eq!(from_verdict.split_day, days[180].to_string());
    }

    #[tokio::test]
    async fn verdict_handles_zero_and_boundary_params_and_caches_the_result() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 120);
        let (_dir, store) = market(6, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let service = BacktestService::default();
        let no_param = "buy(when=close > sma(close, 5))\nsell(when=close < sma(close, 5))\n";
        let v = service.verdict(edition.clone(), BacktestRequest { source: no_param.into(), params: vec![], session: None }, "a").await.unwrap();
        assert!(v.neighbors.is_empty());
        assert_eq!(v.split_day, days[84].to_string(), "holdout 생략 시 기본 30%");
        let again = service.verdict(edition.clone(), BacktestRequest { source: no_param.into(), params: vec![], session: None }, "b").await.unwrap();
        assert!(Arc::ptr_eq(&v, &again));

        let edge = "n = param(3, 3, 9, step=2)\nbuy(when=close > sma(close, n))\nsell(when=close < sma(close, n))\n";
        let edge_v = service.verdict(edition, BacktestRequest { source: edge.into(), params: vec![], session: None }, "a").await.unwrap();
        assert_eq!(edge_v.neighbors.len(), 1, "최솟값 경계에서는 +1 방향 한 칸만 있다");
        assert_eq!((edge_v.neighbors[0].dx, edge_v.neighbors[0].dy), (1, 0));
    }

    #[tokio::test]
    async fn verdict_reuses_recent_run_cache_and_matches_cold_verdict() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 200);
        let (_dir, store) = market(10, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        let req = BacktestRequest { source: TWO_PARAM.into(), params: vec![], session: None };
        let warm = BacktestService::default();
        let _ = warm.run(edition.clone(), req.clone(), "a").await.unwrap();
        assert_eq!(warm.recent_count(), 1);
        let from_warm = warm.verdict(edition.clone(), req.clone(), "a").await.unwrap();
        let cold = BacktestService::default();
        assert_eq!(cold.recent_count(), 0);
        let from_cold = cold.verdict(edition, req, "a").await.unwrap();
        assert_eq!(cold.recent_count(), 1);
        assert_eq!(*from_warm, *from_cold);
    }

    #[tokio::test]
    #[ignore]
    async fn verdict_timing_against_run_on_fixed_edition() {
        let days = open_days(KstDate::new(2022, 1, 3).unwrap(), 500);
        let (_dir, store) = market(100, &days);
        let edition = Arc::new(Edition::load(&store).unwrap());
        for (label, source) in [
            ("0-param", "strategy(\"영\", capital=100000000)\nbuy(when=cross_up(sma(close, 5), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, 5), sma(close, 20)))\nstop_loss(8)\nholdout(30)\n"),
            ("2-param", TWO_PARAM),
        ] {
            let req = BacktestRequest { source: source.into(), params: vec![], session: None };
            let mut run_times = Vec::new();
            let mut verdict_times = Vec::new();
            for _ in 0..3 {
                let service = BacktestService::default();
                let run_start = Instant::now();
                let _ = service.run(edition.clone(), req.clone(), "perf").await.unwrap();
                run_times.push(run_start.elapsed().as_secs_f64() * 1000.0);
                let verdict_start = Instant::now();
                let _ = service.verdict(edition.clone(), req.clone(), "perf").await.unwrap();
                verdict_times.push(verdict_start.elapsed().as_secs_f64() * 1000.0);
            }
            run_times.sort_by(f64::total_cmp);
            verdict_times.sort_by(f64::total_cmp);
            let (run_ms, verdict_ms) = (run_times[1], verdict_times[1]);
            println!("{label}: run={run_ms:.1}ms, verdict={verdict_ms:.1}ms, ratio={:.2}x (runs={run_times:?}, verdicts={verdict_times:?})", verdict_ms / run_ms);
        }
    }
}
