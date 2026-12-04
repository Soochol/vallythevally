use std::collections::HashMap;

use crate::input::Date;
use crate::sim::{ExitReason, Simulation, Trade};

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
pub struct ClosedPosition {
    pub entry_date: Date,
    pub exit_date: Date,
    pub paid: f64,
    pub received: f64,
}

impl ClosedPosition {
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

pub const EQUITY_POINTS: usize = 2_000;

fn closes_month(dates: &[Date], i: usize) -> bool {
    dates.get(i + 1).is_none_or(|next| (next.year(), next.month()) != (dates[i].year(), dates[i].month()))
}

pub fn thinned(dates: &[Date], drawdown: &[f64]) -> Vec<usize> {
    let len = dates.len().min(drawdown.len());
    if len <= EQUITY_POINTS {
        return (0..len).collect();
    }
    let dates = &dates[..len];
    let month_ends: Vec<usize> = (0..len).filter(|&i| closes_month(dates, i)).collect();
    let kept = if month_ends.len() <= EQUITY_POINTS / 4 { month_ends } else { Vec::new() };
    let deepest = (0..len).max_by(|&a, &b| drawdown[a].total_cmp(&drawdown[b])).unwrap_or(0);
    let stride = len.div_ceil(EQUITY_POINTS - 2 - kept.len());
    let mut picked: Vec<usize> = (0..len).step_by(stride).collect();
    picked.extend(kept);
    picked.push(len - 1);
    picked.push(deepest);
    picked.sort_unstable();
    picked.dedup();
    picked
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
    Some((values.iter().map(|v| (v - m).powi(2)).sum::<f64>() / (values.len() - 1) as f64).sqrt())
}

struct Fills {
    closed: Option<ClosedPosition>,
    still_open: bool,
}

pub fn closed_positions(trades: &[Trade]) -> Vec<ClosedPosition> {
    let mut grouped: HashMap<(&str, Date), Fills> = HashMap::with_capacity(trades.len());
    for trade in trades {
        let fills = grouped.entry((trade.code.as_str(), trade.entry_date)).or_insert(Fills { closed: None, still_open: false });
        let Some(exit_date) = trade.exit_date else {
            fills.still_open = true;
            continue;
        };
        let position = fills.closed.get_or_insert(ClosedPosition { entry_date: trade.entry_date, exit_date, paid: 0.0, received: 0.0 });
        position.paid += trade.paid;
        position.received += trade.received;
        position.exit_date = position.exit_date.max(exit_date);
    }
    let mut positions: Vec<ClosedPosition> = grouped.into_values().filter(|fills| !fills.still_open).filter_map(|fills| fills.closed).collect();
    positions.sort_by(|a, b| a.exit_date.cmp(&b.exit_date).then(a.entry_date.cmp(&b.entry_date)).then(a.paid.total_cmp(&b.paid)));
    positions
}

#[derive(Debug, Default)]
struct PositionStats {
    count: usize,
    wins: usize,
    win_sum: f64,
    losses: usize,
    loss_sum: f64,
    profit_sum: f64,
    return_sum: f64,
    return_square_sum: f64,
    best: Option<f64>,
    worst: Option<f64>,
    streak: usize,
    max_streak: usize,
}

impl PositionStats {
    fn of(positions: &[ClosedPosition]) -> PositionStats {
        let mut stats = PositionStats::default();
        for position in positions {
            let (profit, rate) = (position.profit(), position.return_rate());
            stats.count += 1;
            stats.profit_sum += profit;
            stats.return_sum += rate;
            stats.return_square_sum += rate * rate;
            stats.best = Some(stats.best.map_or(rate, |b| b.max(rate)));
            stats.worst = Some(stats.worst.map_or(rate, |w| w.min(rate)));
            if profit > 0.0 {
                stats.wins += 1;
                stats.win_sum += profit;
            } else if profit < 0.0 {
                stats.losses += 1;
                stats.loss_sum -= profit;
            }
            stats.streak = if profit < 0.0 { stats.streak + 1 } else { 0 };
            stats.max_streak = stats.max_streak.max(stats.streak);
        }
        stats
    }

    fn per_position(&self, sum: f64) -> Option<f64> {
        (self.count > 0).then(|| sum / self.count as f64)
    }

