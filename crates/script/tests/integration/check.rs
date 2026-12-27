use crate::support;

use script::graph::Ty;
use script::program::{Action, FillAt};
use script::{Blocked, Category};
use support::{compiled, has, only, with_buy};

fn buy_condition(source: &str) -> String {
    let program = compiled(source);
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!("buy가 없습니다") };
    program.graph.describe(*when)
}

#[test]
fn unknown_names_point_at_the_name_and_suggest_a_builtin() {
    let error = only(&with_buy("x = smaa(close, 20)"));
    assert_eq!(error.category, Category::Invalid);
    assert_eq!(error.message, "`smaa`라는 이름이 없습니다. `sma`를 뜻했나요?");
    assert_eq!((error.span.start.line, error.span.start.col), (1, 5));
    let error = only(&with_buy("x = closee > 1"));
    assert!(error.message.contains("`close`를 뜻했나요"), "{}", error.message);
    let error = only(&with_buy("x = qqqqqq"));
    assert_eq!(error.message, "`qqqqqq`라는 이름이 없습니다.");
}

#[test]
fn argument_count_names_and_duplicates_are_checked() {
    let error = only(&with_buy("x = sma(close, 20, 3)"));
    assert_eq!(error.message, "`sma`는 인수 2개를 받는데 3개가 왔습니다.");
    let error = only(&with_buy("x = sma(close)"));
    assert_eq!(error.message, "`sma`에 `n` 인수가 없습니다.");
    let error = only(&with_buy("x = sma(close, length=20)"));
    assert_eq!(error.message, "`sma`에는 `length`라는 인수가 없습니다. 받는 인수: `x`, `n`");
    let error = only(&with_buy("x = sma(close, 20, n=5)"));
    assert_eq!(error.message, "`n` 인수를 두 번 줬습니다.");
    let error = only(&with_buy("x = close.shift(1, 2)"));
    assert!(error.message.contains("`.shift`는 인수 1개를 받는데 2개"), "{}", error.message);
    let error = only("buy(close > open)");
    assert!(error.message.contains("이름 있는 인수로만 받습니다"), "{}", error.message);
}

#[test]
fn argument_messages_match_the_particle_to_the_name() {
    for (code, message) in [
        ("x = sma(close, 0)", "`sma`의 `n`은 1 이상 5000 이하의 정수여야 합니다: 0"),
        ("x = sma(close > open, 5)", "`sma`의 `x`는 숫자여야 하는데 참거짓 계열(`close > open`)입니다."),
        ("costs(commission=101)", "`costs`의 `commission`은 0 이상 100 이하여야 합니다: 101"),
        ("costs(slippage=101)", "`costs`의 `slippage`는 0 이상 100 이하여야 합니다: 101"),
        ("costs(tax=close)", "`costs`의 `tax`는 숫자여야 하는데 숫자 계열(`close`)입니다."),
        ("time_stop(1 / 3)", "`time_stop`의 `bars`는 1 이상 5000 이하의 정수여야 합니다"),
        ("x = not close", "`not`의 대상은 참거짓이어야 하는데 숫자 계열(`close`)입니다."),
    ] {
        has(&with_buy(code), Category::Invalid, message);
    }
    has("buy(when=close > open, max_positions=0)", Category::Invalid, "`buy`의 `max_positions`는 1 이상");
    has("buy(when=close > open, size=1.5)", Category::Invalid, "`buy`의 `size`는 0 초과");
    has("buy(when=close > open)\nstop_loss(0)", Category::Invalid, "`stop_loss`의 `pct`는 0 초과");
}

#[test]
fn numbers_and_parentheses_take_the_particle_of_the_word_before() {
    for (code, message) in [
        ("n = param(5, 10, 1)", "`param`의 최소 10은 최대 1보다 작아야 합니다."),
        ("n = param(5, 5, 1)", "`param`의 최소 5는 최대 1보다 작아야 합니다."),
        ("n = param(200, 10, 180)", "`param`의 기본값 200은 최소 10과 최대 180 사이여야 합니다."),
        ("n = param(2, 5, 180)", "`param`의 기본값 2는 최소 5와 최대 180 사이여야 합니다."),
        ("x = rsi(close, close)", "`rsi`의 `n`은 숫자여야 하는데 숫자 계열(`close`)이 왔습니다."),
        ("x = rsi(close, close > open)", "`rsi`의 `n`은 숫자여야 하는데 참거짓 계열(`close > open`)이 왔습니다."),
        ("x = rsi(close, 1 > 2)", "`rsi`의 `n`은 숫자여야 하는데 참거짓(`1 > 2`)이 왔습니다."),
    ] {
        assert_eq!(only(&with_buy(code)).message, message);
    }
    for (code, message) in [("x = shift(close, -1)", "`-1`은 아직 오지 않은 봉"), ("x = shift(close, -2)", "`-2`는 아직 오지 않은 봉")] {
        has(&with_buy(code), Category::Blocked(Blocked::Lookahead), message);
    }
    for (code, message) in [
        ("x = 1e999", "숫자 `1e999`가 너무 큽니다."),
        ("x = 1e1000", "숫자 `1e1000`이 너무 큽니다."),
        ("x = 1x2", "숫자 `1x2`를 읽을 수 없습니다."),
        ("x = 1x3", "숫자 `1x3`을 읽을 수 없습니다."),
    ] {
        has(&with_buy(code), Category::Syntax, message);
    }
}

