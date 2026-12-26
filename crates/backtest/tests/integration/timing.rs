use backtest::{Date, ExitReason, FillAt, Market, Report, Stock, Strategy, StrategyError, Timing, Trade};
use script::graph::ParamId;

use crate::sim::{Owned, calendar, flat, random_market, run, strategy};

const FREE: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";
const LIMITS: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100)\n";

type Row = (f64, f64, f64, f64);

fn day(n: usize) -> Date {
    calendar(n + 1)[n]
}

fn at_close(yes: bool) -> &'static str {
    if yes { ", at=\"close\"" } else { "" }
}

fn fills(trade: &Trade) -> (Date, f64, Option<Date>, Option<f64>) {
    (trade.entry_date, trade.entry_price, trade.exit_date, trade.exit_price)
}

fn traded(body: &str, settings: &str, stocks: &[Owned]) -> Vec<Trade> {
    run(&format!("strategy(\"t\", capital=10000)\n{body}\n{settings}"), stocks).simulation.trades
}

const CLIMB: [Row; 5] = [(100.0, 100.0, 100.0, 100.0), (100.0, 112.0, 99.0, 110.0), (111.0, 120.0, 105.0, 115.0), (116.0, 130.0, 112.0, 125.0), (126.0, 131.0, 118.0, 128.0)];

#[test]
fn buying_at_the_close_fills_the_signal_bar_close_and_otherwise_the_next_open() {
    for (at, date, price) in [("", day(2), 111.0), (", at=\"open\"", day(2), 111.0), (", at=\"close\"", day(1), 110.0)] {
        let trades = traded(&format!("buy(when=close == 110, max_positions=1{at})"), FREE, &[Owned::new("A", &CLIMB)]);
        assert_eq!((trades.len(), trades[0].entry_date, trades[0].entry_price, trades[0].quantity), (1, date, price, (10000.0 / price) as u64), "{at:?}");
    }
}

#[test]
fn every_pair_of_buy_and_sell_times_sells_n_bars_after_the_bar_bought() {
    for (buy_close, bars, sell_close, entry, exit) in [
        (false, 1, false, (2, 111.0), (3, 116.0)),
        (false, 1, true, (2, 111.0), (3, 125.0)),
        (false, 2, false, (2, 111.0), (4, 126.0)),
        (false, 2, true, (2, 111.0), (4, 128.0)),
        (true, 1, false, (1, 110.0), (2, 111.0)),
        (true, 1, true, (1, 110.0), (2, 115.0)),
        (true, 2, false, (1, 110.0), (3, 116.0)),
        (true, 2, true, (1, 110.0), (3, 125.0)),
        (false, 0, true, (2, 111.0), (2, 115.0)),
    ] {
        let body = format!("buy(when=close == 110, max_positions=1{})\ntime_stop({bars}{})", at_close(buy_close), at_close(sell_close));
        let trades = traded(&body, FREE, &[Owned::new("A", &CLIMB)]);
        assert_eq!(trades.len(), 1, "{body}");
        assert_eq!(fills(&trades[0]), (day(entry.0), entry.1, Some(day(exit.0)), Some(exit.1)), "{body}");
        assert_eq!((trades[0].reason.clone(), trades[0].bars_held), (Some(ExitReason::TimeStop), bars.max(1)), "{body}");
    }
}

#[test]
fn a_bar_bought_at_its_close_lends_neither_its_high_nor_its_low_nor_its_signals() {
    let rows = [flat(100.0), (100.0, 200.0, 50.0, 101.0), (101.0, 104.0, 99.0, 102.0), (100.0, 100.0, 97.0, 99.0), flat(99.0)];
    let body = "buy(when=close == 101, max_positions=1, at=\"close\")\nstop_loss(10)\ntake_profit(10)\ntrailing_stop(5)\nsell(when=close == 101)\nadd_position(when=close == 101)";
    let trades = traded(body, FREE, &[Owned::new("A", &rows)]);
    assert_eq!(trades.len(), 1);
    assert_eq!(fills(&trades[0]), (day(1), 101.0, Some(day(3)), Some(98.0)));
    assert_eq!((trades[0].reason.clone(), trades[0].quantity, trades[0].bars_held), (Some(ExitReason::TrailingStop), 99, 2));
    assert_eq!((trades[0].max_favorable, trades[0].max_adverse), (104.0 / 101.0 - 1.0, 98.0 / 101.0 - 1.0));
}

