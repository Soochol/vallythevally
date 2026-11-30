use std::collections::VecDeque;

const NAN: f64 = f64::NAN;
const REFRESH: usize = 256;
const EXACT_WINDOW: usize = 64;

fn finite_or_nan(v: f64) -> f64 {
    if v.is_finite() { v } else { NAN }
}

fn segments(x: &[f64]) -> impl Iterator<Item = (usize, usize)> + '_ {
    let mut t = 0;
    std::iter::from_fn(move || {
        while t < x.len() && x[t].is_nan() {
            t += 1;
        }
        if t >= x.len() {
            return None;
        }
        let start = t;
        while t < x.len() && !x[t].is_nan() {
            t += 1;
        }
        Some((start, t))
    })
}

fn per_segment(x: &[f64], n: usize, kernel: impl Fn(&[f64], usize, &mut [f64])) -> Vec<f64> {
    let mut out = vec![NAN; x.len()];
    for (start, end) in segments(x) {
        if end - start >= n {
            kernel(&x[start..end], n, &mut out[start..end]);
        }
    }
    out
}

fn rolling_sum(x: &[f64], n: usize, out: &mut [f64]) {
    let mut sum = 0.0;
    for t in 0..x.len() {
        sum += x[t];
        if t >= n {
            sum -= x[t - n];
        }
        if t + 1 >= n {
            if (t + 1) % REFRESH == 0 {
                sum = x[t + 1 - n..=t].iter().sum();
            }
            out[t] = sum;
        }
    }
}

pub(crate) fn sum(x: &[f64], n: usize) -> Vec<f64> {
    per_segment(x, n, rolling_sum)
}

pub(crate) fn sma(x: &[f64], n: usize) -> Vec<f64> {
    per_segment(x, n, |x, n, out| {
        rolling_sum(x, n, out);
        for v in out.iter_mut().skip(n - 1) {
            *v /= n as f64;
        }
    })
}

pub(crate) fn wma(x: &[f64], n: usize) -> Vec<f64> {
    let weight = (n * (n + 1)) as f64 / 2.0;
    per_segment(x, n, |x, n, out| {
        let (mut total, mut numerator) = (0.0, 0.0);
        for t in 0..x.len() {
            if t < n {
                numerator += (t + 1) as f64 * x[t];
                total += x[t];
            } else {
                numerator += n as f64 * x[t] - total;
                total += x[t] - x[t - n];
            }
            if t + 1 >= n {
                if (t + 1) % REFRESH == 0 {
                    let window = &x[t + 1 - n..=t];
                    numerator = window.iter().enumerate().map(|(i, v)| (i + 1) as f64 * v).sum();
                    total = window.iter().sum();
                }
                out[t] = numerator / weight;
            }
        }
    })
}

pub(crate) fn stdev(x: &[f64], n: usize) -> Vec<f64> {
    per_segment(x, n, |x, n, out| {
        let nf = n as f64;
        let exact = |window: &[f64]| {
            let mean = window.iter().sum::<f64>() / nf;
            (mean, window.iter().map(|v| (v - mean).powi(2)).sum::<f64>())
        };
        let (mut mean, mut m2) = (0.0, 0.0);
        for t in n - 1..x.len() {
            if n <= EXACT_WINDOW || (t + 1 - n).is_multiple_of(n) {
                (mean, m2) = exact(&x[t + 1 - n..=t]);
            } else {
                let (new, old) = (x[t], x[t - n]);
                let next_mean = mean + (new - old) / nf;
                m2 += (new - old) * (new - next_mean + old - mean);
                mean = next_mean;
            }
            out[t] = (m2.max(0.0) / nf).sqrt();
        }
    })
}

