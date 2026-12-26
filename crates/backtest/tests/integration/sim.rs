use backtest::{Date, ExitReason, Report, Stock, Strategy};

pub(crate) struct Owned {
    pub(crate) code: String,
    days: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    pub(crate) volume: Vec<f64>,
    value: Vec<f64>,
}

impl Owned {
    pub(crate) fn new(code: &str, rows: &[(f64, f64, f64, f64)]) -> Owned {
        Owned::from_days(code, (0..rows.len() as u32).collect(), rows)
    }

    fn from_days(code: &str, days: Vec<u32>, rows: &[(f64, f64, f64, f64)]) -> Owned {
        Owned {
            code: code.to_string(),
            days,
            open: rows.iter().map(|r| r.0).collect(),
            high: rows.iter().map(|r| r.1).collect(),
            low: rows.iter().map(|r| r.2).collect(),
            close: rows.iter().map(|r| r.3).collect(),
            volume: vec![1_000.0; rows.len()],
            value: rows.iter().map(|r| r.3 * 1_000.0).collect(),
        }
    }

    pub(crate) fn stock(&self) -> Stock<'_> {
        Stock { code: &self.code, days: &self.days, open: &self.open, high: &self.high, low: &self.low, close: &self.close, volume: &self.volume, value: &self.value, market: None, blocked: None, day_numbers: None }
    }
}

pub(crate) fn calendar(len: usize) -> Vec<Date> {
    let start = Date::from_ymd(2024, 1, 1).unwrap().ordinal();
    (0..len as i64).map(|i| civil(start + i)).collect()
}

fn civil(ordinal: i64) -> Date {
    let z = ordinal + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    Date::from_ymd(y as u32, m as u32, d as u32).unwrap()
}

pub(crate) fn strategy(source: &str) -> Strategy {
    let program = script::compile(source).unwrap_or_else(|e| panic!("{}", e.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")));
    Strategy::new(program).unwrap()
}

pub(crate) fn run(source: &str, stocks: &[Owned]) -> Report {
    let len = stocks.iter().flat_map(|s| s.days.iter()).max().map_or(0, |d| *d as usize + 1);
    let views: Vec<Stock> = stocks.iter().map(Owned::stock).collect();
    backtest::run(&strategy(source), &calendar(len), &views).unwrap()
}

const FREE: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";

pub(crate) fn flat(price: f64) -> (f64, f64, f64, f64) {
    (price, price, price, price)
}

#[test]
fn signals_fill_at_the_next_bar_open() {
    let rows = [flat(100.0), (100.0, 110.0, 99.0, 108.0), (103.0, 104.0, 102.0, 103.5), flat(105.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open, max_positions=1)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_date, trade.entry_price, trade.quantity), (calendar(4)[2], 103.0, 97));
    assert!(!trade.is_closed());
}

#[test]
fn stop_wins_when_stop_and_take_profit_touch_the_same_bar() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(100.0), (100.0, 106.0, 94.0, 100.0), flat(100.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\nstop_loss(5)\ntake_profit(5)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_price, trade.exit_price, trade.reason.clone()), (100.0, Some(95.0), Some(ExitReason::StopLoss)));
    assert_eq!(trade.exit_date, Some(calendar(5)[3]));
}

#[test]
fn an_open_beyond_the_stop_or_target_fills_at_the_open() {
    let gap_down = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(100.0), (90.0, 96.0, 88.0, 92.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\nstop_loss(5)\n{FREE}"), &[Owned::new("A", &gap_down)]);
    assert_eq!((report.simulation.trades[0].exit_price, report.simulation.trades[0].reason.clone()), (Some(90.0), Some(ExitReason::StopLoss)));
    let gap_up = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(100.0), (120.0, 125.0, 118.0, 121.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\ntake_profit(10)\n{FREE}"), &[Owned::new("A", &gap_up)]);
    assert_eq!((report.simulation.trades[0].exit_price, report.simulation.trades[0].reason.clone()), (Some(120.0), Some(ExitReason::TakeProfit)));
}

#[test]
fn the_entry_bar_itself_can_hit_the_stop() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), (100.0, 100.0, 90.0, 91.0), flat(91.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\nstop_loss(5)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_date, trade.exit_date, trade.exit_price, trade.bars_held), (calendar(4)[2], Some(calendar(4)[2]), Some(95.0), 1));
}

