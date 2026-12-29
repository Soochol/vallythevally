use script::builtins::SeriesField;
use script::calendar::ChartBase;
use script::exec::{Column, ExecError, Evaluation};
use script::graph::ParamId;
use script::plan::Plan;
use script::stream::{Bar, BarColumns, ChartBars, IndicatorRun, Materials, RunError};

use crate::support::bars::{Synthetic, assert_exact, drawn, every_function};

const DAY: i64 = 86_400;
const HOLED: &str = "(close if volume > 60000 else na)";
const RARELY_HOLED: &str = "(close if volume > 0 else na)";
const TIED: &str = "(round(close / 4000) * 0 if close > open else -(round(close / 4000) * 0))";

fn windowed(x: &str, n: usize) -> Vec<String> {
    ["sma", "ema", "wma", "rsi", "stdev", "highest", "lowest", "sum", "shift", "change", "pct_change", "rising", "falling", "zscore"]
        .into_iter()
        .map(|name| format!("{name}({x}, {n})"))
        .chain([
            format!("bb_upper({x}, {n}, 2)"),
            format!("bb_mid({x}, {n})"),
            format!("bb_lower({x}, {n}, 1.5)"),
            format!("macd({x}, {n}, {}, 9)", n + 7),
            format!("macd_signal({x}, {n}, {}, 9)", n + 7),
            format!("macd_hist({x}, {n}, {}, 9)", n + 7),
            format!("count({x} > open, {n})"),
            format!("correlation({x}, open, {n})"),
            format!("beta({x}, open, {n})"),
        ])
        .collect()
}

fn priced(n: usize) -> Vec<String> {
    ["atr", "vwap_n", "mfi", "cci", "williams_r", "adx", "di_plus", "di_minus", "donchian_upper", "donchian_mid", "donchian_lower", "poc", "va_high", "va_low", "ichimoku_base", "supertrend"]
        .into_iter()
        .map(|name| format!("{name}({n})"))
        .chain([format!("stoch_k({n}, 3, 5)"), format!("stoch_d({n}, 3, 5)"), format!("keltner_upper({n}, 2)"), format!("keltner_lower({n}, 2)"), format!("ichimoku_span_a({n}, {})", n + 4)])
        .collect()
}

fn pointwise() -> Vec<String> {
    let pairs = ["cross_up", "cross_down", "min", "max"].map(|name| format!("{name}({HOLED}, sma(close, 5))"));
    let alone = ["abs", "log", "sqrt", "cum", "cum_day", "defined"].map(|name| format!("{name}({HOLED})"));
    let mixed = ["2 if close > open else 3", "param(3, 1, 9) * close", "1 - param(3, 1, 9)", "round(close / 3, 1)", "since(close > open, volume)", "bars_since(close > open)", "true_range()"].map(str::to_string);
    pairs.into_iter().chain(alone).chain(mixed).collect()
}

fn plotted(expressions: &[String]) -> Vec<String> {
    let is_condition = |e: &&String| ["cross_", "rising", "falling", "defined", "gap_", "supertrend_up"].iter().any(|name| e.starts_with(name));
    expressions
        .chunks(12)
        .map(|chunk| chunk.iter().enumerate().map(|(i, e)| if is_condition(&e) { format!("plot(1 if {e} else 0, \"{i}\")\n") } else { format!("plot({e}, \"{i}\")\n") }).collect())
        .collect()
}

fn sources() -> Vec<String> {
    let mut expressions = pointwise();
    expressions.extend(every_function());
    for n in [1, 2, 7, 8, 9, 40, 64, 65, 130, 256, 300] {
        for x in ["close", HOLED, RARELY_HOLED, TIED] {
            expressions.extend(windowed(x, n));
        }
        expressions.extend(priced(n));
    }
    plotted(&expressions)
}

fn bars(len: usize) -> Synthetic {
    let mut bars = Synthetic::new(len, 21).spaced(DAY);
    for i in (0..len).filter(|i| i / 50 % 4 == 2) {
        for column in [&mut bars.open, &mut bars.high, &mut bars.low, &mut bars.close] {
            column[i] = 9_000.0;
        }
        bars.volume[i] = 0.0;
        bars.value[i] = 0.0;
    }
    bars
}

fn chart_bars(bars: &Synthetic) -> Vec<Bar> {
    (0..bars.t.len()).map(|i| Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: bars.value[i], materials: Materials::default() }).collect()
}

fn lines(run: &IndicatorRun) -> Vec<Vec<f64>> {
    (0..run.indicator().outputs().len()).map(|i| run.line(i).unwrap().to_vec()).collect()
}

fn assert_same_lines(name: &str, ours: &[Vec<f64>], reference: &[Vec<f64>]) {
    assert_eq!(ours.len(), reference.len(), "{name}");
    for (i, (a, b)) in ours.iter().zip(reference).enumerate() {
        assert_exact(&format!("{i}번째 선, {name}"), a, b);
    }
}

