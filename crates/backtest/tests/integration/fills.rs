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

fn calendar_from(year: u32, len: usize) -> Vec<Date> {
    let start = Date::from_ymd(year, 1, 1).unwrap().ordinal();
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

fn run_in(year: u32, source: &str, stocks: &[Owned]) -> Report {
    let len = stocks.iter().flat_map(|s| s.days.iter()).max().map_or(0, |d| *d as usize + 1);
    let views: Vec<Stock> = stocks.iter().map(Owned::stock).collect();
    backtest::run(&strategy(source), &calendar_from(year, len), &views).unwrap()
}

fn run(source: &str, stocks: &[Owned]) -> Report {
    run_in(2024, source, stocks)
}

const NO_COSTS: &str = "costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100)\n";

fn flat(price: f64) -> (f64, f64, f64, f64) {
    (price, price, price, price)
}

#[test]
fn no_buy_on_a_bar_locked_at_the_upper_limit() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 100.0), flat(130.0), (131.0, 140.0, 125.0, 135.0)];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close > 0, max_positions=1)\n{NO_COSTS}"), &[Owned::new("A", &rows)]);
    let first = &report.simulation.trades[0];
    assert_eq!((first.entry_date, first.entry_price), (calendar_from(2024, 4)[1], 100.0), "1일 시가에 산다");
    let locked = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 101, max_positions=1)\n{NO_COSTS}"), &[Owned::new("A", &[flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(131.3), (131.0, 140.0, 125.0, 135.0)])]);
    assert!(locked.simulation.trades.is_empty(), "2일은 전 봉(101) 대비 +30%에 고가 = 저가라 상한가에 갇혀 사지 않는다: {:?}", locked.simulation.trades);
    let off = run("strategy(\"t\", capital=100000)\nbuy(when=close == 101, max_positions=1)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False, tick=False)\n", &[Owned::new("A", &[flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(131.3), (131.0, 140.0, 125.0, 135.0)])]);
    assert_eq!(off.simulation.trades[0].entry_price, 131.3, "price_limits=False면 그 봉에 산다");
}

#[test]
fn a_bar_locked_at_the_lower_limit_carries_the_sale_to_the_next_bar() {
    let rows = [flat(100.0), flat(100.0), (100.0, 100.0, 100.0, 100.0), flat(70.0), (72.0, 75.0, 69.0, 73.0)];
    let source = format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1)\nsell(when=close == 100 and shift(close, 1) == 100 and shift(close, 2) == 100)\n{NO_COSTS}");
    let report = run(&source, &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    let calendar = calendar_from(2024, 5);
    assert_eq!((trade.exit_date, trade.exit_price), (Some(calendar[4]), Some(72.0)), "3일은 하한가에 갇혀 팔지 않고 4일 시가에 판다");
    let stopped = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1)\nstop_loss(10)\n{NO_COSTS}"), &[Owned::new("A", &[flat(100.0), flat(100.0), flat(70.0), (72.0, 75.0, 69.0, 73.0)])]);
    let trade = &stopped.simulation.trades[0];
    assert_eq!((trade.exit_date, trade.exit_price, trade.reason.clone()), (Some(calendar[3]), Some(72.0), Some(ExitReason::StopLoss)), "하한가 갇힘 봉에 닿은 손절도 다음 봉 시가로 넘긴다");
}

#[test]
fn nothing_fills_on_a_bar_without_volume() {
    let mut stock = Owned::new("A", &[flat(100.0), flat(100.0), flat(101.0)]);
    stock.volume[1] = 0.0;
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100 and volume > 0, max_positions=1)\n{NO_COSTS}"), &[stock]);
    assert!(report.simulation.trades.is_empty(), "신호 다음 봉이 거래량 0이면 그날 진입 신호는 버린다");
}