fn extreme(x: &[f64], n: usize, out: &mut [f64], better: impl Fn(f64, f64) -> bool) {
    let mut window: VecDeque<usize> = VecDeque::new();
    for t in 0..x.len() {
        while window.back().is_some_and(|&i| !better(x[i], x[t])) {
            window.pop_back();
        }
        window.push_back(t);
        if window.front().is_some_and(|&i| i + n <= t) {
            window.pop_front();
        }
        if t + 1 >= n {
            out[t] = x[window[0]];
        }
    }
}

pub(crate) fn highest(x: &[f64], n: usize) -> Vec<f64> {
    per_segment(x, n, |x, n, out| extreme(x, n, out, |kept, new| kept > new))
}

pub(crate) fn lowest(x: &[f64], n: usize) -> Vec<f64> {
    per_segment(x, n, |x, n, out| extreme(x, n, out, |kept, new| kept < new))
}

pub(crate) fn ema(x: &[f64], n: usize) -> Vec<f64> {
    let alpha = 2.0 / (n as f64 + 1.0);
    let mut out = vec![NAN; x.len()];
    let mut seed: Vec<f64> = Vec::with_capacity(n);
    let mut last: Option<f64> = None;
    for (t, &v) in x.iter().enumerate() {
        if v.is_nan() {
            continue;
        }
        let next = match last {
            Some(prev) => alpha * v + (1.0 - alpha) * prev,
            None => {
                seed.push(v);
                if seed.len() < n {
                    continue;
                }
                seed.iter().sum::<f64>() / n as f64
            }
        };
        last = Some(next);
        out[t] = next;
    }
    out
}

pub(crate) fn rsi(x: &[f64], n: usize) -> Vec<f64> {
    let nf = n as f64;
    let mut out = vec![NAN; x.len()];
    let (mut previous, mut seen, mut gain, mut loss) = (None::<f64>, 0usize, 0.0, 0.0);
    for (t, &v) in x.iter().enumerate() {
        if v.is_nan() {
            continue;
        }
        let Some(prev) = previous.replace(v) else { continue };
        let change = v - prev;
        let (up, down) = (change.max(0.0), (-change).max(0.0));
        seen += 1;
        if seen < n {
            gain += up;
            loss += down;
            continue;
        }
        if seen == n {
            gain = (gain + up) / nf;
            loss = (loss + down) / nf;
        } else {
            gain = (gain * (nf - 1.0) + up) / nf;
            loss = (loss * (nf - 1.0) + down) / nf;
        }
        out[t] = balance(gain, gain + loss);
    }
    out
}

fn balance(part: f64, whole: f64) -> f64 {
    if whole == 0.0 { 50.0 } else { 100.0 * part / whole }
}

pub(crate) struct Macd {
    pub line: Vec<f64>,
    pub signal: Vec<f64>,
    pub hist: Vec<f64>,
}

pub(crate) fn macd(x: &[f64], fast: usize, slow: usize, signal: usize) -> Macd {
    let (f, s) = (ema(x, fast), ema(x, slow));
    let line: Vec<f64> = f.iter().zip(&s).map(|(a, b)| a - b).collect();
    let signal = ema(&line, signal);
    let hist = line.iter().zip(&signal).map(|(a, b)| a - b).collect();
    Macd { line, signal, hist }
}

pub(crate) fn stoch(high: &[f64], low: &[f64], close: &[f64], k: usize, d: usize, smooth: usize) -> (Vec<f64>, Vec<f64>) {
    let (hh, ll) = (highest(high, k), lowest(low, k));
    let fast: Vec<f64> = (0..close.len()).map(|t| if hh[t].is_nan() || ll[t].is_nan() { NAN } else { balance(close[t] - ll[t], hh[t] - ll[t]) }).collect();
    let slow_k = sma(&fast, smooth);
    let slow_d = sma(&slow_k, d);
    (slow_k, slow_d)
}

