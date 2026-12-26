use backtest::metrics::{closed_positions, drawdown, metrics, monthly, thinned, underwater, Metrics, EQUITY_POINTS};
use backtest::sim::{ExitReason, Simulation, Trade};
use backtest::Date;

fn day(m: u32, d: u32) -> Date {
    Date::from_ymd(2024, m, d).unwrap()
}

fn trade(code: &str, entry: Date, exit: Option<Date>, paid: f64, received: f64) -> Trade {
    Trade { code: code.to_string(), entry_date: entry, entry_price: 100.0, quantity: 10, first_quantity: 10, added: Vec::new(), paid, exit_date: exit, exit_price: exit.map(|_| 100.0), received, reason: exit.map(|_| ExitReason::TakeProfit), bars_held: 1, max_favorable: 0.0, max_adverse: 0.0 }
}

fn simulation(equity: &[f64], cash: &[f64], trades: Vec<Trade>) -> Simulation {
    let dates = (0..equity.len() as u32).map(|i| if i < 3 { day(1, 2 + i) } else { day(2, i) }).collect();
    Simulation { dates, equity: equity.to_vec(), cash: cash.to_vec(), holdings: vec![0; equity.len()], trades }
}

fn measure(simulation: &Simulation, capital: f64) -> Metrics {
    let depth = drawdown(&simulation.equity);
    let months = monthly(&simulation.dates, &simulation.equity, capital);
    metrics(simulation, capital, 252.0, &depth, &months)
}

fn close(a: Option<f64>, b: f64) -> bool {
    a.is_some_and(|a| (a - b).abs() < 1e-9)
}

#[test]
fn partial_take_profits_of_one_entry_count_as_one_position_and_open_positions_are_left_out() {
    let trades = vec![
        trade("A", day(1, 2), Some(day(1, 10)), 500.0, 450.0),
        trade("A", day(1, 2), Some(day(1, 5)), 500.0, 600.0),
        trade("B", day(1, 3), Some(day(1, 4)), 1_000.0, 900.0),
        trade("C", day(1, 3), Some(day(1, 6)), 100.0, 120.0),
        trade("C", day(1, 3), None, 100.0, 0.0),
    ];
    let positions = closed_positions(&trades);
    assert_eq!(positions.len(), 2);
    assert_eq!((positions[0].entry_date, positions[0].exit_date, positions[0].paid, positions[0].received), (day(1, 3), day(1, 4), 1_000.0, 900.0));
    assert_eq!((positions[1].exit_date, positions[1].paid, positions[1].received), (day(1, 10), 1_000.0, 1_050.0));
}

#[test]
fn position_statistics_follow_the_hand_calculation() {
    let trades = vec![
        trade("A", day(1, 2), Some(day(1, 3)), 1_000.0, 900.0),
        trade("B", day(1, 2), Some(day(1, 4)), 1_000.0, 800.0),
        trade("C", day(1, 3), Some(day(2, 3)), 1_000.0, 1_300.0),
        trade("C", day(1, 3), Some(day(2, 4)), 1_000.0, 1_100.0),
    ];
    let m = measure(&simulation(&[10_000.0, 9_500.0, 9_000.0, 9_900.0, 10_500.0], &[10_000.0, 8_000.0, 9_000.0, 9_900.0, 10_500.0], trades), 10_000.0);
    assert_eq!(m.trades, 4);
    assert!(close(m.win_rate, 0.5));
    assert_eq!(m.positions, 3);
    assert!(close(m.position_win_rate, 1.0 / 3.0));
    assert!(close(m.expectancy, (-100.0 - 200.0 + 400.0) / 3.0));
    let returns = [-0.1, -0.2, 0.2];
    let mean = returns.iter().sum::<f64>() / 3.0;
    assert!(close(m.average_return, mean));
    let std = (returns.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / 2.0).sqrt();
    assert!(close(m.sqn, 3f64.sqrt() * mean / std));
    assert!(close(m.average_win, 400.0));
    assert!(close(m.average_loss, 150.0));
    assert!(close(m.best_trade, 0.2));
    assert!(close(m.worst_trade, -0.2));
    assert_eq!(m.max_consecutive_losses, 2);
    assert!(close(m.exposure, (0.0 + 1_500.0 / 9_500.0) / 5.0));
    assert!(close(m.monthly_win_rate, 0.5));
}

#[test]
fn calmar_volatility_and_turnover_come_from_the_equity_curve() {
    let equity = [10_000.0, 11_000.0, 9_900.0, 12_000.0, 12_100.0];
    let trades = vec![trade("A", day(1, 2), Some(day(1, 3)), 3_000.0, 3_100.0), trade("B", day(1, 3), None, 2_000.0, 0.0)];
    let m = measure(&simulation(&equity, &equity, trades), 10_000.0);
    let years = (day(2, 4).ordinal() - day(1, 2).ordinal()) as f64 / 365.25;
    assert!(close(m.calmar, m.cagr.unwrap() / 0.1));
    let returns = [0.0, 0.1, -0.1, 12_000.0 / 9_900.0 - 1.0, 12_100.0 / 12_000.0 - 1.0];
    let mean = returns.iter().sum::<f64>() / 5.0;
    let std = (returns.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / 4.0).sqrt();
    assert!(close(m.volatility, std * 252f64.sqrt()));
    let average = equity.iter().sum::<f64>() / 5.0;
    assert!(close(m.turnover, 5_000.0 / average / years));
}

