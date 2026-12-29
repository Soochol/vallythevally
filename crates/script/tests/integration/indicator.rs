use indicators::{BarInput, Engine, MaMethod, Spec, ValidSpec};
use script::builtins::{DrawFunction, SeriesField};
use script::diagnostic::Diagnostic;
use script::exec::{Column, Evaluation};
use script::indicator::{Place, Scale, Tone, View};
use script::plan::Plan;
use script::program::{Action, Period};
use script::stream::{Bar, IndicatorRun, IndicatorTrace, Materials, RunError};
use script::{Category, Indicator};

use crate::support::bars::{Rng, Synthetic, assert_close, assert_exact, condition, every_function};
use crate::support::{compiled, render};

fn indicator(source: &str) -> Indicator {
    match script::compile_indicator(source) {
        Ok(indicator) => indicator,
        Err(errors) => panic!("컴파일 실패:\n{}\n---\n{source}", render(&errors)),
    }
}

fn bar(bars: &Synthetic, i: usize, program_net: f64) -> Bar {
    Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: f64::NAN, materials: Materials::default().with(SeriesField::ProgramNet, program_net) }
}

fn program_net(i: usize) -> f64 {
    if i < 20 || i % 97 == 13 { f64::NAN } else { ((i * 7919) % 2001) as f64 - 1000.0 }
}

fn feed(bars: &Synthetic, len: usize) -> impl Iterator<Item = Bar> + '_ {
    (0..len).map(|i| bar(bars, i, program_net(i)))
}

fn run(source: &str, bars: &Synthetic, len: usize) -> IndicatorRun {
    IndicatorRun::new(indicator(source), &[], feed(bars, len)).unwrap()
}

fn lines(run: &IndicatorRun) -> Vec<Vec<f64>> {
    (0..run.indicator().plots.len()).map(|i| run.line(i).unwrap().to_vec()).collect()
}

#[derive(Clone, Copy)]
enum Match {
    Bits,
    Close,
}

fn same_as_chart(source: &str, spec: Spec, how: Match) {
    let all = Synthetic::new(900, 0xc0de);
    let confirmed = 899;
    let engine_bars = indicators::Columns::new(&all.t[..confirmed], &all.open[..confirmed], &all.high[..confirmed], &all.low[..confirmed], &all.close[..confirmed], &all.volume[..confirmed]).unwrap();
    let engine = Engine::new(&ValidSpec::new(spec).unwrap(), &engine_bars);
    let mut ours = run(source, &all, confirmed);
    let check = |name: &str, a: &[f64], b: &[f64]| match how {
        Match::Bits => assert_exact(name, a, b),
        Match::Close => assert_close(name, a, b, 1e-9),
    };
    assert_eq!(ours.indicator().plots.len(), engine.output().lines.len(), "{source}");
    for (i, reference) in engine.output().lines.iter().enumerate() {
        check(reference.id.as_wire(), ours.line(i).unwrap(), &reference.values);
        assert_eq!(ours.indicator().plots[i].shift, reference.shift, "{}", reference.id.as_wire());
    }
    let last = confirmed;
    let forming = BarInput { t: all.t[last], open: all.open[last], high: all.high[last], low: all.low[last], close: all.close[last], volume: all.volume[last], traded_value: f64::NAN };
    let expected: Vec<f64> = engine.preview(&forming).unwrap().values.into_iter().map(|(_, v)| v).collect();
    check("preview", &ours.preview(bar(&all, last, 0.0)).unwrap(), &expected);
}

#[test]
fn a_simple_average_matches_the_chart_moving_average() {
    same_as_chart("plot(sma(close, 20), \"20일선\")\n", Spec::Ma { method: MaMethod::Sma, period: 20 }, Match::Close);
}

#[test]
fn exponential_average_rsi_and_macd_match_the_chart_bit_for_bit() {
    same_as_chart("plot(ema(close, 20), \"지수\")\n", Spec::Ma { method: MaMethod::Ema, period: 20 }, Match::Bits);
    same_as_chart("plot(rsi(close), \"RSI\")\n", Spec::Rsi { period: 14, signal: None }, Match::Bits);
    same_as_chart("plot(macd(close), \"선\")\nplot(macd_signal(close), \"신호\")\nplot(macd_hist(close), \"막대\")\n", Spec::Macd { fast: 12, slow: 26, signal: 9 }, Match::Bits);
}