#[test]
fn a_stop_or_target_touched_first_on_the_closing_sale_bar_sets_the_price() {
    for (second, price, reason) in [((101.0, 120.0, 100.0, 102.0), 111.0, ExitReason::TakeProfit), ((101.0, 103.0, 80.0, 102.0), 90.0, ExitReason::StopLoss)] {
        let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), second, flat(102.0)];
        let body = "buy(when=close == 101, max_positions=1, at=\"close\")\ntime_stop(1, at=\"close\")\nstop_loss(10)\ntake_profit(10)";
        let trades = traded(body, FREE, &[Owned::new("A", &rows)]);
        assert_eq!(fills(&trades[0]), (day(1), 101.0, Some(day(2)), Some(price)));
        assert_eq!(trades[0].reason, Some(reason));
    }
}

fn signalling_on(code: &str, signal: usize) -> Owned {
    let rows: Vec<Row> = (0..6).map(|d| if d == signal { flat(101.0) } else { flat(100.0) }).collect();
    Owned::new(code, &rows)
}

#[test]
fn the_cash_from_a_closing_sale_does_not_buy_at_that_same_close() {
    let body = "buy(when=close == 101, max_positions=2, size=1.0, at=\"close\")\ntime_stop(1, at=\"close\")";
    let same = traded(body, FREE, &[signalling_on("A", 1), signalling_on("B", 2)]);
    assert_eq!(same.iter().map(|t| (t.code.as_str(), t.entry_date, t.exit_date)).collect::<Vec<_>>(), [("A", day(1), Some(day(2)))]);
    let later = traded(body, FREE, &[signalling_on("A", 1), signalling_on("B", 3)]);
    assert_eq!(later.iter().map(|t| (t.code.as_str(), t.entry_date)).collect::<Vec<_>>(), [("A", day(1)), ("B", day(3))]);
}

#[test]
fn the_slot_freed_by_a_closing_sale_is_not_filled_at_that_same_close() {
    let body = "buy(when=close == 101, max_positions=1, size=0.1, at=\"close\")\ntime_stop(1, at=\"close\")";
    let same = traded(body, FREE, &[signalling_on("A", 1), signalling_on("B", 2)]);
    assert_eq!(same.iter().map(|t| t.code.as_str()).collect::<Vec<_>>(), ["A"]);
    let later = traded(body, FREE, &[signalling_on("A", 1), signalling_on("B", 3)]);
    assert_eq!(later.iter().map(|t| (t.code.as_str(), t.entry_date)).collect::<Vec<_>>(), [("A", day(1)), ("B", day(3))]);
}

#[test]
fn money_and_names_already_sold_within_the_bar_can_be_bought_at_its_close() {
    let rows = [flat(100.0), flat(101.0), (101.0, 101.0, 80.0, 101.0), flat(101.0)];
    let trades = traded("buy(when=close == 101, max_positions=1, size=1.0, at=\"close\")\nstop_loss(10)", FREE, &[Owned::new("A", &rows)]);
    assert_eq!(trades.iter().map(|t| (t.entry_date, t.exit_date, t.exit_price)).collect::<Vec<_>>(), [(day(1), Some(day(2)), Some(90.0)), (day(2), None, None)]);
}

#[test]
fn a_closing_buy_sizes_on_the_equity_at_that_close_and_ranks_on_the_signal_bar() {
    let a = Owned::new("A", &[flat(100.0), flat(101.0), flat(202.0), flat(202.0)]);
    let trades = traded("buy(when=close == 101, max_positions=2, size=0.2, at=\"close\")", FREE, &[a, signalling_on("B", 2)]);
    let equity = 10000.0 - 19.0 * 101.0 + 19.0 * 202.0;
    assert_eq!(trades.iter().map(|t| (t.code.as_str(), t.quantity)).collect::<Vec<_>>(), [("A", 19), ("B", (equity * 0.2 / 101.0) as u64)]);

    let low = Owned::new("A", &[flat(300.0), (100.0, 101.0, 100.0, 101.0), flat(101.0)]);
    let high = Owned::new("B", &[flat(50.0), (101.0, 101.0, 101.0, 101.0), flat(101.0)]);
    let picked = traded("buy(when=close == 101, rank=open, max_positions=1, at=\"close\")", FREE, &[low, high]);
    assert_eq!(picked.iter().map(|t| t.code.as_str()).collect::<Vec<_>>(), ["B"]);
}

