use std::fmt;
use std::sync::Arc;

use crate::ast::CompareOp;
use crate::builtins::{Builtin, SeriesField};
use crate::calendar::{self, ChartBase};
use crate::exec::{ExecError, arith_checked, compare};
use crate::graph::{ExprId, Frame, Node};
use crate::indicator::{Indicator, Step};
use crate::kernels as k;
use crate::limits;
use crate::plan::reachable;
use crate::program::Period;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bar {
    pub t: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub value: f64,
    pub materials: Materials,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartFrame {
    pub period: Period,
    pub bars: Vec<Bar>,
}

const FIELDS: usize = SeriesField::ALL.len();

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Materials([f64; FIELDS]);

impl Default for Materials {
    fn default() -> Self {
        Materials([f64::NAN; FIELDS])
    }
}

impl Materials {
    pub fn with(mut self, field: SeriesField, value: f64) -> Materials {
        self.0[field as usize] = value;
        self
    }

    fn get(&self, field: SeriesField) -> f64 {
        self.0[field as usize]
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum RunError {
    Exec(ExecError),
    NotAscending { index: usize },
    NotFinite { index: usize, field: &'static str },
}

impl fmt::Display for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RunError::Exec(error) => error.fmt(f),
            RunError::NotAscending { index } => write!(f, "봉 시각이 오름차순이 아닙니다: {index}번째"),
            RunError::NotFinite { index, field } => write!(f, "봉 {field} 값이 유한한 수가 아닙니다: {index}번째"),
        }
    }
}

impl std::error::Error for RunError {}

#[derive(Debug, Clone)]
enum State {
    Stateless,
    Lag(usize),
    Rolling(k::Rolling),
    Weighted(k::Weighted),
    Deviation(k::Deviation),
    Bands(k::Rolling, k::Deviation),
    Extreme(k::Extreme),
    Recursive(k::Recursive),
    Strength(k::Strength),
    Convergence(k::Convergence),
    Stochastic(k::Stochastic),
    Midpoint(k::Midpoint),
    Midpoints(k::Midpoint, k::Midpoint),
    Streak(k::Streak),
    Tally(k::Tally),
    Since(k::Since),
    Running(k::Running),
    Study(k::Study),
}

#[derive(Debug)]
struct Cell {
    id: ExprId,
    state: State,
    fast: Vec<f64>,
    slow: Vec<f64>,
}

#[derive(Debug, Default)]
struct Tape {
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
    days: Option<Vec<u32>>,
    materials: Vec<(SeriesField, Vec<f64>)>,
    columns: Vec<Vec<f64>>,
    last_t: Option<f64>,
}

#[derive(Debug)]
struct Higher {
    period: Period,
    ends: Vec<i64>,
    tape: Tape,
}

#[derive(Debug)]
struct Script {
    indicator: Arc<Indicator>,
    params: Vec<f64>,
}

#[derive(Debug, Clone, Copy)]
struct Below<'a> {
    base: ChartBase,
    higher: &'a [Higher],
}

#[derive(Debug)]
pub struct IndicatorRun {
    script: Script,
    base: ChartBase,
    higher: Vec<Higher>,
    outputs: Vec<ExprId>,
    tape: Tape,
    cells: Vec<Cell>,
}

