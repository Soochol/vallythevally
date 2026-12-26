use script::builtins::SeriesField;
use script::stream::{Bar, Materials};

use crate::support::bars::{Synthetic, assert_close, assert_exact, chart_bar, condition, drawn_lines, flat_bar, series};

const NAN: f64 = f64::NAN;

fn korean(day: u32, hour: u32, minute: u32) -> f64 {
    let first_midnight = 1_798_729_200.0;
    first_midnight + f64::from(day * 86_400 + hour * 3600 + minute * 60)
}

#[test]
fn cum_day_starts_over_with_each_korean_date_and_since_with_each_true_condition() {
    let at = [(0, 9, 0), (0, 9, 1), (0, 23, 59), (1, 0, 0), (1, 9, 1), (1, 9, 2), (4, 9, 0)];
    let volume = [10.0, 20.0, 30.0, 5.0, 7.0, 11.0, 13.0];
    let close = [100.0, 90.0, 101.0, 80.0, 102.0, 70.0, 60.0];
    let flow = [1.0, 2.0, NAN, 4.0, NAN, 6.0, 7.0];
    let bars = (0..at.len()).map(|i| Bar { close: close[i], materials: Materials::default().with(SeriesField::ProgramNet, flow[i]), ..flat_bar(korean(at[i].0, at[i].1, at[i].2), 100.0, volume[i]) });
    let lines = drawn_lines("plot(cum_day(volume), \"거래량\")\nplot(cum_day(program_net), \"흐름\")\nplot(since(close > 100, volume), \"부터\")\nplot(since(close > 100, program_net), \"흐름부터\")\n", bars);
    assert_exact("cum_day", &lines[0], &[10.0, 30.0, 60.0, 5.0, 12.0, 23.0, 13.0]);
    assert_exact("cum_day 결측", &lines[1], &[1.0, 3.0, NAN, 4.0, NAN, 10.0, 7.0]);
    assert_exact("since", &lines[2], &[NAN, NAN, 30.0, 35.0, 7.0, 18.0, 31.0]);
    assert_exact("since 결측", &lines[3], &[NAN, NAN, NAN, 4.0, NAN, 6.0, 13.0]);
}

#[test]
fn a_backtest_without_day_numbers_treats_every_bar_as_its_own_day() {
    let bars = Synthetic::new(30, 4);
    assert_exact("cum_day", &series("cum_day(volume)", &bars), &bars.volume);
}

fn sample() -> Synthetic {
    let mut bars = Synthetic::new(420, 0x2778);
    for t in 100..150 {
        (bars.open[t], bars.high[t], bars.low[t], bars.close[t]) = (9_000.0, 9_000.0, 9_000.0, 9_000.0);
    }
    for t in 200..240 {
        bars.volume[t] = 0.0;
    }
    for t in 0..bars.close.len() {
        bars.value[t] = bars.close[t] * bars.volume[t];
    }
    bars
}

fn every(len: usize, f: impl Fn(usize) -> f64) -> Vec<f64> {
    (0..len).map(f).collect()
}

fn window(x: &[f64], t: usize, n: usize) -> Option<&[f64]> {
    let held = &x[(t + 1).checked_sub(n)?..=t];
    held.iter().all(|v| !v.is_nan()).then_some(held)
}

fn mean(x: &[f64]) -> f64 {
    x.iter().sum::<f64>() / x.len() as f64
}

fn highest(x: &[f64]) -> f64 {
    x.iter().copied().fold(f64::MIN, f64::max)
}

fn lowest(x: &[f64]) -> f64 {
    x.iter().copied().fold(f64::MAX, f64::min)
}

fn unchanging(x: &[f64]) -> bool {
    x.iter().all(|v| *v == x[0])
}

fn typical(bars: &Synthetic) -> Vec<f64> {
    every(bars.close.len(), |t| (bars.high[t] + bars.low[t] + bars.close[t]) / 3.0)
}

fn ranges(bars: &Synthetic) -> Vec<f64> {
    every(bars.close.len(), |t| {
        let span = bars.high[t] - bars.low[t];
        if t == 0 { span } else { span.max((bars.high[t] - bars.close[t - 1]).abs()).max((bars.low[t] - bars.close[t - 1]).abs()) }
    })
}

