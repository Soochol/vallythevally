use std::collections::BTreeMap;

use script::exec::{Column, Evaluation};
use script::graph::ParamId;
use script::plan::Plan;
use script::screening::{Judge, Output, OutputKind, Rule, Test};
use script::stream::{Bar, IndicatorRun, IndicatorTrace};
use script::Category;

use crate::shorthand::{chart, daily, server, weekly};
use crate::support::bars::{Synthetic, assert_exact, chart_bar, drawn, flat_bar};
use crate::support::{compiled, has, render, with_buy};

pub const SUPERTREND: &str = "가운데 = (high + low) / 2\n폭 = 3 * atr(10)\n아래, 위, 오름 = na, na, False\n\nfor bar in bars:\n    if defined(폭):\n        처음 = not defined(아래)\n        if 처음 or 가운데 - 폭 > 아래 or close[1] < 아래:\n            아래 = 가운데 - 폭\n        if 처음 or 가운데 + 폭 < 위 or close[1] > 위:\n            위 = 가운데 + 폭\n        오름 = not 처음 and (close >= 아래 if 오름 else close > 위)\n\n추세선 = 아래 if 오름 else 위\n";

const PARABOLIC: &str = "멈춤, 극값, 속도, 오름 = na, na, 0.02, False\n\nfor bar in bars:\n    if defined(close[1]):\n        바뀜 = not defined(멈춤)\n        if 바뀜:\n            오름 = close > close[1]\n            멈춤 = low[1] if 오름 else high[1]\n            극값 = high if 오름 else low\n        멈춤 += 속도 * (극값 - 멈춤)\n        if 오름 and 멈춤 > low:\n            멈춤, 극값, 속도, 오름, 바뀜 = max(high, 극값), low, 0.02, False, True\n        elif not 오름 and 멈춤 < high:\n            멈춤, 극값, 속도, 오름, 바뀜 = min(low, 극값), high, 0.02, True, True\n        if not 바뀜 and (high > 극값 if 오름 else low < 극값):\n            극값 = high if 오름 else low\n            속도 = min(속도 + 0.02, 0.2)\n        if 오름:\n            멈춤 = min(멈춤, low[1], low[2] if defined(low[2]) else low[1])\n        else:\n            멈춤 = max(멈춤, high[1], high[2] if defined(high[2]) else high[1])\n";

const EXPONENTIAL: &str = "n = 20\n평균 = close\nfor bar in bars:\n    평균 = 평균 + 2 / (n + 1) * (close - 평균)\n";

fn lines(source: &str, bars: &Synthetic) -> Vec<Vec<f64>> {
    let drawn = chart(source, bars);
    let served = server(&with_buy(source), bars);
    assert!(served.len() > drawn.len(), "{source}");
    for (drawn, served) in drawn.iter().zip(&served) {
        assert_exact(source, drawn, served);
    }
    drawn
}

fn line(source: &str, bars: &Synthetic) -> Vec<f64> {
    lines(source, bars).remove(0)
}

fn varied() -> Vec<Synthetic> {
    let mut all: Vec<Synthetic> = [1, 7, 23, 101, 977].iter().map(|&seed| Synthetic::new(400, seed)).collect();
    let mut flat = Synthetic::new(120, 3);
    for t in 40..70 {
        let price = flat.close[39];
        for column in [&mut flat.open, &mut flat.high, &mut flat.low, &mut flat.close] {
            column[t] = price;
        }
    }
    all.push(flat);
    all
}

fn loop_values(bars: &Synthetic, first: f64, next: impl Fn(f64, usize) -> f64) -> Vec<f64> {
    let mut held = first;
    (0..bars.close.len())
        .map(|t| {
            held = next(held, t);
            held
        })
        .collect()
}

