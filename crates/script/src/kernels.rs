use std::collections::VecDeque;

use crate::builtins::Builtin;

mod whole;

pub(crate) use whole::{Lines, halfway};

const NAN: f64 = f64::NAN;
const REFRESH: usize = 256;
const EXACT_WINDOW: usize = 64;

fn finite_or_nan(v: f64) -> f64 {
    if v.is_finite() { v } else { NAN }
}

fn sum_of_squares(m2: f64) -> f64 {
    finite_or_nan(m2).clamp(0.0, f64::INFINITY)
}

fn spread_of(m2: f64, n: f64) -> f64 {
    finite_or_nan((sum_of_squares(m2) / n).sqrt())
}

pub(crate) fn finite_column(mut values: Vec<f64>) -> Vec<f64> {
    values.iter_mut().for_each(|v| *v = finite_or_nan(*v));
    values
}

fn over(len: usize, step: impl FnMut(usize) -> f64) -> Vec<f64> {
    (0..len).map(step).collect()
}

#[derive(Debug, Clone)]
pub(crate) struct Rolling {
    n: usize,
    seen: usize,
    sum: f64,
}

impl Rolling {
    pub(crate) fn new(n: usize) -> Self {
        Rolling { n, seen: 0, sum: 0.0 }
    }

    pub(crate) fn sum(&mut self, x: &[f64], t: usize) -> f64 {
        if x[t].is_nan() {
            (self.seen, self.sum) = (0, 0.0);
            return NAN;
        }
        self.seen += 1;
        self.sum += x[t];
        if self.seen > self.n {
            self.sum -= x[t - self.n];
        }
        if self.seen < self.n {
            return NAN;
        }
        if self.seen.is_multiple_of(REFRESH) {
            self.sum = x[t + 1 - self.n..=t].iter().sum();
        }
        self.sum
    }

    pub(crate) fn mean(&mut self, x: &[f64], t: usize) -> f64 {
        self.sum(x, t) / self.n as f64
    }

    fn mean_of_window(&mut self, x: &[f64], t: usize) -> f64 {
        let rolled = self.mean(x, t);
        if rolled.is_nan() || self.n > EXACT_WINDOW {
            return rolled;
        }
        x[t + 1 - self.n..=t].iter().sum::<f64>() / self.n as f64
    }