#[test]
fn trailing_time_and_signal_exits() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), (100.0, 120.0, 100.0, 118.0), (118.0, 119.0, 107.0, 110.0), flat(110.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\ntrailing_stop(10)\n{FREE}"), &[Owned::new("A", &rows)]);
    assert_eq!((report.simulation.trades[0].exit_price, report.simulation.trades[0].reason.clone()), (Some(108.0), Some(ExitReason::TrailingStop)));

    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(102.0), flat(103.0), flat(104.0), flat(105.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\ntime_stop(2)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_price, trade.exit_price, trade.reason.clone(), trade.bars_held), (102.0, Some(104.0), Some(ExitReason::TimeStop), 2));

    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(102.0), (103.0, 103.0, 95.0, 96.0), flat(97.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\nsell(when=close < open, label=\"음봉\")\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.exit_price, trade.reason.clone()), (Some(97.0), Some(ExitReason::Signal(Some("음봉".into())))));
}

#[test]
fn zero_volume_bars_do_not_fill_and_orders_wait() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(102.0), (103.0, 103.0, 95.0, 96.0), flat(97.0), flat(98.0)];
    let mut stock = Owned::new("A", &rows);
    stock.volume[2] = 0.0;
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\n{FREE}"), &[stock]);
    assert!(report.simulation.trades.is_empty(), "거래량 0 봉에서 진입하면 안 됩니다");

    let mut stock = Owned::new("A", &rows);
    stock.volume[4] = 0.0;
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open)\nsell(when=close < open)\n{FREE}"), &[stock]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.exit_date, trade.exit_price), (Some(calendar(6)[5]), Some(98.0)));
}

#[test]
fn costs_slippage_commission_and_tax_apply_on_each_side() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(100.0), (110.0, 111.0, 109.0, 110.0)];
    let report = run("strategy(\"t\", capital=100000)\nbuy(when=close > open, max_positions=1)\nsell(when=close > 0)\ncosts(commission=0.1, slippage=1, tax=0.2)\nfills(volume_share=100, price_limits=False, tick=False)\n", &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    let buy_price: f64 = 100.0 * 1.01;
    let quantity = (100_000.0 / (buy_price * 1.001)).floor();
    assert_eq!(trade.quantity as f64, quantity);
    assert!((trade.paid - quantity * buy_price * 1.001).abs() < 1e-6);
    let sell_price = 110.0 * 0.99;
    assert!((trade.received - quantity * sell_price * (1.0 - 0.001 - 0.002)).abs() < 1e-6);
    assert!((report.metrics.end_equity - (100_000.0 - trade.paid + trade.received)).abs() < 1e-6);
}

struct Rng(u64);

