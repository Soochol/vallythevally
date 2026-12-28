use crate::support;

use script::Category;
use script::exec::{Bars, Column, ExecError, Evaluation, MarketColumns};
use script::plan::Plan;
use script::program::{Action, Period};
use support::bars::{Synthetic, assert_exact, plotted};
use support::has;

const MONDAY: i64 = 20_717;
const HOLIDAYS: [i64; 7] = [MONDAY + 3, MONDAY + 4, MONDAY + 14, MONDAY + 18, MONDAY + 95, MONDAY + 101, MONDAY + 102];

fn civil(day: i64) -> (i64, i64, i64) {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let of_era = z - era * 146_097;
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * of_year + 2) / 153;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, of_year - (153 * shifted + 2) / 5 + 1)
}

fn trading_days(count: usize) -> Vec<i64> {
    (MONDAY..).filter(|day| (day + 3).rem_euclid(7) < 5 && !HOLIDAYS.contains(day)).take(count).collect()
}

fn group_key(period: Period, day: i64) -> i64 {
    match period {
        Period::Week => (day + 3).div_euclid(7),
        _ => {
            let (year, month, _) = civil(day);
            year * 12 + month
        }
    }
}

#[derive(Clone)]
struct Market {
    daily: Synthetic,
    collected: [Vec<f64>; 3],
    levels: [Vec<f64>; 3],
    days: Vec<i64>,
}

impl Market {
    fn new(len: usize, seed: u64) -> Market {
        let daily = Synthetic::new(len, seed);
        let collected = [0usize, 1, 2].map(|k| (0..len).map(|t| if (t + k) % 7 == 0 || (30..36).contains(&t) { f64::NAN } else { ((t * 13 + k * 5) % 11) as f64 - 5.0 }).collect());
        let levels = [0usize, 1, 2].map(|k| (0..len).map(|t| if (t + 2 * k) % 9 == 0 || (30..36).contains(&t) { f64::NAN } else { 2_500.0 + (k * 100) as f64 + ((t * 37) % 41) as f64 }).collect());
        Market { daily, collected, levels, days: trading_days(len) }
    }

    fn len(&self) -> usize {
        self.days.len()
    }

    fn bars(&self) -> Bars<'_> {
        let [kospi, kosdaq, market_cap] = &self.levels;
        let [program_net, whale_net, vi_count] = &self.collected;
        self.daily.bars().with_market(MarketColumns { kospi, kosdaq, market_cap, program_net, whale_net, vi_count }).unwrap()
    }

    fn grouped(&self, period: Period, through: usize) -> (Market, Vec<Option<u32>>) {
        let mut out = Market { daily: Synthetic::new(0, 1), collected: Default::default(), levels: Default::default(), days: Vec::new() };
        let mut visible = Vec::new();
        let mut first = 0;
        while first < through {
            let key = group_key(period, self.days[first]);
            let end = (first..through).find(|&t| group_key(period, self.days[t]) != key).unwrap_or(through);
            let group = first..end;
            visible.extend(group.clone().map(|_| (out.days.len() as u32).checked_sub(1)));
            let d = &self.daily;
            out.daily.t.push(out.days.len() as i64);
            out.daily.open.push(d.open[first]);
            out.daily.high.push(d.high[group.clone()].iter().copied().fold(f64::MIN, f64::max));
            out.daily.low.push(d.low[group.clone()].iter().copied().fold(f64::MAX, f64::min));
            out.daily.close.push(d.close[end - 1]);
            out.daily.volume.push(d.volume[group.clone()].iter().sum());
            out.daily.value.push(d.value[group.clone()].iter().sum());
            for (to, from) in out.collected.iter_mut().zip(&self.collected) {
                to.push(from[group.clone()].iter().copied().filter(|v| !v.is_nan()).reduce(|a, b| a + b).unwrap_or(f64::NAN));
            }
            for (to, from) in out.levels.iter_mut().zip(&self.levels) {
                to.push(from[group.clone()].iter().rev().copied().find(|v| !v.is_nan()).unwrap_or(f64::NAN));
            }
            out.days.push(self.days[end - 1]);
            first = end;
        }
        (out, visible)
    }
}