pub(crate) fn true_range(high: &[f64], low: &[f64], close: &[f64]) -> Vec<f64> {
    (0..high.len())
        .map(|t| {
            let range = high[t] - low[t];
            match t.checked_sub(1).map(|p| close[p]) {
                Some(prev) if !prev.is_nan() => range.max((high[t] - prev).abs()).max((low[t] - prev).abs()),
                _ => range,
            }
        })
        .collect()
}

pub(crate) fn rma(x: &[f64], n: usize) -> Vec<f64> {
    let nf = n as f64;
    let mut out = vec![NAN; x.len()];
    let mut seed: Vec<f64> = Vec::with_capacity(n);
    let mut last: Option<f64> = None;
    for (t, &v) in x.iter().enumerate() {
        if v.is_nan() {
            continue;
        }
        let next = match last {
            Some(prev) => (prev * (nf - 1.0) + v) / nf,
            None => {
                seed.push(v);
                if seed.len() < n {
                    continue;
                }
                seed.iter().sum::<f64>() / nf
            }
        };
        last = Some(next);
        out[t] = next;
    }
    out
}

pub(crate) fn midpoint(high: &[f64], low: &[f64], n: usize) -> Vec<f64> {
    let (hh, ll) = (highest(high, n), lowest(low, n));
    hh.iter().zip(&ll).map(|(h, l)| (h + l) / 2.0).collect()
}

pub(crate) fn shift(x: &[f64], n: usize) -> Vec<f64> {
    (0..x.len()).map(|t| if t >= n { x[t - n] } else { NAN }).collect()
}

pub(crate) fn change(x: &[f64], n: usize) -> Vec<f64> {
    (0..x.len()).map(|t| if t >= n { x[t] - x[t - n] } else { NAN }).collect()
}

pub(crate) fn pct_change(x: &[f64], n: usize) -> Vec<f64> {
    (0..x.len()).map(|t| if t >= n { finite_or_nan((x[t] / x[t - n] - 1.0) * 100.0) } else { NAN }).collect()
}

pub(crate) fn cross(a: &[f64], b: &[f64], up: bool) -> Vec<bool> {
    (0..a.len())
        .map(|t| {
            if t == 0 {
                return false;
            }
            let (now_a, now_b, was_a, was_b) = (a[t], b[t], a[t - 1], b[t - 1]);
            if up { now_a > now_b && was_a <= was_b } else { now_a < now_b && was_a >= was_b }
        })
        .collect()
}

pub(crate) fn direction(x: &[f64], n: usize, up: bool) -> Vec<bool> {
    let mut run = 0usize;
    (0..x.len())
        .map(|t| {
            let step = t > 0 && if up { x[t] > x[t - 1] } else { x[t] < x[t - 1] };
            run = if step { run + 1 } else { 0 };
            run >= n
        })
        .collect()
}

pub(crate) fn count(c: &[bool], n: usize) -> Vec<f64> {
    let mut total = 0usize;
    (0..c.len())
        .map(|t| {
            total += usize::from(c[t]);
            if t >= n {
                total -= usize::from(c[t - n]);
            }
            if t + 1 >= n { total as f64 } else { NAN }
        })
        .collect()
}

pub(crate) fn bars_since(c: &[bool]) -> Vec<f64> {
    let mut last: Option<usize> = None;
    (0..c.len())
        .map(|t| {
            if c[t] {
                last = Some(t);
            }
            last.map_or(NAN, |at| (t - at) as f64)
        })
        .collect()
}

pub(crate) fn round(x: f64, digits: f64) -> f64 {
    let scale = 10f64.powi(digits as i32);
    (x * scale).round() / scale
}

pub(crate) fn nan_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { NAN } else { a.min(b) }
}

pub(crate) fn nan_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { NAN } else { a.max(b) }
}

pub(crate) fn log(x: f64) -> f64 {
    finite_or_nan(x.ln())
}

pub(crate) fn sqrt(x: f64) -> f64 {
    finite_or_nan(x.sqrt())
}

pub(crate) fn arith_value(v: f64) -> f64 {
    finite_or_nan(v)
}
