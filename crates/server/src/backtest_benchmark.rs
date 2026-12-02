use script::program::Benchmark;
use serde::Serialize;
use ts_rs::TS;

use crate::backtest_input::Prepared;
use crate::backtest_run::{BacktestEquityPoint, points_at};

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestBenchmark {
    pub index: String,
    pub name: String,
    pub from_day: String,
    pub equity: Vec<BacktestEquityPoint>,
    pub total_return: f64,
    pub cagr: Option<f64>,
    pub excess_return: f64,
    pub alpha: Option<f64>,
    pub beta: Option<f64>,
    pub correlation: Option<f64>,
    pub tracking_error: Option<f64>,
    pub information_ratio: Option<f64>,
    pub up_capture: Option<f64>,
    pub down_capture: Option<f64>,
}

fn index_code(index: Benchmark) -> domain::IndexCode {
    match index {
        Benchmark::Kospi => domain::IndexCode::KOSPI,
        Benchmark::Kosdaq => domain::IndexCode::KOSDAQ,
    }
}

pub(crate) fn index_closes_of(prepared: &Prepared, rules: &backtest::Rules, simulation: &backtest::Simulation) -> Vec<f64> {
    let Some(first) = simulation.dates.first() else { return Vec::new() };
    let start = prepared.calendar.partition_point(|d| d < first);
    prepared.index_closes(index_code(rules.benchmark_index()), start..start + simulation.dates.len())
}

pub(crate) fn regimes_of(prepared: &Prepared, rules: &backtest::Rules, simulation: &backtest::Simulation) -> Vec<i8> {
    let Some(first) = simulation.dates.first() else { return Vec::new() };
    let window = backtest::metrics::regime_window(rules.periods_per_year());
    let start = prepared.calendar.partition_point(|d| d < first);
    let warm = start.saturating_sub(window);
    let closes = prepared.index_closes(index_code(rules.benchmark_index()), warm..start + simulation.dates.len());
    backtest::metrics::regimes(&closes, window).split_off(start - warm)
}

pub(crate) fn benchmark_of(rules: &backtest::Rules, simulation: &backtest::Simulation, picked: &[usize], closes: &[f64]) -> Option<BacktestBenchmark> {
    let index = rules.benchmark_index();
    let report = backtest::benchmark::benchmark(&simulation.dates, &simulation.equity, closes, rules.capital, rules.periods_per_year())?;
    let drawdown = backtest::metrics::drawdown(&report.equity);
    let m = report.metrics;
    Some(BacktestBenchmark {
        index: index.code().to_string(),
        name: index.korean().to_string(),
        from_day: simulation.dates[m.covered_from].to_string(),
        equity: points_at(picked, &simulation.dates, &report.equity, Some(&drawdown)),
        total_return: m.total_return,
        cagr: m.cagr,
        excess_return: m.excess_return,
        alpha: m.alpha,
        beta: m.beta,
        correlation: m.correlation,
        tracking_error: m.tracking_error,
        information_ratio: m.information_ratio,
        up_capture: m.up_capture,
        down_capture: m.down_capture,
    })
}
