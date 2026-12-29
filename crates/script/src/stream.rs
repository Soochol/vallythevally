use std::borrow::Cow;
use std::fmt;
use std::sync::Arc;

use crate::ast::CompareOp;
use crate::builtins::{Builtin, SeriesField};
use crate::calendar::{self, ChartBase};
use crate::exec::{ExecError, Lane, arith_checked, arith_column, compare, each, zipped};
use crate::fold::Folded;
use crate::graph::{ExprId, Feed, Frame, Graph, Node, Ticker};
use crate::indicator::{Indicator, Step, symbols_read};
use crate::kernels as k;
use crate::limits;
use crate::plan::reachable;
use crate::program::Period;

fn traded_or_estimated(value: f64, high: f64, low: f64, close: f64, volume: f64) -> f64 {
    if value.is_nan() { (high + low + close) / 3.0 * volume } else { value }
}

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
pub enum ChartFrame {
    Period { period: Period, bars: Vec<Bar> },
    Symbol { ticker: Ticker, bars: Vec<Bar>, forming: bool },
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

    pub(crate) fn get(&self, field: SeriesField) -> f64 {
        self.0[field as usize]
    }
}

#[derive(Debug, Clone, Copy)]
pub struct BarColumns<'a> {
    pub t: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub value: &'a [f64],
    pub materials: &'a [(SeriesField, &'a [f64])],
}

impl BarColumns<'_> {
    pub fn bar(&self, i: usize) -> Bar {
        let materials = self.materials.iter().fold(Materials::default(), |held, (field, column)| held.with(*field, column[i]));
        Bar { t: self.t[i], open: self.open[i], high: self.high[i], low: self.low[i], close: self.close[i], volume: self.volume[i], value: self.value[i], materials }
    }

    pub fn checked(self) -> Result<Self, ExecError> {
        let expected = self.t.len();
        let columns = [("open", self.open), ("high", self.high), ("low", self.low), ("close", self.close), ("volume", self.volume), ("value", self.value)];
        match columns.into_iter().chain(self.materials.iter().map(|&(field, column)| (field.name(), column))).find(|(_, column)| column.len() != expected) {
            Some((field, column)) => Err(ExecError::LengthMismatch { field, len: column.len(), expected }),
            None => Ok(self),
        }
    }

    pub fn traded_values(&self) -> impl Iterator<Item = f64> + '_ {
        (0..self.value.len()).map(|i| traded_or_estimated(self.value[i], self.high[i], self.low[i], self.close[i], self.volume[i]))
    }

    fn acceptable(&self) -> bool {
        let finite = |column: &[f64]| column.iter().fold(true, |all, v| all & v.is_finite());
        let ascending = self.t.iter().zip(self.t.iter().skip(1)).fold(true, |all, (earlier, later)| all & (earlier < later));
        ascending && [self.t, self.open, self.high, self.low, self.close, self.volume].into_iter().all(finite) && self.value.iter().fold(true, |all, v| all & !v.is_infinite())
    }
}

pub trait ChartBars {
    fn record(self, tape: &mut Tape) -> Result<(), RunError>;
}

impl<I: IntoIterator<Item = Bar>> ChartBars for I {
    fn record(self, tape: &mut Tape) -> Result<(), RunError> {
        let bars = self.into_iter();
        tape.reserve(bars.size_hint().0);
        for bar in bars {
            tape.push_next(&bar)?;
        }
        Ok(())
    }
}

