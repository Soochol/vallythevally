use script::stream::{Bar, IndicatorRun, Materials};

use crate::support::bars::{Rng, Synthetic, assert_close, assert_exact, condition, drawn, series};

const BARS: usize = 320;
const TOLERANCE: f64 = 1e-9;
const BANDS: [(usize, f64); 4] = [(10, 3.0), (1, 1.0), (7, 0.5), (14, 2.0)];
const STOPS: [(f64, f64, f64); 4] = [(0.02, 0.02, 0.2), (0.1, 0.1, 0.5), (0.3, 0.02, 0.2), (0.005, 0.001, 1.0)];

fn shaped(seed: u64, len: usize, close: impl Fn(usize, f64, &mut Rng) -> f64, spread: f64) -> Synthetic {
    let mut rng = Rng(seed | 1);
    let mut bars = Synthetic { t: Vec::new(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
    let mut last = 10_000.0;
    for i in 0..len {
        let open = last * (1.0 + (rng.unit() - 0.5) * spread);
        let now = close(i, last, &mut rng).max(100.0);
        bars.t.push(i as i64);
        bars.open.push(open);
        bars.high.push(open.max(now) * (1.0 + rng.unit() * spread));
        bars.low.push(open.min(now) * (1.0 - rng.unit() * spread));
        bars.close.push(now);
        bars.volume.push((rng.unit() * 1_000_000.0).floor() + 1.0);
        bars.value.push(now * bars.volume[i]);
        last = now;
    }
    bars
}

fn without_trades(mut bars: Synthetic) -> Synthetic {
    for i in (1..bars.close.len()).filter(|i| i % 7 < 3 || (100..130).contains(i)) {
        let held = bars.close[i - 1];
        (bars.open[i], bars.high[i], bars.low[i], bars.close[i]) = (held, held, held, held);
        (bars.volume[i], bars.value[i]) = (0.0, 0.0);
    }
    bars
}

fn named_cases() -> Vec<(String, Synthetic)> {
    let mut cases = vec![
        ("오르는 장".to_string(), shaped(3, BARS, |_, last, rng| last * (1.006 + (rng.unit() - 0.5) * 0.02), 0.01)),
        ("내리는 장".to_string(), shaped(5, BARS, |_, last, rng| last * (0.994 + (rng.unit() - 0.5) * 0.02), 0.01)),
        ("횡보".to_string(), shaped(7, BARS, |i, _, rng| 10_000.0 + 400.0 * (i as f64 / 9.0).sin() + (rng.unit() - 0.5) * 60.0, 0.004)),
        ("갭".to_string(), shaped(9, BARS, |i, last, rng| last * if i % 17 == 8 { 1.18 } else if i % 23 == 11 { 0.83 } else { 1.0 + (rng.unit() - 0.5) * 0.03 }, 0.005)),
        ("거래 없는 봉".to_string(), without_trades(shaped(11, BARS, |_, last, rng| last * (1.0 + (rng.unit() - 0.5) * 0.05), 0.02))),
        ("무작위".to_string(), Synthetic::new(BARS, 13)),
    ];
    for len in [1, 2, 3, 6, 9, 10, 11, 13, 14, 15] {
        cases.push((format!("앞부분 {len}봉"), Synthetic::new(len, 17)));
    }
    cases
}

fn kept(bars: &Synthetic) -> Vec<usize> {
    (0..bars.close.len()).filter(|&i| !(bars.high[i].is_nan() || bars.low[i].is_nan() || bars.close[i].is_nan())).collect()
}

fn spread_out(len: usize, at: &[usize], values: &[f64], missing: f64) -> Vec<f64> {
    let mut out = vec![missing; len];
    for (&i, &v) in at.iter().zip(values) {
        out[i] = v;
    }
    out
}

fn supertrend_reference(bars: &Synthetic, n: usize, k: f64) -> (Vec<f64>, Vec<f64>) {
    let at = kept(bars);
    let [high, low, close] = [&bars.high, &bars.low, &bars.close].map(|x| at.iter().map(|&i| x[i]).collect::<Vec<_>>());
    let len = at.len();
    let range: Vec<f64> = (0..len).map(|i| if i == 0 { high[0] - low[0] } else { [high[i] - low[i], (high[i] - close[i - 1]).abs(), (low[i] - close[i - 1]).abs()].into_iter().fold(0.0, f64::max) }).collect();
    let mut average = vec![f64::NAN; len];
    if len >= n {
        average[n - 1] = range[..n].iter().sum::<f64>() / n as f64;
        for i in n..len {
            average[i] = (average[i - 1] * (n as f64 - 1.0) + range[i]) / n as f64;
        }
    }
    let basic = |sign: f64| (0..len).map(|i| (high[i] + low[i]) / 2.0 + sign * k * average[i]).collect::<Vec<_>>();
    let (mut top, mut bottom) = (basic(1.0), basic(-1.0));
    for i in n..len {
        if top[i] >= top[i - 1] && close[i - 1] <= top[i - 1] {
            top[i] = top[i - 1];
        }
        if bottom[i] <= bottom[i - 1] && close[i - 1] >= bottom[i - 1] {
            bottom[i] = bottom[i - 1];
        }
    }
    let mut rising = vec![false; len];
    for i in n..len {
        rising[i] = match rising[i - 1] {
            false => close[i] > top[i],
            true => close[i] >= bottom[i],
        };
    }
    let line: Vec<f64> = (0..len).map(|i| if rising[i] { bottom[i] } else { top[i] }).collect();
    let flags: Vec<f64> = rising.iter().map(|&up| f64::from(u8::from(up))).collect();
    let total = bars.close.len();
    (spread_out(total, &at, &line, f64::NAN), spread_out(total, &at, &flags, 0.0))
}

fn psar_reference(bars: &Synthetic, start: f64, step: f64, limit: f64) -> Vec<f64> {
    let at = kept(bars);
    let [high, low, close] = [&bars.high, &bars.low, &bars.close].map(|x| at.iter().map(|&i| x[i]).collect::<Vec<_>>());
    let len = at.len();
    let mut out = vec![f64::NAN; len];
    if len >= 2 {
        let mut up = close[1] > close[0];
        let mut began = 1;
        let mut level = if up { low[0] } else { high[0] };
        for i in 1..len {
            let (mut extreme, mut renewed) = (if up { high[began] } else { low[began] }, 0u32);
            for j in began + 1..i {
                let beyond = if up { high[j] > extreme } else { low[j] < extreme };
                if beyond {
                    extreme = if up { high[j] } else { low[j] };
                    renewed += 1;
                }
            }
            let speed = if renewed == 0 { start } else { (start + f64::from(renewed) * step).min(limit) };
            let mut next = level + speed * (extreme - level);
            if i == 1 {
                extreme = if up { high[1] } else { low[1] };
                next = level + start * (extreme - level);
            }
            if up && next > low[i] {
                (next, up, began) = (high[i].max(extreme), false, i);
            } else if !up && next < high[i] {
                (next, up, began) = (low[i].min(extreme), true, i);
            }
            for j in i.saturating_sub(2)..i {
                next = if up { next.min(low[j]) } else { next.max(high[j]) };
            }
            level = next;
            out[i] = next;
        }
    }
    spread_out(bars.close.len(), &at, &out, f64::NAN)
}

fn chart_lines(source: &str, bars: &Synthetic) -> Vec<Vec<f64>> {
    let run = IndicatorRun::new(drawn(source), &[], (0..bars.close.len()).map(|i| bar(bars, i))).unwrap();
    (0..run.indicator().outputs().len()).map(|i| run.line(i).unwrap().to_vec()).collect()
}

fn bar(bars: &Synthetic, i: usize) -> Bar {
    Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: f64::NAN, materials: Materials::default() }
}

fn assert_against_reference(case: &str, bars: &Synthetic, charted: bool) {
    let flags = |values: Vec<bool>| values.into_iter().map(|v| f64::from(u8::from(v))).collect::<Vec<_>>();
    for (n, k) in BANDS {
        let name = format!("{case} supertrend({n}, {k})");
        let (line, up) = supertrend_reference(bars, n, k);
        assert_close(&name, &series(&format!("supertrend({n}, {k})"), bars), &line, TOLERANCE);
        assert_close(&name, &flags(condition(&format!("supertrend_up({n}, {k})"), bars)), &up, TOLERANCE);
        if charted {
            let drawn = chart_lines(&format!("plot(supertrend({n}, {k}), \"선\")\nplot(supertrend_up({n}, {k}), \"위\")\n"), bars);
            assert_close(&name, &drawn[0], &line, TOLERANCE);
            assert_close(&name, &drawn[1], &up, TOLERANCE);
        }
    }
    for (start, step, limit) in STOPS {
        let name = format!("{case} psar({start}, {step}, {limit})");
        let expected = psar_reference(bars, start, step, limit);
        let source = format!("psar({start}, {step}, {limit})");
        assert_close(&name, &series(&source, bars), &expected, TOLERANCE);
        if charted {
            assert_close(&name, &chart_lines(&format!("plot({source}, \"점\")\n"), bars)[0], &expected, TOLERANCE);
        }
    }
}

#[test]
fn supertrend_and_psar_match_a_separately_written_reference_on_both_executors() {
    for (case, bars) in named_cases() {
        assert_against_reference(&case, &bars, true);
    }
}

#[test]
fn the_cases_turn_the_trend_and_leave_the_short_prefix_missing() {
    let cases = named_cases();
    let case = |name: &str| &cases.iter().find(|(held, _)| held == name).unwrap().1;
    let turns = |values: &[f64]| values.windows(2).filter(|w| w[0] != w[1]).count();
    for (name, band_turns, stop_turns) in [("오르는 장", 1, 2), ("내리는 장", 0, 2), ("횡보", 6, 6), ("갭", 6, 6), ("거래 없는 봉", 4, 4)] {
        let (_, up) = supertrend_reference(case(name), 7, 0.5);
        assert!(turns(&up) >= band_turns, "{name}: {}", turns(&up));
        let stops = psar_reference(case(name), 0.02, 0.02, 0.2);
        let side: Vec<f64> = stops.iter().zip(&case(name).close).map(|(stop, close)| f64::from(u8::from(stop < close))).collect();
        assert!(turns(&side) >= stop_turns, "{name}: {}", turns(&side));
    }
    let short = series("supertrend()", case("앞부분 9봉"));
    assert!(short.iter().all(|v| v.is_nan()));
    assert_eq!(series("supertrend()", case("앞부분 10봉")).iter().position(|v| !v.is_nan()), Some(9));
    assert!(series("psar()", case("앞부분 1봉"))[0].is_nan());
    assert_eq!(series("psar()", case("앞부분 2봉")).iter().position(|v| !v.is_nan()), Some(1));
    assert!(condition("supertrend_up()", case("앞부분 9봉")).iter().all(|&up| !up));
}

#[test]
fn a_bar_without_prices_is_missing_and_does_not_disturb_the_trend() {
    let mut bars = Synthetic::new(BARS, 19);
    for i in [0, 4, 30, 31, 32, 150, BARS - 1] {
        (bars.open[i], bars.high[i], bars.low[i], bars.close[i]) = (f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    }
    assert_against_reference("가격 없는 봉", &bars, false);
}

#[test]
fn a_bar_added_one_at_a_time_leaves_the_earlier_values_and_a_preview_changes_nothing() {
    let source = "plot(supertrend(), \"선\")\nplot(supertrend_up(), \"위\")\nplot(psar(), \"점\")\n";
    for (case, bars) in named_cases() {
        let whole = chart_lines(source, &bars);
        let mut live = IndicatorRun::new(drawn(source), &[], std::iter::empty()).unwrap();
        let mut before: Vec<Vec<f64>> = vec![Vec::new(); whole.len()];
        for i in 0..bars.close.len() {
            let shown = live.preview(bar(&bars, i)).unwrap();
            let mut moved = bar(&bars, i);
            (moved.high, moved.low, moved.close) = (moved.high * 1.3, moved.low * 0.6, moved.low * 0.7);
            live.preview(moved).unwrap();
            let pushed = live.push_confirmed(bar(&bars, i)).unwrap();
            assert_exact(&case, &pushed, &shown);
            for (at, held) in before.iter_mut().enumerate() {
                assert_exact(&case, &live.line(at).unwrap()[..i], held);
                *held = live.line(at).unwrap().to_vec();
            }
        }
        for (ours, expected) in before.iter().zip(&whole) {
            assert_exact(&case, ours, expected);
        }
    }
}

#[test]
fn settings_drive_the_factors_and_an_acceleration_outside_zero_to_one_is_refused() {
    let bars = Synthetic::new(BARS, 23);
    let set = chart_lines("n = param(7, 1, 20)\nk = param(0.5, 0, 5)\ns = param(0.1, 0, 1)\nplot(supertrend(n, k), \"a\")\nplot(psar(s, s, 0.5), \"b\")\n", &bars);
    let written = chart_lines("plot(supertrend(7, 0.5), \"a\")\nplot(psar(0.1, 0.1, 0.5), \"b\")\n", &bars);
    for (set, written) in set.iter().zip(&written) {
        assert_exact("param", set, written);
    }
    for (source, needle) in [("x = psar(2)", "`psar`의 `start`는 0 이상 1 이하여야 합니다: 2"), ("x = psar(limit=-0.1)", "`psar`의 `limit`는 0 이상 1 이하여야 합니다: -0.1"), ("x = psar(close)", "`psar`의 `start`는 숫자여야 하는데"), ("x = supertrend(0)", "`supertrend`의 `n`")] {
        crate::support::has(&crate::support::with_buy(source), script::Category::Invalid, needle);
    }
}
