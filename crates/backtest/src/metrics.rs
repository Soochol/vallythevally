use std::collections::BTreeMap;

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
    pub calmar: Option<f64>,
    pub volatility: Option<f64>,
    pub exposure: Option<f64>,
    pub turnover: Option<f64>,
    pub positions: usize,
    pub position_win_rate: Option<f64>,
    pub expectancy: Option<f64>,
    pub average_return: Option<f64>,
    pub sqn: Option<f64>,
    pub average_win: Option<f64>,
    pub average_loss: Option<f64>,
    pub best_trade: Option<f64>,
    pub worst_trade: Option<f64>,
    pub max_consecutive_losses: usize,
    pub longest_drawdown_bars: usize,
    pub recovery_bars: Option<usize>,
    pub monthly_win_rate: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Position {
    pub entry_date: Date,
    pub exit_date: Date,
    pub paid: f64,
    pub received: f64,
}

impl Position {
    pub fn profit(&self) -> f64 {
        self.received - self.paid
    }

    pub fn return_rate(&self) -> f64 {
        self.received / self.paid - 1.0
    }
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

fn sample_std(values: &[f64]) -> Option<f64> {
    if values.len() < 2 {
        return None;
    }
    let m = mean(values);
    let variance = values.iter().map(|v| (v - m).powi(2)).sum::<f64>() / (values.len() - 1) as f64;
    (variance > 0.0).then(|| variance.sqrt())
}

pub fn closed_positions(trades: &[Trade]) -> Vec<Position> {
    let mut grouped: BTreeMap<(Date, &str), (Option<Position>, bool)> = BTreeMap::new();
    for trade in trades {
        let entry = grouped.entry((trade.entry_date, trade.code.as_str())).or_insert((None, true));
        let Some(exit_date) = trade.exit_date else {
            entry.1 = false;
            continue;
        };
        let position = entry.0.get_or_insert(Position { entry_date: trade.entry_date, exit_date, paid: 0.0, received: 0.0 });
        position.paid += trade.paid;
        position.received += trade.received;
        position.exit_date = position.exit_date.max(exit_date);
    }
    let mut positions: Vec<Position> = grouped.into_values().filter_map(|(position, closed)| position.filter(|_| closed)).collect();
    positions.sort_by(|a, b| a.exit_date.cmp(&b.exit_date).then(a.entry_date.cmp(&b.entry_date)));
    positions
}

pub struct Underwater {
    pub longest: usize,
    pub recovery: Option<usize>,
}

pub fn underwater(equity: &[f64]) -> Underwater {
    let depth = drawdown(equity);
    let mut longest = 0;
    let mut run = 0;
    for &d in &depth {
        run = if d > 0.0 { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    let trough = depth.iter().enumerate().fold((0, 0.0), |best, (i, &d)| if d > best.1 { (i, d) } else { best });
    let recovery = if trough.1 > 0.0 { depth[trough.0..].iter().position(|&d| d <= 0.0) } else { None };
    Underwater { longest, recovery }
}

fn years(dates: &[Date]) -> Option<f64> {
    match (dates.first(), dates.last()) {
        (Some(first), Some(last)) if last.ordinal() > first.ordinal() => Some((last.ordinal() - first.ordinal()) as f64 / 365.25),
        _ => None,
    }
}

pub fn metrics(simulation: &Simulation, capital: f64, periods_per_year: f64) -> Metrics {
    let end_equity = simulation.equity.last().copied().unwrap_or(capital);
    let total_return = end_equity / capital - 1.0;
    let span = years(&simulation.dates);
    let cagr = span.filter(|_| end_equity > 0.0).map(|years| (end_equity / capital).powf(1.0 / years) - 1.0);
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
    let scale = periods_per_year.sqrt();
    let deviation = sample_std(&returns);
    let (sharpe, sortino) = if returns.len() >= 2 {
        let m = mean(&returns);
        let downside = (returns.iter().map(|r| r.min(0.0).powi(2)).sum::<f64>() / returns.len() as f64).sqrt();
        (deviation.map(|d| m / d * scale), (downside > 0.0).then(|| m / downside * scale))
    } else {
        (None, None)
    };
    let max_drawdown = drawdown(&simulation.equity).into_iter().fold(0.0, f64::max);
    let underwater = underwater(&simulation.equity);
    let invested: Vec<f64> = simulation.equity.iter().zip(&simulation.cash).filter(|(e, _)| **e > 0.0).map(|(e, c)| (e - c) / e).collect();
    let bought: f64 = simulation.trades.iter().map(|t| t.paid).sum();
    let average_equity = (!simulation.equity.is_empty()).then(|| mean(&simulation.equity)).filter(|e| *e > 0.0);
    let positions = closed_positions(&simulation.trades);
    let position_returns: Vec<f64> = positions.iter().map(Position::return_rate).collect();
    let position_profits: Vec<f64> = positions.iter().map(Position::profit).collect();
    let position_wins: Vec<f64> = position_profits.iter().copied().filter(|p| *p > 0.0).collect();
    let position_losses: Vec<f64> = position_profits.iter().filter(|p| **p < 0.0).map(|p| -p).collect();
    let mut streak = 0;
    let mut max_consecutive_losses = 0;
    for profit in &position_profits {
        streak = if *profit < 0.0 { streak + 1 } else { 0 };
        max_consecutive_losses = max_consecutive_losses.max(streak);
    }
    let months = monthly(&simulation.dates, &simulation.equity, capital);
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
        max_drawdown,
        sharpe,
        sortino,
        trades: closed.len(),
        open_trades: simulation.trades.len() - closed.len(),
        win_rate: (!closed.is_empty()).then(|| wins.len() as f64 / closed.len() as f64),
        payoff_ratio: (!wins.is_empty() && !losses.is_empty()).then(|| mean(&wins) / mean(&losses)),
        profit_factor: (gross_loss > 0.0).then(|| gross_win / gross_loss),
        average_bars_held: (!closed.is_empty()).then(|| closed.iter().map(|t| t.bars_held as f64).sum::<f64>() / closed.len() as f64),
        calmar: cagr.filter(|_| max_drawdown > 0.0).map(|c| c / max_drawdown),
        volatility: deviation.map(|d| d * scale),
        exposure: (!invested.is_empty()).then(|| mean(&invested)),
        turnover: span.zip(average_equity).map(|(years, average)| bought / average / years),
        positions: positions.len(),
        position_win_rate: (!positions.is_empty()).then(|| position_wins.len() as f64 / positions.len() as f64),
        expectancy: (!positions.is_empty()).then(|| mean(&position_profits)),
        average_return: (!positions.is_empty()).then(|| mean(&position_returns)),
        sqn: sample_std(&position_returns).map(|d| (position_returns.len() as f64).sqrt() * mean(&position_returns) / d),
        average_win: (!position_wins.is_empty()).then(|| mean(&position_wins)),
        average_loss: (!position_losses.is_empty()).then(|| mean(&position_losses)),
        best_trade: position_returns.iter().copied().reduce(f64::max),
        worst_trade: position_returns.iter().copied().reduce(f64::min),
        max_consecutive_losses,
        longest_drawdown_bars: underwater.longest,
        recovery_bars: underwater.recovery,
        monthly_win_rate: (!months.is_empty()).then(|| months.iter().filter(|m| m.value > 0.0).count() as f64 / months.len() as f64),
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
