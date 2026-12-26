use script::calendar::ChartBase;
use script::indicator::{MarkAt, PaintKind, Place};
use script::program::Period;
use script::stream::{Bar, ChartFrame, IndicatorRun, IndicatorTrace, Materials, RunError};
use script::summary::summarize_indicator;
use script::Category;

use crate::support::bars::{Rng, assert_exact, drawn, flat_bar};
use crate::support::render;

const CHART_MINUTES: [u32; 9] = [1, 3, 5, 10, 15, 30, 60, 120, 240];
const LONG_MINUTES: [u32; 6] = [3, 5, 10, 15, 30, 60];
const KOREAN_OFFSET: i64 = 9 * 3600;
const DAY: i64 = 86_400;
const FIRST_DAY: i64 = 20_458;

fn midnight(day: i64) -> i64 {
    day * DAY - KOREAN_OFFSET
}

fn clock(day: i64, hour: i64, minute: i64) -> f64 {
    (midnight(day) + hour * 3600 + minute * 60) as f64
}

fn minute_bar(t: f64, price: &mut f64, rng: &mut Rng) -> Bar {
    let open = *price * (1.0 + (rng.unit() - 0.5) * 0.004);
    let close = (open * (1.0 + (rng.unit() - 0.5) * 0.008)).max(100.0);
    let high = open.max(close) * (1.0 + rng.unit() * 0.003);
    let low = open.min(close) * (1.0 - rng.unit() * 0.003);
    let volume = if rng.unit() < 0.05 { 0.0 } else { (rng.unit() * 10_000.0).floor() };
    *price = close;
    Bar { t, open, high, low, close, volume, value: f64::NAN, materials: Materials::default() }
}

fn session(days: i64, from: i64, to: i64, missing: f64, seed: u64) -> Vec<Bar> {
    let mut rng = Rng(seed | 1);
    let mut price = 10_000.0;
    let mut bars = Vec::new();
    for day in FIRST_DAY..FIRST_DAY + days {
        for minute in from..to {
            let bar = minute_bar((midnight(day) + minute * 60) as f64, &mut price, &mut rng);
            if rng.unit() >= missing {
                bars.push(bar);
            }
        }
    }
    bars
}

fn extended_hours(days: i64, seed: u64) -> Vec<Bar> {
    session(days, 8 * 60, 20 * 60, 0.03, seed)
}

fn grouped(minutes: &[Bar], size: u32) -> Vec<Bar> {
    let span = i64::from(size) * 60;
    let start_of = |t: f64| {
        let since = t as i64 + KOREAN_OFFSET;
        (since.div_euclid(DAY) * DAY + since.rem_euclid(DAY) / span * span - KOREAN_OFFSET) as f64
    };
    let mut out: Vec<Bar> = Vec::new();
    for bar in minutes {
        let start = start_of(bar.t);
        match out.last_mut() {
            Some(held) if held.t == start => {
                held.high = held.high.max(bar.high);
                held.low = held.low.min(bar.low);
                held.close = bar.close;
                held.volume += bar.volume;
            }
            _ => out.push(Bar { t: start, ..*bar }),
        }
    }
    out
}

const INNER: [&str; 4] = ["sma(close, 3)", "ema(close, 4)", "cum_day(volume)", "atr(3)"];
const INNER_CONDITION: &str = "close > sma(close, 3) and volume > 0";

fn read_source(minutes: u32) -> String {
    let lines: String = INNER.iter().enumerate().map(|(i, expr)| format!("plot(tf(\"{minutes}m\", {expr}), \"p{i}\")\n")).collect();
    format!("{lines}mark(tf(\"{minutes}m\", {INNER_CONDITION}), \"m\")\n")
}

fn own_source() -> String {
    let lines: String = INNER.iter().enumerate().map(|(i, expr)| format!("plot({expr}, \"p{i}\")\n")).collect();
    format!("{lines}mark({INNER_CONDITION}, \"m\")\n")
}

fn long_frame(minutes: u32, bars: Vec<Bar>) -> ChartFrame {
    let period = Period::MINUTES.into_iter().find(|period| period.minutes() == Some(minutes)).unwrap();
    ChartFrame::Period { period, bars }
}

fn columns(run: &IndicatorRun) -> Vec<Vec<f64>> {
    (0..run.indicator().outputs().len()).map(|i| run.line(i).unwrap().to_vec()).collect()
}

fn ran(source: &str, base: ChartBase, frames: Vec<ChartFrame>, bars: &[Bar]) -> Vec<Vec<f64>> {
    columns(&IndicatorRun::with_frames(drawn(source), &[], base, frames, bars.iter().copied()).unwrap())
}

fn readable(chart: u32, long: u32) -> bool {
    long > chart && long.is_multiple_of(chart)
}