#[test]
fn an_average_carried_in_code_is_the_loop_written_out_bit_for_bit() {
    for bars in varied() {
        let k = 2.0 / 21.0;
        let expected = loop_values(&bars, bars.close[0], |held, t| held + k * (bars.close[t] - held));
        assert_exact("ema", &line(&format!("{EXPONENTIAL}plot(평균, \"a\")\n"), &bars), &expected);
    }
}

#[test]
fn supertrend_written_in_code_is_the_builtin_bit_for_bit() {
    for bars in varied() {
        let code = lines(&format!("{SUPERTREND}plot(추세선, \"a\")\nplot(1 if 오름 else 0, \"b\")\n"), &bars);
        let builtin = lines("plot(supertrend(), \"a\")\nplot(1 if supertrend_up() else 0, \"b\")\n", &bars);
        assert!(code[0].iter().filter(|v| v.is_finite()).count() > 100);
        assert_exact("supertrend", &code[0], &builtin[0]);
        assert_exact("supertrend_up", &code[1], &builtin[1]);
    }
}

#[test]
fn the_parabolic_stop_written_in_code_is_the_builtin_bit_for_bit() {
    for bars in varied() {
        let code = line(&format!("{PARABOLIC}plot(멈춤, \"a\")\n"), &bars);
        assert!(code.iter().filter(|v| v.is_finite()).count() > 100);
        assert_exact("psar", &code, &line("plot(psar(), \"a\")\n", &bars));
    }
}

#[test]
fn values_that_feed_each_other_take_the_earlier_bar_of_the_one_not_yet_assigned() {
    let bars = daily();
    let got = lines("a = 1\nb = 0\nfor bar in bars:\n    a = b + close\n    b = a - open\nplot(a, \"a\")\nplot(b, \"b\")\n", &bars);
    let (mut a, mut b) = (Vec::new(), 0.0);
    let mut kept = Vec::new();
    for t in 0..bars.close.len() {
        a.push(b + bars.close[t]);
        b = a[t] - bars.open[t];
        kept.push(b);
    }
    assert_exact("a", &got[0], &a);
    assert_exact("b", &got[1], &kept);
}

#[test]
fn a_value_read_by_a_later_line_of_the_same_bar_is_the_one_just_assigned() {
    let bars = daily();
    let got = lines("x = 0\ny = 0\nfor bar in bars:\n    y = x\n    x = x + 1\n    z = x * 2\nplot(y, \"y\")\nplot(x, \"x\")\nplot(z, \"z\")\n", &bars);
    let count: Vec<f64> = (0..bars.close.len()).map(|t| (t + 1) as f64).collect();
    assert_exact("y", &got[0], &count.iter().map(|v| v - 1.0).collect::<Vec<_>>());
    assert_exact("x", &got[1], &count);
    assert_exact("z", &got[2], &count.iter().map(|v| v * 2.0).collect::<Vec<_>>());
}

#[test]
fn the_first_value_is_the_first_bar_of_what_was_assigned_before_the_loop() {
    let bars = daily();
    let number = line("s = 100\nfor bar in bars:\n    s = s + 1\nplot(s, \"a\")\n", &bars);
    assert_eq!(&number[..3], [101.0, 102.0, 103.0]);
    let series = line("s = open\nfor bar in bars:\n    s = s + 1\nplot(s, \"a\")\n", &bars);
    assert_eq!(series[2], bars.open[0] + 3.0);
    let missing = line("s = na\nfor bar in bars:\n    s = s + 1\nplot(s, \"a\")\n", &bars);
    assert!(missing.iter().all(|v| v.is_nan()));
    let warming = line("s = sma(close, 5)\nfor bar in bars:\n    s = s + 1\nplot(s, \"a\")\n", &bars);
    assert!(warming.iter().all(|v| v.is_nan()));
    let flag = line("on = close > open\nfor bar in bars:\n    on = not on\nplot(1 if on else 0, \"a\")\n", &bars);
    let first = bars.close[0] > bars.open[0];
    assert_eq!(&flag[..2], [f64::from(u8::from(!first)), f64::from(u8::from(first))]);
}

