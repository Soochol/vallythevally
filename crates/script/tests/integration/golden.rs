use script::Indicator;
use script::builtins::SeriesField;
use script::calendar::ChartBase;
use script::exec::{Column, Evaluation, MarketColumns};
use script::plan::Plan;
use script::program::{Period, Program};
use script::stream::{Bar, ChartFrame, IndicatorRun, IndicatorTrace, Materials};
use script::summary;

use crate::support::bars::Synthetic;

const CORPUS: &str = include_str!("../fixtures/golden_corpus.txt");
const GOLDEN: &str = include_str!("../fixtures/golden_main.txt");
const COUNT: usize = 420;
const FIRST_DAY: i64 = 1_700_000_000;
const GROUPS: [(Period, usize); 5] = [(Period::Day, 1), (Period::Week, 5), (Period::Month, 21), (Period::Quarter, 63), (Period::Year, 200)];

fn digest_text(text: &str) -> String {
    format!("{:016x}", text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)))
}

fn digest(values: &[f64]) -> String {
    digest_text(&values.iter().map(|v| if v.is_nan() { "n;".to_string() } else { format!("{v:.9e};") }).collect::<String>())
}

fn digest_of(column: Option<&Column>) -> String {
    let flag = |v: bool| f64::from(u8::from(v));
    match column {
        None => "none".to_string(),
        Some(Column::Number(v)) => digest(&[*v]),
        Some(Column::Bool(v)) => digest(&[flag(*v)]),
        Some(Column::Series(values)) => digest(values),
        Some(Column::Condition(values)) => digest(&values.iter().map(|&v| flag(v)).collect::<Vec<_>>()),
    }
}

fn bars() -> Synthetic {
    let mut bars = Synthetic::new(COUNT, 7);
    for (i, t) in bars.t.iter_mut().enumerate() {
        *t = FIRST_DAY + i as i64 * 86_400;
    }
    bars
}

fn coarse(bars: &Synthetic, size: usize) -> Synthetic {
    let mut out = Synthetic { t: Vec::new(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
    for start in (0..bars.close.len()).step_by(size) {
        let end = (start + size).min(bars.close.len());
        out.t.push(bars.t[start]);
        out.open.push(bars.open[start]);
        out.high.push(bars.high[start..end].iter().copied().fold(f64::MIN, f64::max));
        out.low.push(bars.low[start..end].iter().copied().fold(f64::MAX, f64::min));
        out.close.push(bars.close[end - 1]);
        out.volume.push(bars.volume[start..end].iter().sum());
        out.value.push(bars.value[start..end].iter().sum());
    }
    out
}

fn flow(bars: &Synthetic, i: usize, field: SeriesField) -> f64 {
    let sign = if (i / 3 + field as usize).is_multiple_of(2) { 1.0 } else { -1.0 };
    sign * bars.close[i] * (field as usize + 1) as f64 + i as f64
}

fn chart_bars(bars: &Synthetic) -> Vec<Bar> {
    (0..bars.close.len())
        .map(|i| {
            let materials = SeriesField::ALL.into_iter().filter(|field| field.is_chart_material()).fold(Materials::default(), |held, field| held.with(field, flow(bars, i, field)));
            Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: bars.value[i], materials }
        })
        .collect()
}

fn indicator_report(indicator: Indicator) -> Vec<String> {
    let base = bars();
    let frames = || GROUPS.iter().map(|&(period, size)| ChartFrame::Period { period, bars: chart_bars(&coarse(&base, size)) }).collect::<Vec<_>>();
    let mut parts = vec![format!("layout={}", digest_text(&format!("{:?}", indicator.layout()))), format!("params={}", digest_text(&format!("{:?}", indicator.params))), format!("summary={}", digest_text(&summary::summarize_indicator(&indicator).into_iter().map(|line| format!("{}:{};", line.line, line.text)).collect::<String>()))];
    let outputs = indicator.outputs().len();
    match IndicatorRun::with_frames(indicator.clone(), &[], ChartBase::Day, frames(), chart_bars(&base)) {
        Ok(run) => parts.extend((0..outputs).map(|i| format!("out{i}={}", digest(run.line(i).unwrap())))),
        Err(error) => parts.push(format!("run={}", digest_text(&error.to_string()))),
    }
    match IndicatorTrace::with_frames(indicator, &[], ChartBase::Day, frames(), chart_bars(&base)) {
        Ok(trace) => parts.extend(trace.steps().iter().enumerate().map(|(i, step)| format!("{}@{}={}", step.name.as_deref().unwrap_or("-"), step.line, digest(trace.column(i).unwrap())))),
        Err(error) => parts.push(format!("trace={}", digest_text(&error.to_string()))),
    }
    parts
}

fn strategy_report(program: Program) -> Vec<String> {
    let base = bars();
    let days = base.korean_days();
    let market: Vec<Vec<f64>> = [SeriesField::Kospi, SeriesField::Kosdaq, SeriesField::MarketCap, SeriesField::ProgramNet, SeriesField::WhaleNet, SeriesField::ViCount].into_iter().map(|field| (0..COUNT).map(|i| flow(&base, i, field)).collect()).collect();
    let higher: Vec<(Period, Synthetic, Vec<Option<u32>>)> = GROUPS[1..].iter().map(|&(period, size)| (period, coarse(&base, size), (0..COUNT).map(|i| (i / size).checked_sub(1).map(|at| at as u32)).collect())).collect();
    let columns = base.bars().with_days(&days).unwrap().with_market(MarketColumns { kospi: &market[0], kosdaq: &market[1], market_cap: &market[2], program_net: &market[3], whale_net: &market[4], vi_count: &market[5] }).unwrap();
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, columns);
    for (period, bars, visible) in &higher {
        evaluation.add_frame(*period, bars.bars(), visible).unwrap();
    }
    let mut parts = vec![format!("summary={}", digest_text(&summary::summarize(&program).into_iter().map(|line| format!("{}:{};", line.line, line.text)).collect::<String>()))];
    if let Err(error) = evaluation.run_before_cross() {
        parts.push(format!("run={}", digest_text(&error.to_string())));
    }
    for (at, action) in program.actions.iter().enumerate() {
        parts.extend(action.action.exprs().into_iter().enumerate().map(|(i, id)| format!("action{at}.{i}={}", digest_of(evaluation.column(id)))));
    }
    parts
}

fn report(mode: &str, source: &str) -> String {
    let parts = match mode {
        "indicator" => script::compile_indicator(source).map(indicator_report),
        _ => script::compile(source).map(strategy_report),
    };
    parts.unwrap_or_else(|errors| vec![format!("refused={}", digest_text(&errors.into_iter().map(|d| d.message).collect::<String>()))]).join(" ")
}

fn corpus() -> Vec<(&'static str, &'static str, &'static str)> {
    CORPUS
        .split("@@@ ")
        .filter(|section| !section.is_empty())
        .map(|section| {
            let (head, source) = section.split_once('\n').unwrap();
            let (mode, name) = head.split_once(' ').unwrap();
            (mode, name, source)
        })
        .collect()
}

#[test]
fn sample_indicators_and_strategies_compute_what_they_did_before_screening() {
    let corpus = corpus();
    let expected: Vec<&str> = GOLDEN.lines().collect();
    assert_eq!(corpus.len(), expected.len());
    for ((mode, name, source), expected) in corpus.into_iter().zip(expected) {
        assert_eq!(format!("{mode} {name} {}", report(mode, source)), expected, "{source}");
    }
}