impl IndicatorRun {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        Self::with_frames(indicator, params, ChartBase::Day, Vec::new(), bars)
    }

    pub fn with_frames(indicator: Indicator, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        Self::computing(indicator.outputs(), Arc::new(indicator), params, base, frames, bars)
    }

    pub(crate) fn computing(outputs: Vec<ExprId>, indicator: Arc<Indicator>, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        let used = reachable(&indicator.graph, outputs.iter().copied());
        let params = indicator.params.iter().enumerate().map(|(i, p)| params.get(i).copied().unwrap_or(p.default)).collect();
        let script = Script { indicator, params };
        let graph = &script.indicator.graph;

        let mut higher: Vec<Higher> = Vec::new();
        for period in Period::ALL {
            let roots: Vec<ExprId> = used
                .iter()
                .filter_map(|&id| match graph.node(id) {
                    Node::Tf(wanted, inner) if *wanted == period => Some(*inner),
                    _ => None,
                })
                .collect();
            if roots.is_empty() {
                continue;
            }
            let order = reachable(graph, roots);
            let mut tape = script.tape(&order, None);
            let mut ends = Vec::new();
            for bar in frames.iter().filter(|frame| frame.period == period).flat_map(|frame| &frame.bars) {
                tape.push_next(bar)?;
                ends.push(calendar::next_start(period, calendar::kst_day(bar.t)));
            }
            let mut cells = script.cells(&order).map_err(RunError::Exec)?;
            script.settle(&mut cells, &mut tape, Below { base, higher: &[] });
            higher.push(Higher { period, ends, tape });
        }

        let order: Vec<ExprId> = used.into_iter().filter(|&id| !matches!(graph.frame(id), Frame::Higher(_))).collect();
        let mut tape = script.tape(&order, Some(Vec::new()));
        for bar in bars {
            tape.push_next(&bar)?;
        }
        let mut cells = script.cells(&order).map_err(RunError::Exec)?;
        script.settle(&mut cells, &mut tape, Below { base, higher: &higher });
        Ok(IndicatorRun { script, base, higher, outputs, tape, cells })
    }

    pub fn indicator(&self) -> &Indicator {
        &self.script.indicator
    }

    pub fn len(&self) -> usize {
        self.tape.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tape.len() == 0
    }

    pub fn line(&self, index: usize) -> Option<&[f64]> {
        self.outputs.get(index).map(|id| self.tape.columns[id.index()].as_slice())
    }

    pub fn push_confirmed(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        let t = self.len();
        self.tape.push_next(&bar)?;
        let below = Below { base: self.base, higher: &self.higher };
        for cell in &mut self.cells {
            let v = self.script.step(&self.tape, below, cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
        Ok(self.row(t))
    }

    pub fn preview(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        let t = self.len();
        let last_t = self.tape.last_t;
        self.tape.push_next(&bar)?;
        let below = Below { base: self.base, higher: &self.higher };
        for cell in &mut self.cells {
            let mut state = cell.state.clone();
            let v = self.script.step(&self.tape, below, cell.id, t, &mut state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
        let row = self.row(t);
        self.tape.truncate(t);
        self.tape.last_t = last_t;
        for cell in &mut self.cells {
            cell.fast.truncate(t);
            cell.slow.truncate(t);
        }
        Ok(row)
    }

    fn row(&self, t: usize) -> Vec<f64> {
        self.outputs.iter().map(|id| self.tape.columns[id.index()][t]).collect()
    }
}

#[derive(Debug)]
pub struct IndicatorTrace {
    run: IndicatorRun,
}

impl IndicatorTrace {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        Self::with_frames(indicator, params, ChartBase::Day, Vec::new(), bars)
    }

    pub fn with_frames(indicator: Indicator, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        let values = indicator.steps.iter().map(|s| s.value).collect();
        IndicatorRun::computing(values, Arc::new(indicator), params, base, frames, bars).map(|run| IndicatorTrace { run })
    }

    pub fn steps(&self) -> &[Step] {
        &self.run.indicator().steps
    }

    pub fn column(&self, index: usize) -> Option<&[f64]> {
        self.run.line(index)
    }
}

fn truth(v: f64) -> bool {
    v != 0.0
}

fn number(holds: bool) -> f64 {
    f64::from(u8::from(holds))
}

impl Tape {
    fn len(&self) -> usize {
        self.close.len()
    }

    fn push_next(&mut self, bar: &Bar) -> Result<(), RunError> {
        let index = self.len();
        if self.last_t.is_some_and(|last| bar.t <= last) {
            return Err(RunError::NotAscending { index });
        }
        for (field, v) in [("t", bar.t), ("open", bar.open), ("high", bar.high), ("low", bar.low), ("close", bar.close), ("volume", bar.volume)] {
            if !v.is_finite() {
                return Err(RunError::NotFinite { index, field });
            }
        }
        if bar.value.is_infinite() {
            return Err(RunError::NotFinite { index, field: "value" });
        }
        self.last_t = Some(bar.t);
        self.open.push(bar.open);
        self.high.push(bar.high);
        self.low.push(bar.low);
        self.close.push(bar.close);
        self.volume.push(bar.volume);
        self.value.push(if bar.value.is_nan() { bar.close * bar.volume } else { bar.value });
        if let Some(days) = &mut self.days {
            days.push(calendar::day_number(bar.t));
        }
        for (field, column) in &mut self.materials {
            column.push(if *field == SeriesField::Time { calendar::kst_clock(bar.t) } else { bar.materials.get(*field) });
        }
        Ok(())
    }

    fn truncate(&mut self, len: usize) {
        for column in [&mut self.open, &mut self.high, &mut self.low, &mut self.close, &mut self.volume, &mut self.value] {
            column.truncate(len);
        }
        if let Some(days) = &mut self.days {
            days.truncate(len);
        }
        for (_, column) in &mut self.materials {
            column.truncate(len);
        }
        for column in &mut self.columns {
            column.truncate(len);
        }
    }

    fn series(&self, field: SeriesField) -> &[f64] {
        match field {
            SeriesField::Open => &self.open,
            SeriesField::High => &self.high,
            SeriesField::Low => &self.low,
            SeriesField::Close => &self.close,
            SeriesField::Volume => &self.volume,
            SeriesField::Value => &self.value,
            field => self.materials.iter().find(|(held, _)| *held == field).map(|(_, column)| column.as_slice()).expect("지표 검사가 막지 않은 재료는 모두 담는다"),
        }
    }
}

impl Higher {
    fn latest_finished(&self, base: ChartBase, day: i64) -> Option<usize> {
        if !base.shorter_than(self.period) {
            return None;
        }
        let limit = base.last_day(day);
        self.ends.partition_point(|&end| end <= limit).checked_sub(1)
    }
}

impl Script {
    fn tape(&self, order: &[ExprId], days: Option<Vec<u32>>) -> Tape {
        let materials = order
            .iter()
            .filter_map(|&id| match self.indicator.graph.node(id) {
                Node::Series(field) if field.is_chart_material() || *field == SeriesField::Time => Some((*field, Vec::new())),
                _ => None,
            })
            .collect();
        Tape { days, materials, columns: vec![Vec::new(); self.indicator.graph.len()], ..Tape::default() }
    }

    fn cells(&self, order: &[ExprId]) -> Result<Vec<Cell>, ExecError> {
        let scalars = self.scalars(order);
        order.iter().map(|&id| Ok(Cell { id, state: self.state(id, &scalars)?, fast: Vec::new(), slow: Vec::new() })).collect()
    }

    fn settle(&self, cells: &mut [Cell], tape: &mut Tape, below: Below) {
        for cell in cells {
            for t in 0..tape.len() {
                let v = self.step(tape, below, cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
                tape.columns[cell.id.index()].push(v);
            }
        }
    }

    fn scalars(&self, order: &[ExprId]) -> Vec<f64> {
        let graph = &self.indicator.graph;
        let mut scalars = vec![f64::NAN; graph.len()];
        for &id in order {
            if !graph.ty(id).is_series()
                && let Some(v) = self.pointwise(id, |child| scalars[child.index()])
            {
                scalars[id.index()] = v;
            }
        }
        scalars
    }

    fn state(&self, id: ExprId, scalars: &[f64]) -> Result<State, ExecError> {
        let Node::Call(builtin, args) = self.indicator.graph.node(id) else { return Ok(State::Stateless) };
        let builtin = *builtin;
        let length_of = |value: f64, min: f64| -> Result<usize, ExecError> {
            if value.fract() != 0.0 || value < min || value > limits::LENGTH_MAX {
                return Err(ExecError::BadLength { function: builtin.name(), value });
            }
            Ok(value as usize)
        };
        let at_least = |i: usize, min: f64| length_of(scalars[args[i].index()], min);
        let n = |i: usize| at_least(i, 1.0);
        Ok(match builtin {
            Builtin::Shift => State::Lag(at_least(1, 0.0)?),
            Builtin::Roc | Builtin::PctChange | Builtin::Momentum | Builtin::Change => State::Lag(n(1)?),
            Builtin::Sma | Builtin::Sum => State::Rolling(k::Rolling::new(n(1)?)),
            Builtin::Wma => State::Weighted(k::Weighted::new(n(1)?)),
            Builtin::Stdev => State::Deviation(k::Deviation::new(n(1)?)),
            Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => State::Bands(k::Rolling::new(n(1)?), k::Deviation::new(n(1)?)),
            Builtin::Highest => State::Extreme(k::Extreme::new(n(1)?, k::Side::Highest)),
            Builtin::Lowest => State::Extreme(k::Extreme::new(n(1)?, k::Side::Lowest)),
            Builtin::Ema => State::Recursive(k::Recursive::exponential(n(1)?)),
            Builtin::Atr => State::Recursive(k::Recursive::wilder(n(0)?)),
            Builtin::Rsi => State::Strength(k::Strength::new(n(1)?)),
            Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist => State::Convergence(k::Convergence::new(n(1)?, n(2)?, n(3)?)),
            Builtin::StochK | Builtin::StochD => State::Stochastic(k::Stochastic::new(n(0)?, n(1)?, n(2)?)),
            Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanB => State::Midpoint(k::Midpoint::new(n(0)?)),
            Builtin::IchimokuSpanA => State::Midpoints(k::Midpoint::new(n(0)?), k::Midpoint::new(n(1)?)),
            Builtin::Rising => State::Streak(k::Streak::new(n(1)?, true)),
            Builtin::Falling => State::Streak(k::Streak::new(n(1)?, false)),
            Builtin::Count => State::Tally(k::Tally::new(n(1)?)),
            Builtin::BarsSince => State::Since(k::Since::default()),
            Builtin::Cum => State::Running(k::Running::default()),
            Builtin::TrueRange | Builtin::CrossUp | Builtin::CrossDown | Builtin::Defined | Builtin::Abs | Builtin::Min | Builtin::Max | Builtin::Log | Builtin::Sqrt | Builtin::Round => State::Stateless,
            Builtin::RankTop | Builtin::RankPct => return Err(ExecError::CrossSection(builtin.name())),
            _ => {
                let operands = builtin.operands(args);
                let length = match operands.length {
                    Some(id) => length_of(scalars[id.index()], 1.0)?,
                    None => 0,
                };
                let factor = operands.factor.map_or(0.0, |id| scalars[id.index()]);
                State::Study(k::Study::new(builtin, length, factor).expect("나머지 함수는 모두 study다"))
            }
        })
    }

    fn pointwise(&self, id: ExprId, get: impl Fn(ExprId) -> f64) -> Option<f64> {
        let graph = &self.indicator.graph;
        Some(match graph.node(id) {
            Node::Number(bits) => f64::from_bits(*bits),
            Node::Bool(b) => number(*b),
            Node::Param(param) => self.params[usize::from(param.0)],
            Node::Neg(a) => -get(*a),
            Node::Arith(op, a, b) => arith_checked(*op, get(*a), get(*b)),
            Node::Compare(op, a, b) => {
                if graph.ty(*a).is_boolean() {
                    number((truth(get(*a)) == truth(get(*b))) == (*op == CompareOp::Eq))
                } else {
                    number(compare(*op, get(*a), get(*b)))
                }
            }
            Node::And(a, b) => number(truth(get(*a)) && truth(get(*b))),
            Node::Or(a, b) => number(truth(get(*a)) || truth(get(*b))),
            Node::Not(a) => number(!truth(get(*a))),
            Node::Select { test, then, otherwise } => get(if truth(get(*test)) { *then } else { *otherwise }),
            Node::Call(Builtin::Defined, args) => number(!get(args[0]).is_nan()),
            Node::Call(Builtin::Abs, args) => get(args[0]).abs(),
            Node::Call(Builtin::Log, args) => k::log(get(args[0])),
            Node::Call(Builtin::Sqrt, args) => k::sqrt(get(args[0])),
            Node::Call(Builtin::Min, args) => k::nan_min(get(args[0]), get(args[1])),
            Node::Call(Builtin::Max, args) => k::nan_max(get(args[0]), get(args[1])),
            Node::Call(Builtin::Round, args) => k::round(get(args[0]), get(args[1])),
            Node::Series(_) | Node::Call(..) | Node::SeriesIn(..) | Node::Tf(..) => return None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn step(&self, tape: &Tape, below: Below, id: ExprId, t: usize, state: &mut State, fast: &mut Vec<f64>, slow: &mut Vec<f64>) -> f64 {
        if let Some(v) = self.pointwise(id, |child| tape.columns[child.index()][t]) {
            return v;
        }
        let (builtin, args) = match self.indicator.graph.node(id) {
            Node::Series(field) | Node::SeriesIn(field, _) => return tape.series(*field)[t],
            Node::Tf(period, inner) => {
                let day = tape.days.as_ref().map(|days| calendar::numbered_day(days[t]));
                let found = below.higher.iter().find(|h| h.period == *period).zip(day).and_then(|(h, day)| h.latest_finished(below.base, day).map(|at| h.tape.columns[inner.index()][at]));
                return found.unwrap_or(if self.indicator.graph.ty(id).is_boolean() { 0.0 } else { f64::NAN });
            }
            Node::Call(builtin, args) => (*builtin, args),
            _ => unreachable!("나머지 마디는 pointwise가 낸다"),
        };
        let column = |i: usize| tape.columns[args[i].index()].as_slice();
        match state {
            State::Stateless => match builtin {
                Builtin::TrueRange => k::true_range_at(&tape.high, &tape.low, &tape.close, t),
                _ => number(k::cross_at(column(0), column(1), builtin == Builtin::CrossUp, t)),
            },
            State::Lag(n) => match builtin {
                Builtin::Shift => k::shift_at(column(0), *n, t),
                Builtin::Momentum | Builtin::Change => k::change_at(column(0), *n, t),
                _ => k::pct_change_at(column(0), *n, t),
            },
            State::Rolling(rolling) => {
                if builtin == Builtin::Sum {
                    rolling.sum(column(0), t)
                } else {
                    rolling.mean(column(0), t)
                }
            }
            State::Weighted(weighted) => weighted.step(column(0), t),
            State::Deviation(deviation) => deviation.step(column(0), t),
            State::Bands(mean, deviation) => {
                let (middle, spread) = (mean.mean(column(0), t), deviation.step(column(0), t));
                match builtin {
                    Builtin::BbUpper => middle + column(2)[t] * spread,
                    Builtin::BbLower => middle - column(2)[t] * spread,
                    _ => middle,
                }
            }
            State::Extreme(extreme) => extreme.step(column(0), t),
            State::Recursive(recursive) => {
                let v = if builtin == Builtin::Atr { k::true_range_at(&tape.high, &tape.low, &tape.close, t) } else { column(0)[t] };
                recursive.step(v)
            }
            State::Strength(strength) => strength.step(column(0)[t]),
            State::Convergence(convergence) => {
                let at = convergence.step(column(0)[t]);
                match builtin {
                    Builtin::Macd => at.line,
                    Builtin::MacdSignal => at.signal,
                    _ => at.hist,
                }
            }
            State::Stochastic(stochastic) => {
                let (slow_k, slow_d) = stochastic.step(&tape.high, &tape.low, &tape.close, fast, slow, t);
                if builtin == Builtin::StochK { slow_k } else { slow_d }
            }
            State::Midpoint(midpoint) => midpoint.step(&tape.high, &tape.low, t),
            State::Midpoints(conversion, base) => (conversion.step(&tape.high, &tape.low, t) + base.step(&tape.high, &tape.low, t)) / 2.0,
            State::Streak(streak) => number(streak.step(column(0), t)),
            State::Tally(tally) => tally.step(|i| truth(column(0)[i]), t),
            State::Since(since) => since.step(truth(column(0)[t]), t),
            State::Running(running) => running.step(column(0)[t]),
            State::Study(study) => {
                let operands = builtin.operands(args);
                let input = |id: Option<ExprId>| id.map_or(&[] as &[f64], |id| tape.columns[id.index()].as_slice());
                let feed = k::Feed { open: &tape.open, high: &tape.high, low: &tape.low, close: &tape.close, volume: &tape.volume, days: tape.days.as_deref(), a: input(operands.a), b: input(operands.b) };
                study.step(builtin, &feed, t, fast, slow)
            }
        }
    }
}
