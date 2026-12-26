use crate::support;

use script::Category;
use script::exec::{Column, Evaluation};
use script::plan::Plan;
use script::program::{Action, Period};
use support::bars::{Synthetic, plotted};
use support::has;

const WEEK: usize = 5;
const OUTSIDE: &str = "바깥에서 만든 계열 변수는 쓸 수 없으니";
const CALLS_WITHOUT_SERIES: [&str; 33] = [
    "atr(3)", "supertrend(3)", "psar()", "true_range()", "stoch_k(3, 2, 2)", "stoch_d(3, 2, 2)", "ichimoku_conversion(3)", "ichimoku_base(3)", "ichimoku_span_a(2, 3)", "ichimoku_span_b(4)",
    "obv()", "mfi(3)", "vwap_n(3)", "cci(3)", "williams_r(3)", "adx(3)", "di_plus(3)", "di_minus(3)", "keltner_upper(3)", "keltner_mid(3)", "keltner_lower(3)",
    "donchian_upper(3)", "donchian_mid(3)", "donchian_lower(3)", "body()", "upper_wick()", "lower_wick()", "poc(3)", "va_high(3)", "va_low(3)", "cum(1)", "cum_day(1)", "sum(1, 3)",
];
const CONDITIONS_WITHOUT_SERIES: [&str; 3] = ["gap_up()", "gap_down()", "supertrend_up(3)"];

fn weekly(days: &Synthetic) -> Synthetic {
    let mut week = days.clone();
    for field in [&mut week.t, &mut Vec::new()] {
        field.clear();
    }
    week.open.clear();
    week.high.clear();
    week.low.clear();
    week.close.clear();
    week.volume.clear();
    week.value.clear();
    for (w, chunk) in (0..days.close.len()).collect::<Vec<_>>().chunks(WEEK).enumerate() {
        let (first, last) = (chunk[0], *chunk.last().unwrap());
        week.t.push(w as i64);
        week.open.push(days.open[first]);
        week.high.push(chunk.iter().map(|&i| days.high[i]).fold(f64::MIN, f64::max));
        week.low.push(chunk.iter().map(|&i| days.low[i]).fold(f64::MAX, f64::min));
        week.close.push(days.close[last]);
        week.volume.push(chunk.iter().map(|&i| days.volume[i]).sum());
        week.value.push(chunk.iter().map(|&i| days.value[i]).sum());
    }
    week
}

fn visible(days: usize) -> Vec<Option<u32>> {
    (0..days).map(|t| (t / WEEK).checked_sub(1).map(|w| w as u32)).collect()
}

fn run(source: &str, days: &Synthetic, week: &Synthetic) -> Column {
    let (program, id) = plotted(source);
    let plan = Plan::new(&program);
    let seen = visible(days.close.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, days.bars());
    evaluation.add_frame(Period::Week, week.bars(), &seen).unwrap();
    evaluation.run().unwrap();
    evaluation.column(id).cloned().unwrap()
}

fn values(column: Column) -> Vec<f64> {
    match column {
        Column::Series(v) => v,
        other => panic!("{other:?}"),
    }
}

#[test]
fn tf_brings_down_only_finished_higher_bars_from_the_first_bar_after_they_end() {
    let days = Synthetic::new(40, 7);
    let week = weekly(&days);
    let got = values(run("plot(tf(\"1W\", close), \"주 종가\")\nbuy(when=close > open)\n", &days, &week));
    for (t, value) in got.iter().enumerate() {
        let expected = if t < WEEK { f64::NAN } else { week.close[t / WEEK - 1] };
        assert!((value.is_nan() && expected.is_nan()) || *value == expected, "{t}: {value} != {expected}");
    }
    assert!(got[WEEK - 1].is_nan(), "첫 주의 마지막 날에도 그 주는 아직 내려오지 않는다");
    assert_eq!(got[WEEK], week.close[0], "그 주가 끝난 뒤 첫 날부터 보인다");
}

#[test]
fn tf_never_sees_the_higher_bar_still_in_progress() {
    let days = Synthetic::new(40, 11);
    let week = weekly(&days);
    let source = "plot(tf(\"1W\", sma(close, 3) - sma(close, 2)), \"주\")\nbuy(when=close > open)\n";
    let before = values(run(source, &days, &week));
    let mut changed = week.clone();
    let current = 5;
    changed.close[current] *= 3.0;
    changed.high[current] *= 3.0;
    let after = values(run(source, &days, &changed));
    for t in current * WEEK..(current + 1) * WEEK {
        assert_eq!(before[t].to_bits(), after[t].to_bits(), "진행 중인 {current}주 안의 {t}일은 그 주를 보지 않는다");
    }
    assert_ne!(before[(current + 1) * WEEK].to_bits(), after[(current + 1) * WEEK].to_bits(), "그 주가 끝난 다음 날부터는 바뀐 값을 본다");
}

#[test]
fn bar_reading_functions_inside_tf_use_the_higher_bars() {
    let days = Synthetic::new(60, 5);
    let week = weekly(&days);
    let got = values(run("plot(tf(\"1W\", atr(3)), \"주 atr\")\nbuy(when=close > open)\n", &days, &week));
    let (program, id) = plotted("plot(atr(3), \"atr\")\nbuy(when=close > open)\n");
    let plan = Plan::new(&program);
    let mut on_weeks = Evaluation::new(&program.graph, &program.params, &plan, week.bars());
    on_weeks.run().unwrap();
    let weekly_atr = values(on_weeks.column(id).cloned().unwrap());
    for t in WEEK..days.close.len() {
        let expected = weekly_atr[t / WEEK - 1];
        assert!((got[t].is_nan() && expected.is_nan()) || got[t] == expected, "{t}");
    }
}

