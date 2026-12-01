use script_wasm::run::{Columns, run};

const BASE: f64 = 1_704_153_600.0;

fn columns<'a>(codes: &'a [String], offsets: &'a [u32], t: &'a [f64], close: &'a [f64]) -> Columns<'a> {
    Columns { codes, offsets, t, open: close, high: close, low: close, close, volume: close }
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