    pub(crate) fn means_of_windows(&mut self, x: &[f64]) -> Vec<f64> {
        if self.n > EXACT_WINDOW {
            return self.means(x);
        }
        (0..x.len()).map(|t| self.mean_of_window(x, t)).collect()
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Weighted {
    n: usize,
    seen: usize,
    total: f64,
    numerator: f64,
}

impl Weighted {
    pub(crate) fn new(n: usize) -> Self {
        Weighted { n, seen: 0, total: 0.0, numerator: 0.0 }
    }

    pub(crate) fn step(&mut self, x: &[f64], t: usize) -> f64 {
        if x[t].is_nan() {
            *self = Weighted::new(self.n);
            return NAN;
        }
        let n = self.n;
        self.seen += 1;
        if self.seen <= n {
            self.numerator += self.seen as f64 * x[t];
            self.total += x[t];
        } else {
            self.numerator += n as f64 * x[t] - self.total;
            self.total += x[t] - x[t - n];
        }
        if self.seen < n {
            return NAN;
        }
        if self.seen.is_multiple_of(REFRESH) {
            let window = &x[t + 1 - n..=t];
            self.numerator = window.iter().enumerate().map(|(i, v)| (i + 1) as f64 * v).sum();
            self.total = window.iter().sum();
        }
        self.numerator / ((n * (n + 1)) as f64 / 2.0)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Deviation {
    n: usize,
    seen: usize,
    mean: f64,
    m2: f64,
}

impl Deviation {
    pub(crate) fn new(n: usize) -> Self {
        Deviation { n, seen: 0, mean: 0.0, m2: 0.0 }
    }

    pub(crate) fn step(&mut self, x: &[f64], t: usize) -> f64 {
        if x[t].is_nan() {
            *self = Deviation::new(self.n);
            return NAN;
        }
        let n = self.n;
        self.seen += 1;
        if self.seen < n {
            return NAN;
        }
        let nf = n as f64;
        if n <= EXACT_WINDOW || (self.seen - n).is_multiple_of(n) {
            let window = &x[t + 1 - n..=t];
            self.mean = window.iter().sum::<f64>() / nf;
            self.m2 = window.iter().map(|v| (v - self.mean).powi(2)).sum::<f64>();
        } else {
            let (new, old) = (x[t], x[t - n]);
            let next_mean = self.mean + (new - old) / nf;
            self.m2 += (new - old) * (new - next_mean + old - self.mean);
            self.mean = next_mean;
        }
        spread_of(self.m2, nf)
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Side {
    Highest,
    Lowest,
}

#[derive(Debug, Clone)]
pub(crate) struct Extreme {
    n: usize,
    side: Side,
    seen: usize,
    window: VecDeque<usize>,
}

impl Extreme {
    pub(crate) fn new(n: usize, side: Side) -> Self {
        Extreme { n, side, seen: 0, window: VecDeque::new() }
    }

    pub(crate) fn step(&mut self, x: &[f64], t: usize) -> f64 {
        if x[t].is_nan() {
            self.seen = 0;
            self.window.clear();
            return NAN;
        }
        let keeps = |kept: f64| match self.side {
            Side::Highest => kept > x[t],
            Side::Lowest => kept < x[t],
        };
        while self.window.back().is_some_and(|&i| !keeps(x[i])) {
            self.window.pop_back();
        }
        self.window.push_back(t);
        if self.window.front().is_some_and(|&i| i + self.n <= t) {
            self.window.pop_front();
        }
        self.seen += 1;
        if self.seen < self.n { NAN } else { x[self.window[0]] }
    }
}

#[derive(Debug, Clone, Copy)]
enum Blend {
    Exponential,
    Wilder,
}

#[derive(Debug, Clone)]
pub(crate) struct Recursive {
    n: usize,
    blend: Blend,
    seeded: usize,
    seed: f64,
    last: Option<f64>,
}

impl Recursive {
    pub(crate) fn exponential(n: usize) -> Self {
        Recursive { n, blend: Blend::Exponential, seeded: 0, seed: 0.0, last: None }
    }

    pub(crate) fn wilder(n: usize) -> Self {
        Recursive { n, blend: Blend::Wilder, seeded: 0, seed: 0.0, last: None }
    }

    pub(crate) fn step(&mut self, v: f64) -> f64 {
        if v.is_nan() {
            return NAN;
        }
        let nf = self.n as f64;
        let next = match (self.last, self.blend) {
            (Some(prev), Blend::Exponential) => {
                let alpha = 2.0 / (nf + 1.0);
                alpha * v + (1.0 - alpha) * prev
            }
            (Some(prev), Blend::Wilder) => (prev * (nf - 1.0) + v) / nf,
            (None, _) => {
                self.seed += v;
                self.seeded += 1;
                if self.seeded < self.n {
                    return NAN;
                }
                self.seed / nf
            }
        };
        self.last = Some(next);
        next
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Strength {
    n: usize,
    previous: Option<f64>,
    seen: usize,
    gain: f64,
    loss: f64,
}

impl Strength {
    pub(crate) fn new(n: usize) -> Self {
        Strength { n, previous: None, seen: 0, gain: 0.0, loss: 0.0 }
    }

    pub(crate) fn step(&mut self, v: f64) -> f64 {
        if v.is_nan() {
            return NAN;
        }
        let Some(prev) = self.previous.replace(v) else { return NAN };
        let change = v - prev;
        let (up, down) = (change.max(0.0), (-change).max(0.0));
        let nf = self.n as f64;
        self.seen += 1;
        if self.seen < self.n {
            self.gain += up;
            self.loss += down;
            return NAN;
        }
        if self.seen == self.n {
            self.gain = (self.gain + up) / nf;
            self.loss = (self.loss + down) / nf;
        } else {
            self.gain = (self.gain * (nf - 1.0) + up) / nf;
            self.loss = (self.loss * (nf - 1.0) + down) / nf;
        }
        balance(self.gain, self.gain + self.loss)
    }
}

fn balance(part: f64, whole: f64) -> f64 {
    if whole == 0.0 { 50.0 } else { 100.0 * part / whole }
}

#[derive(Debug, Clone)]
pub(crate) struct Convergence {
    fast: Recursive,
    slow: Recursive,
    signal: Recursive,
}

impl Convergence {
    pub(crate) fn new(fast: usize, slow: usize, signal: usize) -> Self {
        Convergence { fast: Recursive::exponential(fast), slow: Recursive::exponential(slow), signal: Recursive::exponential(signal) }
    }

    pub(crate) fn step(&mut self, v: f64) -> MacdAt {
        let line = self.fast.step(v) - self.slow.step(v);
        let signal = self.signal.step(line);
        MacdAt { line, signal, hist: line - signal }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct MacdAt {
    pub line: f64,
    pub signal: f64,
    pub hist: f64,
}

impl MacdAt {
    pub(crate) fn line(self, builtin: Builtin) -> f64 {
        match builtin {
            Builtin::Macd => self.line,
            Builtin::MacdSignal => self.signal,
            _ => self.hist,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Stochastic {
    high: Extreme,
    low: Extreme,
    smooth: Rolling,
    d: Rolling,
}

impl Stochastic {
    pub(crate) fn new(k: usize, d: usize, smooth: usize) -> Self {
        Stochastic { high: Extreme::new(k, Side::Highest), low: Extreme::new(k, Side::Lowest), smooth: Rolling::new(smooth), d: Rolling::new(d) }
    }

    pub(crate) fn step(&mut self, high: &[f64], low: &[f64], close: &[f64], fast: &mut Vec<f64>, slow_k: &mut Vec<f64>, t: usize) -> (f64, f64) {
        let (hh, ll) = (self.high.step(high, t), self.low.step(low, t));
        fast.push(if hh.is_nan() || ll.is_nan() { NAN } else { balance(close[t] - ll, hh - ll) });
        slow_k.push(self.smooth.mean_of_window(fast, t));
        (slow_k[t], self.d.mean_of_window(slow_k, t))
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Midpoint {
    high: Extreme,
    low: Extreme,
}

impl Midpoint {
    pub(crate) fn new(n: usize) -> Self {
        Midpoint { high: Extreme::new(n, Side::Highest), low: Extreme::new(n, Side::Lowest) }
    }

    pub(crate) fn step(&mut self, high: &[f64], low: &[f64], t: usize) -> f64 {
        (self.high.step(high, t) + self.low.step(low, t)) / 2.0
    }
}

pub(crate) fn sum(x: &[f64], n: usize) -> Vec<f64> {
    Rolling::new(n).sums(x)
}

pub(crate) fn sma(x: &[f64], n: usize) -> Vec<f64> {
    Rolling::new(n).means(x)
}

pub(crate) fn wma(x: &[f64], n: usize) -> Vec<f64> {
    Weighted::new(n).whole(x)
}

pub(crate) fn stdev(x: &[f64], n: usize) -> Vec<f64> {
    Deviation::new(n).whole(x)
}

pub(crate) fn highest(x: &[f64], n: usize) -> Vec<f64> {
    Extreme::new(n, Side::Highest).values(x)
}

pub(crate) fn lowest(x: &[f64], n: usize) -> Vec<f64> {
    Extreme::new(n, Side::Lowest).values(x)
}

pub(crate) fn ema(x: &[f64], n: usize) -> Vec<f64> {
    Recursive::exponential(n).whole(x)
}

pub(crate) fn rma(x: &[f64], n: usize) -> Vec<f64> {
    Recursive::wilder(n).whole(x)
}

pub(crate) fn rsi(x: &[f64], n: usize) -> Vec<f64> {
    Strength::new(n).whole(x)
}

fn range_from(high: f64, low: f64, previous: f64) -> f64 {
    let range = high - low;
    if previous.is_nan() { range } else { range.max((high - previous).abs()).max((low - previous).abs()) }
}

pub(crate) fn true_range_at(high: &[f64], low: &[f64], close: &[f64], t: usize) -> f64 {
    t.checked_sub(1).map_or(high[t] - low[t], |p| range_from(high[t], low[t], close[p]))
}

pub(crate) fn true_range(high: &[f64], low: &[f64], close: &[f64]) -> Vec<f64> {
    let first = high.first().map(|_| true_range_at(high, low, close, 0));
    let rest = high.iter().zip(low).skip(1).zip(close).map(|((&high, &low), &previous)| range_from(high, low, previous));
    first.into_iter().chain(rest).collect()
}

pub(crate) fn midpoint(high: &[f64], low: &[f64], n: usize) -> Vec<f64> {
    Midpoint::new(n).values(high, low)
}

pub(crate) fn shift_at(x: &[f64], n: usize, t: usize) -> f64 {
    if t >= n { x[t - n] } else { NAN }
}

fn against_earlier(x: &[f64], n: usize, f: impl Fn(f64, f64) -> f64) -> Vec<f64> {
    let missing = n.min(x.len());
    let mut out = Vec::with_capacity(x.len());
    out.resize(missing, NAN);
    out.extend(x[missing..].iter().zip(x).map(|(&now, &earlier)| f(now, earlier)));
    out
}

pub(crate) fn shift(x: &[f64], n: usize) -> Vec<f64> {
    against_earlier(x, n, |_, earlier| earlier)
}

pub(crate) fn change_at(x: &[f64], n: usize, t: usize) -> f64 {
    if t >= n { x[t] - x[t - n] } else { NAN }
}

pub(crate) fn change(x: &[f64], n: usize) -> Vec<f64> {
    against_earlier(x, n, |now, earlier| now - earlier)
}

fn pct(now: f64, earlier: f64) -> f64 {
    finite_or_nan((now / earlier - 1.0) * 100.0)
}

pub(crate) fn pct_change_at(x: &[f64], n: usize, t: usize) -> f64 {
    if t >= n { pct(x[t], x[t - n]) } else { NAN }
}

pub(crate) fn pct_change(x: &[f64], n: usize) -> Vec<f64> {
    against_earlier(x, n, pct)
}

fn crossed(up: bool, now: (f64, f64), was: (f64, f64)) -> bool {
    if up { (now.0 > now.1) & (was.0 <= was.1) } else { (now.0 < now.1) & (was.0 >= was.1) }
}

pub(crate) fn cross_at(a: &[f64], b: &[f64], up: bool, t: usize) -> bool {
    t > 0 && crossed(up, (a[t], b[t]), (a[t - 1], b[t - 1]))
}

pub(crate) fn cross<T>(a: &[f64], b: &[f64], up: bool, held: impl Fn(bool) -> T) -> Vec<T> {
    let mut out = Vec::with_capacity(a.len());
    out.extend(a.first().map(|_| held(false)));
    let pairs = a.iter().copied().zip(b.iter().copied());
    let steps = pairs.clone().skip(1).zip(pairs);
    if up {
        out.extend(steps.map(|(now, was)| held(crossed(true, now, was))));
    } else {
        out.extend(steps.map(|(now, was)| held(crossed(false, now, was))));
    }
    out
}

#[derive(Debug, Clone)]
pub(crate) struct Streak {
    n: usize,
    up: bool,
    run: usize,
}

impl Streak {
    pub(crate) fn new(n: usize, up: bool) -> Self {
        Streak { n, up, run: 0 }
    }

    pub(crate) fn step(&mut self, x: &[f64], t: usize) -> bool {
        let last = if t > 0 { x[t - 1] } else { NAN };
        let step = if self.up { x[t] > last } else { x[t] < last };
        self.run = (self.run + 1) * usize::from(step);
        self.run >= self.n
    }

    pub(crate) fn whole<T>(&mut self, x: &[f64], held: impl Fn(bool) -> T) -> Vec<T> {
        (0..x.len()).map(|t| held(self.step(x, t))).collect()
    }
}

pub(crate) fn direction(x: &[f64], n: usize, up: bool) -> Vec<bool> {
    Streak::new(n, up).whole(x, |holds| holds)
}

#[derive(Debug, Clone)]
pub(crate) struct Tally {
    n: usize,
    total: usize,
}

impl Tally {
    pub(crate) fn new(n: usize) -> Self {
        Tally { n, total: 0 }
    }

    pub(crate) fn step(&mut self, holds: impl Fn(usize) -> bool, t: usize) -> f64 {
        self.total += usize::from(holds(t));
        if t >= self.n {
            self.total -= usize::from(holds(t - self.n));
        }
        if t + 1 >= self.n { self.total as f64 } else { NAN }
    }

    pub(crate) fn whole<T: Copy>(&mut self, c: &[T], holds: impl Fn(T) -> bool) -> Vec<f64> {
        let head = self.n.min(c.len());
        let mut out: Vec<f64> = (0..head).map(|t| self.step(|i| holds(c[i]), t)).collect();
        out.extend(c[head..].iter().zip(c).map(|(&now, &old)| {
            self.total = self.total + usize::from(holds(now)) - usize::from(holds(old));
            self.total as f64
        }));
        out
    }
}

pub(crate) fn count(c: &[bool], n: usize) -> Vec<f64> {
    Tally::new(n).whole(c, |holds| holds)
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Since {
    last: Option<usize>,
}

impl Since {
    pub(crate) fn step(&mut self, holds: bool, t: usize) -> f64 {
        if holds {
            self.last = Some(t);
        }
        self.last.map_or(NAN, |at| (t - at) as f64)
    }
}

pub(crate) fn bars_since(c: &[bool]) -> Vec<f64> {
    let mut state = Since::default();
    over(c.len(), |t| state.step(c[t], t))
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Running {
    total: f64,
}

impl Running {
    pub(crate) fn step(&mut self, x: f64) -> f64 {
        if x.is_nan() {
            return NAN;
        }
        self.total += x;
        self.total
    }
}

pub(crate) fn cum(x: &[f64]) -> Vec<f64> {
    Running::default().whole(x)
}

pub(crate) fn round(x: f64, digits: f64) -> f64 {
    let scale = 10f64.powi(digits as i32);
    finite_or_nan((x * scale).round() / scale)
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

const PROFILE_BINS: usize = 40;
const VALUE_AREA: f64 = 0.7;
const PROFILE_TIE: f64 = 1e-9;

pub(crate) struct Feed<'a> {
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub days: Option<&'a [u32]>,
    pub a: &'a [f64],
    pub b: &'a [f64],
}

impl Feed<'_> {
    fn typical(&self, t: usize) -> f64 {
        (self.high[t] + self.low[t] + self.close[t]) / 3.0
    }

    fn starts_day(&self, t: usize) -> bool {
        t == 0 || self.days.is_none_or(|days| days[t] != days[t - 1])
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Flat {
    run: usize,
}

impl Flat {
    fn step(&mut self, x: &[f64], t: usize, n: usize) -> bool {
        self.run = if t > 0 && x[t] == x[t - 1] { self.run + 1 } else { 1 };
        self.run >= n
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Portion {
    sum: Rolling,
    positive: Tally,
}

impl Portion {
    fn new(n: usize) -> Self {
        Portion { sum: Rolling::new(n), positive: Tally::new(n) }
    }

    fn step(&mut self, x: &[f64], t: usize) -> f64 {
        let positive = self.positive.step(|i| x[i] > 0.0, t);
        let sum = self.sum.sum(x, t);
        if sum.is_nan() || positive != 0.0 { sum } else { 0.0 }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Directional {
    n: usize,
    seen: usize,
    range: f64,
    plus: f64,
    minus: f64,
    average: Recursive,
}

#[derive(Clone, Copy)]
struct DirectionalAt {
    plus: f64,
    minus: f64,
    average: f64,
}

impl DirectionalAt {
    fn line(self, builtin: Builtin) -> f64 {
        match builtin {
            Builtin::DiPlus => self.plus,
            Builtin::DiMinus => self.minus,
            _ => self.average,
        }
    }
}

impl Directional {
    fn new(n: usize) -> Self {
        Directional { n, seen: 0, range: 0.0, plus: 0.0, minus: 0.0, average: Recursive::wilder(n) }
    }

    fn step(&mut self, feed: &Feed, t: usize) -> DirectionalAt {
        const MISSING: DirectionalAt = DirectionalAt { plus: NAN, minus: NAN, average: NAN };
        let (high, low) = (feed.high, feed.low);
        if t == 0 {
            return MISSING;
        }
        let (up, down) = (high[t] - high[t - 1], low[t - 1] - low[t]);
        let range = true_range_at(high, low, feed.close, t);
        if up.is_nan() || down.is_nan() || range.is_nan() {
            return MISSING;
        }
        let plus = if up > down && up > 0.0 { up } else { 0.0 };
        let minus = if down > up && down > 0.0 { down } else { 0.0 };
        self.seen += 1;
        let kept = if self.seen <= self.n { 1.0 } else { 1.0 - 1.0 / self.n as f64 };
        self.range = self.range * kept + range;
        self.plus = self.plus * kept + plus;
        self.minus = self.minus * kept + minus;
        if self.seen < self.n {
            return MISSING;
        }
        let share = |part: f64| if self.range == 0.0 { 0.0 } else { 100.0 * part / self.range };
        let (plus, minus) = (share(self.plus), share(self.minus));
        let spread = if plus + minus == 0.0 { 0.0 } else { 100.0 * (plus - minus).abs() / (plus + minus) };
        DirectionalAt { plus, minus, average: self.average.step(spread) }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Comoment {
    n: usize,
    seen: usize,
    mean_a: f64,
    mean_b: f64,
    square_a: f64,
    square_b: f64,
    cross: f64,
    flat_a: Flat,
    flat_b: Flat,
}

struct ComomentAt {
    square_a: f64,
    square_b: f64,
    cross: f64,
}

impl Comoment {
    fn new(n: usize) -> Self {
        Comoment { n, seen: 0, mean_a: 0.0, mean_b: 0.0, square_a: 0.0, square_b: 0.0, cross: 0.0, flat_a: Flat::default(), flat_b: Flat::default() }
    }

    fn step(&mut self, a: &[f64], b: &[f64], t: usize) -> Option<ComomentAt> {
        let n = self.n;
        let (flat_a, flat_b) = (self.flat_a.step(a, t, n), self.flat_b.step(b, t, n));
        if a[t].is_nan() || b[t].is_nan() {
            self.seen = 0;
            return None;
        }
        self.seen += 1;
        if self.seen < n {
            return None;
        }
        let nf = n as f64;
        if n <= EXACT_WINDOW || (self.seen - n).is_multiple_of(n) {
            let (a, b) = (&a[t + 1 - n..=t], &b[t + 1 - n..=t]);
            self.mean_a = a.iter().sum::<f64>() / nf;
            self.mean_b = b.iter().sum::<f64>() / nf;
            self.square_a = a.iter().map(|v| (v - self.mean_a).powi(2)).sum();
            self.square_b = b.iter().map(|v| (v - self.mean_b).powi(2)).sum();
            self.cross = a.iter().zip(b).map(|(x, y)| (x - self.mean_a) * (y - self.mean_b)).sum();
        } else {
            let (new_a, old_a, new_b, old_b) = (a[t], a[t - n], b[t], b[t - n]);
            let (next_a, next_b) = (self.mean_a + (new_a - old_a) / nf, self.mean_b + (new_b - old_b) / nf);
            self.square_a += (new_a - old_a) * (new_a - next_a + old_a - self.mean_a);
            self.square_b += (new_b - old_b) * (new_b - next_b + old_b - self.mean_b);
            self.cross += (new_a - self.mean_a) * (new_b - self.mean_b) - (old_a - self.mean_a) * (old_b - self.mean_b) - (new_a - old_a) * (new_b - old_b) / nf;
            (self.mean_a, self.mean_b) = (next_a, next_b);
        }
        let square_a = if flat_a { 0.0 } else { sum_of_squares(self.square_a) };
        let square_b = if flat_b { 0.0 } else { sum_of_squares(self.square_b) };
        Some(ComomentAt { square_a, square_b, cross: self.cross })
    }
}

#[derive(Debug, Clone, Copy)]
struct Levels {
    busiest: f64,
    high: f64,
    low: f64,
}

impl Levels {
    fn line(self, builtin: Builtin) -> f64 {
        match builtin {
            Builtin::VaHigh => self.high,
            Builtin::VaLow => self.low,
            _ => self.busiest,
        }
    }
}

fn profile(feed: &Feed, n: usize, t: usize) -> Option<Levels> {
    let from = (t + 1).checked_sub(n)?;
    let (high, low, volume) = (&feed.high[from..=t], &feed.low[from..=t], &feed.volume[from..=t]);
    if [high, low, volume].iter().any(|column| column.iter().any(|v| v.is_nan())) || volume.iter().sum::<f64>() == 0.0 {
        return None;
    }
    let top = high.iter().copied().fold(f64::MIN, f64::max);
    let bottom = low.iter().copied().fold(f64::MAX, f64::min);
    if top == bottom {
        return Some(Levels { busiest: top, high: top, low: top });
    }
    let width = (top - bottom) / PROFILE_BINS as f64;
    let bin = |price: f64| (((price - bottom) * PROFILE_BINS as f64 / (top - bottom)) as usize).min(PROFILE_BINS - 1);
    let edges: [f64; PROFILE_BINS + 1] = std::array::from_fn(|i| if i == PROFILE_BINS { top } else { bottom + i as f64 * width });
    let mut bins = [0.0; PROFILE_BINS];
    for ((&high, &low), &volume) in high.iter().zip(low).zip(volume) {
        if high == low {
            bins[bin(low)] += volume;
            continue;
        }
        let (first, last) = (bin(low), bin(high));
        let range = high - low;
        for (held, edge) in bins.iter_mut().zip(edges.windows(2)).take(last + 1).skip(first) {
            let from = if edge[0] > low { edge[0] } else { low };
            let to = if edge[1] < high { edge[1] } else { high };
            let shared = if to - from > 0.0 { to - from } else { 0.0 };
            *held += volume * shared / range;
        }
    }
    let more = |a: f64, b: f64| a > b * (1.0 + PROFILE_TIE);
    let busiest = (1..PROFILE_BINS).fold(0, |best, i| if more(bins[i], bins[best]) { i } else { best });
    let wanted = bins.iter().sum::<f64>() * VALUE_AREA * (1.0 - PROFILE_TIE);
    let (mut first, mut last, mut held) = (busiest, busiest, bins[busiest]);
    while held < wanted && (first > 0 || last + 1 < PROFILE_BINS) {
        let below = first.checked_sub(1).map(|i| bins[i]);
        let above = bins.get(last + 1).copied();
        match (below, above) {
            (Some(below), Some(above)) if more(below, above) => {
                first -= 1;
                held += below;
            }
            (_, Some(above)) => {
                last += 1;
                held += above;
            }
            (Some(below), None) => {
                first -= 1;
                held += below;
            }
            (None, None) => break,
        }
    }
    Some(Levels { busiest: bottom + (busiest as f64 + 0.5) * width, high: edges[last + 1], low: edges[first] })
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Bands {
    lower: f64,
    upper: f64,
    up: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct Supertrend {
    range: Recursive,
    factor: f64,
    previous_close: f64,
    bands: Option<Bands>,
}

impl Supertrend {
    fn new(n: usize, factor: f64) -> Self {
        Supertrend { range: Recursive::wilder(n), factor, previous_close: NAN, bands: None }
    }

    #[inline(never)]
    fn step(&mut self, high: f64, low: f64, close: f64) -> Option<Bands> {
        if high.is_nan() || low.is_nan() || close.is_nan() {
            return None;
        }
        let previous = std::mem::replace(&mut self.previous_close, close);
        let spread = (high - low).max((high - previous).abs()).max((low - previous).abs());
        let width = self.factor * self.range.step(spread);
        if width.is_nan() {
            return None;
        }
        let middle = (high + low) / 2.0;
        let (lower, upper) = (middle - width, middle + width);
        let next = match self.bands {
            None => Bands { lower, upper, up: false },
            Some(held) => {
                let lower = if lower > held.lower || previous < held.lower { lower } else { held.lower };
                let upper = if upper < held.upper || previous > held.upper { upper } else { held.upper };
                let up = if held.up { close >= lower } else { close > upper };
                Bands { lower, upper, up }
            }
        };
        self.bands = Some(next);
        Some(next)
    }
}

#[derive(Debug, Clone, Copy)]
struct Extent {
    high: f64,
    low: f64,
    close: f64,
}

#[derive(Debug, Clone, Copy)]
struct Stop {
    level: f64,
    extreme: f64,
    speed: f64,
    up: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct Psar {
    start: f64,
    increment: f64,
    limit: f64,
    stop: Option<Stop>,
    last: Option<Extent>,
    before: Option<Extent>,
}

impl Psar {
    fn new([start, increment, limit]: [f64; 3]) -> Self {
        Psar { start, increment, limit, stop: None, last: None, before: None }
    }

    #[inline(never)]
    fn step(&mut self, high: f64, low: f64, close: f64) -> f64 {
        if high.is_nan() || low.is_nan() || close.is_nan() {
            return NAN;
        }
        let now = Extent { high, low, close };
        let Some(last) = self.last else {
            self.last = Some(now);
            return NAN;
        };
        let (mut stop, mut turned) = match self.stop {
            Some(stop) => (stop, false),
            None => {
                let up = close > last.close;
                let (level, extreme) = if up { (last.low, high) } else { (last.high, low) };
                (Stop { level, extreme, speed: self.start, up }, true)
            }
        };
        stop.level += stop.speed * (stop.extreme - stop.level);
        if stop.up && stop.level > low {
            (stop, turned) = (Stop { level: high.max(stop.extreme), extreme: low, speed: self.start, up: false }, true);
        } else if !stop.up && stop.level < high {
            (stop, turned) = (Stop { level: low.min(stop.extreme), extreme: high, speed: self.start, up: true }, true);
        }
        let reached = if stop.up { high } else { low };
        if !turned && (if stop.up { reached > stop.extreme } else { reached < stop.extreme }) {
            stop.extreme = reached;
            stop.speed = (stop.speed + self.increment).min(self.limit);
        }
        for earlier in [Some(last), self.before].into_iter().flatten() {
            stop.level = if stop.up { stop.level.min(earlier.low) } else { stop.level.max(earlier.high) };
        }
        (self.stop, self.before, self.last) = (Some(stop), self.last, Some(now));
        stop.level
    }
}

#[derive(Debug, Clone)]
pub(crate) enum Study {
    DayTotal(Running),
    SinceTotal(Option<Running>),
    Balance(Running),
    MoneyFlow(Portion, Portion),
    VolumeAverage(Rolling, Portion),
    Commodity(usize, Flat),
    Williams(Extreme, Extreme),
    Directional(Directional),
    Keltner(Recursive, Recursive, f64),
    Donchian(Extreme, Extreme),
    Candle,
    Standard(Rolling, Deviation, usize, Flat),
    Correlation(Comoment),
    Beta(Comoment),
    Profile(usize),
    Supertrend(Supertrend),
    Psar(Psar),
}

impl Study {
    pub(crate) fn new(builtin: Builtin, n: usize, factors: [f64; 3]) -> Option<Study> {
        let extremes = || (Extreme::new(n, Side::Highest), Extreme::new(n, Side::Lowest));
        Some(match builtin {
            Builtin::CumDay => Study::DayTotal(Running::default()),
            Builtin::Since => Study::SinceTotal(None),
            Builtin::Obv => Study::Balance(Running::default()),
            Builtin::Mfi => Study::MoneyFlow(Portion::new(n), Portion::new(n)),
            Builtin::VwapN => Study::VolumeAverage(Rolling::new(n), Portion::new(n)),
            Builtin::Cci => Study::Commodity(n, Flat::default()),
            Builtin::WilliamsR => {
                let (high, low) = extremes();
                Study::Williams(high, low)
            }
            Builtin::Adx | Builtin::DiPlus | Builtin::DiMinus => Study::Directional(Directional::new(n)),
            Builtin::KeltnerUpper | Builtin::KeltnerMid | Builtin::KeltnerLower => Study::Keltner(Recursive::exponential(n), Recursive::wilder(n), factors[0]),
            Builtin::DonchianUpper | Builtin::DonchianMid | Builtin::DonchianLower => {
                let (high, low) = extremes();
                Study::Donchian(high, low)
            }
            Builtin::GapUp | Builtin::GapDown | Builtin::Body | Builtin::UpperWick | Builtin::LowerWick => Study::Candle,
            Builtin::Zscore => Study::Standard(Rolling::new(n), Deviation::new(n), n, Flat::default()),
            Builtin::Correlation => Study::Correlation(Comoment::new(n)),
            Builtin::Beta => Study::Beta(Comoment::new(n)),
            Builtin::Poc | Builtin::VaHigh | Builtin::VaLow => Study::Profile(n),
            Builtin::Supertrend | Builtin::SupertrendUp => Study::Supertrend(Supertrend::new(n, factors[0])),
            Builtin::Psar => Study::Psar(Psar::new(factors)),
            _ => return None,
        })
    }

    pub(crate) fn step(&mut self, builtin: Builtin, feed: &Feed, t: usize, fast: &mut Vec<f64>, slow: &mut Vec<f64>) -> f64 {
        let (open, high, low, close) = (feed.open, feed.high, feed.low, feed.close);
        match self {
            Study::DayTotal(total) => {
                if feed.starts_day(t) {
                    *total = Running::default();
                }
                total.step(feed.a[t])
            }
            Study::SinceTotal(total) => {
                if feed.a[t] != 0.0 {
                    *total = Some(Running::default());
                }
                total.as_mut().map_or(NAN, |total| total.step(feed.b[t]))
            }
            Study::Balance(total) => {
                let change = close[t] - close[t.saturating_sub(1)];
                let flow = if change > 0.0 { feed.volume[t] } else if change < 0.0 { -feed.volume[t] } else { change };
                total.step(flow)
            }
            Study::MoneyFlow(rising, falling) => {
                let change = if t == 0 { NAN } else { feed.typical(t) - feed.typical(t - 1) };
                let flow = feed.typical(t) * feed.volume[t];
                fast.push(if change.is_nan() { NAN } else if change > 0.0 { flow } else { 0.0 });
                slow.push(if change.is_nan() { NAN } else if change < 0.0 { flow } else { 0.0 });
                let (up, down) = (rising.step(fast, t), falling.step(slow, t));
                if down == 0.0 && up > 0.0 { 100.0 } else { balance(up, up + down) }
            }
            Study::VolumeAverage(amount, volume) => {
                fast.push(feed.typical(t) * feed.volume[t]);
                slow.push(feed.volume[t]);
                let (amount, volume) = (amount.sum(fast, t), volume.step(slow, t));
                finite_or_nan(amount / volume)
            }
            Study::Commodity(n, flat) => {
                let n = *n;
                fast.push(feed.typical(t));
                let still = flat.step(fast, t, n);
                if t + 1 < n {
                    return NAN;
                }
                let window = &fast[t + 1 - n..=t];
                let mean = window.iter().sum::<f64>() / n as f64;
                let deviation = window.iter().map(|v| (v - mean).abs()).sum::<f64>() / n as f64;
                if still || deviation == 0.0 { 0.0 } else { (fast[t] - mean) / (0.015 * deviation) }
            }
            Study::Williams(highest, lowest) => {
                let (top, bottom) = (highest.step(high, t), lowest.step(low, t));
                balance(close[t] - bottom, top - bottom) - 100.0
            }
            Study::Directional(directional) => directional.step(feed, t).line(builtin),
            Study::Keltner(middle, range, factor) => {
                let (middle, range) = (middle.step(close[t]), range.step(true_range_at(high, low, close, t)));
                match builtin {
                    Builtin::KeltnerUpper => middle + *factor * range,
                    Builtin::KeltnerLower => middle - *factor * range,
                    _ => middle,
                }
            }
            Study::Donchian(highest, lowest) => {
                let (top, bottom) = (highest.step(high, t), lowest.step(low, t));
                match builtin {
                    Builtin::DonchianUpper => top,
                    Builtin::DonchianLower => bottom,
                    _ => (top + bottom) / 2.0,
                }
            }
            Study::Candle => match builtin {
                Builtin::GapUp => f64::from(u8::from(t > 0 && open[t] > high[t - 1])),
                Builtin::GapDown => f64::from(u8::from(t > 0 && open[t] < low[t - 1])),
                Builtin::Body => (close[t] - open[t]).abs(),
                Builtin::UpperWick => high[t] - nan_max(open[t], close[t]),
                _ => nan_min(open[t], close[t]) - low[t],
            },
            Study::Standard(mean, spread, n, flat) => {
                let still = flat.step(feed.a, t, *n);
                let (mean, spread) = (mean.mean(feed.a, t), spread.step(feed.a, t));
                if mean.is_nan() {
                    NAN
                } else if still || spread == 0.0 {
                    0.0
                } else {
                    (feed.a[t] - mean) / spread
                }
            }
            Study::Correlation(comoment) => comoment.step(feed.a, feed.b, t).map_or(NAN, |at| finite_or_nan(at.cross / finite_or_nan(at.square_a * at.square_b).sqrt()).clamp(-1.0, 1.0)),
            Study::Beta(comoment) => {
                fast.push(if t == 0 { NAN } else { pct_change_at(feed.a, 1, t) });
                slow.push(if t == 0 { NAN } else { pct_change_at(feed.b, 1, t) });
                comoment.step(fast, slow, t).map_or(NAN, |at| finite_or_nan(at.cross / at.square_b))
            }
            Study::Profile(n) => profile(feed, *n, t).map_or(NAN, |levels| levels.line(builtin)),
            Study::Supertrend(trend) => {
                let at = trend.step(high[t], low[t], close[t]);
                match builtin {
                    Builtin::SupertrendUp => f64::from(u8::from(at.is_some_and(|bands| bands.up))),
                    _ => at.map_or(NAN, |bands| if bands.up { bands.lower } else { bands.upper }),
                }
            }
            Study::Psar(psar) => psar.step(high[t], low[t], close[t]),
        }
    }
}