fn assert_reads_finished_long_bars(chart: u32, long: u32, minutes: &[Bar]) {
    let chart_bars = grouped(minutes, chart);
    let long_bars = grouped(minutes, long);
    let got = ran(&read_source(long), ChartBase::Minute(chart), vec![long_frame(long, long_bars.clone())], &chart_bars);
    let alone = ran(&own_source(), ChartBase::Minute(long), Vec::new(), &long_bars);
    assert_eq!(got.len(), alone.len());
    for (column, (got, alone)) in got.iter().zip(&alone).enumerate() {
        let missing = if column == INNER.len() { 0.0 } else { f64::NAN };
        let expected: Vec<f64> = chart_bars.iter().map(|bar| long_bars.iter().zip(alone).rfind(|(held, _)| held.t + f64::from(long * 60) <= bar.t).map_or(missing, |(_, &v)| v)).collect();
        assert!(expected.iter().filter(|v| v.is_finite() && **v != 0.0).count() > 5, "{chart}분 × {long}분 {column}번 열에 견줄 값이 없습니다");
        assert_exact(&format!("{chart}분 차트의 {long}분봉 {column}번 열"), got, &expected);
    }
}

#[test]
fn every_readable_pair_equals_the_long_chart_computed_alone_and_every_other_pair_says_why() {
    let minutes = extended_hours(4, 0x51);
    let (mut read, mut refused) = (0, 0);
    for chart in CHART_MINUTES {
        for long in LONG_MINUTES {
            if readable(chart, long) {
                assert_reads_finished_long_bars(chart, long, &minutes);
                println!("읽음: 차트 {chart}분 × 긴 봉 {long}분");
                read += 1;
                continue;
            }
            let error = IndicatorRun::with_frames(drawn(&read_source(long)), &[], ChartBase::Minute(chart), Vec::new(), std::iter::empty()).unwrap_err();
            let reason = if long <= chart { "길지 않아" } else { "나누어떨어지지 않아" };
            let message = error.to_string();
            assert!(message.contains(&format!("{long}분봉은 {chart}분봉 차트")) && message.contains(reason), "{chart} × {long}: {message}");
            println!("거절: 차트 {chart}분 × 긴 봉 {long}분: {message}");
            refused += 1;
        }
    }
    assert_eq!((read, refused), (18, 36));
}

#[test]
fn a_day_or_longer_chart_refuses_minute_bars() {
    for (base, name) in [(ChartBase::Day, "일봉"), (ChartBase::Week, "주봉"), (ChartBase::Month, "월봉"), (ChartBase::Quarter, "분기봉"), (ChartBase::Year, "년봉")] {
        for long in LONG_MINUTES {
            let error = IndicatorRun::with_frames(drawn(&read_source(long)), &[], base, Vec::new(), std::iter::empty()).unwrap_err();
            assert!(matches!(error, RunError::UnreadableMinutes { minutes, .. } if minutes == long), "{error:?}");
            assert!(error.to_string().contains(&format!("{long}분봉은 {name} 차트에서 읽을 수 없습니다")), "{error}");
            assert!(IndicatorTrace::with_frames(drawn(&read_source(long)), &[], base, Vec::new(), std::iter::empty()).is_err());
        }
    }
    assert!(IndicatorRun::new(drawn("plot(tf(\"5m\", close), \"p\")\n"), &[], std::iter::empty()).is_err());
}

#[test]
fn a_long_bar_shows_from_the_chart_bar_that_starts_when_it_ends_and_not_before() {
    let at = |hour, minute, price| flat_bar(clock(FIRST_DAY, hour, minute), price, 1.0);
    let long = vec![at(7, 45, 1.0), at(8, 0, 2.0), at(15, 15, 3.0), at(15, 30, 4.0)];
    let chart = [at(7, 55, 0.0), at(8, 0, 0.0), at(8, 14, 0.0), at(8, 15, 0.0), at(9, 0, 0.0), at(15, 29, 0.0), at(15, 30, 0.0), at(15, 44, 0.0), at(19, 59, 0.0)];
    let got = ran("plot(tf(\"15m\", close), \"p\")\n", ChartBase::Minute(1), vec![long_frame(15, long)], &chart);
    assert_exact("경계", &got[0], &[f64::NAN, 1.0, 1.0, 2.0, 2.0, 2.0, 3.0, 3.0, 4.0]);
}

#[test]
fn premarket_regular_and_after_hours_boundaries_read_the_same_as_the_long_chart() {
    let days = [(8 * 60 - 1, 8 * 60 + 70), (9 * 60 - 40, 9 * 60 + 70), (15 * 60, 16 * 60 + 40), (19 * 60, 20 * 60)];
    let mut minutes = Vec::new();
    for (i, (from, to)) in days.into_iter().enumerate() {
        let mut part = session(1, from, to, 0.0, 0x900 + i as u64);
        part.iter_mut().for_each(|bar| bar.t += (i as i64 * DAY) as f64);
        minutes.extend(part);
    }
    for (chart, long) in [(1, 3), (1, 60), (3, 15), (5, 30), (30, 60)] {
        assert_reads_finished_long_bars(chart, long, &minutes);
    }
}

#[test]
fn the_first_bars_of_a_day_still_read_the_last_long_bar_of_the_day_before() {
    let minutes = extended_hours(3, 0x77);
    let long_bars = grouped(&minutes, 30);
    let got = ran("plot(tf(\"30m\", close), \"p\")\n", ChartBase::Minute(1), vec![long_frame(30, long_bars.clone())], &minutes);
    let first_of_second_day = minutes.iter().position(|bar| bar.t >= clock(FIRST_DAY + 1, 0, 0)).unwrap();
    let last_of_first_day = long_bars.iter().rfind(|bar| bar.t < clock(FIRST_DAY + 1, 0, 0)).unwrap();
    assert_eq!(got[0][first_of_second_day].to_bits(), last_of_first_day.close.to_bits());
}

