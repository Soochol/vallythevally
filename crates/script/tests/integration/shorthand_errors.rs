use crate::support::{only, render};

const SLICE: &str = "슬라이스 `x[1:3]`는 전략 코드에서 쓰지 않습니다. 식은 봉마다 값 하나라 구간을 담지 못합니다. 지난 값은 `x[1]`, 구간의 값은 `sum(x, 3)`·`highest(x, 3)`처럼 씁니다.";
const PAST: &str = "지난 봉에는 대입할 수 없습니다. `x = …`처럼 이번 봉의 값을 정하세요.";
const TUPLE: &str = "괄호로 묶은 여러 값(튜플)은 전략 코드에서 쓰지 않습니다. `a, b = 5, 20`처럼 괄호 없이 씁니다.";
const LIST: &str = "리스트 `[…]`는 전략 코드에서 쓰지 않습니다. 여러 값은 `a, b = 5, 20`처럼 이름에 담고, 지난 값은 `x[1]`로 씁니다.";
const CHAIN: &str = "`a = b = 값`처럼 이어 대입하는 문법은 전략 코드에서 쓰지 않습니다. `b = 값`, `a = b`처럼 한 줄에 하나씩 쓰세요.";
const AHEAD: &str = "미래참조입니다. `close[…]`의 봉 수는 0 이상이어야 합니다. `-1`은 아직 오지 않은 봉을 봅니다. 지난 값은 `close[1]`처럼 씁니다.";