#[test]
fn a_bar_that_assigns_nothing_keeps_the_value_and_a_missing_one_stays_until_assigned_again() {
    let bars = daily();
    let got = lines("위 = close > open\nlast = na\nbroken = 0\nfor bar in bars:\n    if 위:\n        last = close\n    broken = broken + (close if volume > 0 else na)\n    if not defined(broken):\n        broken = 0\nplot(last, \"a\")\nplot(broken, \"b\")\n", &bars);
    let kept = loop_values(&bars, f64::NAN, |held, t| if bars.close[t] > bars.open[t] { bars.close[t] } else { held });
    let summed = loop_values(&bars, 0.0, |held, t| if bars.volume[t] > 0.0 { held + bars.close[t] } else { 0.0 });
    assert_exact("last", &got[0], &kept);
    assert_exact("broken", &got[1], &summed);
    let stays = line("s = 0\nfor bar in bars:\n    s = s + (close if volume > 0 else na)\nplot(s, \"a\")\n", &bars);
    let gap = bars.volume.iter().position(|&v| v == 0.0).unwrap();
    assert!(stays[..gap].iter().all(|v| v.is_finite()));
    assert!(stays[gap..].iter().all(|v| v.is_nan()));
}

fn weeks_read(weeks: &[f64], bars: &Synthetic) -> [Vec<f64>; 2] {
    let drawn = chart("plot(tf(\"1W\", cum(1)), \"a\")\n", bars).remove(0);
    let served = server(&with_buy("plot(tf(\"1W\", cum(1)), \"a\")\n"), bars).remove(0);
    [drawn, served].map(|count| count.iter().map(|&n| if n.is_nan() { f64::NAN } else { weeks[n as usize - 1] }).collect())
}

fn assert_weekly(source: &str, weeks: &[f64], bars: &Synthetic) {
    let [drawn, served] = weeks_read(weeks, bars);
    assert!(drawn.iter().any(|v| v.is_finite()), "{source}");
    assert_exact(source, &chart(source, bars)[0], &drawn);
    assert_exact(source, &server(&with_buy(source), bars)[0], &served);
}

const SMOOTH: &str = "def smooth(x, k):\n    s = x\n    for bar in bars:\n        s = s + k * (x - s)\n    return s\n";

#[test]
fn a_loop_in_a_function_runs_on_the_bars_of_the_period_it_is_called_in() {
    let bars = daily();
    let got = chart(&format!("{SMOOTH}plot(smooth(close, 0.5), \"a\")\nplot(smooth(open, 0.25) - smooth(open, 0.25), \"b\")\n"), &bars);
    let smoothed = loop_values(&bars, bars.close[0], |held, t| held + 0.5 * (bars.close[t] - held));
    assert_exact("chart", &got[0], &smoothed);
    assert!(got[1].iter().all(|&v| v == 0.0));
    let higher = weekly(&bars);
    let weeks = loop_values(&higher, higher.close[0], |held, t| held + 0.5 * (higher.close[t] - held));
    assert_weekly(&format!("{SMOOTH}plot(tf(\"1W\", smooth(close, 0.5)), \"a\")\n"), &weeks, &bars);
}

#[test]
fn a_loop_in_a_period_reads_states_that_feed_each_other_and_constants() {
    let bars = daily();
    let pair = "def pair():\n    a, b = 0, False\n    for bar in bars:\n        a = a + 1 if b else a - 1\n        b = a < 0 or not b\n    return a\n";
    let expected = |len: usize| -> Vec<f64> {
        let (mut a, mut b) = (0.0f64, false);
        (0..len)
            .map(|_| {
                a = if b { a + 1.0 } else { a - 1.0 };
                b = a < 0.0 || !b;
                a
            })
            .collect()
    };
    assert_exact("daily", &line(&format!("{pair}plot(pair(), \"a\")\n"), &bars), &expected(bars.close.len()));
    let weeks = weekly(&bars).close.len();
    assert_weekly(&format!("{pair}plot(tf(\"1W\", pair()), \"a\")\n"), &expected(weeks), &bars);
    let count = "def count_up():\n    c = 0\n    for bar in bars:\n        c = c + 1\n    return c\n";
    let counted: Vec<f64> = (1..=weeks).map(|n| n as f64).collect();
    assert_weekly(&format!("{count}plot(tf(\"1W\", count_up()), \"a\")\n"), &counted, &bars);
}