#[test]
fn missing_bars_on_either_chart_do_not_shift_which_long_bar_is_read() {
    let sparse = session(4, 8 * 60, 20 * 60, 0.6, 0xabc);
    for (chart, long) in [(1, 5), (1, 15), (3, 30), (5, 10), (10, 60)] {
        assert_reads_finished_long_bars(chart, long, &sparse);
    }
}

fn assert_pushed_one_at_a_time_equals_at_once(source: &str, base: ChartBase, frames: Vec<ChartFrame>, bars: &[Bar]) {
    let whole = IndicatorRun::with_frames(drawn(source), &[], base, frames.clone(), bars.iter().copied()).unwrap();
    let start = bars.len() / 3;
    let mut live = IndicatorRun::with_frames(drawn(source), &[], base, frames, bars[..start].iter().copied()).unwrap();
    for &bar in &bars[start..] {
        let shown = live.preview(bar).unwrap();
        assert_exact("preview", &live.push_confirmed(bar).unwrap(), &shown);
    }
    for (i, (a, b)) in columns(&live).iter().zip(&columns(&whole)).enumerate() {
        assert_exact(&format!("{i}번 열"), a, b);
    }
}

#[test]
fn chart_bars_pushed_one_at_a_time_read_the_same_long_bars_as_a_whole_run() {
    let minutes = extended_hours(3, 0x1234);
    let source = format!("{}plot(tf(\"15m\", ema(close, 5)), \"q\")\nplot(tf(\"1D\", close), \"d\")\n", read_source(5));
    let frames = vec![long_frame(5, grouped(&minutes, 5)), long_frame(15, grouped(&minutes, 15)), ChartFrame::Period { period: Period::Day, bars: grouped(&minutes, 1_440) }];
    assert_pushed_one_at_a_time_equals_at_once(&source, ChartBase::Minute(1), frames, &minutes);
}

#[test]
fn long_bars_that_come_later_do_not_change_earlier_values() {
    let minutes = extended_hours(3, 0x99);
    let chart_bars = grouped(&minutes, 3);
    let whole = ran(&read_source(15), ChartBase::Minute(3), vec![long_frame(15, grouped(&minutes, 15))], &chart_bars);
    for keep in [40, 200, 333] {
        let held = ran(&read_source(15), ChartBase::Minute(3), vec![long_frame(15, grouped(&minutes, 15))], &chart_bars[..keep]);
        for (a, b) in held.iter().zip(&whole) {
            assert_exact("자른 차트", a, &b[..keep]);
        }
    }
}

const PEER: &str = "000660";

fn symbol_frame(code: &str, bars: &[Bar], forming: bool) -> ChartFrame {
    let indicator = drawn(&format!("plot(symbol(\"{code}\", close), \"p\")\n"));
    ChartFrame::Symbol { ticker: indicator.symbols()[0], bars: bars.to_vec(), forming }
}

fn peer_source() -> String {
    let inner = ["close", "sma(close, 5)", "cum_day(volume)", "atr(3)", "ema(hlc3, 4)", "close - close[1]"];
    let lines: String = inner.iter().enumerate().map(|(i, expr)| format!("plot(symbol(\"{PEER}\", {expr}), \"p{i}\")\n")).collect();
    format!("{lines}mark(symbol(\"{PEER}\", close > sma(close, 3)), \"m\")\n")
}

fn peer_alone_source() -> String {
    let inner = ["close", "sma(close, 5)", "cum_day(volume)", "atr(3)", "ema(hlc3, 4)", "close - close[1]"];
    let lines: String = inner.iter().enumerate().map(|(i, expr)| format!("plot({expr}, \"p{i}\")\n")).collect();
    format!("{lines}mark(close > sma(close, 3), \"m\")\n")
}

fn assert_placed_on_the_same_time(chart: &[Bar], peer: &[Bar]) {
    let got = ran(&peer_source(), ChartBase::Minute(1), vec![symbol_frame(PEER, peer, false)], chart);
    let alone = ran(&peer_alone_source(), ChartBase::Minute(1), Vec::new(), peer);
    assert_eq!(got.len(), alone.len());
    let condition = got.len() - 1;
    for (column, (got, alone)) in got.iter().zip(&alone).enumerate() {
        let missing = if column == condition { 0.0 } else { f64::NAN };
        let expected: Vec<f64> = chart.iter().map(|bar| peer.iter().position(|held| held.t == bar.t).map_or(missing, |at| alone[at])).collect();
        assert_exact(&format!("{column}번 열"), got, &expected);
    }
}

#[test]
fn another_stock_is_computed_on_its_own_bars_and_placed_on_the_same_time() {
    let chart = extended_hours(2, 0x11);
    assert_placed_on_the_same_time(&chart, &extended_hours(2, 0x22));
}

