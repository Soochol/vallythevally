use std::collections::{BTreeMap, BTreeSet};

use script::Indicator;
use script::builtins::Builtin;
use script::exec::{Bars, Column, Evaluation};
use script::plan::Plan;
use script::screening::{Choice, Comparison, Judge, JudgeError, Operand, Output, OutputKind, Overlong, OverlongAt, Rule, Test};
use script::stream::{Bar, IndicatorTrace, Materials};

use crate::support::bars::{Synthetic, chart_bar, drawn, every_function};

fn variable(name: &str) -> Output {
    Output { from: OutputKind::Variable, name: name.to_string() }
}

fn holds(name: &str) -> Rule {
    Rule { output: variable(name), test: Test::Holds }
}

fn compare(name: &str, op: Comparison, against: f64) -> Rule {
    Rule { output: variable(name), test: Test::Compare { op, against: Operand::Value(against) } }
}

fn values(pairs: &[(&str, f64)]) -> BTreeMap<String, f64> {
    pairs.iter().map(|&(key, value)| (key.to_string(), value)).collect()
}

fn judge(source: &str, rule: &Rule, params: &[(&str, f64)]) -> Judge {
    Judge::new(&drawn(source), rule, &values(params)).unwrap_or_else(|e| panic!("{e}\n---\n{source}"))
}

fn refused(source: &str, rule: &Rule, params: &[(&str, f64)]) -> JudgeError {
    Judge::new(&drawn(source), rule, &values(params)).expect_err(source)
}

fn closes(close: &[f64]) -> Bars<'_> {
    Bars::new(close, close, close, close, close, close).unwrap()
}

fn column(source: &str, rule: &Rule, close: &[f64]) -> Vec<bool> {
    judge(source, rule, &[]).column(closes(close))
}

fn marks(pattern: &str) -> Vec<bool> {
    pattern.chars().map(|c| c == 'o').collect()
}

const GAP: &str = "gap = close - sma(close, 3)\nzero = close * 0\n";
const GAP_CLOSES: [f64; 8] = [10.0, 11.0, 12.0, 9.0, 8.0, 13.0, 13.0, 7.0];

#[test]
fn the_four_comparisons_match_hand_computed_bars_and_the_same_code() {
    for (op, pattern, written) in [(Comparison::Above, "..o..oo.", "gap > 0"), (Comparison::Below, "...oo..o", "gap < 0"), (Comparison::CrossUp, ".....o..", "cross_up(gap, 0)"), (Comparison::CrossDown, "...o...o", "cross_down(gap, 0)")] {
        assert_eq!(column(GAP, &compare("gap", op, 0.0), &GAP_CLOSES), marks(pattern), "{written}");
        assert_eq!(column(&format!("{GAP}x = {written}\n"), &holds("x"), &GAP_CLOSES), marks(pattern), "{written}");
        let against_variable = Rule { output: variable("gap"), test: Test::Compare { op, against: Operand::Output(variable("zero")) } };
        assert_eq!(column(GAP, &against_variable, &GAP_CLOSES), marks(pattern), "{written}");
    }
}

#[test]
fn the_last_match_is_looked_for_only_in_the_recent_bars() {
    let judge = judge(GAP, &compare("gap", Comparison::CrossUp, 0.0), &[]);
    assert_eq!(judge.last_match(closes(&GAP_CLOSES), 2), None);
    assert_eq!(judge.last_match(closes(&GAP_CLOSES), 3), Some(5));
    assert_eq!(judge.last_match(closes(&GAP_CLOSES), u64::MAX), Some(5));
    assert_eq!(judge.last_match(closes(&[]), 1), None);
}

const DRAWN: &str = "n = param(3, 2, 10)\nk = 100\navg = sma(close, n)\nup = close > avg\nplot(avg, \"평균선\")\nplot(k, \"기준\")\nmark(up, \"오름\")\n";

fn listed(choices: &[Choice]) -> Vec<(OutputKind, &str, bool, u32)> {
    choices.iter().map(|c| (c.from, c.name.as_str(), c.boolean, c.line)).collect()
}

