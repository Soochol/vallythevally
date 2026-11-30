pub mod input;
pub mod metrics;
pub mod sim;
pub mod strategy;

use std::fmt;

pub use input::{Date, InputError, Stock};
pub use metrics::{Metrics, MonthlyReturn};
pub use sim::{ExitReason, Simulation, Trade};
pub use strategy::{Costs, Rules, Signals, Size, Strategy, StrategyError};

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
}

impl fmt::Display for BacktestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BacktestError::Input(e) => write!(f, "{e}"),
            BacktestError::Strategy { code: Some(code), error } => write!(f, "{code}: {error}"),
            BacktestError::Strategy { code: None, error } => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for BacktestError {}

pub fn run(strategy: &Strategy, calendar: &[Date], stocks: &[Stock]) -> Result<Report, BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    let mut order: Vec<&Stock> = stocks.iter().collect();
    order.sort_by(|a, b| a.code.cmp(b.code));
    let mut markets = Vec::with_capacity(order.len());
    for stock in order {
        stock.validate(calendar.len()).map_err(BacktestError::Input)?;
        let signals = strategy.signals(stock).map_err(|error| BacktestError::Strategy { code: Some(stock.code.to_string()), error })?;
        markets.push(sim::Market { stock: *stock, signals });
    }
    Ok(report(strategy.rules(), calendar, &markets))
}

pub fn simulate(rules: &Rules, calendar: &[Date], stocks: &[(Stock, Signals)]) -> Result<Report, BacktestError> {
    input::validate_calendar(calendar).map_err(BacktestError::Input)?;
    let mut markets = Vec::with_capacity(stocks.len());
    for (stock, signals) in stocks {
        stock.validate(calendar.len()).map_err(BacktestError::Input)?;
        markets.push(sim::Market { stock: *stock, signals: signals.clone() });
    }
    markets.sort_by(|a, b| a.stock.code.cmp(b.stock.code));
    Ok(report(rules, calendar, &markets))
}

fn report(rules: &Rules, calendar: &[Date], markets: &[sim::Market]) -> Report {
    let simulation = sim::simulate(rules, calendar, markets);
    let drawdown = metrics::drawdown(&simulation.equity);
    let metrics = metrics::metrics(&simulation, rules.capital, rules.periods_per_year());
    let monthly = metrics::monthly(&simulation.dates, &simulation.equity, rules.capital);
    Report { simulation, drawdown, metrics, monthly }
}
