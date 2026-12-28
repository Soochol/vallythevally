use std::array;
use std::ops::Range;

use super::{Blend, Convergence, Deviation, EXACT_WINDOW, Extreme, Feed, Flat, Midpoint, NAN, Portion, REFRESH, Recursive, Rolling, Running, Side, Stochastic, Strength, Study, Weighted, balance, finite_or_nan, profile, spread_of, true_range};
use crate::builtins::Builtin;

pub(crate) type Lines = Vec<(Builtin, Vec<f64>)>;

const STRETCHES: usize = 4;
const WINDOWS: usize = 8;
const NAN_SCAN: usize = 64;

fn next_nan(x: &[f64]) -> Option<usize> {
    let block = x.chunks(NAN_SCAN).position(|block| block.iter().fold(false, |any, v| any | v.is_nan()))?;
    let from = block * NAN_SCAN;
    x[from..].iter().position(|v| v.is_nan()).map(|at| from + at)
}

fn defined_runs(x: &[f64]) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut at = 0;
    std::iter::from_fn(move || {
        let start = at + x[at..].iter().position(|v| !v.is_nan())?;
        at = next_nan(&x[start..]).map_or(x.len(), |len| start + len);
        Some(start..at)
    })
}

fn run_by_run<S>(x: &[f64], state: &mut S, fresh: impl Fn() -> S, mut fill: impl FnMut(&mut S, &[f64], &mut [f64])) -> Vec<f64> {
    let mut out = vec![NAN; x.len()];
    for run in defined_runs(x) {
        *state = fresh();
        fill(state, &x[run.clone()], &mut out[run]);
    }
    if x.last().is_some_and(|v| v.is_nan()) {
        *state = fresh();
    }
    out
}

trait Sliding: Copy {
    fn of(window: &[f64]) -> Self;
    fn slide(self, new: f64, old: f64, n: f64) -> Self;
    fn value(self, n: f64) -> f64;
}

impl Sliding for f64 {
    #[inline]
    fn of(window: &[f64]) -> Self {
        window.iter().sum()
    }

    #[inline]
    fn slide(self, new: f64, old: f64, _: f64) -> Self {
        self + new - old
    }

    #[inline]
    fn value(self, _: f64) -> f64 {
        self
    }
}

#[derive(Clone, Copy)]
struct Ramp {
    numerator: f64,
    total: f64,
}

impl Sliding for Ramp {
    #[inline]
    fn of(window: &[f64]) -> Self {
        Ramp { numerator: window.iter().enumerate().map(|(i, v)| (i + 1) as f64 * v).sum(), total: window.iter().sum() }
    }

    #[inline]
    fn slide(self, new: f64, old: f64, n: f64) -> Self {
        Ramp { numerator: self.numerator + (n * new - self.total), total: self.total + (new - old) }
    }

    #[inline]
    fn value(self, n: f64) -> f64 {
        self.numerator / (n * (n + 1.0) / 2.0)
    }
}

#[derive(Clone, Copy)]
struct Spread {
    mean: f64,
    m2: f64,
}

impl Sliding for Spread {
    #[inline]
    fn of(window: &[f64]) -> Self {
        let mean = window.iter().sum::<f64>() / window.len() as f64;
        Spread { mean, m2: window.iter().map(|v| (v - mean).powi(2)).sum() }
    }

    #[inline]
    fn slide(self, new: f64, old: f64, n: f64) -> Self {
        let mean = self.mean + (new - old) / n;
        Spread { mean, m2: self.m2 + (new - old) * (new - mean + old - self.mean) }
    }

    #[inline]
    fn value(self, n: f64) -> f64 {
        spread_of(self.m2, n)
    }
}

struct Refresh {
    first: usize,
    every: usize,
}

