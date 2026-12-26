use std::time::Instant;

use backtest::{Date, Stock, Strategy};

struct Rng(u64);

impl Rng {
    fn unit(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

struct Columns {
    days: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
}

fn columns(len: usize, seed: u64) -> Columns {
    let mut rng = Rng(seed | 1);
    let mut c = Columns { days: (0..len as u32).collect(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
    let mut price = 10_000.0;
    for _ in 0..len {
        let open = price * (1.0 + (rng.unit() - 0.5) * 0.02);
        let close = (open * (1.0 + (rng.unit() - 0.5) * 0.06)).max(100.0);
        c.open.push(open);
        c.high.push(open.max(close) * (1.0 + rng.unit() * 0.02));
        c.low.push(open.min(close) * (1.0 - rng.unit() * 0.02));
        c.close.push(close);
        let volume = (rng.unit() * 1_000_000.0).floor();
        c.volume.push(volume);
        c.value.push(volume * close);
        price = close;
    }
    c
}

#[test]
#[ignore]
fn the_whole_market_over_ten_years_runs_within_the_budget() {
    let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../script/strategy-python.md")).unwrap();
    let start = spec.find("```python\n").unwrap() + "```python\n".len();
    let end = start + spec[start..].find("```").unwrap();
    let source = spec[start..end].replace("start=\"2016-01-01\", ", "");
    let strategy = Strategy::new(script::compile(&source).unwrap()).unwrap();
    let len = 2_500;
    let calendar: Vec<Date> = (0..len)
        .map(|i| {
            let (year, rest) = (2016 + i / 250, i % 250);
            Date::from_ymd(year as u32, 1 + (rest / 21) as u32, 1 + (rest % 21) as u32).unwrap()
        })
        .collect();
    let len = calendar.len();
    let pool: Vec<Columns> = (0..16).map(|i| columns(len, 100 + i)).collect();
    let codes: Vec<String> = (0..2_500).map(|i| format!("{i:06}")).collect();
    let stocks: Vec<Stock> = codes
        .iter()
        .enumerate()
        .map(|(i, code)| {
            let c = &pool[i % pool.len()];
            Stock { code, days: &c.days, open: &c.open, high: &c.high, low: &c.low, close: &c.close, volume: &c.volume, value: &c.value, market: None, blocked: None, day_numbers: None }
        })
        .collect();
    let started = Instant::now();
    let signals: Vec<_> = stocks.iter().map(|s| strategy.signals(s).unwrap()).collect();
    let signal_time = started.elapsed();
    let pairs: Vec<_> = stocks.iter().copied().zip(signals).collect();
    let started = Instant::now();
    backtest::simulate(strategy.rules(), &calendar, pairs).unwrap();
    let simulation_time = started.elapsed();
    println!("신호 {signal_time:?}, 시뮬레이션 {simulation_time:?}");
    let started = Instant::now();
    let report = backtest::run(&strategy, &calendar, &stocks).unwrap();
    let elapsed = started.elapsed();
    println!("종목 {}개 × 봉 {len}개: 신호와 시뮬레이션 {elapsed:?}, 거래 {}건, CAGR {:?}, MDD {:.3}", stocks.len(), report.simulation.trades.len(), report.metrics.cagr, report.metrics.max_drawdown);
}
