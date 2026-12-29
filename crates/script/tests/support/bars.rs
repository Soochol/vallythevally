#![allow(dead_code)]

use script::builtins::Builtin;
use script::exec::{Bars, Column, Evaluation};
use script::plan::Plan;
use script::program::Action;
use script::stream::{Bar, IndicatorRun, Materials};
use script::Indicator;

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

    pub fn spaced(mut self, seconds: i64) -> Self {
        self.t.iter_mut().for_each(|t| *t *= seconds);
        self
    }

    pub fn korean_days(&self) -> Vec<u32> {
        self.t.iter().map(|t| (t + 9 * 3600).div_euclid(86_400) as u32).collect()
    }

    pub fn bars(&self) -> Bars<'_> {
        Bars::new(&self.open, &self.high, &self.low, &self.close, &self.volume, &self.value).unwrap()
    }

    pub fn columns(&self) -> indicators::Columns<'_> {
        indicators::Columns::new(&self.t, &self.open, &self.high, &self.low, &self.close, &self.volume).unwrap()
    }
}

pub fn every_function() -> Vec<String> {
    Builtin::all()
        .filter(|b| !b.is_cross_sectional())
        .map(|b| {
            let name = b.name();
            match b {
                Builtin::TrueRange | Builtin::StochK | Builtin::StochD | Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanA | Builtin::IchimokuSpanB | Builtin::Atr => format!("{name}()"),
                Builtin::Obv | Builtin::Mfi | Builtin::VwapN | Builtin::Cci | Builtin::WilliamsR | Builtin::Adx | Builtin::DiPlus | Builtin::DiMinus => format!("{name}()"),
                Builtin::KeltnerUpper | Builtin::KeltnerMid | Builtin::KeltnerLower | Builtin::DonchianUpper | Builtin::DonchianMid | Builtin::DonchianLower => format!("{name}()"),
                Builtin::GapUp | Builtin::GapDown | Builtin::Body | Builtin::UpperWick | Builtin::LowerWick => format!("{name}()"),
                Builtin::Poc | Builtin::VaHigh | Builtin::VaLow | Builtin::Supertrend | Builtin::SupertrendUp | Builtin::Psar => format!("{name}()"),
                Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist | Builtin::Abs | Builtin::Log | Builtin::Sqrt | Builtin::Round | Builtin::Cum | Builtin::CumDay | Builtin::Zscore | Builtin::Rsi | Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => format!("{name}(close)"),
                Builtin::CrossUp | Builtin::CrossDown | Builtin::Min | Builtin::Max => format!("{name}(sma(close, 5), sma(close, 20))"),
                Builtin::Since => "since(close > open, volume)".to_string(),
                Builtin::Correlation | Builtin::Beta => format!("{name}(close, open, 10)"),
                Builtin::Count => "count(close > open, 10)".to_string(),
                Builtin::BarsSince => "bars_since(volume == 0)".to_string(),
                Builtin::Defined => "defined(sma(close, 30))".to_string(),
                Builtin::Rising | Builtin::Falling => format!("{name}(close, 2)"),
                _ => format!("{name}(close, 10)"),
            }
        })
        .collect()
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
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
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
    let mut evaluation = Evaluation::new(&program.graph, &program.params, &plan, bars.bars());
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

pub fn drawn(source: &str) -> Indicator {
    match script::compile_indicator(source) {
        Ok(indicator) => indicator,
        Err(errors) => panic!("컴파일 실패:\n{}\n---\n{source}", super::render(&errors)),
    }
}

pub fn flat_bar(t: f64, price: f64, volume: f64) -> Bar {
    Bar { t, open: price, high: price, low: price, close: price, volume, value: f64::NAN, materials: Materials::default() }
}

pub fn chart_bar(bars: &Synthetic, i: usize) -> Bar {
    Bar { t: bars.t[i] as f64, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i], volume: bars.volume[i], value: bars.value[i], materials: Materials::default() }
}

pub fn drawn_lines(source: &str, bars: impl IntoIterator<Item = Bar>) -> Vec<Vec<f64>> {
    let run = IndicatorRun::new(drawn(source), &[], bars).unwrap();
    let count = run.indicator().outputs().len();
    (0..count).map(|i| run.line(i).unwrap().to_vec()).collect()
}
