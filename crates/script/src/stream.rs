use std::fmt;

use crate::ast::CompareOp;
use crate::builtins::{Builtin, SeriesField};
use crate::exec::{ExecError, arith_checked, compare};
use crate::graph::{ExprId, Node};
use crate::indicator::{Indicator, Step};
use crate::kernels as k;
use crate::limits;
use crate::plan::reachable;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bar {
    pub t: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub materials: Materials,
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

const KST_OFFSET_SECONDS: i64 = 9 * 3600;
const DAY_SECONDS: i64 = 86_400;

fn kst_clock(t: f64) -> f64 {
    let local = t.floor() as i64 + KST_OFFSET_SECONDS;
    let (days, second) = (local.div_euclid(DAY_SECONDS), local.rem_euclid(DAY_SECONDS));
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let from_march = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * from_march + 2) / 5 + 1;
    let month = if from_march < 10 { from_march + 3 } else { from_march - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    ((((year * 100 + month) * 100 + day) * 100 + second / 3600) * 100 + second % 3600 / 60) as f64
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
}

#[derive(Debug)]
struct Cell {
    id: ExprId,
    state: State,
    fast: Vec<f64>,
    slow: Vec<f64>,
}

#[derive(Debug)]
struct Tape {
    indicator: Indicator,
    params: Vec<f64>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
    materials: Vec<(SeriesField, Vec<f64>)>,
    columns: Vec<Vec<f64>>,
}

#[derive(Debug)]
pub struct IndicatorRun {
    tape: Tape,
    cells: Vec<Cell>,
    last_t: Option<f64>,
}

impl IndicatorRun {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        let roots: Vec<ExprId> = indicator.plots.iter().map(|p| p.value).collect();
        IndicatorRun::computing(roots, indicator, params, bars)
    }

    fn computing(roots: Vec<ExprId>, indicator: Indicator, params: &[f64], bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        let order = reachable(&indicator.graph, roots);
        let params = indicator.params.iter().enumerate().map(|(i, p)| params.get(i).copied().unwrap_or(p.default)).collect();
        let columns = vec![Vec::new(); indicator.graph.len()];
        let materials = order
            .iter()
            .filter_map(|&id| match indicator.graph.node(id) {
                Node::Series(field) if field.is_chart_material() || *field == SeriesField::Time => Some((*field, Vec::new())),
                _ => None,
            })
            .collect();
        let tape = Tape { indicator, params, open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new(), value: Vec::new(), materials, columns };
        let scalars = tape.scalars(&order);
        let mut cells = Vec::with_capacity(order.len());
        for &id in &order {
            cells.push(Cell { id, state: tape.state(id, &scalars).map_err(RunError::Exec)?, fast: Vec::new(), slow: Vec::new() });
        }
        let mut run = IndicatorRun { tape, cells, last_t: None };
        for bar in bars {
            run.check_next(&bar)?;
            run.last_t = Some(bar.t);
            run.tape.push_bar(&bar);
        }
        let len = run.tape.close.len();
        for cell in &mut run.cells {
            for t in 0..len {
                let v = run.tape.step(cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
                run.tape.columns[cell.id.index()].push(v);
            }
        }
        Ok(run)
    }

    pub fn indicator(&self) -> &Indicator {
        &self.tape.indicator
    }

    pub fn len(&self) -> usize {
        self.tape.close.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tape.close.is_empty()
    }

    pub fn line(&self, index: usize) -> Option<&[f64]> {
        self.tape.indicator.plots.get(index).map(|p| self.tape.columns[p.value.index()].as_slice())
    }

    pub fn push_confirmed(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        self.check_next(&bar)?;
        self.last_t = Some(bar.t);
        let t = self.len();
        self.tape.push_bar(&bar);
        for cell in &mut self.cells {
            let v = self.tape.step(cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
        Ok(self.tape.row(t))
    }

    pub fn preview(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        self.check_next(&bar)?;
        let t = self.len();
        self.tape.push_bar(&bar);
        for cell in &mut self.cells {
            let mut state = cell.state.clone();
            let v = self.tape.step(cell.id, t, &mut state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
        let row = self.tape.row(t);
        self.tape.truncate(t);
        for cell in &mut self.cells {
            cell.fast.truncate(t);
            cell.slow.truncate(t);
        }
        Ok(row)
    }

    fn check_next(&self, bar: &Bar) -> Result<(), RunError> {
        let index = self.len();
        if self.last_t.is_some_and(|last| bar.t <= last) {
            return Err(RunError::NotAscending { index });
        }
        for (field, v) in [("t", bar.t), ("open", bar.open), ("high", bar.high), ("low", bar.low), ("close", bar.close), ("volume", bar.volume)] {
            if !v.is_finite() {
                return Err(RunError::NotFinite { index, field });
            }
        }
        Ok(())
    }
}

#[derive(Debug)]
pub struct IndicatorTrace {
    run: IndicatorRun,
}

impl IndicatorTrace {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl IntoIterator<Item = Bar>) -> Result<Self, RunError> {
        let roots = indicator.steps.iter().map(|s| s.value).collect();
        IndicatorRun::computing(roots, indicator, params, bars).map(|run| IndicatorTrace { run })
    }

    pub fn steps(&self) -> &[Step] {
        &self.run.tape.indicator.steps
    }

    pub fn column(&self, index: usize) -> Option<&[f64]> {
        self.steps().get(index).map(|step| self.run.tape.columns[step.value.index()].as_slice())
    }
}

fn truth(v: f64) -> bool {
    v != 0.0
}

fn number(holds: bool) -> f64 {
    f64::from(u8::from(holds))
}

impl Tape {
    fn push_bar(&mut self, bar: &Bar) {
        self.open.push(bar.open);
        self.high.push(bar.high);
        self.low.push(bar.low);
        self.close.push(bar.close);
        self.volume.push(bar.volume);
        self.value.push(bar.close * bar.volume);
        for (field, column) in &mut self.materials {
            column.push(if *field == SeriesField::Time { kst_clock(bar.t) } else { bar.materials.get(*field) });
        }
    }

    fn truncate(&mut self, len: usize) {
        for column in [&mut self.open, &mut self.high, &mut self.low, &mut self.close, &mut self.volume, &mut self.value] {
            column.truncate(len);
        }
        for (_, column) in &mut self.materials {
            column.truncate(len);
        }
        for column in &mut self.columns {
            column.truncate(len);
        }
    }

    fn row(&self, t: usize) -> Vec<f64> {
        self.indicator.plots.iter().map(|p| self.columns[p.value.index()][t]).collect()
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
        let at_least = |i: usize, min: f64| -> Result<usize, ExecError> {
            let value = scalars[args[i].index()];
            if value.fract() != 0.0 || value < min || value > limits::LENGTH_MAX {
                return Err(ExecError::BadLength { function: builtin.name(), value });
            }
            Ok(value as usize)
        };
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

    fn step(&self, id: ExprId, t: usize, state: &mut State, fast: &mut Vec<f64>, slow: &mut Vec<f64>) -> f64 {
        if let Some(v) = self.pointwise(id, |child| self.columns[child.index()][t]) {
            return v;
        }
        let (builtin, args) = match self.indicator.graph.node(id) {
            Node::Series(field) => return self.series(*field)[t],
            Node::Call(builtin, args) => (*builtin, args),
            _ => unreachable!("지표에는 상위 봉 식이 없다"),
        };
        let column = |i: usize| self.columns[args[i].index()].as_slice();
        match state {
            State::Stateless => match builtin {
                Builtin::TrueRange => k::true_range_at(&self.high, &self.low, &self.close, t),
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
                let v = if builtin == Builtin::Atr { k::true_range_at(&self.high, &self.low, &self.close, t) } else { column(0)[t] };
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
                let (slow_k, slow_d) = stochastic.step(&self.high, &self.low, &self.close, fast, slow, t);
                if builtin == Builtin::StochK { slow_k } else { slow_d }
            }
            State::Midpoint(midpoint) => midpoint.step(&self.high, &self.low, t),
            State::Midpoints(conversion, base) => (conversion.step(&self.high, &self.low, t) + base.step(&self.high, &self.low, t)) / 2.0,
            State::Streak(streak) => number(streak.step(column(0), t)),
            State::Tally(tally) => tally.step(|i| truth(column(0)[i]), t),
            State::Since(since) => since.step(truth(column(0)[t]), t),
            State::Running(running) => running.step(column(0)[t]),
        }
    }
}