impl ChartBars for BarColumns<'_> {
    fn record(self, tape: &mut Tape) -> Result<(), RunError> {
        self.checked().map_err(RunError::Exec)?;
        if tape.len() > 0 || !self.acceptable() {
            return (0..self.t.len()).map(|i| self.bar(i)).record(tape);
        }
        tape.take_columns(&self);
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum RunError {
    Exec(ExecError),
    NotAscending { index: usize },
    NotFinite { index: usize, field: &'static str },
    UnreadableMinutes { minutes: u32, base: ChartBase },
}

impl fmt::Display for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RunError::Exec(error) => error.fmt(f),
            RunError::NotAscending { index } => write!(f, "봉 시각이 오름차순이 아닙니다: {index}번째"),
            RunError::NotFinite { index, field } => write!(f, "봉 {field} 값이 유한한 수가 아닙니다: {index}번째"),
            RunError::UnreadableMinutes { minutes, base: ChartBase::Minute(chart) } if minutes <= chart => write!(f, "`tf`의 {minutes}분봉은 {chart}분봉 차트보다 길지 않아 읽을 수 없습니다. 차트보다 긴 분봉을 쓰세요."),
            RunError::UnreadableMinutes { minutes, base: ChartBase::Minute(chart) } => write!(f, "`tf`의 {minutes}분봉은 {chart}분봉 차트로 나누어떨어지지 않아 읽을 수 없습니다. {chart}분의 배수인 분봉을 쓰세요."),
            RunError::UnreadableMinutes { minutes, base } => write!(f, "`tf`의 {minutes}분봉은 {} 차트에서 읽을 수 없습니다. 분봉 차트에서 쓰거나 일봉 이상의 `tf`를 쓰세요.", base.korean()),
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
    Carried,
    Study(k::Study, [Option<ExprId>; 2]),
}

impl State {
    fn shared(&self) -> State {
        match self {
            State::Convergence(convergence) => State::Convergence(convergence.clone()),
            State::Stochastic(stochastic) => State::Stochastic(stochastic.clone()),
            State::Study(study, inputs) => State::Study(study.shared(), *inputs),
            _ => unreachable!("함께 계산하는 함수의 상태만 나눈다"),
        }
    }
}

#[derive(Debug)]
struct Cell {
    id: ExprId,
    state: State,
    fast: Vec<f64>,
    slow: Vec<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Extra {
    Start,
    Field(SeriesField),
}

#[derive(Debug, Default)]
pub struct Tape {
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    value: Vec<f64>,
    days: Option<Vec<u32>>,
    extras: Vec<(Extra, Vec<f64>)>,
    columns: Vec<Vec<f64>>,
    last_t: Option<f64>,
}

#[derive(Debug)]
struct Track {
    tape: Tape,
    cells: Vec<Cell>,
    forming: Option<Bar>,
    carrying: Option<Box<Carrying>>,
}

#[derive(Debug)]
struct Carrying {
    at: Vec<usize>,
    wide: Vec<(ExprId, usize)>,
    scratch: Scratch,
}

#[derive(Debug, Default)]
struct Scratch {
    held: Vec<f64>,
    registers: Vec<f64>,
}

#[derive(Debug)]
enum Align {
    Finished(Vec<i64>),
    Closed(f64),
    Same,
    Never,
}

#[derive(Debug)]
struct Read {
    feed: Feed,
    align: Align,
    track: Track,
}

#[derive(Debug)]
struct Script {
    indicator: Arc<Indicator>,
    params: Vec<f64>,
}

#[derive(Debug, Clone, Copy)]
struct Code<'a> {
    graph: &'a Graph,
    params: &'a [f64],
}

#[derive(Debug, Clone, Copy)]
struct Below<'a> {
    base: ChartBase,
    reads: &'a [Read],
}

#[derive(Debug)]
pub struct IndicatorRun {
    script: Script,
    base: ChartBase,
    reads: Vec<Read>,
    outputs: Vec<ExprId>,
    track: Track,
}

impl IndicatorRun {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl ChartBars) -> Result<Self, RunError> {
        Self::with_frames(indicator, params, ChartBase::Day, Vec::new(), bars)
    }

    pub fn with_frames(indicator: Indicator, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl ChartBars) -> Result<Self, RunError> {
        Self::computing(indicator.outputs(), Arc::new(indicator), params, base, frames, bars)
    }

    pub(crate) fn computing(outputs: Vec<ExprId>, indicator: Arc<Indicator>, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl ChartBars) -> Result<Self, RunError> {
        let used = reachable(&indicator.graph, outputs.iter().copied());
        let params = indicator.params.iter().enumerate().map(|(i, p)| params.get(i).copied().unwrap_or(p.default)).collect();
        let script = Script { indicator, params };
        let code = script.code();
        let graph = code.graph;

        let mut reads: Vec<Read> = Vec::new();
        let feeds = Period::ALL.into_iter().chain(Period::MINUTES).map(Feed::Period).chain(symbols_read(graph, &used).into_iter().map(Feed::Symbol));
        for feed in feeds {
            let roots: Vec<ExprId> = used
                .iter()
                .filter_map(|&id| match graph.node(id) {
                    Node::Read(wanted, inner) if *wanted == feed => Some(*inner),
                    _ => None,
                })
                .collect();
            if roots.is_empty() {
                continue;
            }
            reads.push(script.read(feed, &reachable(graph, roots), base, &frames)?);
        }

        let order: Vec<ExprId> = used.into_iter().filter(|&id| !matches!(graph.frame(id), Frame::Read(_))).collect();
        let clocked = reads.iter().any(|read| matches!(read.align, Align::Closed(_) | Align::Same));
        let dated = reads.iter().any(|read| matches!(read.align, Align::Finished(_))) || order.iter().any(|&id| matches!(graph.node(id), Node::Call(Builtin::CumDay, _)));
        let mut tape = code.tape(&order, dated.then(Vec::new), clocked);
        bars.record(&mut tape)?;
        let mut cells = code.cells(&order).map_err(RunError::Exec)?;
        code.settle(&mut cells, &mut tape, Below { base, reads: &reads });
        Ok(IndicatorRun { track: Track::new(code, tape, cells), script, base, reads, outputs })
    }

    pub fn indicator(&self) -> &Indicator {
        &self.script.indicator
    }

    pub fn len(&self) -> usize {
        self.track.tape.len()
    }

    pub fn is_empty(&self) -> bool {
        self.track.tape.len() == 0
    }

    pub fn line(&self, index: usize) -> Option<&[f64]> {
        self.outputs.get(index).map(|id| self.track.tape.columns[id.index()].as_slice())
    }

    pub fn push_confirmed(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        let t = self.len();
        self.track.push(self.script.code(), &bar, Below { base: self.base, reads: &self.reads })?;
        Ok(self.row(t))
    }

    pub fn preview(&mut self, bar: Bar) -> Result<Vec<f64>, RunError> {
        let t = self.len();
        self.track.form(self.script.code(), &bar, Below { base: self.base, reads: &self.reads })?;
        let row = self.row(t);
        self.track.truncate(t);
        Ok(row)
    }

    pub fn advance_symbol(&mut self, ticker: Ticker, bar: Bar, confirmed: bool) -> Result<(), RunError> {
        let Some(read) = self.reads.iter_mut().find(|read| read.feed == Feed::Symbol(ticker)) else { return Ok(()) };
        read.track.advance(self.script.code(), bar, confirmed, Below { base: self.base, reads: &[] })
    }

    fn row(&self, t: usize) -> Vec<f64> {
        self.outputs.iter().map(|id| self.track.tape.columns[id.index()][t]).collect()
    }
}