#[test]
fn bollinger_and_slow_stochastic_match_the_chart() {
    same_as_chart("plot(bb_upper(close), \"위\")\nplot(bb_mid(close), \"가운데\")\nplot(bb_lower(close), \"아래\")\n", Spec::Bollinger { period: 20, k: 2.0 }, Match::Close);
    same_as_chart("plot(stoch_k(), \"K\")\nplot(stoch_d(), \"D\")\n", Spec::StochSlow { k: 14, d: 3, smooth: 3 }, Match::Close);
    same_as_chart("plot(stoch_k(5, 3, 3), \"K\")\nplot(stoch_d(5, 3, 3), \"D\")\n", Spec::StochSlow { k: 5, d: 3, smooth: 3 }, Match::Close);
}

const ICHIMOKU: &str = "plot(ichimoku_conversion(), \"전환선\")\nplot(ichimoku_base(), \"기준선\")\nplot(ichimoku_span_a(), \"선행스팬A\", shift=25)\nplot(ichimoku_span_b(), \"선행스팬B\", shift=25)\nplot(close, \"후행스팬\", shift=-25)\n";

#[test]
fn ichimoku_with_shifted_spans_matches_the_chart_bit_for_bit_and_in_place() {
    same_as_chart(ICHIMOKU, Spec::Ichimoku { conversion: 9, base: 26, span_b: 52, displacement: 26 }, Match::Bits);
    assert_eq!(indicator(ICHIMOKU).layout().cloud, Some([2, 3]));
}

fn every_drawable() -> Vec<String> {
    let mut exprs = every_function();
    exprs.extend(
        [
            "stdev(close, 90)",
            "wma(close, 300)",
            "sum(volume, 300)",
            "sma(sma(close, 300), 7)",
            "highest(rsi(close), 30)",
            "atr(3)",
            "70",
            "sma(3, 5)",
            "(close - lowest(low, 20)) / (highest(high, 20) - lowest(low, 20)) if volume > 0 else -1",
            "not (close > open) or close.shift(3) >= close and volume != 0",
            "(close > open) == (volume > 0)",
            "-close // 7 % 5 + 2 ** 3",
            "close / (close - open)",
        ]
        .map(String::from),
    );
    exprs
}

fn batch(expr: &str, bars: &Synthetic) -> Vec<f64> {
    let program = compiled(&format!("plot({expr} if True else close, \"p\")\nbuy(when=close > 0)\n"));
    let id = program
        .actions
        .iter()
        .find_map(|a| if let Action::Plot { value, .. } = &a.action { Some(*value) } else { None })
        .expect("plot");
    let plan = Plan::new(&program);
    let days = bars.korean_days();
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars().with_days(&days).unwrap());
    evaluation.run().unwrap();
    match evaluation.column(id) {
        Some(Column::Series(values)) => values.clone(),
        other => panic!("{expr}: {other:?}"),
    }
}

#[test]
fn every_function_draws_the_same_values_the_backtest_computes() {
    let bars = Synthetic::new(1_200, 0xfeed).spaced(600);
    for expr in every_drawable() {
        let drawn = indicator(&format!("plot({expr}, \"p\")\n"));
        let yes_or_no = drawn.graph.ty(drawn.plots[0].value).is_boolean();
        let expected = if yes_or_no { condition(&expr, &bars).into_iter().map(|v| f64::from(u8::from(v))).collect() } else { batch(&expr, &bars) };
        let ours = IndicatorRun::new(drawn, &[], feed(&bars, bars.close.len())).unwrap();
        assert_exact(&expr, ours.line(0).unwrap(), &expected);
    }
}

fn many_lines() -> String {
    "plot(ema(close, 12), \"a\")\nplot(rsi(close), \"b\")\nplot(macd_hist(close), \"c\")\nplot(stoch_d(), \"d\")\nplot(sma(close, 300), \"e\")\nplot(stdev(close, 90), \"f\")\nplot(highest(high, 20), \"g\")\nplot(bars_since(close > open), \"h\")\nplot(sum(program_net, 5), \"i\")\nplot(wma(close, 270), \"j\")\nplot(atr(), \"k\")\nplot(ichimoku_span_a(), \"l\")\nplot(count(rising(close, 2), 10), \"m\")\nplot(cross_up(close, sma(close, 5)), \"n\")\nplot(shift(value, 3), \"o\")\nplot(70, \"p\")\n".to_string()
}