#[test]
fn variables_marks_and_lines_are_choices_and_numbers_are_not() {
    let choices = drawn(DRAWN).choices();
    assert_eq!(listed(&choices), [(OutputKind::Variable, "avg", false, 3), (OutputKind::Variable, "up", true, 4), (OutputKind::Mark, "오름", true, 7), (OutputKind::Plot, "평균선", false, 5)]);
    assert_eq!(choices[0].calc, choices[3].calc);
    assert_eq!(choices[1].calc, choices[2].calc);
    assert_ne!(choices[0].calc, choices[1].calc);
    assert!(choices.iter().all(|c| c.calc.len() == 16 && c.calc.chars().all(|d| d.is_ascii_hexdigit())));
    let bars = Synthetic::new(40, 3);
    let mark = Rule { output: Output { from: OutputKind::Mark, name: "오름".to_string() }, test: Test::Holds };
    assert_eq!(judge(DRAWN, &mark, &[]).column(bars.bars()), judge(DRAWN, &holds("up"), &[]).column(bars.bars()));
    let line = Rule { output: Output { from: OutputKind::Plot, name: "평균선".to_string() }, test: Test::Compare { op: Comparison::Above, against: Operand::Output(variable("avg")) } };
    assert_eq!(judge(DRAWN, &line, &[]).column(bars.bars()), vec![false; 40]);
    for name in ["k", "n", "없음"] {
        assert_eq!(refused(DRAWN, &holds(name), &[]), JudgeError::UnknownOutput(variable(name)));
    }
}

#[test]
fn an_alert_is_not_a_choice_and_does_not_stop_the_search() {
    let alerted = format!("{DRAWN}alert(up, \"알림\")\n");
    let indicator = drawn(&alerted);
    assert_eq!(listed(&indicator.choices()), listed(&drawn(DRAWN).choices()));
    assert_eq!(indicator.unscreenable(), None);
    let bars = Synthetic::new(40, 3);
    assert_eq!(judge(&alerted, &holds("up"), &[]).column(bars.bars()), judge(DRAWN, &holds("up"), &[]).column(bars.bars()));
}

#[test]
fn a_condition_brings_its_own_numbers_and_leaves_the_indicator_alone() {
    let indicator = drawn(DRAWN);
    let bars = Synthetic::new(60, 11);
    let before = Judge::new(&indicator, &holds("up"), &values(&[])).unwrap().column(bars.bars());
    let overridden = Judge::new(&indicator, &holds("up"), &values(&[("n", 7.0)])).unwrap().column(bars.bars());
    assert_ne!(before, overridden);
    assert_eq!(overridden, judge("up = close > sma(close, 7)\n", &holds("up"), &[]).column(bars.bars()));
    assert_eq!(indicator.params[0].default, 3.0);
    assert_eq!(Judge::new(&indicator, &holds("up"), &values(&[])).unwrap().column(bars.bars()), before);
    assert_eq!(refused(DRAWN, &holds("up"), &[("m", 3.0)]), JudgeError::UnknownParam("m".to_string()));
    assert_eq!(refused(DRAWN, &holds("up"), &[("n", 11.0)]), JudgeError::ParamOutOfRange { key: "n".to_string(), value: 11.0, low: 2.0, high: 10.0 });
    assert_eq!(refused(DRAWN, &holds("up"), &[("n", 2.5)]).param_key(), Some("n"));
    let unnamed = "v = sma(close, param(3, 2, 10))\n";
    assert_eq!(judge(unnamed, &compare("v", Comparison::Above, 0.0), &[("#0", 9.0)]).needed_bars(), 9);
}

#[test]
fn a_number_the_calculation_cannot_use_is_named_only_when_it_fails_by_itself() {
    let counted = "n = param(20, 2, 50)\nm = param(3, 2, 10)\nup = close > sma(close, n) + sma(close, m)\n";
    let error = refused(counted, &holds("up"), &[("m", 4.0), ("n", 12.5)]);
    assert_eq!((error.param_key(), error.to_string().as_str()), (Some("n"), "`sma`의 봉 수는 1 이상 5000 이하의 정수여야 합니다: 12.5"));
    let together = "a = param(12, 4, 48)\nb = param(2, 1, 4)\nup = close > sma(close, a / b)\n";
    assert!(Judge::new(&drawn(together), &holds("up"), &values(&[("a", 18.0)])).is_ok());
    assert!(Judge::new(&drawn(together), &holds("up"), &values(&[("b", 4.0)])).is_ok());
    let error = refused(together, &holds("up"), &[("a", 18.0), ("b", 4.0)]);
    assert!(matches!(error, JudgeError::Exec { key: None, .. }), "{error:?}");
}

