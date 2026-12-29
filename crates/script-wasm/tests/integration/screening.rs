use script_wasm::indicator::{Columns, matches};
use script_wasm::service;
use serde_json::{Value, json};

const SOURCE: &str = "n = param(3, 2, 10)\navg = sma(close, n)\nabove = close > avg\nturnover = value\ntoday = cum_day(volume)\nmark(above, \"위\")\n";

const T: [f64; 5] = [0.0, 60.0, 86_400.0, 86_460.0, 86_520.0];
const CLOSE: [f64; 5] = [10.0, 12.0, 11.0, 15.0, 9.0];
const VOLUME: [f64; 5] = [2.0, 3.0, 4.0, 5.0, 6.0];
const TRADED: [f64; 5] = [20.0, 36.0, 44.0, 75.0, 54.0];

fn held(rule: Value, keys: &[&str], values: &[f64]) -> Result<Vec<bool>, String> {
    let keys: Vec<String> = keys.iter().map(ToString::to_string).collect();
    let columns = Columns { t: &T, open: &CLOSE, high: &CLOSE, low: &CLOSE, close: &CLOSE, volume: &VOLUME, value: &TRADED, materials: &[] };
    matches(SOURCE, &rule.to_string(), &keys, values, &columns)
}

fn above(name: &str, value: f64) -> Value {
    json!({"output": {"from": "variable", "name": name}, "test": {"kind": "compare", "op": "above", "against": {"kind": "value", "value": value}}})
}

#[test]
fn the_analysis_lists_what_can_be_picked_and_why_it_cannot_screen() {
    let analysis = service::analyze_indicator(SOURCE);
    let choices = analysis["indicator"]["choices"].as_array().unwrap();
    let listed: Vec<Value> = choices.iter().map(|c| json!([c["from"], c["name"], c["boolean"], c["line"]])).collect();
    assert_eq!(listed, [json!(["variable", "avg", false, 2]), json!(["variable", "above", true, 3]), json!(["variable", "turnover", false, 4]), json!(["variable", "today", false, 5]), json!(["mark", "위", true, 6])]);
    assert_eq!(choices[1]["calc"], choices[4]["calc"]);
    assert_eq!(analysis["indicator"]["unscreenable"], Value::Null);
    let foreign = service::analyze_indicator("x = kosdaq\n");
    assert!(foreign["indicator"]["unscreenable"].as_str().unwrap().contains("`kosdaq`"));
}

#[test]
fn a_rule_is_judged_bar_by_bar_with_the_condition_numbers() {
    let mark = json!({"output": {"from": "mark", "name": "위"}, "test": {"kind": "holds"}, "kind": "custom_indicator"});
    assert_eq!(held(mark.clone(), &[], &[]).unwrap(), [false, false, false, true, false]);
    assert_eq!(held(mark.clone(), &["n"], &[2.0]).unwrap(), [false, true, false, true, false]);
    assert_eq!(held(mark, &["n"], &[f64::NAN]).unwrap(), [false, false, false, true, false]);
    assert_eq!(held(above("turnover", 40.0), &[], &[]).unwrap(), [false, false, true, true, true]);
    assert_eq!(held(above("today", 4.0), &[], &[]).unwrap(), [false, true, false, true, true]);
    let crossing = json!({"output": {"from": "variable", "name": "avg"}, "test": {"kind": "compare", "op": "cross_down", "against": {"kind": "output", "output": {"from": "variable", "name": "today"}}}});
    assert_eq!(held(crossing, &[], &[]).unwrap(), [false, false, false, false, true]);
    assert_eq!(held(above("없음", 1.0), &[], &[]).unwrap_err(), "지표 코드에 `없음` 변수가 없습니다.");
    assert!(held(above("avg", 1.0), &["m"], &[2.0]).unwrap_err().contains("`m`"));
    assert_eq!(held(json!({"output": {"from": "other", "name": "avg"}}), &[], &[]).unwrap_err(), "조건을 읽지 못했습니다.");
}

#[test]
fn a_rule_over_the_retained_bars_says_where_to_shorten_it() {
    let rule = above("avg", 0.0).to_string();
    let found = |source: &str, keys: &[&str], values: &[f64], recent: u32| {
        let keys: Vec<String> = keys.iter().map(ToString::to_string).collect();
        service::indicator_verdict(source, &rule, &keys, values, recent, Some(780)).unwrap()
    };
    assert_eq!(found("avg = sma(close, 780)\n", &[], &[], 1), Value::Null);
    assert_eq!(found("avg = sma(close, 781)\n", &[], &[], 1), json!({"kind": "overlong", "at": {"kind": "code", "span": {"line": 1, "col": 18, "endLine": 1, "endCol": 21}}, "max": 780}));
    assert_eq!(found("n = param(3, 2, 2000)\navg = sma(close, n)\n", &["n"], &[900.0], 1), json!({"kind": "overlong", "at": {"kind": "param", "key": "n"}, "max": 780}));
    assert_eq!(found("avg = sma(close, 20)\n", &[], &[], 800), json!({"kind": "overlong", "at": {"kind": "recent"}, "max": 761}));
}

#[test]
fn a_refused_number_comes_back_as_a_verdict_on_every_period() {
    let rule = above("avg", 0.0).to_string();
    let source = "n = param(20, 2, 50)\navg = sma(close, n)\n";
    let found = |value: f64, retained: Option<u32>| service::indicator_verdict(source, &rule, &["n".to_string()], &[value], 1, retained).unwrap();
    let refused = json!({"kind": "refused", "key": "n", "message": "`sma`의 봉 수는 1 이상 5000 이하의 정수여야 합니다: 12.5"});
    assert_eq!(found(12.5, Some(780)), refused);
    assert_eq!(found(12.5, None), refused);
    assert_eq!(found(12.0, None), Value::Null);
}