    fn sqn(&self) -> Option<f64> {
        if self.count < 2 {
            return None;
        }
        let n = self.count as f64;
        let average = self.return_sum / n;
        let variance = (self.return_square_sum - n * average * average) / (n - 1.0);
        (variance > 0.0).then(|| n.sqrt() * average / variance.sqrt())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Underwater {
    pub longest: usize,
    pub recovery: Option<usize>,
}

pub fn underwater(depth: &[f64]) -> Underwater {
    let mut longest = 0;
    let mut run = 0;
    for &d in depth {
        run = if d > 0.0 { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    let trough = depth.iter().enumerate().fold((0, 0.0), |best, (i, &d)| if d > best.1 { (i, d) } else { best });
    let recovery = if trough.1 > 0.0 { depth[trough.0..].iter().position(|&d| d <= 0.0) } else { None };
    Underwater { longest, recovery }
}

pub fn years(dates: &[Date]) -> Option<f64> {
    match (dates.first(), dates.last()) {
        (Some(first), Some(last)) if last.ordinal() > first.ordinal() => Some((last.ordinal() - first.ordinal()) as f64 / 365.25),
        _ => None,
    }
}

pub fn metrics(simulation: &Simulation, capital: f64, periods_per_year: f64, depth: &[f64], months: &[MonthlyReturn]) -> Metrics {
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
        (deviation.filter(|d| *d > 0.0).map(|d| m / d * scale), (downside > 0.0).then(|| m / downside * scale))
    } else {
        (None, None)
    };
    let max_drawdown = depth.iter().copied().fold(0.0, f64::max);
    let underwater = underwater(depth);
    let (invested_sum, invested_bars) = simulation.equity.iter().zip(&simulation.cash).filter(|(e, _)| **e > 0.0).fold((0.0, 0usize), |(sum, n), (e, c)| (sum + (e - c) / e, n + 1));
    let bought: f64 = simulation.trades.iter().map(|t| t.paid).sum();
    let average_equity = (!simulation.equity.is_empty()).then(|| mean(&simulation.equity)).filter(|e| *e > 0.0);
    let stats = PositionStats::of(&closed_positions(&simulation.trades));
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
        exposure: (invested_bars > 0).then(|| invested_sum / invested_bars as f64),
        turnover: span.zip(average_equity).map(|(years, average)| bought / average / years),
        positions: stats.count,
        position_win_rate: stats.per_position(stats.wins as f64),
        expectancy: stats.per_position(stats.profit_sum),
        average_return: stats.per_position(stats.return_sum),
        sqn: stats.sqn(),
        average_win: (stats.wins > 0).then(|| stats.win_sum / stats.wins as f64),
        average_loss: (stats.losses > 0).then(|| stats.loss_sum / stats.losses as f64),
        best_trade: stats.best,
        worst_trade: stats.worst,
        max_consecutive_losses: stats.max_streak,
        longest_drawdown_bars: underwater.longest,
        recovery_bars: underwater.recovery,
        monthly_win_rate: (!months.is_empty()).then(|| months.iter().filter(|m| m.value > 0.0).count() as f64 / months.len() as f64),
    }
}

fn position_realized_dates(trades: &[Trade]) -> HashMap<(&str, Date), Option<Date>> {
    let mut dates: HashMap<(&str, Date), Option<Date>> = HashMap::with_capacity(trades.len());
    for trade in trades {
        let key = (trade.code.as_str(), trade.entry_date);
        let later = |known: Option<Date>| match (known, trade.exit_date) {
            (Some(known), Some(exit)) => Some(known.max(exit)),
            _ => None,
        };
        let realized = dates.get(&key).copied().map_or(trade.exit_date, later);
        dates.insert(key, realized);
    }
    dates
}

pub fn segment(simulation: &Simulation, capital: f64, periods_per_year: f64, from: Option<Date>, to: Option<Date>) -> Metrics {
    let start = from.map_or(0, |f| simulation.dates.partition_point(|d| *d < f));
    let end = to.map_or(simulation.dates.len(), |t| simulation.dates.partition_point(|d| *d < t)).max(start);
    let seg_capital = if start == 0 { capital } else { simulation.equity[start - 1] };
    let realized = position_realized_dates(&simulation.trades);
    let trades: Vec<Trade> = simulation
        .trades
        .iter()
        .filter(|t| {
            let at = realized[&(t.code.as_str(), t.entry_date)];
            from.is_none_or(|f| at.is_none_or(|at| at >= f)) && to.is_none_or(|end_d| at.is_some_and(|at| at < end_d))
        })
        .cloned()
        .collect();
    let sliced = Simulation {
        dates: simulation.dates[start..end].to_vec(),
        equity: simulation.equity[start..end].to_vec(),
        cash: simulation.cash[start..end].to_vec(),
        holdings: simulation.holdings[start..end].to_vec(),
        trades,
    };
    let depth = drawdown(&sliced.equity);
    let months = monthly(&sliced.dates, &sliced.equity, seg_capital);
    metrics(&sliced, seg_capital, periods_per_year, &depth, &months)
}

pub fn monthly(dates: &[Date], equity: &[f64], capital: f64) -> Vec<MonthlyReturn> {
    let mut out: Vec<MonthlyReturn> = Vec::new();
    let mut base = capital;
    for (i, (date, value)) in dates.iter().zip(equity).enumerate() {
        if closes_month(dates, i) {
            out.push(MonthlyReturn { year: date.year(), month: date.month(), value: value / base - 1.0 });
            base = *value;
        }
    }
    out
}

pub const REGIME_DAYS: f64 = 120.0;

pub fn regime_window(periods_per_year: f64) -> usize {
    ((REGIME_DAYS * periods_per_year / 252.0).round() as usize).max(2)
}

pub fn regimes(index: &[f64], window: usize) -> Vec<i8> {
    let mut last = f64::NAN;
    let filled: Vec<f64> = index
        .iter()
        .map(|&v| {
            if v.is_finite() && v > 0.0 {
                last = v;
            }
            last
        })
        .collect();
    let mut sum = 0.0;
    let mut count = 0usize;
    filled
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            if v.is_finite() {
                sum += v;
                count += 1;
            }
            if i >= window && filled[i - window].is_finite() {
                sum -= filled[i - window];
                count -= 1;
            }
            if !v.is_finite() || count < window {
                return 0;
            }
            let average = sum / count as f64;
            if (v - average).abs() <= average.abs() * 1e-9 {
                0
            } else if v > average {
                1
            } else {
                -1
            }
        })
        .collect()
}

pub const TRADE_COLUMNS: usize = 50_000;

#[derive(Debug, Clone, Default)]
pub struct TradeColumns {
    pub return_pct: Vec<f64>,
    pub profit: Vec<f64>,
    pub bars_held: Vec<u32>,
    pub mfe_pct: Vec<f64>,
    pub mae_pct: Vec<f64>,
    pub reason: Vec<u8>,
    pub regime: Vec<i8>,
    pub codes: Vec<String>,
    pub code: Vec<u32>,
    pub entry_day: Vec<u32>,
    pub entry_minute: Vec<u16>,
    pub closed: usize,
}

pub fn hundredths(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub fn trade_columns(simulation: &Simulation, regimes: &[i8]) -> TradeColumns {
    let mut closed: Vec<&Trade> = simulation.trades.iter().filter(|t| t.is_closed()).collect();
    closed.sort_by_key(|t| t.exit_date);
    let kept = &closed[closed.len().saturating_sub(TRADE_COLUMNS)..];
    let mut columns = TradeColumns { closed: closed.len(), ..TradeColumns::default() };
    let mut seen: HashMap<&str, u32> = HashMap::new();
    for trade in kept {
        let code = *seen.entry(trade.code.as_str()).or_insert_with(|| {
            columns.codes.push(trade.code.clone());
            columns.codes.len() as u32 - 1
        });
        columns.code.push(code);
        columns.entry_day.push(trade.entry_date.year() * 10_000 + trade.entry_date.month() * 100 + trade.entry_date.day());
        columns.entry_minute.push(trade.entry_date.minute_of_day());
        let entry = simulation.dates.partition_point(|d| *d < trade.entry_date);
        columns.return_pct.push(hundredths(trade.return_pct()));
        columns.profit.push(trade.profit().round());
        columns.bars_held.push(trade.bars_held as u32);
        columns.mfe_pct.push(hundredths(trade.max_favorable * 100.0));
        columns.mae_pct.push(hundredths(trade.max_adverse * 100.0));
        columns.reason.push(trade.reason.as_ref().map_or(0, ExitReason::code));
        columns.regime.push(regimes.get(entry).copied().unwrap_or(0));
    }
    columns
}