#[test]
fn numbers_and_yes_no_values_are_not_interchangeable() {
    assert_eq!(refused(DRAWN, &holds("avg"), &[]), JudgeError::NeedsComparison("avg".to_string()));
    assert_eq!(refused(DRAWN, &compare("up", Comparison::Above, 0.0), &[]), JudgeError::NotNumber("up".to_string()));
    let against_boolean = Rule { output: variable("avg"), test: Test::Compare { op: Comparison::CrossUp, against: Operand::Output(variable("up")) } };
    assert_eq!(refused(DRAWN, &against_boolean, &[]), JudgeError::NotNumber("up".to_string()));
    assert_eq!(refused(DRAWN, &compare("avg", Comparison::Above, f64::NAN), &[]), JudgeError::BadValue);
    assert_eq!(refused(DRAWN, &holds("avg"), &[]).to_string(), "`avg`는 숫자라 견줄 값을 정해야 합니다.");
}

#[test]
fn a_variable_means_its_last_value() {
    let source = "x = close\nx = x * 2\nfast = param(1, 0, 1)\ny = volume\nif fast > 0:\n    y = close\n";
    assert_eq!(listed(&drawn(source).choices()), [(OutputKind::Variable, "x", false, 2), (OutputKind::Variable, "y", false, 6)]);
    let close = [10.0, 20.0, 30.0];
    let volume = [100.0, 5.0, 100.0];
    let bars = Bars::new(&close, &close, &close, &close, &volume, &close).unwrap();
    assert_eq!(judge(source, &compare("x", Comparison::Above, 30.0), &[]).column(bars), [false, true, true]);
    assert_eq!(judge(source, &compare("y", Comparison::Above, 25.0), &[]).column(bars), [false, false, true]);
    assert_eq!(judge(source, &compare("y", Comparison::Above, 25.0), &[("fast", 0.0)]).column(bars), [true, false, true]);
}

fn calc(source: &str, name: &str) -> String {
    drawn(source).choices().into_iter().find(|c| c.name == name).unwrap_or_else(|| panic!("{name}: {source}")).calc
}

#[test]
fn the_fingerprint_follows_the_calculation_and_not_the_names() {
    let base = "n = param(5, 2, 50)\navg = sma(close, n)\ngap = close - avg\n";
    let original = calc(base, "gap");
    assert_eq!(calc("길이 = param(5, 2, 50, label=\"길이\")\n\n# 설명\n평균 = sma(close, 길이)\n차 = close - 평균\n", "차"), original);
    assert_eq!(calc("n = param(5, 2, 50)\ngap = close - sma(close, n)\n", "gap"), original);
    for changed in ["n = param(5, 2, 50)\navg = ema(close, n)\ngap = close - avg\n", "n = param(6, 2, 50)\navg = sma(close, n)\ngap = close - avg\n", "n = param(5, 3, 50)\navg = sma(close, n)\ngap = close - avg\n", "n = param(5, 2, 51)\navg = sma(close, n)\ngap = close - avg\n", "n = param(5, 2, 50)\navg = sma(close, n)\ngap = avg - close\n", "n = 5\navg = sma(close, n)\ngap = close - avg\n"] {
        assert_ne!(calc(changed, "gap"), original, "{changed}");
    }
    let deep = format!("x = close\n{}", "x = x + x\n".repeat(200));
    assert_eq!(calc(&deep, "x").len(), 16);
}

