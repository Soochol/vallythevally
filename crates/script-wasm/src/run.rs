use backtest::metrics::thinned;
use backtest::{Date, ExitReason, Market, Stock, Strategy};
use script::exec::ExecError;
use serde_json::{Value, json};

pub const TRADES_SHOWN: usize = 500;

pub struct Columns<'a> {
    pub codes: &'a [String],
    pub offsets: &'a [u32],
    pub t: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub vi_offsets: &'a [u32],
    pub vi: &'a [f64],
}

struct Owned {
    code: String,
    days: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
    blocked: Vec<bool>,
    day_numbers: Vec<u32>,
}

impl Owned {
    fn stock(&self) -> Stock<'_> {
        Stock { code: &self.code, days: &self.days, open: &self.open, high: &self.high, low: &self.low, close: &self.close, volume: &self.volume, value: &self.value, market: None, blocked: Some(&self.blocked), day_numbers: Some(&self.day_numbers) }
    }
}

fn failure(message: impl Into<String>) -> Value {
    json!({"kind": "failed", "message": message.into()})
}

pub fn run(source: &str, params: &[(u16, f64)], columns: &Columns) -> Value {
    let program = match script::compile(source) {
        Ok(program) => program,
        Err(list) => return json!({"kind": "invalid", "diagnostics": crate::service::diagnostics(&list)}),
    };
    let overrides: Vec<(script::graph::ParamId, f64)> = params.iter().map(|&(id, value)| (script::graph::ParamId(id), value)).collect();
    let strategy = match Strategy::with_params(program, &overrides) {
        Ok(strategy) => strategy,
        Err(e) => return failure(e.to_string()),
    };
    let bar_seconds = f64::from(strategy.rules().period.minutes().unwrap_or(24 * 60) * 60);
    let stocks = match owned(columns, bar_seconds) {
        Ok(stocks) => stocks,
        Err(message) => return failure(message),
    };
    let mut calendar: Vec<Date> = stocks.iter().flat_map(|(_, times)| times.iter().copied()).collect();
    calendar.sort_unstable();
    calendar.dedup();
    let mut owned_stocks = Vec::with_capacity(stocks.len());
    for (mut stock, times) in stocks {
        stock.days = times.iter().map(|t| calendar.binary_search(t).expect("달력은 모든 봉 시각을 담는다") as u32).collect();
        owned_stocks.push(stock);
    }
    let mut markets = Vec::with_capacity(owned_stocks.len());
    for stock in &owned_stocks {
        if let Err(e) = stock.stock().validate(calendar.len()) {
            return failure(e.to_string());
        }
        match strategy.signals(&stock.stock()) {
            Ok(signals) => markets.push(Market { bars: stock.stock(), signals }),
            Err(e) => return failure(format!("{}: {e}", stock.code)),
        }
    }
    let count = markets.len() as u32;
    match backtest::simulate_with_ghost(strategy.rules(), &calendar, markets, &|| false) {
        Ok((report, ghost)) => json!({"kind": "done", "result": result_of(&strategy, &report, &ghost, count)}),
        Err(e) => failure(e.to_string()),
    }
}

fn blocked_by(times: &[f64], bar_seconds: f64, spans: &[f64]) -> Vec<bool> {
    let pairs: Vec<(f64, f64)> = spans.chunks_exact(2).map(|p| (p[0], p[1])).collect();
    times.iter().map(|&t| pairs.iter().any(|&(start, end)| start < t + bar_seconds && end > t)).collect()
}

fn owned(c: &Columns, bar_seconds: f64) -> Result<Vec<(Owned, Vec<Date>)>, String> {
    let total = c.t.len();
    for (name, column) in [("open", c.open), ("high", c.high), ("low", c.low), ("close", c.close), ("volume", c.volume)] {
        if column.len() != total {
            return Err(ExecError::LengthMismatch { field: name, len: column.len(), expected: total }.to_string());
        }
    }
    if c.offsets.len() != c.codes.len() + 1 || c.offsets.first() != Some(&0) || c.offsets.last().map(|&o| o as usize) != Some(total) || c.offsets.windows(2).any(|w| w[1] < w[0]) {
        return Err("종목 구간 표가 봉 수와 맞지 않습니다.".into());
    }
    let vi_known = !c.vi_offsets.is_empty();
    if vi_known && (c.vi_offsets.len() != c.codes.len() + 1 || c.vi_offsets.last().map(|&o| o as usize) != Some(c.vi.len()) || !c.vi.len().is_multiple_of(2) || c.vi_offsets.windows(2).any(|w| w[1] < w[0] || !w[0].is_multiple_of(2))) {
        return Err("VI 구간 표가 맞지 않습니다.".into());
    }
    let mut stocks = Vec::with_capacity(c.codes.len());
    for (k, code) in c.codes.iter().enumerate() {
        let range = c.offsets[k] as usize..c.offsets[k + 1] as usize;
        let times: Vec<Date> = c.t[range.clone()].iter().map(|&t| Date::from_unix_kst(t as i64).ok_or_else(|| format!("{code}: 봉 시각이 틀렸습니다: {t}"))).collect::<Result<_, _>>()?;
        if times.windows(2).any(|w| w[1] <= w[0]) {
            return Err(format!("{code}: 봉 시각이 오름차순이 아닙니다."));
        }
        let take = |column: &[f64]| column[range.clone()].to_vec();
        let close = take(c.close);
        let volume = take(c.volume);
        let value = close.iter().zip(&volume).map(|(c, v)| c * v).collect();
        let spans: &[f64] = if vi_known { &c.vi[c.vi_offsets[k] as usize..c.vi_offsets[k + 1] as usize] } else { &[] };
        let blocked = blocked_by(&c.t[range.clone()], bar_seconds, spans);
        let day_numbers = times.iter().map(|time| time.ordinal() as u32).collect();
        stocks.push((Owned { code: code.clone(), days: Vec::new(), open: take(c.open), high: take(c.high), low: take(c.low), close, volume, value, blocked, day_numbers }, times));
    }
    Ok(stocks)
}