#[test]
fn bars_that_arrive_one_at_a_time_give_the_same_values_as_starting_over() {
    let bars = Synthetic::new(700, 77);
    let source = many_lines();
    let whole = lines(&run(&source, &bars, 700));
    for start in [0usize, 1, 25, 299, 650] {
        let mut live = run(&source, &bars, start);
        for i in start..700 {
            let row = live.preview(bar(&bars, i, program_net(i))).unwrap();
            assert_exact("preview", &row, &whole.iter().map(|l| l[i]).collect::<Vec<_>>());
            let mut rng = Rng(i as u64 + 1);
            let mut other = bar(&bars, i, rng.unit() * 100.0);
            other.close *= 1.0 + rng.unit();
            other.high = other.high.max(other.close);
            live.preview(other).unwrap();
            let pushed = live.push_confirmed(bar(&bars, i, program_net(i))).unwrap();
            assert_exact("push", &pushed, &row);
        }
        assert_eq!(live.len(), 700);
        for (name, (ours, expected)) in lines(&live).iter().zip(&whole).enumerate() {
            assert_exact(&format!("line {name} from {start}"), ours, expected);
        }
    }
}

#[test]
fn every_function_gives_the_same_values_one_bar_at_a_time_as_all_at_once() {
    let bars = Synthetic::new(400, 0xbead).spaced(600);
    let drawable = every_drawable();
    for chunk in drawable.chunks(16) {
        let source: String = chunk.iter().enumerate().map(|(i, expr)| format!("plot({expr}, \"{i}\")\n")).collect();
        let whole = lines(&run(&source, &bars, 400));
        let mut live = run(&source, &bars, 70);
        for i in 70..400 {
            let shown = live.preview(bar(&bars, i, program_net(i))).unwrap();
            let mut other = bar(&bars, i, -1.0);
            other.close *= 1.5;
            other.high = other.high.max(other.close);
            other.volume *= 3.0;
            live.preview(other).unwrap();
            let pushed = live.push_confirmed(bar(&bars, i, program_net(i))).unwrap();
            assert_exact("preview", &shown, &pushed);
        }
        for ((expr, ours), expected) in chunk.iter().zip(lines(&live)).zip(&whole) {
            assert_exact(expr, &ours, expected);
        }
    }
}

#[test]
fn a_bar_that_does_not_follow_the_last_one_is_refused_and_leaves_the_values_alone() {
    let bars = Synthetic::new(50, 3);
    let mut live = run("plot(ema(close, 5), \"a\")\n", &bars, 40);
    let before = lines(&live);
    assert_eq!(live.push_confirmed(bar(&bars, 39, 0.0)), Err(RunError::NotAscending { index: 40 }));
    let mut broken = bar(&bars, 40, 0.0);
    broken.close = f64::NAN;
    assert_eq!(live.preview(broken), Err(RunError::NotFinite { index: 40, field: "close" }));
    assert_eq!(lines(&live).iter().map(Vec::len).collect::<Vec<_>>(), before.iter().map(Vec::len).collect::<Vec<_>>());
    assert_exact("a", &lines(&live)[0], &before[0]);
}

#[test]
fn chosen_param_values_change_the_lines_and_impossible_lengths_are_errors() {
    let bars = Synthetic::new(200, 11);
    let source = "n = param(5, 2, 30)\nm = param(0, 0, 10)\nplot(sma(close, n - m), \"a\")\n";
    let chosen = IndicatorRun::new(indicator(source), &[20.0, 0.0], feed(&bars, 200)).unwrap();
    assert_exact("n=20", chosen.line(0).unwrap(), run("plot(sma(close, 20), \"a\")\n", &bars, 200).line(0).unwrap());
    let error = IndicatorRun::new(indicator(source), &[2.0, 5.0], feed(&bars, 0)).unwrap_err();
    assert!(error.to_string().contains("`sma`의 봉 수는"), "{error}");
}

fn looks(source: &str) -> Vec<(&'static str, &'static str, &'static str)> {
    indicator(source).layout().looks.iter().map(|l| (l.scale.wire(), l.tone.wire(), l.view.wire())).collect()
}

fn scale_of(expr: &str) -> Scale {
    indicator(&format!("plot({expr}, \"p\")\n")).layout().looks[0].scale
}