fn slide_stretches<S: Sliding>(x: &[f64], n: usize, refresh: Refresh, out: &mut [f64]) -> Option<(usize, S)> {
    let Refresh { first, every } = refresh;
    let nf = n as f64;
    let mut done = None;
    let mut start = first - 1;
    while start + STRETCHES * every <= x.len() {
        let from: [usize; STRETCHES] = array::from_fn(|k| start + k * every);
        let mut held: [S; STRETCHES] = from.map(|at| S::of(&x[at + 1 - n..=at]));
        let new = from.map(|at| &x[at + 1..at + every]);
        let old = from.map(|at| &x[at + 1 - n..at + every - n]);
        let mut parts = out[start..].chunks_exact_mut(every);
        let mut parts: [&mut [f64]; STRETCHES] = array::from_fn(|_| parts.next().expect("네 구간이 모두 열 안에 있다"));
        for (part, held) in parts.iter_mut().zip(held) {
            part[0] = held.value(nf);
        }
        for i in 0..every - 1 {
            for k in 0..STRETCHES {
                held[k] = held[k].slide(new[k][i], old[k][i], nf);
                parts[k][i + 1] = held[k].value(nf);
            }
        }
        start += STRETCHES * every;
        done = Some((start, held[STRETCHES - 1]));
    }
    done
}

fn slide_on<S: Sliding>(mut held: S, new: &[f64], old: &[f64], n: f64, out: &mut [f64]) -> S {
    for ((out, &new), &old) in out.iter_mut().zip(new).zip(old) {
        held = held.slide(new, old, n);
        *out = held.value(n);
    }
    held
}

fn slide_run<S: Sliding>(x: &[f64], n: usize, refresh: Refresh, filled: S, out: &mut [f64]) -> S {
    let Refresh { first, every } = refresh;
    let nf = n as f64;
    let mut next = (first - 1).min(x.len());
    let mut held = filled;
    if next >= n {
        out[n - 1] = held.value(nf);
        held = slide_on(held, &x[n..next], x, nf, &mut out[n..next]);
    }
    if let Some(stretched) = slide_stretches(x, n, refresh, out) {
        (next, held) = stretched;
    }
    while next < x.len() {
        let end = x.len().min(next + every);
        let window = next + 1 - n;
        held = S::of(&x[window..=next]);
        out[next] = held.value(nf);
        held = slide_on(held, &x[next + 1..end], &x[window..], nf, &mut out[next + 1..end]);
        next = end;
    }
    held
}

fn no_sum() -> f64 {
    std::iter::empty::<f64>().sum()
}

#[inline]
fn window_folds(x: &[f64], n: usize, add: impl Fn(usize, f64) -> f64) -> [f64; WINDOWS] {
    let mut sums = [no_sum(); WINDOWS];
    for starts in x[..n + WINDOWS - 1].windows(WINDOWS) {
        for (k, sum) in sums.iter_mut().enumerate() {
            *sum += add(k, starts[k]);
        }
    }
    sums
}

impl Rolling {
    fn sums_of_run(&mut self, x: &[f64], out: &mut [f64]) {
        let n = self.n;
        let refresh = Refresh { first: n.next_multiple_of(REFRESH), every: REFRESH };
        let filled = x[..x.len().min(n)].iter().fold(0.0, |sum, v| sum + v);
        self.sum = slide_run(x, n, refresh, filled, out);
        self.seen = x.len();
    }

    pub(crate) fn sums(&mut self, x: &[f64]) -> Vec<f64> {
        let n = self.n;
        run_by_run(x, self, || Rolling::new(n), Rolling::sums_of_run)
    }

    pub(crate) fn means(&mut self, x: &[f64]) -> Vec<f64> {
        let mut means = self.sums(x);
        let n = self.n as f64;
        means.iter_mut().for_each(|v| *v /= n);
        means
    }
}

impl Weighted {
    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let n = self.n;
        run_by_run(x, self, || Weighted::new(n), |state, x, out| {
            let refresh = Refresh { first: n.next_multiple_of(REFRESH), every: REFRESH };
            let empty = Ramp { numerator: 0.0, total: 0.0 };
            let filled = x[..x.len().min(n)].iter().enumerate().fold(empty, |held, (i, v)| Ramp { numerator: held.numerator + (i + 1) as f64 * v, total: held.total + v });
            let Ramp { numerator, total } = slide_run(x, n, refresh, filled, out);
            *state = Weighted { n, seen: x.len(), total, numerator };
        })
    }
}