#[test]
fn changing_a_parameter_recomputes_the_carried_value() {
    let source = "n = param(20, 2, 100)\n평균 = close\nfor bar in bars:\n    평균 += (close - 평균) * 2 / (n + 1)\nplot(평균, \"a\")\nbuy(when=close > 평균)\n";
    let program = compiled(source);
    let bars = daily();
    let plan = Plan::new(&program);
    let value = program.actions.iter().flat_map(|a| a.action.exprs()).next().unwrap();
    let read = |evaluation: &Evaluation| match evaluation.column(value) {
        Some(Column::Series(values)) => values.clone(),
        other => panic!("{other:?}"),
    };
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
    for n in [20.0, 5.0, 60.0] {
        evaluation.set_param(ParamId(0), n).unwrap();
        evaluation.run().unwrap();
        let expected = loop_values(&bars, bars.close[0], |held, t| held + (bars.close[t] - held) * 2.0 / (n + 1.0));
        assert_exact("param", &read(&evaluation), &expected);
        let chosen = IndicatorRun::new(drawn("n = param(20, 2, 100)\n평균 = close\nfor bar in bars:\n    평균 += (close - 평균) * 2 / (n + 1)\nplot(평균, \"a\")\n"), &[n], (0..bars.close.len()).map(|i| chart_bar(&bars, i))).unwrap();
        assert_exact("chosen", chosen.line(0).unwrap(), &expected);
    }
}

#[test]
fn a_carried_value_can_be_screened() {
    let bars = daily();
    let rule = Rule { output: Output { from: OutputKind::Variable, name: "오름".to_string() }, test: Test::Holds };
    let judge = Judge::new(&drawn(SUPERTREND), &rule, &BTreeMap::new()).unwrap_or_else(|e| panic!("{e}"));
    let expected: Vec<bool> = line("plot(1 if supertrend_up() else 0, \"a\")\n", &bars).iter().map(|&v| v != 0.0).collect();
    assert_eq!(judge.column(bars.bars()), expected);
}

fn flags(bars: &Synthetic, count: usize) -> Vec<Bar> {
    (0..count).map(|i| chart_bar(bars, i)).collect()
}

fn traced_rows(source: &str, bars: Vec<Bar>) -> Vec<Vec<f64>> {
    let trace = IndicatorTrace::new(drawn(source), &[], bars).unwrap();
    (0..trace.steps().len()).map(|i| trace.column(i).unwrap().to_vec()).collect()
}

