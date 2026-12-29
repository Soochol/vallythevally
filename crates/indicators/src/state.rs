use std::collections::VecDeque;
const NAN: f64 = f64::NAN;

use crate::engine::BarInput;
use crate::spec::{MaMethod, Spec};

pub(crate) const MAX_LINES: usize = 5;
pub(crate) type Values = [f64; MAX_LINES];

fn values(head: &[f64]) -> Values {
    let mut out = [NAN; MAX_LINES];
    out[..head.len()].copy_from_slice(head);
    out
}

fn on_defined(x: f64, step: impl FnOnce(f64) -> f64) -> f64 {
    if x.is_nan() { NAN } else { step(x) }
}

#[derive(Debug, Clone)]
struct Window {
    len: usize,
    buf: VecDeque<f64>,
}

impl Window {
    fn new(len: u16) -> Self {
        let len = usize::from(len);
        Window { len, buf: VecDeque::with_capacity(len + 1) }
    }

    fn copy_from(&mut self, source: &Self) {
        self.len = source.len;
        self.buf.clone_from(&source.buf);
    }

    fn push(&mut self, x: f64) -> bool {
        self.buf.push_back(x);
        if self.buf.len() > self.len {
            self.buf.pop_front();
        }
        self.is_full()
    }

    fn is_full(&self) -> bool {
        self.buf.len() == self.len
    }

    fn mean(&self) -> f64 {
        self.buf.iter().sum::<f64>() / self.len as f64
    }

    fn max(&self) -> f64 {
        self.buf.iter().copied().fold(f64::NEG_INFINITY, f64::max)
    }

    fn min(&self) -> f64 {
        self.buf.iter().copied().fold(f64::INFINITY, f64::min)
    }

    fn heap_bytes(&self) -> usize {
        self.buf.capacity() * size_of::<f64>()
    }
}

#[derive(Debug, Clone)]
struct Sma(Window);

impl Sma {
    fn new(period: u16) -> Self {
        Sma(Window::new(period))
    }

    fn copy_from(&mut self, source: &Self) {
        self.0.copy_from(&source.0);
    }

    fn step(&mut self, x: f64) -> f64 {
        if self.0.push(x) { self.0.mean() } else { NAN }
    }

    fn heap_bytes(&self) -> usize {
        self.0.heap_bytes()
    }
}

#[derive(Debug, Clone)]
enum EmaPhase {
    Seed(Sma),
    Ready(f64),
}

#[derive(Debug, Clone)]
struct Ema {
    alpha: f64,
    phase: EmaPhase,
}

impl Ema {
    fn new(period: u16) -> Self {
        Ema { alpha: 2.0 / (f64::from(period) + 1.0), phase: EmaPhase::Seed(Sma::new(period)) }
    }

    fn copy_from(&mut self, source: &Self) {
        self.alpha = source.alpha;
        match (&mut self.phase, &source.phase) {
            (EmaPhase::Seed(dst), EmaPhase::Seed(src)) => dst.copy_from(src),
            _ => self.phase = source.phase.clone(),
        }
    }

    fn step(&mut self, x: f64) -> f64 {
        match &mut self.phase {
            EmaPhase::Ready(prev) => {
                let next = self.alpha * x + (1.0 - self.alpha) * *prev;
                *prev = next;
                next
            }
            EmaPhase::Seed(seed) => {
                let next = seed.step(x);
                if !next.is_nan() {
                    self.phase = EmaPhase::Ready(next);
                }
                next
            }
        }
    }

    fn heap_bytes(&self) -> usize {
        match &self.phase {
            EmaPhase::Seed(seed) => seed.heap_bytes(),
            EmaPhase::Ready(_) => 0,
        }
    }
}

#[derive(Debug, Clone)]
struct Midpoint {
    high: Window,
    low: Window,
}

impl Midpoint {
    fn new(period: u16) -> Self {
        Midpoint { high: Window::new(period), low: Window::new(period) }
    }

    fn copy_from(&mut self, source: &Self) {
        self.high.copy_from(&source.high);
        self.low.copy_from(&source.low);
    }

    fn step(&mut self, bar: &BarInput) -> f64 {
        self.high.push(bar.high);
        if self.low.push(bar.low) { (self.high.max() + self.low.min()) / 2.0 } else { NAN }
    }