#[test]
fn names_and_type_names_take_their_own_particle() {
    for (code, at, message) in [
        ("holdout(100)", (1, 9), "`holdout`의 `pct`는 0 초과 100 미만이어야 합니다: 100"),
        ("x = open.foo", (1, 10), "속성 접근 `.foo`는 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x = open.mean", (1, 10), "속성 접근 `.mean`은 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x = open.foo()", (1, 10), "속성 접근 `.foo`는 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x = open.mean()", (1, 10), "속성 접근 `.mean`은 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x = close.rolling(5)", (1, 11), "속성 접근 `.rolling`은 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x = close.volume", (1, 11), "속성 접근 `.volume`은 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x.foo = 1", (1, 3), "속성 접근 `.foo`는 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("x.mean = 1", (1, 3), "속성 접근 `.mean`은 쓸 수 없습니다. `.shift(n)`만 받습니다."),
        ("def f(n, n):\n    return n", (1, 10), "매개변수 `n`을 두 번 썼습니다."),
        ("def f(x, x):\n    return x", (1, 10), "매개변수 `x`를 두 번 썼습니다."),
        ("x = close if close > open else close > open", (1, 5), "조건식의 두 값은 형이 같아야 하는데 숫자 계열과 참거짓 계열입니다."),
        ("x = 1 if close > open else 1 > 2", (1, 5), "조건식의 두 값은 형이 같아야 하는데 숫자와 참거짓입니다."),
        ("x = 1 > 2 if close > open else 1", (1, 5), "조건식의 두 값은 형이 같아야 하는데 참거짓과 숫자입니다."),
        ("x = qqqqqn", (1, 5), "`qqqqqn`이라는 이름이 없습니다."),
        ("x = nz(close)", (1, 5), "`nz`라는 이름이 없습니다."),
        ("x = qqqqqq", (1, 5), "`qqqqqq`라는 이름이 없습니다."),
        ("x = opeb", (1, 5), "`opeb`라는 이름이 없습니다. `open`을 뜻했나요?"),
        ("x = smaa(close, 5)", (1, 5), "`smaa`라는 이름이 없습니다. `sma`를 뜻했나요?"),
        ("x = sma(close, len=5)", (1, 16), "`sma`에는 `len`이라는 인수가 없습니다. 받는 인수: `x`, `n`"),
        ("x = sma(close, size=5)", (1, 16), "`sma`에는 `size`라는 인수가 없습니다. 받는 인수: `x`, `n`"),
        ("x = tf(\"1W\", len=close)", (1, 14), "`tf`에는 `len`이라는 인수가 없습니다. 받는 인수: `period`, `x`"),
        ("def f(x=1):\n    return x\ny = f(len=close)", (3, 7), "`f`에는 `len`이라는 인수가 없습니다."),
        ("strategy(\"월\", period=\"1M\")\nx = tf(\"1M\", close)", (2, 5), "`tf`의 봉 주기 \"1M\"은 전략 봉 주기 \"1M\"보다 길어야 합니다."),
        ("strategy(1)", (1, 10), "`strategy`의 `name`은 문자열이어야 합니다."),
        ("sell(when=close > open, label=1)", (1, 31), "`sell`의 `label`은 문자열이어야 합니다."),
        ("fills(price_limits=1)", (1, 20), "`fills`의 `price_limits`는 `True`나 `False`입니다."),
        ("x = None", (1, 5), "`None`은 전략 코드에서 쓰지 않습니다. 값이 없는 칸은 결측으로 처리됩니다."),
        ("global x", (1, 1), "`global`은 전략 코드에서 쓰지 않습니다. 함수는 값을 `return`으로 돌려주세요."),
        ("x = in", (1, 5), "여기에 `in`이 올 수 없습니다."),
        ("x = if", (1, 5), "여기에 `if`가 올 수 없습니다."),
        ("x = f\"a\"", (1, 5), "문자열 접두사 `f`는 전략 코드에서 쓰지 않습니다. 문자열은 `\"…\"`로 씁니다."),
    ] {
        let errors = support::errors(&with_buy(code));
        let error = &errors[0];
        assert_eq!((error.message.as_str(), (error.span.start.line, error.span.start.col)), (message, at), "{code}");
    }
    assert_eq!(only("buy(when=close > open, max_positions=close)").message, "`buy`의 `max_positions`는 숫자여야 하는데 숫자 계열(`close`)입니다.");
    for (code, message) in [
        ("def f(x):\n    return run(x)\n\ndef run(x):\n    return f(x)\n\ny = f(close)", "`run`을 거쳐"),
        ("def f(x):\n    return g(x)\n\ndef g(x):\n    return f(x)\n\ny = f(close)", "`g`를 거쳐"),
    ] {
        has(&with_buy(code), Category::Blocked(Blocked::Recursion), message);
    }
}

#[test]
fn types_are_checked_with_the_offending_text() {
    let error = only(&with_buy("x = rsi(close, close)"));
    assert_eq!(error.message, "`rsi`의 `n`은 숫자여야 하는데 숫자 계열(`close`)이 왔습니다.");
    let error = has(&with_buy("x = close and open"), Category::Invalid, "왼쪽");
    assert_eq!(error.message, "`and`의 왼쪽은 참거짓이어야 하는데 숫자 계열(`close`)입니다.");
    let error = only(&with_buy("x = (close > open) + 1"));
    assert!(error.message.starts_with("`+`의 왼쪽은 숫자여야 하는데 참거짓 계열"), "{}", error.message);
    let error = only(&with_buy("x = close if close else open"));
    assert!(error.message.starts_with("조건식의 조건은 참거짓이어야"), "{}", error.message);
    let error = only(&with_buy("x = close if close > open else close > open"));
    assert!(error.message.contains("형이 같아야"), "{}", error.message);
    let error = only(&with_buy("x = sma(close, 0)"));
    assert_eq!(error.message, "`sma`의 `n`은 1 이상 5000 이하의 정수여야 합니다: 0");
    let error = only(&with_buy("x = sma(close, 2.5)"));
    assert!(error.message.ends_with(": 2.5"), "{}", error.message);
    let error = only(&with_buy("x = \"a\" + close"));
    assert_eq!(error.category, Category::OutsideSubset);
    let error = only(&with_buy("x = close / 0"));
    assert_eq!(error.message, "0으로 나눌 수 없습니다.");
    let error = only("buy(when=close)");
    assert!(error.message.starts_with("`buy`의 `when`은 참거짓이어야"), "{}", error.message);
}

#[test]
fn errors_are_collected_across_lines_in_order() {
    let errors = support::errors("a = smaa(close, 5)\nb = rsi(close, close)\nimport os\nbuy(when=close > open)\n");
    assert_eq!(errors.len(), 1, "{}", support::render(&errors));
    let errors = support::errors("a = smaa(close, 5)\nb = rsi(close, close)\nc = qqq + 1\nbuy(when=a > b)\n");
    let lines: Vec<u32> = errors.iter().map(|e| e.span.start.line).collect();
    assert_eq!(lines, [1, 2, 3], "{}", support::render(&errors));
}

#[test]
fn a_failed_variable_does_not_cascade_into_more_errors() {
    let errors = support::errors("a = smaa(close, 5)\nb = a + 1\nbuy(when=b > a)\n");
    assert_eq!(errors.len(), 1, "{}", support::render(&errors));
}

#[test]
fn limits_report_the_name_value_and_limit() {
    let big = "x = 1\n".repeat(2_001);
    let error = only(&big);
    assert_eq!((error.category, error.message.as_str()), (Category::Limit, "한도를 넘었습니다: 줄 수 2001 / 2000"));
    let huge = format!("x = 1  # {}\n", "a".repeat(70_000));
    let error = only(&huge);
    assert!(error.message.starts_with("한도를 넘었습니다: 코드 크기"), "{}", error.message);
    let deep = format!("x = {}1{}", "(".repeat(33), ")".repeat(33));
    has(&with_buy(&deep), Category::Limit, "괄호 깊이 33 / 32");
    let params: String = (0..33).map(|i| format!("p{i} = param(1, 0, 2)\n")).collect();
    let error = only(&with_buy(&params));
    assert_eq!(error.message, "한도를 넘었습니다: `param` 수 33 / 32");
    assert_eq!(error.span.start.line, 33);
    let plots: String = (0..17).map(|i| format!("plot(sma(close, {}), \"p\")\n", i + 1)).collect();
    has(&with_buy(&plots), Category::Limit, "`plot` 수 17 / 16");
    let mut chain = String::from("x = close\n");
    for _ in 0..16 {
        chain.push_str("x = x + x\n");
    }
    chain.push_str("buy(when=x > 0)\n");
    has(&chain, Category::Limit, "펼친 뒤 식 마디 수");
    let series: String = (1..=520).map(|i| format!("s{i} = sma(close, {i})\n")).collect();
    has(&with_buy(&series), Category::Limit, "서로 다른 계열 식 수 513 / 512");
    let unary = format!("x = {}1", "-".repeat(300));
    has(&with_buy(&unary), Category::Limit, "식 깊이");
    let long = format!("x = 1{}", " + 1".repeat(300));
    has(&with_buy(&long), Category::Limit, "식 깊이");
}

#[test]
fn def_expansion_equals_the_hand_expanded_expression() {
    let with_def = "def breakout(length):\n    top = highest(high, length)\n    return close > shift(top, 1)\n\nbuy(when=breakout(60) and breakout(length=20))\n";
    let by_hand = "buy(when=close > shift(highest(high, 60), 1) and close > shift(highest(high, 20), 1))\n";
    assert_eq!(buy_condition(with_def), buy_condition(by_hand));
    assert_eq!(buy_condition(with_def), "((close > shift(highest(high, 60), 1)) and (close > shift(highest(high, 20), 1)))");
}

#[test]
fn def_sees_globals_at_call_time_and_its_defaults() {
    let source = "def above(x, n=5):\n    return x > sma(x, n) * mult\n\nmult = 2\nbuy(when=above(close))\n";
    assert_eq!(buy_condition(source), "(close > (sma(close, 5) * 2))");
    let nested = "def mid(x, n):\n    return sma(x, n)\n\ndef cross(x):\n    return cross_up(mid(x, 5), mid(x, 20))\n\nbuy(when=cross(close))\n";
    assert_eq!(buy_condition(nested), "cross_up(sma(close, 5), sma(close, 20))");
}

#[test]
fn def_errors_are_reported_once_and_structure_is_checked() {
    let errors = support::errors("def f(x):\n    return smaa(x, 5)\n\na = f(close)\nb = f(open)\nbuy(when=a > b)\n");
    assert_eq!(errors.len(), 1, "{}", support::render(&errors));
    has(&with_buy("def f(x):\n    y = x"), Category::Invalid, "`return`이 없습니다");
    has(&with_buy("def f(x):\n    buy(when=x > 1)\n    return x"), Category::Invalid, "함수 안에서는 `buy`를 부를 수 없습니다");
    has(&with_buy("def f(x):\n    return x\n    y = 1"), Category::Invalid, "`return` 뒤의 문장");
    has(&with_buy("def f(x):\n    def g(y):\n        return y\n    return x"), Category::OutsideSubset, "함수 안에 함수");
    has(&with_buy("def f(x):\n    return param(1, 0, 2)\n\ny = f(1)"), Category::Invalid, "`param`은 함수 안에서 쓸 수 없습니다");
    has(&with_buy("y = f(1)\ndef f(x):\n    return x"), Category::Invalid, "`f`라는 이름이 없습니다");
    has(&with_buy("def f(close):\n    return close"), Category::Invalid, "매개변수 이름");
    has(&with_buy("def f(x):\n    y = y + x\n    return y\n\nz = f(close)"), Category::Invalid, "`y`를 대입하기 전에 썼습니다");
}

#[test]
fn and_or_not_and_conditional_apply_bar_by_bar() {
    let program = compiled("strong = close > sma(close, 60) and not (rsi(close, 14) > 80) or volume > 0\nweight = 1.0 if close > open else 0.5\nplot(weight, \"w\")\nbuy(when=strong)\n");
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    assert_eq!(program.graph.ty(*when), Ty::Condition);
    let weight = program.actions.iter().find_map(|a| match &a.action {
        Action::Plot { value, .. } => Some(*value),
        _ => None,
    });
    assert_eq!(program.graph.ty(weight.unwrap()), Ty::Series);
    assert_eq!(program.graph.describe(weight.unwrap()), "(1 if (close > open) else 0.5)");
    let constant = compiled("n = 3 if 2 > 1 else 4\nbuy(when=sma(close, n) > close)\n");
    let Some(Action::Buy { when, .. }) = constant.buy() else { panic!() };
    assert_eq!(constant.graph.ty(*when), Ty::Condition);
}

#[test]
fn identical_expressions_share_one_node() {
    let program = compiled("a = sma(close, 20)\nb = sma(close, 20)\nbuy(when=a > b and sma(close, 20) > 0)\n");
    let sma_nodes = (0..program.graph.len()).filter(|i| program.graph.describe(script_id(&program, *i)) == "sma(close, 20)").count();
    assert_eq!(sma_nodes, 1);
}

fn script_id(program: &script::Program, index: usize) -> script::graph::ExprId {
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    let mut stack = vec![*when];
    let mut seen = std::collections::HashSet::new();
    while let Some(id) = stack.pop() {
        if id.index() == index {
            return id;
        }
        if seen.insert(id) {
            stack.extend(program.graph.children(program.graph.node(id)));
        }
    }
    *when
}

#[test]
fn params_record_their_variable_and_default_position() {
    let program = compiled("n = param(60, 10, 180, step=5, label=\"봉 수\")\nbuy(when=close > highest(high, n))\n");
    let param = &program.params[0];
    assert_eq!((param.name.as_deref(), param.default_span.start.col, param.default_span.end.col), (Some("n"), 11, 13));
    has(&with_buy("n = param(200, 10, 180)"), Category::Invalid, "기본값 200은 최소 10과 최대 180 사이");
    has(&with_buy("n = param(5, 10, 1)"), Category::Invalid, "최소 10은 최대 1보다 작아야");
    has(&with_buy("m = param(5, 1, 10)\nn = param(m, 1, 10)"), Category::Invalid, "숫자 상수");
    has(&with_buy("n = param(5, 1, 10)\nx = sma(close, n * 1000)"), Category::Invalid, "1 이상 5000 이하의 정수여야 합니다: 10000");
}

#[test]
fn strategy_functions_check_their_arguments() {
    has("strategy(\"a\", period=\"2D\")\nbuy(when=close > open)", Category::Invalid, "`period`는");
    has("strategy(\"a\", start=\"2020-02-30\")\nbuy(when=close > open)", Category::Invalid, "YYYY-MM-DD");
    has("strategy(\"a\", start=\"2020-01-01\", end=\"2019-01-01\")\nbuy(when=close > open)", Category::Invalid, "보다 뒤여야");
    has("buy(when=close > open)\nstrategy(\"a\")", Category::Invalid, "다른 전략 함수보다 앞에");
    has("buy(when=close > open)\nbuy(when=close < open)", Category::Invalid, "`buy`는 한 번만");
    has("buy(when=close > open, max_positions=0)", Category::Invalid, "`buy`의 `max_positions`는 1 이상 1000 이하");
    has("buy(when=close > open, size=1.5)", Category::Invalid, "`buy`의 `size`는 0 초과 1 이하");
    has("buy(when=close > open)\nstop_loss(0)", Category::Invalid, "`stop_loss`의 `pct`는 0 초과 100 이하");
    has("buy(when=close > open)\ntake_profit(20, portion=1.5)", Category::Invalid, "`take_profit`의 `portion`은 0 초과 1 이하여야 합니다");
    has("buy(when=close > open)\ntime_stop(close)", Category::Invalid, "`time_stop`의 `bars`는 숫자여야");
    has("buy(when=close > open)\nplot(close + 1)", Category::Invalid, "`label` 인수가 없습니다");
    has("x = buy(when=close > open)", Category::Invalid, "값을 돌려주지 않으므로");
    has("x = 1", Category::Invalid, "`buy(when=…)`가 없습니다");
    has(&with_buy("close > open"), Category::Invalid, "결과를 쓰지 않는 식");
    has(&with_buy("close = 1"), Category::Invalid, "내장 이름이라 새 값을 줄 수 없습니다");
    has(&with_buy("return 1"), Category::Syntax, "함수 밖에서 `return`");
    compiled("buy(when=close > open, size=0.2, rank=value, max_positions=5)\nsell(when=close < open, label=\"음봉\")\ncosts(commission=0.015, slippage=0.1, tax=0.18)\ntrailing_stop(10)\ntake_profit(20, portion=1)\n");
}

#[test]
fn study_functions_compile_in_a_strategy_and_their_names_stay_reserved() {
    compiled(&with_buy("x = obv() + cci() + mfi()"));
    has(&with_buy("obv = close"), Category::Invalid, "내장 이름");
}

#[test]
fn syntax_errors_point_at_the_problem() {
    let error = only(&with_buy("x = sma(close, 20"));
    assert_eq!(error.category, Category::Syntax);
    assert!(error.message.contains("괄호 `(`가 닫히지 않았습니다"), "{}", error.message);
    let error = only(&with_buy("x = 1 +"));
    assert!(error.message.contains("값이 와야 하는데 줄 끝"), "{}", error.message);
    has(&with_buy("x = 1\n  y = 2"), Category::Syntax, "들여쓰기가 필요 없는 자리");
    has(&with_buy("def f(x):\n\treturn x"), Category::Syntax, "탭");
    has(&with_buy("x = 価格"), Category::Syntax, "알 수 없는 글자 `価`입니다. 이름은 한글·영문자·숫자·`_`로 씁니다.");
    has(&with_buy("x = 1 if close > open"), Category::Syntax, "`else`");
}

#[test]
fn syntax_errors_match_the_particle_to_the_word_found() {
    let cases = [
        ("x = 1 +\n", (1, 8), "값이 와야 하는데 줄 끝이 왔습니다."),
        ("x = 1 if close > open\n", (1, 22), "조건식에 `else`가 와야 하는데 줄 끝이 왔습니다. `a if 조건 else b`로 씁니다."),
        ("def f(x):\n", (2, 1), "`:` 다음 줄은 들여써야 하는데 코드 끝이 왔습니다."),
        ("x = 1 \"a\"\n", (1, 7), "줄이 끝나야 하는데 문자열이 왔습니다."),
        ("x = 1 3\n", (1, 7), "줄이 끝나야 하는데 `3`이 왔습니다."),
        ("def f(x):\nreturn x\n", (2, 1), "`:` 다음 줄은 들여써야 하는데 `return`이 왔습니다."),
        ("x = 1 2\n", (1, 7), "줄이 끝나야 하는데 `2`가 왔습니다."),
        ("x = * 2\n", (1, 5), "값이 와야 하는데 `*`가 왔습니다."),
        ("def f(x - y):\n    return x\n", (1, 9), "`)`가 와야 하는데 `-`가 왔습니다."),
        ("def 2(x):\n    return x\n", (1, 5), "이름이 와야 하는데 `2`가 왔습니다."),
        ("for i of range(2):\n    x = i\n", (1, 7), "`in`이 와야 하는데 `of`가 왔습니다."),
        ("def f(x):\n    for i in range(2):\ny = 1\n", (3, 1), "`:` 다음 줄은 들여써야 하는데 내어쓰기가 왔습니다."),
    ];
    let found: Vec<_> = cases
        .iter()
        .map(|(source, _, _)| {
            let errors = script::compile(source).unwrap_err();
            let error = &errors[0];
            (*source, error.category, (error.span.start.line, error.span.start.col), error.message.clone())
        })
        .collect();
    let expected: Vec<_> = cases.iter().map(|(source, at, message)| (*source, Category::Syntax, *at, message.to_string())).collect();
    assert_eq!(found, expected);
}

#[test]
fn position_functions_check_their_arguments() {
    compiled("buy(when=close > open, size=size_risk(2, atr(14) * 2))\nadd_position(when=close > shift(close, 1), size=0.5, max_adds=2)\ntake_profit(10, portion=0.5)\ntake_profit(20)\nrebalance(every=\"weekly\", hold=close > sma(close, 20))\n");
    compiled("buy(when=close > open, size=size_volatility())\n");
    has("x = size_risk(2, close)\nbuy(when=close > open)\ny = x + 1\n", Category::Invalid, "`buy`의 `size=` 인수에만 씁니다");
    has("buy(when=close > open, size=size_risk(0, close))\n", Category::Invalid, "`size_risk`의 `risk_pct`는 0 초과 100 이하여야 합니다");
    has("buy(when=close > open)\nrebalance(every=\"daily\", hold=close > open)\n", Category::Invalid, "\"weekly\"·\"monthly\"·\"quarterly\" 가운데 하나");
    has("buy(when=close > open)\nrebalance(every=\"monthly\")\n", Category::Invalid, "`rebalance`에 `hold` 인수가 없습니다");
    has("buy(when=close > open)\nadd_position(when=close > open, max_adds=0)\n", Category::Invalid, "`add_position`의 `max_adds`는 1 이상 100 이하의 정수여야 합니다");
    has("buy(when=close > open)\nadd_position(when=close > open)\nadd_position(when=close < open)\n", Category::Invalid, "`add_position`은 한 번만 쓸 수 있습니다");
}

#[test]
fn minute_strategies_compile_and_name_what_they_cannot_use_yet() {
    for code in ["1m", "3m", "5m", "10m", "15m", "30m", "60m"] {
        let program = script::compile(&format!("strategy(\"a\", period=\"{code}\")\nbuy(when=close > open)\n")).unwrap_or_else(|e| panic!("{code}: {e:?}"));
        let Some(script::program::Action::Strategy { period, .. }) = program.actions.first().map(|a| &a.action) else { panic!("strategy가 첫 줄") };
        assert_eq!((period.code(), period.is_minute()), (code, true));
    }
    let minute = |body: &str| format!("strategy(\"a\", period=\"60m\")\n{body}");
    has(&minute("buy(when=tf(\"1D\", close) > open)"), Category::NotYet, "분봉 전략(`60m`)의 `tf`");
    has(&minute("universe(markets=\"kospi\")\nbuy(when=close > open)"), Category::NotYet, "`universe`는 쓸 수 없습니다");
    has(&minute("buy(when=rank_top(close, 3))"), Category::NotYet, "`rank_top`");
    has(&minute("buy(when=kospi > 1)"), Category::NotYet, "시장 계열");
    has(&minute("buy(when=close > open)\nrebalance(every=\"monthly\", hold=close > 0)"), Category::NotYet, "`rebalance`");
    has("strategy(\"a\", period=\"2m\")\nbuy(when=close > open)", Category::Invalid, "분봉 `\"1m\"`");
}

#[test]
fn strategy_takes_a_kospi_or_kosdaq_benchmark_and_reads_it_back() {
    let program = compiled("strategy(\"비교\", benchmark=\"kosdaq\")\nbuy(when=close > open)\n");
    let Action::Strategy { benchmark, .. } = &program.actions[0].action else { panic!("strategy가 첫 줄") };
    assert_eq!(*benchmark, Some(script::program::Benchmark::Kosdaq));
    assert_eq!(script::summary::summarize(&program)[0].text, "「비교」 일봉 전략, 시작 자산 1억 원, 코스닥과 비교.");
    let plain = compiled("strategy(\"비교\")\nbuy(when=close > open)\n");
    let Action::Strategy { benchmark, .. } = &plain.actions[0].action else { panic!("strategy가 첫 줄") };
    assert_eq!(*benchmark, None);
    let kospi = compiled("strategy(\"비교\", benchmark=\"kospi\")\nbuy(when=close > open)\n");
    assert_eq!(script::summary::summarize(&kospi)[0].text, "「비교」 일봉 전략, 시작 자산 1억 원, 코스피와 비교.");
    let minute = compiled("strategy(\"분\", period=\"5m\", benchmark=\"kospi\")\nbuy(when=close > open)\n");
    assert!(!script::summary::summarize(&minute)[0].text.contains("비교"), "분봉 전략은 벤치마크를 내지 않으니 요약에도 쓰지 않는다");
    let error = only("strategy(\"비교\", benchmark=\"sp500\")\nbuy(when=close > open)\n");
    assert_eq!(error.message, "`benchmark`는 `\"kospi\"`나 `\"kosdaq\"`입니다: `\"sp500\"`");
    assert_eq!((error.span.start.line, error.span.start.col), (1, 26));
}

#[test]
fn fills_accepts_a_boolean_tick_flag_and_summarizes_it() {
    let on = compiled("buy(when=close > open)\nfills(volume_share=5, price_limits=True, halted=True, tick=True)\n");
    assert!(script::summary::summarize(&on).iter().any(|l| l.text.contains("호가단위로 맞춰 체결한다")));
    let off = compiled("buy(when=close > open)\nfills(tick=False)\n");
    assert!(!script::summary::summarize(&off).iter().any(|l| l.text.contains("호가단위")));
    has("buy(when=close > open)\nfills(tick=1)\n", Category::Invalid, "`fills`의 `tick`는 `True`나 `False`입니다.");
}

#[test]
fn holdout_accepts_a_percentage_or_start_date_once() {
    let pct = compiled("buy(when=close > open)\nholdout(30)\n");
    assert!(script::summary::summarize(&pct).iter().any(|l| l.text == "표본 밖 검증: 마지막 30% 구간을 봉인한다."));
    let named = compiled("buy(when=close > open)\nholdout(pct=25)\n");
    assert!(script::summary::summarize(&named).iter().any(|l| l.text == "표본 밖 검증: 마지막 25% 구간을 봉인한다."));
    let from = compiled("buy(when=close > open)\nholdout(from=\"2023-01-01\")\n");
    assert!(script::summary::summarize(&from).iter().any(|l| l.text == "표본 밖 검증: 2023-01-01부터 봉인한다."));
    has("buy(when=close > open)\nholdout()\n", Category::Invalid, "`holdout`은 `holdout(30)`이나");
    has("buy(when=close > open)\nholdout(30, from=\"2023-01-01\")\n", Category::Invalid, "하나만 씁니다");
    has("buy(when=close > open)\nholdout(0)\n", Category::Invalid, "`holdout`의 `pct`");
    has("buy(when=close > open)\nholdout(100)\n", Category::Invalid, "0 초과 100 미만");
    has("p = param(30, 10, 50)\nbuy(when=close > open)\nholdout(p)\n", Category::Invalid, "`param`을 쓸 수 없습니다");
    has("buy(when=close > open)\nholdout(from=\"2023-13-01\")\n", Category::Invalid, "YYYY-MM-DD");
    has("buy(when=close > open)\nholdout(20)\nholdout(30)\n", Category::Invalid, "`holdout`는 한 번만 쓸 수 있습니다");
}

#[test]
fn buy_and_time_stop_read_at_and_default_to_the_open() {
    let at = |source: &str| {
        let program = compiled(source);
        let buy = program.actions.iter().find_map(|a| if let Action::Buy { at, .. } = a.action { Some(at) } else { None }).unwrap();
        let stop = program.actions.iter().find_map(|a| if let Action::TimeStop { at, .. } = a.action { Some(at) } else { None }).unwrap();
        (buy, stop)
    };
    assert_eq!(at("buy(when=close > open)\ntime_stop(3)"), (FillAt::Open, FillAt::Open));
    assert_eq!(at("buy(when=close > open, at=\"open\")\ntime_stop(3, at=\"open\")"), (FillAt::Open, FillAt::Open));
    assert_eq!(at("buy(when=close > open, at=\"close\")\ntime_stop(3, at=\"close\")"), (FillAt::Close, FillAt::Close));
    assert_eq!(at("time_stop(3, at=\"close\")\nbuy(when=close > open)"), (FillAt::Open, FillAt::Close));
}

#[test]
fn an_at_other_than_open_or_close_is_an_error_at_that_argument() {
    for (source, line, col, message) in [
        ("buy(when=close > open, at=\"high\")", 1, 27, "`buy`의 `at`은 \"open\"·\"close\" 가운데 하나입니다: \"high\""),
        ("buy(when=close > open)\ntime_stop(3, at=\"Close\")", 2, 17, "`time_stop`의 `at`은 \"open\"·\"close\" 가운데 하나입니다: \"Close\""),
        ("buy(when=close > open, at=1)", 1, 27, "`buy`의 `at`은 \"open\"이나 \"close\"입니다."),
    ] {
        let error = only(source);
        assert_eq!((error.category, error.message.as_str(), error.span.start.line, error.span.start.col), (Category::Invalid, message, line, col), "{source}");
    }
    has("buy(when=close > open)\ntime_stop(3, \"close\")", Category::Invalid, "`time_stop`는 위치 인수 1개를 받는데 2개");
}

#[test]
fn zero_bars_is_allowed_only_for_an_open_buy_sold_at_the_close() {
    compiled("buy(when=close > open)\ntime_stop(0, at=\"close\")");
    compiled("buy(when=close > open, at=\"open\")\nn = param(1, 0, 5)\ntime_stop(n, at=\"close\")");
    compiled("buy(when=close > open, at=\"close\")\nn = param(2, 1, 5)\ntime_stop(n, at=\"close\")");
    let ordinary = "`time_stop`의 `bars`는 1 이상 5000 이하의 정수여야 합니다: 0";
    let same_bar = "신호일 종가에 사면 산 봉의 종가에 팔 수 없습니다. `time_stop`의 `bars`는 1 이상이어야 합니다.";
    for (source, line, col, message) in [
        ("buy(when=close > open)\ntime_stop(0)", 2, 11, ordinary),
        ("buy(when=close > open, at=\"close\")\ntime_stop(0)", 2, 11, ordinary),
        ("buy(when=close > open, at=\"close\")\ntime_stop(0, at=\"close\")", 2, 11, same_bar),
        ("time_stop(0, at=\"close\")\nbuy(when=close > open, at=\"close\")", 1, 11, same_bar),
        ("buy(when=close > open, at=\"close\")\nn = param(1, 0, 5)\ntime_stop(n, at=\"close\")", 3, 11, same_bar),
    ] {
        let error = only(source);
        assert_eq!((error.category, error.message.as_str(), error.span.start.line, error.span.start.col), (Category::Invalid, message, line, col), "{source}");
    }
}

#[test]
fn filling_at_the_close_is_refused_for_minute_and_rebalancing_strategies() {
    let minute = "분봉 전략(`5m`)의 종가 체결(`at=\"close\"`)은 아직 지원하지 않는 기능입니다.";
    let rebalance = "`rebalance`는 주기 마지막 봉에 정해 다음 봉 시가에 바꿔 담으므로 `at=\"close\"`를 함께 쓸 수 없습니다.";
    for (source, category, line, col, message) in [
        ("strategy(\"a\", period=\"5m\")\nbuy(when=close > open, at=\"close\")", Category::NotYet, 2, 27, minute),
        ("strategy(\"a\", period=\"5m\")\nbuy(when=close > open)\ntime_stop(3, at=\"close\")", Category::NotYet, 3, 17, minute),
        ("buy(when=close > open, at=\"close\")\nrebalance(every=\"weekly\", hold=close > 0)", Category::Invalid, 1, 27, rebalance),
        ("buy(when=close > open)\ntime_stop(3, at=\"close\")\nrebalance(every=\"weekly\", hold=close > 0)", Category::Invalid, 2, 17, rebalance),
    ] {
        let error = only(source);
        assert_eq!((error.category, error.message.as_str(), error.span.start.line, error.span.start.col), (category, message, line, col), "{source}");
    }
    compiled("strategy(\"a\", period=\"5m\")\nbuy(when=close > open, at=\"open\")\ntime_stop(3, at=\"open\")");
}
