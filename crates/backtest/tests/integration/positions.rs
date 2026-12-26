use backtest::{Date, ExitReason, Report, Stock, Strategy};

struct Owned {
    code: String,
    days: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
}

impl Owned {
    fn new(code: &str, rows: &[(f64, f64, f64, f64)]) -> Owned {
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

    fn stock(&self) -> Stock<'_> {
        Stock { code: &self.code, days: &self.days, open: &self.open, high: &self.high, low: &self.low, close: &self.close, volume: &self.volume, value: &self.value, market: None, blocked: None, day_numbers: None }
    }
}

fn calendar(len: usize) -> Vec<Date> {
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

fn strategy(source: &str) -> Strategy {
    let program = script::compile(source).unwrap_or_else(|e| panic!("{}", e.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")));
    Strategy::new(program).unwrap()
}

fn run(source: &str, stocks: &[Owned]) -> Report {
    let len = stocks.iter().flat_map(|s| s.days.iter()).max().map_or(0, |d| *d as usize + 1);
    let views: Vec<Stock> = stocks.iter().map(Owned::stock).collect();
    backtest::run(&strategy(source), &calendar(len), &views).unwrap()
}

const FREE: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";

fn flat(price: f64) -> (f64, f64, f64, f64) {
    (price, price, price, price)
}


#[test]
fn an_added_position_has_the_weighted_average_price_and_the_summed_quantity() {
    let rows = [flat(100.0), flat(110.0), flat(120.0), flat(130.0), flat(120.0), flat(125.0), flat(126.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=0.5)\nadd_position(when=close == 120, size=0.5)\n{FREE}"), &[Owned::new("A", &rows)]);
    assert_eq!(report.simulation.trades.len(), 1);
    let trade = &report.simulation.trades[0];
    assert_eq!(trade.quantity, 45 + 22, "첫 진입 45주(5000 ÷ 110)와 그 절반 22주");
    assert_eq!(trade.entry_price, (45.0 * 110.0 + 22.0 * 130.0) / 67.0, "평균 단가는 수량 가중 평균");
    assert_eq!(trade.paid, 45.0 * 110.0 + 22.0 * 130.0);
    assert_eq!(report.simulation.cash.last().copied(), Some(10_000.0 - trade.paid), "max_adds=1이라 4일의 두 번째 신호로는 더 사지 않는다");
}

#[test]
fn an_added_position_moves_the_stop_to_the_new_average_price() {
    let rows = [flat(100.0), flat(100.0), flat(80.0), flat(79.0), (75.0, 76.0, 70.0, 75.0)];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1, size=0.1)\nadd_position(when=close == 100, size=1)\nstop_loss(25)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.quantity, trade.entry_price), (200, 90.0), "100에 100주, 다음 날 80에 100주 → 평균 90");
    assert!(!trade.is_closed(), "옛 평균 100의 25% 아래 75면 저가 70에 손절됐겠지만 새 평균 90의 67.5에는 닿지 않는다");
}

#[test]
fn a_partial_take_profit_leaves_the_rest_of_the_quantity_open() {
    let rows = [flat(100.0), flat(100.0), (101.0, 111.0, 100.0, 105.0), (106.0, 121.0, 105.0, 115.0)];
    let source = format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=1)\ntake_profit(10, portion=0.5)\ntake_profit(20)\n{FREE}");
    let half = run(&source, &[Owned::new("A", &rows[..3])]);
    let trades = &half.simulation.trades;
    assert_eq!(trades.len(), 2);
    assert_eq!((trades[0].quantity, trades[0].is_closed()), (50, false), "100주 가운데 절반을 팔고 50주가 남는다");
    assert_eq!((trades[1].quantity, trades[1].paid), (50, 5_000.0));
    assert!((trades[1].exit_price.unwrap() - 110.0).abs() < 1e-9 && (trades[1].received - 5_500.0).abs() < 1e-6, "{:?}", trades[1]);
    assert_eq!(trades[0].paid, 5_000.0, "남은 거래의 산 금액은 수량 비율로 줄어든다");
    let full = run(&source, &[Owned::new("A", &rows)]);
    let rest = &full.simulation.trades[0];
    assert_eq!((rest.quantity, rest.reason.clone()), (50, Some(ExitReason::TakeProfit)));
    assert!((rest.exit_price.unwrap() - 120.0).abs() < 1e-9);
    assert!((full.simulation.cash.last().unwrap() - 11_500.0).abs() < 1e-6);
}