#[test]
fn a_bar_that_ends_at_the_upper_limit_is_not_bought_at_its_close() {
    let ends_at_limit = [flat(100.0), (110.0, 130.0, 105.0, 130.0), flat(131.0), flat(131.0)];
    let comes_off_the_high = [flat(100.0), (110.0, 131.0, 105.0, 130.0), flat(131.0), flat(131.0)];
    let close = "buy(when=close == 130, max_positions=1, at=\"close\")";
    assert!(traded(close, LIMITS, &[Owned::new("A", &ends_at_limit)]).is_empty());
    assert_eq!(traded(close, LIMITS, &[Owned::new("A", &comes_off_the_high)])[0].entry_date, day(1));
    assert_eq!(traded("buy(when=close == 130, max_positions=1)", LIMITS, &[Owned::new("A", &ends_at_limit)])[0].entry_date, day(2));
    assert_eq!(traded(close, FREE, &[Owned::new("A", &ends_at_limit)])[0].entry_date, day(1));
}

#[test]
fn a_bar_that_ends_at_the_lower_limit_or_has_no_volume_passes_the_closing_sale_to_the_next_close() {
    let body = "buy(when=close == 101, max_positions=1, at=\"close\")\ntime_stop(1, at=\"close\")";
    let falls = [flat(100.0), flat(101.0), (90.0, 95.0, 71.0, 71.0), (72.0, 80.0, 70.0, 75.0), flat(75.0)];
    let limited = traded(body, LIMITS, &[Owned::new("A", &falls)]);
    assert_eq!(fills(&limited[0]), (day(1), 101.0, Some(day(3)), Some(75.0)));
    assert_eq!((limited[0].reason.clone(), limited[0].bars_held), (Some(ExitReason::TimeStop), 2));

    let mut still = Owned::new("A", &[flat(100.0), flat(101.0), flat(102.0), flat(103.0), flat(104.0)]);
    still.volume[2] = 0.0;
    assert_eq!(fills(&traded(body, FREE, &[still])[0]), (day(1), 101.0, Some(day(3)), Some(103.0)));
}

#[test]
fn a_closing_buy_keeps_the_volume_share_and_drops_a_signal_on_a_bar_without_volume() {
    let body = "buy(when=close == 101, max_positions=1, at=\"close\")";
    let rows = [flat(100.0), flat(101.0), flat(101.5), flat(102.0)];
    let share = traded(body, "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=5, price_limits=False)\n", &[Owned::new("A", &rows)]);
    assert_eq!((share[0].entry_date, share[0].quantity), (day(1), 50));
    let mut still = Owned::new("A", &rows);
    still.volume[1] = 0.0;
    assert!(traded(body, FREE, &[still]).is_empty());
}

#[test]
fn a_param_override_cannot_reach_a_sale_on_the_bar_bought_at_its_close() {
    let source = "buy(when=close > open, at=\"close\")\nn = param(2, 1, 5)\ntime_stop(n, at=\"close\")\n";
    let zero = [(ParamId(0), 0.0)];
    assert!(matches!(Strategy::with_params(script::compile(source).unwrap(), &zero), Err(StrategyError::Exec(script::exec::ExecError::ParamOutOfRange { .. }))));
    assert!(strategy(source).rules_with_params(&zero).is_err());
}