#[test]
fn prices_and_things_built_from_them_are_drawn_on_the_price_scale() {
    for expr in [
        "close",
        "sma(close, 20)",
        "ema(high, 5) * 1.02",
        "highest(high, 20)",
        "(high + low + close) / 3",
        "close + 100",
        "bb_upper(close)",
        "sma(close, 20) + 2 * stdev(close, 20)",
        "close - atr() * 3",
        "2 * ema(close, 10) - ema(ema(close, 10), 10)",
        "ichimoku_span_a()",
        "max(close, open)",
        "close if close > open else open",
        "sum(value, 20) / sum(volume, 20)",
    ] {
        assert_eq!(scale_of(expr), Scale::Price, "{expr}");
    }
    for expr in ["volume", "value", "sma(volume, 20)", "volume * 2", "close * volume", "highest(value, 10)"] {
        assert_eq!(scale_of(expr), Scale::Volume, "{expr}");
    }
    for expr in ["rsi(close)", "close - open", "close - sma(close, 20)", "macd(close)", "stdev(close, 20)", "close / sma(close, 5)", "pct_change(close, 1)", "program_net", "close > open", "close * volume / close / volume", "volume - sma(volume, 20)", "70"] {
        assert_eq!(scale_of(expr), Scale::Other, "{expr}");
    }
}

#[test]
fn directly_drawn_volume_flows_and_conditions_are_bars() {
    assert_eq!(looks("v = volume\nplot(v, \"a\")\nplot(value, \"b\")\nplot(program_net, \"c\")\nplot(close > open, \"d\")\nplot(sma(volume, 20), \"e\")\n"), [("volume", "candle", "bar"), ("volume", "candle", "bar"), ("other", "sign", "bar"), ("other", "none", "bar"), ("volume", "none", "line")]);
}

#[test]
fn only_all_price_lines_go_on_the_price_pane_and_constant_lines_follow_the_others() {
    let place = |source: &str| indicator(source).layout().place;
    assert_eq!(place("plot(sma(close, 5), \"a\")\nplot(50000, \"지지선\")\n"), Place::Price);
    assert_eq!(looks("plot(sma(close, 5), \"a\")\nplot(50000, \"지지선\")\n")[1], ("price", "none", "line"));
    assert_eq!(place("plot(sma(close, 5), \"a\")\nplot(rsi(close), \"b\")\n"), Place::Own);
    assert_eq!(looks("plot(rsi(close), \"a\")\nplot(70, \"과열\")\n")[1].0, "other");
    assert_eq!(place("plot(70, \"a\")\n"), Place::Own);
    assert_eq!(place("plot(volume, \"a\")\n"), Place::Own);
}

#[test]
fn the_materials_listed_are_the_ones_the_plots_and_named_lines_read() {
    let layout = indicator("unused = volume\nnet = sum(program_net, 5)\nplot(net, \"a\")\nplot(sma(close, 5) - open, \"b\")\n").layout();
    assert_eq!(layout.series, [SeriesField::Open, SeriesField::Close, SeriesField::Volume, SeriesField::ProgramNet]);
    assert_eq!(layout.cloud, None);
    assert_eq!(indicator("plot(ichimoku_span_b(), \"b\")\nplot(ichimoku_span_a(), \"a\")\n").layout().cloud, Some([1, 0]));
    assert_eq!(layout.looks.iter().map(|l| (l.tone, l.view)).collect::<Vec<_>>(), [(Tone::Plain, View::Line), (Tone::Plain, View::Line)]);
}

fn refused(source: &str) -> Vec<Diagnostic> {
    match script::compile_indicator(source) {
        Ok(_) => panic!("오류가 나야 하는데 통과했습니다:\n{source}"),
        Err(errors) => errors,
    }
}

fn refused_once(source: &str, line: u32, needles: &[&str]) {
    let errors = refused(source);
    assert_eq!(errors.len(), 1, "오류가 하나여야 합니다:\n{}\n---\n{source}", render(&errors));
    assert_eq!(errors[0].span.start.line, line, "{source}");
    for needle in needles {
        assert!(errors[0].message.contains(needle), "`{needle}`이 없습니다: {}\n---\n{source}", errors[0].message);
    }
}

const LINE: &str = "plot(close, \"a\")\n";

#[test]
fn a_repeated_plot_name_takes_its_own_particle() {
    for (label, needle) in [("종가", "\"종가\"가 이미"), ("20일선", "\"20일선\"이 이미"), ("이평(20)", "\"이평(20)\"이 이미"), ("MA(20)", "\"MA(20)\"가 이미")] {
        let line = format!("plot(close, \"{label}\")\n");
        refused_once(&line.repeat(2), 2, &[needle]);
    }
}

