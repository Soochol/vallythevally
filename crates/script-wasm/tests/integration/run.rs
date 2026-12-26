use script_wasm::run::{Columns, run};

const BASE: f64 = 1_704_153_600.0;

fn columns<'a>(codes: &'a [String], offsets: &'a [u32], t: &'a [f64], close: &'a [f64]) -> Columns<'a> {
    Columns { codes, offsets, t, open: close, high: close, low: close, close, volume: close, vi_offsets: &[], vi: &[] }
}

#[test]
fn a_sixty_minute_strategy_runs_over_two_stocks_and_reports_bar_times() {
    let codes = vec!["000010".to_string(), "000020".to_string()];
    let hours: Vec<f64> = (0..6).map(|h| BASE + f64::from(h) * 3600.0).collect();
    let t: Vec<f64> = hours.iter().chain(&hours[1..]).copied().collect();
    let close = vec![100.0, 101.0, 102.0, 103.0, 104.0, 105.0, 50.0, 51.0, 52.0, 53.0, 54.0];
    let offsets = [0, 6, 11];
    let source = "strategy(\"분\", period=\"60m\", capital=1000000)\nbuy(when=close > shift(close, 1), max_positions=2)\nsell(when=close >= 104)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";
    let out = run(source, &[], &columns(&codes, &offsets, &t, &close));
    assert_eq!(out["kind"], "done", "{out}");
    let result = &out["result"];
    assert_eq!((result["period"].as_str(), result["stocks"].as_u64()), (Some("60m"), Some(2)));
    assert_eq!(result["firstDay"], "2024-01-02 09:00");
    assert_eq!(result["equity"].as_array().unwrap().len(), 6, "두 종목 봉 시각의 합집합");
    let entries: Vec<&str> = result["trades"].as_array().unwrap().iter().map(|t| t["entryDate"].as_str().unwrap()).collect();
    assert!(entries.contains(&"2024-01-02 11:00"), "{entries:?}");
}

#[test]
fn bad_code_and_bad_columns_answer_instead_of_panicking() {
    let codes = vec!["000010".to_string()];
    let t = [BASE, BASE + 60.0];
    let close = [1.0, 2.0];
    let invalid = run("import os", &[], &columns(&codes, &[0, 2], &t, &close));
    assert_eq!(invalid["kind"], "invalid");
    assert_eq!(invalid["diagnostics"][0]["category"], "blocked");
    let crooked = run("buy(when=close > 0)\n", &[], &columns(&codes, &[0, 3], &t, &close));
    assert_eq!(crooked["kind"], "failed");
    let backwards = run("buy(when=close > 0)\n", &[], &columns(&codes, &[0, 2], &[BASE + 60.0, BASE], &close));
    assert_eq!((backwards["kind"].as_str(), backwards["message"].as_str().map(|m| m.contains("오름차순"))), (Some("failed"), Some(true)));
}

#[test]
fn a_short_column_is_refused_with_the_particle_of_the_expected_length() {
    let codes = vec!["000010".to_string()];
    let refused = |len: u32| {
        let full = vec![1.0; len as usize];
        let offsets = [0, len];
        let columns = Columns { volume: &full[1..], ..columns(&codes, &offsets, &full, &full) };
        run("buy(when=close > 0)\n", &[], &columns)["message"].as_str().unwrap().to_string()
    };
    assert_eq!(refused(5), "봉 열 `volume`의 길이가 4인데 5여야 합니다.");
    assert_eq!(refused(10), "봉 열 `volume`의 길이가 9인데 10이어야 합니다.");
}