impl Rng {
    fn unit(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

pub(crate) fn random_market(stocks: usize, len: usize, seed: u64) -> Vec<Owned> {
    let mut rng = Rng(seed | 1);
    (0..stocks)
        .map(|s| {
            let start = (rng.unit() * len as f64 / 4.0) as u32;
            let days: Vec<u32> = (start..len as u32).filter(|_| rng.unit() > 0.05).collect();
            let mut price = 1_000.0 + rng.unit() * 50_000.0;
            let rows: Vec<_> = days
                .iter()
                .map(|_| {
                    let open = price * (1.0 + (rng.unit() - 0.5) * 0.04);
                    let close = (open * (1.0 + (rng.unit() - 0.5) * 0.1)).max(10.0);
                    let high = open.max(close) * (1.0 + rng.unit() * 0.03);
                    let low = open.min(close) * (1.0 - rng.unit() * 0.03);
                    price = close;
                    (open, high, low, close)
                })
                .collect();
            let mut owned = Owned::from_days(&format!("{:06}", 900_000 - s), days, &rows);
            for v in &mut owned.volume {
                if rng.unit() < 0.02 {
                    *v = 0.0;
                }
            }
            owned
        })
        .collect()
}

const BUSY: &str = "strategy(\"t\", capital=50000000)\nbuy(when=close > sma(close, 5), rank=roc(close, 10), max_positions=7)\nsell(when=close < sma(close, 10))\nstop_loss(7)\ntake_profit(15)\ntrailing_stop(12)\ntime_stop(30)\n";

#[test]
fn without_costs_cash_flows_add_up_to_the_final_equity() {
    let market = random_market(40, 400, 77);
    let report = run(&format!("{BUSY}{FREE}"), &market);
    let trades = &report.simulation.trades;
    assert!(trades.iter().filter(|t| t.is_closed()).count() > 100);
    let paid: f64 = trades.iter().map(|t| t.paid).sum();
    let received: f64 = trades.iter().map(|t| t.received).sum();
    let cash = *report.simulation.cash.last().unwrap();
    assert!((cash - (50_000_000.0 - paid + received)).abs() < 1e-4);
    let last_close = |code: &str| {
        let stock = market.iter().find(|s| s.code == code).unwrap();
        *stock.close.last().unwrap()
    };
    let open_value: f64 = trades.iter().filter(|t| !t.is_closed()).map(|t| t.quantity as f64 * last_close(&t.code)).sum();
    let realised: f64 = trades.iter().filter(|t| t.is_closed()).map(|t| t.profit()).sum();
    let unrealised: f64 = trades.iter().filter(|t| !t.is_closed()).map(|t| t.quantity as f64 * last_close(&t.code) - t.paid).sum();
    assert!((report.metrics.end_equity - (cash + open_value)).abs() < 1e-4);
    assert!((report.metrics.end_equity - (50_000_000.0 + realised + unrealised)).abs() < 1e-4);
    for trade in trades.iter().filter(|t| t.is_closed()) {
        assert!((trade.paid - trade.quantity as f64 * trade.entry_price).abs() < 1e-6);
        assert!((trade.received - trade.quantity as f64 * trade.exit_price.unwrap()).abs() < 1e-6);
    }
}

#[test]
fn holdings_never_exceed_max_positions() {
    let report = run(BUSY, &random_market(40, 400, 99));
    assert!(report.simulation.holdings.iter().all(|h| *h <= 7));
    assert!(report.simulation.holdings.contains(&7));
    assert!(report.simulation.cash.iter().all(|c| *c >= -1e-6));
}

#[test]
fn same_input_gives_same_output_regardless_of_stock_order() {
    let mut market = random_market(30, 300, 5);
    let first = run(BUSY, &market);
    assert_eq!(first, run(BUSY, &market));
    market.reverse();
    assert_eq!(first, run(BUSY, &market));
}

#[test]
fn candidates_are_ranked_and_ties_go_to_the_smaller_code() {
    let rising = |step: f64| -> Vec<(f64, f64, f64, f64)> { (0..6).map(|i| (100.0 + i as f64 * step, 100.0 + i as f64 * step + step, 100.0 + i as f64 * step, 100.0 + i as f64 * step + step)).collect() };
    let stocks = [Owned::new("C", &rising(1.0)), Owned::new("B", &rising(3.0)), Owned::new("A", &rising(1.0))];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close > open, rank=close - open, max_positions=2)\n{FREE}"), &stocks);
    let codes: Vec<&str> = report.simulation.trades.iter().map(|t| t.code.as_str()).collect();
    assert_eq!(codes, ["B", "A"]);
}

#[test]
fn start_and_end_limit_the_simulated_days_but_not_the_warmup() {
    let market = random_market(10, 200, 3);
    let report = run("strategy(\"t\", start=\"2024-03-01\", end=\"2024-05-31\")\nbuy(when=close > sma(close, 30))\n", &market);
    let dates = &report.simulation.dates;
    assert_eq!((dates.first().copied(), dates.last().copied()), (Date::parse("2024-03-01"), Date::parse("2024-05-31")));
    assert!(report.simulation.trades.iter().all(|t| t.entry_date > Date::parse("2024-03-01").unwrap()));
    assert!(!report.simulation.trades.is_empty());
}

#[test]
fn metrics_match_hand_calculation() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(100.0), flat(120.0), flat(90.0), flat(110.0), (108.0, 108.0, 108.0, 108.0)];
    let report = run(&format!("strategy(\"t\", capital=1000)\nbuy(when=close > open, max_positions=1)\nsell(when=close == 110)\n{FREE}"), &[Owned::new("A", &rows)]);
    let equity = &report.simulation.equity;
    assert_eq!(equity, &vec![1000.0, 1000.0, 1000.0, 1200.0, 900.0, 1100.0, 1080.0]);
    let m = &report.metrics;
    assert!((m.max_drawdown - 0.25).abs() < 1e-12);
    assert!((m.total_return - 0.08).abs() < 1e-12);
    let years = 6.0 / 365.25;
    assert!((m.cagr.unwrap() - (1.08f64.powf(1.0 / years) - 1.0)).abs() < 1e-9);
    let returns = [0.0, 0.0, 0.0, 0.2, -0.25, 2.0 / 9.0, 1080.0 / 1100.0 - 1.0];
    let mean = returns.iter().sum::<f64>() / 7.0;
    let sd = (returns.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / 6.0).sqrt();
    assert!((m.sharpe.unwrap() - mean / sd * 252f64.sqrt()).abs() < 1e-9);
    let downside = (returns.iter().map(|r: &f64| r.min(0.0).powi(2)).sum::<f64>() / 7.0).sqrt();
    assert!((m.sortino.unwrap() - mean / downside * 252f64.sqrt()).abs() < 1e-9);
    assert_eq!((m.trades, m.win_rate), (1, Some(1.0)));
    assert_eq!(report.drawdown[4], 0.25);
    assert_eq!(report.monthly.len(), 1);
    assert!((report.monthly[0].value - 0.08).abs() < 1e-12);
}

