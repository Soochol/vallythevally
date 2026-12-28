use crate::support;

use indicators::{LineId, MaMethod, Spec, ValidSpec, compute};
use support::bars::{Synthetic, assert_close, assert_exact, condition, series};

const NAN: f64 = f64::NAN;
const TOLERANCE: f64 = 1e-9;

fn line(spec: Spec, id: LineId, bars: &Synthetic) -> Vec<f64> {
    let output = compute(&ValidSpec::new(spec).unwrap(), &bars.columns());
    output.lines.into_iter().find(|l| l.id == id).expect("지표 선").values
}

fn bars() -> Synthetic {
    Synthetic::new(3_000, 0x51f1_5eed)
}

#[test]
fn moving_averages_match_the_chart_indicators() {
    let bars = bars();
    for n in [1u16, 5, 20, 120, 600] {
        assert_close(&format!("sma {n}"), &series(&format!("sma(close, {n})"), &bars), &line(Spec::Ma { method: MaMethod::Sma, period: n }, LineId::Ma, &bars), TOLERANCE);
        assert_exact(&format!("ema {n}"), &series(&format!("ema(close, {n})"), &bars), &line(Spec::Ma { method: MaMethod::Ema, period: n }, LineId::Ma, &bars));
    }
}

#[test]
fn bollinger_bands_match_the_chart_indicators() {
    let bars = bars();
    for (n, k) in [(20u16, 2.0), (5, 1.5), (200, 3.0)] {
        let spec = Spec::Bollinger { period: n, k };
        assert_close("bb_upper", &series(&format!("bb_upper(close, {n}, {k})"), &bars), &line(spec.clone(), LineId::Upper, &bars), TOLERANCE);
        assert_close("bb_mid", &series(&format!("bb_mid(close, {n}, {k})"), &bars), &line(spec.clone(), LineId::Middle, &bars), TOLERANCE);
        assert_close("bb_lower", &series(&format!("bb_lower(close, {n}, {k})"), &bars), &line(spec, LineId::Lower, &bars), TOLERANCE);
    }
}

#[test]
fn rsi_and_macd_match_the_chart_indicators_exactly() {
    let bars = bars();
    for n in [2u16, 14, 30] {
        assert_exact(&format!("rsi {n}"), &series(&format!("rsi(close, {n})"), &bars), &line(Spec::Rsi { period: n, signal: None }, LineId::Rsi, &bars));
    }
    let spec = Spec::Macd { fast: 12, slow: 26, signal: 9 };
    assert_exact("macd", &series("macd(close)", &bars), &line(spec.clone(), LineId::Macd, &bars));
    assert_exact("macd_signal", &series("macd_signal(close, 12, 26, 9)", &bars), &line(spec.clone(), LineId::Signal, &bars));
    assert_exact("macd_hist", &series("macd_hist(close, fast=12, slow=26, signal=9)", &bars), &line(spec, LineId::Histogram, &bars));
}

#[test]
fn stochastic_and_ichimoku_match_the_chart_indicators() {
    let bars = bars();
    let stoch = Spec::StochSlow { k: 14, d: 3, smooth: 3 };
    assert_exact("stoch_k", &series("stoch_k(14, 3, 3)", &bars), &line(stoch.clone(), LineId::K, &bars));
    assert_exact("stoch_d", &series("stoch_d()", &bars), &line(stoch, LineId::D, &bars));
    let long = Spec::StochSlow { k: 5, d: 100, smooth: 70 };
    assert_exact("긴 stoch_k", &series("stoch_k(5, 100, 70)", &bars), &line(long.clone(), LineId::K, &bars));
    assert_exact("긴 stoch_d", &series("stoch_d(5, 100, 70)", &bars), &line(long, LineId::D, &bars));
    let ichimoku = Spec::Ichimoku { conversion: 9, base: 26, span_b: 52, displacement: 26 };
    assert_exact("conversion", &series("ichimoku_conversion()", &bars), &line(ichimoku.clone(), LineId::Conversion, &bars));
    assert_exact("base", &series("ichimoku_base(26)", &bars), &line(ichimoku.clone(), LineId::Base, &bars));
    assert_exact("span_a", &series("ichimoku_span_a(9, 26)", &bars), &line(ichimoku.clone(), LineId::SpanA, &bars));
    assert_exact("span_b", &series("ichimoku_span_b()", &bars), &line(ichimoku, LineId::SpanB, &bars));
}

