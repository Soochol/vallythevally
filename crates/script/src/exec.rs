use std::borrow::Cow;
use std::fmt;

use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
use crate::graph::{ExprId, Node, ParamId, Ty, arith};
use crate::kernels as k;
use crate::limits;
use crate::plan::Plan;
use crate::program::Program;

#[derive(Debug, Clone, PartialEq)]
pub enum Column {
    Number(f64),
    Bool(bool),
    Series(Vec<f64>),
    Condition(Vec<bool>),
}

#[derive(Debug, Clone, Copy)]
pub struct Bars<'a> {
    open: &'a [f64],
    high: &'a [f64],
    low: &'a [f64],
    close: &'a [f64],
    volume: &'a [f64],
    value: &'a [f64],
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExecError {
    LengthMismatch { field: &'static str, len: usize, expected: usize },
    BadLength { function: &'static str, value: f64 },
    ParamOutOfRange { param: ParamId, value: f64, low: f64, high: f64 },
    UnknownParam(ParamId),
}

impl fmt::Display for ExecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ExecError::LengthMismatch { field, len, expected } => write!(f, "봉 열 `{field}`의 길이가 {len}인데 {expected}이어야 합니다."),
            ExecError::BadLength { function, value } => write!(f, "`{function}`의 봉 수는 1 이상 {} 이하의 정수여야 합니다: {value}", limits::LENGTH_MAX),
            ExecError::ParamOutOfRange { param, value, low, high } => write!(f, "`param` {}의 값 {value}이 최소 {low}과 최대 {high} 사이가 아닙니다.", param.0),
            ExecError::UnknownParam(param) => write!(f, "`param` {}이 없습니다.", param.0),
        }
    }
}

impl std::error::Error for ExecError {}

impl<'a> Bars<'a> {
    pub fn new(open: &'a [f64], high: &'a [f64], low: &'a [f64], close: &'a [f64], volume: &'a [f64], value: &'a [f64]) -> Result<Self, ExecError> {
        let expected = close.len();
        for (field, column) in [("open", open), ("high", high), ("low", low), ("volume", volume), ("value", value)] {
            if column.len() != expected {
                return Err(ExecError::LengthMismatch { field, len: column.len(), expected });
            }
        }
        Ok(Bars { open, high, low, close, volume, value })
    }

    pub fn len(&self) -> usize {
        self.close.len()
    }

    pub fn is_empty(&self) -> bool {
        self.close.is_empty()
    }

    pub fn field(&self, field: SeriesField) -> &'a [f64] {
        match field {
            SeriesField::Open => self.open,
            SeriesField::High => self.high,
            SeriesField::Low => self.low,
            SeriesField::Close => self.close,
            SeriesField::Volume => self.volume,
            SeriesField::Value => self.value,
        }
    }
}

enum Num<'c> {
    Scalar(f64),
    Many(&'c [f64]),
}

enum Truth<'c> {
    Scalar(bool),
    Many(&'c [bool]),
}

impl Num<'_> {
    fn at(&self, t: usize) -> f64 {
        match self {
            Num::Scalar(v) => *v,
            Num::Many(vs) => vs[t],
        }
    }
}

impl Truth<'_> {
    fn at(&self, t: usize) -> bool {
        match self {
            Truth::Scalar(v) => *v,
            Truth::Many(vs) => vs[t],
        }
    }
}

pub struct Evaluation<'p, 'b> {
    program: &'p Program,
    plan: &'p Plan,
    bars: Bars<'b>,
    params: Vec<f64>,
    columns: Vec<Option<Column>>,
}

impl<'p, 'b> Evaluation<'p, 'b> {
    pub fn new(program: &'p Program, plan: &'p Plan, bars: Bars<'b>) -> Self {
        Evaluation { program, plan, bars, params: program.params.iter().map(|p| p.default).collect(), columns: vec![None; program.graph.len()] }
    }

    pub fn params(&self) -> &[f64] {
        &self.params
    }