impl Deviation {
    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let n = self.n;
        run_by_run(x, self, || Deviation::new(n), |state, x, out| {
            let mut next = 0;
            if n > EXACT_WINDOW {
                let Spread { mean, m2 } = slide_run(x, n, Refresh { first: n, every: n }, Spread { mean: 0.0, m2: 0.0 }, out);
                *state = Deviation { n, seen: x.len(), mean, m2 };
                next = x.len();
            } else {
                let nf = n as f64;
                for (start, out) in (0..x.len()).step_by(WINDOWS).zip(out.get_mut(n - 1..).unwrap_or_default().chunks_exact_mut(WINDOWS)) {
                    let x = &x[start..];
                    let means = window_folds(x, n, |_, v| v).map(|sum| sum / nf);
                    let squares = window_folds(x, n, |k, v| (v - means[k]) * (v - means[k]));
                    for (out, m2) in out.iter_mut().zip(squares) {
                        *out = spread_of(m2, nf);
                    }
                    next = start + n - 1 + WINDOWS;
                    *state = Deviation { n, seen: next, mean: means[WINDOWS - 1], m2: squares[WINDOWS - 1] };
                }
            }
            for (t, out) in out.iter_mut().enumerate().skip(next) {
                *out = state.step(x, t);
            }
        })
    }
}

fn extremes_of_run(x: &[f64], n: usize, out: &mut [f64], keeps: impl Fn(f64, f64) -> bool) {
    if x.len() < n {
        return;
    }
    let either = |kept: f64, later: f64| if keeps(kept, later) { kept } else { later };
    let mut to_block_end = vec![NAN; n];
    for start in (0..=x.len() - n).step_by(n) {
        let block = &x[start..start + n];
        let mut held = block[n - 1];
        for (slot, &v) in to_block_end.iter_mut().zip(block).rev() {
            held = either(v, held);
            *slot = held;
        }
        let after = &x[start + n..x.len().min(start + 2 * n - 1)];
        let out = &mut out[start + n - 1..start + n + after.len()];
        out[0] = to_block_end[0];
        let Some(&first) = after.first() else { continue };
        let mut held = first;
        for ((out, &v), &before) in out[1..].iter_mut().zip(after).zip(&to_block_end[1..]) {
            held = either(held, v);
            *out = either(before, held);
        }
    }
}

impl Extreme {
    pub(super) fn values(&self, x: &[f64]) -> Vec<f64> {
        let mut out = vec![NAN; x.len()];
        for run in defined_runs(x) {
            match self.side {
                Side::Highest => extremes_of_run(&x[run.clone()], self.n, &mut out[run], |kept, v| kept > v),
                Side::Lowest => extremes_of_run(&x[run.clone()], self.n, &mut out[run], |kept, v| kept < v),
            }
        }
        out
    }

    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        self.settle(x);
        self.values(x)
    }

    fn settle(&mut self, x: &[f64]) {
        let run = x.iter().rev().take_while(|v| !v.is_nan()).count();
        for t in x.len() - run.min(self.n)..x.len() {
            self.step(x, t);
        }
        self.seen = run;
    }
}

impl Midpoint {
    pub(crate) fn values(&self, high: &[f64], low: &[f64]) -> Vec<f64> {
        halfway(self.high.values(high), &self.low.values(low))
    }

    pub(crate) fn whole(&mut self, high: &[f64], low: &[f64]) -> Vec<f64> {
        self.high.settle(high);
        self.low.settle(low);
        self.values(high, low)
    }
}

pub(crate) fn halfway(mut a: Vec<f64>, b: &[f64]) -> Vec<f64> {
    a.iter_mut().zip(b).for_each(|(a, b)| *a = (*a + b) / 2.0);
    a
}

fn blended(x: &[f64], mut held: f64, out: &mut [f64], next: impl Fn(f64, f64) -> f64) -> f64 {
    for (out, &v) in out.iter_mut().zip(x) {
        if !v.is_nan() {
            held = next(held, v);
            *out = held;
        }
    }
    held
}

impl Running {
    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let mut out = vec![NAN; x.len()];
        self.total = blended(x, self.total, &mut out, |total, v| total + v);
        out
    }
}

impl Recursive {
    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let mut out = vec![NAN; x.len()];
        let mut at = 0;
        while self.last.is_none() && at < x.len() {
            out[at] = self.step(x[at]);
            at += 1;
        }
        let Some(held) = self.last else { return out };
        let nf = self.n as f64;
        let (x, rest) = (&x[at..], &mut out[at..]);
        self.last = Some(match self.blend {
            Blend::Exponential => {
                let alpha = 2.0 / (nf + 1.0);
                let kept = 1.0 - alpha;
                blended(x, held, rest, |held, v| alpha * v + kept * held)
            }
            Blend::Wilder => {
                let kept = nf - 1.0;
                blended(x, held, rest, |held, v| (held * kept + v) / nf)
            }
        });
        out
    }
}