fn naive_window(x: &[f64], n: usize, f: impl Fn(&[f64]) -> f64) -> Vec<f64> {
    (0..x.len()).map(|t| if t + 1 >= n && x[t + 1 - n..=t].iter().all(|v| !v.is_nan()) { f(&x[t + 1 - n..=t]) } else { NAN }).collect()
}

fn back(x: &[f64], n: usize, f: impl Fn(f64, f64) -> f64) -> Vec<f64> {
    (0..x.len()).map(|t| if t >= n { f(x[t], x[t - n]) } else { NAN }).collect()
}

#[test]
fn window_functions_match_hand_calculation() {
    let bars = bars();
    let close = &bars.close;
    for n in [1usize, 3, 20, 300] {
        let weights = (n * (n + 1)) as f64 / 2.0;
        assert_close("wma", &series(&format!("wma(close, {n})"), &bars), &naive_window(close, n, |w| w.iter().enumerate().map(|(i, v)| (i + 1) as f64 * v).sum::<f64>() / weights), TOLERANCE);
        assert_close("stdev", &series(&format!("stdev(close, {n})"), &bars), &naive_window(close, n, |w| {
            let mean = w.iter().sum::<f64>() / n as f64;
            (w.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n as f64).sqrt()
        }), TOLERANCE);
        assert_exact("highest", &series(&format!("highest(high, {n})"), &bars), &naive_window(&bars.high, n, |w| w.iter().copied().fold(f64::MIN, f64::max)));
        assert_exact("lowest", &series(&format!("lowest(low, {n})"), &bars), &naive_window(&bars.low, n, |w| w.iter().copied().fold(f64::MAX, f64::min)));
        assert_close("sum", &series(&format!("sum(volume, {n})"), &bars), &naive_window(&bars.volume, n, |w| w.iter().sum()), TOLERANCE);
        assert_exact("shift", &series(&format!("shift(close, {n})"), &bars), &back(close, n, |_, old| old));
        assert_exact(".shift", &series(&format!("close.shift({n})"), &bars), &back(close, n, |_, old| old));
        assert_exact("momentum", &series(&format!("momentum(close, {n})"), &bars), &back(close, n, |now, old| now - old));
        assert_exact("change", &series(&format!("change(close, {n})"), &bars), &back(close, n, |now, old| now - old));
        assert_exact("roc", &series(&format!("roc(close, {n})"), &bars), &back(close, n, |now, old| (now / old - 1.0) * 100.0));
        assert_exact("pct_change", &series(&format!("pct_change(close, {n})"), &bars), &back(close, n, |now, old| (now / old - 1.0) * 100.0));
    }
    assert_exact("shift 0", &series("shift(close, 0)", &bars), close);
}

#[test]
fn range_functions_match_hand_calculation() {
    let bars = bars();
    let tr: Vec<f64> = (0..bars.close.len())
        .map(|t| {
            let range = bars.high[t] - bars.low[t];
            if t == 0 { range } else { range.max((bars.high[t] - bars.close[t - 1]).abs()).max((bars.low[t] - bars.close[t - 1]).abs()) }
        })
        .collect();
    assert_exact("true_range", &series("true_range()", &bars), &tr);
    let n = 14usize;
    let mut atr = vec![NAN; tr.len()];
    atr[n - 1] = tr[..n].iter().sum::<f64>() / n as f64;
    for t in n..tr.len() {
        atr[t] = (atr[t - 1] * (n as f64 - 1.0) + tr[t]) / n as f64;
    }
    assert_exact("atr", &series("atr(14)", &bars), &atr);
}

