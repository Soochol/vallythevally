use crate::support;

use support::shape;

fn round_trip(source: &str) -> String {
    let formatted = script::format(source).unwrap_or_else(|e| panic!("서식 실패:\n{}\n---\n{source}", support::render(&e)));
    assert_eq!(shape(source), shape(&formatted), "서식 전후 나무가 다릅니다:\n{formatted}");
    let again = script::format(&formatted).unwrap();
    assert_eq!(formatted, again, "서식 맞추기가 두 번째에 바뀌었습니다");
    formatted
}

#[test]
fn formatting_normalises_spacing_and_keeps_parentheses() {
    let formatted = round_trip("x=sma( close,20 )+1\ny = ( close>open )and not(volume==0)\nz=close.shift( 1 )\nbuy( when = x>y , size=size_equal( ) )\n");
    assert_eq!(formatted, "x = sma(close, 20) + 1\ny = (close > open) and not (volume == 0)\nz = close.shift(1)\nbuy(when=x > y, size=size_equal())\n");
}

#[test]
fn formatting_keeps_comments_blank_lines_and_indents_four_spaces() {
    let source = "# 전략\n\n\n\n\ndef up(x, n=5):  # 오름\n  # 길이\n  m = sma(x,n)\n\n  return x>m\nbuy(when=up(close))   # 산다\n# 끝\n";
    let formatted = round_trip(source);
    assert_eq!(formatted, "# 전략\n\n\ndef up(x, n=5):  # 오름\n    # 길이\n    m = sma(x, n)\n\n    return x > m\nbuy(when=up(close))  # 산다\n# 끝\n");
}

#[test]
fn one_line_bodies_and_multi_line_calls_are_unfolded() {
    let formatted = round_trip("def f(x): return x > 1  # 한 줄\nbuy(\n    when=f(close),  # 조건\n    max_positions=5,\n)\n");
    assert_eq!(formatted, "def f(x):\n    return x > 1  # 한 줄\n# 조건\nbuy(when=f(close), max_positions=5)\n");
}

#[test]
fn numbers_strings_and_unary_operators_keep_their_text() {
    let formatted = round_trip("x = -close + - -1 + 1e8 + 100_000 + .5\ny = 'a'\nz = not not True\nw = -2 ** 2\n");
    assert_eq!(formatted, "x = -close + --1 + 1e8 + 100_000 + .5\ny = 'a'\nz = not not True\nw = -2 ** 2\n");
}

#[test]
fn if_and_for_statements_round_trip_with_their_comments() {
    round_trip("if fast:  # 머리\n    x = 1\n# 사이\nelif slow:  # 둘째\n    x = 2\nelse:  # 셋째\n    x = 3\nfor i in range(3):\n    y = i\n");
}

#[test]
fn the_specification_example_round_trips() {
    let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/strategy-python.md")).unwrap();
    let start = spec.find("```python\n").unwrap() + "```python\n".len();
    let end = start + spec[start..].find("```").unwrap();
    let example = &spec[start..end];
    assert_eq!(round_trip(example), example);
}

#[test]
fn holdout_calls_round_trip() {
    assert_eq!(round_trip("buy(when=close>open)\nholdout( 30 )\n"), "buy(when=close > open)\nholdout(30)\n");
    assert_eq!(round_trip("buy(when=close>open)\nholdout( from = \"2023-01-01\" )\n"), "buy(when=close > open)\nholdout(from=\"2023-01-01\")\n");
}