#[test]
fn a_partial_take_profit_of_an_odd_quantity_rounds_down() {
    let rows = [flat(100.0), flat(100.0), (101.0, 111.0, 100.0, 105.0)];
    let report = run(&format!("strategy(\"t\", capital=9900)\nbuy(when=close == 100, max_positions=1, size=1)\ntake_profit(10, portion=0.5)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trades = &report.simulation.trades;
    assert_eq!((trades[0].quantity, trades[1].quantity), (50, 49), "99주의 절반은 49주를 팔고 50주가 남는다");
}

#[test]
fn risk_sizing_buys_equity_times_risk_over_the_risk_of_one_share() {
    let rows = [flat(100.0), flat(100.0), flat(101.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=size_risk(2, close * 0 + 4))\n{FREE}"), &[Owned::new("A", &rows)]);
    assert_eq!(report.simulation.trades[0].quantity, (10_000.0_f64 * 0.02 / 4.0).floor() as u64);
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=size_risk(1, close * 0.03))\n{FREE}"), &[Owned::new("A", &rows)]);
    assert_eq!(report.simulation.trades[0].quantity, 33, "10000 × 1% ÷ 3 = 33.3");
    let capped = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=size_risk(50, close * 0 + 1))\n{FREE}"), &[Owned::new("A", &rows)]);
    assert_eq!(capped.simulation.trades[0].quantity, 100, "수량은 남은 현금을 넘지 않는다");
}

#[test]
fn volatility_sizing_shrinks_a_volatile_stock() {
    let calm: Vec<(f64, f64, f64, f64)> = (0..40).map(|i| flat(100.0 + (i % 2) as f64 * 0.1)).collect();
    let wild: Vec<(f64, f64, f64, f64)> = (0..40).map(|i| flat(if i % 2 == 0 { 100.0 } else { 110.0 })).collect();
    let source = format!("strategy(\"t\", capital=100000)\nbuy(when=bars_since(close > 0) == 0 and close > 0 and count(close > 0, 30) == 30, max_positions=1, size=size_volatility(15))\n{FREE}");
    let calm_trade = run(&source, &[Owned::new("A", &calm)]).simulation.trades[0].quantity as f64 * 100.0;
    let wild_trade = run(&source, &[Owned::new("A", &wild)]).simulation.trades[0].paid;
    assert!(calm_trade > 90_000.0, "변동성이 목표보다 낮으면 비중 1: {calm_trade}");
    assert!(wild_trade < 20_000.0, "변동성이 크면 비중이 줄어든다: {wild_trade}");
}

#[test]
fn rebalancing_trades_only_on_the_first_day_of_each_period() {
    let calendar = calendar(70);
    let a: Vec<(f64, f64, f64, f64)> = (0..70).map(|d| flat(if d < 40 { 150.0 } else { 90.0 })).collect();
    let b: Vec<(f64, f64, f64, f64)> = (0..70).map(|_| flat(120.0)).collect();
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close > 100, rank=close, max_positions=1)\nrebalance(every=\"monthly\", hold=close > 100)\n{FREE}"), &[Owned::new("A", &a), Owned::new("B", &b)]);
    let trades = &report.simulation.trades;
    let firsts = [calendar[31], calendar[60]];
    assert_eq!((calendar[31].month(), calendar[31].day(), calendar[60].month(), calendar[60].day()), (2, 1, 3, 1));
    assert!(trades.iter().all(|t| firsts.contains(&t.entry_date)), "진입은 달의 첫날에만: {trades:?}");
    assert_eq!(trades[0].code, "A");
    assert_eq!((trades[0].exit_date, trades[0].reason.clone()), (Some(calendar[60]), Some(ExitReason::Rebalance)), "2월 10일에 hold가 거짓이 돼도 3월 1일에 판다");
    assert_eq!((trades[1].code.as_str(), trades[1].entry_date), ("B", calendar[60]));
}

#[test]
fn a_trade_records_its_best_and_worst_excursion_from_the_entry_price() {
    let rows = [flat(100.0), flat(100.0), (100.0, 112.0, 95.0, 104.0), (104.0, 108.0, 90.0, 92.0), (92.0, 93.0, 84.0, 85.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=1)\nstop_loss(15)\n{FREE}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert!(trade.is_closed(), "{trade:?}");
    assert!((trade.max_favorable - 0.12).abs() < 1e-9, "보유 중 최고가 112 → +12%: {trade:?}");
    assert!((trade.max_adverse - -0.15).abs() < 1e-9, "손절가 85까지 내려간 것이 최저 → −15%: {trade:?}");
    let open = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=1)\n{FREE}"), &[Owned::new("A", &rows[..4])]);
    let held = &open.simulation.trades[0];
    assert!(!held.is_closed());
    assert!((held.max_favorable - 0.12).abs() < 1e-9 && (held.max_adverse - -0.10).abs() < 1e-9, "{held:?}");
}