#[test]
fn underwater_measures_the_longest_spell_below_the_peak_and_the_recovery_from_the_deepest_trough() {
    let shape = underwater(&drawdown(&[100.0, 90.0, 95.0, 101.0, 99.0, 98.0, 97.0, 96.0]));
    assert_eq!(shape.longest, 4);
    assert_eq!(shape.recovery, Some(2));
    assert_eq!(underwater(&drawdown(&[100.0, 80.0, 90.0])).recovery, None);
    assert_eq!(underwater(&drawdown(&[100.0, 110.0])).recovery, None);
}

#[test]
fn a_flat_curve_has_zero_volatility_and_no_sharpe() {
    let m = measure(&simulation(&[10_000.0; 5], &[10_000.0; 5], Vec::new()), 10_000.0);
    assert!(close(m.volatility, 0.0));
    assert_eq!(m.sharpe, None);
    assert_eq!(m.recovery_bars, None);
    assert_eq!(m.positions, 0);
}

#[test]
fn a_thinned_curve_keeps_every_month_end_so_a_month_reads_the_same_as_the_monthly_table() {
    let dates: Vec<Date> = (0..4_000i64).map(|i| Date::from_unix_kst(1_420_156_800 + i * 86_400).unwrap()).collect();
    let equity: Vec<f64> = (0..4_000).map(|i| 1_000.0 + f64::from(i % 97) * 3.0 - f64::from(i % 13) * 7.0).collect();
    let depth = drawdown(&equity);
    let picked = thinned(&dates, &depth);
    assert!(picked.len() <= EQUITY_POINTS, "{}", picked.len());
    let deepest = (0..depth.len()).max_by(|&a, &b| depth[a].total_cmp(&depth[b])).unwrap();
    assert!(picked.contains(&deepest));
    let ends: Vec<usize> = (0..dates.len()).filter(|&i| dates.get(i + 1).is_none_or(|next| next.month() != dates[i].month())).collect();
    assert_eq!(ends.len(), monthly(&dates, &equity, 1_000.0).len());
    assert!(ends.iter().all(|end| picked.contains(end)));
    assert_eq!(thinned(&dates[..10], &depth[..10]), (0..10).collect::<Vec<_>>());
}

#[test]
fn the_regime_is_above_or_below_the_moving_average_once_the_window_is_full_and_carries_over_missing_closes() {
    let index = [10.0, 11.0, 12.0, f64::NAN, 9.0, 13.0];
    assert_eq!(backtest::metrics::regimes(&index, 3), vec![0, 0, 1, 1, -1, 1]);
    assert_eq!(backtest::metrics::regimes(&[f64::NAN, f64::NAN], 1), vec![0, 0]);
}

#[test]
fn a_flat_index_is_neither_above_nor_below_its_mean_and_the_window_follows_the_bar_size() {
    for level in [0.1, 2735.47, 1000.3] {
        assert!(backtest::metrics::regimes(&vec![level; 400], 120).iter().all(|&r| r == 0), "{level}");
    }
    assert_eq!(backtest::metrics::regime_window(252.0), 120);
    assert_eq!(backtest::metrics::regime_window(52.0), 25);
    assert_eq!(backtest::metrics::regime_window(1.0), 2);
}

#[test]
fn segments_compose_back_to_the_full_simulation_metrics() {
    let trades = vec![
        trade("A", day(1, 2), Some(day(1, 3)), 1_000.0, 1_100.0),
        trade("B", day(1, 3), Some(day(2, 3)), 1_000.0, 900.0),
        trade("C", day(2, 3), Some(day(2, 4)), 1_000.0, 1_250.0),
        trade("C", day(2, 3), Some(day(2, 5)), 1_000.0, 1_150.0),
        trade("D", day(2, 5), None, 500.0, 0.0),
    ];
    let sim = Simulation {
        dates: vec![day(1, 2), day(1, 3), day(1, 4), day(2, 3), day(2, 4), day(2, 5)],
        equity: vec![10_000.0, 10_500.0, 10_200.0, 11_000.0, 11_400.0, 11_800.0],
        cash: vec![9_000.0, 8_500.0, 9_200.0, 9_000.0, 10_400.0, 11_300.0],
        holdings: vec![1, 1, 1, 2, 1, 1],
        trades,
    };
    let full = measure(&sim, 10_000.0);
    let whole_segment = backtest::metrics::segment(&sim, 10_000.0, 252.0, None, None);
    assert_eq!(whole_segment, full);
    let split = day(2, 3);
    let in_sample = backtest::metrics::segment(&sim, 10_000.0, 252.0, None, Some(split));
    let out_of_sample = backtest::metrics::segment(&sim, 10_000.0, 252.0, Some(split), None);
    let composed_return = (1.0 + in_sample.total_return) * (1.0 + out_of_sample.total_return) - 1.0;
    assert!((composed_return - full.total_return).abs() < 1e-12);
    assert_eq!(in_sample.start_equity, full.start_equity);
    assert_eq!(out_of_sample.start_equity, in_sample.end_equity);
    assert_eq!(out_of_sample.end_equity, full.end_equity);
    assert_eq!(in_sample.trades + out_of_sample.trades, full.trades);
    assert_eq!(in_sample.open_trades + out_of_sample.open_trades, full.open_trades);
    assert_eq!(in_sample.positions + out_of_sample.positions, full.positions);
    assert_eq!(backtest::Holdout::Percent(0.5).split_index(&sim.dates), Some(3));
    assert_eq!(backtest::Holdout::From(day(2, 3)).split_index(&sim.dates), Some(3));
    assert_eq!(backtest::Holdout::From(day(1, 2)).split_index(&sim.dates), None);
    assert_eq!(backtest::Holdout::From(day(3, 1)).split_index(&sim.dates), None);
}

