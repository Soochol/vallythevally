use crate::input::Date;
use crate::sim::{Simulation, Trade};

#[derive(Debug, Clone, PartialEq)]
pub struct Metrics {
    pub start_equity: f64,
    pub end_equity: f64,
    pub total_return: f64,
    pub cagr: Option<f64>,
    pub max_drawdown: f64,
    pub sharpe: Option<f64>,
    pub sortino: Option<f64>,
    pub trades: usize,
    pub open_trades: usize,
    pub win_rate: Option<f64>,
    pub payoff_ratio: Option<f64>,
    pub profit_factor: Option<f64>,
    pub average_bars_held: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonthlyReturn {
    pub year: u32,
    pub month: u32,
    pub value: f64,
}

pub fn drawdown(equity: &[f64]) -> Vec<f64> {
    let mut peak = f64::NEG_INFINITY;
    equity
        .iter()
        .map(|&e| {
            peak = peak.max(e);
            if peak > 0.0 { 1.0 - e / peak } else { 0.0 }
        })
        .collect()
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

pub fn metrics(simulation: &Simulation, capital: f64, periods_per_year: f64) -> Metrics {
    let end_equity = simulation.equity.last().copied().unwrap_or(capital);
    let total_return = end_equity / capital - 1.0;
    let cagr = match (simulation.dates.first(), simulation.dates.last()) {
        (Some(first), Some(last)) if last.ordinal() > first.ordinal() && end_equity > 0.0 => {
            let years = (last.ordinal() - first.ordinal()) as f64 / 365.25;
            Some((end_equity / capital).powf(1.0 / years) - 1.0)
        }
        _ => None,
    };
    let mut previous = capital;
    let returns: Vec<f64> = simulation
        .equity
        .iter()
        .map(|&e| {
            let r = e / previous - 1.0;
            previous = e;
            r
        })
        .collect();
    let (sharpe, sortino) = if returns.len() >= 2 {
        let m = mean(&returns);
        let variance = returns.iter().map(|r| (r - m).powi(2)).sum::<f64>() / (returns.len() - 1) as f64;
        let downside = (returns.iter().map(|r| r.min(0.0).powi(2)).sum::<f64>() / returns.len() as f64).sqrt();
        let scale = periods_per_year.sqrt();
        ((variance > 0.0).then(|| m / variance.sqrt() * scale), (downside > 0.0).then(|| m / downside * scale))
    } else {
        (None, None)
    };
    let closed: Vec<&Trade> = simulation.trades.iter().filter(|t| t.is_closed()).collect();
    let wins: Vec<f64> = closed.iter().map(|t| t.profit()).filter(|p| *p > 0.0).collect();
    let losses: Vec<f64> = closed.iter().map(|t| -t.profit()).filter(|p| *p > 0.0).collect();
    let gross_win: f64 = wins.iter().sum();
    let gross_loss: f64 = losses.iter().sum();
    Metrics {
        start_equity: capital,
        end_equity,
        total_return,
        cagr,
        max_drawdown: drawdown(&simulation.equity).into_iter().fold(0.0, f64::max),
        sharpe,
        sortino,
        trades: closed.len(),
        open_trades: simulation.trades.len() - closed.len(),
        win_rate: (!closed.is_empty()).then(|| wins.len() as f64 / closed.len() as f64),
        payoff_ratio: (!wins.is_empty() && !losses.is_empty()).then(|| mean(&wins) / mean(&losses)),
        profit_factor: (gross_loss > 0.0).then(|| gross_win / gross_loss),
        average_bars_held: (!closed.is_empty()).then(|| closed.iter().map(|t| t.bars_held as f64).sum::<f64>() / closed.len() as f64),
    }
}

pub fn monthly(dates: &[Date], equity: &[f64], capital: f64) -> Vec<MonthlyReturn> {
    let mut out: Vec<MonthlyReturn> = Vec::new();
    let mut base = capital;
    for (i, (date, value)) in dates.iter().zip(equity).enumerate() {
        let closes_month = dates.get(i + 1).is_none_or(|next| (next.year(), next.month()) != (date.year(), date.month()));
        if closes_month {
            out.push(MonthlyReturn { year: date.year(), month: date.month(), value: value / base - 1.0 });
            base = *value;
        }
    }
    out
}