#[test]
fn a_halted_stock_is_empty_while_it_does_not_trade() {
    let chart = extended_hours(3, 0x11);
    let mut peer = extended_hours(3, 0x22);
    peer.retain(|bar| bar.t < clock(FIRST_DAY, 10, 0) || bar.t >= clock(FIRST_DAY + 2, 13, 0));
    assert_placed_on_the_same_time(&chart, &peer);
    let got = ran(&format!("plot(symbol(\"{PEER}\", close), \"p\")\n"), ChartBase::Minute(1), vec![symbol_frame(PEER, &peer, false)], &chart);
    assert!(chart.iter().zip(&got[0]).all(|(bar, v)| v.is_finite() == peer.iter().any(|held| held.t == bar.t)));
}

#[test]
fn a_stock_listed_later_is_empty_before_its_first_bar() {
    let chart = extended_hours(3, 0x11);
    let mut peer = extended_hours(3, 0x22);
    peer.retain(|bar| bar.t >= clock(FIRST_DAY + 1, 9, 30));
    assert_placed_on_the_same_time(&chart, &peer);
}

#[test]
fn a_stock_that_trades_at_other_hours_is_read_only_where_the_times_meet() {
    let chart = session(2, 9 * 60, 15 * 60 + 30, 0.02, 0x11);
    assert_placed_on_the_same_time(&chart, &extended_hours(2, 0x22));
    assert_placed_on_the_same_time(&extended_hours(2, 0x22), &chart);
}

#[test]
fn peer_bars_added_later_and_peer_bars_from_the_future_do_not_change_earlier_values() {
    let chart = extended_hours(2, 0x11);
    let peer = extended_hours(2, 0x22);
    let keep = 500;
    let whole = ran(&peer_source(), ChartBase::Minute(1), vec![symbol_frame(PEER, &peer, false)], &chart);
    let cut = chart[keep - 1].t;
    let known: Vec<Bar> = peer.iter().copied().filter(|bar| bar.t <= cut).collect();
    for frames in [symbol_frame(PEER, &known, false), symbol_frame(PEER, &peer, false)] {
        let held = ran(&peer_source(), ChartBase::Minute(1), vec![frames], &chart[..keep]);
        for (a, b) in held.iter().zip(&whole) {
            assert_exact("앞 값", a, &b[..keep]);
        }
    }
}

#[test]
fn chart_bars_pushed_one_at_a_time_read_the_same_peer_bars_as_a_whole_run() {
    let chart = extended_hours(2, 0x11);
    let peer = extended_hours(2, 0x22);
    assert_pushed_one_at_a_time_equals_at_once(&peer_source(), ChartBase::Minute(1), vec![symbol_frame(PEER, &peer, false)], &chart);
}

#[test]
fn a_stock_without_bars_given_is_empty_rather_than_an_error() {
    let chart = extended_hours(1, 0x11);
    let got = ran(&peer_source(), ChartBase::Minute(1), Vec::new(), &chart);
    assert!(got[..6].iter().all(|column| column.iter().all(|v| v.is_nan())));
    assert!(got[6].iter().all(|v| *v == 0.0));
}

#[test]
fn another_stock_over_daily_bars_and_a_difference_from_this_stock_work_on_their_own_panel() {
    let chart: Vec<Bar> = (0..30).map(|i| flat_bar(clock(FIRST_DAY + i, 0, 0), 100.0 + i as f64, 1.0)).collect();
    let peer: Vec<Bar> = (0..30).map(|i| flat_bar(clock(FIRST_DAY + i, 0, 0), 200.0 + 2.0 * i as f64, 1.0)).collect();
    let source = format!("plot(close - symbol(\"{PEER}\", close), \"차\")\n");
    let got = ran(&source, ChartBase::Day, vec![symbol_frame(PEER, &peer, false)], &chart);
    assert_exact("차", &got[0], &(0..30).map(|i| -100.0 - i as f64).collect::<Vec<_>>());
    assert_eq!(drawn(&format!("plot(symbol(\"{PEER}\", close), \"p\")\n")).layout().place, Place::Own);
}

fn refused(source: &str) -> String {
    match script::compile_indicator(source) {
        Ok(_) => panic!("오류가 나야 하는데 통과했습니다:\n{source}"),
        Err(errors) => render(&errors),
    }
}

#[test]
fn three_different_stocks_are_allowed_and_the_fourth_is_refused() {
    let three = "plot(symbol(\"000660\", close), \"a\")\nplot(symbol(\"005930\", close), \"b\")\nplot(symbol(\"0001A0\", close), \"c\")\nplot(symbol(\"005930\", open), \"d\")\nx = symbol(\"000660\", sma(close, 3))\n";
    assert_eq!(drawn(three).symbols().iter().map(|ticker| ticker.as_str().to_string()).collect::<Vec<_>>(), ["000660", "005930", "0001A0"]);
    let errors = script::compile_indicator(&format!("{three}plot(symbol(\"035720\", close), \"e\")\n")).unwrap_err();
    assert_eq!(errors.len(), 1, "{}", render(&errors));
    assert_eq!(errors[0].category, Category::Limit);
    assert!(errors[0].message.contains("4 / 3"), "{}", errors[0].message);
}