impl Strength {
    pub(crate) fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let mut out = vec![NAN; x.len()];
        let mut at = 0;
        while self.seen < self.n && at < x.len() {
            out[at] = self.step(x[at]);
            at += 1;
        }
        let Some(mut previous) = self.previous else { return out };
        let (mut gain, mut loss) = (self.gain, self.loss);
        let nf = self.n as f64;
        let kept = nf - 1.0;
        let mut seen = 0;
        for (out, &v) in out[at..].iter_mut().zip(&x[at..]) {
            if v.is_nan() {
                continue;
            }
            let change = v - previous;
            previous = v;
            seen += 1;
            gain = (gain * kept + change.max(0.0)) / nf;
            loss = (loss * kept + (-change).max(0.0)) / nf;
            *out = balance(gain, gain + loss);
        }
        *self = Strength { n: self.n, previous: Some(previous), seen: self.seen + seen, gain, loss };
        out
    }
}

fn lines_of<A: Copy>(wanted: &[Builtin], at_each: impl Iterator<Item = A>, line: impl Fn(A, Builtin) -> f64) -> Lines {
    if let [only] = *wanted {
        return vec![(only, at_each.map(|at| line(at, only)).collect())];
    }
    let mut lines: Lines = wanted.iter().map(|&builtin| (builtin, Vec::with_capacity(at_each.size_hint().0))).collect();
    for at in at_each {
        for (builtin, values) in &mut lines {
            values.push(line(at, *builtin));
        }
    }
    lines
}

impl Convergence {
    pub(crate) fn whole(&mut self, x: &[f64], wanted: &[Builtin]) -> Lines {
        lines_of(wanted, x.iter().map(|&v| self.step(v)), |at, builtin| at.line(builtin))
    }
}

impl Stochastic {
    fn fast(&self, high: &[f64], low: &[f64], close: &[f64]) -> Vec<f64> {
        let (top, bottom) = (self.high.values(high), self.low.values(low));
        top.iter().zip(&bottom).zip(close).map(|((&top, &bottom), &close)| if top.is_nan() || bottom.is_nan() { NAN } else { balance(close - bottom, top - bottom) }).collect()
    }

    pub(crate) fn whole(&mut self, high: &[f64], low: &[f64], close: &[f64], fast: &mut Vec<f64>, slow_k: &mut Vec<f64>, wanted: &[Builtin]) -> Lines {
        *fast = self.fast(high, low, close);
        self.high.settle(high);
        self.low.settle(low);
        *slow_k = self.smooth.means_of_windows(fast);
        let slow_d = self.d.means_of_windows(slow_k);
        let line = |builtin| if builtin == Builtin::StochK { slow_k.clone() } else { slow_d.clone() };
        wanted.iter().map(|&builtin| (builtin, line(builtin))).collect()
    }
}

fn commodity(typical: &[f64], n: usize, flat: &mut Flat) -> Vec<f64> {
    let nf = n as f64;
    let mut out = vec![NAN; typical.len()];
    let value = |now: f64, mean: f64, deviation: f64| if deviation == 0.0 { 0.0 } else { (now - mean) / (0.015 * deviation) };
    let mut next = n - 1;
    for (start, out) in (0..typical.len()).step_by(WINDOWS).zip(out.get_mut(n - 1..).unwrap_or_default().chunks_exact_mut(WINDOWS)) {
        let x = &typical[start..];
        let means = window_folds(x, n, |_, v| v).map(|sum| sum / nf);
        let deviations = window_folds(x, n, |k, v| (v - means[k]).abs()).map(|sum| sum / nf);
        for (k, out) in out.iter_mut().enumerate() {
            *out = value(x[n - 1 + k], means[k], deviations[k]);
        }
        next = start + n - 1 + WINDOWS;
    }
    for t in next..typical.len() {
        let window = &typical[t + 1 - n..=t];
        let mean = window.iter().sum::<f64>() / nf;
        let deviation = window.iter().map(|v| (v - mean).abs()).sum::<f64>() / nf;
        out[t] = value(typical[t], mean, deviation);
    }
    for (t, out) in out.iter_mut().enumerate() {
        if flat.step(typical, t, n) && t + 1 >= n {
            *out = 0.0;
        }
    }
    out
}

