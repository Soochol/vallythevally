use std::collections::VecDeque;
use std::fmt;

use crate::spec::{LineId, ValidSpec};
use crate::state::{MAX_LINES, State, Values};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BarError {
    LengthMismatch { t: usize, other: usize },
    NotAscending { index: usize },
    NotFinite { index: usize, field: &'static str },
}

impl fmt::Display for BarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BarError::LengthMismatch { t, other } => write!(f, "봉 열의 길이가 다릅니다: 시각 {t}개, 다른 열 {other}개"),
            BarError::NotAscending { index } => write!(f, "봉 시각이 오름차순이 아닙니다: {index}번째"),
            BarError::NotFinite { index, field } => write!(f, "봉 {field} 값이 유한한 수가 아닙니다: {index}번째"),
        }
    }
}

impl std::error::Error for BarError {}

fn check_bar(index: usize, prev_t: Option<i64>, bar: &BarInput) -> Result<(), BarError> {
    if prev_t.is_some_and(|prev| bar.t <= prev) {
        return Err(BarError::NotAscending { index });
    }
    if !bar.open.is_finite() {
        return Err(BarError::NotFinite { index, field: "open" });
    }
    if !bar.high.is_finite() {
        return Err(BarError::NotFinite { index, field: "high" });
    }
    if !bar.low.is_finite() {
        return Err(BarError::NotFinite { index, field: "low" });
    }
    if !bar.close.is_finite() {
        return Err(BarError::NotFinite { index, field: "close" });
    }
    if !bar.volume.is_finite() {
        return Err(BarError::NotFinite { index, field: "volume" });
    }
    check_traded_value(index, bar.traded_value)
}

fn check_traded_value(index: usize, traded_value: f64) -> Result<(), BarError> {
    if traded_value.is_infinite() {
        return Err(BarError::NotFinite { index, field: "traded_value" });
    }
    Ok(())
}

#[derive(Debug, Clone, Copy)]
pub struct Columns<'a> {
    open: &'a [f64],
    high: &'a [f64],
    low: &'a [f64],
    close: &'a [f64],
    volume: &'a [f64],
    traded_value: Option<&'a [f64]>,
    t: &'a [i64],
}

impl<'a> Columns<'a> {
    pub fn new(
        t: &'a [i64],
        open: &'a [f64],
        high: &'a [f64],
        low: &'a [f64],
        close: &'a [f64],
        volume: &'a [f64],
    ) -> Result<Self, BarError> {
        for other in [open, high, low, close, volume] {
            if other.len() != t.len() {
                return Err(BarError::LengthMismatch { t: t.len(), other: other.len() });
            }
        }
        let columns = Columns { open, high, low, close, volume, traded_value: None, t };
        for i in 0..columns.len() {
            check_bar(i, i.checked_sub(1).map(|prev| t[prev]), &columns.bar(i))?;
        }
        Ok(columns)
    }

    pub fn with_traded_value(self, traded_value: &'a [f64]) -> Result<Self, BarError> {
        if traded_value.len() != self.len() {
            return Err(BarError::LengthMismatch { t: self.len(), other: traded_value.len() });
        }
        for (index, &value) in traded_value.iter().enumerate() {
            check_traded_value(index, value)?;
        }
        Ok(Columns { traded_value: Some(traded_value), ..self })
    }

    pub fn len(&self) -> usize {
        self.t.len()
    }

    pub fn is_empty(&self) -> bool {
        self.t.is_empty()
    }