#[test]
fn an_ex_rights_day_in_adjusted_prices_is_not_a_limit_move() {
    let rows = [flat(50.0), flat(50.0), flat(49.0), flat(49.5)];
    let report = run(&format!("strategy(\"t\", capital=100000)\nbuy(when=close == 50, max_positions=1)\nsell(when=close == 50 and shift(close, 1) == 50)\n{NO_COSTS}"), &[Owned::new("A", &rows)]);
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.exit_date, trade.exit_price), (Some(calendar_from(2024, 4)[2]), Some(49.0)), "원래 가격이 100 → 49로 반 토막 난 권리락 날도 수정주가로는 -2%라 갇힘이 아니어서 판다");
}

#[test]
fn the_price_limit_was_fifteen_percent_before_june_2015() {
    let rows = [flat(100.0), flat(100.0), flat(84.0), flat(85.0)];
    let source = format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1)\nsell(when=close == 100 and shift(close, 1) == 100)\n{NO_COSTS}");
    let before = run_in(2014, &source, &[Owned::new("A", &rows)]);
    assert_eq!(before.simulation.trades[0].exit_price, Some(85.0), "2014년의 -16%는 하한가(15%) 갇힘이라 다음 봉에 판다");
    let after = run_in(2024, &source, &[Owned::new("A", &rows)]);
    assert_eq!(after.simulation.trades[0].exit_price, Some(84.0), "2024년의 -16%는 가격제한폭(30%) 안이라 그 봉에 판다");
}

#[test]
fn buys_stay_within_the_volume_share_of_the_bar() {
    let rows = [flat(100.0), flat(100.0), flat(100.0)];
    let report = run("strategy(\"t\", capital=100000000)\nbuy(when=close == 100, max_positions=1)\ncosts(commission=0, slippage=0, tax=0)\n", &[Owned::new("A", &rows)]);
    assert_eq!(report.simulation.trades[0].quantity, 50, "기본 5%: 거래량 1,000 × 5% = 50주");
    let wider = run("strategy(\"t\", capital=100000000)\nbuy(when=close == 100, max_positions=1)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=20)\n", &[Owned::new("A", &rows)]);
    assert_eq!(wider.simulation.trades[0].quantity, 200);
}

#[test]
fn the_illusion_curve_ignores_costs_and_fill_constraints() {
    let rows = [flat(100.0), (100.0, 101.0, 99.0, 101.0), flat(131.3), flat(140.0)];
    let program = script::compile("strategy(\"t\", capital=100000)\nbuy(when=close == 101, max_positions=1)\ncosts(commission=0.5, slippage=1, tax=0.2)\n").unwrap();
    let strategy = Strategy::new(program).unwrap();
    let stock = Owned::new("A", &rows);
    let signals = strategy.signals(&stock.stock()).unwrap();
    let (report, ghost) = backtest::simulate_with_ghost(strategy.rules(), &calendar_from(2024, 4), vec![backtest::Market { bars: stock.stock(), signals }], &|| false).unwrap();
    assert!(report.simulation.trades.is_empty(), "제약을 켠 실행은 상한가 갇힘 봉에서 사지 않는다");
    assert_eq!(ghost.trades.len(), 1, "환상 곡선은 그 봉에 산다");
    assert_eq!(ghost.trades[0].entry_price, 131.3, "비용·슬리피지도 없다");
    assert!(ghost.equity.last().unwrap() > report.simulation.equity.last().unwrap());
}

#[test]
fn the_statutory_sale_tax_follows_the_sale_date() {
    let rate = |y, m, d| backtest::tax::statutory_sale_tax(Date::from_ymd(y, m, d).unwrap());
    assert_eq!([rate(2019, 5, 31), rate(2019, 6, 3), rate(2021, 1, 4), rate(2023, 1, 2), rate(2024, 1, 2), rate(2025, 1, 2), rate(2026, 1, 2)], [0.0030, 0.0025, 0.0023, 0.0020, 0.0018, 0.0015, 0.0020]);
    assert_eq!(rate(2022, 12, 31), 0.0023);
}