fn numbers(column: &Column) -> Vec<f64> {
    match column {
        Column::Series(values) => values.clone(),
        other => panic!("{other:?}"),
    }
}

fn through_tf(source: &str, market: &Market) -> Vec<f64> {
    let (program, id) = plotted(source);
    let plan = Plan::new(&program);
    let (week, weeks_seen) = market.grouped(Period::Week, market.len());
    let (month, months_seen) = market.grouped(Period::Month, market.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, market.bars());
    evaluation.add_frame(Period::Week, week.bars(), &weeks_seen).unwrap();
    evaluation.add_frame(Period::Month, month.bars(), &months_seen).unwrap();
    evaluation.run().unwrap();
    numbers(evaluation.column(id).unwrap())
}

fn current(period: &str, prelude: &str, expr: &str, market: &Market) -> Vec<f64> {
    through_tf(&format!("{prelude}plot(tf(\"{period}\", {expr}, current=True), \"p\")\nbuy(when=close > 0)\n"), market)
}

fn recomputed_each_day(period: Period, prelude: &str, expr: &str, market: &Market) -> Vec<f64> {
    let (program, id) = plotted(&format!("{prelude}plot({expr}, \"p\")\nbuy(when=close > 0)\n"));
    let plan = Plan::new(&program);
    (0..market.len())
        .map(|t| {
            let (bars, _) = market.grouped(period, t + 1);
            let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
            evaluation.run().unwrap();
            *numbers(evaluation.column(id).unwrap()).last().unwrap()
        })
        .collect()
}

const LOOPED: &str = "def stepped(n):\n    total = 0\n    peak = na\n    for bar in bars:\n        if close > open:\n            total += 1\n        else:\n            total = 0\n        peak = high if not defined(peak) else max(peak * 0.97, high)\n    return total * n + peak\n";

const EXPRESSIONS: [&str; 32] = [
    "close", "open", "high", "low", "volume", "value", "hlc3",
    "sma(close, 3)", "ema(close, 4)", "wma(close, 3)", "rsi(close, 5)", "macd(close, 3, 6, 4)", "macd_signal(close, 3, 6, 4)", "stoch_k(5, 3, 3)", "stoch_d(5, 3, 3)",
    "highest(high, 4)", "lowest(low, 4)", "stdev(close, 4)", "bb_upper(close, 4, 2)", "atr(3)", "obv()", "cum(volume)", "close[1]",
    "bars_since(close > sma(close, 3))", "count(close > open, 4)", "ichimoku_base(4)", "ichimoku_span_a(2, 4)",
    "1 if cross_up(close, sma(close, 3)) else 0", "close if close > open else sma(close, 2)", "shift(highest(close, 3), 2)", "sum(volume, 3) / 3", "1 if defined(sma(close, 6)) else 0",
];

#[test]
fn current_bars_equal_recomputing_from_the_bars_known_that_day() {
    let market = Market::new(160, 31);
    for (code, period) in [("1W", Period::Week), ("1M", Period::Month)] {
        for expr in EXPRESSIONS {
            assert_exact(&format!("{code} {expr}"), &current(code, "", expr, &market), &recomputed_each_day(period, "", expr, &market));
        }
        assert_exact(&format!("{code} for bar in bars"), &current(code, LOOPED, "stepped(2)", &market), &recomputed_each_day(period, LOOPED, "stepped(2)", &market));
    }
}