    pub fn bar(&self, i: usize) -> BarInput {
        BarInput {
            t: self.t[i],
            open: self.open[i],
            high: self.high[i],
            low: self.low[i],
            close: self.close[i],
            volume: self.volume[i],
            traded_value: self.traded_value.map_or(f64::NAN, |column| column[i]),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarInput {
    pub t: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub traded_value: f64,
}

#[derive(Debug, Clone)]
pub struct Line {
    pub id: LineId,
    pub shift: i32,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone)]
pub struct Output {
    pub lines: Vec<Line>,
}

#[derive(Debug, Clone)]
pub struct Tail {
    pub values: Vec<(LineId, f64)>,
}

#[derive(Debug, Clone)]
pub struct Engine {
    state: State,
    output: Output,
    last_t: Option<i64>,
}

impl Engine {
    pub fn new(spec: &ValidSpec, confirmed: &Columns) -> Self {
        let lines = spec
            .lines()
            .into_iter()
            .map(|id| Line {
                id,
                shift: spec.shift_of(id).unwrap_or(0),
                values: Vec::with_capacity(confirmed.len()),
            })
            .collect();
        let mut engine = Engine { state: State::new(spec), output: Output { lines }, last_t: None };
        for i in 0..confirmed.len() {
            engine.record(&confirmed.bar(i));
        }
        engine
    }

    pub fn push_confirmed(&mut self, bar: &BarInput) -> Result<Tail, BarError> {
        self.check_next(bar)?;
        Ok(self.confirm(bar))
    }

    pub fn preview(&self, current: &BarInput) -> Result<Tail, BarError> {
        self.check_next(current)?;
        Ok(self.tail(&self.state.clone().step(current)))
    }

    pub fn output(&self) -> &Output {
        &self.output
    }

    fn check_next(&self, bar: &BarInput) -> Result<(), BarError> {
        check_bar(self.output.lines[0].values.len(), self.last_t, bar)
    }

    fn confirm(&mut self, bar: &BarInput) -> Tail {
        let values = self.record(bar);
        self.tail(&values)
    }

    fn record(&mut self, bar: &BarInput) -> Values {
        let values = self.state.step(bar);
        for (line, v) in self.output.lines.iter_mut().zip(values) {
            line.values.push(v);
        }
        self.last_t = Some(bar.t);
        values
    }

    fn tail(&self, values: &[f64]) -> Tail {
        Tail { values: self.output.lines.iter().zip(values).map(|(line, v)| (line.id, *v)).collect() }
    }
}

pub fn compute(spec: &ValidSpec, bars: &Columns) -> Output {
    Engine::new(spec, bars).output
}

#[derive(Debug, Clone, Copy)]
struct LineMeta {
    id: LineId,
    shift: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct StepValues {
    ids: [LineId; MAX_LINES],
    values: Values,
    len: usize,
}

impl StepValues {
    pub fn get(&self, id: LineId) -> Option<f64> {
        (0..self.len).find(|&i| self.ids[i] == id).map(|i| self.values[i])
    }

    pub fn iter(&self) -> impl Iterator<Item = (LineId, f64)> + '_ {
        (0..self.len).map(|i| (self.ids[i], self.values[i]))
    }

    pub fn to_tail(self) -> Tail {
        Tail { values: self.iter().collect() }
    }
}

#[derive(Debug, Default, Clone)]
pub struct PreviewScratch {
    state: Option<State>,
}

#[derive(Debug, Clone)]
pub struct Folded {
    state: State,
    lines: [LineMeta; MAX_LINES],
    line_count: usize,
    last: VecDeque<Values>,
    keep: usize,
    count: usize,
    last_t: Option<i64>,
}

impl Folded {
    pub fn new(spec: &ValidSpec, keep: usize) -> Self {
        let mut lines = [LineMeta { id: LineId::Ma, shift: 0 }; MAX_LINES];
        let spec_lines = spec.lines();
        for (slot, id) in lines.iter_mut().zip(&spec_lines) {
            *slot = LineMeta { id: *id, shift: spec.shift_of(*id).unwrap_or(0) };
        }
        Folded {
            state: State::new(spec),
            lines,
            line_count: spec_lines.len(),
            last: VecDeque::with_capacity(keep),
            keep,
            count: 0,
            last_t: None,
        }
    }

    pub fn from_columns(spec: &ValidSpec, confirmed: &Columns, keep: usize) -> Self {
        let mut folded = Folded::new(spec, keep);
        for i in 0..confirmed.len() {
            folded.record(&confirmed.bar(i));
        }
        folded
    }

    pub fn push_confirmed(&mut self, bar: &BarInput) -> Result<Tail, BarError> {
        self.push_confirmed_values(bar).map(StepValues::to_tail)
    }

    pub fn push_confirmed_values(&mut self, bar: &BarInput) -> Result<StepValues, BarError> {
        self.check_next(bar)?;
        let values = self.record(bar);
        Ok(self.step_values(values))
    }

    pub fn preview(&self, current: &BarInput) -> Result<Tail, BarError> {
        self.preview_values(current).map(StepValues::to_tail)
    }

    pub fn preview_values(&self, current: &BarInput) -> Result<StepValues, BarError> {
        self.check_next(current)?;
        Ok(self.step_values(self.state.clone().step(current)))
    }

    pub fn preview_values_with(&self, current: &BarInput, scratch: &mut PreviewScratch) -> Result<StepValues, BarError> {
        self.check_next(current)?;
        let state = match &mut scratch.state {
            Some(existing) => {
                existing.copy_from(&self.state);
                existing
            }
            None => scratch.state.insert(self.state.clone()),
        };
        Ok(self.step_values(state.step(current)))
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn keep(&self) -> usize {
        self.keep
    }

    pub fn last_len(&self) -> usize {
        self.last.len()
    }

    pub fn last_t(&self) -> Option<i64> {
        self.last_t
    }

    pub fn last(&self, bars_ago: usize) -> Option<StepValues> {
        let idx = self.last.len().checked_sub(1)?.checked_sub(bars_ago)?;
        Some(self.step_values(self.last[idx]))
    }

    pub fn last_value(&self, id: LineId, bars_ago: usize) -> Option<f64> {
        let idx = self.last.len().checked_sub(1)?.checked_sub(bars_ago)?;
        let slot = (0..self.line_count).find(|&i| self.lines[i].id == id)?;
        Some(self.last[idx][slot])
    }

    pub fn line_shift(&self, id: LineId) -> Option<i32> {
        (0..self.line_count).find(|&i| self.lines[i].id == id).map(|i| self.lines[i].shift)
    }

    pub fn lines(&self) -> impl Iterator<Item = (LineId, i32)> + '_ {
        self.lines[..self.line_count].iter().map(|line| (line.id, line.shift))
    }

    pub fn bytes(&self) -> usize {
        size_of::<Self>() + self.state.heap_bytes() + self.last.capacity() * size_of::<Values>()
    }

    fn check_next(&self, bar: &BarInput) -> Result<(), BarError> {
        check_bar(self.count, self.last_t, bar)
    }

    fn record(&mut self, bar: &BarInput) -> Values {
        let values = self.state.step(bar);
        if self.keep > 0 {
            if self.last.len() == self.keep {
                self.last.pop_front();
            }
            self.last.push_back(values);
        }
        self.count += 1;
        self.last_t = Some(bar.t);
        values
    }

    fn step_values(&self, values: Values) -> StepValues {
        let mut ids = [LineId::Ma; MAX_LINES];
        for (dst, line) in ids.iter_mut().zip(&self.lines[..self.line_count]) {
            *dst = line.id;
        }
        StepValues { ids, values, len: self.line_count }
    }
}
