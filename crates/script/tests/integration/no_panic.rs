struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

const PIECES: [&str; 104] = [
    "def", "return", "if", "else", "elif", "for", "in", "range", "while", "import", "and", "or", "not", "True", "False", "None", "lambda", "class", "param", "buy", "sell", "strategy", "plot", "stop_loss", "shift",
    "sma", "rsi", "highest", "close", "open", "high", "x", "f", "n", "__x", ".shift", ".mean", "(", ")", "[", "]", "{", "}", ",", ":", "=", "==", "+", "-", "*", "**", "/", "//", "%", "<", ">", "&", "|", "~", "@",
    "\n", "\n    ", "\n\t", " ", "#", "\"", "'", "\\", "1", "-1", "1e9", "가",
    "+=", "-=", "*=", "/=", "%=", ":=", "++", "--", ", ", "a, b", "macd", "bb", "stoch", "hl2", "ohlc4", "min", "max", "supertrend", "supertrend_up", "psar", "if close > open:\n    ", "else if", "x[1]",
    "for bar in bars:\n    ", "bars", "bar", "na", "s = na\n", "s = 0\n", "s = s + 1", "defined", "tf",
];

fn random_source(rng: &mut Rng) -> String {
    let mut out = String::new();
    let len = rng.below(60);
    for _ in 0..len {
        if rng.below(10) == 0 {
            let c = char::from_u32((rng.next() % 0x3000) as u32).unwrap_or('?');
            out.push(c);
        } else {
            out.push_str(PIECES[rng.below(PIECES.len())]);
            if rng.below(2) == 0 {
                out.push(' ');
            }
        }
    }
    out
}

fn exercise(source: &str) {
    let _ = script::compile(source);
    let _ = script::compile_indicator(source);
    if let Ok(formatted) = script::format(source) {
        let again = script::format(&formatted);
        assert!(again.is_ok(), "서식 맞춘 글자를 다시 읽지 못했습니다:\n{formatted}");
    }
}

#[test]
fn random_text_never_panics() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for _ in 0..20_000 {
        exercise(&random_source(&mut rng));
    }
}

#[test]
fn mutated_valid_code_never_panics() {
    mutate("n = param(60, 10, 180)\ndef breakout(length):\n    top = highest(high, length)\n    return close > shift(top, 1)\n\nbuy(when=breakout(n) and volume > 0, max_positions=10)\nsell(when=cross_down(close, sma(close, 5)))\nstop_loss(8)\n");
    mutate("n = param(3, 1, 9)\ndef held(x):\n    s = na\n    for bar in bars:\n        s = x if not defined(s) else s + (x - s) / n\n    return s\nup, floor_, turns = False, na, 0\nfor bar in bars:\n    if up or close > close[1]:\n        floor_ = min(floor_, close) if defined(floor_) else close\n        up, turns = not up, turns + 1\n    for i in range(2):\n        turns += i\nplot(held(close) + tf(\"1W\", held(close)), \"a\")\nplot(turns + floor_, \"b\")\n");
}

fn mutate(base: &str) {
    assert!(script::compile_indicator(base).is_ok() || script::compile(base).is_ok(), "{base}");
    let chars: Vec<char> = base.chars().collect();
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    for _ in 0..6_000 {
        let mut text = chars.clone();
        for _ in 0..1 + rng.below(4) {
            match rng.below(3) {
                0 if !text.is_empty() => {
                    let at = rng.below(text.len());
                    text.remove(at);
                }
                1 => {
                    let at = rng.below(text.len() + 1);
                    let piece = PIECES[rng.below(PIECES.len())];
                    for (i, c) in piece.chars().enumerate() {
                        text.insert(at + i, c);
                    }
                }
                _ if !text.is_empty() => {
                    let (a, b) = (rng.below(text.len()), rng.below(text.len()));
                    text.swap(a, b);
                }
                _ => {}
            }
        }
        exercise(&text.into_iter().collect::<String>());
    }
}

#[test]
fn pathological_nesting_and_length_never_panic() {
    let cases = [
        "(".repeat(10_000),
        format!("x = {}1", "-".repeat(60_000)),
        format!("x = {}True", "not ".repeat(15_000)),
        format!("x = 1{}", " + 1".repeat(15_000)),
        format!("x = 2{}", " ** 2".repeat(10_000)),
        format!("x = close{}", ".shift(1)".repeat(6_000)),
        format!("x = {}close{}", "sma(".repeat(5_000), ", 1)".repeat(5_000)),
        "x = 1\n".repeat(1_999) + "buy(when=close > x)",
        "def f(x):\n".to_string() + &"    x = x + x\n".repeat(1_500) + "    return x\nbuy(when=f(close) > 0)\n",
        (0..40).map(|i| format!("def f{i}(x):\n    return f{}(x) + f{}(x)\n", i + 1, i + 1)).collect::<String>() + "def f40(x):\n    return x\nbuy(when=f0(close) > 0)\n",
        "    ".repeat(5_000) + "x",
        "\"".repeat(9_999),
        "\n".repeat(1_999),
        "s = 0\nfor bar in bars:\n".to_string() + &"    s = s + 1\n".repeat(1_500),
        (0..600).map(|i| format!("s{i} = 0\n")).collect::<String>() + "for bar in bars:\n" + &(0..600).map(|i| format!("    s{i} = s{} + s{i}\n", (i + 1) % 600)).collect::<String>() + "plot(s0, \"a\")\n",
        "s = 0\nfor bar in bars:\n".to_string() + &(1..200).map(|depth| "    ".repeat(depth) + "if close > open:\n").collect::<String>() + &"    ".repeat(200) + "s += 1\n",
        "for bar in bars:\n".repeat(2_000),
    ];
    for case in &cases {
        exercise(case);
    }
}