#[test]
fn trading_calls_are_refused_with_what_to_do_instead() {
    refused_once(&format!("{LINE}buy(when=close > open)\n"), 2, &["`buy`", "plot(조건"]);
    refused_once(&format!("{LINE}sell(when=close > open)\n"), 2, &["`sell`", "plot(조건"]);
    for name in ["strategy(\"x\")", "stop_loss(5)", "take_profit(5)", "trailing_stop(5)", "time_stop(5)", "costs()", "universe()", "add_position(when=close > 0)", "rebalance(hold=close > 0)", "fills()", "holdout(30)"] {
        refused_once(&format!("{LINE}{name}\n"), 2, &["매매 함수", "plot(값"]);
    }
    refused_once(&format!("{LINE}x = size_equal()\n"), 2, &["`size_equal`", "매매 함수"]);
    refused_once(&format!("def f(x):\n    buy(when=x)\n    return x\n{LINE}"), 2, &["`buy`", "매매 함수"]);
    refused_once(&format!("n = param(1, 0, 2)\nif n > 1:\n    sell(when=close > 0)\n{LINE}"), 3, &["`sell`", "매매 함수"]);
}

#[test]
fn materials_and_functions_the_chart_cannot_compute_are_refused_with_a_way_out() {
    for (expr, needle) in [("market_cap", "value"), ("rank_top(close, 10)", "highest"), ("rank_pct(close)", "highest")] {
        let name = expr.split('(').next().unwrap();
        refused_once(&format!("{LINE}plot({expr}, \"b\")\n"), 2, &[&format!("`{name}`"), needle]);
    }
}

#[test]
fn every_name_the_table_blocks_is_refused_and_every_other_name_of_the_language_is_offered() {
    use script::catalog::{INDICATOR_UNAVAILABLE, Mode, every_language_name};
    for name in every_language_name() {
        assert_ne!(Mode::Indicator.entry(name).is_some(), Mode::Indicator.unavailable(name).is_some(), "{name}");
        assert_ne!(Mode::Strategy.entry(name).is_some(), Mode::Strategy.unavailable(name).is_some(), "{name}");
        assert_eq!(Mode::Strategy.unavailable(name).is_some(), SeriesField::from_name(name).is_some_and(SeriesField::is_chart_only) || DrawFunction::from_name(name).is_some() || name == "symbol", "{name}");
    }
    for blocked in INDICATOR_UNAVAILABLE {
        assert!(every_language_name().any(|n| n == blocked.name), "{}", blocked.name);
        let errors = refused(&format!("{LINE}{}()\n", blocked.name));
        assert!(errors.iter().any(|e| e.message.contains(blocked.reason)), "{}: {}", blocked.name, render(&errors));
    }
}

#[test]
fn code_without_a_single_statement_is_refused() {
    for source in ["", " ", "\n\n", "# 설명만 남김\n", "\u{feff}\r\n  # 설명\r\n\r\n"] {
        refused_once(source, 1, &["지표 코드가 비어 있습니다"]);
    }
}

#[test]
fn nothing_has_to_be_drawn_and_drawn_names_cannot_repeat() {
    for source in ["x = sma(close, 5)\nsignal = cross_up(close, x)\n", "def f(x):\n    return x\n"] {
        let drawn = indicator(source);
        assert!(drawn.outputs().is_empty(), "{source}");
        let layout = drawn.layout();
        assert_eq!((layout.looks.len(), layout.fills.len(), layout.cloud), (0, 0, None), "{source}");
        let run = run(source, &Synthetic::new(30, 1), 30);
        assert_eq!((run.len(), run.line(0)), (30, None), "{source}");
    }
    let quiet = indicator("n = sma(volume, 3)\n");
    assert_eq!(quiet.layout().series, [SeriesField::Volume]);
    assert_eq!(script::summary::summarize_indicator(&quiet).into_iter().map(|line| line.text).collect::<Vec<_>>(), ["n: 거래량의 3봉 평균"]);
    refused_once("plot(close, \"선\")\nplot(open, \"선\")\n", 2, &["\"선\"이 이미", "다른 이름"]);
    refused_once("for i in range(2):\n    plot(sma(close, i + 1), \"선\")\n", 2, &["이미"]);
    refused_once("plot(close, \" \")\n", 1, &["이름이 비었습니다"]);
    refused_once("plot(close + 1)\n", 1, &["label"]);
    let too_many: String = (0..17).map(|i| format!("plot(close, \"{i}\")\n")).collect();
    refused_once(&too_many, 17, &["17 / 16"]);
}