const CASES: &[(&str, u32, u32, &str, &str)] = &[
    ("x = close[-1]", 1, 11, AHEAD, "`close[1]`"),
    ("n = param(1, -1, 3)\nx = close[n]", 2, 11, AHEAD, "`close[1]`"),
    ("x = close[1:3]", 1, 12, SLICE, "`x[1]`"),
    ("x = close[:3]", 1, 11, SLICE, "`x[1]`"),
    ("x = close[]", 1, 11, "빈 첨자 `x[]`는 쓸 수 없습니다. `x[1]`처럼 몇 봉 전인지 적으세요.", "`x[1]`"),
    ("x = close[1, 2]", 1, 12, "첨자에는 봉 수 하나만 씁니다. `x[1]`, `x[2]`처럼 따로 쓰세요.", "`x[1]`"),
    ("x = close[1.5]", 1, 11, "`close[…]`의 봉 수는 0 이상 5000 이하의 정수여야 합니다: 1.5. `close[1]`처럼 씁니다.", "`close[1]`"),
    ("x = close[5001]", 1, 11, "`close[…]`의 봉 수는 0 이상 5000 이하의 정수여야 합니다: 5001. `close[1]`처럼 씁니다.", "`close[1]`"),
    ("x = close[close]", 1, 11, "`close[…]`의 봉 수는 숫자여야 하는데 숫자 계열(`close`)입니다. `close[1]`처럼 씁니다.", "`close[1]`"),
    ("x = close[\"1\"]", 1, 11, "`close[…]`의 봉 수는 숫자여야 하는데 문자열입니다. `close[1]`처럼 씁니다.", "`close[1]`"),
    ("x = (close > open)[1]", 1, 5, "`[ ]` 앞은 숫자여야 하는데 참거짓 계열(`(close > open)`)입니다. 조건의 지난 값은 `(1 if (close > open) else 0)[1] > 0`처럼 씁니다.", "else 0)[1] > 0`"),
    ("x = 1\nx[1] = 3", 2, 1, PAST, "`x = …`"),
    ("x = 1\nx[1] += 3", 2, 1, PAST, "`x = …`"),
    ("x = 1\nx++", 2, 2, "`++`는 전략 코드에서 쓰지 않습니다. `x += 1`처럼 쓰세요.", "`x += 1`"),
    ("x = 1\nx--", 2, 2, "`--`는 전략 코드에서 쓰지 않습니다. `x -= 1`처럼 쓰세요.", "`x -= 1`"),
    ("x := 1", 1, 3, "`:=`는 전략 코드에서 쓰지 않습니다. `x = 1`처럼 `=`로 대입하세요.", "`x = 1`"),
    ("x = 1\nx %= 2", 2, 3, "`%=`는 전략 코드에서 쓰지 않습니다. `x = x % …`처럼 쓰세요.", "`x = x % …`"),
    ("x += 1", 1, 1, "`x`는 값이 없어 `+=`를 쓸 수 없습니다. 먼저 `x = 0`처럼 대입하세요.", "`x = 0`"),
    ("x = close > open\nx += 1", 2, 1, "`x`는 참거짓 계열이라 `+=`를 쓸 수 없습니다. `x = 1 if x else 0`처럼 숫자로 바꾼 뒤 쓰세요.", "`x = 1 if x else 0`"),
    ("x = close\nx += close > open", 2, 6, "`+=`의 오른쪽은 숫자여야 하는데 참거짓 계열(`close > open`)입니다. `x += 1 if close > open else 0`처럼 숫자로 바꿔 쓰세요.", "`x += 1 if close > open else 0`"),
    ("x = close\nx /= 0", 2, 6, "0으로 나눌 수 없습니다. `x /= 2`처럼 0이 아닌 값을 쓰세요.", "`x /= 2`"),
    ("a, b += 1", 1, 6, "`+=`는 이름 하나에만 씁니다. `a += 1`, `b += 1`처럼 한 줄에 하나씩 쓰세요.", "`a += 1`"),
    ("a, = 1", 1, 2, "`,` 뒤에 이름이 없습니다. `a, b = 5, 20`처럼 쓰세요.", "`a, b = 5, 20`"),
    ("a, b = 1,", 1, 9, "값 뒤의 `,`를 지우세요. `a, b = 5, 20`처럼 씁니다.", "`a, b = 5, 20`"),
    ("a, b", 1, 5, "이름을 `,`로 늘어놓으면 `=`가 뒤따라야 합니다. `a, b = 5, 20`처럼 쓰세요.", "`a, b = 5, 20`"),
    ("a, b = 1, 2, 3", 1, 1, "이름은 2개인데 값은 3개입니다. `a, b = 5, 20`처럼 수를 맞추세요.", "`a, b = 5, 20`"),
    ("a, b = close", 1, 1, "값 하나는 여러 이름에 나눠 담을 수 없습니다. `a, b = 5, 20`처럼 값을 나란히 쓰거나 `선, 신호, 막대 = macd(close)`처럼 여러 값을 돌려주는 함수를 받으세요.", "`a, b = 5, 20`"),
    ("a, b = macd(close)", 1, 1, "`macd`는 값 3개를 돌려주는데 이름은 2개입니다. `선, 신호, 막대 = macd(close)`처럼 받으세요.", "`선, 신호, 막대 = macd(close)`"),
    ("a, b, c = stoch()", 1, 1, "`stoch`는 값 2개를 돌려주는데 이름은 3개입니다. `k, d = stoch()`처럼 받으세요.", "`k, d = stoch()`"),
    ("(a, b) = 1, 2", 1, 3, TUPLE, "`a, b = 5, 20`"),
    ("a, b = (1, 2)", 1, 10, TUPLE, "`a, b = 5, 20`"),
    ("[a, b] = 1, 2", 1, 1, LIST, "`a, b = 5, 20`"),
    ("a, b = [1, 2]", 1, 8, LIST, "`a, b = 5, 20`"),
    ("a = b = 1", 1, 7, CHAIN, "`a = b`"),
    ("a, b = c = 1, 2", 1, 10, CHAIN, "`a = b`"),
    ("def f(x):\n    return x, x", 2, 13, "`return`은 값 하나만 돌려줍니다. `return a`처럼 하나만 쓰고, 다른 값은 함수를 하나 더 만드세요.", "`return a`"),
    ("for a, b in range(3):\n    x = 1", 1, 6, "`for`의 변수는 하나입니다(튜플은 쓰지 않습니다). `for i in range(3):`처럼 쓰세요.", "`for i in range(3):`"),
    ("if close > 1:\n    x = 1\nelse if close > 2:\n    x = 2", 3, 6, "`else if`는 전략 코드에서 쓰지 않습니다. `elif 조건:`으로 쓰세요.", "`elif 조건:`"),
    ("x = bb(close)", 1, 5, "`bb`는 값 3개를 돌려줍니다. `위, 가운데, 아래 = bb(close, 20, 2)`처럼 받거나 `bb_upper`·`bb_mid`·`bb_lower`를 따로 부르세요.", "`위, 가운데, 아래 = bb(close, 20, 2)`"),
    ("x = stoch", 1, 5, "`stoch`는 값 2개를 돌려줍니다. `k, d = stoch()`처럼 받거나 `stoch_k`·`stoch_d`를 따로 부르세요.", "`k, d = stoch()`"),
    ("x = close(1)", 1, 5, "`close`는 계열이라 부를 수 없습니다. 괄호 없이 씁니다. 지난 값은 `close[1]`로 씁니다.", "`close[1]`"),
    ("x = hl2(1)", 1, 5, "`hl2`는 계열이라 부를 수 없습니다. 괄호 없이 씁니다. 지난 값은 `hl2[1]`로 씁니다.", "`hl2[1]`"),
    ("x = sma(close, 5)\ny = x(1)", 2, 5, "`x`는 함수가 아니라 부를 수 없습니다. 지난 값은 `x[1]`로 씁니다.", "`x[1]`"),
    ("plot(close + 1)", 1, 1, "`plot`에 `label` 인수가 없습니다. 식에는 따로 이름이 없으니 `plot(sma(close, 20), \"20일선\")`처럼 적거나, `이평 = sma(close, 20)`로 담아 `plot(이평)`으로 씁니다.", "`plot(이평)`"),
    ("x = min(1, 2, 3, b=4)", 1, 18, "`min`에 값을 셋 이상 줄 때는 이름을 붙이지 않습니다. `min(a, b, c)`처럼 쓰세요.", "`min(a, b, c)`"),
    ("if close:\n    x = 1", 1, 4, "`if` 문장의 조건은 참거짓이어야 하는데 숫자 계열(`close`)입니다. `close > open`처럼 견줘서 쓰세요.", "`close > open`"),
    ("if close > open:\n    x = 1", 1, 1, "`x`는 봉마다 갈리는 `if`의 일부 갈래에서만 대입됩니다. 모든 갈래에서 대입하거나 `if` 앞에서 먼저 대입하세요.", "`if` 앞에서 먼저 대입"),
    ("if close > open:\n    plot(close)", 2, 5, "봉마다 갈리는 `if` 안에서는 전략 함수를 부를 수 없습니다. 조건을 이름에 담아 `buy(when=조건)`처럼 넘기고, 선은 `plot(값 if 조건 else 다른값, \"이름\")`으로 `if` 밖에서 그리세요.", "`plot(값 if 조건 else 다른값, \"이름\")`"),
];

#[test]
fn wrong_shorthand_is_refused_where_it_is_written_with_what_to_write_instead() {
    assert!(CASES.len() >= 30);
    for &(source, line, column, message, instead) in CASES {
        let found = only(&format!("{source}\nbuy(when=close > open)\n"));
        println!("{source:?}\n    {}", render(std::slice::from_ref(&found)));
        assert_eq!((found.span.start.line, found.span.start.col, found.message.as_str()), (line, column, message), "{source}");
        assert!(message.contains(instead), "{source}: 대신 쓸 표기 {instead}가 없습니다");
    }
}