impl Portion {
    fn whole(&mut self, x: &[f64]) -> Vec<f64> {
        let positive = self.positive.whole(x, |v| v > 0.0);
        let mut sums = self.sum.sums(x);
        for (sum, positive) in sums.iter_mut().zip(positive) {
            if !sum.is_nan() && positive == 0.0 {
                *sum = 0.0;
            }
        }
        sums
    }
}

fn combined(a: &[f64], b: &[f64], f: impl Fn(f64, f64) -> f64) -> Vec<f64> {
    a.iter().zip(b).map(|(&a, &b)| f(a, b)).collect()
}

impl Study {
    pub(crate) fn shared(&self) -> Study {
        match self {
            Study::Directional(directional) => Study::Directional(directional.clone()),
            Study::Profile(n) => Study::Profile(*n),
            _ => unreachable!("함께 계산하는 함수의 상태만 나눈다"),
        }
    }

    pub(crate) fn whole(&mut self, builtin: Builtin, feed: &Feed, fast: &mut Vec<f64>, slow: &mut Vec<f64>, wanted: &[Builtin]) -> Lines {
        let len = feed.close.len();
        let typical = || (0..len).map(|t| feed.typical(t));
        let values = match self {
            Study::MoneyFlow(rising, falling) => {
                let typical: Vec<f64> = typical().collect();
                let flow = |t: usize, counted: fn(f64) -> bool| {
                    let change = if t == 0 { NAN } else { typical[t] - typical[t - 1] };
                    if change.is_nan() { NAN } else if counted(change) { typical[t] * feed.volume[t] } else { 0.0 }
                };
                *fast = (0..len).map(|t| flow(t, |change| change > 0.0)).collect();
                *slow = (0..len).map(|t| flow(t, |change| change < 0.0)).collect();
                combined(&rising.whole(fast), &falling.whole(slow), |up, down| if down == 0.0 && up > 0.0 { 100.0 } else { balance(up, up + down) })
            }
            Study::VolumeAverage(amount, volume) => {
                *fast = typical().zip(feed.volume).map(|(price, volume)| price * volume).collect();
                *slow = feed.volume.to_vec();
                combined(&amount.sums(fast), &volume.whole(slow), |amount, volume| finite_or_nan(amount / volume))
            }
            Study::Commodity(n, flat) => {
                *fast = typical().collect();
                commodity(fast, *n, flat)
            }
            Study::Williams(highest, lowest) => {
                let (top, bottom) = (highest.whole(feed.high), lowest.whole(feed.low));
                top.iter().zip(&bottom).zip(feed.close).map(|((top, bottom), close)| balance(close - bottom, top - bottom) - 100.0).collect()
            }
            Study::Keltner(middle, range, factor) => {
                let factor = *factor;
                let (middle, range) = (middle.whole(feed.close), range.whole(&true_range(feed.high, feed.low, feed.close)));
                match builtin {
                    Builtin::KeltnerUpper => combined(&middle, &range, |middle, range| middle + factor * range),
                    Builtin::KeltnerLower => combined(&middle, &range, |middle, range| middle - factor * range),
                    _ => middle,
                }
            }
            Study::Donchian(highest, lowest) => {
                let (top, bottom) = (highest.whole(feed.high), lowest.whole(feed.low));
                match builtin {
                    Builtin::DonchianUpper => top,
                    Builtin::DonchianLower => bottom,
                    _ => halfway(top, &bottom),
                }
            }
            Study::Standard(mean, spread, n, flat) => {
                let (means, spreads) = (mean.means(feed.a), spread.whole(feed.a));
                let at = |t: usize| {
                    let still = flat.step(feed.a, t, *n);
                    let (mean, spread) = (means[t], spreads[t]);
                    if mean.is_nan() { NAN } else if still || spread == 0.0 { 0.0 } else { (feed.a[t] - mean) / spread }
                };
                (0..len).map(at).collect()
            }
            Study::Directional(directional) => return lines_of(wanted, (0..len).map(|t| directional.step(feed, t)), |at, builtin| at.line(builtin)),
            Study::Profile(n) => return lines_of(wanted, (0..len).map(|t| profile(feed, *n, t)), |levels, builtin| levels.map_or(NAN, |levels| levels.line(builtin))),
            _ => (0..len).map(|t| self.step(builtin, feed, t, fast, slow)).collect(),
        };
        vec![(builtin, values)]
    }
}