#[test]
fn a_stock_code_must_be_six_digits_or_capital_letters_in_a_string() {
    for code in ["삼성전자", "5930", "00593000", "00593a", "005 30", ""] {
        let message = refused(&format!("plot(symbol(\"{code}\", close), \"p\")\n"));
        assert!(message.contains("6자"), "{code}: {message}");
    }
    assert!(refused("plot(symbol(5930, close), \"p\")\n").contains("문자열"));
    assert!(refused("plot(symbol(\"005930\"), \"p\")\n").contains("종목 코드와 식"));
    assert!(refused("plot(symbol(\"005930\", close, 3), \"p\")\n").contains("인수 2개"));
    assert!(refused("plot(symbol(\"005930\", y=close), \"p\")\n").contains("`code`, `x`"));
}

#[test]
fn another_stock_and_longer_bars_cannot_be_put_inside_each_other() {
    for (source, needle) in [
        ("plot(tf(\"1W\", symbol(\"005930\", close)), \"p\")\n", "`tf` 안에는 `symbol`"),
        ("plot(symbol(\"005930\", tf(\"15m\", close)), \"p\")\n", "`symbol` 안에는 `tf`"),
        ("plot(symbol(\"005930\", symbol(\"000660\", close)), \"p\")\n", "`symbol` 안에 `symbol`"),
        ("plot(tf(\"5m\", tf(\"15m\", close)), \"p\")\n", "`tf` 안에 `tf`"),
        ("x = tf(\"15m\", close)\nplot(symbol(\"005930\", x), \"p\")\n", "`symbol` 안의 식은"),
        ("x = symbol(\"005930\", close)\nplot(tf(\"15m\", x), \"p\")\n", "`tf` 안의 식은"),
        ("x = close\nplot(symbol(\"005930\", x), \"p\")\n", "`symbol` 안의 식은"),
        ("x = close\nplot(symbol(\"005930\", close - x), \"p\")\n", "`symbol` 안의 식은"),
        ("def f():\n    return symbol(\"005930\", close)\nplot(tf(\"15m\", f()), \"p\")\n", "`tf` 안에는 `symbol`"),
    ] {
        let message = refused(source);
        assert!(message.contains(needle), "{source}: {message}");
    }
}

#[test]
fn inside_another_stock_only_price_and_volume_are_read() {
    for name in ["kospi", "whale_net", "program_net", "time", "session"] {
        let message = refused(&format!("plot(symbol(\"005930\", sma({name}, 3)), \"p\")\n"));
        assert!(message.contains(&format!("`{name}`")) && message.contains("`symbol` 밖에서"), "{name}: {message}");
    }
    drawn("plot(symbol(\"005930\", value + volume + hl2 + open + high + low), \"p\")\n");
    drawn("def spread(n):\n    return symbol(\"005930\", high - low) - symbol(\"000660\", atr(n))\nplot(spread(3), \"p\")\n");
}

#[test]
fn an_unknown_minute_period_is_refused_with_the_list() {
    for code in ["1m", "2m", "240m", "4m"] {
        let message = refused(&format!("plot(tf(\"{code}\", close), \"p\")\n"));
        assert!(message.contains("\"3m\"") && message.contains("\"60m\"") && message.contains(&format!("\"{code}\"")), "{code}: {message}");
    }
}

#[test]
fn the_layout_names_minute_bars_after_longer_ones_and_the_reading_says_whose_values() {
    let source = "plot(tf(\"15m\", sma(close, 3)), \"a\")\nplot(tf(\"3m\", close), \"b\")\nplot(tf(\"1W\", close), \"c\")\nplot(symbol(\"005930\", close), \"d\")\nnamed = symbol(\"000660\", volume)\n";
    let indicator = drawn(source);
    assert_eq!(indicator.layout().frames, [Period::Week, Period::Minute3, Period::Minute15]);
    assert_eq!(indicator.symbols().len(), 2);
    let read: Vec<String> = summarize_indicator(&indicator).into_iter().map(|line| line.text).collect();
    assert_eq!(read[0], "차트에 그리기: (지난 15분봉 기준 15분봉 종가의 3봉 평균)");
    assert_eq!(read[3], "차트에 그리기: (005930의 종가)");
    assert_eq!(read[4], "named: (000660의 거래량)");
}

const LIVE: &str = "plot(symbol(\"000660\", sma(close, 5)), \"a\")\nplot(symbol(\"000660\", ema(close, 4) + rsi(close, 3)), \"b\")\nplot(symbol(\"000660\", stoch_k(5, 3, 3)), \"c\")\nplot(symbol(\"000660\", supertrend(3, 2)), \"d\")\nplot(symbol(\"000660\", psar()), \"e\")\nplot(symbol(\"000660\", cum_day(volume)), \"f\")\nplot(symbol(\"000660\", highest(high, 4) - lowest(low, 4)), \"g\")\nplot(symbol(\"000660\", bars_since(close > open) + zscore(close, 5)), \"h\")\nplot(sma(close, 3) - symbol(\"000660\", close), \"i\")\nplot(ema(symbol(\"000660\", close), 3), \"j\")\n";

fn wiggled(bar: Bar, rng: &mut Rng) -> Bar {
    let mut price = bar.close;
    minute_bar(bar.t, &mut price, rng)
}

fn last_row(columns: &[Vec<f64>]) -> Vec<f64> {
    columns.iter().map(|column| *column.last().unwrap()).collect()
}