impl Track {
    fn new(code: Code, tape: Tape, cells: Vec<Cell>) -> Track {
        let at: Vec<usize> = (0..cells.len()).filter(|&at| matches!(cells[at].state, State::Carried)).collect();
        let wide = at.iter().map(|&at| (cells[at].id, code.width(cells[at].id))).filter(|&(_, width)| width > 1).collect();
        let carrying = (!at.is_empty()).then(|| Box::new(Carrying { at, wide, scratch: Scratch::default() }));
        Track { tape, cells, forming: None, carrying }
    }

    fn truncate(&mut self, len: usize) {
        let Some(carrying) = &self.carrying else { return self.tape.truncate(len) };
        let wide: Vec<Vec<f64>> = carrying.wide.iter().map(|&(id, _)| std::mem::take(&mut self.tape.columns[id.index()])).collect();
        self.tape.truncate(len);
        for (&(id, width), mut column) in carrying.wide.iter().zip(wide) {
            column.truncate(len * width);
            self.tape.columns[id.index()] = column;
        }
    }

    fn next_carried(&self, from: usize) -> Option<usize> {
        self.carrying.as_ref()?.at.iter().copied().find(|&at| at >= from)
    }

    fn carry(&mut self, code: Code, at: usize, t: usize) {
        if let Some(carrying) = &mut self.carrying {
            code.carry(&mut self.tape, self.cells[at].id, t, &mut carrying.scratch);
        }
    }