#[test]
fn an_indicator_reading_other_materials_or_periods_cannot_screen() {
    for (source, needle) in [("v = close\nunused = foreign_net\n", "`foreign_net`"), ("v = close\ndef f(x):\n    return x + kosdaq\nw = f(close)\n", "`kosdaq`"), ("v = close\nplot(institution_net, \"기\")\n", "`institution_net`"), ("v = program_net + foreign_net\n", "`foreign_net`")] {
        let indicator = drawn(source);
        let reason = indicator.unscreenable().expect(source);
        assert!(reason.contains(needle) && reason.contains("가격·거래량·거래대금·프로그램·고래·VI만") && !reason.contains("`program_net`"), "{source}: {reason}");
        assert_eq!(refused(source, &compare("v", Comparison::Above, 0.0), &[]), JudgeError::Unscreenable(reason));
    }
    let periods = drawn("v = close\nweek = tf(\"1W\", close)\n").unscreenable().unwrap();
    assert!(periods.starts_with("`tf`"), "{periods}");
    assert_eq!(drawn("v = sma(close, 5) + volume + value + high - low + open\n").unscreenable(), None);
}

#[test]
fn program_whale_and_vi_can_screen_on_daily_bars_only() {
    for (source, needle) in [("v = program_net\n", "`program_net`"), ("v = sum(whale_net, 5)\n", "`whale_net`"), ("v = close\nunused = vi_count\n", "`vi_count`"), ("v = close\nplot(program_net, \"프\")\n", "`program_net`")] {
        let indicator = drawn(source);
        assert_eq!(indicator.unscreenable(), None, "{source}");
        let reason = indicator.day_only().expect(source);
        assert!(reason.contains(needle) && reason.contains("일봉"), "{source}: {reason}");
        assert!(Judge::new(&indicator, &compare("v", Comparison::Above, 0.0), &values(&[])).is_ok(), "{source}");
    }
    assert_eq!(drawn("v = close + volume\n").day_only(), None);
}

#[test]
fn a_judge_runs_on_market_days_only_when_it_reads_collected_materials_and_nothing_of_the_price() {
    let on_market_days = |expr: &str| judge(&format!("v = {expr}\n"), &compare("v", Comparison::Above, 0.0), &[]).judged_on_market_days();
    for expr in ["program_net", "sum(program_net if defined(program_net) else 0, 3)", "count(defined(whale_net), 5)", "ema(vi_count, 3) + shift(program_net, 1)", "max(abs(whale_net), 1) * round(program_net, 1)", "cum_day(vi_count) + bars_since(program_net > 0)", "highest(whale_net, 4) - stdev(program_net, 3)"] {
        assert!(on_market_days(expr), "{expr}");
    }
    for expr in ["close", "program_net + close", "program_net * volume", "atr(3) + program_net", "program_net + obv()", "vwap_n(3) - whale_net", "true_range() * vi_count", "stoch_k(9, 3, 4) + program_net"] {
        assert!(!on_market_days(expr), "{expr}");
    }
    let unused_price = judge("x = close\nv = program_net\n", &compare("v", Comparison::Above, 0.0), &[]);
    assert!(unused_price.judged_on_market_days() && unused_price.reads_collected());
}

fn first_defined(indicator: &Indicator, name: &str, bars: &Synthetic) -> Option<usize> {
    let id = indicator.variables.iter().find(|v| v.name == name).unwrap().value;
    let plan = Plan::rooted(&indicator.graph, [id]);
    let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, bars.bars());
    evaluation.run().unwrap();
    match evaluation.column(id) {
        Some(Column::Series(values)) => values.iter().position(|v| !v.is_nan()),
        other => panic!("숫자 계열이 아니다: {other:?}"),
    }
}