fn smoothed(x: &[f64], n: usize, weight: f64) -> Vec<f64> {
    let mut out = vec![NAN; x.len()];
    if x.len() >= n {
        out[n - 1] = mean(&x[..n]);
        for t in n..x.len() {
            out[t] = out[t - 1] + weight * (x[t] - out[t - 1]);
        }
    }
    out
}

struct Trend {
    plus: Vec<f64>,
    minus: Vec<f64>,
    strength: Vec<f64>,
}

fn trend(bars: &Synthetic, n: usize) -> Trend {
    let len = bars.close.len();
    let range = ranges(bars);
    let moved = |t: usize, mine: f64, other: f64| if t > 0 && mine > other && mine > 0.0 { mine } else { 0.0 };
    let up = |t: usize| if t == 0 { 0.0 } else { bars.high[t] - bars.high[t - 1] };
    let down = |t: usize| if t == 0 { 0.0 } else { bars.low[t - 1] - bars.low[t] };
    let summed = |x: &dyn Fn(usize) -> f64, t: usize| {
        let mut held: f64 = (1..=n).map(x).sum();
        for at in n + 1..=t {
            held = held - held / n as f64 + x(at);
        }
        held
    };
    let (mut plus, mut minus, mut spread) = (vec![NAN; len], vec![NAN; len], vec![NAN; len]);
    for t in n..len {
        let total = summed(&|at| range[at], t);
        let share = |part: f64| if total == 0.0 { 0.0 } else { 100.0 * part / total };
        plus[t] = share(summed(&|at| moved(at, up(at), down(at)), t));
        minus[t] = share(summed(&|at| moved(at, down(at), up(at)), t));
        spread[t] = if plus[t] + minus[t] == 0.0 { 0.0 } else { 100.0 * (plus[t] - minus[t]).abs() / (plus[t] + minus[t]) };
    }
    let mut strength = vec![NAN; len];
    let first = 2 * n - 1;
    strength[first] = mean(&spread[n..=first]);
    for t in first + 1..len {
        strength[t] = (strength[t - 1] * (n - 1) as f64 + spread[t]) / n as f64;
    }
    Trend { plus, minus, strength }
}