#[test]
fn finished_bars_never_change_and_a_preview_then_a_push_is_a_push() {
    let source = format!("{SUPERTREND}{}위로 = 0\n내림 = False\nfor bar in bars:\n    내림 = close < close[1] or 내림 and close < open\n    위로 = 위로 + 1 if 내림 else 위로\nplot(추세선, \"a\")\nplot(멈춤, \"b\")\nplot(위로, \"c\")\n", PARABOLIC.replace("오름", "방향"));
    let bars = Synthetic::new(160, 5);
    let full: Vec<Vec<f64>> = lines(&source, &bars);
    for len in [1, 2, 11, 80, 159] {
        let mut prefix = bars.clone();
        for column in [&mut prefix.open, &mut prefix.high, &mut prefix.low, &mut prefix.close, &mut prefix.volume, &mut prefix.value] {
            column.truncate(len);
        }
        prefix.t.truncate(len);
        for (short, long) in lines(&source, &prefix).iter().zip(&full) {
            assert_exact("prefix", short, &long[..len]);
        }
    }
    let mut run = IndicatorRun::new(drawn(&source), &[], flags(&bars, 60)).unwrap();
    for i in 60..bars.close.len() {
        for price in [1.0, 1_000_000.0, bars.close[i] * 0.9] {
            run.preview(flat_bar(bars.t[i] as f64, price, 10.0)).unwrap();
        }
        let previewed = run.preview(chart_bar(&bars, i)).unwrap();
        let pushed = run.push_confirmed(chart_bar(&bars, i)).unwrap();
        assert_exact("preview", &previewed, &pushed);
        assert_exact("pushed", &pushed, &full.iter().map(|line| line[i]).collect::<Vec<_>>());
    }
    for (i, line) in full.iter().enumerate() {
        assert_exact("streamed", run.line(i).unwrap(), line);
    }
    let traced = traced_rows(&source, flags(&bars, 100));
    for (short, long) in traced_rows(&source, flags(&bars, 160)).iter().zip(&traced) {
        assert_exact("trace prefix", &short[..100], long);
    }
}

#[test]
fn the_values_of_lines_inside_the_loop_are_the_values_at_each_bar() {
    let bars = daily();
    let source = "s = 0\nfor bar in bars:\n    t = s * 2\n    s = s + 1\nplot(s, \"a\")\n";
    let trace = IndicatorTrace::new(drawn(source), &[], flags(&bars, 5)).unwrap();
    let rows: Vec<(Option<&str>, u32, &[f64])> = trace.steps().iter().enumerate().map(|(i, step)| (step.name.as_deref(), step.line, trace.column(i).unwrap())).collect();
    assert_eq!(rows[1], (Some("t"), 3, &[0.0, 2.0, 4.0, 6.0, 8.0][..]));
    assert_eq!(rows[2], (Some("s"), 4, &[1.0, 2.0, 3.0, 4.0, 5.0][..]));
}

#[test]
fn formatting_keeps_the_loop() {
    let written = "s=na\nfor  bar in bars :\n  s=close  if not defined( s ) else s\nplot(s,\"a\")\n";
    assert_eq!(script::format(written).unwrap_or_else(|e| panic!("{}", render(&e))), "s = na\nfor bar in bars:\n    s = close if not defined(s) else s\nplot(s, \"a\")\n");
}

#[test]
fn the_summary_says_what_is_carried_in_korean() {
    let indicator = drawn(&format!("{EXPONENTIAL}plot(평균, \"a\")\nplot(close + na, \"b\")\n"));
    let text: Vec<String> = script::summary::summarize_indicator(&indicator).into_iter().map(|line| line.text).collect();
    assert!(text.iter().any(|line| line.contains("봉마다 이어 계산한 값(처음 종가, 그다음 앞 봉 값 + ")), "{text:?}");
    assert!(text.iter().any(|line| line.contains("종가 + 값 없음")), "{text:?}");
    let empty = script::summary::summarize_indicator(&drawn("s = na\nfor bar in bars:\n    s = close if close > open else s\nplot(s, \"a\")\n"));
    assert!(empty.iter().any(|line| line.text.contains("(처음 값 없음, 그다음 ")), "{empty:?}");
    let kept = script::summary::summarize_indicator(&drawn("s = na\nfor bar in bars:\n    s = s + close if defined(s) else close\nplot(s, \"a\")\n"));
    assert!(kept.iter().any(|line| line.text.contains("앞 봉 값이 있음이면")), "{kept:?}");
    let off = script::summary::summarize_indicator(&drawn("on = False\nfor bar in bars:\n    on = not on\nplot(1 if on else 0, \"a\")\n"));
    assert!(off.iter().any(|line| line.text.contains("(처음 거짓, 그다음 ")), "{off:?}");
}