#[test]
fn a_sale_pays_the_statutory_tax_unless_costs_names_a_tax() {
    let rows = [flat(100.0), flat(100.0), flat(110.0), flat(110.0)];
    let source = |costs: &str| format!("strategy(\"t\", capital=100000)\nbuy(when=close == 100, max_positions=1)\nsell(when=close == 110)\nfills(volume_share=100, price_limits=False)\n{costs}");
    let received = |year, costs: &str| run_in(year, &source(costs), &[Owned::new("A", &rows)]).simulation.trades[0].received;
    let quantity = 1000.0;
    assert!((received(2024, "costs(commission=0, slippage=0)\n") - quantity * 110.0 * (1.0 - 0.0018)).abs() < 1e-6, "2024년 매도는 0.18%");
    assert!((received(2026, "costs(commission=0, slippage=0)\n") - quantity * 110.0 * (1.0 - 0.0020)).abs() < 1e-6, "2026년 매도는 0.20%");
    assert!((received(2024, "costs(commission=0, slippage=0, tax=0.5)\n") - quantity * 110.0 * (1.0 - 0.005)).abs() < 1e-6, "tax=를 쓰면 그 값으로 덮어쓴다");
    assert!((received(2024, "costs(commission=0, slippage=0, tax=0)\n") - quantity * 110.0).abs() < 1e-6);
}

#[test]
fn a_kst_bar_time_becomes_a_date_with_its_minute_and_shows_the_time() {
    let at = |text: &str| Date::from_unix_kst(text.parse::<i64>().unwrap()).unwrap();
    let nine = at("1704153600");
    assert_eq!((nine.to_string(), nine.minute_of_day()), ("2024-01-02 09:00".to_string(), 540));
    assert_eq!(nine.day_only().to_string(), "2024-01-02");
    assert_eq!(Date::from_unix_kst(1_704_121_200).unwrap().to_string(), "2024-01-02", "KST 자정은 시각을 붙이지 않는다");
    assert!(nine > nine.day_only() && nine.day_only() == Date::from_ymd(2024, 1, 2).unwrap());
}

#[test]
fn an_intraday_calendar_runs_through_the_end_day_and_trades_at_the_next_bars_open() {
    let base = 1_704_153_600i64;
    let times: Vec<Date> = [0, 3600, 7200, 86_400, 86_400 + 3600, 2 * 86_400].iter().map(|s| Date::from_unix_kst(base + s).unwrap()).collect();
    let rows = [flat(100.0), flat(101.0), flat(102.0), flat(103.0), flat(104.0), flat(105.0)];
    let program = script::compile("strategy(\"t\", period=\"60m\", end=\"2024-01-03\", capital=100000)\nbuy(when=close == 101, max_positions=1)\nsell(when=close == 103)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n").unwrap();
    let strategy = Strategy::new(program).unwrap();
    let stock = Owned::new("A", &rows);
    let report = backtest::run(&strategy, &times, &[stock.stock()]).unwrap();
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_date.to_string(), trade.entry_price), ("2024-01-02 11:00".to_string(), 102.0), "신호 다음 봉(11:00) 시가");
    assert_eq!((trade.exit_date.map(|d| d.to_string()), trade.exit_price), (Some("2024-01-03 10:00".to_string()), Some(104.0)));
    assert_eq!(report.simulation.dates.last().unwrap().to_string(), "2024-01-03 10:00", "end 날의 장중 봉까지 돌고 그다음 날은 뺀다");
}

fn minute_times(day: i64, minutes: &[i64]) -> Vec<Date> {
    minutes.iter().map(|m| Date::from_unix_kst(1_704_121_200 + day * 86_400 + m * 60).unwrap()).collect()
}

fn minute_run(times: &[Date], rows: &[(f64, f64, f64, f64)], blocked: Option<&[bool]>, body: &str) -> Report {
    let program = script::compile(&format!("strategy(\"t\", period=\"1m\", capital=100000)\n{body}costs(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n")).unwrap();
    let strategy = Strategy::new(program).unwrap();
    let stock = Owned::new("A", rows);
    let mut view = stock.stock();
    view.blocked = blocked;
    backtest::run(&strategy, times, &[view]).unwrap()
}