const OVER_INPUT: [&str; 25] = ["sma(X, 7)", "ema(X, 7)", "wma(X, 7)", "rsi(X, 7)", "roc(X, 7)", "momentum(X, 7)", "macd(X, 5, 11)", "macd_signal(X, 5, 11, 4)", "macd_hist(X, 13, 6, 4)", "stdev(X, 7)", "bb_upper(X, 7)", "bb_mid(X, 7)", "bb_lower(X, 7)", "highest(X, 7)", "lowest(X, 7)", "sum(X, 7)", "change(X, 7)", "pct_change(X, 7)", "shift(X, 7)", "zscore(X, 7)", "correlation(X, open, 7)", "correlation(open, X, 7)", "beta(X, open, 7)", "beta(open, X, 7)", "cum(X)"];
const PLAIN: [&str; 38] = ["true_range()", "atr(7)", "supertrend(7)", "psar()", "stoch_k(9, 3, 4)", "stoch_d(9, 3, 4)", "ichimoku_conversion(7)", "ichimoku_base(7)", "ichimoku_span_a(5, 11)", "ichimoku_span_b(7)", "count(close > open, 7)", "bars_since(close > 0)", "since(close > 0, volume)", "abs(close)", "min(sma(close, 7), sma(close, 4))", "max(sma(close, 4), sma(close, 7))", "log(close)", "sqrt(close)", "round(close, 1)", "cum_day(volume)", "obv()", "mfi(7)", "vwap_n(7)", "cci(7)", "williams_r(7)", "adx(7)", "di_plus(7)", "di_minus(7)", "keltner_upper(7)", "keltner_mid(7)", "keltner_lower(7)", "donchian_upper(7)", "donchian_mid(7)", "donchian_lower(7)", "body()", "upper_wick()", "lower_wick()", "poc(7)"];
const MORE_PLAIN: [&str; 4] = ["va_high(7)", "va_low(7)", "close.shift(7)", "sma(close, 3) + sma(close, 9) * 2"];
const YES_NO: [(&str, [f64; 2]); 5] = [("cross_up(close, sma(close, 3))", [-1.0, 30.0]), ("cross_down(close, sma(close, 3))", [1.0, -30.0]), ("rising(close, 3)", [1.0, 0.0]), ("falling(close, 3)", [-1.0, 0.0]), ("defined(sma(close, 5))", [1.0, 0.0])];

#[test]
fn the_needed_bars_are_where_the_first_value_appears_for_every_function() {
    let bars = Synthetic::new(200, 0xfeed);
    let over = OVER_INPUT.iter().flat_map(|template| ["close", "sma(close, 6)"].map(|input| template.replace('X', input)));
    let all: Vec<String> = over.chain(PLAIN.iter().chain(&MORE_PLAIN).map(|e| e.to_string())).collect();
    for expr in &all {
        let source = format!("v = {expr}\n");
        let needed = judge(&source, &compare("v", Comparison::Above, 0.0), &[]).needed_bars();
        let first = first_defined(&drawn(&source), "v", &bars).unwrap_or_else(|| panic!("{expr}: 값이 없다"));
        assert_eq!(needed, first as u64 + 1, "{expr}");
    }
    assert_eq!(judge("v = supertrend_up(7)\n", &holds("v"), &[]).needed_bars(), judge("v = supertrend(7)\n", &compare("v", Comparison::Above, 0.0), &[]).needed_bars());
    let mut covered: BTreeSet<&str> = all.iter().chain(&YES_NO.map(|(e, _)| e.to_string())).chain(&["gap_up()".to_string(), "gap_down()".to_string(), "supertrend_up(7)".to_string()]).flat_map(|expr| Builtin::all().filter(|b| expr.contains(&format!("{}(", b.name()))).map(|b| b.name())).collect();
    covered.extend(["shift"]);
    let expected: BTreeSet<&str> = Builtin::all().filter(|b| !b.is_cross_sectional()).map(|b| b.name()).collect();
    assert_eq!(expected.difference(&covered).collect::<Vec<_>>(), Vec::<&&str>::new());
}

#[test]
fn yes_no_functions_can_first_hold_on_the_last_needed_bar() {
    let first = |source: &str, close: &[f64]| {
        let judge = judge(source, &holds("v"), &[]);
        (judge.needed_bars(), judge.column(closes(close)).iter().position(|&v| v))
    };
    for (expr, [step, jump]) in YES_NO {
        let mut close: Vec<f64> = (0..12).map(|i| 100.0 + step * i as f64).collect();
        if expr.starts_with("cross") {
            let needed = judge(&format!("v = {expr}\n"), &holds("v"), &[]).needed_bars() as usize;
            close[needed - 1] += jump;
        }
        let (needed, at) = first(&format!("v = {expr}\n"), &close);
        assert_eq!(at, Some(needed as usize - 1), "{expr}");
    }
    for (expr, step) in [("gap_up()", 10.0), ("gap_down()", -10.0)] {
        let close: Vec<f64> = (0..4).map(|i| 100.0 + step * i as f64).collect();
        assert_eq!(first(&format!("v = {expr}\n"), &close), (2, Some(1)), "{expr}");
    }
}

