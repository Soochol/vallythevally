use crate::support;

use script::exec::{Column, Evaluation};
use script::plan::Plan;
use script::program::{Action, Program};
use support::bars::Synthetic;
use support::{compiled, with_buy};

const VALUES: [(&str, &str); 7] = [
    ("log(0)", "log(close * 0)"),
    ("1e308 * 10", "(close * 0 + 1e308) * 10"),
    ("-1", "close * 0 - 1"),
    ("0", "close * 0"),
    ("0.5", "close * 0 + 0.5"),
    ("4", "close * 0 + 4"),
    ("1e308", "close * 0 + 1e308"),
];

fn plotted(program: &Program) -> script::graph::ExprId {
    program.actions.iter().find_map(|a| match a.action { Action::Plot { value, .. } => Some(value), _ => None }).expect("plot이 없습니다")
}

fn at_run_time(expression: &str) -> f64 {
    let program = compiled(&with_buy(&format!("plot({expression}, \"y\")")));
    let bars = Synthetic::new(3, 3);
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
    evaluation.run().unwrap();
    match evaluation.column(plotted(&program)).unwrap() {
        Column::Series(values) => values[2],
        Column::Condition(values) => f64::from(u8::from(values[2])),
        other => panic!("계열이 아닙니다: {other:?}"),
    }
}

fn when_folded(expression: &str) -> f64 {
    let program = compiled(&with_buy(&format!("plot({expression}, \"y\")")));
    program.graph.constant(plotted(&program)).unwrap_or_else(|| panic!("접히지 않았습니다: {expression}"))
}

fn assert_same(constant: &str, series: &str) {
    let (folded, run) = (when_folded(constant), at_run_time(series));
    assert!(folded.to_bits() == run.to_bits() || (folded.is_nan() && run.is_nan()) || (folded == 0.0 && run == 0.0), "`{constant}`: 접은 값 {folded}, 실행 값 {run}");
}

fn unary(write: impl Fn(&str) -> String) {
    for (constant, series) in VALUES {
        assert_same(&write(constant), &write(series));
    }
}

fn binary(write: impl Fn(&str, &str) -> String) {
    for (a, a_series) in VALUES {
        for (b, b_series) in VALUES {
            assert_same(&write(a, b), &write(a_series, b_series));
        }
    }
}

#[test]
fn folded_log_matches_the_run_time() {
    unary(|x| format!("log({x})"));
}

#[test]
fn folded_sqrt_matches_the_run_time() {
    unary(|x| format!("sqrt({x})"));
}

#[test]
fn folded_min_matches_the_run_time() {
    binary(|a, b| format!("min({a}, {b})"));
}

#[test]
fn folded_max_matches_the_run_time() {
    binary(|a, b| format!("max({a}, {b})"));
}

#[test]
fn folded_round_matches_the_run_time() {
    unary(|x| format!("round({x})"));
    unary(|x| format!("round({x}, 10)"));
}

#[test]
fn folded_arithmetic_matches_the_run_time() {
    for op in ["+", "-", "*", "**"] {
        binary(|a, b| format!("({a}) {op} ({b})"));
    }
    for op in ["/", "//", "%"] {
        for (b, b_series) in VALUES.into_iter().filter(|(b, _)| *b != "0") {
            unary(|a| format!("({a}) {op} ({})", if a.contains("close") { b_series } else { b }));
        }
    }
}

#[test]
fn folded_comparisons_match_the_run_time() {
    for op in ["<", "<=", ">", ">=", "==", "!="] {
        binary(|a, b| format!("1 if ({a}) {op} ({b}) else 0"));
    }
}

#[test]
fn an_if_statement_on_a_missing_constant_takes_the_else_branch() {
    for op in ["<", "<=", ">", ">=", "==", "!="] {
        for test in [format!("0.5 {op} x"), format!("x {op} 0.5"), format!("x {op} x")] {
            let program = compiled(&with_buy(&format!("x = log(0)\ny = close\nif {test}:\n    y = 1\nelse:\n    y = 2\nplot(y, \"y\")")));
            assert_eq!(program.graph.constant(plotted(&program)), Some(2.0), "`if {test}:`");
        }
    }
}
