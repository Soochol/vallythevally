use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BacktestExitReason {
    Signal,
    StopLoss,
    TakeProfit,
    TrailingStop,
    TimeStop,
    Rebalance,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTradeColumns {
    pub reasons: Vec<BacktestExitReason>,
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
    pub stop_loss_pct: Option<f64>,
    pub closed: u32,
}

pub(crate) fn exit_reason(reason: &backtest::ExitReason) -> (BacktestExitReason, Option<String>) {
    match reason {
        backtest::ExitReason::Signal(label) => (BacktestExitReason::Signal, label.clone()),
        backtest::ExitReason::StopLoss => (BacktestExitReason::StopLoss, None),
        backtest::ExitReason::TakeProfit => (BacktestExitReason::TakeProfit, None),
        backtest::ExitReason::TrailingStop => (BacktestExitReason::TrailingStop, None),
        backtest::ExitReason::TimeStop => (BacktestExitReason::TimeStop, None),
        backtest::ExitReason::Rebalance => (BacktestExitReason::Rebalance, None),
    }
}

const REASONS: [BacktestExitReason; backtest::ExitReason::KINDS] = [
    BacktestExitReason::Signal,
    BacktestExitReason::StopLoss,
    BacktestExitReason::TakeProfit,
    BacktestExitReason::TrailingStop,
    BacktestExitReason::TimeStop,
    BacktestExitReason::Rebalance,
];

pub(crate) fn trade_columns(rules: &backtest::Rules, simulation: &backtest::Simulation, regimes: &[i8]) -> BacktestTradeColumns {
    let c = backtest::metrics::trade_columns(simulation, regimes);
    BacktestTradeColumns {
        reasons: REASONS.to_vec(),
        return_pct: c.return_pct,
        profit: c.profit,
        bars_held: c.bars_held,
        mfe_pct: c.mfe_pct,
        mae_pct: c.mae_pct,
        reason: c.reason,
        regime: c.regime,
        codes: c.codes,
        code: c.code,
        entry_day: c.entry_day,
        entry_minute: c.entry_minute,
        stop_loss_pct: rules.stop_loss.map(|f| f * 100.0),
        closed: c.closed as u32,
    }
}