#[test]
fn a_carried_price_level_is_drawn_over_the_candles_and_a_running_total_is_not() {
    use script::indicator::Scale;
    let scale = |body: &str| drawn(body).layout().looks[0].scale;
    assert_eq!(scale(&format!("{EXPONENTIAL}plot(평균, \"a\")\n")), Scale::Price);
    assert_eq!(scale(&format!("{SUPERTREND}plot(추세선, \"a\")\n")), Scale::Price);
    assert_eq!(scale(&format!("{PARABOLIC}plot(멈춤, \"a\")\n")), Scale::Price);
    assert_eq!(scale("top = high\nfor bar in bars:\n    top = max(top, high)\nplot(top, \"a\")\n"), Scale::Price);
    assert_eq!(scale("total = 0\nfor bar in bars:\n    total += close\nplot(total, \"a\")\n"), Scale::Other);
    assert_eq!(scale("tally = 0\nfor bar in bars:\n    tally += 1\nplot(tally, \"a\")\n"), Scale::Other);
}

#[test]
fn a_name_the_user_gave_to_na_or_bars_wins() {
    let bars = daily();
    assert_eq!(line("na = 5\nplot(close + na, \"a\")\n", &bars)[3], bars.close[3] + 5.0);
    assert_eq!(line("def na(x):\n    return x * 2\nplot(na(close), \"a\")\n", &bars)[3], bars.close[3] * 2.0);
    assert_exact("bars", &line("bars = 3\ns = 0\nfor bar in bars:\n    s = s + bars\nplot(sma(close, bars) + s * 0, \"a\")\n", &bars), &line("plot(sma(close, 3), \"a\")\n", &bars));
    assert_eq!(line("def bars(x):\n    return x + 1\ns = 0\nfor b in bars:\n    s = bars(s)\nplot(s, \"a\")\n", &bars)[3], 4.0);
}

fn refused(source: &str, line: u32, col: u32, needle: &str) {
    for errors in [script::compile(&with_buy(source)).err(), script::compile_indicator(source).err()] {
        let errors = errors.unwrap_or_else(|| panic!("오류가 나야 합니다:\n{source}"));
        let found = errors.iter().find(|e| e.message.contains(needle)).unwrap_or_else(|| panic!("`{needle}` 오류가 없습니다:\n{}\n---\n{source}", render(&errors)));
        assert_eq!((found.span.start.line, found.span.start.col), (line, col), "{needle}: {}\n{source}", found.message);
    }
}

