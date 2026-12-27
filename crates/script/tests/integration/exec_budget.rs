use crate::support;

use std::time::Instant;

use script::exec::Evaluation;
use script::graph::ParamId;
use script::plan::Plan;
use script::stream::IndicatorRun;
use support::bars::{Synthetic, chart_bar, drawn};

use crate::bars_loop::SUPERTREND;

#[test]
#[ignore]
fn ten_years_of_daily_bars_for_the_whole_market() {
    let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/strategy-python.md")).unwrap();
    let start = spec.find("```python\n").unwrap() + "```python\n".len();
    let end = start + spec[start..].find("```").unwrap();
    let program = support::compiled(&spec[start..end]);
    let plan = Plan::new(&program);
    let stocks = 2_500usize;
    let universe: Vec<Synthetic> = (0..16).map(|i| Synthetic::new(2_500, 1_000 + i)).collect();
    let started = Instant::now();
    let mut nodes = 0;
    for i in 0..stocks {
        let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, universe[i % universe.len()].bars());
        nodes += evaluation.run().unwrap();
        std::hint::black_box(&evaluation);
    }
    let full = started.elapsed();
    let mut evaluations: Vec<Evaluation> = universe.iter().map(|bars| Evaluation::new(&program.graph, &program.params, &plan, bars.bars())).collect();
    for evaluation in &mut evaluations {
        evaluation.run().unwrap();
    }
    let started = Instant::now();
    let mut recomputed = 0;
    for i in 0..stocks {
        let evaluation = &mut evaluations[i % 16];
        evaluation.set_param(ParamId(1), if (i / 16) % 2 == 0 { 3.0 } else { 2.0 }).unwrap();
        recomputed += evaluation.run().unwrap();
    }
    let partial = started.elapsed();
    println!("식 {}개, 종목 {stocks}개 × 봉 2,500개: 전체 계산 {full:?}(종목당 {:?}, 마디 {nodes}), `mult`만 바꾼 재계산 {partial:?}(마디 {recomputed})", plan.order().len(), full / stocks as u32);
}

fn median(mut run: impl FnMut()) -> std::time::Duration {
    let mut taken: Vec<_> = (0..201)
        .map(|_| {
            let started = Instant::now();
            run();
            started.elapsed()
        })
        .collect();
    taken.sort();
    taken[taken.len() / 2]
}

#[test]
#[ignore]
fn supertrend_written_in_code_against_the_builtin() {
    let bars = Synthetic::new(5_000, 42);
    let chart: Vec<_> = (0..5_000).map(|i| chart_bar(&bars, i)).collect();
    let builtin = "plot(supertrend(), \"a\")\n";
    let code = format!("{SUPERTREND}plot(추세선, \"a\")\n");
    let [(server_builtin, browser_builtin), (server_code, browser_code)] = [builtin, code.as_str()].map(|source| {
        let indicator = drawn(source);
        let plan = Plan::rooted(&indicator.graph, indicator.outputs());
        let mut kept_like_the_backtest = Vec::new();
        let server = median(|| {
            let mut evaluation = Evaluation::new(&indicator.graph, &indicator.params, &plan, bars.bars());
            evaluation.run().unwrap();
            kept_like_the_backtest.push(evaluation.take_column(indicator.outputs()[0]));
        });
        let browser = median(|| {
            std::hint::black_box(IndicatorRun::new(indicator.clone(), &[], chart.iter().copied()).unwrap());
        });
        (server, browser)
    });
    let times = |code: std::time::Duration, builtin: std::time::Duration| code.as_secs_f64() / builtin.as_secs_f64();
    println!("봉 5,000개 서버: 내장 {server_builtin:?}, 코드 {server_code:?}, {:.2}배", times(server_code, server_builtin));
    println!("봉 5,000개 브라우저: 내장 {browser_builtin:?}, 코드 {browser_code:?}, {:.2}배", times(browser_code, browser_builtin));
}
