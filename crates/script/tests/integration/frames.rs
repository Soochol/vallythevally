use script::builtins::SeriesField;
use script::calendar::ChartBase;
use script::exec::{Column, Evaluation};
use script::plan::Plan;
use script::program::Period;
use script::stream::{Bar, ChartFrame, IndicatorRun, Materials};

use crate::support::bars::{Synthetic, assert_exact, chart_bar, drawn, flat_bar, plotted};

const DAY: i64 = 86_400;
const FIRST_MONDAY: i64 = 20_458;
const HOLIDAYS: [i64; 9] = [4, 11, 18, 21, 22, 23, 24, 25, 45];

fn midnight(day: i64) -> f64 {
    (day * DAY - 9 * 3600) as f64
}

fn weekday_of(day: i64) -> i64 {
    (day + 3).rem_euclid(7)
}

fn trading_days(count: usize) -> Vec<i64> {
    (0..).filter(|offset| weekday_of(FIRST_MONDAY + offset) < 5 && !HOLIDAYS.contains(offset)).map(|offset| FIRST_MONDAY + offset).take(count).collect()
}

fn daily(count: usize) -> (Vec<i64>, Synthetic) {
    let days = trading_days(count);
    let mut bars = Synthetic::new(count, 0x1d);
    for (t, day) in bars.t.iter_mut().zip(&days) {
        *t = midnight(*day) as i64;
    }
    (days, bars)
}