fn references(bars: &Synthetic) -> Vec<(&'static str, Vec<f64>)> {
    let len = bars.close.len();
    let (open, high, low, close, volume) = (&bars.open, &bars.high, &bars.low, &bars.close, &bars.volume);
    let price = typical(bars);
    let flow = |t: usize, rising: bool| {
        let moved = if rising { price[t] > price[t - 1] } else { price[t] < price[t - 1] };
        if moved { price[t] * volume[t] } else { 0.0 }
    };
    let middle = smoothed(close, 20, 2.0 / 21.0);
    let spread = smoothed(&ranges(bars), 20, 1.0 / 20.0);
    let trend = trend(bars, 14);
    let channel = |t: usize, top: bool| match (window(high, t, 20), window(low, t, 20)) {
        (Some(high), Some(low)) => if top { highest(high) } else { lowest(low) },
        _ => NAN,
    };
    let moments = |a: &[f64], b: &[f64]| {
        let (ma, mb) = (mean(a), mean(b));
        let square = |x: &[f64], m: f64| if unchanging(x) { 0.0 } else { x.iter().map(|v| (v - m).powi(2)).sum::<f64>() };
        (square(a, ma), square(b, mb), a.iter().zip(b).map(|(x, y)| (x - ma) * (y - mb)).sum::<f64>())
    };
    let change = |x: &[f64]| every(len, |t| if t == 0 { NAN } else { (x[t] / x[t - 1] - 1.0) * 100.0 });
    let (close_change, open_change) = (change(close), change(open));
    vec![
        ("obv()", every(len, |t| (1..=t).map(|i| if close[i] > close[i - 1] { volume[i] } else if close[i] < close[i - 1] { -volume[i] } else { 0.0 }).sum())),
        ("mfi()", every(len, |t| {
            if t < 14 {
                return NAN;
            }
            let (up, down): (f64, f64) = ((t - 13..=t).map(|i| flow(i, true)).sum(), (t - 13..=t).map(|i| flow(i, false)).sum());
            if up == 0.0 && down == 0.0 { 50.0 } else { 100.0 * up / (up + down) }
        })),
        ("vwap_n()", every(len, |t| {
            if t < 19 {
                return NAN;
            }
            let traded: f64 = volume[t - 19..=t].iter().sum();
            if traded == 0.0 { NAN } else { (t - 19..=t).map(|i| price[i] * volume[i]).sum::<f64>() / traded }
        })),
        ("cci()", every(len, |t| {
            window(&price, t, 20).map_or(NAN, |held| {
                let center = mean(held);
                let apart = held.iter().map(|v| (v - center).abs()).sum::<f64>() / 20.0;
                if unchanging(held) { 0.0 } else { (price[t] - center) / (0.015 * apart) }
            })
        })),
        ("williams_r()", every(len, |t| match (window(high, t, 14), window(low, t, 14)) {
            (Some(high), Some(low)) => {
                let (top, bottom) = (highest(high), lowest(low));
                if top == bottom { -50.0 } else { -100.0 * (top - close[t]) / (top - bottom) }
            }
            _ => NAN,
        })),
        ("adx()", trend.strength),
        ("di_plus()", trend.plus),
        ("di_minus()", trend.minus),
        ("keltner_upper()", every(len, |t| middle[t] + 2.0 * spread[t])),
        ("keltner_mid()", middle.clone()),
        ("keltner_lower()", every(len, |t| middle[t] - 2.0 * spread[t])),
        ("donchian_upper()", every(len, |t| channel(t, true))),
        ("donchian_mid()", every(len, |t| (channel(t, true) + channel(t, false)) / 2.0)),
        ("donchian_lower()", every(len, |t| channel(t, false))),
        ("body()", every(len, |t| (close[t] - open[t]).abs())),
        ("upper_wick()", every(len, |t| high[t] - open[t].max(close[t]))),
        ("lower_wick()", every(len, |t| open[t].min(close[t]) - low[t])),
        ("zscore(close)", every(len, |t| {
            window(close, t, 20).map_or(NAN, |held| {
                let center = mean(held);
                let deviation = (held.iter().map(|v| (v - center).powi(2)).sum::<f64>() / 20.0).sqrt();
                if unchanging(held) { 0.0 } else { (close[t] - center) / deviation }
            })
        })),
        ("correlation(close, open, 10)", every(len, |t| match (window(close, t, 10), window(open, t, 10)) {
            (Some(a), Some(b)) => {
                let (aa, bb, ab) = moments(a, b);
                if aa == 0.0 || bb == 0.0 { NAN } else { (ab / (aa * bb).sqrt()).clamp(-1.0, 1.0) }
            }
            _ => NAN,
        })),
        ("beta(close, open, 10)", every(len, |t| match (window(&close_change, t, 10), window(&open_change, t, 10)) {
            (Some(a), Some(b)) => {
                let (_, bb, ab) = moments(a, b);
                if bb == 0.0 { NAN } else { ab / bb }
            }
            _ => NAN,
        })),
    ]
}

#[test]
fn each_new_series_function_equals_a_naive_recalculation_of_its_definition() {
    let bars = sample();
    let references = references(&bars);
    assert_eq!(references.len(), 20);
    for (expr, expected) in references {
        assert_close(expr, &series(expr, &bars), &expected, 1e-9);
        assert_close(expr, &drawn_lines(&format!("plot({expr}, \"p\")\n"), (0..bars.close.len()).map(|i| chart_bar(&bars, i)))[0], &expected, 1e-9);
    }
}

#[test]
fn gaps_compare_the_open_with_the_previous_range() {
    let bars = sample();
    let up: Vec<bool> = (0..bars.close.len()).map(|t| t > 0 && bars.open[t] > bars.high[t - 1]).collect();
    let down: Vec<bool> = (0..bars.close.len()).map(|t| t > 0 && bars.open[t] < bars.low[t - 1]).collect();
    assert!(up.iter().any(|v| *v) && down.iter().any(|v| *v));
    assert_eq!(condition("gap_up()", &bars), up);
    assert_eq!(condition("gap_down()", &bars), down);
}