#[test]
fn a_whole_run_leaves_the_values_and_the_state_that_pushing_each_bar_leaves() {
    let bars = chart_bars(&bars(1_700));
    for source in sources() {
        for settled in [0, 1, 6, 300, 1_640] {
            let mut whole = IndicatorRun::new(drawn(&source), &[], bars[..settled].iter().copied()).unwrap();
            let mut pushed = IndicatorRun::new(drawn(&source), &[], std::iter::empty()).unwrap();
            for bar in &bars[..settled] {
                pushed.push_confirmed(*bar).unwrap();
            }
            assert_same_lines(&format!("봉 {settled}개\n{source}"), &lines(&whole), &lines(&pushed));
            for bar in &bars[settled..settled + 60] {
                let low = Bar { close: bar.low, ..*bar };
                assert_exact(&source, &whole.preview(low).unwrap(), &pushed.preview(low).unwrap());
                assert_exact(&source, &whole.push_confirmed(*bar).unwrap(), &pushed.push_confirmed(*bar).unwrap());
            }
        }
    }
}

#[test]
fn the_server_evaluation_gives_the_bits_that_pushing_each_bar_gives() {
    let synthetic = bars(1_700);
    let days = synthetic.korean_days();
    for source in sources() {
        let indicator = drawn(&source);
        let mut pushed = IndicatorRun::new(indicator.clone(), &[], std::iter::empty()).unwrap();
        for bar in chart_bars(&synthetic) {
            pushed.push_confirmed(bar).unwrap();
        }
        let plan = Plan::rooted(&indicator.graph, indicator.outputs());
        let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, synthetic.bars().with_days(&days).unwrap());
        assert_eq!(evaluation.run().unwrap(), plan.order().len(), "{source}");
        for (i, &id) in indicator.outputs().iter().enumerate() {
            let values = match evaluation.column(id) {
                Some(Column::Series(values)) => values.clone(),
                Some(Column::Number(value)) => vec![*value; synthetic.t.len()],
                other => panic!("숫자가 아닙니다: {other:?}"),
            };
            assert_exact(&format!("{i}번째 선\n{source}"), &values, pushed.line(i).unwrap());
        }
    }
}

#[test]
fn running_functions_give_the_pushed_bits_at_every_length_around_a_refresh() {
    const SWINGING: &str = "((close * 0 + 1e308) * (1 if close > open else -1))";
    let synthetic = bars(2_560);
    let bars = chart_bars(&synthetic);
    let mut expressions = vec!["atr(14)".to_string()];
    for x in ["close", HOLED, RARELY_HOLED, TIED, SWINGING, "(close * 0)"] {
        expressions.extend([format!("cum({x})"), format!("macd({x})"), format!("macd_signal({x})"), format!("macd_hist({x}, 20, 60, 9)")]);
        for n in [1, 20, 60, 100, 256, 300] {
            expressions.extend(["sma", "sum", "wma", "stdev", "ema", "rsi"].map(|name| format!("{name}({x}, {n})")));
        }
    }
    for source in plotted(&expressions) {
        let indicator = drawn(&source);
        let plan = Plan::rooted(&indicator.graph, indicator.outputs());
        let mut pushed = IndicatorRun::new(indicator.clone(), &[], std::iter::empty()).unwrap();
        for bar in &bars {
            pushed.push_confirmed(*bar).unwrap();
        }
        let pushed = lines(&pushed);
        for len in [1, 19, 20, 254, 255, 256, 257, 511, 512, 1_279, 1_280, 1_281, 2_303, 2_304, 2_500] {
            let mut whole = IndicatorRun::new(indicator.clone(), &[], bars[..len].iter().copied()).unwrap();
            whole.push_confirmed(bars[len]).unwrap();
            let expected: Vec<Vec<f64>> = pushed.iter().map(|line| line[..=len].to_vec()).collect();
            assert_same_lines(&format!("봉 {len}개\n{source}"), &lines(&whole), &expected);
        }
        let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, synthetic.bars());
        evaluation.run().unwrap();
        for (i, &id) in indicator.outputs().iter().enumerate() {
            let Some(Column::Series(values)) = evaluation.column(id) else { panic!("숫자 계열이다") };
            assert_exact(&format!("{i}번째 선\n{source}"), values, &pushed[i]);
        }
    }
}

#[test]
fn functions_computed_together_follow_a_changed_param_together() {
    let bars = bars(600);
    let source = |fast: usize| format!("n = param({fast}, 2, 20)\nplot(macd(close, n, 26, 9), \"a\")\nplot(macd_signal(close, n, 26, 9), \"b\")\nplot(di_plus(n), \"c\")\nplot(adx(n), \"d\")\n");
    let (moved, fresh) = (drawn(&source(12)), drawn(&source(5)));
    let plan = Plan::rooted(&moved.graph, moved.outputs());
    let mut evaluation = Evaluation::new(&moved.graph, &moved.params, &plan, bars.bars());
    evaluation.run().unwrap();
    evaluation.set_param(ParamId(0), 5.0).unwrap();
    assert_eq!(evaluation.run().unwrap(), 5);
    let mut expected = Evaluation::new(&fresh.graph, &fresh.params, &plan, bars.bars());
    expected.run().unwrap();
    for (a, b) in moved.outputs().into_iter().zip(fresh.outputs()) {
        let (Some(Column::Series(a)), Some(Column::Series(b))) = (evaluation.column(a), expected.column(b)) else { panic!("숫자 계열이다") };
        assert_exact("바꾼 설정", a, b);
    }
}

