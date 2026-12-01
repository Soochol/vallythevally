pub mod cross;
pub mod input;
pub mod metrics;
pub mod sim;
pub mod strategy;
pub mod tax;

use std::fmt;

pub use input::{Date, InputError, PriceBars, Stock};
pub use metrics::{Metrics, MonthlyReturn};
pub use sim::{ExitReason, Market, Simulation, Trade};
pub use strategy::{AddRule, Costs, Fills, CrossValues, FrameInput, Rules, Signals, Size, Strategy, StrategyError, TakeLevel, Universe};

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

pub fn simulate_with_ghost<B: PriceBars>(rules: &Rules, calendar: &[Date], mut markets: Vec<Market<B>>, should_stop: &dyn Fn() -> bool) -> Result<(Report, Simulation), BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    markets.sort_by(|a, b| a.bars.code().cmp(b.bars.code()));
    let ghost = sim::simulate(&ghost_rules(rules), calendar, &markets, should_stop).ok_or(BacktestError::Stopped)?;
    let simulation = sim::simulate(rules, calendar, &markets, should_stop).ok_or(BacktestError::Stopped)?;
    let drawdown = metrics::drawdown(&simulation.equity);
    let metrics = metrics::metrics(&simulation, rules.capital, rules.periods_per_year());
    let monthly = metrics::monthly(&simulation.dates, &simulation.equity, rules.capital);
    Ok((Report { simulation, drawdown, metrics, monthly }, ghost))
}

pub fn simulate_markets<B: PriceBars>(rules: &Rules, calendar: &[Date], mut markets: Vec<Market<B>>, should_stop: &dyn Fn() -> bool) -> Result<Report, BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    markets.sort_by(|a, b| a.bars.code().cmp(b.bars.code()));
    let simulation = sim::simulate(rules, calendar, &markets, should_stop).ok_or(BacktestError::Stopped)?;
    let drawdown = metrics::drawdown(&simulation.equity);
    let metrics = metrics::metrics(&simulation, rules.capital, rules.periods_per_year());
    let monthly = metrics::monthly(&simulation.dates, &simulation.equity, rules.capital);
    Ok(Report { simulation, drawdown, metrics, monthly })
}