    fn push(&mut self, code: Code, bar: &Bar, below: Below) -> Result<(), RunError> {
        let t = self.tape.len();
        self.tape.push_next(bar)?;
        if self.carrying.is_some() {
            self.push_carrying(code, t, below);
            return Ok(());
        }
        for cell in &mut self.cells {
            let v = code.step(&self.tape, below, cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
        Ok(())
    }

    fn push_carrying(&mut self, code: Code, t: usize, below: Below) {
        for at in 0..self.cells.len() {
            let cell = &mut self.cells[at];
            if matches!(cell.state, State::Carried) {
                self.carry(code, at, t);
                continue;
            }
            let v = code.step(&self.tape, below, cell.id, t, &mut cell.state, &mut cell.fast, &mut cell.slow);
            self.tape.columns[cell.id.index()].push(v);
        }
    }

    fn form(&mut self, code: Code, bar: &Bar, below: Below) -> Result<(), RunError> {
        let t = self.tape.len();
        let last_t = self.tape.last_t;
        self.tape.push_next(bar)?;
        let mut from = 0;
        loop {
            let carried = self.next_carried(from);
            let until = carried.unwrap_or(self.cells.len());
            for cell in &mut self.cells[from..until] {
                let mut state = cell.state.clone();
                let v = code.step(&self.tape, below, cell.id, t, &mut state, &mut cell.fast, &mut cell.slow);
                self.tape.columns[cell.id.index()].push(v);
                cell.fast.truncate(t);
                cell.slow.truncate(t);
            }
            let Some(at) = carried else { break };
            self.carry(code, at, t);
            from = at + 1;
        }
        self.tape.last_t = last_t;
        Ok(())
    }

    fn advance(&mut self, code: Code, bar: Bar, confirmed: bool, below: Below) -> Result<(), RunError> {
        let settled = self.tape.len() - usize::from(self.forming.is_some());
        self.tape.accepts(&bar, settled)?;
        if let Some(held) = self.forming.take() {
            self.truncate(settled);
            if bar.t > held.t {
                self.push(code, &held, below)?;
            }
        }
        if confirmed {
            return self.push(code, &bar, below);
        }
        self.form(code, &bar, below)?;
        self.forming = Some(bar);
        Ok(())
    }
}

impl Read {
    fn visible(&self, base: ChartBase, chart: &Tape, t: usize) -> Option<usize> {
        match &self.align {
            Align::Finished(ends) => {
                let limit = base.last_day(calendar::numbered_day(chart.days.as_ref()?[t]));
                ends.partition_point(|&end| end <= limit).checked_sub(1)
            }
            Align::Closed(span) => {
                let start = chart.starts()[t];
                self.track.tape.starts().partition_point(|&held| held + span <= start).checked_sub(1)
            }
            Align::Same => {
                let start = chart.starts()[t];
                self.track.tape.starts().binary_search_by(|held| held.total_cmp(&start)).ok()
            }
            Align::Never => None,
        }
    }
}

#[derive(Debug)]
pub(crate) struct Replay<'a> {
    code: Code<'a>,
    track: Track,
}

impl<'a> Replay<'a> {
    pub(crate) fn new(graph: &'a Graph, params: &'a [f64], order: &[ExprId]) -> Result<Self, ExecError> {
        let code = Code { graph, params };
        let tape = code.tape(order, None, false);
        let cells = code.cells(order)?;
        Ok(Replay { track: Track::new(code, tape, cells), code })
    }

    pub(crate) fn materials(&self) -> impl Iterator<Item = SeriesField> + '_ {
        self.track.tape.extras.iter().filter_map(|(held, _)| match held {
            Extra::Field(field) => Some(*field),
            Extra::Start => None,
        })
    }

    pub(crate) fn push(&mut self, bar: &Bar) -> Result<(), ExecError> {
        self.track.push(self.code, bar, Below { base: ChartBase::Day, reads: &[] }).map_err(|error| self.refused(error))
    }

    pub(crate) fn preview(&mut self, bar: &Bar, roots: &[ExprId], rows: &mut [Vec<f64>]) -> Result<(), ExecError> {
        let t = self.track.tape.len();
        self.track.form(self.code, bar, Below { base: ChartBase::Day, reads: &[] }).map_err(|error| self.refused(error))?;
        for (row, id) in rows.iter_mut().zip(roots) {
            row.push(self.track.tape.columns[id.index()][t]);
        }
        self.track.truncate(t);
        Ok(())
    }

    fn refused(&self, error: RunError) -> ExecError {
        match error {
            RunError::Exec(error) => error,
            RunError::NotFinite { index, field } => ExecError::BadBar { index, field },
            RunError::NotAscending { .. } | RunError::UnreadableMinutes { .. } => ExecError::UnorderedVisible { index: self.track.tape.len() },
        }
    }
}

#[derive(Debug)]
pub struct IndicatorTrace {
    run: IndicatorRun,
}

impl IndicatorTrace {
    pub fn new(indicator: Indicator, params: &[f64], bars: impl ChartBars) -> Result<Self, RunError> {
        Self::with_frames(indicator, params, ChartBase::Day, Vec::new(), bars)
    }