#[test]
fn conditions_match_hand_calculation() {
    let bars = bars();
    let (fast, slow) = (series("sma(close, 5)", &bars), series("sma(close, 20)", &bars));
    let up: Vec<bool> = (0..fast.len()).map(|t| t > 0 && fast[t] > slow[t] && fast[t - 1] <= slow[t - 1]).collect();
    let down: Vec<bool> = (0..fast.len()).map(|t| t > 0 && fast[t] < slow[t] && fast[t - 1] >= slow[t - 1]).collect();
    assert_eq!(condition("cross_up(sma(close, 5), sma(close, 20))", &bars), up);
    assert_eq!(condition("cross_down(sma(close, 5), sma(close, 20))", &bars), down);
    assert!(up.iter().any(|v| *v) && down.iter().any(|v| *v));
    let close = &bars.close;
    for n in [1usize, 2, 3] {
        let rising: Vec<bool> = (0..close.len()).map(|t| t >= n && (t + 1 - n..=t).all(|i| close[i] > close[i - 1])).collect();
        let falling: Vec<bool> = (0..close.len()).map(|t| t >= n && (t + 1 - n..=t).all(|i| close[i] < close[i - 1])).collect();
        assert_eq!(condition(&format!("rising(close, {n})"), &bars), rising, "rising {n}");
        assert_eq!(condition(&format!("falling(close, {n})"), &bars), falling, "falling {n}");
    }
    let up_bar: Vec<bool> = (0..close.len()).map(|t| bars.close[t] > bars.open[t]).collect();
    let counted: Vec<f64> = (0..close.len()).map(|t| if t >= 9 { up_bar[t - 9..=t].iter().filter(|v| **v).count() as f64 } else { NAN }).collect();
    assert_exact("count", &series("count(close > open, 10)", &bars), &counted);
    let since: Vec<f64> = (0..close.len()).map(|t| (0..=t).rev().find(|i| bars.volume[*i] == 0.0).map_or(NAN, |i| (t - i) as f64)).collect();
    assert_exact("bars_since", &series("bars_since(volume == 0)", &bars), &since);
}

#[test]
fn elementwise_functions_match_hand_calculation() {
    let bars = bars();
    let diff: Vec<f64> = bars.close.iter().zip(&bars.open).map(|(c, o)| c - o).collect();
    assert_exact("abs", &series("abs(close - open)", &bars), &diff.iter().map(|v| v.abs()).collect::<Vec<_>>());
    assert_exact("min", &series("min(open, close)", &bars), &bars.open.iter().zip(&bars.close).map(|(a, b)| a.min(*b)).collect::<Vec<_>>());
    assert_exact("max", &series("max(open, close)", &bars), &bars.open.iter().zip(&bars.close).map(|(a, b)| a.max(*b)).collect::<Vec<_>>());
    assert_exact("log", &series("log(close)", &bars), &bars.close.iter().map(|v| v.ln()).collect::<Vec<_>>());
    assert_exact("sqrt", &series("sqrt(close)", &bars), &bars.close.iter().map(|v| v.sqrt()).collect::<Vec<_>>());
    assert_exact("round", &series("round(close / 7, 2)", &bars), &bars.close.iter().map(|v| (v / 7.0 * 100.0).round() / 100.0).collect::<Vec<_>>());
    let logged = series("log(close - open)", &bars);
    assert!(diff.iter().zip(&logged).all(|(d, l)| if *d > 0.0 { *l == d.ln() } else { l.is_nan() }));
    let ratio = series("value / volume", &bars);
    assert!(bars.volume.iter().zip(&ratio).all(|(v, r)| if *v == 0.0 { r.is_nan() } else { r.is_finite() }));
}

#[test]
fn missing_values_propagate_through_windows_and_comparisons() {
    let bars = bars();
    let inner = series("rsi(close, 14)", &bars);
    let outer = series("sma(rsi(close, 14), 5)", &bars);
    assert_close("sma of rsi", &outer, &naive_window(&inner, 5, |w| w.iter().sum::<f64>() / 5.0), TOLERANCE);
    assert!(outer[..18].iter().all(|v| v.is_nan()) && !outer[18].is_nan());
    let compared = condition("shift(close, 5) != close", &bars);
    assert!(compared[..5].iter().all(|v| !*v), "결측과의 비교는 거짓이다");
    let negated = condition("not (shift(close, 5) > 0)", &bars);
    assert!(negated[..5].iter().all(|v| *v));
}
