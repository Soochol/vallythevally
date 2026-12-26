use std::sync::Mutex;

use backtest::{BacktestError, Market, Strategy};
use script::graph::ParamId;
use script::program::Param;
use serde::Serialize;
use ts_rs::TS;

use crate::backtest_input::{Prepared, compute_signals};
use crate::backtest_run::{BacktestMetrics, CachedRun, EditionBars, metrics_of, narrowed_rules};
use crate::backtest_sweep::{Cell, SWEEP_BATCH, SweepSegment, axis_values, round6, run_batch};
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
        if strategy.rules_with_params(&overrides).is_ok() {
            specs.push(NeighborSpec { dx, dy, overrides });
        }
    }
    specs
}

pub(crate) fn markets_borrowing<'e, 's>(prepared: &'e Prepared<'e>, signals: &'s [(usize, backtest::Signals)]) -> Vec<Market<EditionBars<'e>, &'s backtest::Signals>> {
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

pub(crate) fn simulate_raw_ref(rules: &backtest::Rules, prepared: &Prepared<'_>, signals: &[(usize, backtest::Signals)], should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<backtest::Simulation, Stop> {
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

pub(crate) fn compute(edition: &Edition, strategy: &Strategy, cached: Option<&CachedRun>, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<(BacktestVerdict, Option<CachedRun>), VerdictError> {
    if let Some(stop) = should_stop() {
        return Err(VerdictError::Stopped(stop));
    }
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

    let stressed_rule = backtest::stressed_rules(rules);
    let stressed_sim = simulate_raw_ref(&stressed_rule, &prepared, &active.signals, should_stop).map_err(VerdictError::Stopped)?;
    let stressed = metrics_of(&backtest::metrics::segment(&stressed_sim, stressed_rule.capital, stressed_rule.periods_per_year(), None, None));

    let specs = neighbor_specs(strategy);
    let mut neighbor_results: Vec<BacktestNeighbor> = Vec::with_capacity(specs.len());
    for chunk in specs.chunks(SWEEP_BATCH) {
        let batch: Vec<Cell> = chunk.iter().enumerate().map(|(i, spec)| Cell { x: i, y: 0, params: spec.overrides.clone() }).collect();
        let outcomes = run_batch(edition, strategy.program(), &batch, SweepSegment::InSample, should_stop).map_err(VerdictError::Stopped)?;
        for (spec, outcome) in chunk.iter().zip(outcomes) {
            if let Ok(in_sample) = outcome {
                neighbor_results.push(BacktestNeighbor { dx: spec.dx, dy: spec.dy, in_sample });
            }
        }
    }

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
