use script::calendar::ChartBase;
use script::exec::{Column, Evaluation};
use script::plan::Plan;
use script::program::Period;
use script::stream::{ChartFrame, IndicatorRun, IndicatorTrace};

use crate::support::bars::{Synthetic, assert_exact, chart_bar, drawn};
use crate::support::{compiled, has, with_buy};

const DAYS: usize = 260;
const WEEK: usize = 5;

pub fn daily() -> Synthetic {
    let mut bars = Synthetic::new(DAYS, 11);
    for (i, t) in bars.t.iter_mut().enumerate() {
        *t = 1_700_000_000 + i as i64 * 86_400;
    }
    bars
}

pub fn weekly(bars: &Synthetic) -> Synthetic {
    let mut out = Synthetic { t: Vec::new(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
    for start in (0..bars.close.len()).step_by(WEEK) {
        let end = (start + WEEK).min(bars.close.len());
        out.t.push(bars.t[start]);
        out.open.push(bars.open[start]);
        out.high.push(bars.high[start..end].iter().copied().fold(f64::MIN, f64::max));
        out.low.push(bars.low[start..end].iter().copied().fold(f64::MAX, f64::min));
        out.close.push(bars.close[end - 1]);
        out.volume.push(bars.volume[start..end].iter().sum());
        out.value.push(bars.value[start..end].iter().sum());
    }
    out
}

fn numbers(column: Option<&Column>, bars: usize) -> Vec<f64> {
    let flag = |v: bool| f64::from(u8::from(v));
    match column {
        None => Vec::new(),
        Some(Column::Number(v)) => vec![*v; bars],
        Some(Column::Bool(v)) => vec![flag(*v); bars],
        Some(Column::Series(values)) => values.clone(),
        Some(Column::Condition(values)) => values.iter().map(|&v| flag(v)).collect(),
    }
}

pub fn server(source: &str, bars: &Synthetic) -> Vec<Vec<f64>> {
    let program = compiled(source);
    let higher = weekly(bars);
    let visible: Vec<Option<u32>> = (0..bars.close.len()).map(|i| (i / WEEK).checked_sub(1).map(|at| at as u32)).collect();
    let days = bars.korean_days();
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars().with_days(&days).unwrap());
    evaluation.add_frame(Period::Week, higher.bars(), &visible).unwrap();
    evaluation.run().unwrap();
    program.actions.iter().flat_map(|action| action.action.exprs()).map(|id| numbers(evaluation.column(id), bars.close.len())).collect()
}

fn frames(bars: &Synthetic) -> Vec<ChartFrame> {
    let higher = weekly(bars);
    vec![ChartFrame::Period { period: Period::Week, bars: (0..higher.close.len()).map(|i| chart_bar(&higher, i)).collect() }]
}

pub fn chart(source: &str, bars: &Synthetic) -> Vec<Vec<f64>> {
    let indicator = drawn(source);
    let count = indicator.outputs().len();
    let run = IndicatorRun::with_frames(indicator, &[], ChartBase::Day, frames(bars), (0..bars.close.len()).map(|i| chart_bar(bars, i))).unwrap();
    (0..count).map(|i| run.line(i).unwrap().to_vec()).collect()
}

fn traced(source: &str, bars: &Synthetic) -> Vec<(Option<String>, u32, Vec<f64>)> {
    let trace = IndicatorTrace::with_frames(drawn(source), &[], ChartBase::Day, frames(bars), (0..bars.close.len()).map(|i| chart_bar(bars, i))).unwrap();
    trace.steps().iter().enumerate().map(|(i, step)| (step.name.clone(), step.line, trace.column(i).unwrap().to_vec())).collect()
}

fn assert_outputs(name: &str, ours: &[Vec<f64>], theirs: &[Vec<f64>]) {
    assert_eq!(ours.len(), theirs.len(), "{name}");
    for (ours, theirs) in ours.iter().zip(theirs) {
        assert_exact(name, ours, theirs);
    }
}

fn same(short: &str, long: &str) {
    let bars = daily();
    let drawn = chart(short, &bars);
    assert!(drawn.iter().all(|line| line.iter().any(|v| v.is_finite())), "값이 하나도 없습니다: {short}");
    assert_outputs(short, &drawn, &chart(long, &bars));
    assert_outputs(short, &server(&with_buy(short), &bars), &server(&with_buy(long), &bars));
}

#[test]
fn a_subscript_is_the_shifted_value_bit_for_bit() {
    same("plot(close[1], \"a\")\n", "plot(shift(close, 1), \"a\")\n");
    same("plot(close[0], \"a\")\n", "plot(shift(close, 0), \"a\")\n");
    same("plot(sma(close, 20)[1], \"a\")\n", "plot(shift(sma(close, 20), 1), \"a\")\n");
    same("n = param(3, 1, 9)\nplot((high - low)[n], \"a\")\n", "n = param(3, 1, 9)\nplot(shift(high - low, n), \"a\")\n");
    same("plot(close[1][2], \"a\")\nplot(close.shift(1)[2], \"b\")\nplot(close[1].shift(2), \"c\")\n", "plot(shift(shift(close, 1), 2), \"a\")\nplot(shift(shift(close, 1), 2), \"b\")\nplot(shift(shift(close, 1), 2), \"c\")\n");
    same("def mid(x):\n    return (x + x[1]) / 2\nplot(mid(close)[2], \"a\")\n", "def mid(x):\n    return (x + shift(x, 1)) / 2\nplot(shift(mid(close), 2), \"a\")\n");
    same("plot(tf(\"1W\", close[1]), \"a\")\nplot(tf(\"1W\", close)[1], \"b\")\n", "plot(tf(\"1W\", shift(close, 1)), \"a\")\nplot(shift(tf(\"1W\", close), 1), \"b\")\n");
}

const UPDATES: &str = "x = sma(close, 5)\nx += close\nx -= 1\nx *= 2\nx /= 3\nfor i in range(3):\n    x += close[i]\ndef grow(a):\n    a += 1\n    a *= close\n    return a\nplot(x, \"a\")\nplot(grow(x), \"b\")\n";
const WRITTEN_OUT: &str = "x = sma(close, 5)\nx = x + close\nx = x - 1\nx = x * 2\nx = x / 3\nfor i in range(3):\n    x = x + shift(close, i)\ndef grow(a):\n    a = a + 1\n    a = a * close\n    return a\nplot(x, \"a\")\nplot(grow(x), \"b\")\n";

#[test]
fn a_compound_assignment_is_the_written_out_one_bit_for_bit() {
    same(UPDATES, WRITTEN_OUT);
    let bars = daily();
    let (ours, theirs) = (traced(UPDATES, &bars), traced(WRITTEN_OUT, &bars));
    assert_eq!(ours.len(), theirs.len());
    for (ours, theirs) in ours.iter().zip(&theirs) {
        assert_eq!((&ours.0, ours.1), (&theirs.0, theirs.1));
        assert_exact("trace", &ours.2, &theirs.2);
    }
}

#[test]
fn several_targets_take_the_values_written_beside_them() {
    same("a, b = 5, 20\nplot(sma(close, a) - sma(close, b), \"d\")\n", "a = 5\nb = 20\nplot(sma(close, a) - sma(close, b), \"d\")\n");
    same("a, b = close, open\na, b = b, a\nplot(a, \"a\")\nplot(b, \"b\")\n", "a = open\nb = close\nplot(a, \"a\")\nplot(b, \"b\")\n");
    same(
        "def spread(x):\n    now, before = x, x[1]\n    return now - before\ntotal = 0\nfor i in range(2):\n    a, b = close[i], open[i]\n    total += a - b\nplot(total, \"p\")\nplot(spread(close), \"s\")\n",
        "def spread(x):\n    return x - shift(x, 1)\nplot(0 + (shift(close, 0) - shift(open, 0)) + (shift(close, 1) - shift(open, 1)), \"p\")\nplot(spread(close), \"s\")\n",
    );
}

#[test]
fn bundles_give_the_values_of_the_separate_functions_bit_for_bit() {
    same(
        "선, 신호, 막대 = macd(close)\nplot(선, \"a\")\nplot(신호, \"b\")\nplot(막대, \"c\")\n",
        "선 = macd(close)\n신호 = macd_signal(close)\n막대 = macd_hist(close)\nplot(선, \"a\")\nplot(신호, \"b\")\nplot(막대, \"c\")\n",
    );
    same(
        "_, _, 막대 = (macd(close, fast=5, slow=13, signal=4))\nplot(막대, \"c\")\n",
        "막대 = macd_hist(close, fast=5, slow=13, signal=4)\nplot(막대, \"c\")\n",
    );
    same(
        "n = param(20, 5, 30)\n위, 가운데, 아래 = bb(close, n, 1.5)\nplot(위, \"a\")\nplot(가운데, \"b\")\nplot(아래, \"c\")\n",
        "n = param(20, 5, 30)\nplot(bb_upper(close, n, 1.5), \"a\")\nplot(bb_mid(close, n, 1.5), \"b\")\nplot(bb_lower(close, n, 1.5), \"c\")\n",
    );
    same("k, d = stoch()\nplot(k, \"k\")\nplot(d, \"d\")\n", "plot(stoch_k(), \"k\")\nplot(stoch_d(), \"d\")\n");
    same("k, d = stoch(9, smooth=2, d=4)\nplot(k, \"k\")\nplot(d, \"d\")\n", "plot(stoch_k(9, 4, 2), \"k\")\nplot(stoch_d(9, 4, 2), \"d\")\n");
    same("k, d = tf(\"1W\", sma(close, 3)), tf(\"1W\", open)\nplot(k - d, \"a\")\n", "plot(tf(\"1W\", sma(close, 3)) - tf(\"1W\", open), \"a\")\n");
    same("선 = macd(close)\nplot(선, \"a\")\n", "선, _, _ = macd(close)\nplot(선, \"a\")\n");
}

#[test]
fn a_name_the_user_gave_is_not_read_as_a_bundle() {
    same("def bb(x):\n    return x * 2\nplot(bb(close), \"a\")\n", "plot(close * 2, \"a\")\n");
    same("stoch = sma(close, 3)\nplot(stoch, \"a\")\n", "plot(sma(close, 3), \"a\")\n");
}

#[test]
fn unpacked_names_reach_parameters_and_line_values() {
    let program = compiled("a, b = param(5, 1, 9), param(20, 5, 60)\nbuy(when=sma(close, a) > sma(close, b))\n");
    assert_eq!(program.params.iter().map(|p| p.name.as_deref()).collect::<Vec<_>>(), [Some("a"), Some("b")]);
    let bars = daily();
    let steps = traced("x, y = sma(close, 5), sma(close, 20)\n_, _, z = macd(close)\nplot(x - y + z, \"a\")\n", &bars);
    let named: Vec<(Option<&str>, u32)> = steps.iter().map(|(name, line, _)| (name.as_deref(), *line)).collect();
    assert_eq!(named, [(Some("x"), 1), (Some("y"), 1), (Some("_"), 2), (Some("z"), 2), (None, 3)]);
    let apart = traced("x = sma(close, 5)\ny = sma(close, 20)\nz = macd_hist(close)\nplot(x - y + z, \"a\")\n", &bars);
    for (at, other) in [(0, 0), (1, 1), (3, 2), (4, 3)] {
        assert_exact("line value", &steps[at].2, &apart[other].2);
    }
}

#[test]
fn price_averages_are_the_hand_written_expressions_bit_for_bit() {
    same("plot(hl2, \"a\")\nplot(hlc3, \"b\")\nplot(ohlc4, \"c\")\n", "plot((high + low) / 2, \"a\")\nplot((high + low + close) / 3, \"b\")\nplot((open + high + low + close) / 4, \"c\")\n");
    same("plot(sma(hl2, 10) - ohlc4[2], \"a\")\n", "plot(sma((high + low) / 2, 10) - shift((open + high + low + close) / 4, 2), \"a\")\n");
    same("plot(tf(\"1W\", hlc3), \"a\")\n", "plot(tf(\"1W\", (high + low + close) / 3), \"a\")\n");
    same("hl2 = close\nplot(hl2, \"a\")\n", "plot(close, \"a\")\n");
}

#[test]
fn min_and_max_of_many_values_are_the_nested_calls_bit_for_bit() {
    same("plot(min(open, sma(close, 5), close[1]), \"a\")\nplot(max(high, close, 10000, low), \"b\")\n", "plot(min(min(open, sma(close, 5)), close[1]), \"a\")\nplot(max(max(max(high, close), 10000), low), \"b\")\n");
    same("plot(tf(\"1W\", max(open, close, low)), \"a\")\n", "plot(tf(\"1W\", max(max(open, close), low)), \"a\")\n");
    same("plot(close + min(1, 2, 3), \"a\")\n", "plot(close + min(min(1, 2), 3), \"a\")\n");
}

#[test]
fn a_plot_without_a_label_is_named_after_its_variable() {
    let drawn = drawn("fast = sma(close, 5)\nplot(fast)\nplot((close))\nplot(x=open)\nplot(hl2)\n");
    assert_eq!(drawn.plots.iter().map(|p| p.label.as_str()).collect::<Vec<_>>(), ["fast", "close", "open", "hl2"]);
    let program = compiled(&with_buy("fast = sma(close, 5)\nplot(fast)\n"));
    let labels: Vec<&str> = program.actions.iter().filter_map(|a| match &a.action {
        script::program::Action::Plot { label, .. } => Some(label.as_str()),
        _ => None,
    }).collect();
    assert_eq!(labels, ["fast"]);
    let twice = script::compile_indicator("fast = sma(close, 5)\nplot(fast)\nplot(fast)\n").unwrap_err();
    assert!(twice[0].message.contains("이미 있습니다"), "{}", twice[0].message);
}

#[test]
fn a_per_bar_if_is_the_conditional_expression_bit_for_bit() {
    same(
        "if close > sma(close, 50):\n    x = high\n    up = close > open\nelse:\n    x = low\n    up = close > close[1]\nplot(x, \"x\")\nplot(1 if up else 0, \"up\")\n",
        "c = close > sma(close, 50)\nx = high if c else low\nup = (close > open) if c else (close > shift(close, 1))\nplot(x, \"x\")\nplot(1 if up else 0, \"up\")\n",
    );
    same(
        "x = close\nif close > sma(close, 50):\n    x = 1\nelif close > sma(close, 20):\n    x = 2\nelif volume == 0:\n    x = 3\nelif close > open:\n    x += 10\nplot(x, \"x\")\n",
        "x = close\nx = 1 if close > sma(close, 50) else 2 if close > sma(close, 20) else 3 if volume == 0 else x + 10 if close > open else x\nplot(x, \"x\")\n",
    );
    same("if close > open:\n    x = 1\nelif close < open:\n    x = 2\nelse:\n    x = 3\nplot(x, \"x\")\n", "x = 1 if close > open else 2 if close < open else 3\nplot(x, \"x\")\n");
    same("x = 0\nif False:\n    x = 9\nelif close > open:\n    x = 1\nplot(x, \"x\")\n", "x = 1 if close > open else 0\nplot(x, \"x\")\n");
    same(
        "p = param(1, 0, 1)\nx = 0\nif p > 0:\n    if close > open:\n        x = high\nelif close > close[1]:\n    x = low\nplot(x, \"x\")\n",
        "p = param(1, 0, 1)\nx = (high if close > open else 0) if p > 0 else low if close > shift(close, 1) else 0\nplot(x, \"x\")\n",
    );
}

#[test]
fn nested_ifs_and_ifs_inside_for_and_def_are_the_conditional_expressions() {
    same(
        "x = close\ny = 0\nif close > open:\n    if volume > volume[1]:\n        if high > high[1]:\n            x += 1\n        else:\n            x -= 1\n    else:\n        x *= 2\nelif close < close[2]:\n    x, y = low, low[1]\n    x -= y\nplot(x, \"x\")\n",
        "x = close\nup = close > open\nmore = volume > shift(volume, 1)\nbreakout = high > shift(high, 1)\nx = ((x + 1 if breakout else x - 1) if more else x * 2) if up else (low - shift(low, 1)) if close < shift(close, 2) else x\nplot(x, \"x\")\n",
    );
    same(
        "total = 0\nfor i in range(3):\n    if close[i] > open[i]:\n        total += 1\nplot(total, \"n\")\n",
        "total = 0\nfor i in range(3):\n    total = total + 1 if shift(close, i) > shift(open, i) else total\nplot(total, \"n\")\n",
    );
    same(
        "def pick(a, b):\n    if a > b:\n        held = a\n        for i in range(1, 3):\n            held += a[i]\n    else:\n        held = b\n    return held\nplot(pick(close, open), \"p\")\nplot(pick(high, sma(close, 5)), \"q\")\n",
        "def pick(a, b):\n    held = a + shift(a, 1) + shift(a, 2) if a > b else b\n    return held\nplot(pick(close, open), \"p\")\nplot(pick(high, sma(close, 5)), \"q\")\n",
    );
    same(
        "x = 0\nif close > open:\n    for i in range(3):\n        x += close[i]\nplot(x, \"x\")\n",
        "x = 0\nx = 0 + shift(close, 0) + shift(close, 1) + shift(close, 2) if close > open else 0\nplot(x, \"x\")\n",
    );
}

#[test]
fn a_bar_whose_condition_is_missing_takes_the_else_branch() {
    let mut bars = daily();
    for at in (7..DAYS).step_by(11) {
        bars.close[at] = f64::NAN;
    }
    let lines = server(&with_buy("if close > sma(close, 3):\n    x = 1\nelse:\n    x = 2\nplot(x, \"x\")\n"), &bars);
    assert_eq!(lines[0].len(), DAYS);
    assert!((7..DAYS).step_by(11).all(|at| lines[0][at] == 2.0));
    assert!(lines[0].contains(&1.0));
}

#[test]
fn what_a_per_bar_if_cannot_hold_is_refused() {
    for (body, needle) in [
        ("if close > open:\n    plot(close)\n", "`mark(조건, \"이름\")`"),
        ("if close > open:\n    mark(close > open, \"a\")\n", "봉마다 갈리는 `if` 안에서는"),
        ("p = param(1, 0, 1)\nif p > 0:\n    if close > open:\n        plot(close)\n", "봉마다 갈리는 `if` 안에서는"),
        ("if close > open:\n    x = 1\nplot(close)\n", "`x`는 봉마다 갈리는 `if`의 일부 갈래에서만 대입됩니다. 모든 갈래에서 대입하거나 `if` 앞에서 먼저 대입하세요."),
        ("if close > open:\n    x = 1\nelse:\n    x = close > 1\nplot(close)\n", "`x = 1 if 조건 else 0`"),
        ("if close:\n    x = 1\nplot(close)\n", "`close > open`처럼 견줘서 쓰세요"),
        ("if close > open:\n    for i in range(2):\n        x = i\nplot(i)\n", "`x`는 봉마다 갈리는 `if`의 일부 갈래에서만 대입됩니다"),
        ("if close > open:\n    for i in range(2):\n        pass_through = i\nelse:\n    pass_through = 0\nplot(i + 0, \"i\")\n", "`if` 앞에서 `i = 0`처럼 먼저 대입하세요"),
        ("def f(a):\n    if a > 0:\n        plot(a)\n    return a\nplot(f(close), \"f\")\n", "함수 안에서는 `plot`를 부를 수 없습니다"),
    ] {
        let errors = script::compile_indicator(body).expect_err(body);
        assert!(errors.iter().any(|e| e.message.contains(needle)), "{body}\n{}", crate::support::render(&errors));
    }
    for body in ["if close > open:\n    stop_loss(5)\n", "if close > open:\n    buy(when=close > open)\n", "if close > open:\n    plot(close)\n"] {
        crate::support::has(&with_buy(body), script::Category::Invalid, "봉마다 갈리는 `if` 안에서는 전략 함수를 부를 수 없습니다. 조건을 이름에 담아 `buy(when=조건)`");
    }
}

#[test]
fn formatting_the_shorthand_twice_is_formatting_it_once_and_keeps_the_values() {
    let messy = "x=close[ 1 ]+sma( close,20 )[1]  # 지난 값\nx+=1\nx -=  close . shift(1)[2]\nx*=2\nx/=4\na , b=x,( high-low )[ 0 ]\n선,신호,_=macd( close )\nif a>b :\n  a=min( a,b,hl2 )\nelif not( a<b ):  # 아니면\n  a+=선\nelse:\n  a=신호\nplot( a )\nplot( b )\n";
    let formatted = script::format(messy).unwrap();
    assert_eq!(
        formatted,
        "x = close[1] + sma(close, 20)[1]  # 지난 값\nx += 1\nx -= close.shift(1)[2]\nx *= 2\nx /= 4\na, b = x, (high - low)[0]\n선, 신호, _ = macd(close)\nif a > b:\n    a = min(a, b, hl2)\nelif not (a < b):\n    # 아니면\n    a += 선\nelse:\n    a = 신호\nplot(a)\nplot(b)\n"
    );
    assert_eq!(script::format(&formatted).unwrap(), formatted);
    let bars = daily();
    assert_outputs("서식", &chart(messy, &bars), &chart(&formatted, &bars));
    assert_outputs("서식", &server(&with_buy(messy), &bars), &server(&with_buy(&formatted), &bars));
}

#[test]
fn a_name_the_user_takes_wins_over_every_new_built_in() {
    for name in ["hl2", "hlc3", "ohlc4", "bb", "stoch", "supertrend", "supertrend_up", "psar"] {
        same(&format!("{name} = close * 2\nplot({name}, \"a\")\n"), "plot(close * 2, \"a\")\n");
        same(&format!("{name} = close\n{name} += 1\nplot({name}[1], \"a\")\n"), "plot(shift(close + 1, 1), \"a\")\n");
        same(&format!("{name}, other = open, close\nplot({name} - other, \"a\")\n"), "plot(open - close, \"a\")\n");
        same(&format!("def {name}(x):\n    return x + 1\nplot({name}(close), \"a\")\n"), "plot(close + 1, \"a\")\n");
        same(&format!("def f({name}):\n    return {name} * 3\nplot(f(close), \"a\")\n"), "plot(close * 3, \"a\")\n");
        same(&format!("def f(x):\n    {name} = x * 4\n    return {name}\nplot(f(close), \"a\")\n"), "plot(close * 4, \"a\")\n");
        same(&format!("total = 0\nfor {name} in range(3):\n    total += close[{name}]\nplot(total, \"a\")\n"), "plot(0 + close + shift(close, 1) + shift(close, 2), \"a\")\n");
    }
}

#[test]
fn a_bundle_that_was_already_a_function_keeps_its_name() {
    has(&with_buy("macd = 1"), script::Category::Invalid, "`macd`");
}

#[test]
fn counting_in_a_per_bar_if_stays_small_and_is_the_written_out_sum_bit_for_bit() {
    let bars = daily();
    let counted = "total = 0\nfor i in range(60):\n    if close[i] > open[i]:\n        total += 1\nplot(total)\n";
    let expected = &chart("plot(count(close > open, 60), \"total\")\n", &bars)[0];
    assert_exact("total", &chart(counted, &bars)[0][59..], &expected[59..]);
    let scores: String = (1..=40).map(|i| format!("if close > close[{i}]:\n    score += {i}\nelif close < open[{i}]:\n    score -= volume\nelse:\n    score += 0.1\n")).collect();
    assert!(chart(&format!("score = 0\n{scores}plot(score)\n"), &bars)[0].iter().any(|v| v.is_finite()));
}

#[test]
fn a_shared_step_keeps_negative_zero_and_missing_values_bit_for_bit() {
    let bars = daily();
    for op in ["+", "-", "*", "/"] {
        for start in ["(close - close) * -1", "close - 9000", "shift(close, 40)"] {
            for by in ["0", "-3", "close - open", "shift(open, 90)"] {
                let short = format!("x = {start}\nif close > open:\n    x {op}= {by}\nplot(x)\nplot(1 / x, \"y\")\n");
                let long = format!("a = {start}\nx = a {op} ({by}) if close > open else a\nplot(x)\nplot(1 / x, \"y\")\n");
                if op == "/" && by == "0" {
                    continue;
                }
                for (ours, theirs) in chart(&short, &bars).iter().zip(&chart(&long, &bars)) {
                    assert_exact(&short, ours, theirs);
                }
                for (ours, theirs) in server(&with_buy(&short), &bars).iter().zip(&server(&with_buy(&long), &bars)) {
                    assert_exact(&short, ours, theirs);
                }
            }
        }
    }
}

#[test]
fn the_summary_tells_the_past_of_a_sum_from_the_sum_of_a_past_value() {
    let said = |source: &str| script::summary::summarize_indicator(&drawn(source))[0].text.clone();
    assert_eq!(said("plot((close - open)[1], \"x\")"), "차트에 그리기: 전 봉 (종가 - 시가)");
    assert_eq!(said("plot((close - open)[3], \"x\")"), "차트에 그리기: 3봉 전 (종가 - 시가)");
    assert_eq!(said("plot(close[1] - open, \"x\")"), "차트에 그리기: 전 봉 종가 - 시가");
}