fn weeks_of(days: &[i64], bars: &Synthetic) -> (Vec<i64>, Synthetic) {
    let mut week = Synthetic { t: Vec::new(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
    let mut last_days = Vec::new();
    let monday = |day: i64| day - weekday_of(day);
    let mut start = 0;
    while start < days.len() {
        let end = (start..days.len()).find(|&i| monday(days[i]) != monday(days[start])).unwrap_or(days.len());
        week.t.push(bars.t[start]);
        week.open.push(bars.open[start]);
        week.high.push(bars.high[start..end].iter().copied().fold(f64::MIN, f64::max));
        week.low.push(bars.low[start..end].iter().copied().fold(f64::MAX, f64::min));
        week.close.push(bars.close[end - 1]);
        week.volume.push(bars.volume[start..end].iter().sum());
        week.value.push(bars.value[start..end].iter().sum());
        last_days.push(days[end - 1]);
        start = end;
    }
    (last_days, week)
}

fn server_visible(days: &[i64], week_last_days: &[i64]) -> Vec<Option<u32>> {
    days.iter().map(|day| week_last_days.iter().take_while(|last| *last < day).count().checked_sub(1).map(|at| at as u32)).collect()
}

fn frame(period: Period, bars: &Synthetic) -> ChartFrame {
    ChartFrame::Period { period, bars: (0..bars.close.len()).map(|i| chart_bar(bars, i)).collect() }
}

fn line(source: &str, base: ChartBase, frames: Vec<ChartFrame>, bars: impl IntoIterator<Item = Bar>) -> Vec<f64> {
    IndicatorRun::with_frames(drawn(source), &[], base, frames, bars).unwrap().line(0).unwrap().to_vec()
}

fn over_days(expr: &str, days: &Synthetic, week: &Synthetic) -> Vec<f64> {
    line(&format!("plot({expr}, \"p\")\n"), ChartBase::Day, vec![frame(Period::Week, week)], (0..days.close.len()).map(|i| chart_bar(days, i)))
}

fn backtested(expr: &str, days: &[i64], bars: &Synthetic) -> Vec<f64> {
    let (last_days, week) = weeks_of(days, bars);
    let visible = server_visible(days, &last_days);
    let (program, id) = plotted(&format!("plot({expr}, \"p\")\nbuy(when=close > 0)\n"));
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
    evaluation.add_frame(Period::Week, week.bars(), &visible).unwrap();
    evaluation.run().unwrap();
    match evaluation.column(id) {
        Some(Column::Series(values)) => values.clone(),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_weekly_value_over_daily_bars_matches_the_backtest_bar_for_bar_across_holidays() {
    let (days, bars) = daily(160);
    let (_, week) = weeks_of(&days, &bars);
    for expr in ["tf(\"1W\", sma(close, 5))", "tf(\"1W\", close)", "tf(\"1W\", atr(3))", "tf(\"1W\", highest(high, 4) - low)", "tf(\"1W\", sum(volume, 2))", "tf(\"1W\", poc(4))", "close - tf(\"1W\", ema(close, 3))"] {
        let expected = backtested(expr, &days, &bars);
        assert!(expected.iter().filter(|v| v.is_finite()).count() > 100, "{expr}");
        assert_exact(expr, &over_days(expr, &bars, &week), &expected);
    }
}

#[test]
fn a_higher_bar_in_progress_and_bars_that_come_later_do_not_change_earlier_values() {
    let (days, bars) = daily(120);
    let expr = "tf(\"1W\", sma(close, 3) - close)";
    let (_, week) = weeks_of(&days, &bars);
    let whole = over_days(expr, &bars, &week);
    for keep in [31, 32, 33, 34, 35, 77, 119] {
        let held = Synthetic { t: bars.t[..keep].to_vec(), open: bars.open[..keep].to_vec(), high: bars.high[..keep].to_vec(), low: bars.low[..keep].to_vec(), close: bars.close[..keep].to_vec(), volume: bars.volume[..keep].to_vec(), value: bars.value[..keep].to_vec() };
        let (_, forming) = weeks_of(&days[..keep], &held);
        assert_exact("잘린 봉", &over_days(expr, &held, &forming), &whole[..keep]);
        assert_exact("긴 봉이 다 있어도", &over_days(expr, &held, &week), &whole[..keep]);
    }
}

#[test]
fn bars_arriving_one_at_a_time_read_the_same_finished_higher_bars() {
    let (days, bars) = daily(90);
    let (_, week) = weeks_of(&days, &bars);
    let source = "plot(tf(\"1W\", sma(close, 3)), \"주\")\nplot(close, \"c\", color=tf(\"1W\", close > open))\n";
    let feed = || (0..90).map(|i| chart_bar(&bars, i));
    let whole = IndicatorRun::with_frames(drawn(source), &[], ChartBase::Day, vec![frame(Period::Week, &week)], feed()).unwrap();
    let mut live = IndicatorRun::with_frames(drawn(source), &[], ChartBase::Day, vec![frame(Period::Week, &week)], feed().take(30)).unwrap();
    for bar in feed().skip(30) {
        let shown = live.preview(bar).unwrap();
        assert_exact("preview", &live.push_confirmed(bar).unwrap(), &shown);
    }
    for i in 0..3 {
        assert_exact("line", live.line(i).unwrap(), whole.line(i).unwrap());
    }
}

#[test]
fn minute_bars_see_the_daily_average_of_the_days_already_over() {
    let (days, bars) = daily(30);
    let minutes: Vec<Bar> = days[18..].iter().flat_map(|&day| [9 * 3600, 9 * 3600 + 60, 15 * 3600].map(|second| flat_bar(midnight(day) + f64::from(second), 100.0, 1.0))).collect();
    let got = line("plot(tf(\"1D\", sma(close, 20)), \"p\")\n", ChartBase::Minute(1), vec![frame(Period::Day, &bars)], minutes.iter().copied());
    let expected: Vec<f64> = (18..30).flat_map(|d| [if d < 20 { f64::NAN } else { bars.close[d - 20..d].iter().sum::<f64>() / 20.0 }; 3]).collect();
    for (a, b) in got.iter().zip(&expected) {
        assert!((a.is_nan() && b.is_nan()) || (a - b).abs() < 1e-9, "{a} != {b}");
    }
    assert_eq!(got.len(), expected.len());
}

#[test]
fn weekly_and_monthly_bases_see_a_month_once_its_days_are_over() {
    let month = |day: i64| flat_bar(midnight(day), 100.0 + day as f64, 1.0);
    let (december_first, january_first, february_first) = (20_423, 20_454, 20_485);
    let frames = || vec![ChartFrame::Period { period: Period::Month, bars: vec![month(december_first), month(january_first)] }];
    let source = "plot(tf(\"1M\", close), \"p\")\n";
    let weeks = [FIRST_MONDAY - 7, FIRST_MONDAY, FIRST_MONDAY + 21, FIRST_MONDAY + 28].map(month);
    let expected = |values: &[i64]| values.iter().map(|&d| if d == 0 { f64::NAN } else { 100.0 + d as f64 }).collect::<Vec<_>>();
    assert_exact("주봉", &line(source, ChartBase::Week, frames(), weeks), &expected(&[december_first, december_first, december_first, january_first]));
    let months = [december_first, january_first, february_first].map(month);
    assert_exact("월봉 위 월봉", &line(source, ChartBase::Month, frames(), months), &expected(&[0, 0, 0]));
}

#[test]
fn a_frame_no_longer_than_the_chart_or_not_yet_fetched_is_empty_rather_than_an_error() {
    let (days, bars) = daily(20);
    let (_, week) = weeks_of(&days, &bars);
    let feed = || (0..20).map(|i| chart_bar(&bars, i));
    let empty = |values: Vec<f64>| values.iter().all(|v| v.is_nan());
    assert!(empty(line("plot(tf(\"1D\", close), \"p\")\n", ChartBase::Day, vec![frame(Period::Day, &bars)], feed())));
    assert!(empty(line("plot(tf(\"1W\", close), \"p\")\n", ChartBase::Week, vec![frame(Period::Week, &week)], feed())));
    assert!(empty(line("plot(tf(\"1W\", close), \"p\")\n", ChartBase::Day, Vec::new(), feed())));
    let held = line("plot(close, \"c\", color=tf(\"1W\", close > 0))\nplot(tf(\"1W\", close > 0), \"p\")\n", ChartBase::Day, Vec::new(), feed());
    assert_eq!(held.len(), 20);
}

#[test]
fn the_layout_names_the_longer_periods_the_lines_read() {
    let layout = drawn("named = tf(\"1Y\", close)\nplot(tf(\"1M\", close), \"월\")\nmark(close > tf(\"1D\", close), \"위\")\n").layout();
    assert_eq!(layout.frames, [Period::Day, Period::Month, Period::Year]);
    assert_eq!(layout.series, [SeriesField::Close]);
}

#[test]
fn inside_tf_only_the_price_and_volume_columns_are_read() {
    for name in ["kospi", "whale_net", "program_net", "time", "session"] {
        let errors = script::compile_indicator(&format!("plot(tf(\"1W\", sma({name}, 3)), \"p\")\n")).unwrap_err();
        assert!(errors.len() == 1 && errors[0].message.contains(&format!("`{name}`")) && errors[0].message.contains("`tf` 밖에서"), "{name}: {}", errors[0].message);
    }
    for source in ["x = atr(3)\nplot(tf(\"1W\", close - x), \"p\")\n", "x = obv()\nplot(tf(\"1W\", sma(close, 3) + x), \"p\")\n", "x = sma(close, 3)\nplot(tf(\"1W\", x), \"p\")\n", "x = atr(3)\nplot(tf(\"1W\", x), \"p\")\n", "x = body() * 2\nplot(tf(\"1W\", x), \"p\")\n"] {
        let errors = script::compile_indicator(source).unwrap_err();
        assert!(errors.len() == 1 && errors[0].message.contains("`tf` 안의 식은"), "{source}: {}", errors[0].message);
    }
    assert!(script::compile("buy(when=tf(\"1D\", close) > 0)\n").unwrap_err()[0].message.contains("보다 길어야"));
}

#[test]
fn materials_outside_tf_can_be_compared_with_a_value_inside_it() {
    let (days, bars) = daily(30);
    let (_, week) = weeks_of(&days, &bars);
    let chart = (0..30).map(|i| Bar { materials: Materials::default().with(SeriesField::Kospi, 1.0), ..chart_bar(&bars, i) });
    let got = line("plot(tf(\"1W\", close) * kospi, \"p\")\n", ChartBase::Day, vec![frame(Period::Week, &week)], chart);
    assert_exact("곱", &got, &over_days("tf(\"1W\", close)", &bars, &week));
}