#[test]
fn trade_columns_list_closed_trades_with_rounded_returns_excursions_reason_codes_and_entry_regime() {
    let rows = [flat(100.0), flat(100.0), (100.0, 112.0, 95.0, 104.0), (104.0, 108.0, 90.0, 92.0), (92.0, 93.0, 84.0, 85.0), flat(100.0), flat(100.0)];
    let report = run(&format!("strategy(\"t\", capital=10000)\nbuy(when=close == 100, max_positions=1, size=1)\nstop_loss(15)\n{FREE}"), &[Owned::new("A", &rows)]);
    let regimes = vec![1i8; report.simulation.dates.len()];
    let columns = backtest::metrics::trade_columns(&report.simulation, &regimes);
    let closed = report.simulation.trades.iter().filter(|t| t.is_closed()).count();
    assert_eq!((columns.closed, columns.return_pct.len()), (closed, closed));
    assert_eq!(columns.return_pct[0], -15.0);
    assert_eq!((columns.mfe_pct[0], columns.mae_pct[0]), (12.0, -15.0));
    assert_eq!(columns.reason[0], ExitReason::StopLoss.code());
    let entry = report.simulation.trades[0].entry_date;
    assert_eq!((columns.entry_day[0], columns.regime[0]), (entry.year() * 10_000 + entry.month() * 100 + entry.day(), 1));
}

#[test]
fn excursions_follow_the_average_price_when_a_position_is_added_to() {
    let rising = [flat(100.0), flat(100.0), (110.0, 120.0, 100.0, 120.0), (130.0, 131.0, 129.0, 130.0), (131.0, 132.0, 128.0, 131.0)];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1, size=0.1)\nadd_position(when=close == 120, size=1)\n{FREE}"), &[Owned::new("A", &rising)]);
    let trade = &report.simulation.trades[0];
    assert!(trade.max_adverse > -0.05, "평균 단가 위에서만 움직인 추가 매수는 −20%처럼 보이지 않는다: {trade:?}");
    let falling = [flat(100.0), flat(100.0), (90.0, 92.0, 80.0, 80.0), (80.0, 94.0, 80.0, 94.0)];
    let averaged = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1, size=0.1)\nadd_position(when=close == 80, size=1)\n{FREE}"), &[Owned::new("A", &falling)]);
    let down = &averaged.simulation.trades[0];
    assert!((down.max_adverse - -0.20).abs() < 1e-9, "물타기 전 100에서 80까지 밀린 −20%는 그대로: {down:?}");
    assert!(down.max_favorable < 0.08, "물타기 뒤 평균 90에서 94는 +4.4%, 옛 진입가 기준 +11%가 아니다: {down:?}");
}

#[test]
fn trade_columns_keep_the_latest_exits_when_long_holds_close_after_later_entries() {
    let mut a = vec![flat(100.0), flat(100.0)];
    a.extend(std::iter::repeat_n(flat(101.0), 6));
    a.push(flat(50.0));
    let b = [flat(100.0), flat(100.0), flat(100.0), flat(100.0), flat(100.0), flat(100.0), flat(90.0), flat(90.0), flat(90.0)];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=2, size=0.4)\nsell(when=close < 95)\n{FREE}"), &[Owned::new("A", &a), Owned::new("B", &b)]);
    let columns = backtest::metrics::trade_columns(&report.simulation, &[]);
    let exits: Vec<backtest::Date> = report.simulation.trades.iter().filter_map(|t| t.exit_date).collect();
    let mut sorted = exits.clone();
    sorted.sort();
    assert_eq!(columns.closed, exits.len());
    let ordered: Vec<f64> = { let mut closed: Vec<&backtest::Trade> = report.simulation.trades.iter().filter(|t| t.is_closed()).collect(); closed.sort_by_key(|t| t.exit_date); closed.iter().map(|t| backtest::metrics::hundredths(t.return_pct())).collect() };
    assert_eq!(columns.return_pct, ordered, "열은 청산 순서다");
}