#[test]
fn shift_takes_a_whole_number_of_bars_within_the_limit() {
    assert_eq!(indicator("plot(close, \"a\", shift=-200)\nplot(close, \"b\", shift=100 + 100)\nplot(close, \"c\")\n").plots.iter().map(|p| p.shift).collect::<Vec<_>>(), [-200, 200, 0]);
    refused_once("plot(close, \"a\", shift=201)\n", 1, &["-200", "200", "201"]);
    refused_once("plot(close, \"a\", shift=-201)\n", 1, &["-201"]);
    refused_once("plot(close, \"a\", shift=1.5)\n", 1, &["정수"]);
    refused_once("plot(close, \"a\", shift=close)\n", 1, &["shift=25"]);
    refused_once("n = param(5, 1, 9)\nplot(close, \"a\", shift=n)\n", 2, &["param", "shift=25"]);
    refused_once("plot(shift(close, -1), \"a\")\n", 1, &["미래참조", "`plot`의 `shift`"]);
}

#[test]
fn mistakes_point_at_their_line_in_words_about_indicator_code() {
    refused_once("plot(close, \"a\")\nx = close[1:2]\n", 2, &["지표 코드", "sum(x, 3)"]);
    refused_once("plot(close, \"a\")\nimport os\n", 2, &["지표 코드"]);
    refused_once("x = close\nx + 1\nplot(x, \"a\")\n", 2, &["plot(값"]);
    refused_once("plot(clos, \"a\")\n", 1, &["`close`를 뜻했나요"]);
    let syntax = refused("x = (close\n");
    assert!(syntax.iter().all(|e| e.category == Category::Syntax), "{}", render(&syntax));
    let suggestions = refused("plot(market_ca, \"a\")\n");
    assert!(!suggestions[0].message.contains("`market_cap`"), "{}", suggestions[0].message);
}

#[test]
fn an_indicator_longer_than_it_can_be_saved_is_an_error_with_the_reason_while_a_strategy_of_that_size_is_not() {
    let long = format!("plot(close, \"종가\")  # {}\n", "a".repeat(32 * 1024));
    let Err(errors) = script::compile_indicator(&long) else { panic!("지표 코드 한도를 넘겼습니다") };
    assert_eq!(errors.len(), 1, "{}", render(&errors));
    assert_eq!(errors[0].category, Category::Limit);
    assert!(errors[0].message.starts_with("한도를 넘었습니다: 코드 크기"), "{}", errors[0].message);
    assert!(script::parse(&long).is_ok());
}

fn at_kst(t: f64, materials: Materials) -> Bar {
    Bar { t, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 1.0, value: f64::NAN, materials }
}

#[test]
fn a_running_total_skips_bars_without_a_value_and_a_forming_bar_does_not_stay_in_it() {
    let flow = |value: f64| Materials::default().with(SeriesField::ForeignNet, value);
    let bars = [3.0, f64::NAN, -1.0].into_iter().enumerate().map(|(i, v)| at_kst(60.0 * i as f64, flow(v)));
    let mut run = IndicatorRun::new(indicator("plot(cum(foreign_net), \"누적\")\n"), &[], bars).unwrap();
    assert_exact("cum", run.line(0).unwrap(), &[3.0, f64::NAN, 2.0]);
    assert_eq!(run.preview(at_kst(180.0, flow(100.0))).unwrap(), [102.0]);
    assert_eq!(run.push_confirmed(at_kst(180.0, flow(5.0))).unwrap(), [7.0]);
}

#[test]
fn time_reads_as_the_korean_clock_so_a_line_can_start_at_a_chosen_bar() {
    let opened = 1_798_243_200.0;
    let bars = [opened - 32_400.0 - 60.0, opened - 32_400.0, opened, opened + 300.0].map(|t| at_kst(t, Materials::default()));
    let run = IndicatorRun::new(indicator("plot(time, \"때\")\nplot(cum(volume if time >= 202612260900 else 0), \"뒤\")\n"), &[], bars).unwrap();
    assert_exact("time", run.line(0).unwrap(), &[202612252359.0, 202612260000.0, 202612260900.0, 202612260905.0]);
    assert_exact("since", run.line(1).unwrap(), &[0.0, 0.0, 1.0, 2.0]);
}