#[test]
fn win_rate_payoff_and_profit_factor() {
    let report = run(&format!("{BUSY}{FREE}"), &random_market(30, 300, 41));
    let profits: Vec<f64> = report.simulation.trades.iter().filter(|t| t.is_closed()).map(|t| t.profit()).collect();
    let wins: Vec<f64> = profits.iter().copied().filter(|p| *p > 0.0).collect();
    let losses: Vec<f64> = profits.iter().map(|p| -p).filter(|p| *p > 0.0).collect();
    assert!(!wins.is_empty() && !losses.is_empty());
    let m = &report.metrics;
    assert_eq!(m.trades, profits.len());
    assert_eq!(m.win_rate, Some(wins.len() as f64 / profits.len() as f64));
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    assert!((m.payoff_ratio.unwrap() - mean(&wins) / mean(&losses)).abs() < 1e-12);
    assert!((m.profit_factor.unwrap() - wins.iter().sum::<f64>() / losses.iter().sum::<f64>()).abs() < 1e-12);
}

#[test]
fn monthly_returns_chain_month_ends() {
    let rows: Vec<_> = (0..70).map(|i| flat(100.0 + i as f64)).collect();
    let mut rows = rows;
    rows[1] = (101.0, 102.0, 100.0, 102.0);
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close > open, max_positions=1, size=1)\n{FREE}"), &[Owned::new("A", &rows)]);
    let product: f64 = report.monthly.iter().map(|m| 1.0 + m.value).product();
    assert!((product - (1.0 + report.metrics.total_return)).abs() < 1e-12);
    assert_eq!(report.monthly.iter().map(|m| (m.year, m.month)).collect::<Vec<_>>(), [(2024, 1), (2024, 2), (2024, 3)]);
}

#[test]
fn one_condition_used_for_entry_and_exit_reaches_both() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(102.0), (103.0, 104.0, 102.0, 104.0), flat(105.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nup = close > open\nbuy(when=up)\nsell(when=up, label=\"양봉\")\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_price, trade.exit_price, trade.reason.clone()), (102.0, Some(105.0), Some(ExitReason::Signal(Some("양봉".into())))));
}
