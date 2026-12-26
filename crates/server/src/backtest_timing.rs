use backtest::metrics::closed_positions;
use backtest::{FillAt, Simulation, Strategy, Timing};
use serde::Serialize;
use ts_rs::TS;

use crate::backtest_input::{Prepared, compute_signals};
use crate::backtest_run::verdict::{markets_borrowing, simulate_raw_ref};
use crate::backtest_run::{CachedRun, narrowed_rules};
use crate::compute_gate::Stop;
use crate::screener::memory::Edition;

const REACH_PERCENTS: [f64; 4] = [1.0, 3.0, 5.0, 10.0];
const REACH_TOLERANCE: f64 = 1e-9;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum BacktestFillAt {
    Open,
    Close,
}

impl From<FillAt> for BacktestFillAt {
    fn from(at: FillAt) -> Self {
        match at {
            FillAt::Open => BacktestFillAt::Open,
            FillAt::Close => BacktestFillAt::Close,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTimingCell {
    pub buy_at: BacktestFillAt,
    pub bars: u32,
    pub sell_at: BacktestFillAt,
    pub average_return: Option<f64>,
    pub trades: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestReachRate {
    pub pct: f64,
    pub share: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestReach {
    pub trades: u32,
    pub median: f64,
    pub rates: Vec<BacktestReachRate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTiming {
    pub cells: Vec<BacktestTimingCell>,
    pub reach: Option<BacktestReach>,
}

fn cell_of(timing: Timing, simulation: &Simulation) -> BacktestTimingCell {
    let positions = closed_positions(&simulation.trades);
    let average_return = (!positions.is_empty()).then(|| positions.iter().map(|p| p.return_rate()).sum::<f64>() / positions.len() as f64);
    BacktestTimingCell { buy_at: timing.buy.into(), bars: timing.bars as u32, sell_at: timing.sell.into(), average_return, trades: positions.len() as u32 }
}

fn reach_of(mut highest: Vec<f64>) -> Option<BacktestReach> {
    if highest.is_empty() {
        return None;
    }
    highest.sort_by(f64::total_cmp);
    let count = highest.len();
    let median = (highest[(count - 1) / 2] + highest[count / 2]) / 2.0;
    let rates = REACH_PERCENTS.iter().map(|&pct| BacktestReachRate { pct, share: (count - highest.partition_point(|&v| v < pct / 100.0 - REACH_TOLERANCE)) as f64 / count as f64 }).collect();
    Some(BacktestReach { trades: count as u32, median, rates })
}

fn cells_of(rules: &backtest::Rules, prepared: &Prepared<'_>, run: &CachedRun, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<Vec<BacktestTimingCell>, Stop> {
    let Some(timings) = rules.timings() else { return Ok(Vec::new()) };
    std::thread::scope(|scope| {
        let handles: Vec<_> = timings
            .map(|(timing, timed)| {
                scope.spawn(move || {
                    if timed == *rules {
                        Ok(cell_of(timing, &run.simulation))
                    } else {
                        simulate_raw_ref(&timed, prepared, &run.signals, should_stop).map(|simulation| cell_of(timing, &simulation))
                    }
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap_or(Err(Stop::Cancelled))).collect()
    })
}

pub(crate) fn compute(edition: &Edition, strategy: &Strategy, cached: Option<&CachedRun>, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<(BacktestTiming, Option<CachedRun>), Stop> {
    if let Some(stop) = should_stop() {
        return Err(stop);
    }
    let narrowed = narrowed_rules(edition, strategy.rules(), &strategy.program().series_used());
    let rules = narrowed.as_ref().unwrap_or(strategy.rules());
    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(Stop::Cancelled) };
    let fresh = match cached {
        Some(_) => None,
        None => {
            let signals = compute_signals(&prepared, strategy, should_stop)?;
            let simulation = simulate_raw_ref(rules, &prepared, &signals, should_stop)?;
            Some(CachedRun { simulation, signals })
        }
    };
    let active = cached.or(fresh.as_ref()).expect("캐시 또는 새 실행이 있다");
    let cells = cells_of(rules, &prepared, active, should_stop)?;
    let markets = markets_borrowing(&prepared, &active.signals);
    let Some(highest) = backtest::reach(rules, &prepared.calendar, &markets, &active.simulation.trades, &|| should_stop().is_some()) else { return Err(should_stop().unwrap_or(Stop::Cancelled)) };
    Ok((BacktestTiming { cells, reach: reach_of(highest) }, fresh))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use domain::KstDate;

    use super::*;
    use crate::backtest_run::tests::{market, open_days};
    use crate::backtest_run::{BacktestRequest, BacktestResponse, BacktestResult, BacktestService};

    fn request(source: &str) -> BacktestRequest {
        BacktestRequest { source: source.into(), params: vec![], session: None }
    }

    fn edition(stocks: usize, count: usize) -> Arc<Edition> {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), count);
        let (_dir, store) = market(stocks, &days);
        Arc::new(Edition::load(&store).unwrap())
    }

    async fn run(service: &BacktestService, edition: &Arc<Edition>, source: &str) -> Arc<BacktestResult> {
        let BacktestResponse::Done { result, .. } = service.run(edition.clone(), request(source), "a").await.unwrap() else { panic!("실행 성공: {source}") };
        result
    }

    fn coded(buy: &str, stop: &str) -> String {
        format!("strategy(\"때\", capital=100000000)\nbuy(when=cross_up(sma(close, 5), sma(close, 20)), rank=roc(close, 20), max_positions=5{buy})\nstop_loss(8)\ntake_profit(12)\ntime_stop({stop})\n")
    }

    const AT_CLOSE: &str = ", at=\"close\"";

    #[tokio::test]
    async fn the_five_cells_match_the_same_strategy_run_with_that_code() {
        let edition = edition(12, 300);
        let service = BacktestService::default();
        for current in [coded("", "4"), coded("", "1"), coded(AT_CLOSE, "1, at=\"close\"")] {
            let timing = service.timing(edition.clone(), request(&current), "a").await.unwrap();
            let written = [("", "0, at=\"close\""), ("", "1"), ("", "1, at=\"close\""), (AT_CLOSE, "1"), (AT_CLOSE, "1, at=\"close\"")];
            assert_eq!(timing.cells.len(), written.len());
            for (cell, (buy, stop)) in timing.cells.iter().zip(written) {
                let alone = run(&BacktestService::default(), &edition, &coded(buy, stop)).await;
                assert!(alone.metrics.positions > 10, "{buy} {stop}");
                assert_eq!((cell.average_return, cell.trades), (alone.metrics.average_return, alone.metrics.positions), "{current}: {buy} {stop}");
                let at = |close: bool| if close { BacktestFillAt::Close } else { BacktestFillAt::Open };
                assert_eq!((cell.buy_at, cell.bars, cell.sell_at), (at(!buy.is_empty()), stop[..1].parse().unwrap(), at(stop.contains("close"))));
            }
            assert!(timing.reach.as_ref().is_some_and(|reach| reach.trades > 10));
        }
    }

    #[tokio::test]
    async fn timing_from_the_recent_run_equals_timing_computed_from_nothing() {
        let edition = edition(10, 200);
        let source = coded(AT_CLOSE, "3");
        let warm = BacktestService::default();
        run(&warm, &edition, &source).await;
        assert_eq!(warm.recent_count(), 1);
        let from_warm = warm.timing(edition.clone(), request(&source), "a").await.unwrap();
        let cold = BacktestService::default();
        let from_cold = cold.timing(edition.clone(), request(&source), "a").await.unwrap();
        assert_eq!(cold.recent_count(), 1);
        assert_eq!(*from_warm, *from_cold);
        assert!(Arc::ptr_eq(&from_cold, &cold.timing(edition, request(&source), "b").await.unwrap()));
    }

    #[tokio::test]
    async fn a_strategy_without_a_holding_period_or_with_rebalancing_has_no_cells_but_keeps_reach() {
        let edition = edition(8, 150);
        let service = BacktestService::default();
        for source in ["buy(when=close > sma(close, 5))\nsell(when=close < sma(close, 5))\n", "buy(when=close > sma(close, 5))\ntime_stop(3)\nrebalance(every=\"weekly\", hold=close > sma(close, 20))\n"] {
            let timing = service.timing(edition.clone(), request(source), "a").await.unwrap();
            assert!(timing.cells.is_empty(), "{source}");
            assert!(timing.reach.is_some(), "{source}");
        }
        let never = service.timing(edition, request("buy(when=close < 0)\ntime_stop(3)\n"), "a").await.unwrap();
        assert_eq!((never.cells.len(), never.cells[0].average_return, never.cells[0].trades, never.reach.clone()), (5, None, 0, None));
    }

    #[test]
    fn reach_reports_the_median_and_the_share_at_or_above_each_percent() {
        let reach = reach_of(vec![110.0 / 100.0 - 1.0, 0.0, 103.0 / 100.0 - 1.0, 0.03 - 1e-12]).unwrap();
        assert_eq!(reach.trades, 4);
        assert!((reach.median - 0.03).abs() < 1e-9, "{}", reach.median);
        assert_eq!(reach.rates.iter().map(|r| (r.pct, r.share)).collect::<Vec<_>>(), [(1.0, 0.75), (3.0, 0.75), (5.0, 0.25), (10.0, 0.25)]);
        assert_eq!(reach_of(vec![]), None);
    }

    #[tokio::test]
    async fn the_neighbors_stressed_costs_ghost_curve_and_candidates_follow_the_closing_times() {
        let edition = edition(12, 300);
        let service = BacktestService::default();
        let source = |length: u32, buy: &str, stop: &str, tail: &str| format!("strategy(\"판정\", capital=100000000)\nn = param({length}, 3, 9, step=2)\nbuy(when=close > sma(close, n), rank=roc(close, 20), max_positions=5{buy})\ntime_stop({stop})\nholdout(30)\n{tail}");
        let closing = |length: u32, tail: &str| source(length, AT_CLOSE, "2, at=\"close\"", tail);
        let result = run(&service, &edition, &closing(5, "")).await;
        let verdict = service.verdict(edition.clone(), request(&closing(5, "")), "a").await.unwrap();
        let at_open = service.verdict(edition.clone(), request(&source(5, "", "2", "")), "a").await.unwrap();
        assert_ne!(verdict.in_sample, at_open.in_sample);
        for neighbor in &verdict.neighbors {
            let length = (5 + 2 * i32::from(neighbor.dx)) as u32;
            let alone = service.verdict(edition.clone(), request(&closing(length, "")), "a").await.unwrap();
            assert_eq!(neighbor.in_sample, alone.in_sample, "{length}");
        }
        assert_eq!(verdict.neighbors.len(), 2);
        let doubled = run(&service, &edition, &closing(5, "costs(commission=0.03, slippage=0.2)\n")).await;
        assert_eq!(verdict.stressed, doubled.metrics);
        let free = run(&service, &edition, &closing(5, "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False, tick=False)\n")).await;
        let points = |curve: &[crate::backtest_run::BacktestEquityPoint]| curve.iter().map(|p| (p.date.clone(), p.equity)).collect::<Vec<_>>();
        assert_eq!(points(&result.ghost), points(&free.equity));
        let today = service.candidates(edition.clone(), request(&closing(5, "")), "a").await.unwrap();
        let today_open = service.candidates(edition, request(&source(5, "", "2", "")), "a").await.unwrap();
        assert!(!today.candidates.is_empty());
        assert_eq!(today.candidates, today_open.candidates);
    }
}