#[test]
fn advancing_the_other_stock_equals_building_again_whether_bars_are_forming_confirmed_or_skipped() {
    let peer_ticker = drawn(LIVE).symbols()[0];
    for seed in [3, 17, 4_099, 65_537, 1_000_003] {
        let mut rng = Rng(seed);
        let chart = session(2, 9 * 60, 9 * 60 + 70, 0.05, seed + 1);
        let peer = session(2, 9 * 60, 9 * 60 + 70, 0.2, seed + 2);
        let base = ChartBase::Minute(1);
        let start = chart.len() / 2;
        let settled: Vec<Bar> = peer.iter().copied().filter(|bar| bar.t < chart[start].t).collect();
        let mut confirmed_peer = settled.clone();
        let mut forming: Option<Bar> = None;
        let mut live = IndicatorRun::with_frames(drawn(LIVE), &[], base, vec![symbol_frame(PEER, &confirmed_peer, false)], chart[..start].iter().copied()).unwrap();
        let (mut replaced, mut left_forming) = (0, 0);
        for (at, &bar) in chart.iter().enumerate().skip(start) {
            if let Some(&held) = peer.iter().find(|held| held.t == bar.t) {
                for _ in 0..rng.next() % 4 {
                    let draft = wiggled(held, &mut rng);
                    live.advance_symbol(peer_ticker, draft, false).unwrap();
                    if let Some(earlier) = forming.replace(draft)
                        && earlier.t < draft.t
                    {
                        confirmed_peer.push(earlier);
                    }
                    replaced += 1;
                }
                if !rng.next().is_multiple_of(3) || forming.is_none_or(|draft| draft.t != held.t) {
                    live.advance_symbol(peer_ticker, held, true).unwrap();
                    if let Some(earlier) = forming.take()
                        && earlier.t < held.t
                    {
                        confirmed_peer.push(earlier);
                    }
                    confirmed_peer.push(held);
                } else {
                    left_forming += 1;
                }
            }
            let mut frame = confirmed_peer.clone();
            frame.extend(forming);
            let mut rebuilt = IndicatorRun::with_frames(drawn(LIVE), &[], base, vec![symbol_frame(PEER, &frame, forming.is_some())], chart[..at].iter().copied()).unwrap();
            let shown = live.preview(bar).unwrap();
            assert_exact(&format!("씨앗 {seed} {at}번째 preview"), &shown, &rebuilt.preview(bar).unwrap());
            let pushed = live.push_confirmed(bar).unwrap();
            assert_exact(&format!("씨앗 {seed} {at}번째 확정"), &pushed, &rebuilt.push_confirmed(bar).unwrap());
            assert_exact("확정은 preview와 같다", &pushed, &shown);
            assert_exact("마지막 줄", &pushed, &last_row(&columns(&live)));
        }
        assert!(replaced > 20 && left_forming > 3, "씨앗 {seed}: {replaced} {left_forming}");
    }
}

#[test]
fn a_forming_peer_bar_given_up_front_equals_one_advanced_later() {
    let chart = session(1, 9 * 60, 9 * 60 + 30, 0.0, 5);
    let peer = session(1, 9 * 60, 9 * 60 + 30, 0.0, 6);
    let ticker = drawn(LIVE).symbols()[0];
    let (last, earlier) = peer.split_last().unwrap();
    let mut given = IndicatorRun::with_frames(drawn(LIVE), &[], ChartBase::Minute(1), vec![symbol_frame(PEER, &peer, true)], chart[..29].iter().copied()).unwrap();
    let mut advanced = IndicatorRun::with_frames(drawn(LIVE), &[], ChartBase::Minute(1), vec![symbol_frame(PEER, earlier, false)], chart[..29].iter().copied()).unwrap();
    advanced.advance_symbol(ticker, *last, false).unwrap();
    assert_exact("진행 중", &given.preview(chart[29]).unwrap(), &advanced.preview(chart[29]).unwrap());
    let mut rng = Rng(9);
    let changed = wiggled(*last, &mut rng);
    given.advance_symbol(ticker, changed, true).unwrap();
    advanced.advance_symbol(ticker, changed, true).unwrap();
    assert_exact("확정", &given.preview(chart[29]).unwrap(), &advanced.preview(chart[29]).unwrap());
}

#[test]
fn an_older_peer_bar_is_refused_and_leaves_the_run_as_it_was() {
    let chart = session(1, 9 * 60, 9 * 60 + 30, 0.0, 5);
    let peer = session(1, 9 * 60, 9 * 60 + 30, 0.0, 6);
    let ticker = drawn(LIVE).symbols()[0];
    let mut live = IndicatorRun::with_frames(drawn(LIVE), &[], ChartBase::Minute(1), vec![symbol_frame(PEER, &peer[..20], false)], chart[..29].iter().copied()).unwrap();
    assert!(matches!(live.advance_symbol(ticker, peer[19], true), Err(RunError::NotAscending { index: 20 })));
    assert!(matches!(live.advance_symbol(ticker, peer[10], false), Err(RunError::NotAscending { .. })));
    live.advance_symbol(ticker, peer[29], false).unwrap();
    let shown = live.preview(chart[29]).unwrap();
    assert!(live.advance_symbol(ticker, peer[19], true).is_err());
    assert!(matches!(live.advance_symbol(ticker, Bar { close: f64::NAN, ..peer[29] }, false), Err(RunError::NotFinite { field: "close", .. })));
    assert!(live.advance_symbol(ticker, Bar { t: f64::NAN, ..peer[29] }, true).is_err());
    assert_exact("그대로", &live.preview(chart[29]).unwrap(), &shown);
    live.advance_symbol(ticker, peer[25], true).unwrap();
    let mut replaced = peer[..20].to_vec();
    replaced.push(peer[25]);
    let mut rebuilt = IndicatorRun::with_frames(drawn(LIVE), &[], ChartBase::Minute(1), vec![symbol_frame(PEER, &replaced, false)], chart[..29].iter().copied()).unwrap();
    assert_exact("진행 중인 줄보다 이른 확정 봉이 그 줄을 대신한다", &live.preview(chart[29]).unwrap(), &rebuilt.preview(chart[29]).unwrap());
}