    pub fn set_param(&mut self, id: ParamId, value: f64) -> Result<(), ExecError> {
        let Some(param) = self.program.params.get(usize::from(id.0)) else { return Err(ExecError::UnknownParam(id)) };
        if !(param.low..=param.high).contains(&value) {
            return Err(ExecError::ParamOutOfRange { param: id, value, low: param.low, high: param.high });
        }
        if self.params[usize::from(id.0)] == value {
            return Ok(());
        }
        self.params[usize::from(id.0)] = value;
        for dependent in self.plan.dependents(id) {
            self.columns[dependent.index()] = None;
        }
        Ok(())
    }

    pub fn run(&mut self) -> Result<usize, ExecError> {
        let mut computed = 0;
        for &id in self.plan.order() {
            if self.columns[id.index()].is_some() {
                continue;
            }
            let column = self.compute(id)?;
            self.columns[id.index()] = Some(column);
            computed += 1;
        }
        Ok(computed)
    }

    pub fn take_column(&mut self, id: ExprId) -> Option<Column> {
        self.columns.get_mut(id.index()).and_then(Option::take)
    }

    pub fn column(&self, id: ExprId) -> Option<&Column> {
        self.columns.get(id.index()).and_then(Option::as_ref)
    }

    fn get(&self, id: ExprId) -> &Column {
        match &self.columns[id.index()] {
            Some(column) => column,
            None => unreachable!("계획 순서는 자식을 먼저 계산한다"),
        }
    }