    fn heap_bytes(&self) -> usize {
        self.high.heap_bytes() + self.low.heap_bytes()
    }
}

#[derive(Debug, Clone)]
enum Average {
    Sma(Sma),
    Ema(Ema),
}

#[derive(Debug, Clone)]
struct Wilder {
    period: f64,
    prev_close: Option<f64>,
    seen: usize,
    gain: f64,
    loss: f64,
}

impl Wilder {
    fn step(&mut self, close: f64) -> f64 {
        let Some(prev) = self.prev_close.replace(close) else { return NAN };
        let change = close - prev;
        let (gain, loss) = (change.max(0.0), (-change).max(0.0));
        let n = self.period;
        self.seen += 1;
        if (self.seen as f64) < n {
            self.gain += gain;
            self.loss += loss;
            return NAN;
        }
        if self.seen as f64 == n {
            self.gain = (self.gain + gain) / n;
            self.loss = (self.loss + loss) / n;
        } else {
            self.gain = (self.gain * (n - 1.0) + gain) / n;
            self.loss = (self.loss * (n - 1.0) + loss) / n;
        }
        balance(self.gain, self.gain + self.loss)
    }
}

fn balance(part: f64, whole: f64) -> f64 {
    if whole == 0.0 { 50.0 } else { 100.0 * part / whole }
}

#[derive(Debug, Clone)]
pub(crate) struct State(Kind);

#[derive(Debug, Clone)]
enum Kind {
    Ma(Average),
    Bollinger { window: Window, k: f64 },
    Ichimoku { conversion: Midpoint, base: Midpoint, span_b: Midpoint },
    Volume { ma: Option<Sma> },
    TradedValue { ma: Option<Sma> },
    Rsi { rsi: Wilder, signal: Option<Sma> },
    Macd { fast: Ema, slow: Ema, signal: Ema },
    StochSlow { high: Window, low: Window, smooth: Sma, d: Sma },
}

impl State {
    pub(crate) fn new(spec: &Spec) -> Self {
        State(match *spec {
            Spec::Ma { method: MaMethod::Sma, period } => Kind::Ma(Average::Sma(Sma::new(period))),
            Spec::Ma { method: MaMethod::Ema, period } => Kind::Ma(Average::Ema(Ema::new(period))),
            Spec::Bollinger { period, k } => Kind::Bollinger { window: Window::new(period), k },
            Spec::Ichimoku { conversion, base, span_b, .. } => Kind::Ichimoku {
                conversion: Midpoint::new(conversion),
                base: Midpoint::new(base),
                span_b: Midpoint::new(span_b),
            },
            Spec::Volume { ma_period } => Kind::Volume { ma: ma_period.map(Sma::new) },
            Spec::TradedValue { ma_period } => Kind::TradedValue { ma: ma_period.map(Sma::new) },
            Spec::Rsi { period, signal } => Kind::Rsi {
                rsi: Wilder { period: f64::from(period), prev_close: None, seen: 0, gain: 0.0, loss: 0.0 },
                signal: signal.map(Sma::new),
            },
            Spec::Macd { fast, slow, signal } => {
                Kind::Macd { fast: Ema::new(fast), slow: Ema::new(slow), signal: Ema::new(signal) }
            }
            Spec::StochSlow { k, d, smooth } => {
                Kind::StochSlow { high: Window::new(k), low: Window::new(k), smooth: Sma::new(smooth), d: Sma::new(d) }
            }
        })
    }