#[test]
fn minute_orders_wait_out_the_closing_auction_and_the_hours_outside_the_session() {
    let times = minute_times(0, &[9 * 60 - 10, 9 * 60, 15 * 60 + 19, 15 * 60 + 21, 15 * 60 + 30, 15 * 60 + 40]);
    let rows = [flat(90.0), flat(100.0), flat(101.0), flat(102.0), flat(103.0), flat(104.0)];
    let early = minute_run(&times, &rows, None, "buy(when=close == 90, max_positions=1)\n");
    assert_eq!((early.simulation.trades[0].entry_date.to_string(), early.simulation.trades[0].entry_price), ("2024-01-02 09:00".to_string(), 100.0), "장 전 08:50 봉의 신호는 09:00 봉 시가(시가 단일가)에 산다");
    let late = minute_run(&times, &rows, None, "buy(when=close == 101, max_positions=1)\n");
    assert_eq!((late.simulation.trades[0].entry_date.to_string(), late.simulation.trades[0].entry_price), ("2024-01-02 15:30".to_string(), 103.0), "15:19 신호는 마감 동시호가(15:21) 봉에서 체결하지 않고 15:30 종가 단일가에 산다");
    let exit = minute_run(&times, &rows, None, "buy(when=close == 100, max_positions=1)\nsell(when=close == 102)\n");
    let trade = &exit.simulation.trades[0];
    assert_eq!((trade.exit_date.map(|d| d.to_string()), trade.exit_price), (Some("2024-01-02 15:30".to_string()), Some(103.0)), "마감 동시호가 봉의 매도 신호는 15:30 종가 단일가에 판다");
}

#[test]
fn no_fill_happens_on_a_bar_inside_a_vi_single_price_auction() {
    let times = minute_times(0, &[600, 601, 602, 603, 604]);
    let rows = [flat(100.0), flat(101.0), (110.0, 112.0, 80.0, 111.0), (111.0, 112.0, 110.0, 111.0), flat(112.0)];
    let vi = [false, false, true, false, false];
    let report = minute_run(&times, &rows, Some(&vi), "buy(when=close == 101, max_positions=1)\n");
    let trade = &report.simulation.trades[0];
    assert_eq!((trade.entry_date.to_string(), trade.entry_price), ("2024-01-02 10:03".to_string(), 111.0), "VI 봉(10:02)에서 사지 않고 해제 뒤 첫 봉 시가에 산다");
    let stopped = minute_run(&times, &rows, Some(&vi), "buy(when=close == 100, max_positions=1)\nstop_loss(5)\n");
    let trade = &stopped.simulation.trades[0];
    assert_eq!((trade.entry_date.to_string(), trade.exit_date), ("2024-01-02 10:01".to_string(), None), "VI 봉의 저가 80에 손절가 95.95가 닿아도 그 봉에서는 팔지 않는다");
    let free = minute_run(&times, &rows, None, "buy(when=close == 100, max_positions=1)\nstop_loss(5)\n");
    assert_eq!(free.simulation.trades[0].exit_date.map(|d| d.to_string()), Some("2024-01-02 10:02".to_string()), "VI 구간을 모르면 그 봉 저가로 손절한다");
}

struct BoardStock<'a> {
    stock: Stock<'a>,
    board: backtest::Board,
}

impl backtest::PriceBars for BoardStock<'_> {
    fn code(&self) -> &str { self.stock.code }
    fn days(&self) -> &[u32] { self.stock.days }
    fn open(&self, i: usize) -> f64 { self.stock.open[i] }
    fn high(&self, i: usize) -> f64 { self.stock.high[i] }
    fn low(&self, i: usize) -> f64 { self.stock.low[i] }
    fn close(&self, i: usize) -> f64 { self.stock.close[i] }
    fn volume(&self, i: usize) -> f64 { self.stock.volume[i] }
    fn board(&self) -> backtest::Board { self.board }
}