#[test]
fn a_fixed_branch_only_needs_the_bars_of_the_branch_taken() {
    let source = "slow = param(0, 0, 1)\nv = sma(close, 5)\nif slow > 0:\n    v = sma(close, 9)\n";
    let above = compare("v", Comparison::Above, 0.0);
    assert_eq!(judge(source, &above, &[]).needed_bars(), 5);
    assert_eq!(judge(source, &above, &[("slow", 1.0)]).needed_bars(), 9);
    assert_eq!(judge(source, &compare("v", Comparison::CrossUp, 0.0), &[]).needed_bars(), 6);
}

#[test]
fn a_condition_column_is_the_indicator_value_bar_by_bar() {
    let source = "n = param(12, 2, 30)\nfast = ema(close, n)\nslow = sma(close, 26)\nstrength = rsi(close)\nbusy = volume > sma(volume, 20)\nturn = cross_up(fast, slow)\nday = cum_day(value)\n";
    for seed in [1, 2, 99] {
        let bars = Synthetic::new(300, seed).spaced(3_600);
        let trace = IndicatorTrace::new(drawn(source), &[], (0..300).map(|i| Bar { value: bars.value[i], ..chart_bar(&bars, i) })).unwrap();
        let line = |name: &str| trace.column(trace.steps().iter().position(|s| s.name.as_deref() == Some(name)).unwrap()).unwrap().to_vec();
        let days = bars.t.iter().map(|&t| script::calendar::day_number(t as f64)).collect::<Vec<_>>();
        let columns = || bars.bars().with_days(&days).unwrap();
        for name in ["busy", "turn"] {
            assert_eq!(judge(source, &holds(name), &[]).column(columns()), line(name).iter().map(|&v| v != 0.0).collect::<Vec<_>>(), "{name} {seed}");
        }
        for name in ["fast", "slow", "strength", "day"] {
            let traced = line(name);
            let middle = traced[150];
            assert_eq!(judge(source, &compare(name, Comparison::Above, middle), &[]).column(columns()), traced.iter().map(|&v| v > middle).collect::<Vec<_>>(), "{name} {seed}");
        }
    }
}

const RETAINED: u32 = 780;

fn overlong(source: &str, params: &[(&str, f64)], recent: u64) -> Option<Overlong> {
    judge(source, &compare("v", Comparison::Above, 0.0), params).overlong(recent, RETAINED)
}

fn pointed(source: &str, found: &Overlong) -> (String, u32) {
    let at = match &found.at {
        OverlongAt::Recent => "recent".to_string(),
        OverlongAt::Param { key } => format!("param {key}"),
        OverlongAt::Code { span } => {
            assert_eq!(span.start.line, span.end.line);
            let line = source.trim_start_matches('\u{feff}').split('\n').nth(span.start.line as usize - 1).unwrap();
            let text: String = line.chars().skip(span.start.col as usize - 1).take((span.end.col - span.start.col) as usize).collect();
            format!("{}:{} {text}", span.start.line, span.start.col)
        }
    };
    (at, found.max)
}

fn too_long(source: &str, params: &[(&str, f64)], recent: u64) -> (String, u32) {
    pointed(source, &overlong(source, params, recent).unwrap_or_else(|| panic!("한도 안이다: {source}")))
}

#[test]
fn a_length_one_past_the_limit_points_at_where_it_was_written() {
    let param = "n = param(5, 1, 2000)\nv = sma(close, n)\n";
    assert_eq!(overlong(param, &[("n", 780.0)], 1), None);
    assert_eq!(too_long(param, &[("n", 781.0)], 1), ("param n".to_string(), 780));
    assert_eq!(too_long("n = param(900, 1, 2000)\nv = sma(close, n)\n", &[], 1), ("param n".to_string(), 780));
    assert_eq!(overlong("v = sma(close, 780)\n", &[], 1), None);
    assert_eq!(too_long("v = sma(close, 781)\n", &[], 1), ("1:16 781".to_string(), 780));
    assert_eq!(too_long("n = 900\nv = sma(close, n)\n", &[], 1), ("1:5 900".to_string(), 780));
    assert_eq!(too_long("def f(x, n):\n    return sma(x, n)\nv = f(close, 900)\n", &[], 1), ("3:14 900".to_string(), 780));
    assert_eq!(too_long("def f(x, n=900):\n    return sma(x, n)\nv = f(close)\n", &[], 1), ("1:12 900".to_string(), 780));
    assert_eq!(too_long("v = close.shift(900)\n", &[], 1), ("1:17 900".to_string(), 779));
    assert_eq!(too_long("\u{feff}기간 = 900\r\nv = sma(close, 기간)\r\n", &[], 1), ("1:6 900".to_string(), 780));
}