#[test]
fn the_five_timings_are_offered_only_where_a_holding_period_and_the_close_can_be_used() {
    let timings = |source: &str| strategy(source).rules().timings().map(|cells| cells.map(|(timing, rules)| (timing, rules.buy_at, rules.time_stop.map(|stop| (stop.bars, stop.at)))).collect::<Vec<_>>());
    let offered = timings("buy(when=close > open)\ntime_stop(7)\n").unwrap();
    let cell = |buy, bars, sell| (Timing { buy, bars, sell }, buy, Some((bars, sell)));
    assert_eq!(offered, [cell(FillAt::Open, 0, FillAt::Close), cell(FillAt::Open, 1, FillAt::Open), cell(FillAt::Open, 1, FillAt::Close), cell(FillAt::Close, 1, FillAt::Open), cell(FillAt::Close, 1, FillAt::Close)]);
    assert_eq!(timings("buy(when=close > open)\n"), None);
    assert_eq!(timings("buy(when=close > open)\ntime_stop(3)\nrebalance(every=\"weekly\", hold=close > 0)\n"), None);
    assert_eq!(timings("strategy(\"m\", period=\"5m\")\nbuy(when=close > open)\ntime_stop(3)\n"), None);
}

fn reached(source: &str, stocks: &[Owned]) -> (Vec<f64>, Report) {
    let strategy = strategy(source);
    let len = stocks.iter().flat_map(|s| s.stock().days.iter()).max().map_or(0, |d| *d as usize + 1);
    let views: Vec<Stock> = stocks.iter().map(Owned::stock).collect();
    let report = backtest::run(&strategy, &calendar(len), &views).unwrap();
    let markets: Vec<_> = views.iter().map(|view| Market { bars: *view, signals: strategy.signals(view).unwrap() }).collect();
    let highest = backtest::reach(strategy.rules(), &calendar(len), &markets, &report.simulation.trades, &|| false).unwrap();
    (highest, report)
}

#[test]
fn reach_looks_past_a_take_profit_to_the_rest_of_the_holding() {
    let rows = [flat(100.0), flat(101.0), (100.0, 112.0, 99.0, 105.0), (105.0, 130.0, 104.0, 106.0), (106.0, 110.0, 100.0, 100.0), flat(100.0)];
    for (portion, sold_at) in [("", vec![Some(110.0)]), (", portion=0.5", vec![Some(120.0), Some(110.0)])] {
        let source = format!("strategy(\"t\", capital=10000)\nbuy(when=close == 101, max_positions=1)\ntake_profit(10{portion})\ntake_profit(20)\ntime_stop(3)\n{FREE}");
        let (highest, report) = reached(&source, &[Owned::new("A", &rows)]);
        assert_eq!(highest, [130.0 / 100.0 - 1.0], "{portion:?}");
        assert_eq!(report.simulation.trades.iter().map(|t| t.exit_price).collect::<Vec<_>>(), sold_at);
    }
}

#[test]
fn reach_skips_a_position_that_is_still_open() {
    let (highest, report) = reached(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 101)\n{FREE}"), &[Owned::new("A", &[flat(100.0), flat(101.0), flat(102.0)])]);
    assert_eq!((report.simulation.trades.len(), highest), (1, vec![]));
}

#[test]
fn reach_counts_only_the_shares_that_were_really_added() {
    let rows = [flat(100.0), flat(101.0), (100.0, 101.0, 99.0, 100.0), (95.0, 95.0, 89.0, 90.0), flat(90.0), (100.0, 114.0, 99.0, 100.0), flat(100.0), flat(100.0), flat(100.0)];
    for (size, quantity, average) in [("size_equal()", 100, 100.0), ("0.4", 80, 95.0)] {
        let source = format!("strategy(\"t\", capital=10000)\nbuy(when=close == 101, max_positions=1, size={size})\nadd_position(when=close == 90, size=1.0)\ntime_stop(5)\n{FREE}");
        let (highest, report) = reached(&source, &[Owned::new("A", &rows)]);
        let trade = &report.simulation.trades[0];
        assert_eq!((trade.quantity, trade.max_favorable), (quantity, 114.0 / average - 1.0));
        assert_eq!(highest, [trade.max_favorable]);
    }
}