#[test]
fn what_the_loop_does_not_take_is_refused_where_it_is_written() {
    let head = "s = 0\nfor bar in bars:\n";
    let inside = |body: &str| format!("{head}    {body}\n");
    refused("s = 0\nif close > open:\n    for bar in bars:\n        s += 1\n", 3, 9, "`if`나 `for` 안에 쓸 수 없습니다");
    refused("s = 0\nfor i in range(2):\n    for bar in bars:\n        s += 1\n", 3, 9, "`if`나 `for` 안에 쓸 수 없습니다");
    refused("def f():\n    s = 0\n    if True:\n        for bar in bars:\n            s += 1\n    return s\n", 4, 20, "`if`나 `for` 안에 쓸 수 없습니다");
    refused(&inside("for b in bars:\n        s += 1"), 3, 9, "다시 쓸 수 없습니다");
    refused("def f():\n    t = 0\n    for bar in bars:\n        t += 1\n    return t\nx = f()\ns = 0\nfor bar in bars:\n    s = s + f()\n", 3, 9, "다시 쓸 수 없습니다");
    refused("s = 0\nfor bar in bars:\n    def f():\n        return 1\n", 3, 9, "함수를 만드는 문법");
    refused(&inside("s = param(1, 0, 2)"), 3, 9, "`param`은 `for … in bars:` 안에서 쓸 수 없습니다");
    refused(&inside("return s"), 3, 5, "함수 밖에서 `return`");
    refused(&inside("s = s + bar"), 3, 13, "`close`처럼 계열을 바로 쓰세요");
    refused(&inside("bar = 1"), 3, 5, "값을 줄 수 없습니다");
    refused(&inside("s = x + 1\n    x = s"), 3, 9, "`x`는 처음 값이 없습니다. 묶음 앞에서 `x = na`나 `x = False`처럼");
    refused("for bar in bars:\n    total += close\n", 2, 5, "처음 값이 없습니다");
    refused("s = 0\nfor bar in bars:\n    if close > open:\n        t = 1\n        s += t\nplot(t, \"t\")\n", 6, 6, "일부 갈래에서만 대입돼");
    refused(&inside("s = close > open"), 3, 5, "`s`는 묶음 앞에서는 숫자인데 묶음 안에서 참거짓으로 바뀝니다");
    refused("on = False\nfor bar in bars:\n    on = close\n", 3, 5, "참거짓인데 묶음 안에서 숫자");
    refused(&inside("s = sma(s, 3)"), 3, 9, "`sma`는 여러 봉을 보는 함수라");
    refused(&inside("s = ema(s + close, 3)"), 3, 9, "`ema`는 여러 봉을 보는 함수라");
    refused(&inside("s = s[1] + close"), 3, 9, "값을 바꾸기 전에 `이전 = x`처럼");
    refused(&inside("s = shift(s, 1) + close"), 3, 9, "값을 바꾸기 전에 `이전 = x`처럼");
    refused(&inside("u = cross_up(s, close)\n    s = 1 if u else 0"), 3, 9, "여러 봉을 보는 함수라");
    refused(&inside("s = tf(\"1W\", s)"), 3, 18, "`tf`에는");
    let other = script::compile_indicator(&inside("s = symbol(\"005930\", s + close)")).unwrap_err();
    assert!(other[0].message.contains("`symbol`에는") && (other[0].span.start.line, other[0].span.start.col) == (3, 26), "{}", render(&other));
    refused(&inside("s = s + close[-1]"), 3, 19, "미래참조입니다");
    refused(&inside("s = na()"), 3, 9, "`na`는 값이 없다는 뜻의 값이라 부를 수 없습니다");
    refused(&inside("while s < 3:\n        s += 1"), 3, 5, "`while`은 쓸 수 없습니다");
    refused("def f(x):\n    for bar in bars:\n        x = f(x)\n    return x\ny = f(1)\n", 3, 13, "재귀 호출은 쓸 수 없습니다");
    refused("s = 0\nfor c in close:\n    s += c\n", 2, 10, "`for`는 `range(상수)`만 돕니다");
}

#[test]
fn orders_and_drawings_are_refused_inside_the_loop() {
    for call in ["buy(when=close > s)", "plot(s, \"a\")"] {
        let found = has(&format!("s = 0\nfor bar in bars:\n    s += 1\n    {call}\n"), Category::Invalid, "묶음 안에서는 주문·설정·그리기 함수를 부를 수 없습니다");
        assert_eq!((found.span.start.line, found.span.start.col), (4, 5));
    }
    let alerted = script::compile_indicator("s = 0\nfor bar in bars:\n    alert(close > s, \"a\")\n").unwrap_err();
    assert!(alerted.iter().any(|error| error.message.contains("묶음 안에서는 주문·설정·그리기 함수를 부를 수 없습니다")), "{}", render(&alerted));
    let errors = script::compile_indicator("s = 0\nfor bar in bars:\n    mark(close > s, \"a\")\n").unwrap_err();
    assert!(errors[0].message.contains("그리기 함수를 부를 수 없습니다"), "{}", render(&errors));
}