#[test]
fn the_largest_of_the_recent_bars_and_the_lengths_is_named() {
    let source = "v = sma(close, 100)\n";
    assert_eq!(overlong(source, &[], 681), None);
    assert_eq!(too_long(source, &[], 682), ("recent".to_string(), 681));
    assert_eq!(too_long("v = sma(close, 700)\n", &[], 200), ("1:16 700".to_string(), 581));
    assert_eq!(too_long("v = sma(close, 800)\n", &[], 900), ("1:16 800".to_string(), 780));
    assert_eq!(too_long("v = sma(close, 780)\n", &[], 900), ("recent".to_string(), 1));
    assert_eq!(too_long("v = sma(close, 800)\n", &[], 500), ("1:16 800".to_string(), 281));
}

#[test]
fn the_named_maximum_is_the_largest_that_fits() {
    let nested = "n = 500\nv = sma(sma(close, n), n)\n";
    assert_eq!(too_long(nested, &[], 1), ("1:5 500".to_string(), 390));
    assert_eq!(overlong(&nested.replace("500", "390"), &[], 1), None);
    assert!(overlong(&nested.replace("500", "391"), &[], 1).is_some());
    let shared = "n = param(500, 1, 2000)\nv = sma(sma(close, n), n)\n";
    assert_eq!(too_long(shared, &[], 1), ("param n".to_string(), 390));
    assert_eq!(too_long("u = sma(close, 750)\nv = sma(u, 40)\n", &[], 1), ("1:16 750".to_string(), 741));
    assert_eq!(too_long("w = volume > 4000\nv = sma(close, 900)\n", &[], 1), ("2:16 900".to_string(), 780));
    assert_eq!(too_long("v = sma(close, 900) * 4000\n", &[], 1), ("1:16 900".to_string(), 780));
    assert_eq!(too_long("v = max(sma(close, 900), sma(volume, 850))\n", &[], 1), ("1:20 900".to_string(), 780));
}

fn long_source(last: &str) -> String {
    (1..=1_900).map(|k| format!("a{k}=4000+{k}\n")).chain([format!("{last}\n")]).collect()
}

fn overlong_signal(source: &str, recent: u64) -> (String, u32) {
    pointed(source, &judge(source, &holds("signal"), &[]).overlong(recent, RETAINED).expect("한도를 넘는다"))
}

#[test]
fn a_long_source_still_points_at_the_length_on_the_longest_path() {
    let source = long_source("signal = close > sma(close, 900)");
    assert!(source.len() > 27_000);
    assert_eq!(overlong_signal(&source, 1), ("1901:29 900".to_string(), 780));
}

#[test]
fn a_long_source_whose_length_is_not_written_gives_up_after_bounded_work() {
    assert_eq!(overlong_signal(&long_source("signal = close > sma(close, 450 * 2)"), 1), ("recent".to_string(), 0));
    assert_eq!(overlong_signal(&long_source("signal = close > sma(close, 350 * 2)"), 200), ("recent".to_string(), 81));
    assert_eq!(too_long("v = sma(close, 450 * 2)\n", &[], 1), ("1:16 450".to_string(), 390));
}

#[test]
fn a_judge_can_be_shared_between_threads() {
    fn shared<T: Send + Sync>() {}
    shared::<Judge>();
}

fn stream_bar(bars: &Synthetic, i: usize) -> Bar {
    Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: bars.value[i], materials: Materials::default() }
}