#[test]
fn a_bar_overlapping_a_vi_interval_takes_no_fill() {
    let codes = vec!["000010".to_string()];
    let t: Vec<f64> = (0..5).map(|m| BASE + 3600.0 + f64::from(m) * 60.0).collect();
    let close = [100.0, 101.0, 110.0, 111.0, 112.0];
    let source = "strategy(\"분\", period=\"1m\", capital=1000000)\nbuy(when=close == 101, max_positions=1)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";
    let entry = |vi_offsets: &[u32], vi: &[f64]| {
        let columns = Columns { codes: &codes, offsets: &[0, 5], t: &t, open: &close, high: &close, low: &close, close: &close, volume: &close, vi_offsets, vi };
        let out = run(source, &[], &columns);
        assert_eq!(out["kind"], "done", "{out}");
        out["result"]["trades"][0]["entryDate"].as_str().unwrap().to_string()
    };
    assert_eq!(entry(&[], &[]), "2024-01-02 10:02");
    assert_eq!(entry(&[0, 2], &[t[2] + 10.0, t[2] + 110.0]), "2024-01-02 10:04", "10:02:10~10:03:50 VI가 10:02·10:03 봉에 걸쳐 두 봉을 건너뛴다");
    let crooked = run(source, &[], &Columns { codes: &codes, offsets: &[0, 5], t: &t, open: &close, high: &close, low: &close, close: &close, volume: &close, vi_offsets: &[0, 3], vi: &[1.0, 2.0, 3.0] });
    assert_eq!(crooked["kind"], "failed");
}

#[test]
fn a_long_ghost_curve_is_thinned_on_the_same_bars_as_the_equity_curve() {
    let codes = vec!["000010".to_string()];
    let t: Vec<f64> = (0..4_500).map(|i| BASE + f64::from(i) * 60.0).collect();
    let close: Vec<f64> = (0..4_500).map(|i| 100.0 + f64::from(i % 37) - f64::from(i % 11)).collect();
    let offsets = [0, 4_500];
    let source = "strategy(\"분\", period=\"1m\", capital=1000000)\nbuy(when=close > shift(close, 1), max_positions=1)\nsell(when=close < shift(close, 1))\n";
    let out = run(source, &[], &columns(&codes, &offsets, &t, &close));
    assert_eq!(out["kind"], "done", "{out}");
    let dates = |key: &str| out["result"][key].as_array().unwrap().iter().map(|p| p["date"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let equity = dates("equity");
    assert!(equity.len() <= 2_000, "{}", equity.len());
    assert_eq!(dates("ghost"), equity);
}

#[test]
fn a_bar_with_a_zero_price_is_refused_instead_of_returning_null_returns() {
    let codes = vec!["000010".to_string()];
    let t: Vec<f64> = (0..6).map(|i| BASE + f64::from(i) * 60.0).collect();
    let close = vec![100.0, 101.0, 0.0, 103.0, 104.0, 105.0];
    let out = run("strategy(\"분\", period=\"1m\", capital=1000000)\nbuy(when=close > shift(close, 1))\nsell(when=close < shift(close, 1))\n", &[], &columns(&codes, &[0, 6], &t, &close));
    assert_eq!(out["kind"], "failed", "{out}");
}

#[test]
fn a_minute_strategy_starts_its_day_total_over_on_each_korean_date() {
    let codes = vec!["000010".to_string()];
    let day = 86_400.0;
    let t: Vec<f64> = [0.0, 60.0, 120.0, day, day + 60.0, day + 120.0].iter().map(|at| BASE + 3600.0 + at).collect();
    let close = [100.0; 6];
    let ones = [1.0; 6];
    let source = "strategy(\"분\", period=\"1m\", capital=1000000)\nbuy(when=cum_day(volume) == 2, max_positions=1)\nsell(when=cum_day(volume) == 3)\ncosts(commission=0, slippage=0, tax=0)\nfills(volume_share=100, price_limits=False)\n";
    let columns = Columns { codes: &codes, offsets: &[0, 6], t: &t, open: &close, high: &close, low: &close, close: &close, volume: &ones, vi_offsets: &[], vi: &[] };
    let out = run(source, &[], &columns);
    assert_eq!(out["kind"], "done", "{out}");
    let mut entries: Vec<&str> = out["result"]["trades"].as_array().unwrap().iter().map(|trade| trade["entryDate"].as_str().unwrap()).collect();
    entries.sort_unstable();
    assert_eq!(entries, ["2024-01-02 10:02", "2024-01-03 10:02"], "{out}");
}