fn weekly(body: &str, rows: &[Row]) -> Vec<Trade> {
    let weeks: Vec<Date> = calendar(rows.len() * 7).into_iter().skip(4).step_by(7).collect();
    let strategy = strategy(&format!("strategy(\"t\", period=\"1W\", capital=100000)\n{body}\n{FREE_WITH_LIMITS}"));
    backtest::run(&strategy, &weeks, &[Owned::new("A", rows).stock()]).unwrap().simulation.trades
}

const FREE_WITH_LIMITS: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, tick=False)\n";

#[test]
fn a_week_that_moved_a_third_did_not_end_at_a_daily_limit() {
    let up = weekly("buy(when=close == 134, max_positions=1, at=\"close\")", &[flat(100.0), (100.0, 134.0, 100.0, 134.0), flat(135.0), flat(136.0)]);
    assert_eq!(up.iter().map(|t| t.entry_price).collect::<Vec<_>>(), [134.0]);
    let down = weekly("buy(when=close == 101, max_positions=1)\ntime_stop(1, at=\"close\")", &[flat(100.0), flat(101.0), flat(100.0), (100.0, 100.0, 67.0, 67.0), flat(50.0), flat(50.0)]);
    assert_eq!(down[0].exit_price, Some(67.0));
}

#[test]
fn the_latest_week_is_not_filled_at_its_close_before_the_next_week_begins() {
    assert_eq!(weekly("buy(when=close == 103, max_positions=1, at=\"close\")", &[flat(100.0), flat(100.0), flat(103.0)]), []);
    let held = [flat(100.0), flat(101.0), flat(90.0), flat(95.0)];
    let body = "buy(when=close == 101, max_positions=1, at=\"close\")\ntime_stop(1, at=\"close\")";
    assert_eq!(weekly(body, &held[..3])[0].exit_price, None);
    assert_eq!(weekly(body, &held)[0].exit_price, Some(90.0));
}

#[test]
fn a_param_value_between_its_ends_cannot_sell_at_the_close_it_bought() {
    let source = format!("n = param(4, 1, 5)\nbuy(when=close == 101, at=\"close\")\ntime_stop(abs(n - 3), at=\"close\")\n{FREE}");
    let made = Strategy::with_params(script::compile(&source).unwrap(), &[(ParamId(0), 3.0)]);
    assert_eq!(made.err().map(|e| e.to_string()).as_deref(), Some("`time_stop` 값 0을 쓸 수 없습니다."));
}

#[test]
fn without_a_take_profit_reach_equals_each_trades_highest_point() {
    let stocks = random_market(20, 250, 7);
    let body = "strategy(\"t\", capital=50000000)\nbuy(when=close > sma(close, 5), rank=roc(close, 10), max_positions=7{at})\nsell(when=close < sma(close, 10))\nstop_loss(7)\ntrailing_stop(12)\ntime_stop(8{at})\n";
    for at in ["", ", at=\"close\""] {
        let (highest, report) = reached(&body.replace("{at}", at), &stocks);
        let mut closed: Vec<&Trade> = report.simulation.trades.iter().filter(|t| t.is_closed()).collect();
        closed.sort_by(|a, b| (&a.code, a.entry_date).cmp(&(&b.code, b.entry_date)));
        assert!(closed.len() > 100, "{}", closed.len());
        assert_eq!(highest, closed.iter().map(|t| t.max_favorable).collect::<Vec<_>>(), "{at:?}");
    }
}

#[test]
fn reach_counts_every_closed_position_beyond_the_fifty_thousand_kept_for_charts() {
    let rows: Vec<Row> = (0..600).map(|d| (1000.0, if d < 10 { 1100.0 } else { 1020.0 }, 990.0, 1000.0)).collect();
    let stocks: Vec<Owned> = (0..200).map(|s| Owned::new(&format!("{s:03}"), &rows)).collect();
    let (highest, report) = reached(&format!("strategy(\"t\", capital=1000000000)\nbuy(when=close > 0, max_positions=200)\ntime_stop(1)\n{FREE}"), &stocks);
    assert_eq!(report.metrics.positions, 200 * 299);
    assert_eq!(highest.len(), 200 * 299);
    assert_eq!(highest.iter().filter(|&&v| v > 0.05).count(), 200 * 5, "가장 먼저 끝난 매매도 센다");
}