#[test]
fn in_sample_segment_never_leaks_future_exit_pnl_from_boundary_straddling_positions() {
    let split = day(2, 3);
    let trades = vec![
        trade("IN1", day(1, 2), Some(day(1, 3)), 1_000.0, 1_100.0),
        trade("IN2", day(1, 3), Some(day(1, 4)), 1_000.0, 1_050.0),
        trade("STRADDLE", day(1, 3), Some(day(2, 4)), 1_000.0, 200.0),
        trade("PARTIAL", day(1, 2), Some(day(1, 4)), 500.0, 550.0),
        trade("PARTIAL", day(1, 2), Some(day(2, 5)), 500.0, 1_500.0),
        trade("OOS", day(2, 3), Some(day(2, 5)), 1_000.0, 1_200.0),
    ];
    let sim = Simulation {
        dates: vec![day(1, 2), day(1, 3), day(1, 4), day(2, 3), day(2, 4), day(2, 5)],
        equity: vec![10_000.0, 10_200.0, 10_300.0, 10_500.0, 10_000.0, 11_200.0],
        cash: vec![8_000.0, 7_000.0, 8_000.0, 7_500.0, 8_500.0, 11_200.0],
        holdings: vec![2, 3, 2, 3, 2, 0],
        trades,
    };
    let full = measure(&sim, 10_000.0);
    let in_sample = backtest::metrics::segment(&sim, 10_000.0, 252.0, None, Some(split));
    let out_of_sample = backtest::metrics::segment(&sim, 10_000.0, 252.0, Some(split), None);

    assert_eq!(in_sample.trades, 2);
    assert_eq!(in_sample.positions, 2);
    assert!(close(in_sample.win_rate, 1.0));
    assert!(close(in_sample.position_win_rate, 1.0));
    assert!(close(in_sample.expectancy, 75.0));
    assert!(close(in_sample.best_trade, 0.1));
    assert!(close(in_sample.worst_trade, 0.05));
    let is_mean: f64 = 0.075;
    let is_std = ((0.1 - is_mean).powi(2) + (0.05 - is_mean).powi(2)).sqrt();
    assert!(close(in_sample.sqn, 2f64.sqrt() * is_mean / is_std));

    assert_eq!(out_of_sample.trades, 4);
    assert_eq!(out_of_sample.positions, 3);
    assert!(close(out_of_sample.best_trade, 1.05));
    assert!(close(out_of_sample.worst_trade, -0.8));

    assert_eq!(in_sample.trades + out_of_sample.trades, full.trades);
    assert_eq!(in_sample.open_trades + out_of_sample.open_trades, full.open_trades);
    assert_eq!(in_sample.positions + out_of_sample.positions, full.positions);
}

#[test]
fn an_open_position_never_enters_the_in_sample_segment_so_the_split_date_alone_decides_it() {
    let split = day(2, 3);
    let closed = trade("IN", day(1, 2), Some(day(1, 3)), 1_000.0, 1_100.0);
    let open = trade("OPEN", day(1, 3), None, 1_000.0, 0.0);
    let sim = |trades| Simulation {
        dates: vec![day(1, 2), day(1, 3), day(1, 4), day(2, 3), day(2, 4), day(2, 5)],
        equity: vec![10_000.0, 10_200.0, 10_300.0, 10_500.0, 10_000.0, 11_200.0],
        cash: vec![8_000.0, 7_000.0, 8_000.0, 7_500.0, 8_500.0, 11_200.0],
        holdings: vec![1, 2, 2, 2, 2, 1],
        trades,
    };
    let with_open = backtest::metrics::segment(&sim(vec![closed.clone(), open.clone()]), 10_000.0, 252.0, None, Some(split));
    let without_open = backtest::metrics::segment(&sim(vec![closed.clone()]), 10_000.0, 252.0, None, Some(split));
    assert_eq!(with_open, without_open);
    assert_eq!(with_open.open_trades, 0);
    let out_of_sample = backtest::metrics::segment(&sim(vec![closed, open]), 10_000.0, 252.0, Some(split), None);
    assert_eq!(out_of_sample.open_trades, 1);
}
