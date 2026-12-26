pub mod benchmark;
pub mod cross;
pub mod input;
pub mod metrics;
pub mod sim;
pub mod strategy;
pub mod tax;
pub mod tick;
pub mod timing;

use std::fmt;

pub use script::program::FillAt;
pub use input::{Date, InputError, PriceBars, Stock};
pub use benchmark::{BenchmarkMetrics, BenchmarkReport};
pub use metrics::{Metrics, MonthlyReturn};
pub use sim::{ExitReason, Market, Simulation, Trade};
pub use strategy::{AddRule, Costs, Fills, CrossValues, FrameInput, Holdout, Rules, Signals, Size, Strategy, StrategyError, TakeLevel, TimeStop, Universe};
pub use timing::{TIMINGS, Timing, reach};
pub use tick::Board;

#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub simulation: Simulation,
    pub drawdown: Vec<f64>,
    pub metrics: Metrics,
    pub monthly: Vec<MonthlyReturn>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BacktestError {
    Input(InputError),
    Strategy { code: Option<String>, error: StrategyError },
    Stopped,
}

impl fmt::Display for BacktestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BacktestError::Input(e) => write!(f, "{e}"),
            BacktestError::Strategy { code: Some(code), error } => write!(f, "{code}: {error}"),
            BacktestError::Strategy { code: None, error } => write!(f, "{error}"),
            BacktestError::Stopped => write!(f, "실행을 멈췄습니다."),
        }
    }
}

impl std::error::Error for BacktestError {}

pub fn run(strategy: &Strategy, calendar: &[Date], stocks: &[Stock]) -> Result<Report, BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    let mut markets = Vec::with_capacity(stocks.len());
    for stock in stocks {
        stock.validate(calendar.len()).map_err(BacktestError::Input)?;
        let signals = strategy.signals(stock).map_err(|error| BacktestError::Strategy { code: Some(stock.code.to_string()), error })?;
        markets.push(Market { bars: *stock, signals });
    }
    simulate_markets(strategy.rules(), calendar, markets, &|| false)
}

pub fn simulate(rules: &Rules, calendar: &[Date], stocks: Vec<(Stock, Signals)>) -> Result<Report, BacktestError> {
    for (stock, _) in &stocks {
        stock.validate(calendar.len()).map_err(BacktestError::Input)?;
    }
    simulate_markets(rules, calendar, stocks.into_iter().map(|(bars, signals)| Market { bars, signals }).collect(), &|| false)
}

pub fn ghost_rules(rules: &Rules) -> Rules {
    Rules { costs: Costs::NONE, fills: Fills::NONE, ..rules.clone() }
}

pub fn stressed_rules(rules: &Rules) -> Rules {
    Rules {
        costs: Costs { commission: rules.costs.commission * 2.0, slippage: rules.costs.slippage * 2.0, tax: rules.costs.tax },
        ..rules.clone()
    }
}

fn report(simulation: Simulation, rules: &Rules) -> Report {
    let drawdown = metrics::drawdown(&simulation.equity);
    let monthly = metrics::monthly(&simulation.dates, &simulation.equity, rules.capital);
    let metrics = metrics::metrics(&simulation, rules.capital, rules.periods_per_year(), &drawdown, &monthly);
    Report { simulation, drawdown, metrics, monthly }
}

pub fn simulate_with_ghost<B: PriceBars, S: std::borrow::Borrow<Signals>>(rules: &Rules, calendar: &[Date], mut markets: Vec<Market<B, S>>, should_stop: &dyn Fn() -> bool) -> Result<(Report, Simulation), BacktestError> {
    simulate_with_ghost_in_place(rules, calendar, &mut markets, should_stop)
}

pub fn simulate_with_ghost_in_place<B: PriceBars, S: std::borrow::Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &mut [Market<B, S>], should_stop: &dyn Fn() -> bool) -> Result<(Report, Simulation), BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    markets.sort_by(|a, b| a.bars.code().cmp(b.bars.code()));
    let ghost = sim::simulate(&ghost_rules(rules), calendar, markets, should_stop).ok_or(BacktestError::Stopped)?;
    let simulation = sim::simulate(rules, calendar, markets, should_stop).ok_or(BacktestError::Stopped)?;
    Ok((report(simulation, rules), ghost))
}

pub fn simulate_markets<B: PriceBars, S: std::borrow::Borrow<Signals>>(rules: &Rules, calendar: &[Date], mut markets: Vec<Market<B, S>>, should_stop: &dyn Fn() -> bool) -> Result<Report, BacktestError> {
    simulate_in_place(rules, calendar, &mut markets, should_stop)
}

pub fn simulate_in_place<B: PriceBars, S: std::borrow::Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &mut [Market<B, S>], should_stop: &dyn Fn() -> bool) -> Result<Report, BacktestError> {
    let simulation = simulate_raw(rules, calendar, markets, should_stop)?;
    Ok(report(simulation, rules))
}

pub fn simulate_raw<B: PriceBars, S: std::borrow::Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &mut [Market<B, S>], should_stop: &dyn Fn() -> bool) -> Result<Simulation, BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    markets.sort_by(|a, b| a.bars.code().cmp(b.bars.code()));
    sim::simulate(rules, calendar, markets, should_stop).ok_or(BacktestError::Stopped)
}