#[test]
fn code_that_already_uses_a_newer_name_as_its_own_keeps_its_meaning() {
    assert_eq!(lines(&run("revenue = close * 2\ndef cum(x):\n    return x + 1\nplot(cum(revenue), \"a\")\n", &Synthetic::new(3, 1), 3)), lines(&run("plot(close * 2 + 1, \"a\")\n", &Synthetic::new(3, 1), 3)));
    assert!(script::compile("time = close\ncum = sma(time, 5)\nbuy(when=close > cum)\n").is_ok());
    refused_once("close = open\nplot(close, \"a\")\n", 1, &["내장 이름"]);
}

#[test]
fn chart_only_materials_are_refused_in_a_strategy_with_the_reason() {
    let errors = script::compile("buy(when=foreign_net > 0)\n").unwrap_err();
    assert!(errors.len() == 1 && errors[0].message.contains("`foreign_net`") && errors[0].message.contains("차트 지표"), "{}", render(&errors));
}

#[test]
fn flows_draw_as_signed_bars_and_resting_quantities_share_the_volume_scale() {
    let layout = indicator("plot(institution_net, \"기관\")\nplot(ask_total, \"매도\")\nplot(ask_total / bid_total, \"호가비\")\n").layout();
    assert_eq!(layout.looks.iter().map(|l| (l.scale, l.tone, l.view)).collect::<Vec<_>>(), [(Scale::Other, Tone::Sign, View::Bar), (Scale::Volume, Tone::Plain, View::Line), (Scale::Other, Tone::Plain, View::Line)]);
    assert_eq!(layout.series, [SeriesField::InstitutionNet, SeriesField::AskTotal, SeriesField::BidTotal]);
}

#[test]
fn accumulated_flows_keep_their_sign_but_draw_as_lines() {
    assert_eq!(looks("plot(cum(foreign_net / close), \"누적\")\nplot(program_day, \"당일\")\nplot(foreign_net / close, \"수량\")\nplot(whale_day, \"초대형\")\n"), [("other", "sign", "line"), ("other", "sign", "line"), ("other", "sign", "bar"), ("other", "none", "line")]);
}

#[test]
fn an_anchored_average_and_its_bands_stay_on_the_price_scale() {
    let source = "amount = volume if time >= 202612260900 else 0\nprice = (high + low + close) / 3\nvwap = cum(price * amount) / cum(amount)\nsd = sqrt(max(cum(price * price * amount) / cum(amount) - vwap * vwap, 0))\nplot(vwap, \"AVWAP\")\nplot(vwap + sd * 2, \"+2σ\")\nplot(vwap - sd, \"-1σ\")\n";
    assert_eq!(indicator(source).layout().looks.iter().map(|l| l.scale).collect::<Vec<_>>(), [Scale::Price; 3]);
}

#[test]
fn a_line_may_ask_for_its_own_scale() {
    assert_eq!(indicator("plot(program_net, \"순매수\")\nplot(program_share, \"비중\", own_scale=True)\n").plots.iter().map(|p| p.own_scale).collect::<Vec<_>>(), [false, true]);
    refused_once("plot(close, \"a\", own_scale=1)\n", 1, &["own_scale", "True"]);
}

fn traced(source: &str, bars: &Synthetic, len: usize) -> IndicatorTrace {
    IndicatorTrace::new(indicator(source), &[], feed(bars, len)).unwrap()
}

fn rows(trace: &IndicatorTrace) -> Vec<(u32, Option<&str>)> {
    trace.steps().iter().map(|step| (step.line, step.name.as_deref())).collect()
}

#[test]
fn every_named_top_level_line_and_plot_line_is_a_step_in_line_order_with_the_last_value() {
    let source = "length = param(3, 2, 10)\nbase = 5\nmean = sma(close, length)\nabove = close > mean\nlabel = \"글자\"\ndef twice(x):\n    y = x * 2\n    return y\ntotal = 0\nfor i in range(3):\n    total = total + i\nif length > 2:\n    side = high\nelse:\n    side = low\nplot(twice(mean), \"선\")\n";
    let bars = Synthetic::new(40, 7);
    let trace = traced(source, &bars, 40);
    assert_eq!(rows(&trace), [(1, Some("length")), (2, Some("base")), (3, Some("mean")), (4, Some("above")), (9, Some("total")), (11, Some("total")), (13, Some("side")), (15, Some("side")), (16, None)]);
    let column = |line: u32| trace.column(trace.steps().iter().position(|s| s.line == line).unwrap()).unwrap().to_vec();
    assert_eq!(column(1), vec![3.0; 40]);
    assert_eq!(column(2), vec![5.0; 40]);
    assert_eq!(column(9), vec![0.0; 40]);
    assert_eq!(column(11), vec![3.0; 40]);
    assert_exact("side high", &column(13), &bars.high);
    assert_exact("side low", &column(15), &bars.low);
    let mean = column(3);
    assert!(mean[1].is_nan() && !mean[2].is_nan());
    let expected: Vec<f64> = (0..40).map(|i| f64::from(u8::from(bars.close[i] > mean[i]))).collect();
    assert_exact("above", &column(4), &expected);
    assert_exact("plot line", &column(16), run(source, &bars, 40).line(0).unwrap());
    assert!(trace.column(trace.steps().len()).is_none());
}