#[test]
fn current_market_series_take_the_last_level_and_the_sum_of_the_collected_days() {
    let market = Market::new(120, 5);
    for (code, period) in [("1W", Period::Week), ("1M", Period::Month)] {
        for expr in ["kospi", "kosdaq", "market_cap", "program_net", "whale_net", "vi_count", "sma(program_net, 2)", "kospi - sma(kospi, 3)"] {
            assert_exact(&format!("{code} {expr}"), &current(code, "", expr, &market), &recomputed_each_day(period, "", expr, &market));
        }
    }
    let program = support::compiled("buy(when=tf(\"1W\", kospi, current=True) > 0)\n");
    let plan = Plan::new(&program);
    let (week, seen) = market.grouped(Period::Week, market.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, market.daily.bars());
    evaluation.add_frame(Period::Week, week.bars(), &seen).unwrap();
    assert_eq!(evaluation.run().unwrap_err(), ExecError::NoMarketData("kospi"));
}

#[test]
fn the_last_trading_day_has_the_finished_bar_and_the_next_day_starts_a_new_one() {
    let market = Market::new(60, 9);
    for (code, period) in [("1W", Period::Week), ("1M", Period::Month)] {
        let now = current(code, "", "sma(close, 2) + volume", &market);
        let before = current(code, "", "(sma(close, 2) + volume)[1]", &market);
        let finished = through_tf(&format!("plot(tf(\"{code}\", sma(close, 2) + volume), \"p\")\nbuy(when=close > 0)\n"), &market);
        let mut boundaries = 0;
        for t in 0..market.len() - 1 {
            if group_key(period, market.days[t]) == group_key(period, market.days[t + 1]) {
                continue;
            }
            boundaries += 1;
            assert_eq!(now[t].to_bits(), finished[t + 1].to_bits(), "{code} {t}: 마지막 거래일의 값은 완성된 봉의 값");
            assert_eq!(before[t + 1].to_bits(), now[t].to_bits(), "{code} {t}: 다음 거래일부터 끝난 봉은 확정된 값으로 한 봉 전");
        }
        assert!(boundaries >= 2, "{code}");
    }
    let close = current("1W", "", "close", &market);
    let previous = current("1W", "", "close[1]", &market);
    let volume = current("1W", "", "volume", &market);
    let monthly = current("1M", "", "volume", &market);
    println!("날짜       요일 일봉종가   일봉거래량 주봉종가   주봉거래량 1주전종가 월봉거래량");
    for t in 0..14 {
        let (year, month, day) = civil(market.days[t]);
        let weekday = ["월", "화", "수", "목", "금"][(market.days[t] + 3).rem_euclid(7) as usize];
        println!("{year}-{month:02}-{day:02} {weekday}  {:>9.0} {:>10.0} {:>9.0} {:>10.0} {:>9.0} {:>10.0}", market.daily.close[t], market.daily.volume[t], close[t], volume[t], previous[t], monthly[t]);
    }
    assert_eq!(market.days[2] + 5, market.days[3], "첫 주는 휴일이 끼어 수요일에 끝난다");
    assert!(close[..3].iter().zip(&market.daily.close).all(|(a, b)| a == b));
    assert!(previous[..3].iter().all(|v| v.is_nan()));
    assert!(previous[3..6].iter().all(|v| *v == market.daily.close[2]));
    assert_eq!(volume[2], market.daily.volume[..3].iter().sum::<f64>());
    assert_eq!(volume[3], market.daily.volume[3]);
    let october = market.days.iter().position(|&day| civil(day).1 == 10).unwrap();
    assert_eq!(group_key(Period::Week, market.days[october]), group_key(Period::Week, market.days[october - 1]), "달이 주 중간에 바뀐다");
    assert_eq!(monthly[october], market.daily.volume[october]);
    assert_eq!(volume[october], volume[october - 1] + market.daily.volume[october]);
}