    pub fn with_frames(indicator: Indicator, params: &[f64], base: ChartBase, frames: Vec<ChartFrame>, bars: impl ChartBars) -> Result<Self, RunError> {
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

fn closed_span(base: ChartBase, minutes: u32) -> Result<f64, RunError> {
    match base {
        ChartBase::Minute(chart) if minutes > chart && minutes.is_multiple_of(chart) => Ok(f64::from(minutes * 60)),
        _ => Err(RunError::UnreadableMinutes { minutes, base }),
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

    fn accepts(&self, bar: &Bar, index: usize) -> Result<(), RunError> {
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
        Ok(())
    }

    fn push_next(&mut self, bar: &Bar) -> Result<(), RunError> {
        self.accepts(bar, self.len())?;
        self.last_t = Some(bar.t);
        self.open.push(bar.open);
        self.high.push(bar.high);
        self.low.push(bar.low);
        self.close.push(bar.close);
        self.volume.push(bar.volume);
        self.value.push(traded_or_estimated(bar.value, bar.high, bar.low, bar.close, bar.volume));
        if let Some(days) = &mut self.days {
            days.push(calendar::day_number(bar.t));
        }
        for (held, column) in &mut self.extras {
            column.push(match *held {
                Extra::Field(SeriesField::Time) => calendar::kst_clock(bar.t),
                Extra::Field(field) => bar.materials.get(field),
                Extra::Start => bar.t,
            });
        }
        Ok(())
    }

    fn reserve(&mut self, more: usize) {
        for column in [&mut self.open, &mut self.high, &mut self.low, &mut self.close, &mut self.volume, &mut self.value] {
            column.reserve(more);
        }
        if let Some(days) = &mut self.days {
            days.reserve(more);
        }
        for (_, column) in &mut self.extras {
            column.reserve(more);
        }
    }

    fn take_columns(&mut self, bars: &BarColumns) {
        self.last_t = bars.t.last().copied();
        self.open.extend_from_slice(bars.open);
        self.high.extend_from_slice(bars.high);
        self.low.extend_from_slice(bars.low);
        self.close.extend_from_slice(bars.close);
        self.volume.extend_from_slice(bars.volume);
        self.value.extend(bars.traded_values());
        if let Some(days) = &mut self.days {
            days.extend(bars.t.iter().map(|&t| calendar::day_number(t)));
        }
        for (held, column) in &mut self.extras {
            match *held {
                Extra::Start => column.extend_from_slice(bars.t),
                Extra::Field(SeriesField::Time) => column.extend(bars.t.iter().map(|&t| calendar::kst_clock(t))),
                Extra::Field(field) => match bars.materials.iter().rev().find(|(given, _)| *given == field) {
                    Some((_, values)) => column.extend_from_slice(values),
                    None => column.resize(bars.t.len(), f64::NAN),
                },
            }
        }
    }

    fn truncate(&mut self, len: usize) {
        for column in [&mut self.open, &mut self.high, &mut self.low, &mut self.close, &mut self.volume, &mut self.value] {
            column.truncate(len);
        }
        if let Some(days) = &mut self.days {
            days.truncate(len);
        }
        for (_, column) in &mut self.extras {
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
            field => self.extra(Extra::Field(field)),
        }
    }

    fn starts(&self) -> &[f64] {
        self.extra(Extra::Start)
    }

    fn extra(&self, wanted: Extra) -> &[f64] {
        self.extras.iter().find(|(held, _)| *held == wanted).map(|(_, column)| column.as_slice()).expect("지표 검사가 막지 않은 재료는 모두 담는다")
    }
}

impl Script {
    fn code(&self) -> Code<'_> {
        Code { graph: &self.indicator.graph, params: &self.params }
    }

    fn read(&self, feed: Feed, order: &[ExprId], base: ChartBase, frames: &[ChartFrame]) -> Result<Read, RunError> {
        let mut bars: Vec<&Bar> = Vec::new();
        let mut forming = false;
        for frame in frames {
            match frame {
                ChartFrame::Period { period, bars: held } if feed == Feed::Period(*period) => bars.extend(held),
                ChartFrame::Symbol { ticker, bars: held, forming: open } if feed == Feed::Symbol(*ticker) && !held.is_empty() => {
                    bars.extend(held);
                    forming = *open;
                }
                _ => {}
            }
        }
        let span = match feed {
            Feed::Period(period) => period.minutes().map(|minutes| closed_span(base, minutes)).transpose()?,
            Feed::Forming(_) | Feed::Symbol(_) => None,
        };
        let clocked = !matches!(feed, Feed::Period(period) if !period.is_minute());
        let settled = bars.len() - usize::from(forming);
        let code = self.code();
        let mut tape = code.tape(order, clocked.then(Vec::new), clocked);
        tape.reserve(settled);
        for bar in &bars[..settled] {
            tape.push_next(bar)?;
        }
        let align = match (feed, span) {
            (_, Some(span)) => Align::Closed(span),
            (Feed::Symbol(_), None) => Align::Same,
            (Feed::Period(period), None) if base.shorter_than(period) => Align::Finished(bars.iter().map(|bar| calendar::next_start(period, calendar::kst_day(bar.t))).collect()),
            (Feed::Period(_) | Feed::Forming(_), None) => Align::Never,
        };
        let mut track = Track::new(code, tape, code.cells(order).map_err(RunError::Exec)?);
        code.settle(&mut track.cells, &mut track.tape, Below { base, reads: &[] });
        for &bar in &bars[settled..] {
            track.advance(code, *bar, false, Below { base, reads: &[] })?;
        }
        Ok(Read { feed, align, track })
    }
}

impl Code<'_> {
    fn tape(&self, order: &[ExprId], days: Option<Vec<u32>>, clocked: bool) -> Tape {
        let materials = order.iter().filter_map(|&id| match self.graph.node(id) {
            Node::Series(field) if field.is_chart_material() || *field == SeriesField::Time => Some(Extra::Field(*field)),
            Node::SeriesIn(field, Feed::Forming(_)) if field.is_market() => Some(Extra::Field(*field)),
            _ => None,
        });
        let extras = clocked.then_some(Extra::Start).into_iter().chain(materials).map(|held| (held, Vec::new())).collect();
        Tape { days, extras, columns: vec![Vec::new(); self.graph.len()], ..Tape::default() }
    }

    fn cells(&self, order: &[ExprId]) -> Result<Vec<Cell>, ExecError> {
        let scalars = self.scalars(order);
        order.iter().map(|&id| Ok(Cell { id, state: self.state(id, &scalars)?, fast: Vec::new(), slow: Vec::new() })).collect()
    }

    fn settle(&self, cells: &mut [Cell], tape: &mut Tape, below: Below) {
        let mut settled = vec![false; cells.len()];
        for at in 0..cells.len() {
            if settled[at] {
                continue;
            }
            let (cell, later) = cells[at..].split_first_mut().expect("`at`은 칸 안에 있다");
            let Some((builtin, args)) = self.stateful(cell) else {
                tape.columns[cell.id.index()] = self.column(tape, below, cell.id);
                continue;
            };
            let together = self.graph.computed_with(cell.id);
            let together: Vec<(Builtin, usize)> = together.into_iter().filter_map(|(other, id)| Some((other, later.iter().position(|cell| cell.id == id)?))).collect();
            let wanted: Vec<Builtin> = std::iter::once(builtin).chain(together.iter().map(|&(other, _)| other)).collect();
            let mut lines = self.lines(tape, args, cell, &wanted).into_iter().map(|(_, values)| k::finite_column(values));
            tape.columns[cell.id.index()] = lines.next().expect("바라는 함수마다 선 하나를 낸다");
            for ((_, ahead), values) in together.into_iter().zip(lines) {
                let id = later[ahead].id;
                tape.columns[id.index()] = values;
                later[ahead] = Cell { id, state: cell.state.shared(), fast: cell.fast.clone(), slow: cell.slow.clone() };
                settled[at + 1 + ahead] = true;
            }
        }
    }

    fn stateful(&self, cell: &Cell) -> Option<(Builtin, &[ExprId])> {
        match (self.graph.node(cell.id), &cell.state) {
            (_, State::Stateless | State::Carried) => None,
            (Node::Call(builtin, args), _) => Some((*builtin, args)),
            _ => None,
        }
    }

    fn lines(&self, tape: &Tape, args: &[ExprId], cell: &mut Cell, wanted: &[Builtin]) -> k::Lines {
        let builtin = wanted[0];
        let x = args.first().map_or(&[] as &[f64], |id| tape.columns[id.index()].as_slice());
        let (high, low, close) = (tape.high.as_slice(), tape.low.as_slice(), tape.close.as_slice());
        let (fast, slow) = (&mut cell.fast, &mut cell.slow);
        let values = match &mut cell.state {
            State::Stateless | State::Carried => unreachable!("상태 있는 함수만 들어온다"),
            State::Lag(n) => match builtin {
                Builtin::Shift => k::shift(x, *n),
                Builtin::Momentum | Builtin::Change => k::change(x, *n),
                _ => k::pct_change(x, *n),
            },
            State::Rolling(rolling) if builtin == Builtin::Sum => rolling.sums(x),
            State::Rolling(rolling) => rolling.means(x),
            State::Weighted(weighted) => weighted.whole(x),
            State::Deviation(deviation) => deviation.whole(x),
            State::Bands(mean, deviation) => {
                let (middle, spread) = (mean.means(x), deviation.whole(x));
                let widened = |side: fn(f64, f64) -> f64| middle.iter().zip(&tape.columns[args[2].index()]).zip(&spread).map(|((&middle, &width), &spread)| side(middle, width * spread)).collect();
                match builtin {
                    Builtin::BbUpper => widened(|middle, reach| middle + reach),
                    Builtin::BbLower => widened(|middle, reach| middle - reach),
                    _ => middle,
                }
            }
            State::Extreme(extreme) => extreme.whole(x),
            State::Recursive(recursive) if builtin == Builtin::Atr => recursive.whole(&k::true_range(high, low, close)),
            State::Recursive(recursive) => recursive.whole(x),
            State::Strength(strength) => strength.whole(x),
            State::Convergence(convergence) => return convergence.whole(x, wanted),
            State::Stochastic(stochastic) => return stochastic.whole(high, low, close, fast, slow, wanted),
            State::Midpoint(midpoint) => midpoint.whole(high, low),
            State::Midpoints(conversion, base) => k::halfway(conversion.whole(high, low), &base.whole(high, low)),
            State::Streak(streak) => streak.whole(x, number),
            State::Tally(tally) => tally.whole(x, truth),
            State::Since(since) => x.iter().enumerate().map(|(t, &holds)| since.step(truth(holds), t)).collect(),
            State::Running(running) => running.whole(x),
            State::Study(study, [a, b]) => {
                let input = |id: Option<ExprId>| id.map_or(&[] as &[f64], |id| tape.columns[id.index()].as_slice());
                let feed = k::Feed { open: &tape.open, high, low, close, volume: &tape.volume, days: tape.days.as_deref(), a: input(*a), b: input(*b) };
                return study.whole(builtin, &feed, fast, slow, wanted);
            }
        };
        vec![(builtin, values)]
    }

    fn scalars(&self, order: &[ExprId]) -> Vec<f64> {
        let graph = self.graph;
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

    fn column(&self, tape: &Tape, below: Below, id: ExprId) -> Vec<f64> {
        let graph = self.graph;
        let len = tape.len();
        if !graph.ty(id).is_series() {
            return vec![self.pointwise(id, |child| tape.columns[child.index()].first().copied().unwrap_or(f64::NAN)).expect("봉마다 달라지지 않는 값은 식으로만 나온다"); len];
        }
        let of = |child: ExprId| match tape.columns[child.index()].as_slice() {
            [first, ..] if !graph.ty(child).is_series() => Lane::Scalar(*first),
            values => Lane::Many(values),
        };
        match graph.node(id) {
            Node::Series(field) | Node::SeriesIn(field, _) => tape.series(*field).to_vec(),
            Node::Read(feed, inner) => {
                let missing = if graph.ty(id).is_boolean() { 0.0 } else { f64::NAN };
                let Some(read) = below.reads.iter().find(|read| read.feed == *feed) else { return vec![missing; len] };
                let values = &read.track.tape.columns[inner.index()];
                (0..len).map(|t| read.visible(below.base, tape, t).map_or(missing, |at| values[at])).collect()
            }
            Node::Arith(op, a, b) => arith_column(*op, of(*a), of(*b), len),
            Node::Compare(op, a, b) if graph.ty(*a).is_boolean() => {
                let equal = *op == CompareOp::Eq;
                zipped(of(*a), of(*b), len, |a, b| number((truth(a) == truth(b)) == equal))
            }
            Node::Compare(op, a, b) => match op {
                CompareOp::Lt => zipped(of(*a), of(*b), len, |a, b| number(a < b)),
                CompareOp::Gt => zipped(of(*a), of(*b), len, |a, b| number(a > b)),
                op => zipped(of(*a), of(*b), len, |a, b| number(compare(*op, a, b))),
            },
            Node::And(a, b) => zipped(of(*a), of(*b), len, |a, b| number(truth(a) & truth(b))),
            Node::Or(a, b) => zipped(of(*a), of(*b), len, |a, b| number(truth(a) | truth(b))),
            Node::Not(a) => each(of(*a), len, |a| number(!truth(a))),
            Node::Neg(a) => each(of(*a), len, |a: f64| -a),
            Node::Select { test, then, otherwise } => {
                let (test, then, otherwise) = (&tape.columns[test.index()][..len], &tape.columns[then.index()][..len], &tape.columns[otherwise.index()][..len]);
                test.iter().zip(then).zip(otherwise).map(|((&test, &then), &otherwise)| if truth(test) { then } else { otherwise }).collect()
            }
            Node::Call(Builtin::TrueRange, _) => k::true_range(&tape.high, &tape.low, &tape.close),
            Node::Call(builtin @ (Builtin::CrossUp | Builtin::CrossDown), args) => k::cross(&tape.columns[args[0].index()], &tape.columns[args[1].index()], *builtin == Builtin::CrossUp, number),
            Node::Call(Builtin::Abs, args) => each(of(args[0]), len, f64::abs),
            Node::Call(Builtin::Log, args) => each(of(args[0]), len, k::log),
            Node::Call(Builtin::Sqrt, args) => each(of(args[0]), len, k::sqrt),
            Node::Call(Builtin::Min, args) => zipped(of(args[0]), of(args[1]), len, k::nan_min),
            Node::Call(Builtin::Max, args) => zipped(of(args[0]), of(args[1]), len, k::nan_max),
            Node::Call(Builtin::Round, args) => zipped(of(args[0]), of(args[1]), len, k::round),
            Node::Call(Builtin::Defined, args) => each(of(args[0]), len, |a: f64| number(!a.is_nan())),
            Node::Each(x, _) => tape.columns[x.index()][..len].to_vec(),
            Node::Slot(fold, at) => tape.columns[fold.index()].iter().skip(usize::from(*at)).step_by(self.width(*fold)).copied().collect(),
            Node::Prior { start, x } => tape.columns[start.index()][..len.min(1)].iter().chain(&tape.columns[x.index()][..len.saturating_sub(1)]).copied().collect(),
            Node::Fold(fold, inputs) => {
                let input = |input: usize| Cow::Borrowed(tape.columns[inputs[input].index()].as_slice());
                match fold.run(len, input, input) {
                    Folded::Numbers(values) => values,
                    Folded::Flags(values) => values.into_iter().map(number).collect(),
                }
            }
            Node::Call(..) => unreachable!("상태 있는 함수는 lines가 낸다"),
            Node::Number(_) | Node::Bool(_) | Node::Param(_) | Node::Held(..) => unreachable!("봉마다 달라지는 마디만 남는다"),
        }
    }

    #[inline(never)]
    fn carry(&self, tape: &mut Tape, id: ExprId, t: usize, scratch: &mut Scratch) {
        let v = match self.graph.node(id) {
            Node::Fold(fold, inputs) => {
                let width = fold.width();
                scratch.held.clear();
                match t.checked_sub(1) {
                    Some(before) => scratch.held.extend_from_slice(&tape.columns[id.index()][before * width..][..width]),
                    None => scratch.held.extend(inputs[..width].iter().map(|init| tape.columns[init.index()][0])),
                }
                scratch.registers.resize(fold.ops(), 0.0);
                fold.step(&|input| tape.columns[inputs[input].index()][t], &mut scratch.held, &mut scratch.registers);
                return tape.columns[id.index()].extend_from_slice(&scratch.held);
            }
            Node::Slot(fold, at) => tape.columns[fold.index()][t * self.width(*fold) + usize::from(*at)],
            Node::Prior { start, x } => t.checked_sub(1).map_or_else(|| tape.columns[start.index()][0], |before| tape.columns[x.index()][before]),
            Node::Each(x, _) => tape.columns[x.index()][t],
            _ => unreachable!("이어 계산하는 마디만 들어온다"),
        };
        tape.columns[id.index()].push(v);
    }

    fn width(&self, id: ExprId) -> usize {
        match self.graph.node(id) {
            Node::Fold(fold, _) => fold.width(),
            _ => 1,
        }
    }

    fn state(&self, id: ExprId, scalars: &[f64]) -> Result<State, ExecError> {
        let (builtin, args) = match self.graph.node(id) {
            Node::Call(builtin, args) => (builtin, args),
            Node::Fold(..) | Node::Slot(..) | Node::Prior { .. } | Node::Each(..) => return Ok(State::Carried),
            _ => return Ok(State::Stateless),
        };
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
                let factors = operands.factors.map(|id| id.map_or(0.0, |id| scalars[id.index()]));
                State::Study(k::Study::new(builtin, length, factors).expect("나머지 함수는 모두 study다"), [operands.a, operands.b])
            }
        })
    }

    fn pointwise(&self, id: ExprId, get: impl Fn(ExprId) -> f64) -> Option<f64> {
        let graph = self.graph;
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
            Node::Series(_) | Node::Call(..) | Node::SeriesIn(..) | Node::Read(..) | Node::Held(..) | Node::Each(..) | Node::Prior { .. } | Node::Fold(..) | Node::Slot(..) => return None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn step(&self, tape: &Tape, below: Below, id: ExprId, t: usize, state: &mut State, fast: &mut Vec<f64>, slow: &mut Vec<f64>) -> f64 {
        if let Some(v) = self.pointwise(id, |child| tape.columns[child.index()][t]) {
            return v;
        }
        let (builtin, args) = match self.graph.node(id) {
            Node::Series(field) | Node::SeriesIn(field, _) => return tape.series(*field)[t],
            Node::Read(feed, inner) => {
                let found = below.reads.iter().find(|read| read.feed == *feed).and_then(|read| read.visible(below.base, tape, t).map(|at| read.track.tape.columns[inner.index()][at]));
                return found.unwrap_or(if self.graph.ty(id).is_boolean() { 0.0 } else { f64::NAN });
            }
            Node::Call(builtin, args) => (*builtin, args),
            _ => unreachable!("나머지 마디는 pointwise가 낸다"),
        };
        let column = |i: usize| tape.columns[args[i].index()].as_slice();
        let value = match state {
            State::Carried => unreachable!("이어 계산하는 마디는 carry가 낸다"),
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
            State::Convergence(convergence) => convergence.step(column(0)[t]).line(builtin),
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
            State::Study(study, [a, b]) => {
                let input = |id: Option<ExprId>| id.map_or(&[] as &[f64], |id| tape.columns[id.index()].as_slice());
                let feed = k::Feed { open: &tape.open, high: &tape.high, low: &tape.low, close: &tape.close, volume: &tape.volume, days: tape.days.as_deref(), a: input(*a), b: input(*b) };
                study.step(builtin, &feed, t, fast, slow)
            }
        };
        k::arith_value(value)
    }
}