    pub(crate) fn step(&mut self, bar: &BarInput) -> Values {
        match &mut self.0 {
            Kind::Ma(Average::Sma(sma)) => values(&[sma.step(bar.close)]),
            Kind::Ma(Average::Ema(ema)) => values(&[ema.step(bar.close)]),
            Kind::Bollinger { window, k } => {
                if !window.push(bar.close) {
                    return values(&[]);
                }
                let mean = window.mean();
                let variance = window.buf.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / window.len as f64;
                let band = *k * variance.sqrt();
                values(&[mean + band, mean, mean - band])
            }
            Kind::Ichimoku { conversion, base, span_b } => {
                let (c, b) = (conversion.step(bar), base.step(bar));
                values(&[c, b, (c + b) / 2.0, span_b.step(bar), bar.close])
            }
            Kind::Volume { ma: None } => values(&[bar.volume]),
            Kind::Volume { ma: Some(ma) } => values(&[bar.volume, ma.step(bar.volume)]),
            Kind::TradedValue { ma: None } => values(&[bar.traded_value]),
            Kind::TradedValue { ma: Some(ma) } => values(&[bar.traded_value, on_defined(bar.traded_value, |v| ma.step(v))]),
            Kind::Rsi { rsi, signal } => {
                let r = rsi.step(bar.close);
                match signal {
                    None => values(&[r]),
                    Some(signal) => values(&[r, on_defined(r, |r| signal.step(r))]),
                }
            }
            Kind::Macd { fast, slow, signal } => {
                let macd = fast.step(bar.close) - slow.step(bar.close);
                let sig = on_defined(macd, |m| signal.step(m));
                values(&[macd, sig, macd - sig])
            }
            Kind::StochSlow { high, low, smooth, d } => {
                high.push(bar.high);
                if !low.push(bar.low) {
                    return values(&[]);
                }
                let (hh, ll) = (high.max(), low.min());
                let k = on_defined(balance(bar.close - ll, hh - ll), |fast| smooth.step(fast));
                values(&[k, on_defined(k, |k| d.step(k))])
            }
        }
    }

    pub(crate) fn copy_from(&mut self, source: &Self) {
        match (&mut self.0, &source.0) {
            (Kind::Ma(Average::Sma(d)), Kind::Ma(Average::Sma(s))) => d.copy_from(s),
            (Kind::Ma(Average::Ema(d)), Kind::Ma(Average::Ema(s))) => d.copy_from(s),
            (Kind::Bollinger { window: dw, k: dk }, Kind::Bollinger { window: sw, k: sk }) => {
                dw.copy_from(sw);
                *dk = *sk;
            }
            (
                Kind::Ichimoku { conversion: dc, base: db, span_b: ds },
                Kind::Ichimoku { conversion: sc, base: sb, span_b: ss },
            ) => {
                dc.copy_from(sc);
                db.copy_from(sb);
                ds.copy_from(ss);
            }
            (Kind::Volume { ma: Some(d) }, Kind::Volume { ma: Some(s) })
            | (Kind::TradedValue { ma: Some(d) }, Kind::TradedValue { ma: Some(s) }) => d.copy_from(s),
            (Kind::Rsi { rsi: dr, signal: Some(ds) }, Kind::Rsi { rsi: sr, signal: Some(ss) }) => {
                *dr = sr.clone();
                ds.copy_from(ss);
            }
            (Kind::Macd { fast: df, slow: dl, signal: ds }, Kind::Macd { fast: sf, slow: sl, signal: ss }) => {
                df.copy_from(sf);
                dl.copy_from(sl);
                ds.copy_from(ss);
            }
            (
                Kind::StochSlow { high: dh, low: dl, smooth: ds, d: dd },
                Kind::StochSlow { high: sh, low: sl, smooth: ss, d: sd },
            ) => {
                dh.copy_from(sh);
                dl.copy_from(sl);
                ds.copy_from(ss);
                dd.copy_from(sd);
            }
            _ => *self = source.clone(),
        }
    }

    pub(crate) fn heap_bytes(&self) -> usize {
        match &self.0 {
            Kind::Ma(Average::Sma(sma)) => sma.heap_bytes(),
            Kind::Ma(Average::Ema(ema)) => ema.heap_bytes(),
            Kind::Bollinger { window, .. } => window.heap_bytes(),
            Kind::Ichimoku { conversion, base, span_b } => {
                conversion.heap_bytes() + base.heap_bytes() + span_b.heap_bytes()
            }
            Kind::Volume { ma } | Kind::TradedValue { ma } => ma.as_ref().map_or(0, Sma::heap_bytes),
            Kind::Rsi { signal, .. } => signal.as_ref().map_or(0, Sma::heap_bytes),
            Kind::Macd { fast, slow, signal } => fast.heap_bytes() + slow.heap_bytes() + signal.heap_bytes(),
            Kind::StochSlow { high, low, smooth, d } => {
                high.heap_bytes() + low.heap_bytes() + smooth.heap_bytes() + d.heap_bytes()
            }
        }
    }
}