#[test]
fn later_bars_never_change_an_earlier_current_value() {
    let market = Market::new(120, 17);
    let expr = "ema(close, 3) - sma(close, 5) + rsi(close, 4) + highest(high, 3) + bars_since(close > open)";
    for code in ["1W", "1M"] {
        let whole = current(code, "", expr, &market);
        for keep in [1, 2, 3, 4, 9, 33, 77, 119] {
            let mut cut = market.clone();
            cut.days.truncate(keep);
            cut.daily = market.grouped(Period::Week, 0).0.daily;
            cut.daily.t = market.daily.t[..keep].to_vec();
            cut.daily.open = market.daily.open[..keep].to_vec();
            cut.daily.high = market.daily.high[..keep].to_vec();
            cut.daily.low = market.daily.low[..keep].to_vec();
            cut.daily.close = market.daily.close[..keep].to_vec();
            cut.daily.volume = market.daily.volume[..keep].to_vec();
            cut.daily.value = market.daily.value[..keep].to_vec();
            cut.collected = [0, 1, 2].map(|k| market.collected[k][..keep].to_vec());
            cut.levels = [0, 1, 2].map(|k| market.levels[k][..keep].to_vec());
            assert_exact(&format!("{code} {keep}봉에서 자름"), &current(code, "", expr, &cut), &whole[..keep]);
            let mut changed = market.clone();
            changed.daily = market.daily.with_new_future(keep, keep as u64 + 3);
            assert_exact(&format!("{code} {keep}봉 뒤를 바꿈"), &current(code, "", expr, &changed)[..keep], &whole[..keep]);
        }
    }
}

#[test]
fn a_parameter_change_recomputes_only_the_current_reads_that_depend_on_it() {
    let market = Market::new(90, 23);
    let source = "n = param(3, 2, 6)\nfixed = tf(\"1W\", sma(close, 4), current=True)\nmoving = tf(\"1W\", sma(close, n), current=True)\nplot(fixed + moving, \"p\")\nbuy(when=close > 0)\n";
    let (program, id) = plotted(source);
    let plan = Plan::new(&program);
    let (week, seen) = market.grouped(Period::Week, market.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, market.bars());
    evaluation.add_frame(Period::Week, week.bars(), &seen).unwrap();
    let first = evaluation.run().unwrap();
    evaluation.set_param(script::graph::ParamId(0), 5.0).unwrap();
    let again = evaluation.run().unwrap();
    assert!(again < first, "{again} {first}");
    let single = through_tf(&source.replace("param(3, 2, 6)", "param(5, 2, 6)"), &market);
    assert_exact("스윕 칸", &numbers(evaluation.column(id).unwrap()), &single);
}

#[test]
fn a_current_condition_is_a_condition_and_shares_no_node_with_the_finished_one() {
    let market = Market::new(60, 3);
    let program = support::compiled("a = tf(\"1W\", close > open, current=True)\nb = tf(\"1W\", close > open)\nbuy(when=a and not b)\n");
    let plan = Plan::new(&program);
    let (week, seen) = market.grouped(Period::Week, market.len());
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, market.bars());
    assert_eq!(evaluation.run().unwrap_err(), ExecError::MissingFrame(Period::Week));
    evaluation.add_frame(Period::Week, week.bars(), &seen).unwrap();
    evaluation.run().unwrap();
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    let Some(Column::Condition(picked)) = evaluation.column(*when) else { panic!() };
    for t in 0..market.len() {
        let monday = (0..=t).find(|&i| group_key(Period::Week, market.days[i]) == group_key(Period::Week, market.days[t])).unwrap();
        let now = market.daily.close[t] > market.daily.open[monday];
        let last = seen[t].is_some_and(|w| week.daily.close[w as usize] > week.daily.open[w as usize]);
        assert_eq!(picked[t], now && !last, "{t}");
    }
    assert_eq!(program.graph.periods(), [Period::Week]);
    let described = |source: &str| {
        let (program, id) = plotted(source);
        program.graph.describe(id)
    };
    let finished = described("plot(tf(\"1W\", sma(close, 3)), \"p\")\nbuy(when=close > 0)\n");
    let forming = described("plot(tf(\"1W\", sma(close, 3), current=True), \"p\")\nbuy(when=close > 0)\n");
    assert_eq!(forming, "tf(\"1W\", sma(close@1W,current, 3), current=True)");
    assert_eq!(finished, "tf(\"1W\", sma(close@1W, 3))");
    assert_eq!(described("plot(tf(\"1W\", sma(close, 3), current=False), \"p\")\nbuy(when=close > 0)\n"), finished);
}