    fn num(&self, id: ExprId) -> Num<'_> {
        match self.get(id) {
            Column::Number(v) => Num::Scalar(*v),
            Column::Series(vs) => Num::Many(vs),
            Column::Bool(b) => Num::Scalar(f64::from(u8::from(*b))),
            Column::Condition(_) => unreachable!("검사기가 형을 맞춘다"),
        }
    }

    fn truth(&self, id: ExprId) -> Truth<'_> {
        match self.get(id) {
            Column::Bool(b) => Truth::Scalar(*b),
            Column::Condition(vs) => Truth::Many(vs),
            Column::Number(_) | Column::Series(_) => unreachable!("검사기가 형을 맞춘다"),
        }
    }

    fn series(&self, id: ExprId) -> Cow<'_, [f64]> {
        match self.num(id) {
            Num::Many(vs) => Cow::Borrowed(vs),
            Num::Scalar(v) => Cow::Owned(vec![v; self.bars.len()]),
        }
    }

    fn conditions(&self, id: ExprId) -> Cow<'_, [bool]> {
        match self.truth(id) {
            Truth::Many(vs) => Cow::Borrowed(vs),
            Truth::Scalar(v) => Cow::Owned(vec![v; self.bars.len()]),
        }
    }

    fn scalar(&self, id: ExprId) -> f64 {
        match self.num(id) {
            Num::Scalar(v) => v,
            Num::Many(_) => unreachable!("검사기가 숫자 인수를 맞춘다"),
        }
    }

    fn length(&self, id: ExprId, function: &'static str, min: f64) -> Result<usize, ExecError> {
        let value = self.scalar(id);
        if value.fract() != 0.0 || value < min || value > limits::LENGTH_MAX {
            return Err(ExecError::BadLength { function, value });
        }
        Ok(value as usize)
    }

    fn numeric(&self, ty: Ty, f: impl Fn(usize) -> f64, scalar: impl FnOnce() -> f64) -> Column {
        if ty.is_series() { Column::Series((0..self.bars.len()).map(f).collect()) } else { Column::Number(scalar()) }
    }

    fn boolean(&self, ty: Ty, f: impl Fn(usize) -> bool, scalar: impl FnOnce() -> bool) -> Column {
        if ty.is_series() { Column::Condition((0..self.bars.len()).map(f).collect()) } else { Column::Bool(scalar()) }
    }

    fn compute(&self, id: ExprId) -> Result<Column, ExecError> {
        let graph = &self.program.graph;
        let ty = graph.ty(id);
        Ok(match graph.node(id) {
            Node::Number(bits) => Column::Number(f64::from_bits(*bits)),
            Node::Bool(b) => Column::Bool(*b),
            Node::Series(field) => Column::Series(self.bars.field(*field).to_vec()),
            Node::Param(param) => Column::Number(self.params[usize::from(param.0)]),
            Node::Neg(a) => {
                let a = self.num(*a);
                self.numeric(ty, |t| -a.at(t), || -a.at(0))
            }
            Node::Arith(op, a, b) => {
                let (a, b) = (self.num(*a), self.num(*b));
                let op = *op;
                self.numeric(ty, |t| arith_checked(op, a.at(t), b.at(t)), || arith_checked(op, a.at(0), b.at(0)))
            }
            Node::Compare(op, a, b) => {
                let op = *op;
                if graph.ty(*a).is_boolean() {
                    let (a, b) = (self.truth(*a), self.truth(*b));
                    let same = |t: usize| (a.at(t) == b.at(t)) == (op == CompareOp::Eq);
                    self.boolean(ty, same, || same(0))
                } else {
                    let (a, b) = (self.num(*a), self.num(*b));
                    self.boolean(ty, |t| compare(op, a.at(t), b.at(t)), || compare(op, a.at(0), b.at(0)))
                }
            }
            Node::And(a, b) => {
                let (a, b) = (self.truth(*a), self.truth(*b));
                self.boolean(ty, |t| a.at(t) && b.at(t), || a.at(0) && b.at(0))
            }
            Node::Or(a, b) => {
                let (a, b) = (self.truth(*a), self.truth(*b));
                self.boolean(ty, |t| a.at(t) || b.at(t), || a.at(0) || b.at(0))
            }
            Node::Not(a) => {
                let a = self.truth(*a);
                self.boolean(ty, |t| !a.at(t), || !a.at(0))
            }
            Node::Select { test, then, otherwise } => {
                let test = self.truth(*test);
                if ty.is_boolean() {
                    let (a, b) = (self.truth(*then), self.truth(*otherwise));
                    self.boolean(ty, |t| if test.at(t) { a.at(t) } else { b.at(t) }, || if test.at(0) { a.at(0) } else { b.at(0) })
                } else {
                    let (a, b) = (self.num(*then), self.num(*otherwise));
                    self.numeric(ty, |t| if test.at(t) { a.at(t) } else { b.at(t) }, || if test.at(0) { a.at(0) } else { b.at(0) })
                }
            }
            Node::Call(builtin, args) => self.call(*builtin, args, ty)?,
        })
    }

    fn call(&self, builtin: Builtin, args: &[ExprId], ty: Ty) -> Result<Column, ExecError> {
        let name = builtin.name();
        let bars = self.bars;
        let arg = |i: usize| args[i];
        let window = |f: fn(&[f64], usize) -> Vec<f64>| -> Result<Column, ExecError> { Ok(Column::Series(f(&self.series(arg(0)), self.length(arg(1), name, 1.0)?))) };
        let unary = |f: fn(f64) -> f64| {
            let x = self.num(arg(0));
            self.numeric(ty, |t| f(x.at(t)), || f(x.at(0)))
        };
        Ok(match builtin {
            Builtin::Sma => window(k::sma)?,
            Builtin::Ema => window(k::ema)?,
            Builtin::Wma => window(k::wma)?,
            Builtin::Rsi => window(k::rsi)?,
            Builtin::Roc | Builtin::PctChange => window(k::pct_change)?,
            Builtin::Momentum | Builtin::Change => window(k::change)?,
            Builtin::Stdev => window(k::stdev)?,
            Builtin::Highest => window(k::highest)?,
            Builtin::Lowest => window(k::lowest)?,
            Builtin::Sum => window(k::sum)?,
            Builtin::Shift => Column::Series(k::shift(&self.series(arg(0)), self.length(arg(1), name, 0.0)?)),
            Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist => {
                let x = self.series(arg(0));
                let macd = k::macd(&x, self.length(arg(1), name, 1.0)?, self.length(arg(2), name, 1.0)?, self.length(arg(3), name, 1.0)?);
                Column::Series(match builtin {
                    Builtin::Macd => macd.line,
                    Builtin::MacdSignal => macd.signal,
                    _ => macd.hist,
                })
            }
            Builtin::StochK | Builtin::StochD => {
                let (slow_k, slow_d) = k::stoch(bars.high, bars.low, bars.close, self.length(arg(0), name, 1.0)?, self.length(arg(1), name, 1.0)?, self.length(arg(2), name, 1.0)?);
                Column::Series(if builtin == Builtin::StochK { slow_k } else { slow_d })
            }
            Builtin::TrueRange => Column::Series(k::true_range(bars.high, bars.low, bars.close)),
            Builtin::Atr => Column::Series(k::rma(&k::true_range(bars.high, bars.low, bars.close), self.length(arg(0), name, 1.0)?)),
            Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => {
                let x = self.series(arg(0));
                let n = self.length(arg(1), name, 1.0)?;
                let width = self.scalar(arg(2));
                let mid = k::sma(&x, n);
                if builtin == Builtin::BbMid {
                    Column::Series(mid)
                } else {
                    let sign = if builtin == Builtin::BbUpper { 1.0 } else { -1.0 };
                    let sd = k::stdev(&x, n);
                    Column::Series(mid.iter().zip(&sd).map(|(m, s)| m + sign * width * s).collect())
                }
            }
            Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanB => Column::Series(k::midpoint(bars.high, bars.low, self.length(arg(0), name, 1.0)?)),
            Builtin::IchimokuSpanA => {
                let conversion = k::midpoint(bars.high, bars.low, self.length(arg(0), name, 1.0)?);
                let base = k::midpoint(bars.high, bars.low, self.length(arg(1), name, 1.0)?);
                Column::Series(conversion.iter().zip(&base).map(|(c, b)| (c + b) / 2.0).collect())
            }
            Builtin::CrossUp | Builtin::CrossDown => Column::Condition(k::cross(&self.series(arg(0)), &self.series(arg(1)), builtin == Builtin::CrossUp)),
            Builtin::Rising | Builtin::Falling => Column::Condition(k::direction(&self.series(arg(0)), self.length(arg(1), name, 1.0)?, builtin == Builtin::Rising)),
            Builtin::Count => Column::Series(k::count(&self.conditions(arg(0)), self.length(arg(1), name, 1.0)?)),
            Builtin::BarsSince => Column::Series(k::bars_since(&self.conditions(arg(0)))),
            Builtin::Defined => Column::Condition(self.series(arg(0)).iter().map(|v| !v.is_nan()).collect()),
            Builtin::Abs => unary(f64::abs),
            Builtin::Log => unary(k::log),
            Builtin::Sqrt => unary(k::sqrt),
            Builtin::Min | Builtin::Max => {
                let (a, b) = (self.num(arg(0)), self.num(arg(1)));
                let pick = if builtin == Builtin::Min { k::nan_min } else { k::nan_max };
                self.numeric(ty, |t| pick(a.at(t), b.at(t)), || pick(a.at(0), b.at(0)))
            }
            Builtin::Round => {
                let (x, digits) = (self.num(arg(0)), self.scalar(arg(1)));
                self.numeric(ty, |t| k::round(x.at(t), digits), || k::round(x.at(0), digits))
            }
        })
    }
}

fn arith_checked(op: BinaryOp, a: f64, b: f64) -> f64 {
    k::arith_value(arith(op, a, b))
}

fn compare(op: CompareOp, a: f64, b: f64) -> bool {
    if a.is_nan() || b.is_nan() {
        return false;
    }
    match op {
        CompareOp::Lt => a < b,
        CompareOp::Le => a <= b,
        CompareOp::Gt => a > b,
        CompareOp::Ge => a >= b,
        CompareOp::Eq => a == b,
        CompareOp::Ne => a != b,
    }
}
