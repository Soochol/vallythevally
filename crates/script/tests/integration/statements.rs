use crate::support;

use script::Category;
use script::exec::{Column, Evaluation};
use script::graph::ParamId;
use script::plan::Plan;
use script::program::Action;
use support::bars::Synthetic;
use support::{compiled, has, only};

fn buy_condition(source: &str) -> String {
    let program = compiled(source);
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!("buy가 없습니다") };
    program.graph.describe(*when)
}

#[test]
fn a_constant_for_loop_unrolls_into_the_same_expression_as_writing_it_out() {
    let looped = buy_condition("total = close * 0\nfor i in range(1, 4):\n    total = total + sma(close, i * 5)\nbuy(when=total > close * 3)\n");
    let written = buy_condition("total = close * 0 + sma(close, 1 * 5) + sma(close, 2 * 5) + sma(close, 3 * 5)\nbuy(when=total > close * 3)\n");
    assert_eq!(looped, written);
    let backwards = buy_condition("s = close * 0\nfor k in range(6, 0, -2):\n    s = s + shift(close, k)\nbuy(when=s > 0)\n");
    assert_eq!(backwards, buy_condition("s = close * 0 + shift(close, 6) + shift(close, 4) + shift(close, 2)\nbuy(when=s > 0)\n"));
    let nested = buy_condition("c = close > 0\nfor a in range(2):\n    for b in range(2):\n        c = c and shift(close, a + b) > 0\nbuy(when=c)\n");
    assert_eq!(nested, buy_condition("c = close > 0 and shift(close, 0 + 0) > 0 and shift(close, 0 + 1) > 0 and shift(close, 1 + 0) > 0 and shift(close, 1 + 1) > 0\nbuy(when=c)\n"));
}

#[test]
fn a_loop_inside_a_function_unrolls_at_each_call() {
    let looped = buy_condition("def average(n):\n    s = close * 0\n    for i in range(n):\n        s = s + shift(close, i)\n    return s / n\nbuy(when=close > average(3))\n");
    assert_eq!(looped, buy_condition("buy(when=close > (close * 0 + shift(close, 0) + shift(close, 1) + shift(close, 2)) / 3)\n"));
}

#[test]
fn a_loop_count_must_be_a_constant_and_stays_within_the_limit() {
    let error = has("n = param(5, 1, 10)\nfor i in range(n):\n    x = i\nbuy(when=close > open)\n", Category::Invalid, "`range`의 인수는 `param`이 아닌 상수여야 합니다");
    assert_eq!((error.span.start.line, error.span.start.col), (2, 16));
    let error = only("x = 0\nfor i in range(300):\n    x = x + i\nbuy(when=close > x)\n");
    assert_eq!((error.category, error.message.as_str()), (Category::Limit, "한도를 넘었습니다: `for` 펼친 횟수 합 300 / 256"));
    let error = only("x = 0\nfor i in range(200):\n    x = x + i\nfor j in range(100):\n    x = x + j\nbuy(when=close > x)\n");
    assert_eq!(error.message, "한도를 넘었습니다: `for` 펼친 횟수 합 300 / 256");
    has("for c in close:\n    x = c\nbuy(when=close > open)\n", Category::OutsideSubset, "`for`는 `range(상수)`만 돕니다");
    has("x = 0\nfor i in range(1, 5, 0):\n    x = i\nbuy(when=close > x)\n", Category::Invalid, "간격은 0일 수 없습니다");
}

#[test]
fn a_constant_if_keeps_only_the_chosen_branch() {
    let source = "fast = 5\nif fast > 10:\n    line = sma(close, 50)\nelif fast > 3:\n    line = sma(close, 20)\nelse:\n    line = sma(close, 5)\nbuy(when=close > line)\n";
    assert_eq!(buy_condition(source), buy_condition("buy(when=close > sma(close, 20))\n"));
    assert_eq!(buy_condition("if False:\n    stop_loss(5)\nbuy(when=close > open)\n"), buy_condition("buy(when=close > open)\n"));
    let program = compiled("if True:\n    stop_loss(5)\nbuy(when=close > open)\n");
    assert!(program.actions.iter().any(|a| matches!(a.action, Action::StopLoss { .. })), "상수 참 갈래의 전략 함수는 부른다");
}

#[test]
fn an_if_on_a_param_picks_the_branch_value_at_run_time() {
    let program = compiled("p = param(5, 1, 10)\nif p > 5:\n    line = sma(close, 20)\nelse:\n    line = sma(close, 5)\nplot(line, \"선\")\nbuy(when=close > line)\n");
    let plotted = program.actions.iter().find_map(|a| match a.action { Action::Plot { value, .. } => Some(value), _ => None }).unwrap();
    let reference = compiled("plot(sma(close, 5), \"a\")\nplot(sma(close, 20), \"b\")\nbuy(when=close > open)\n");
    let bars = Synthetic::new(80, 3);
    let column = |program: &script::Program, id, value: Option<f64>| {
        let plan = Plan::new(program);
        let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
        if let Some(value) = value {
            evaluation.set_param(ParamId(0), value).unwrap();
        }
        evaluation.run().unwrap();
        evaluation.column(id).cloned().unwrap()
    };
    let plots: Vec<_> = reference.actions.iter().filter_map(|a| match a.action { Action::Plot { value, .. } => Some(value), _ => None }).collect();
    let (five, twenty) = (column(&reference, plots[0], None), column(&reference, plots[1], None));
    let bits = |c: &Column| match c { Column::Series(v) => v.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), other => panic!("{other:?}") };
    assert_eq!(bits(&column(&program, plotted, None)), bits(&five), "기본값 5는 else 갈래");
    assert_eq!(bits(&column(&program, plotted, Some(8.0))), bits(&twenty), "param을 8로 바꾸면 if 갈래");
}

#[test]
fn an_if_on_a_param_must_assign_in_every_branch_and_cannot_call_strategy_functions() {
    has("p = param(5, 1, 10)\nif p > 5:\n    extra = sma(close, 20)\nbuy(when=close > open)\n", Category::Invalid, "`extra`는 `param`에 따라 갈리는 `if`의 일부 갈래에서만 대입됩니다");
    has("p = param(5, 1, 10)\nif p > 5:\n    stop_loss(5)\nbuy(when=close > open)\n", Category::Invalid, "`param`에 따라 갈리는 `if` 안에서는 전략 함수를 부를 수 없습니다");
    let error = has("if close > open:\n    x = 1\nbuy(when=close > open)\n", Category::Invalid, "`if` 문장의 조건은 숫자·`param`으로 정해지는 참거짓이어야 하는데 참거짓 계열(`close > open`)입니다.");
    assert!(error.message.ends_with("봉마다 달라지는 조건은 `a if 조건 else b` 식으로 쓰세요."), "{}", error.message);
    has("n = 3\nif n:\n    x = 1\nbuy(when=close > open)\n", Category::Invalid, "참거짓이어야 하는데 숫자(`n`)입니다");
    has("for i in range(2):\n    def f():\n        return close\nbuy(when=close > open)\n", Category::OutsideSubset, "함수를 만드는 문법은 전략 코드에서 쓰지 않습니다");
    has("def f():\n    for i in range(2):\n        return close\n    return open\nbuy(when=close > f())\n", Category::Invalid, "`return`은 함수 끝에 하나만 씁니다");
}