#[test]
fn current_is_refused_where_it_cannot_be_computed() {
    for period in ["1D", "1Q", "1Y"] {
        for current in ["True", "False"] {
            has(&format!("buy(when=tf(\"{period}\", close, current={current}) > 0)\n"), Category::Invalid, "`current`는 `tf`의 봉 주기가 \"1W\"·\"1M\"일 때만 씁니다");
        }
    }
    for period in ["1W", "1M"] {
        support::compiled(&format!("buy(when=tf(\"{period}\", close, current=False) > 0)\n"));
    }
    support::compiled("strategy(\"주\", period=\"1W\")\nbuy(when=tf(\"1M\", close) > 0)\n");
    for current in ["True", "False"] {
        has(&format!("strategy(\"주\", period=\"1W\")\nbuy(when=tf(\"1M\", close, current={current}) > 0)\n"), Category::Invalid, "`current`는 일봉 전략에서만 씁니다. 전략 봉 주기가 \"1W\"입니다.");
    }
    for value in ["1", "close > open", "\"True\"", "not False"] {
        has(&format!("buy(when=tf(\"1W\", close, current={value}) > 0)\n"), Category::Invalid, "`current`에는 `True`나 `False`를 그대로 씁니다.");
    }
    has("x = True\nbuy(when=tf(\"1W\", close, current=x) > 0)\n", Category::Invalid, "`True`나 `False`를 그대로");
    has("buy(when=tf(\"1W\", close, True) > 0)\n", Category::Invalid, "`current=True`처럼 이름을 적어 씁니다.");
    has("buy(when=tf(\"1W\", close, current=True, current=True) > 0)\n", Category::Invalid, "`current` 인수를 두 번 줬습니다.");
    has("buy(when=tf(\"1W\", current=True) > 0)\n", Category::Invalid, "`tf(\"1W\", 식)`처럼");
    has("buy(when=tf(\"1W\", rank_pct(close), current=True) > 0)\n", Category::Invalid, "`tf` 안에서는");
    has("buy(when=tf(\"1W\", tf(\"1M\", close), current=True) > 0)\n", Category::Invalid, "`tf` 안에 `tf`를 다시 쓸 수 없습니다");
    has("fast = sma(close, 5)\nbuy(when=tf(\"1W\", fast, current=True) > 0)\n", Category::Invalid, "바깥에서 만든 계열 변수는 쓸 수 없으니");
    for current in ["True", "False"] {
        let source = format!("plot(tf(\"1W\", close, current={current}), \"p\")\n");
        let refused = script::compile_indicator(&source).unwrap_err();
        assert!(refused.iter().any(|d| d.message.contains("백테스트에서만 씁니다")), "{current}: {refused:?}");
    }
    assert!(support::compiled("buy(when=tf(\"1W\", 3, current=True) > close)\n").graph.periods().is_empty());
}

#[test]
fn values_that_are_not_numbers_are_an_error_instead_of_a_panic() {
    let program = support::compiled("buy(when=tf(\"1W\", close, current=True) > 0)\n");
    let plan = Plan::new(&program);
    let market = Market::new(20, 3);
    let (week, seen) = market.grouped(Period::Week, market.len());
    let failing = |daily: &Market, weekly: &Market, seen: &[Option<u32>]| {
        let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, daily.bars());
        evaluation.add_frame(Period::Week, weekly.bars(), seen).unwrap();
        evaluation.run().unwrap_err()
    };
    let mut broken = market.clone();
    broken.daily.high[1] = f64::NAN;
    assert_eq!(failing(&broken, &week, &seen), ExecError::BadBar { index: 0, field: "high" });
    let mut broken = week.clone();
    broken.daily.close[1] = f64::INFINITY;
    assert_eq!(failing(&market, &broken, &seen), ExecError::BadBar { index: 1, field: "close" });
    let mut backwards = seen.clone();
    backwards[12] = None;
    assert!(matches!(failing(&market, &week, &backwards), ExecError::UnorderedVisible { .. }));
}