fn reason(reason: &Option<ExitReason>) -> (Value, Value) {
    match reason {
        None => (Value::Null, Value::Null),
        Some(ExitReason::Signal(label)) => (json!("signal"), json!(label)),
        Some(ExitReason::StopLoss) => (json!("stop_loss"), Value::Null),
        Some(ExitReason::TakeProfit) => (json!("take_profit"), Value::Null),
        Some(ExitReason::TrailingStop) => (json!("trailing_stop"), Value::Null),
        Some(ExitReason::TimeStop) => (json!("time_stop"), Value::Null),
        Some(ExitReason::Rebalance) => (json!("rebalance"), Value::Null),
    }
}

fn points_at(picked: &[usize], dates: &[Date], equity: &[f64], drawdown: Option<&[f64]>) -> Vec<Value> {
    picked.iter().map(|&i| json!({"date": dates[i].to_string(), "equity": equity[i], "drawdown": drawdown.map_or(0.0, |d| d[i])})).collect()
}

const REASON_NAMES: [&str; backtest::ExitReason::KINDS] = ["signal", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"];

fn columns_of(rules: &backtest::Rules, simulation: &backtest::Simulation) -> Value {
    let c = backtest::metrics::trade_columns(simulation, &[]);
    json!({
        "reasons": REASON_NAMES, "returnPct": c.return_pct, "profit": c.profit, "barsHeld": c.bars_held,
        "mfePct": c.mfe_pct, "maePct": c.mae_pct, "reason": c.reason, "regime": c.regime,
        "codes": c.codes, "code": c.code, "entryDay": c.entry_day, "entryMinute": c.entry_minute,
        "stopLossPct": rules.stop_loss.map(|f| f * 100.0),
        "closed": c.closed as u32,
    })
}

fn result_of(strategy: &Strategy, report: &backtest::Report, ghost: &backtest::Simulation, stocks: u32) -> Value {
    let rules = strategy.rules();
    let simulation = &report.simulation;
    let m = &report.metrics;
    let trades: Vec<Value> = simulation
        .trades
        .iter()
        .rev()
        .take(TRADES_SHOWN)
        .map(|t| {
            let (reason, label) = reason(&t.reason);
            json!({
                "code": t.code, "name": "", "entryDate": t.entry_date.to_string(), "entryPrice": t.entry_price, "quantity": t.quantity,
                "exitDate": t.exit_date.map(|d| d.to_string()), "exitPrice": t.exit_price,
                "profit": t.is_closed().then(|| t.profit()), "returnPct": t.is_closed().then(|| t.return_pct()),
                "reason": reason, "label": label, "barsHeld": t.bars_held as u32,
                "mfePct": backtest::metrics::hundredths(t.max_favorable * 100.0), "maePct": backtest::metrics::hundredths(t.max_adverse * 100.0),
            })
        })
        .collect();
    let picked = thinned(&simulation.dates, &report.drawdown);
    json!({
        "generation": 0,
        "name": rules.name,
        "period": rules.period.code(),
        "firstDay": simulation.dates.first().map(|d| d.to_string()),
        "lastDay": simulation.dates.last().map(|d| d.to_string()),
        "stocks": stocks,
        "survivorsOnly": false,
        "delisted": 0,
        "badges": [],
        "params": strategy.param_values(),
        "metrics": {
            "startEquity": m.start_equity, "endEquity": m.end_equity, "totalReturn": m.total_return, "cagr": m.cagr, "maxDrawdown": m.max_drawdown,
            "sharpe": m.sharpe, "sortino": m.sortino, "trades": m.trades as u32, "openTrades": m.open_trades as u32, "winRate": m.win_rate,
            "payoffRatio": m.payoff_ratio, "profitFactor": m.profit_factor, "averageBarsHeld": m.average_bars_held,
            "calmar": m.calmar, "volatility": m.volatility, "exposure": m.exposure, "turnover": m.turnover, "positions": m.positions as u32,
            "positionWinRate": m.position_win_rate, "expectancy": m.expectancy, "averageReturn": m.average_return, "sqn": m.sqn,
            "averageWin": m.average_win, "averageLoss": m.average_loss, "bestTrade": m.best_trade, "worstTrade": m.worst_trade,
            "maxConsecutiveLosses": m.max_consecutive_losses as u32, "longestDrawdownBars": m.longest_drawdown_bars as u32,
            "recoveryBars": m.recovery_bars.map(|b| b as u32), "monthlyWinRate": m.monthly_win_rate,
        },
        "equity": points_at(&picked, &simulation.dates, &simulation.equity, Some(&report.drawdown)),
        "ghost": points_at(&picked, &ghost.dates, &ghost.equity, None),
        "monthly": report.monthly.iter().map(|r| json!({"year": r.year, "month": r.month, "value": r.value})).collect::<Vec<_>>(),
        "trades": trades,
        "tradeCount": simulation.trades.len() as u32,
        "elapsedMs": 0,
        "benchmark": null,
        "columns": columns_of(rules, simulation),
    })
}
