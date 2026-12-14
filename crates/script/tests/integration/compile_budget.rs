use std::time::{Duration, Instant};

fn realistic_strategy() -> String {
    let mut source = String::from("strategy(\"예산 측정\", period=\"1D\", start=\"2016-01-01\")\n\n");
    for i in 0..8 {
        source.push_str(&format!("n{i} = param({}, 5, 200, step=5, label=\"길이 {i}\")\n", 20 + i * 5));
    }
    source.push_str("\ndef breakout(length):\n    top = highest(high, length)\n    return close > shift(top, 1)\n\ndef band(src, n=20, k=2):\n    mid = sma(src, n)\n    return mid - k * stdev(src, n)\n\n");
    for i in 0..30 {
        source.push_str(&format!("c{i} = (breakout(n{}) or close < band(close, n{}, 1.5)) and rsi(close, 14) < {} and volume > sma(volume, 20) * 1.5\n", i % 8, (i + 3) % 8, 60 + i));
    }
    let all = (0..30).map(|i| format!("c{i}")).collect::<Vec<_>>().join(" or ");
    source.push_str(&format!("\nbuy(when={all}, rank=roc(close, 60), max_positions=10, size=size_equal())\n"));
    source.push_str("sell(when=cross_down(close, sma(close, 5)), label=\"5일선 이탈\")\nstop_loss(8)\ntake_profit(20)\ntrailing_stop(12)\ntime_stop(40)\ncosts(commission=0.015, slippage=0.1, tax=0.18)\nplot(sma(close, 60), \"60일선\")\n");
    source
}

#[test]
#[ignore]
fn a_realistic_strategy_compiles_within_the_budget() {
    let source = realistic_strategy();
    script::compile(&source).expect("컴파일");
    let rounds = 200u32;
    let started = Instant::now();
    for _ in 0..rounds {
        std::hint::black_box(script::compile(std::hint::black_box(&source)).is_ok());
    }
    let each = started.elapsed() / rounds;
    println!("코드 {}바이트 {}줄 컴파일 평균 {:?}", source.len(), source.lines().count(), each);
    assert!(each < Duration::from_millis(5), "컴파일 예산 5ms를 넘었습니다: {each:?}");
}