#[test]
fn a_price_column_is_read_and_taken_like_any_computed_column() {
    let bars = bars(30);
    let indicator = drawn("plot(close, \"a\")\n");
    let plan = Plan::rooted(&indicator.graph, indicator.outputs());
    let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, bars.bars());
    let close = indicator.outputs()[0];
    assert_eq!(evaluation.column(close), None);
    evaluation.run().unwrap();
    assert_eq!(evaluation.column(close), Some(&Column::Series(bars.close.clone())));
    assert_eq!(evaluation.take_column(close), Some(Column::Series(bars.close.clone())));
    assert_eq!(evaluation.column(close), None);
}

const MATERIALS: &str = "plot(program_net, \"a\")\nplot(foreign_net, \"b\")\nplot(time, \"c\")\nplot(value, \"d\")\nplot(cum_day(volume), \"e\")\n";

fn started(bars: impl ChartBars) -> Result<IndicatorRun, RunError> {
    IndicatorRun::with_frames(drawn(MATERIALS), &[], ChartBase::Day, Vec::new(), bars)
}

fn columns<'a>(t: &'a [f64], bars: &'a Synthetic, value: &'a [f64], materials: &'a [(SeriesField, &'a [f64])]) -> BarColumns<'a> {
    BarColumns { t, open: &bars.open, high: &bars.high, low: &bars.low, close: &bars.close, volume: &bars.volume, value, materials }
}

#[test]
fn bars_given_as_columns_run_like_bars_given_one_by_one() {
    let bars = bars(200);
    let t: Vec<f64> = bars.t.iter().map(|&t| t as f64 + 3_600.0).collect();
    let value: Vec<f64> = bars.value.iter().enumerate().map(|(i, &v)| if i % 3 == 0 { f64::NAN } else { v }).collect();
    let net: Vec<f64> = bars.close.iter().enumerate().map(|(i, &v)| if i % 5 == 0 { f64::NAN } else { -v }).collect();
    let materials = [(SeriesField::ProgramNet, bars.open.as_slice()), (SeriesField::ProgramNet, net.as_slice())];
    let given = columns(&t, &bars, &value, &materials);
    let (mut whole, mut single) = (started(given).unwrap(), started((0..200).map(|i| given.bar(i))).unwrap());
    assert_same_lines("열로 준 봉", &lines(&whole), &lines(&single));
    assert_eq!(whole.push_confirmed(given.bar(199)).unwrap_err(), single.push_confirmed(given.bar(199)).unwrap_err());
    let next = Bar { t: t[199] + 60.0, ..given.bar(199) };
    assert_exact("다음 봉", &whole.push_confirmed(next).unwrap(), &single.push_confirmed(next).unwrap());
}

#[test]
fn a_bar_without_a_traded_value_is_estimated_from_its_high_low_and_close() {
    let given = BarColumns {
        t: &[0.0, 60.0],
        open: &[100.0, 100.0],
        high: &[120.0, 120.0],
        low: &[90.0, 90.0],
        close: &[105.0, 105.0],
        volume: &[10.0, 10.0],
        value: &[f64::NAN, 777.0],
        materials: &[],
    };
    assert_eq!(given.traded_values().collect::<Vec<_>>(), [1_050.0, 777.0]);
}

#[test]
fn bad_columns_are_refused_at_the_bar_that_a_single_bar_would_be() {
    let bars = bars(20);
    let t: Vec<f64> = bars.t.iter().map(|&t| t as f64).collect();
    let spoiled = |at: usize, with: f64, column: &[f64]| {
        let mut column = column.to_vec();
        column[at] = with;
        column
    };
    let refused = |given: BarColumns| {
        let error = started(given).unwrap_err();
        assert_eq!(error, started((0..20).map(|i| given.bar(i))).unwrap_err());
        error
    };
    assert_eq!(refused(columns(&spoiled(7, t[6], &t), &bars, &bars.value, &[])), RunError::NotAscending { index: 7 });
    assert_eq!(refused(columns(&spoiled(0, f64::NAN, &t), &bars, &bars.value, &[])), RunError::NotFinite { index: 0, field: "t" });
    assert_eq!(refused(columns(&t, &bars, &spoiled(4, f64::INFINITY, &bars.value), &[])), RunError::NotFinite { index: 4, field: "value" });
    let holed = Synthetic { high: spoiled(9, f64::NAN, &bars.high), ..bars.clone() };
    assert_eq!(refused(columns(&t, &holed, &bars.value, &[])), RunError::NotFinite { index: 9, field: "high" });
    let short = started(columns(&t, &bars, &bars.value[..19], &[])).unwrap_err();
    assert_eq!(short, RunError::Exec(ExecError::LengthMismatch { field: "value", len: 19, expected: 20 }));
}