#[test]
fn advancing_a_stock_the_code_does_not_read_changes_nothing() {
    let chart = session(1, 9 * 60, 9 * 60 + 10, 0.0, 5);
    let other = drawn("plot(symbol(\"005930\", close), \"p\")\n").symbols()[0];
    let mut run = IndicatorRun::with_frames(drawn(LIVE), &[], ChartBase::Minute(1), Vec::new(), chart.iter().copied()).unwrap();
    let before = columns(&run);
    run.advance_symbol(other, chart[0], true).unwrap();
    assert_eq!(format!("{:?}", columns(&run)), format!("{before:?}"));
}

#[test]
fn a_users_own_name_wins_over_every_new_name_in_both_modes() {
    for name in ["symbol", "background", "bar_color", "number"] {
        for source in [
            format!("{name} = close * 2\nplot({name}, \"p\")\n"),
            format!("def {name}(x):\n    return x * 2\nplot({name}(close), \"p\")\n"),
            format!("def twice({name}):\n    return {name} * 2\nplot(twice(close), \"p\")\n"),
        ] {
            let got = ran(&source, ChartBase::Day, Vec::new(), &[flat_bar(0.0, 3.0, 1.0)]);
            assert_exact(&source, &got[0], &[6.0]);
            script::compile(&format!("{source}buy(when=close > 0)\n")).unwrap_or_else(|errors| panic!("{source}: {}", render(&errors)));
        }
        let called = format!("def {name}(x, y):\n    return x > y\nbuy(when={name}(close, open))\n");
        script::compile(&called).unwrap_or_else(|errors| panic!("{called}: {}", render(&errors)));
    }
}

#[test]
fn strategy_code_refuses_every_new_feature_with_the_reason() {
    for (line, needle) in [
        ("x = symbol(\"005930\", close)\n", "차트 지표에서만"),
        ("symbol(\"005930\", close)\n", "차트 지표에서만"),
        ("background(close > open, \"a\")\n", "지표 코드에서 쓰세요"),
        ("bar_color(close > open, \"a\")\n", "지표 코드에서 쓰세요"),
        ("number(close > open, close, \"a\")\n", "지표 코드에서 쓰세요"),
        ("x = tf(\"3m\", close)\n", "분봉 `tf`는 차트 지표에서만"),
        ("x = tf(\"60m\", close)\n", "분봉 `tf`는 차트 지표에서만"),
    ] {
        let errors = script::compile(&format!("{line}buy(when=close > 0)\n")).unwrap_err();
        assert!(errors.len() == 1 && errors[0].message.contains(needle), "{line}: {}", render(&errors));
    }
}

#[test]
fn drawing_outputs_come_after_fills_as_paints_then_number_values_and_conditions() {
    let source = "number(close > 11, close * 3, \"n\")\nbar_color(close > 10, \"b\")\nplot(close, \"p\")\nbackground(close < 10, \"g\")\nfill(close + 1, close - 1, \"f\")\nmark(close > 0, \"m\")\nnumber(close < 11, 7, \"k\", at=\"below\")\n";
    let bars = [flat_bar(0.0, 9.0, 1.0), flat_bar(60.0, 12.0, 1.0)];
    let got = ran(source, ChartBase::Day, Vec::new(), &bars);
    let expected: [[f64; 2]; 10] = [[9.0, 12.0], [1.0, 1.0], [10.0, 13.0], [8.0, 11.0], [0.0, 1.0], [1.0, 0.0], [27.0, 36.0], [0.0, 1.0], [7.0, 7.0], [1.0, 0.0]];
    assert_eq!(got.len(), expected.len());
    for (i, (line, want)) in got.iter().zip(&expected).enumerate() {
        assert_exact(&format!("{i}번 열"), line, want);
    }
    let indicator = drawn(source);
    assert_eq!(indicator.paints.iter().map(|p| (p.label.as_str(), p.kind)).collect::<Vec<_>>(), [("b", PaintKind::BarColor), ("g", PaintKind::Background)]);
    assert_eq!(indicator.numbers.iter().map(|n| (n.label.as_str(), n.at)).collect::<Vec<_>>(), [("n", MarkAt::Above), ("k", MarkAt::Below)]);
    let read: Vec<String> = summarize_indicator(&indicator).into_iter().map(|line| line.text).collect();
    assert!(read[0].starts_with("차트에 숫자:") && read[0].contains("봉 위에") && read[0].contains("「n」"), "{read:?}");
    assert!(read[1].contains("봉 색 「b」"), "{read:?}");
    assert!(read[3].contains("배경색 「g」"), "{read:?}");
}