#[test]
fn tf_conditions_come_down_too_and_missing_frames_are_an_error() {
    let days = Synthetic::new(30, 2);
    let week = weekly(&days);
    match run("x = tf(\"1W\", close > open)\nplot(close, \"c\")\nbuy(when=x)\n", &days, &week) {
        Column::Series(_) => {}
        other => panic!("{other:?}"),
    }
    let program = support::compiled("buy(when=tf(\"1W\", close > open))\n");
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    let plan = Plan::new(&program);
    let seen = visible(days.close.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, days.bars());
    assert_eq!(evaluation.run().unwrap_err().to_string(), "상위 봉 주기 1W의 봉이 주어지지 않았습니다.");
    evaluation.add_frame(Period::Week, week.bars(), &seen).unwrap();
    evaluation.run().unwrap();
    let Some(Column::Condition(c)) = evaluation.column(*when) else { panic!() };
    assert!(!c[..WEEK].iter().any(|v| *v), "첫 주에는 내려온 주봉이 없어 거짓");
    assert_eq!(c[WEEK], week.close[0] > week.open[0]);
}

#[test]
fn mixing_periods_or_using_outer_series_inside_tf_is_refused() {
    has("fast = sma(close, 5)\nbuy(when=tf(\"1W\", close - fast) > 0)\n", Category::Invalid, OUTSIDE);
    support::compiled("x = close > tf(\"1W\", close)\nbuy(when=x)\n");
    has("fast = sma(close, 5)\nbuy(when=tf(\"1W\", fast) > 0)\n", Category::Invalid, "`tf` 안의 식은 그 주기의 봉으로 계산합니다");
    has("buy(when=tf(\"1W\", close > open + close.shift(1) * 0) and tf(\"1M\", close > tf(\"1W\", close)))\n", Category::Invalid, "`tf` 안에 `tf`를 다시 쓸 수 없습니다");
    has("strategy(\"주\", period=\"1W\")\nbuy(when=tf(\"1W\", close) > 0)\n", Category::Invalid, "`tf`의 봉 주기 \"1W\"는 전략 봉 주기 \"1W\"보다 길어야 합니다.");
    has("buy(when=tf(\"2W\", close) > 0)\n", Category::Invalid, "`tf`의 봉 주기는 \"1W\"·\"1M\"·\"1Q\"·\"1Y\" 가운데 하나입니다");
    has("tf = 3\nbuy(when=close > tf)\n", Category::Invalid, "내장 이름이라 새 값을 줄 수 없습니다");
    let program = support::compiled("def wide(n):\n    return highest(high, n)\nbuy(when=close > tf(\"1W\", wide(4)) and close > wide(4))\n");
    assert_eq!(program.graph.periods(), [Period::Week]);
}

#[test]
fn a_bar_reading_call_kept_in_a_variable_outside_tf_is_refused_inside_it() {
    for call in CALLS_WITHOUT_SERIES {
        for inner in ["close - x", "x", "x * 2", "sma(x, 2)"] {
            has(&format!("x = {call}\nplot(tf(\"1W\", {inner}), \"p\")\nbuy(when=close > open)\n"), Category::Invalid, OUTSIDE);
        }
        has(&format!("x = {call}\ndef gap():\n    return close - x\nplot(tf(\"1W\", gap()), \"p\")\nbuy(when=close > open)\n"), Category::Invalid, OUTSIDE);
    }
    for call in CONDITIONS_WITHOUT_SERIES {
        for inner in ["x", "x and close > open", "count(x, 3)"] {
            has(&format!("x = {call}\nplot(tf(\"1W\", {inner}), \"p\")\nbuy(when=close > open)\n"), Category::Invalid, OUTSIDE);
        }
    }
}

#[test]
fn every_function_that_needs_no_series_argument_is_in_the_refusal_list() {
    let name_of = |call: &'static str| call.split('(').next().unwrap();
    let listed: Vec<&str> = CALLS_WITHOUT_SERIES.into_iter().chain(CONDITIONS_WITHOUT_SERIES).map(name_of).collect();
    let mut found = 0;
    for name in script::builtins::Builtin::all().map(|b| b.name()) {
        let signature = script::catalog::find(name).unwrap().signature;
        let params = signature.trim_start_matches(name).trim_matches(['(', ')']);
        if params.is_empty() || params.split(", ").all(|param| param.contains('=')) {
            assert!(listed.contains(&name), "{name}");
            found += 1;
        }
    }
    assert_eq!(found, 33);
}

#[test]
fn a_call_written_inside_tf_or_in_a_def_is_computed_on_the_higher_bars() {
    let days = Synthetic::new(60, 5);
    let week = weekly(&days);
    for call in CALLS_WITHOUT_SERIES {
        let (program, id) = plotted(&format!("plot({call}, \"p\")\nbuy(when=close > open)\n"));
        let plan = Plan::new(&program);
        let mut on_weeks = Evaluation::new(&program.graph, &program.params, &plan, week.bars());
        on_weeks.run().unwrap();
        let weekly_values = values(on_weeks.column(id).cloned().unwrap());
        let inside = values(run(&format!("plot(tf(\"1W\", {call}), \"p\")\nbuy(when=close > open)\n"), &days, &week));
        let through_def = values(run(&format!("def made():\n    return {call}\nplot(tf(\"1W\", made()), \"p\")\nbuy(when=close > open)\n"), &days, &week));
        for t in 0..days.close.len() {
            let expected = if t < WEEK { f64::NAN } else { weekly_values[t / WEEK - 1] };
            assert_eq!(inside[t].to_bits(), expected.to_bits(), "{call} {t}");
            assert_eq!(through_def[t].to_bits(), expected.to_bits(), "def {call} {t}");
        }
    }
}
