use std::borrow::Cow;
use std::cell::OnceCell;
use std::fmt;

use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
use crate::check::topic;
use crate::fold::Folded;
use crate::forming;
use crate::graph::{ExprId, Feed, Frame, Graph, Node, ParamId, Ty, arith};
use josa::particle;
use crate::kernels as k;
use crate::limits;
use crate::plan::Plan;
use crate::program::{Param, Period};

#[derive(Debug, Clone, PartialEq)]
pub enum Column {
    Number(f64),
    Bool(bool),
    Series(Vec<f64>),
    Condition(Vec<bool>),
}

#[derive(Debug, Clone, Copy)]
pub struct MarketColumns<'a> {
    pub kospi: &'a [f64],
    pub kosdaq: &'a [f64],
    pub market_cap: &'a [f64],
    pub program_net: &'a [f64],
    pub whale_net: &'a [f64],
    pub vi_count: &'a [f64],
}

#[derive(Debug, Clone, Copy)]
pub struct Bars<'a> {
    open: &'a [f64],
    high: &'a [f64],
    low: &'a [f64],
    close: &'a [f64],
    volume: &'a [f64],
    value: &'a [f64],
    days: Option<&'a [u32]>,
    market: Option<MarketColumns<'a>>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExecError {
    LengthMismatch { field: &'static str, len: usize, expected: usize },
    BadLength { function: &'static str, value: f64 },
    ParamOutOfRange { param: ParamId, value: f64, low: f64, high: f64 },
    UnknownParam(ParamId),
    MissingFrame(Period),
    CrossSection(&'static str),
    NoMarketData(&'static str),
    BadBar { index: usize, field: &'static str },
    UnorderedVisible { index: usize },
}

impl fmt::Display for ExecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ExecError::LengthMismatch { field, len, expected } => write!(f, "봉 열 `{field}`의 길이가 {len}인데 {expected}{} 합니다.", particle(&expected.to_string(), "이어야", "여야")),
            ExecError::BadLength { function, value } => write!(f, "`{function}`의 봉 수는 1 이상 {} 이하의 정수여야 합니다: {value}", limits::LENGTH_MAX),
            ExecError::ParamOutOfRange { param, value, low, high } => write!(f, "`param` {}의 값 {value}{} 최소 {low}{} 최대 {high} 사이가 아닙니다.", param.0, particle(&value.to_string(), "이", "가"), particle(&low.to_string(), "과", "와")),
            ExecError::UnknownParam(param) => write!(f, "`param` {}{} 없습니다.", param.0, particle(&param.0.to_string(), "이", "가")),
            ExecError::CrossSection(name) => write!(f, "{} 모든 종목을 함께 봐야 하는 횡단면 계산이라 종목 하나로는 계산할 수 없습니다.", topic(name)),
            ExecError::MissingFrame(period) => write!(f, "상위 봉 주기 {}의 봉이 주어지지 않았습니다.", period.code()),
            ExecError::NoMarketData(name) => write!(f, "계열 `{name}`의 자료가 이 실행에 주어지지 않았습니다. 서버 백테스트에서만 계산합니다."),
            ExecError::BadBar { index, field } => write!(f, "상위 봉 {index}번째의 {field} 값이 유한한 수가 아닙니다."),
            ExecError::UnorderedVisible { index } => write!(f, "상위 봉 {index}번째부터 보이는 순서가 앞 봉보다 이릅니다."),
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
        Ok(Bars { open, high, low, close, volume, value, days: None, market: None })
    }

    pub fn with_days(self, days: &'a [u32]) -> Result<Self, ExecError> {
        let expected = self.close.len();
        if days.len() != expected {
            return Err(ExecError::LengthMismatch { field: "days", len: days.len(), expected });
        }
        Ok(Bars { days: Some(days), ..self })
    }

    pub fn with_market(self, market: MarketColumns<'a>) -> Result<Self, ExecError> {
        let expected = self.close.len();
        for (field, column) in [("kospi", market.kospi), ("kosdaq", market.kosdaq), ("market_cap", market.market_cap), ("program_net", market.program_net), ("whale_net", market.whale_net), ("vi_count", market.vi_count)] {
            if column.len() != expected {
                return Err(ExecError::LengthMismatch { field, len: column.len(), expected });
            }
        }
        Ok(Bars { market: Some(market), ..self })
    }

    pub fn len(&self) -> usize {
        self.close.len()
    }

    pub fn is_empty(&self) -> bool {
        self.close.is_empty()
    }

    pub fn field(&self, field: SeriesField) -> Result<&'a [f64], ExecError> {
        let market = || self.market.ok_or(ExecError::NoMarketData(field.name()));
        Ok(match field {
            SeriesField::Open => self.open,
            SeriesField::High => self.high,
            SeriesField::Low => self.low,
            SeriesField::Close => self.close,
            SeriesField::Volume => self.volume,
            SeriesField::Value => self.value,
            SeriesField::Kospi => market()?.kospi,
            SeriesField::Kosdaq => market()?.kosdaq,
            SeriesField::MarketCap => market()?.market_cap,
            SeriesField::ProgramNet => market()?.program_net,
            SeriesField::WhaleNet => market()?.whale_net,
            SeriesField::ViCount => market()?.vi_count,
            chart_only => return Err(ExecError::NoMarketData(chart_only.name())),
        })
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Lane<'c, T: Copy> {
    Scalar(T),
    Many(&'c [T]),
}

type Num<'c> = Lane<'c, f64>;
type Truth<'c> = Lane<'c, bool>;

impl<T: Copy> Lane<'_, T> {
    fn at(&self, t: usize) -> T {
        match self {
            Lane::Scalar(v) => *v,
            Lane::Many(vs) => vs[t],
        }
    }
}

pub(crate) fn each<T: Copy, U: Clone>(a: Lane<'_, T>, len: usize, f: impl Fn(T) -> U) -> Vec<U> {
    match a {
        Lane::Scalar(a) => vec![f(a); len],
        Lane::Many(a) => a[..len].iter().map(|&a| f(a)).collect(),
    }
}

pub(crate) fn zipped<T: Copy, U: Clone>(a: Lane<'_, T>, b: Lane<'_, T>, len: usize, f: impl Fn(T, T) -> U) -> Vec<U> {
    match (a, b) {
        (Lane::Scalar(a), Lane::Scalar(b)) => vec![f(a, b); len],
        (Lane::Scalar(a), Lane::Many(b)) => b[..len].iter().map(|&b| f(a, b)).collect(),
        (Lane::Many(a), Lane::Scalar(b)) => a[..len].iter().map(|&a| f(a, b)).collect(),
        (Lane::Many(a), Lane::Many(b)) => a[..len].iter().zip(&b[..len]).map(|(&a, &b)| f(a, b)).collect(),
    }
}

pub(crate) fn picked<T: Copy>(test: Lane<'_, bool>, then: Lane<'_, T>, otherwise: Lane<'_, T>, len: usize) -> Vec<T> {
    match (test, then, otherwise) {
        (Lane::Many(test), Lane::Many(a), Lane::Many(b)) => test[..len].iter().zip(&a[..len]).zip(&b[..len]).map(|((&test, &a), &b)| if test { a } else { b }).collect(),
        (Lane::Many(test), Lane::Scalar(a), Lane::Many(b)) => test[..len].iter().zip(&b[..len]).map(|(&test, &b)| if test { a } else { b }).collect(),
        (Lane::Many(test), Lane::Many(a), Lane::Scalar(b)) => test[..len].iter().zip(&a[..len]).map(|(&test, &a)| if test { a } else { b }).collect(),
        (test, a, b) => (0..len).map(|t| if test.at(t) { a.at(t) } else { b.at(t) }).collect(),
    }
}

fn earlier<T: Copy>(start: Lane<'_, T>, x: &[T], len: usize) -> Vec<T> {
    let mut held = Vec::with_capacity(len);
    if len > 0 {
        held.push(start.at(0));
        held.extend_from_slice(&x[..len - 1]);
    }
    held
}

pub(crate) fn arith_column(op: BinaryOp, a: Lane<'_, f64>, b: Lane<'_, f64>, len: usize) -> Vec<f64> {
    match op {
        BinaryOp::Add => zipped(a, b, len, |a, b| arith_checked(BinaryOp::Add, a, b)),
        BinaryOp::Sub => zipped(a, b, len, |a, b| arith_checked(BinaryOp::Sub, a, b)),
        BinaryOp::Mul => zipped(a, b, len, |a, b| arith_checked(BinaryOp::Mul, a, b)),
        BinaryOp::Div => zipped(a, b, len, |a, b| arith_checked(BinaryOp::Div, a, b)),
        BinaryOp::FloorDiv | BinaryOp::Mod | BinaryOp::Pow => zipped(a, b, len, |a, b| arith_checked(op, a, b)),
    }
}

pub(crate) fn compare_column(op: CompareOp, a: Lane<'_, f64>, b: Lane<'_, f64>, len: usize) -> Vec<bool> {
    match op {
        CompareOp::Lt => zipped(a, b, len, |a, b| a < b),
        CompareOp::Le => zipped(a, b, len, |a, b| a <= b),
        CompareOp::Gt => zipped(a, b, len, |a, b| a > b),
        CompareOp::Ge => zipped(a, b, len, |a, b| a >= b),
        CompareOp::Eq => zipped(a, b, len, |a, b| a == b),
        CompareOp::Ne => zipped(a, b, len, |a, b| compare(CompareOp::Ne, a, b)),
    }
}

#[derive(Debug, Clone, Copy)]
struct FrameBars<'b> {
    period: Period,
    bars: Bars<'b>,
    visible: &'b [Option<u32>],
}

#[derive(Debug, Clone)]
enum Slot<'b> {
    Empty,
    Computed(Column),
    Lent(&'b [f64], OnceCell<Column>),
}

impl<'b> Slot<'b> {
    fn lent(values: &'b [f64]) -> Self {
        Slot::Lent(values, OnceCell::new())
    }

    fn is_empty(&self) -> bool {
        matches!(self, Slot::Empty)
    }

    fn column(&self) -> Option<&Column> {
        match self {
            Slot::Empty => None,
            Slot::Computed(column) => Some(column),
            Slot::Lent(values, copy) => Some(copy.get_or_init(|| Column::Series(values.to_vec()))),
        }
    }

    fn into_column(self) -> Option<Column> {
        match self {
            Slot::Empty => None,
            Slot::Computed(column) => Some(column),
            Slot::Lent(values, copy) => Some(copy.into_inner().unwrap_or_else(|| Column::Series(values.to_vec()))),
        }
    }
}

pub struct Evaluation<'p, 'b> {
    graph: &'p Graph,
    declared: &'p [Param],
    plan: &'p Plan,
    bars: Bars<'b>,
    frames: Vec<FrameBars<'b>>,
    params: Vec<f64>,
    columns: Vec<Slot<'b>>,
}

impl<'p, 'b> Evaluation<'p, 'b> {
    pub fn new(graph: &'p Graph, declared: &'p [Param], plan: &'p Plan, bars: Bars<'b>) -> Self {
        Evaluation { graph, declared, plan, bars, frames: Vec::new(), params: declared.iter().map(|p| p.default).collect(), columns: vec![Slot::Empty; graph.len()] }
    }

    pub fn add_frame(&mut self, period: Period, bars: Bars<'b>, visible: &'b [Option<u32>]) -> Result<(), ExecError> {
        if visible.len() != self.bars.len() {
            return Err(ExecError::LengthMismatch { field: "visible", len: visible.len(), expected: self.bars.len() });
        }
        if let Some(bad) = visible.iter().flatten().find(|h| **h as usize >= bars.len()) {
            return Err(ExecError::LengthMismatch { field: "visible", len: *bad as usize, expected: bars.len() });
        }
        self.frames.retain(|f| f.period != period);
        self.frames.push(FrameBars { period, bars, visible });
        Ok(())
    }

    fn frame(&self, period: Period) -> Result<&FrameBars<'b>, ExecError> {
        self.frames.iter().find(|f| f.period == period).ok_or(ExecError::MissingFrame(period))
    }

    fn read(&self, feed: Feed) -> Result<&FrameBars<'b>, ExecError> {
        match feed {
            Feed::Period(period) | Feed::Forming(period) => self.frame(period),
            Feed::Symbol(_) => Err(ExecError::NoMarketData("symbol")),
        }
    }

    fn bars_of(&self, frame: Frame) -> Result<Bars<'b>, ExecError> {
        match frame {
            Frame::Read(feed) => Ok(self.read(feed)?.bars),
            Frame::Free | Frame::Base => Ok(self.bars),
        }
    }

    pub fn params(&self) -> &[f64] {
        &self.params
    }

    pub fn set_param(&mut self, id: ParamId, value: f64) -> Result<(), ExecError> {
        let Some(param) = self.declared.get(usize::from(id.0)) else { return Err(ExecError::UnknownParam(id)) };
        if !(param.low..=param.high).contains(&value) {
            return Err(ExecError::ParamOutOfRange { param: id, value, low: param.low, high: param.high });
        }
        if self.params[usize::from(id.0)] == value {
            return Ok(());
        }
        self.params[usize::from(id.0)] = value;
        for dependent in self.plan.dependents(id) {
            self.columns[dependent.index()] = Slot::Empty;
        }
        Ok(())
    }

    pub fn run(&mut self) -> Result<usize, ExecError> {
        self.run_only(|_, _| true)
    }

    pub fn run_scalars(&mut self) -> Result<usize, ExecError> {
        self.run_only(|evaluation, id| !evaluation.graph.ty(id).is_series())
    }

    pub fn run_before_cross(&mut self) -> Result<usize, ExecError> {
        self.run_only(|evaluation, id| !evaluation.plan.after_cross(id))
    }

    fn run_only(&mut self, wanted: impl Fn(&Self, ExprId) -> bool) -> Result<usize, ExecError> {
        let mut computed = 0;
        for &id in self.plan.order() {
            if !self.columns[id.index()].is_empty() || !wanted(self, id) || matches!(self.graph.frame(id), Frame::Read(Feed::Forming(_))) {
                continue;
            }
            match *self.graph.node(id) {
                Node::Read(Feed::Forming(period), _) => {
                    computed += self.compute_forming(period, &wanted)?;
                    continue;
                }
                Node::Series(field) => self.columns[id.index()] = Slot::lent(self.bars.field(field)?),
                Node::SeriesIn(field, _) => self.columns[id.index()] = Slot::lent(self.bars_of(self.graph.frame(id))?.field(field)?),
                Node::Call(builtin, ref args) if !builtin.computed_together().is_empty() => {
                    let mut together = vec![(builtin, id)];
                    together.extend(self.graph.computed_with(id).into_iter().filter(|&(_, other)| self.columns[other.index()].is_empty() && self.plan.includes(other)));
                    let builtins: Vec<Builtin> = together.iter().map(|&(builtin, _)| builtin).collect();
                    let lines = self.lines(args, self.bars_of(self.graph.frame(id))?, &builtins)?;
                    for ((_, values), &(_, at)) in lines.into_iter().zip(&together) {
                        self.columns[at.index()] = Slot::Computed(Column::Series(k::finite_column(values)));
                    }
                    computed += together.len() - 1;
                }
                _ => self.columns[id.index()] = Slot::Computed(self.compute(id)?),
            }
            computed += 1;
        }
        Ok(computed)
    }

    fn compute_forming(&mut self, period: Period, wanted: &impl Fn(&Self, ExprId) -> bool) -> Result<usize, ExecError> {
        let (reads, inners): (Vec<ExprId>, Vec<ExprId>) = self
            .plan
            .order()
            .iter()
            .filter_map(|&id| match *self.graph.node(id) {
                Node::Read(Feed::Forming(of), inner) if of == period && self.columns[id.index()].is_empty() && wanted(self, id) => Some((id, inner)),
                _ => None,
            })
            .unzip();
        let frame = self.frame(period)?;
        let rows = forming::columns(self.graph, &self.params, &inners, self.bars, frame.bars, frame.visible)?;
        for (&id, row) in reads.iter().zip(rows) {
            let column = if self.graph.ty(id).is_boolean() { Column::Condition(row.iter().map(|&v| v != 0.0).collect()) } else { Column::Series(row) };
            self.columns[id.index()] = Slot::Computed(column);
        }
        Ok(reads.len())
    }

    pub fn provide(&mut self, id: ExprId, column: Column) {
        if let Some(slot) = self.columns.get_mut(id.index()) {
            *slot = Slot::Computed(column);
        }
    }

    pub fn take_column(&mut self, id: ExprId) -> Option<Column> {
        self.columns.get_mut(id.index()).and_then(|slot| std::mem::replace(slot, Slot::Empty).into_column())
    }

    pub fn column(&self, id: ExprId) -> Option<&Column> {
        self.columns.get(id.index()).and_then(Slot::column)
    }

    fn get(&self, id: ExprId) -> &Column {
        match self.columns[id.index()].column() {
            Some(column) => column,
            None => unreachable!("계획 순서는 자식을 먼저 계산한다"),
        }
    }

    fn num(&self, id: ExprId) -> Num<'_> {
        if let Slot::Lent(values, _) = self.columns[id.index()] {
            return Num::Many(values);
        }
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

    fn series(&self, id: ExprId, len: usize) -> Cow<'_, [f64]> {
        match self.num(id) {
            Num::Many(vs) => Cow::Borrowed(vs),
            Num::Scalar(v) => Cow::Owned(vec![v; len]),
        }
    }

    fn conditions(&self, id: ExprId, len: usize) -> Cow<'_, [bool]> {
        match self.truth(id) {
            Truth::Many(vs) => Cow::Borrowed(vs),
            Truth::Scalar(v) => Cow::Owned(vec![v; len]),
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

    fn numeric(ty: Ty, len: usize, f: impl Fn(usize) -> f64, scalar: impl FnOnce() -> f64) -> Column {
        if ty.is_series() { Column::Series((0..len).map(f).collect()) } else { Column::Number(scalar()) }
    }

    fn numbers(ty: Ty, series: impl FnOnce() -> Vec<f64>, scalar: impl FnOnce() -> f64) -> Column {
        if ty.is_series() { Column::Series(series()) } else { Column::Number(scalar()) }
    }

    fn booleans(ty: Ty, series: impl FnOnce() -> Vec<bool>, scalar: impl FnOnce() -> bool) -> Column {
        if ty.is_series() { Column::Condition(series()) } else { Column::Bool(scalar()) }
    }

    fn unary(ty: Ty, x: Num<'_>, len: usize, f: impl Fn(f64) -> f64) -> Column {
        Self::numbers(ty, || each(x, len, &f), || f(x.at(0)))
    }

    fn flattened(&self, id: ExprId, len: usize) -> Cow<'_, [f64]> {
        if !self.graph.ty(id).is_boolean() {
            return self.series(id, len);
        }
        Cow::Owned(self.conditions(id, len).iter().map(|&holds| f64::from(u8::from(holds))).collect())
    }

    fn compute(&self, id: ExprId) -> Result<Column, ExecError> {
        let graph = self.graph;
        let ty = graph.ty(id);
        let bars = self.bars_of(graph.frame(id))?;
        let len = bars.len();
        Ok(match graph.node(id) {
            Node::Number(bits) => Column::Number(f64::from_bits(*bits)),
            Node::Bool(b) => Column::Bool(*b),
            Node::Series(_) | Node::SeriesIn(..) => unreachable!("봉에서 바로 읽는 계열은 계산하지 않고 빌린다"),
            Node::Read(feed, inner) => {
                let visible = self.read(*feed)?.visible;
                if graph.ty(*inner).is_boolean() {
                    match self.truth(*inner) {
                        Truth::Many(values) => Column::Condition(visible.iter().map(|h| h.is_some_and(|h| values[h as usize])).collect()),
                        Truth::Scalar(value) => Column::Bool(value),
                    }
                } else {
                    match self.num(*inner) {
                        Num::Many(values) => Column::Series(visible.iter().map(|h| h.map_or(f64::NAN, |h| values[h as usize])).collect()),
                        Num::Scalar(value) => Column::Number(value),
                    }
                }
            }
            Node::Param(param) => Column::Number(self.params[usize::from(param.0)]),
            Node::Neg(a) => {
                let a = self.num(*a);
                Self::numbers(ty, || each(a, len, |a: f64| -a), || -a.at(0))
            }
            Node::Arith(op, a, b) => {
                let (a, b) = (self.num(*a), self.num(*b));
                let op = *op;
                Self::numbers(ty, || arith_column(op, a, b, len), || arith_checked(op, a.at(0), b.at(0)))
            }
            Node::Compare(op, a, b) => {
                let op = *op;
                if graph.ty(*a).is_boolean() {
                    let (a, b) = (self.truth(*a), self.truth(*b));
                    let same = move |a: bool, b: bool| (a == b) == (op == CompareOp::Eq);
                    Self::booleans(ty, || zipped(a, b, len, same), || same(a.at(0), b.at(0)))
                } else {
                    let (a, b) = (self.num(*a), self.num(*b));
                    Self::booleans(ty, || compare_column(op, a, b, len), || compare(op, a.at(0), b.at(0)))
                }
            }
            Node::And(a, b) => {
                let (a, b) = (self.truth(*a), self.truth(*b));
                Self::booleans(ty, || zipped(a, b, len, |a, b| a & b), || a.at(0) && b.at(0))
            }
            Node::Or(a, b) => {
                let (a, b) = (self.truth(*a), self.truth(*b));
                Self::booleans(ty, || zipped(a, b, len, |a, b| a | b), || a.at(0) || b.at(0))
            }
            Node::Not(a) => {
                let a = self.truth(*a);
                Self::booleans(ty, || each(a, len, |a: bool| !a), || !a.at(0))
            }
            Node::Select { test, then, otherwise } => {
                let test = self.truth(*test);
                if ty.is_boolean() {
                    let (a, b) = (self.truth(*then), self.truth(*otherwise));
                    Self::booleans(ty, || picked(test, a, b, len), || if test.at(0) { a.at(0) } else { b.at(0) })
                } else {
                    let (a, b) = (self.num(*then), self.num(*otherwise));
                    Self::numbers(ty, || picked(test, a, b, len), || if test.at(0) { a.at(0) } else { b.at(0) })
                }
            }
            Node::Held(..) => unreachable!("이어 계산하는 값의 앞 봉 자리는 뿌리에서 닿지 않는다"),
            Node::Each(x, _) if graph.ty(*x).is_boolean() => Column::Condition(self.conditions(*x, len).into_owned()),
            Node::Each(x, _) => Column::Series(self.series(*x, len).into_owned()),
            Node::Prior { start, x } => {
                if ty.is_boolean() {
                    Column::Condition(earlier(self.truth(*start), &self.conditions(*x, len), len))
                } else {
                    Column::Series(earlier(self.num(*start), &self.series(*x, len), len))
                }
            }
            Node::Fold(fold, inputs) => match fold.run(len, |input| self.flattened(inputs[input], len), |input| self.conditions(inputs[input], len)) {
                Folded::Numbers(values) => Column::Series(values),
                Folded::Flags(values) => Column::Condition(values),
            },
            Node::Slot(fold, at) => {
                let width = match graph.node(*fold) {
                    Node::Fold(fold, _) => fold.width(),
                    _ => unreachable!("자리 마디는 여러 상태 묶음만 읽는다"),
                };
                let values = self.series(*fold, len * width);
                let held = values.iter().skip(usize::from(*at)).step_by(width);
                if ty.is_boolean() { Column::Condition(held.map(|&v| v != 0.0).collect()) } else { Column::Series(held.copied().collect()) }
            }
            Node::Call(builtin, args) => match self.call(*builtin, args, ty, bars)? {
                Column::Series(values) => Column::Series(k::finite_column(values)),
                other => other,
            },
        })
    }

    fn lines(&self, args: &[ExprId], bars: Bars<'b>, wanted: &[Builtin]) -> Result<k::Lines, ExecError> {
        let builtin = wanted[0];
        let n = |i: usize| self.length(args[i], builtin.name(), 1.0);
        Ok(match builtin {
            Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist => k::Convergence::new(n(1)?, n(2)?, n(3)?).whole(&self.series(args[0], bars.len()), wanted),
            Builtin::StochK | Builtin::StochD => k::Stochastic::new(n(0)?, n(1)?, n(2)?).whole(bars.high, bars.low, bars.close, &mut Vec::new(), &mut Vec::new(), wanted),
            _ => self.study(args, bars, wanted)?,
        })
    }

    fn call(&self, builtin: Builtin, args: &[ExprId], ty: Ty, bars: Bars<'b>) -> Result<Column, ExecError> {
        let name = builtin.name();
        let len = bars.len();
        let arg = |i: usize| args[i];
        let window = |f: fn(&[f64], usize) -> Vec<f64>| -> Result<Column, ExecError> { Ok(Column::Series(f(&self.series(arg(0), len), self.length(arg(1), name, 1.0)?))) };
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
            Builtin::Cum => Column::Series(k::cum(&self.series(arg(0), len))),
            Builtin::Shift => Column::Series(k::shift(&self.series(arg(0), len), self.length(arg(1), name, 0.0)?)),
            Builtin::TrueRange => Column::Series(k::true_range(bars.high, bars.low, bars.close)),
            Builtin::Atr => Column::Series(k::rma(&k::true_range(bars.high, bars.low, bars.close), self.length(arg(0), name, 1.0)?)),
            Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => {
                let x = self.series(arg(0), len);
                let n = self.length(arg(1), name, 1.0)?;
                let width = self.scalar(arg(2));
                let mid = k::sma(&x, n);
                if builtin == Builtin::BbMid {
                    Column::Series(mid)
                } else {
                    let sided = if builtin == Builtin::BbUpper { width } else { -width };
                    let sd = k::stdev(&x, n);
                    Column::Series(mid.iter().zip(&sd).map(|(m, s)| m + sided * s).collect())
                }
            }
            Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanB => Column::Series(k::midpoint(bars.high, bars.low, self.length(arg(0), name, 1.0)?)),
            Builtin::IchimokuSpanA => {
                let conversion = k::midpoint(bars.high, bars.low, self.length(arg(0), name, 1.0)?);
                let base = k::midpoint(bars.high, bars.low, self.length(arg(1), name, 1.0)?);
                Column::Series(k::halfway(conversion, &base))
            }
            Builtin::CrossUp | Builtin::CrossDown => Column::Condition(k::cross(&self.series(arg(0), len), &self.series(arg(1), len), builtin == Builtin::CrossUp, |holds| holds)),
            Builtin::Rising | Builtin::Falling => Column::Condition(k::direction(&self.series(arg(0), len), self.length(arg(1), name, 1.0)?, builtin == Builtin::Rising)),
            Builtin::Count => Column::Series(k::count(&self.conditions(arg(0), len), self.length(arg(1), name, 1.0)?)),
            Builtin::BarsSince => Column::Series(k::bars_since(&self.conditions(arg(0), len))),
            Builtin::Defined => Column::Condition(self.series(arg(0), len).iter().map(|v| !v.is_nan()).collect()),
            Builtin::Abs => Self::unary(ty, self.num(arg(0)), len, f64::abs),
            Builtin::Log => Self::unary(ty, self.num(arg(0)), len, k::log),
            Builtin::Sqrt => Self::unary(ty, self.num(arg(0)), len, k::sqrt),
            Builtin::Min | Builtin::Max => {
                let (a, b) = (self.num(arg(0)), self.num(arg(1)));
                if builtin == Builtin::Min {
                    Self::numbers(ty, || zipped(a, b, len, k::nan_min), || k::nan_min(a.at(0), b.at(0)))
                } else {
                    Self::numbers(ty, || zipped(a, b, len, k::nan_max), || k::nan_max(a.at(0), b.at(0)))
                }
            }
            Builtin::RankTop | Builtin::RankPct => return Err(ExecError::CrossSection(name)),
            Builtin::Round => {
                let (x, digits) = (self.num(arg(0)), self.scalar(arg(1)));
                Self::numeric(ty, len, |t| k::round(x.at(t), digits), || k::round(x.at(0), digits))
            }
            _ => {
                let (_, values) = self.study(args, bars, &[builtin])?.swap_remove(0);
                if ty.is_boolean() { Column::Condition(values.iter().map(|&v| v != 0.0).collect()) } else { Column::Series(values) }
            }
        })
    }

    fn study(&self, args: &[ExprId], bars: Bars<'b>, wanted: &[Builtin]) -> Result<k::Lines, ExecError> {
        let builtin = wanted[0];
        let len = bars.len();
        let operands = builtin.operands(args);
        let input = |id: Option<ExprId>| id.map_or(Cow::Borrowed(&[] as &[f64]), |id| self.flattened(id, len));
        let (a, b) = (input(operands.a), input(operands.b));
        let n = operands.length.map_or(Ok(0), |id| self.length(id, builtin.name(), 1.0))?;
        let factors = operands.factors.map(|id| id.map_or(0.0, |id| self.scalar(id)));
        let mut study = k::Study::new(builtin, n, factors).expect("나머지 함수는 모두 study다");
        let feed = k::Feed { open: bars.open, high: bars.high, low: bars.low, close: bars.close, volume: bars.volume, days: bars.days, a: &a, b: &b };
        Ok(study.whole(builtin, &feed, &mut Vec::new(), &mut Vec::new(), wanted))
    }
}

pub(crate) fn arith_checked(op: BinaryOp, a: f64, b: f64) -> f64 {
    k::arith_value(arith(op, a, b))
}

pub(crate) fn compare(op: CompareOp, a: f64, b: f64) -> bool {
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
