use backtest::benchmark::benchmark;
use backtest::Date;

fn dates(days: &[(u32, u32, u32)]) -> Vec<Date> {
    days.iter().map(|&(y, m, d)| Date::from_ymd(y, m, d).unwrap()).collect()
}

fn a_year_in_five_steps() -> Vec<Date> {
    dates(&[(2024, 1, 2), (2024, 3, 15), (2024, 5, 27), (2024, 8, 8), (2024, 10, 20), (2025, 1, 1)])
}

fn hundred_day_steps() -> Vec<Date> {
    dates(&[(2024, 1, 2), (2024, 4, 11), (2024, 7, 20), (2024, 10, 28)])
}

fn close(a: Option<f64>, b: f64) -> bool {
    a.is_some_and(|a| (a - b).abs() < 1e-9)
}

fn following(index: &[f64], beta: f64, drift: f64) -> Vec<f64> {
    let mut equity = vec![1_000.0];
    for i in 1..index.len() {
        let b = index[i] / index[i - 1] - 1.0;
        equity.push(equity[i - 1] * (1.0 + beta * b + drift));
    }
    equity
}

#[test]
fn a_strategy_that_moves_twice_the_index_plus_a_drift_has_beta_two_and_that_drift_as_alpha() {
    let index = [100.0, 110.0, 99.0, 104.0, 101.0, 120.0];
    let equity = following(&index, 2.0, 0.001);
    let report = benchmark(&a_year_in_five_steps(), &equity, &index, 1_000.0, 252.0).unwrap();
    let m = &report.metrics;
    assert!(close(m.beta, 2.0));
    assert!(close(m.alpha, 0.001 * 252.0));
    assert!(close(m.correlation, 1.0));
    assert!((m.total_return - 0.2).abs() < 1e-12);
    assert!((m.excess_return - (equity[5] / 1_000.0 - 1.0 - 0.2)).abs() < 1e-12);
    assert!(close(m.cagr, 1.2f64.powf(365.25 / 365.0) - 1.0));
    let ups = [0.1, 104.0 / 99.0 - 1.0, 120.0 / 101.0 - 1.0];
    let up_index: f64 = ups.iter().sum();
    assert!(close(m.up_capture, ups.iter().map(|b| 2.0 * b + 0.001).sum::<f64>() / up_index));
    let active: Vec<f64> = (1..6).map(|i| (equity[i] / equity[i - 1] - 1.0) - (index[i] / index[i - 1] - 1.0)).collect();
    let mean = active.iter().sum::<f64>() / 5.0;
    let deviation = (active.iter().map(|a| (a - mean).powi(2)).sum::<f64>() / 4.0).sqrt();
    assert!(close(m.tracking_error, deviation * 252f64.sqrt()));
    assert!(close(m.information_ratio, mean / deviation * 252f64.sqrt()));
    assert_eq!(report.equity, vec![1_000.0, 1_100.0, 990.0, 1_040.0, 1_010.0, 1_200.0]);
}

#[test]
fn missing_index_days_carry_the_last_close_and_start_from_the_first_known_day() {
    let index = [f64::NAN, 200.0, f64::NAN, 220.0];
    let equity = [1_000.0, 1_000.0, 1_050.0, 1_100.0];
    let report = benchmark(&hundred_day_steps(), &equity, &index, 1_000.0, 252.0).unwrap();
    assert_eq!(report.equity, vec![1_000.0, 1_000.0, 1_000.0, 1_100.0]);
    assert_eq!(report.metrics.covered_from, 1);
    assert_eq!(report.metrics.beta, None);
    assert!(close(report.metrics.cagr, 1.1f64.powf(365.25 / 200.0) - 1.0), "CAGR은 지수 자료가 있는 구간으로 낸다");
    assert!(benchmark(&hundred_day_steps(), &equity, &[f64::NAN; 4], 1_000.0, 252.0).is_none());
}

fn index_of(source: &str) -> script::program::Benchmark {
    backtest::Strategy::new(script::compile(source).unwrap()).unwrap().rules().benchmark_index()
}

#[test]
fn the_benchmark_is_the_written_index_or_else_the_universe_market_with_kospi_for_both() {
    use script::program::Benchmark::{Kosdaq, Kospi};
    assert_eq!(index_of("buy(when=close > open)\n"), Kospi);
    assert_eq!(index_of("universe(markets=\"kosdaq\")\nbuy(when=close > open)\n"), Kosdaq);
    assert_eq!(index_of("universe(markets=\"kospi+kosdaq\")\nbuy(when=close > open)\n"), Kospi);
    assert_eq!(index_of("strategy(\"s\", benchmark=\"kospi\")\nuniverse(markets=\"kosdaq\")\nbuy(when=close > open)\n"), Kospi);
}

#[test]
fn a_strategy_that_tracks_the_index_plus_a_constant_drift_has_no_tracking_error_and_skips_broken_bars() {
    let index: Vec<f64> = (0..250).map(|i| 2_500.0 * (1.0 + 0.01 * ((i as f64) / 7.0).sin())).collect();
    let mut equity = following(&index, 1.0, 0.0001);
    let report = benchmark(&a_year_in_five_steps(), &equity, &index, 1_000.0, 252.0).unwrap();
    assert_eq!(report.metrics.tracking_error, Some(0.0), "{:?}", report.metrics.tracking_error);
    assert_eq!(report.metrics.information_ratio, None);
    assert!(close(report.metrics.beta, 1.0));
    equity[100] = f64::NAN;
    let broken = benchmark(&a_year_in_five_steps(), &equity, &index, 1_000.0, 252.0).unwrap();
    assert!(broken.metrics.beta.is_some_and(f64::is_finite), "{:?}", broken.metrics.beta);
    assert!(broken.metrics.correlation.is_some_and(f64::is_finite));
}

#[test]
fn an_empty_market_list_falls_back_to_kospi() {
    let mut rules = backtest::Strategy::new(script::compile("buy(when=close > open)\n").unwrap()).unwrap().rules().clone();
    rules.universe = Some(backtest::Universe { markets: Vec::new(), exclude: Vec::new() });
    assert_eq!(rules.benchmark_index(), script::program::Benchmark::Kospi);
}