#[test]
fn tick_fills_round_buys_up_sells_down_and_align_stops_and_targets() {
    let rows = [flat(10_000.0), flat(10_000.0), (10_000.0, 10_050.0, 9_950.0, 10_020.0), flat(10_000.0)];
    let with_tick = run(
        "strategy(\"t\", capital=1000000)\nbuy(when=close == 10000, max_positions=1)\nsell(when=close == 10020)\ncosts(commission=0, slippage=0.05, tax=0)\nfills(volume_share=100, price_limits=False, tick=True)\n",
        &[Owned::new("A", &rows)],
    );
    let t = &with_tick.simulation.trades[0];
    assert_eq!(t.entry_price, 10_010.0, "매수 10005 → 10원 호가 올림 10010");
    assert_eq!(t.exit_price, Some(9_990.0), "매도 9995 → 10원 호가 내림 9990");

    let without_tick = run(
        "strategy(\"t\", capital=1000000)\nbuy(when=close == 10000, max_positions=1)\nsell(when=close == 10020)\ncosts(commission=0, slippage=0.05, tax=0)\nfills(volume_share=100, price_limits=False, tick=False)\n",
        &[Owned::new("A", &rows)],
    );
    let raw = &without_tick.simulation.trades[0];
    assert_eq!(raw.entry_price, 10_000.0 * 1.0005);
    assert_eq!(raw.exit_price, Some(10_000.0 * 0.9995));

    let stop_rows = [flat(10_000.0), flat(10_000.0), (10_000.0, 10_000.0, 9_700.0, 9_800.0)];
    let stopped = run(
        "strategy(\"t\", capital=1000000)\nbuy(when=close == 10000, max_positions=1)\nstop_loss(2.55)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False, tick=True)\n",
        &[Owned::new("A", &stop_rows)],
    );
    assert_eq!(stopped.simulation.trades[0].exit_price, Some(9_740.0), "손절가 9745 → 10원 호가 내림 9740");

    let take_rows = [flat(10_000.0), flat(10_000.0), (10_000.0, 10_300.0, 10_000.0, 10_200.0)];
    let taken = run(
        "strategy(\"t\", capital=1000000)\nbuy(when=close == 10000, max_positions=1)\ntake_profit(2.55)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False, tick=True)\n",
        &[Owned::new("A", &take_rows)],
    );
    assert_eq!(taken.simulation.trades[0].exit_price, Some(10_250.0), "익절가 10255 → 10원 호가 내림 10250");

    let on = strategy("buy(when=close > 0)\nfills(tick=True)\n");
    let off = strategy("buy(when=close > 0)\nfills(tick=False)\n");
    assert_ne!(on.canonical(), off.canonical(), "정규 표현 캐시 키에 tick이 든다");
    assert!(!backtest::ghost_rules(on.rules()).fills.tick, "환상 곡선은 호가단위를 끈다");
}

#[test]
fn pre_2023_ticks_follow_each_board_from_price_bars() {
    let rows = [flat(150_000.0), flat(150_000.0), flat(150_000.0)];
    let stock = Owned::new("A", &rows);
    let strat = strategy("strategy(\"t\", capital=10000000)\nbuy(when=close == 150000, max_positions=1)\ncosts(commission=0, slippage=0.05, tax=0)\nfills(volume_share=100, price_limits=False, tick=True)\n");
    let signals = strat.signals(&stock.stock()).unwrap();
    let before = [Date::from_ymd(2023, 1, 20).unwrap(), Date::from_ymd(2023, 1, 24).unwrap(), Date::from_ymd(2023, 1, 25).unwrap()];
    let run_board = |board: backtest::Board| {
        let market = backtest::Market { bars: BoardStock { stock: stock.stock(), board }, signals: signals.clone() };
        backtest::simulate_markets(strat.rules(), &before, vec![market], &|| false).unwrap().simulation.trades[0].entry_price
    };
    assert_eq!(run_board(backtest::Board::Kospi), 150_500.0, "2023-01-24 코스피 150,075 → 500원 올림 150,500");
    assert_eq!(run_board(backtest::Board::Kosdaq), 150_100.0, "2023-01-24 코스닥 150,075 → 100원 올림 150,100");
    assert_eq!(run_board(backtest::Board::Etf), 150_075.0, "ETF 150,075 → 5원 배수 그대로");
}