fn column_with_last(judge: &Judge, history: &Synthetic, last: &Synthetic, at: usize) -> bool {
    let mut cut = history.clone();
    for (column, from) in [(&mut cut.open, &last.open), (&mut cut.high, &last.high), (&mut cut.low, &last.low), (&mut cut.close, &last.close), (&mut cut.volume, &last.volume), (&mut cut.value, &last.value)] {
        column.truncate(at);
        column.push(from[at]);
    }
    cut.t.truncate(at + 1);
    let days = cut.korean_days();
    judge.column(cut.bars().with_days(&days).unwrap())[at]
}

type StreamedCase = (String, Rule, Vec<(&'static str, f64)>);

fn streamed_cases() -> Vec<StreamedCase> {
    let mut cases = Vec::new();
    for expr in every_function() {
        let alone = format!("x = {expr}\n");
        if drawn(&alone).choices()[0].boolean {
            cases.push((alone, holds("x"), Vec::new()));
            continue;
        }
        for op in Comparison::ALL {
            let against = Operand::Output(variable("y"));
            cases.push((format!("x = {expr}\ny = shift(x, 3)\n"), Rule { output: variable("x"), test: Test::Compare { op, against } }, Vec::new()));
        }
    }
    let tuned = "n = param(3, 2, 30)\nup = close > ema(close, n) and count(close > open, n) >= 2\n";
    cases.push((tuned.to_string(), holds("up"), vec![("n", 11.0)]));
    cases.push(("v = cum_day(volume)\n".to_string(), compare("v", Comparison::Above, 1_000_000.0), Vec::new()));
    cases.push(("v = rsi(close, 5)\n".to_string(), compare("v", Comparison::CrossUp, 50.0), Vec::new()));
    let looped = "times = param(1.4, 1, 5, step=0.1)\nday = 1 if volume >= shift(volume, 1) * times and shift(volume, 1) > 0 else 0\nbroke = False\nfor k in range(1, 6):\n    broke = broke or (shift(day, k) > 0 and high > shift(high, k) and volume > shift(volume, k))\nsignal = sma(close, 5) > sma(close, 20) and broke\n";
    cases.push((looped.to_string(), holds("signal"), vec![("times", 1.1)]));
    cases
}

#[test]
fn a_streamed_judge_answers_as_the_column_does_on_confirmed_and_previewed_bars() {
    let bars = Synthetic::new(160, 17).spaced(6 * 3600);
    let other = Synthetic::new(160, 91).spaced(6 * 3600);
    let days = bars.korean_days();
    let (mut matched, mut unmatched) = (0_usize, 0_usize);
    for (source, rule, params) in streamed_cases() {
        let judge = judge(&source, &rule, &params);
        let column = judge.column(bars.bars().with_days(&days).unwrap());
        let mut run = judge.start();
        for (at, &held) in column.iter().enumerate() {
            let previewed = column_with_last(&judge, &bars, &other, at);
            assert_eq!(run.preview(stream_bar(&other, at)), previewed, "preview {at}: {source} {rule:?}");
            assert_eq!(run.push(stream_bar(&bars, at)), held, "push {at}: {source} {rule:?}");
        }
        matched += column.iter().filter(|&&held| held).count();
        unmatched += column.iter().filter(|&&held| !held).count();
    }
    assert!(matched > 1_000 && unmatched > 1_000, "{matched} {unmatched}");
}

#[test]
fn the_side_a_parameter_leaves_out_of_a_bar_loop_needs_no_bars() {
    let above = compare("v", Comparison::Above, 0.0);
    for body in ["x = x + sma(close, LEN)", "if close > x:\n            x = sma(close, LEN)", "if close > x and volume > open:\n            x = sma(close, LEN)", "x, y = y + sma(close, LEN), x"] {
        let source = format!("p = param(0, 0, 1)\nx, y = close, close\nfor bar in bars:\n    if p > 0:\n        {}\n    else:\n        {}\nv = x\n", body.replace("LEN", "200"), body.replace("LEN", "5"));
        assert_eq!(judge(&source, &above, &[]).needed_bars(), 5, "{body}");
        assert_eq!(judge(&source, &above, &[("p", 1.0)]).needed_bars(), 200, "{body}");
    }
}
