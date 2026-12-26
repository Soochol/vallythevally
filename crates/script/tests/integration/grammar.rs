use crate::support;

use script::ast::{ExprKind, StmtKind, Trivia};
use script::graph::Ty;
use script::program::{Action, Period, Sizing};
use support::{compiled, with_buy};

fn spec_example() -> String {
    let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/strategy-python.md")).expect("명세 파일");
    let start = spec.find("```python\n").expect("명세 예시") + "```python\n".len();
    let end = start + spec[start..].find("```").expect("예시 끝");
    spec[start..end].to_string()
}

#[test]
fn the_specification_example_compiles_into_every_action() {
    let program = compiled(&spec_example());
    let kinds: Vec<&str> = program
        .actions
        .iter()
        .map(|a| match a.action {
            Action::Strategy { .. } => "strategy",
            Action::Buy { .. } => "buy",
            Action::Sell { .. } => "sell",
            Action::StopLoss { .. } => "stop_loss",
            Action::TakeProfit { .. } => "take_profit",
            Action::TrailingStop { .. } => "trailing_stop",
            Action::TimeStop { .. } => "time_stop",
            Action::Costs { .. } => "costs",
            Action::Plot { .. } => "plot",
            Action::Universe { .. } => "universe",
            Action::AddPosition { .. } => "add_position",
            Action::Rebalance { .. } => "rebalance",
            Action::Fills { .. } => "fills",
            Action::Holdout(_) => "holdout",
        })
        .collect();
    assert_eq!(kinds, ["strategy", "buy", "sell", "stop_loss", "take_profit", "time_stop", "plot"]);
    let Action::Strategy { name, period, start, capital, .. } = &program.actions[0].action else { panic!() };
    assert_eq!((name.as_str(), *period, start.as_deref()), ("60일 신고가 돌파", Period::Day, Some("2016-01-01")));
    assert_eq!(program.graph.constant(*capital), Some(100_000_000.0));
    let names: Vec<_> = program.params.iter().map(|p| (p.name.as_deref(), p.default, p.low, p.high, p.step, p.label.as_deref())).collect();
    assert_eq!(names, [(Some("n"), 60.0, 10.0, 180.0, Some(5.0), Some("신고가 봉 수")), (Some("mult"), 2.0, 1.0, 5.0, Some(0.5), Some("거래대금 배수"))]);
    let Some(Action::Buy { when, rank, size, .. }) = program.buy() else { panic!() };
    assert_eq!(program.graph.ty(*when), Ty::Condition);
    assert_eq!(program.graph.describe(rank.unwrap()), "roc(close, 60)");
    assert_eq!(*size, Sizing::Equal);
}

#[test]
fn every_accepted_expression_form_reads() {
    let source = r#"
a = 1 + 2 - 3 * 4 / 5 // 6 % 7 ** 2
b = -close + +open
c = (close > open) and not (volume == 0) or high >= low
d = 1 < 2 <= 3
e = close if close > open else open
f = True
g = False
h = (((close)))
i = sma(x=close, n=20)
j = close.shift(1)
k = 1e8 + 100_000 + 0.5 + .25 + 2.
l = close != open
"#;
    let module = script::parse(source).unwrap();
    let kinds: Vec<String> = module
        .body
        .iter()
        .map(|s| match &s.kind {
            StmtKind::Assign { target, value } => format!("{}:{}", target.name, kind_name(&value.kind)),
            other => format!("{other:?}"),
        })
        .collect();
    assert_eq!(kinds, ["a:binary", "b:binary", "c:logic", "d:compare", "e:conditional", "f:bool", "g:bool", "h:paren", "i:call", "j:call", "k:binary", "l:compare"]);
}

fn kind_name(kind: &ExprKind) -> &'static str {
    match kind {
        ExprKind::Number { .. } => "number",
        ExprKind::Str { .. } => "str",
        ExprKind::Bool(_) => "bool",
        ExprKind::Name(_) => "name",
        ExprKind::Paren(_) => "paren",
        ExprKind::Unary { .. } => "unary",
        ExprKind::Binary { .. } => "binary",
        ExprKind::Logic { .. } => "logic",
        ExprKind::Compare { .. } => "compare",
        ExprKind::Conditional { .. } => "conditional",
        ExprKind::Call { .. } => "call",
        ExprKind::Attribute { .. } => "attribute",
        ExprKind::Subscript { .. } => "subscript",
    }
}

#[test]
fn operators_follow_python_precedence() {
    let program = compiled("x = 1 + 2 * 3 ** 2\ny = -2 ** 2\nz = close > 1 and close < 2 or not volume > 0\nw = 10 - 4 - 3\nplot(x + y + w, \"x\")\nbuy(when=z)");
    let plot = program.actions.iter().find_map(|a| match &a.action {
        Action::Plot { value, .. } => Some(*value),
        _ => None,
    });
    assert_eq!(program.graph.constant(plot.unwrap()), Some(19.0 - 4.0 + 3.0));
    let first_buy = program.actions.iter().find_map(|a| match &a.action {
        Action::Buy { when, .. } => Some(*when),
        _ => None,
    });
    assert_eq!(program.graph.describe(first_buy.unwrap()), "(((close > 1) and (close < 2)) or (not (volume > 0)))");
}

#[test]
fn def_reads_locals_defaults_named_arguments_and_one_line_bodies() {
    let source = "def band(src, n=20, k=2):\n    mid = sma(src, n)\n    width = k * stdev(src, n)\n    return mid - width\n\ndef up(x): return x > shift(x, 1)\n\nlower = band(close, k=1.5)\nbuy(when=up(close) and close < lower)\n";
    let module = script::parse(source).unwrap();
    let StmtKind::Def(def) = &module.body[0].kind else { panic!() };
    assert_eq!((def.name.name.as_str(), def.params.len(), def.body.len()), ("band", 3, 3));
    let StmtKind::Def(one_line) = &module.body[1].kind else { panic!() };
    assert!(matches!(one_line.body[0].kind, StmtKind::Return(_)));
    compiled(source);
}

#[test]
fn comments_blank_lines_and_parenthesised_line_breaks_are_kept() {
    let source = "# 머리 주석\n\n\n\nn = param(20, 5, 60)  # 길이\nfast = sma(\n    close,\n    n,\n)\n# 끝\n";
    let module = script::parse(source).unwrap();
    assert_eq!(module.body[0].leading, [Trivia::Comment("# 머리 주석".into()), Trivia::Blank, Trivia::Blank]);
    assert_eq!(module.body[0].comment.as_deref(), Some("# 길이"));
    assert_eq!(module.trailing, [Trivia::Comment("# 끝".into())]);
}

#[test]
fn for_and_if_statements_read_and_compile() {
    let source = "for i in range(3):\n    x = close\nif True:\n    y = 1\nelif False:\n    y = 2\nelse:\n    y = 3\n";
    let module = script::parse(source).unwrap();
    assert!(matches!(module.body[0].kind, StmtKind::For { .. }));
    let StmtKind::If { branches, otherwise } = &module.body[1].kind else { panic!() };
    assert_eq!((branches.len(), otherwise.is_some()), (2, true));
    support::compiled(&with_buy(source));
}

#[test]
fn crlf_bom_and_missing_final_newline_read_the_same() {
    let plain = "x = sma(close, 5)\nbuy(when=close > x)";
    let windows = "\u{feff}x = sma(close, 5)\r\nbuy(when=close > x)\r\n";
    assert_eq!(support::shape(plain), support::shape(windows));
}