#[test]
fn the_limits_still_hold_with_a_loop() {
    let many: String = (0..600).map(|i| format!("    s = s + close * {i}\n")).collect();
    let found = has(&with_buy(&format!("s = 0\nfor bar in bars:\n{many}")), Category::Limit, "서로 다른 계열 식 수");
    assert!(found.span.start.line > 2, "{}", found.span.start.line);
    let coupled: String = (0..300).map(|i| format!("    a = b + {i}\n    b = a * close\n")).collect();
    has(&with_buy(&format!("a, b = 0, 0\nfor bar in bars:\n{coupled}")), Category::Limit, "서로 다른 계열 식 수");
    let unrolled = "s = 0\nfor bar in bars:\n    for i in range(300):\n        s += i\n";
    has(&with_buy(unrolled), Category::Limit, "`for` 펼친 횟수 합");
    let long = format!("s = 0\nfor bar in bars:\n{}", "    s = s + 1\n".repeat(4_000));
    assert!(script::compile_indicator(&long).unwrap_err()[0].category == Category::Limit);
}

fn settles_quickly(source: &str) {
    let started = std::time::Instant::now();
    let compiled = script::compile_indicator(source);
    if let Ok(indicator) = &compiled {
        script::summary::summarize_indicator(indicator);
    }
    let taken = started.elapsed();
    assert!(taken < std::time::Duration::from_secs(5), "{taken:?}, 통과 {}", compiled.is_ok());
}

#[test]
fn functions_that_carry_values_are_expanded_once_for_each_argument() {
    let mut source = "def f0(x):\n    for bar in bars:\n        y = x\n    return x\n".to_string();
    for level in 1..8 {
        source += &format!("def f{level}(x):\n");
        source.extend((0..8).map(|n| format!("    a{n} = f{}(x)\n", level - 1)));
        source += "    return x\n";
    }
    settles_quickly(&format!("{source}plot(f7(close), \"a\")\n"));
}

#[test]
fn a_long_chain_of_branches_is_checked_in_time() {
    settles_quickly("stop, hits = na, 0\nfor bar in bars:\n    for i in range(200):\n        if close > open + i:\n            hits += 1\n        elif close < open - i:\n            stop = low\nplot(stop, \"a\")\n");
    let doubled = "        c = c or c\n".repeat(30);
    settles_quickly(&format!("s = na\nfor bar in bars:\n    c = close > s\n    if close > open:\n{doubled}    if c:\n        s = low\nplot(s, \"a\")\n"));
    let same = "    c = c or c\n".repeat(30);
    settles_quickly(&format!("s = na\nfor bar in bars:\n    c = close > s\n{same}    if c:\n        s = low\nplot(s, \"a\")\n"));
}

#[test]
fn loops_that_multiply_the_expression_meet_the_expansion_limit() {
    let blocks: String = (0..12).map(|n| format!("s{n} = y\nfor bar in bars:\n    s{n} = s{n} + open\n    y = min(min(s{n}, s{n}), min(s{n}, s{n}))\n")).collect();
    let source = format!("y = close\n{blocks}plot(y, \"a\")\n");
    settles_quickly(&source);
    let errors = script::compile_indicator(&source).unwrap_err();
    assert!(errors.iter().any(|error| error.message.contains("펼친 뒤")), "{}", render(&errors));
}

#[test]
fn a_state_beside_a_constant_condition_works_inside_tf() {
    for fixed in ["5 > 3", "p > 3"] {
        let body = |call: &str| format!("p = param(5, 1, 9)\ndef f():\n    on = False\n    for bar in bars:\n        on = not (on and {fixed})\n    return 1 if on else 0\nplot({call}, \"a\")\n");
        drawn(&body("f()"));
        drawn(&body("tf(\"1W\", f())"));
    }
}

#[test]
fn reading_the_bar_name_after_the_loop_says_it_has_no_value() {
    refused("s = 0\nfor bar in bars:\n    s += 1\nplot(bar, \"a\")\n", 4, 6, "`bar`는 봉을 하나씩 도는 이름이라 값이 없습니다");
    drawn("s = 0\nfor bar in bars:\n    s += 1\nbar = s\nplot(bar, \"a\")\n");
}