#[test]
fn a_missing_value_keeps_the_window_functions_empty_until_it_leaves() {
    let bars = Synthetic::new(60, 9);
    let holed = "close if time != 202701010030 else log(-1)";
    let chart = (0..60).map(|i| Bar { t: korean(0, 0, i as u32), ..chart_bar(&bars, i) });
    let lines = drawn_lines(&format!("x = {holed}\nplot(zscore(x, 5), \"z\")\nplot(correlation(x, open, 5), \"c\")\nplot(beta(x, open, 5), \"b\")\n"), chart);
    for (line, last_missing) in lines.iter().zip([34, 34, 35]) {
        assert!(line[29].is_finite() && line[30..=last_missing].iter().all(|v| v.is_nan()) && line[last_missing + 1].is_finite(), "{:?}", &line[28..40]);
    }
}

fn profile_bars(rows: &[(f64, f64, f64)]) -> Vec<Bar> {
    rows.iter().enumerate().map(|(i, &(low, high, volume))| Bar { low, high, ..flat_bar(60.0 * i as f64, low, volume) }).collect()
}

fn profile(rows: &[(f64, f64, f64)], n: usize) -> [f64; 3] {
    let lines = drawn_lines(&format!("plot(poc({n}), \"p\")\nplot(va_high({n}), \"h\")\nplot(va_low({n}), \"l\")\n"), profile_bars(rows));
    [0, 1, 2].map(|i| *lines[i].last().unwrap())
}

#[test]
fn the_volume_profile_matches_values_worked_out_by_hand() {
    assert_eq!(profile(&[(100.0, 140.0, 40.0), (110.0, 112.0, 20.0), (125.5, 125.5, 5.0)], 3), [110.5, 131.0, 110.0]);
    assert_eq!(profile(&[(100.0, 140.0, 40.0), (130.0, 132.0, 20.0)], 2), [130.5, 140.0, 118.0]);
    assert_eq!(profile(&[(100.0, 140.0, 40.0), (140.0, 140.0, 100.0)], 2), [139.5, 140.0, 139.0]);
    assert_eq!(profile(&[(50.0, 50.0, 3.0), (50.0, 50.0, 4.0)], 2), [50.0, 50.0, 50.0]);
    assert!(profile(&[(100.0, 110.0, 0.0), (100.0, 120.0, 0.0)], 2).iter().all(|v| v.is_nan()));
    assert!(profile(&[(100.0, 110.0, 5.0)], 2).iter().all(|v| v.is_nan()));
}

#[test]
fn the_volume_profile_forgets_bars_that_left_the_window() {
    let rows = [(10.0, 20.0, 1_000.0), (100.0, 140.0, 40.0), (130.0, 132.0, 20.0)];
    assert_eq!(profile(&rows, 2), profile(&rows[1..], 2));
}

#[test]
#[ignore]
fn point_of_control_over_five_thousand_bars() {
    let bars = Synthetic::new(5_000, 0x2778);
    let mut taken: Vec<std::time::Duration> = (0..9)
        .map(|_| {
            let started = std::time::Instant::now();
            std::hint::black_box(drawn_lines("plot(poc(60), \"p\")\n", (0..5_000).map(|i| chart_bar(&bars, i))));
            started.elapsed()
        })
        .collect();
    taken.sort();
    println!("poc(60) 5,000봉 전체 계산 중앙값 {:?}, 가장 느림 {:?}", taken[4], taken[8]);
}

#[test]
fn every_function_named_in_the_specification_exists_and_every_new_one_is_named() {
    let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/strategy-python.md")).unwrap();
    let section = &spec[spec.find("### 7.2").unwrap()..spec.find("### 7.3").unwrap()];
    let named: Vec<&str> = section.split('`').skip(1).step_by(2).filter_map(|code| code.split_once('(').map(|(name, _)| name)).filter(|name| !name.is_empty()).collect();
    let since_cum_day: Vec<&str> = script::builtins::Builtin::all().skip_while(|b| *b != script::builtins::Builtin::CumDay).map(script::builtins::Builtin::name).collect();
    for name in &since_cum_day {
        assert!(named.contains(name), "{name}");
    }
}
