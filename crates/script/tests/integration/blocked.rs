use crate::support;

use script::{Blocked, Category};
use support::{has, only, with_buy};

fn blocked(source: &str, kind: Blocked, needle: &str) -> script::diagnostic::Diagnostic {
    has(source, Category::Blocked(kind), needle)
}

#[test]
fn import_is_blocked_by_name_at_its_line() {
    let error = blocked(&with_buy("x = 1\nimport os"), Blocked::Import, "`import`는 쓸 수 없습니다");
    assert_eq!((error.span.start.line, error.span.start.col), (2, 1));
    blocked(&with_buy("from math import log"), Blocked::Import, "외부 모듈");
}

#[test]
fn while_is_blocked_and_its_block_is_skipped() {
    let error = only(&with_buy("while True:\n    x = 1\n    y = 2"));
    assert_eq!(error.category, Category::Blocked(Blocked::While));
    assert!(error.message.contains("`while`은 쓸 수 없습니다"), "{}", error.message);
    assert_eq!(error.span.start.line, 1);
}

#[test]
fn recursion_is_blocked_with_its_cycle() {
    let error = blocked(&with_buy("def f(n): return f(n - 1)"), Blocked::Recursion, "`f → f`");
    assert_eq!((error.span.start.line, error.span.start.col), (1, 18));
    let error = blocked(&with_buy("def f(x):\n    return g(x)\n\ndef g(x):\n    return f(x)\n\ny = f(close)"), Blocked::Recursion, "`f → g → f`");
    assert!(error.message.contains("`g`를 거쳐"), "{}", error.message);
    let errors = support::errors(&with_buy("def f(x):\n    return g(x)\n\ndef g(x):\n    return f(x)\n\ny = f(close)"));
    assert_eq!(errors.iter().filter(|e| e.category == Category::Blocked(Blocked::Recursion)).count(), 1, "{}", support::render(&errors));
}

#[test]
fn file_network_and_code_execution_are_blocked() {
    blocked(&with_buy("x = open(\"a.txt\")"), Blocked::Escape, "`open()`은 쓸 수 없습니다");
    blocked(&with_buy("x = eval(\"1\")"), Blocked::Escape, "`eval`은 쓸 수 없습니다");
    blocked(&with_buy("x = exec(\"1\")"), Blocked::Escape, "`exec`");
    blocked(&with_buy("x = close.rolling(5)"), Blocked::Escape, "속성 접근 `.rolling`");
    blocked(&with_buy("x = close.values"), Blocked::Escape, "속성 접근 `.values`");
    blocked(&with_buy("x = __import__(\"os\")"), Blocked::Escape, "`__`로 시작하는 이름");
    blocked(&with_buy("__x = 1"), Blocked::Escape, "`__`로 시작하는 이름");
    blocked(&with_buy("close.mean = 1"), Blocked::Escape, "속성 접근 `.mean`");
    for name in ["compile", "input", "print", "globals", "locals", "vars", "getattr", "setattr", "delattr"] {
        blocked(&with_buy(&format!("x = {name}(close)")), Blocked::Escape, &format!("`{name}`"));
    }
}

#[test]
fn open_without_parentheses_is_the_opening_price() {
    support::compiled("buy(when=close > open)");
}

#[test]
fn negative_shift_is_lookahead_in_both_spellings() {
    let error = blocked(&with_buy("x = shift(close, -1)"), Blocked::Lookahead, "미래참조입니다");
    assert!(error.message.contains("`-1`"), "{}", error.message);
    assert_eq!((error.span.start.line, error.span.start.col), (1, 18));
    blocked(&with_buy("x = close.shift(-2)"), Blocked::Lookahead, "`-2`");
    blocked(&with_buy("x = shift(close, n=-3)"), Blocked::Lookahead, "`-3`");
    blocked(&with_buy("k = param(1, -5, 10)\nx = shift(close, k)"), Blocked::Lookahead, "`-5`");
    blocked(&with_buy("x = shift(close, 2 - 5)"), Blocked::Lookahead, "`-3`");
    support::compiled(&with_buy("x = shift(close, 0) + close.shift(1)"));
}

#[test]
fn syntax_outside_the_subset_reads_differently_from_blocked_syntax() {
    let cases = [
        ("class A:\n    x = 1", "`class`는 전략 코드에서 쓰지 않습니다"),
        ("f = lambda x: x", "`lambda`는 전략 코드에서 쓰지 않습니다"),
        ("try:\n    x = 1\nexcept:\n    x = 2", "`try`는 전략 코드에서 쓰지 않습니다"),
        ("with a:\n    x = 1", "`with`는 전략 코드에서 쓰지 않습니다"),
        ("x = [1, 2]", "리스트"),
        ("x = {1: 2}", "딕셔너리"),
        ("x = close[1]", "shift(x, 1)"),
        ("x = [c for c in y]", "리스트"),
        ("x = sma(c for c in y)", "내포"),
        ("x = close > 1 & close < 2", "`and`를 쓰세요"),
        ("x = close | open", "`or`를 쓰세요"),
        ("x = ~close", "`not`을 쓰세요"),
        ("x += 1", "`x = x + …`"),
        ("a, b = 1, 2", "튜플"),
        ("x = 1; y = 2", "`;`"),
        ("@decorator\ndef f(x):\n    return x", "데코레이터"),
        ("x = f\"{close}\"", "문자열 접두사"),
        ("x = None", "`None`"),
        ("pass", "`pass`"),
        ("x = 1 if close in y else 2", "`in` 비교"),
        ("x = a is b", "`is` 비교"),
        ("x = 1 + \\\n    2", "이어 쓰기"),
        ("def f(*args):\n    return 1", "`*`"),
        ("x: int = 1", "형 표기"),
        ("\"\"\"설명\"\"\"", "docstring"),
    ];
    for (body, needle) in cases {
        has(&with_buy(body), Category::OutsideSubset, needle);
    }
}
