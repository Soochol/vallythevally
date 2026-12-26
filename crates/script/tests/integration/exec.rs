use crate::support;

use script::builtins::Builtin;
use script::exec::{Column, Evaluation, ExecError};
use script::graph::ParamId;
use script::plan::Plan;
use script::program::Action;
use support::bars::{Synthetic, series};
use support::compiled;

fn same(a: &Column, b: &Column) -> bool {
    match (a, b) {
        (Column::Series(x), Column::Series(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| (p.is_nan() && q.is_nan()) || p.to_bits() == q.to_bits()),
        _ => a == b,
    }
}

fn prefix_equal(a: &Column, b: &Column, keep: usize) -> bool {
    match (a, b) {
        (Column::Series(x), Column::Series(y)) => x[..keep].iter().zip(&y[..keep]).all(|(p, q)| (p.is_nan() && q.is_nan()) || p.to_bits() == q.to_bits()),
        (Column::Condition(x), Column::Condition(y)) => x[..keep] == y[..keep],
        _ => a == b,
    }
}

fn every_builtin() -> Vec<String> {
    let mut exprs: Vec<String> = Builtin::all()
        .filter(|b| !b.is_cross_sectional())
        .map(|b| match b {
            Builtin::TrueRange | Builtin::StochK | Builtin::StochD | Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanA | Builtin::IchimokuSpanB | Builtin::Atr => format!("{}()", b.name()),
            Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist | Builtin::Abs | Builtin::Log | Builtin::Sqrt | Builtin::Round | Builtin::Cum => format!("{}(close)", b.name()),
            Builtin::Rsi => "rsi(close)".to_string(),
            Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => format!("{}(close)", b.name()),
            Builtin::CrossUp | Builtin::CrossDown | Builtin::Min | Builtin::Max => format!("{}(sma(close, 5), sma(close, 20))", b.name()),
            Builtin::Count => "count(close > open, 10)".to_string(),
            Builtin::BarsSince => "bars_since(volume == 0)".to_string(),
            Builtin::Defined => "defined(sma(close, 30))".to_string(),
            Builtin::Rising | Builtin::Falling => format!("{}(close, 2)", b.name()),
            other => format!("{}(close, 10)", other.name()),
        })
        .collect();
    exprs.push("(close - lowest(low, 20)) / (highest(high, 20) - lowest(low, 20)) if volume > 0 else -1".to_string());
    exprs
}

fn every_builtin_program() -> script::Program {
    let exprs = every_builtin();
    assert_eq!(exprs.len(), Builtin::all().filter(|b| !b.is_cross_sectional()).count() + 1);
    let body: String = exprs.iter().enumerate().map(|(i, e)| format!("v{i} = {e}\n")).collect();
    let condition = exprs.iter().enumerate().map(|(i, e)| if e.starts_with("cross") || e.starts_with("rising") || e.starts_with("falling") || e.starts_with("defined") { format!("v{i}") } else { format!("v{i} > 0") }).collect::<Vec<_>>().join(" or ");
    compiled(&format!("{body}buy(when={condition})\n"))
}

#[test]
fn every_builtin_ignores_bars_after_the_one_it_answers_for() {
    let original = Synthetic::new(1_200, 0xfeed);
    let program = every_builtin_program();
    let plan = Plan::new(&program);
    let mut base = Evaluation::new(&program, &plan, original.bars());
    base.run().unwrap();
    for (keep, seed) in [(1usize, 3u64), (30, 5), (257, 7), (600, 11), (1_199, 13)] {
        let changed = original.with_new_future(keep, seed);
        assert_ne!(changed.close[keep..], original.close[keep..]);
        let mut other = Evaluation::new(&program, &plan, changed.bars());
        other.run().unwrap();
        for &id in plan.order() {
            let (a, b) = (base.column(id).unwrap(), other.column(id).unwrap());
            assert!(prefix_equal(a, b, keep), "{}: 봉 {keep} 뒤를 바꾸자 앞의 값이 바뀌었습니다", program.graph.describe(id));
        }
    }
}

#[test]
fn identical_expressions_are_computed_once() {
    let bars = Synthetic::new(500, 21);
    let program = compiled("a = sma(close, 20)\nb = sma(close, 20)\ndef avg(x):\n    return sma(x, 20)\n\nbuy(when=a > b or avg(close) > sma(close, 20))\n");
    let plan = Plan::new(&program);
    let sma_nodes = plan.order().iter().filter(|id| program.graph.describe(**id) == "sma(close, 20)").count();
    assert_eq!(sma_nodes, 1);
    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    assert_eq!(evaluation.run().unwrap(), plan.order().len());
    assert_eq!(plan.order().len(), 6);
    assert_eq!(evaluation.run().unwrap(), 0);
}

#[test]
fn changing_one_param_recomputes_only_its_dependents() {
    let bars = Synthetic::new(800, 33);
    let source = "fast_n = param(5, 2, 30)\nslow_n = param(20, 10, 120)\nfast = sma(close, fast_n)\nslow = sma(close, slow_n)\ncalm = rsi(close, 14) < 70\nbuy(when=cross_up(fast, slow) and calm)\nplot(slow, \"느린 선\")\n";
    let program = compiled(source);
    let plan = Plan::new(&program);
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    let fast_dependents: Vec<String> = plan.dependents(ParamId(0)).map(|id| program.graph.describe(id)).collect();
    assert_eq!(fast_dependents, ["param#0", "sma(close, param#0)", "cross_up(sma(close, param#0), sma(close, param#1))", "(cross_up(sma(close, param#0), sma(close, param#1)) and (rsi(close, 14) < 70))"]);
    let calm = plan.order().iter().copied().find(|id| program.graph.describe(*id) == "(rsi(close, 14) < 70)").unwrap();
    assert!(plan.depends_on(calm).is_empty());
    assert_eq!(plan.depends_on(*when).ids().collect::<Vec<_>>(), [ParamId(0), ParamId(1)]);

    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    evaluation.run().unwrap();
    let calm_before = evaluation.column(calm).unwrap().clone();
    evaluation.set_param(ParamId(0), 8.0).unwrap();
    assert_eq!(evaluation.run().unwrap(), 4);
    assert!(same(evaluation.column(calm).unwrap(), &calm_before));
    evaluation.set_param(ParamId(0), 8.0).unwrap();
    assert_eq!(evaluation.run().unwrap(), 0);

    let rewritten = compiled(&source.replace("param(5, 2, 30)", "param(8, 2, 30)"));
    let rewritten_plan = Plan::new(&rewritten);
    let mut fresh = Evaluation::new(&rewritten, &rewritten_plan, bars.bars());
    fresh.run().unwrap();
    let Some(Action::Buy { when: fresh_when, .. }) = rewritten.buy() else { panic!() };
    assert!(same(evaluation.column(*when).unwrap(), fresh.column(*fresh_when).unwrap()));
}

#[test]
fn params_outside_their_range_or_lengths_that_become_invalid_are_errors() {
    let bars = Synthetic::new(100, 5);
    let program = compiled("n = param(10, 2, 30)\nm = param(1, 0, 2)\nbuy(when=sma(close, n - m * 5) > 0)\n");
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    assert!(matches!(evaluation.set_param(ParamId(0), 31.0), Err(ExecError::ParamOutOfRange { .. })));
    evaluation.set_param(ParamId(0), 2.0).unwrap();
    let error = evaluation.run().unwrap_err();
    assert_eq!(error, ExecError::BadLength { function: "sma", value: -3.0 });
    assert!(error.to_string().contains("`sma`의 봉 수는"), "{error}");
}

#[test]
fn execution_errors_take_the_particle_of_the_number() {
    for (error, message) in [
        (ExecError::ParamOutOfRange { param: ParamId(0), value: 31.0, low: 10.0, high: 30.0 }, "`param` 0의 값 31이 최소 10과 최대 30 사이가 아닙니다."),
        (ExecError::ParamOutOfRange { param: ParamId(0), value: 32.0, low: 2.0, high: 30.0 }, "`param` 0의 값 32가 최소 2와 최대 30 사이가 아닙니다."),
        (ExecError::CrossSection("rank_pct"), "`rank_pct`는 모든 종목을 함께 봐야 하는 횡단면 계산이라 종목 하나로는 계산할 수 없습니다."),
        (ExecError::CrossSection("column"), "`column`은 모든 종목을 함께 봐야 하는 횡단면 계산이라 종목 하나로는 계산할 수 없습니다."),
        (ExecError::UnknownParam(ParamId(1)), "`param` 1이 없습니다."),
        (ExecError::UnknownParam(ParamId(2)), "`param` 2가 없습니다."),
        (ExecError::LengthMismatch { field: "open", len: 1, expected: 10 }, "봉 열 `open`의 길이가 1인데 10이어야 합니다."),
        (ExecError::LengthMismatch { field: "open", len: 1, expected: 5 }, "봉 열 `open`의 길이가 1인데 5여야 합니다."),
    ] {
        assert_eq!(error.to_string(), message);
    }
}

#[test]
fn constant_branches_and_scalars_broadcast_over_bars() {
    let bars = Synthetic::new(50, 9);
    let doubled = series("close * 2 if 1 > 0 else close", &bars);
    assert!(doubled.iter().zip(&bars.close).all(|(d, c)| *d == c * 2.0));
    let shifted = series("shift(close, 2 + 1)", &bars);
    assert!(shifted[..3].iter().all(|v| v.is_nan()) && shifted[3] == bars.close[0]);
}

#[test]
fn empty_bars_run_without_panicking() {
    let bars = Synthetic::new(0, 1);
    let program = every_builtin_program();
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    evaluation.run().unwrap();
}
