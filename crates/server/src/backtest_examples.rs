use std::time::Instant;

use domain::KstDate;

use super::tests::{market, open_days, write_micro};
use super::*;

const CORPUS: &str = include_str!("../../script/tests/fixtures/golden_corpus.txt");
const GOLDEN: &str = include_str!("../tests/fixtures/backtest_examples.txt");

pub(crate) fn examples() -> Vec<(&'static str, &'static str)> {
    CORPUS.split("@@@ ").filter_map(|section| section.strip_prefix("strategy ")?.split_once('\n')).collect()
}

fn digest(text: &str) -> String {
    format!("{:016x}", text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)))
}

fn sold(simulation: &backtest::Simulation) -> String {
    let trades: Vec<_> = simulation.trades.iter().map(|t| (&t.code, t.entry_date, t.entry_price, t.quantity, t.paid, t.exit_date, t.exit_price, t.received, &t.reason, t.bars_held, t.max_favorable, t.max_adverse)).collect();
    digest(&format!("{trades:?}"))
}

fn daily_report(edition: &Edition, strategy: &Strategy) -> String {
    let (result, run) = compute_with_cache(edition, strategy, &|| None).unwrap();
    let metrics = digest(&serde_json::to_string(&(&result.metrics, &result.monthly, &result.columns)).unwrap());
    let curve = digest(&format!("{:?}{:?}{}", run.simulation.equity, run.simulation.cash, serde_json::to_string(&(&result.equity, &result.ghost)).unwrap()));
    format!("trades={}:{} curve={curve} metrics={metrics}", result.trade_count, sold(&run.simulation))
}

fn minute_report(strategy: &Strategy) -> String {
    let count = 1_600;
    let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 20);
    let minutes = strategy.rules().period.minutes().unwrap() as u16;
    let calendar: Vec<backtest::Date> = days.iter().flat_map(|day| (0..390 / minutes).map(|k| date_of(*day).at_minute(540 + k * minutes).unwrap())).take(count).collect();
    let numbers: Vec<u32> = calendar.iter().map(|date| date.ordinal() as u32).collect();
    let cells: Vec<u32> = (0..calendar.len() as u32).collect();
    let owned: Vec<(String, [Vec<f64>; 6])> = (0..6u64)
        .map(|s| {
            let mut state = s.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
            let mut next = move |below: u64| {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                (state >> 33) % below
            };
            let mut close = 10_000.0 + next(40_000) as f64;
            let mut columns: [Vec<f64>; 6] = Default::default();
            for _ in 0..calendar.len() {
                let open = close;
                close = open * (0.99 + next(201) as f64 / 10_000.0);
                let volume = (1_000 + next(200_000)) as f64;
                for (column, value) in columns.iter_mut().zip([open, open.max(close) * 1.002, open.min(close) * 0.998, close, volume, close * volume]) {
                    column.push(value);
                }
            }
            (format!("{:06}", 400_000 + s), columns)
        })
        .collect();
    let stocks: Vec<backtest::Stock> = owned
        .iter()
        .map(|(code, [open, high, low, close, volume, value])| backtest::Stock { code, days: &cells, open, high, low, close, volume, value, market: None, blocked: None, day_numbers: Some(&numbers) })
        .collect();
    let report = backtest::run(strategy, &calendar, &stocks).unwrap();
    format!("trades={}:{} curve={} metrics={}", report.simulation.trades.len(), sold(&report.simulation), digest(&format!("{:?}", report.simulation.equity)), digest(&serde_json::to_string(&metrics_of(&report.metrics)).unwrap()))
}

#[test]
fn the_example_strategies_trade_what_they_did_before_buying_and_selling_at_the_close() {
    let days = open_days(KstDate::new(2022, 1, 3).unwrap(), 420);
    let (dir, store) = market(24, &days);
    let codes: Vec<String> = (0..24).map(|i| format!("{:06}", 300_000 + i)).collect();
    let rows: Vec<(KstDate, &str, i64, i64, i32)> = days
        .iter()
        .enumerate()
        .flat_map(|(d, &day)| codes.iter().enumerate().map(move |(s, code)| (day, code.as_str(), ((d * 7 + s * 3) % 11) as i64 * 100_000_000 - 400_000_000, ((d / 3 + s) % 7) as i64 * 200_000_000 - 500_000_000, i32::from((d + s * 5) % 17 == 0))))
        .collect();
    write_micro(&store, dir.path(), &rows);
    let index: Vec<(KstDate, u64)> = days.iter().enumerate().map(|(i, &day)| (day, 250_000 + (i as u64 * 37) % 9_000)).collect();
    store.write_index_days("001", &index).unwrap();
    let edition = Edition::load(&store).unwrap();
    let line = |(name, source): (&str, &str)| {
        let strategy = Strategy::new(script::compile(source).unwrap()).unwrap();
        let line = if strategy.rules().period.is_minute() { minute_report(&strategy) } else { daily_report(&edition, &strategy) };
        format!("{name} {line}\n")
    };
    let examples = examples();
    let report: String = std::thread::scope(|scope| {
        let parts: Vec<_> = examples.chunks(examples.len().div_ceil(4)).map(|part| scope.spawn(|| part.iter().map(|example| line(*example)).collect::<String>())).collect();
        parts.into_iter().map(|part| part.join().unwrap()).collect()
    });
    if std::env::var_os("WRITE_BACKTEST_EXAMPLES").is_some() {
        std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/backtest_examples.txt"), &report).unwrap();
        return;
    }
    assert_eq!(report, GOLDEN);
}

#[test]
#[ignore = "전 종목 2016년부터 예시 전략 실행 시간 계측: docs/development-builds.md의 성능 시험 명령으로 실행한다"]
fn the_example_strategies_over_the_whole_market_since_2016_are_timed() {
    let days = open_days(KstDate::new(2016, 1, 4).unwrap(), 2_600);
    let (_dir, store) = market(2_600, &days);
    let edition = Edition::load(&store).unwrap();
    let mut medians = Vec::new();
    for (name, source) in examples() {
        let strategy = Strategy::new(script::compile(source).unwrap()).unwrap();
        if strategy.rules().period.is_minute() {
            continue;
        }
        let mut times: Vec<f64> = (0..3)
            .map(|_| {
                let started = Instant::now();
                std::hint::black_box(compute(&edition, &strategy, &|| None).unwrap());
                started.elapsed().as_secs_f64() * 1e3
            })
            .collect();
        times.sort_by(f64::total_cmp);
        println!("{name}: 가운데 {:.0}ms (가장 짧음 {:.0}, 가장 김 {:.0})", times[1], times[0], times[2]);
        medians.push(times[1]);
    }
    medians.sort_by(f64::total_cmp);
    println!("전략 {}개, 가운데 값의 가운데 {:.0}ms, 합 {:.0}ms", medians.len(), medians[medians.len() / 2], medians.iter().sum::<f64>());
}
