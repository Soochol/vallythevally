#![allow(dead_code)]

use script::exec::{Bars, Column, Evaluation};
use script::plan::Plan;
use script::program::Action;

pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

#[derive(Debug, Clone)]
pub struct Synthetic {
    pub t: Vec<i64>,
    pub open: Vec<f64>,
    pub high: Vec<f64>,
    pub low: Vec<f64>,
    pub close: Vec<f64>,
    pub volume: Vec<f64>,
    pub value: Vec<f64>,
}

impl Synthetic {
    pub fn new(len: usize, seed: u64) -> Self {
        let mut rng = Rng(seed | 1);
        let mut bars = Synthetic { t: Vec::new(), open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new() };
        let mut price = 10_000.0;
        for i in 0..len {
            bars.push(i, &mut price, &mut rng);
        }
        bars
    }

    fn push(&mut self, i: usize, price: &mut f64, rng: &mut Rng) {
        let open = *price * (1.0 + (rng.unit() - 0.5) * 0.02);
        let close = (open * (1.0 + (rng.unit() - 0.5) * 0.06)).max(100.0);
        let high = open.max(close) * (1.0 + rng.unit() * 0.02);
        let low = open.min(close) * (1.0 - rng.unit() * 0.02);
        let volume = if rng.unit() < 0.03 { 0.0 } else { (rng.unit() * 1_000_000.0).floor() };
        *price = close;
        let at = self.t.len();
        if at > i {
            self.t[i] = i as i64;
            self.open[i] = open;
            self.high[i] = high;
            self.low[i] = low;
            self.close[i] = close;
            self.volume[i] = volume;
            self.value[i] = close * volume;
        } else {
            self.t.push(i as i64);
            self.open.push(open);
            self.high.push(high);
            self.low.push(low);
            self.close.push(close);
            self.volume.push(volume);
            self.value.push(close * volume);
        }
    }

    pub fn with_new_future(&self, keep: usize, seed: u64) -> Synthetic {
        let mut next = self.clone();
        let mut rng = Rng(seed | 1);
        let mut price = self.close[keep.saturating_sub(1)];
        for i in keep..self.t.len() {
            next.push(i, &mut price, &mut rng);
        }
        next
    }

    pub fn bars(&self) -> Bars<'_> {
        Bars::new(&self.open, &self.high, &self.low, &self.close, &self.volume, &self.value).unwrap()
    }

    pub fn columns(&self) -> indicators::Columns<'_> {
        indicators::Columns::new(&self.t, &self.open, &self.high, &self.low, &self.close, &self.volume).unwrap()
    }
}

pub fn plotted(source: &str) -> (script::Program, script::graph::ExprId) {
    let program = super::compiled(source);
    let id = program
        .actions
        .iter()
        .find_map(|a| match &a.action {
            Action::Plot { value, .. } => Some(*value),
            _ => None,
        })
        .expect("plot");
    (program, id)
}

pub fn series(expr: &str, bars: &Synthetic) -> Vec<f64> {
    let (program, id) = plotted(&format!("plot({expr}, \"p\")\nbuy(when=close > 0)\n"));
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    evaluation.run().unwrap();
    match evaluation.column(id) {
        Some(Column::Series(values)) => values.clone(),
        other => panic!("{expr}: 숫자 계열이 아닙니다: {other:?}"),
    }
}

pub fn condition(expr: &str, bars: &Synthetic) -> Vec<bool> {
    let program = super::compiled(&format!("buy(when={expr})\n"));
    let Some(Action::Buy { when, .. }) = program.buy() else { panic!() };
    let plan = Plan::new(&program);
    let mut evaluation = Evaluation::new(&program, &plan, bars.bars());
    evaluation.run().unwrap();
    match evaluation.column(*when) {
        Some(Column::Condition(values)) => values.clone(),
        other => panic!("{expr}: 참거짓 계열이 아닙니다: {other:?}"),
    }
}

pub fn assert_close(name: &str, ours: &[f64], reference: &[f64], tolerance: f64) {
    assert_eq!(ours.len(), reference.len(), "{name}: 길이");
    for (t, (a, b)) in ours.iter().zip(reference).enumerate() {
        let same = (a.is_nan() && b.is_nan()) || (a - b).abs() <= tolerance * b.abs().max(1.0);
        assert!(same, "{name}: {t}번째 봉 {a} != {b}");
    }
}

pub fn assert_exact(name: &str, ours: &[f64], reference: &[f64]) {
    assert_eq!(ours.len(), reference.len(), "{name}: 길이");
    for (t, (a, b)) in ours.iter().zip(reference).enumerate() {
        assert!((a.is_nan() && b.is_nan()) || a.to_bits() == b.to_bits(), "{name}: {t}번째 봉 {a} != {b}");
    }
}