#[test]
fn marks_fills_and_longer_periods_are_steps_and_a_fill_line_answers_both_edges() {
    let source = "week = tf(\"1W\", high)\nmark(close > open, \"오름\")\nfill(high, low, \"몸\")\nplot(close, \"종가\")\n";
    let bars = Synthetic::new(20, 5);
    let trace = traced(source, &bars, 20);
    assert_eq!(rows(&trace), [(1, Some("week")), (2, None), (3, None), (3, None), (4, None)]);
    let rising: Vec<f64> = (0..20).map(|i| f64::from(u8::from(bars.close[i] > bars.open[i]))).collect();
    assert_exact("mark", trace.column(1).unwrap(), &rising);
    assert_exact("fill upper", trace.column(2).unwrap(), &bars.high);
    assert_exact("fill lower", trace.column(3).unwrap(), &bars.low);
    assert!(trace.column(0).unwrap().iter().all(|v| v.is_nan()));
    assert_eq!(indicator(source).layout().frames, [Period::Week]);
}

#[test]
fn lines_no_plot_uses_change_neither_the_drawn_values_nor_the_layout_but_ask_for_their_materials() {
    let plain = "plot(sma(close, 5), \"평균\")\nplot(ichimoku_span_a(), \"a\")\nplot(ichimoku_span_b(), \"b\")\n";
    let extra = format!("{plain}flow = program_net * 2\nrate = rsi(volume, 5)\nhit = close > open\n");
    let (before, after) = (indicator(plain).layout(), indicator(&extra).layout());
    assert_eq!((&after.looks, after.place, after.cloud), (&before.looks, before.place, before.cloud));
    assert!(!before.series.contains(&SeriesField::ProgramNet) && after.series.contains(&SeriesField::ProgramNet) && after.series.contains(&SeriesField::Volume));
    let bars = Synthetic::new(120, 3);
    let (a, b) = (run(plain, &bars, 120), run(&extra, &bars, 120));
    for (left, right) in lines(&a).iter().zip(lines(&b)) {
        assert_exact("drawn", left, &right);
    }
    let trace = traced(&extra, &bars, 120);
    let flow = trace.column(3).unwrap();
    assert_eq!((flow[30], flow[0].is_nan()), (program_net(30) * 2.0, true));
}

#[test]
fn a_step_that_cannot_run_fails_the_whole_trace_while_the_drawing_run_ignores_it() {
    let bad = "length = param(3, 2, 10)\nunused = sma(close, length)\nplot(close, \"a\")\n";
    let bars = Synthetic::new(10, 1);
    assert!(IndicatorRun::new(indicator(bad), &[0.0], feed(&bars, 10)).is_ok());
    assert!(matches!(IndicatorTrace::new(indicator(bad), &[0.0], feed(&bars, 10)), Err(RunError::Exec(_))));
    assert!(script::compile_indicator("x = sma(close, 0)\nplot(close, \"a\")\n").is_err());
}

#[test]
fn a_misspelled_function_or_material_offers_the_name_that_was_meant() {
    for (wrong, meant) in [("emaa(close, 5)", "ema"), ("highst(close, 5)", "highest"), ("volumn", "volume"), ("clos", "close"), ("program_nett", "program_net"), ("whale_dy", "whale_day"), ("parm(1, 0, 2)", "param")] {
        let source = format!("x = {wrong}\nplot(close, \"a\")\n");
        let messages: Vec<String> = script::compile_indicator(&source).unwrap_err().into_iter().map(|d| d.message).collect();
        let typed = wrong.split('(').next().unwrap();
        assert!(messages.iter().any(|m| m.starts_with(&format!("`{typed}`")) && m.contains("이름이 없습니다. ") && (m.ends_with(&format!("`{meant}`를 뜻했나요?")) || m.ends_with(&format!("`{meant}`을 뜻했나요?")))), "{wrong}: {messages:?}");
    }
}
