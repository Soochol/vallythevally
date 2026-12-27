use script::exec::{Column, Evaluation};
use script::plan::Plan;
use script::stream::{Bar, IndicatorRun, Materials};

use crate::support::bars::{Synthetic, drawn};

const BARS: usize = 300;
const HUGE: &str = "(close * 0 + 1e308)";
const SWINGING: &str = "((close * 0 + 1e308) * (1 if close > open else -1))";

fn batch(expression: &str) -> Vec<f64> {
    let indicator = drawn(&format!("plot({expression}, \"y\")\n"));
    let synthetic = Synthetic::new(BARS, 3);
    let days = synthetic.korean_days();
    let plan = Plan::rooted(&indicator.graph, indicator.outputs());
    let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, synthetic.bars().with_days(&days).unwrap());
    evaluation.run().unwrap();
    match evaluation.column(indicator.outputs()[0]) {
        Some(Column::Series(values)) => values.clone(),
        Some(Column::Number(value)) => vec![*value; BARS],
        other => panic!("숫자가 아닙니다: {other:?}"),
    }
}

fn bars() -> Vec<Bar> {
    let held = Synthetic::new(BARS, 3);
    (0..BARS).map(|i| Bar { t: held.t[i] as f64, open: held.open[i], high: held.high[i], low: held.low[i], close: held.close[i], volume: held.volume[i], value: held.value[i], materials: Materials::default() }).collect()
}

fn every_path(expression: &str) -> [(&'static str, Vec<f64>); 4] {
    let source = format!("plot({expression}, \"y\")\n");
    let bars = bars();
    let whole = IndicatorRun::new(drawn(&source), &[], bars.iter().copied()).unwrap();
    let mut pushed = IndicatorRun::new(drawn(&source), &[], std::iter::empty()).unwrap();
    let mut previewed = Vec::new();
    for bar in &bars {
        previewed.push(pushed.preview(*bar).unwrap()[0]);
        pushed.push_confirmed(*bar).unwrap();
    }
    [("일괄 계산", batch(expression)), ("한 번에", whole.line(0).unwrap().to_vec()), ("봉 쌓기", pushed.line(0).unwrap().to_vec()), ("미리보기", previewed)]
}

fn assert_missing_everywhere(expression: &str) {
    for (path, values) in every_path(expression) {
        assert!(values.iter().all(|v| v.is_nan()), "`{expression}` {path}: {values:?}");
    }
}

#[test]
fn a_power_with_a_missing_operand_is_missing() {
    assert_missing_everywhere("(log(close * 0)) ** (close * 0)");
    assert_missing_everywhere("(close * 0 + 1) ** log(close * 0)");
    assert_missing_everywhere("log(0) ** 0");
    assert_missing_everywhere("1 ** log(0)");
}

#[test]
fn a_rounding_that_overflows_is_missing() {
    assert_missing_everywhere("round(close * 0 + 1e300, 10)");
    assert_missing_everywhere("round(1e300, 10)");
}

#[test]
fn a_function_whose_result_overflows_is_missing() {
    for name in ["sum", "sma", "ema", "wma", "stdev", "bb_upper", "bb_mid", "bb_lower"] {
        let arguments = if matches!(name, "bb_upper" | "bb_lower") { "3, 2" } else { "3" };
        assert_missing_everywhere(&format!("{name}({HUGE}, {arguments})"));
    }
    assert_missing_everywhere(&format!("stdev({SWINGING}, 3)"));
}

#[test]
fn a_function_result_is_never_infinite() {
    let single = ["cum", "cum_day", "macd", "macd_signal", "macd_hist"].map(|name| format!("{name}({HUGE})"));
    let windowed = ["momentum", "change", "pct_change", "roc", "sum", "sma", "wma", "stdev", "zscore", "rsi"].map(|name| format!("{name}({SWINGING}, 3)"));
    let other = [format!("cum({SWINGING})"), format!("correlation({SWINGING}, close, 3)"), format!("beta({SWINGING}, close, 3)"), format!("since(close > open, {HUGE})")];
    for expression in single.into_iter().chain(windowed).chain(other) {
        for (path, values) in every_path(&expression) {
            assert!(values.iter().all(|v| !v.is_infinite()), "`{expression}` {path}: {values:?}");
        }
    }
}

#[test]
fn a_spread_that_lost_its_window_is_missing_rather_than_zero() {
    for name in ["stdev", "zscore"] {
        for spike in ["1e308", "-1e308", "1e200"] {
            for window in [3, 100] {
                let expression = format!("{name}({spike} if cum(close * 0 + 1) == 5 else close, {window})");
                for (path, values) in every_path(&expression) {
                    assert!(values.iter().all(|v| *v != 0.0), "`{expression}` {path}: {values:?}");
                }
            }
        }
    }
}

#[test]
fn a_ratio_whose_divisor_overflows_is_missing_rather_than_zero() {
    for window in [3, 100] {
        assert_missing_everywhere(&format!("correlation(close * 1e160, close, {window})"));
        assert_missing_everywhere(&format!("correlation(close * 1e100, close * 1e100, {window})"));
        assert_missing_everywhere(&format!("beta(close, close * (1e160 if cum(close * 0 + 1) % 2 == 0 else 1), {window})"));
    }
}