#[test]
fn an_indicator_of_only_paints_and_numbers_stays_on_the_price_panel() {
    let indicator = drawn("background(rsi(close) > 70, \"a\")\nbar_color(close > open, \"b\")\nnumber(rsi(close) > 70, rsi(close), \"c\")\n");
    assert_eq!((indicator.layout().place, indicator.layout().looks.len()), (Place::Price, 0));
}

#[test]
fn drawn_names_do_not_repeat_across_the_six_functions_and_share_one_limit() {
    let calls = |name: &str| {
        [
            format!("plot(close, \"{name}\")\n"),
            format!("mark(close > 0, \"{name}\")\n"),
            format!("fill(high, low, \"{name}\")\n"),
            format!("background(close > 0, \"{name}\")\n"),
            format!("bar_color(close > 0, \"{name}\")\n"),
            format!("number(close > 0, close, \"{name}\")\n"),
        ]
    };
    for first in calls("a") {
        for second in calls("a") {
            let message = refused(&format!("{first}{second}"));
            assert!(message.contains("\"a\"") && message.contains("이미 있습니다"), "{first}{second}: {message}");
        }
    }
    let sixteen: String = (0..16).map(|i| calls(&format!("n{i}"))[i % 6].clone()).collect();
    drawn(&sixteen);
    for extra in calls("z") {
        let message = refused(&format!("{sixteen}{extra}"));
        assert!(message.contains("17 / 16") && message.contains("`background`·`bar_color`·`number`"), "{message}");
    }
}

#[test]
fn mistakes_in_the_new_drawing_calls_are_refused_with_the_reason() {
    for (source, needle) in [
        ("background(close, \"a\")\n", "`background`의 `c`는 참거짓"),
        ("background(close > 0)\n", "`background`에 `label` 인수가 없습니다"),
        ("bar_color(close, \"a\")\n", "`bar_color`의 `c`는 참거짓"),
        ("bar_color(close > 0, 3)\n", "`label`은 문자열"),
        ("number(close, close, \"a\")\n", "`number`의 `c`는 참거짓"),
        ("number(close > 0, close > 0, \"a\")\n", "`number`의 `x`는 숫자"),
        ("number(close > 0, \"a\")\n", "`number`에 `label` 인수가 없습니다"),
        ("number(close > 0, close, \"a\", at=\"left\")\n", "`number`의 `at`은"),
        ("number(close > 0, close, \" \")\n", "이름이 비었습니다"),
        ("x = number(close > 0, close, \"a\")\n", "한 줄에 따로"),
        ("def f(x):\n    background(x > 0, \"a\")\n    return x\n", "바깥에서 부르세요"),
        ("if close > 0:\n    bar_color(close > 0, \"a\")\n", "`if` 밖에서"),
    ] {
        let message = refused(source);
        assert!(message.contains(needle), "{source}: {message}");
    }
}

#[test]
fn screening_refuses_another_stock_and_minute_bars() {
    let symbol = drawn("up = symbol(\"005930\", close) > close\n").unscreenable().unwrap();
    assert!(symbol.contains("`symbol`을 쓰는 지표"), "{symbol}");
    let minute = drawn("up = tf(\"15m\", close) > close\n").unscreenable().unwrap();
    assert_eq!(minute, drawn("up = tf(\"1W\", close) > close\n").unscreenable().unwrap());
}

#[test]
#[ignore]
fn three_stocks_and_two_minute_periods_over_5000_bars() {
    let source = "plot(close - symbol(\"000660\", sma(close, 20)), \"a\")\nplot(symbol(\"005930\", rsi(close)), \"b\")\nplot(symbol(\"035720\", ema(close, 60) - ema(close, 20)), \"c\")\nplot(tf(\"15m\", sma(close, 20)), \"d\")\nplot(tf(\"60m\", atr(14)), \"e\")\nmark(cross_up(close, tf(\"15m\", ema(close, 60))), \"m\")\n";
    let minutes = extended_hours(8, 0x5000);
    let chart = &minutes[..5_000];
    let indicator = drawn(source);
    let mut frames = vec![long_frame(15, grouped(chart, 15)), long_frame(60, grouped(chart, 60))];
    frames.extend(indicator.symbols().into_iter().enumerate().map(|(i, ticker)| ChartFrame::Symbol { ticker, bars: extended_hours(8, 0x6000 + i as u64)[..5_000].to_vec(), forming: false }));
    let mut taken: Vec<_> = (0..30)
        .map(|_| {
            let (indicator, frames) = (indicator.clone(), frames.clone());
            let started = std::time::Instant::now();
            std::hint::black_box(IndicatorRun::with_frames(indicator, &[], ChartBase::Minute(1), frames, chart.iter().copied()).unwrap());
            started.elapsed()
        })
        .collect();
    taken.sort();
    println!("다른 종목 3개·긴 분봉 2개, 5,000봉 새로 만들기 30번 중앙값 {:?}, 가장 느림 {:?}", taken[15], taken[29]);
}
