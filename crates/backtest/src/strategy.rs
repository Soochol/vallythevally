use std::collections::HashMap;
use std::fmt;

use script::exec::{Bars, Column, Evaluation, ExecError};
use script::graph::{ExprId, ParamId};
use script::plan::{CrossKind, CrossNode, Plan};
use script::program::{Action, Benchmark, Every, FillAt, Holdout as ScriptHoldout, Period, Program, Sizing};

use crate::input::{Date, Stock};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Size {
    Equal,
    Fraction(f64),
    Risk(f64),
    Volatility(f64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AddRule {
    pub size: f64,
    pub max_adds: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fills {
    pub volume_share: f64,
    pub price_limits: bool,
    pub halted: bool,
    pub tick: bool,
}

impl Fills {
    pub const DEFAULT: Fills = Fills { volume_share: 0.05, price_limits: true, halted: true, tick: true };
    pub const NONE: Fills = Fills { volume_share: f64::INFINITY, price_limits: false, halted: true, tick: false };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimeStop {
    pub bars: usize,
    pub at: FillAt,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TakeLevel {
    pub pct: f64,
    pub portion: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Costs {
    pub commission: f64,
    pub slippage: f64,
    pub tax: Option<f64>,
}

impl Costs {
    pub const NONE: Costs = Costs { commission: 0.0, slippage: 0.0, tax: Some(0.0) };

    pub fn sale_tax(&self, date: Date, taxed: bool) -> f64 {
        match self.tax {
            Some(tax) => tax,
            None if taxed => crate::tax::statutory_sale_tax(date),
            None => 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Holdout {
    Percent(f64),
    From(Date),
}

impl Holdout {
    pub const DEFAULT: Holdout = Holdout::Percent(0.30);

    pub fn split_index(self, dates: &[Date]) -> Option<usize> {
        if dates.len() < 2 {
            return None;
        }
        match self {
            Holdout::Percent(fraction) => {
                if !(fraction > 0.0 && fraction < 1.0) {
                    return None;
                }
                let oos = ((dates.len() as f64) * fraction).round() as usize;
                let oos = oos.clamp(1, dates.len() - 1);
                Some(dates.len() - oos)
            }
            Holdout::From(from) => {
                let split = dates.partition_point(|d| d.day_only() < from);
                (split > 0 && split < dates.len()).then_some(split)
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rules {
    pub name: String,
    pub period: Period,
    pub start: Option<Date>,
    pub end: Option<Date>,
    pub capital: f64,
    pub max_positions: usize,
    pub size: Size,
    pub stop_loss: Option<f64>,
    pub take_profit: Vec<TakeLevel>,
    pub trailing_stop: Option<f64>,
    pub time_stop: Option<TimeStop>,
    pub buy_at: FillAt,
    pub costs: Costs,
    pub universe: Option<Universe>,
    pub add: Option<AddRule>,
    pub rebalance: Option<Every>,
    pub fills: Fills,
    pub benchmark: Option<Benchmark>,
    pub holdout: Option<Holdout>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Universe {
    pub markets: Vec<String>,
    pub exclude: Vec<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct FrameInput<'a> {
    pub period: Period,
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub value: &'a [f64],
    pub market: Option<script::exec::MarketColumns<'a>>,
    pub visible: &'a [Option<u32>],
}

#[derive(Debug, Clone, PartialEq)]
pub struct CrossValues {
    pub values: Vec<Vec<f64>>,
    pub eligible: Option<Vec<bool>>,
}

impl Rules {
    pub fn periods_per_year(&self) -> f64 {
        match self.period {
            Period::Day => 252.0,
            Period::Week => 52.0,
            Period::Month => 12.0,
            Period::Quarter => 4.0,
            Period::Year => 1.0,
            minute => 252.0 * (390.0 / f64::from(minute.minutes().unwrap_or(1))).ceil(),
        }
    }

    pub fn benchmark_index(&self) -> Benchmark {
        self.benchmark.unwrap_or(match &self.universe {
            Some(universe) if !universe.markets.is_empty() && universe.markets.iter().all(|m| m == "kosdaq") => Benchmark::Kosdaq,
            _ => Benchmark::Kospi,
        })
    }

    pub fn effective_holdout(&self) -> Holdout {
        self.holdout.unwrap_or(Holdout::DEFAULT)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum StrategyError {
    Exec(ExecError),
    NoBuy,
    BadValue { what: &'static str, value: f64 },
}

impl fmt::Display for StrategyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StrategyError::Exec(e) => write!(f, "{e}"),
            StrategyError::NoBuy => write!(f, "`buy(when=…)`가 없습니다."),
            StrategyError::BadValue { what, value } => write!(f, "{what} 값 {value}{} 쓸 수 없습니다.", josa::particle(&value.to_string(), "을", "를")),
        }
    }
}

impl std::error::Error for StrategyError {}

impl From<ExecError> for StrategyError {
    fn from(e: ExecError) -> Self {
        StrategyError::Exec(e)
    }
}

#[derive(Debug, Clone)]
pub struct Exit {
    pub when: Vec<bool>,
    pub label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Signals {
    pub entry: Vec<bool>,
    pub rank: Option<Vec<f64>>,
    pub exits: Vec<Exit>,
    pub add: Option<Vec<bool>>,
    pub sizing: Option<Vec<f64>>,
    pub hold: Option<Vec<bool>>,
}

pub struct Strategy {
    program: Program,
    plan: Plan,
    params: Vec<(ParamId, f64)>,
    rules: Rules,
    entry: ExprId,
    rank: Option<ExprId>,
    exits: Vec<(ExprId, Option<String>)>,
    filter: Option<ExprId>,
    cross: Vec<CrossNode>,
    add_when: Option<ExprId>,
    sizing: Option<ExprId>,
    hold: Option<ExprId>,
}

fn with_market<'b>(bars: Bars<'b>, market: Option<script::exec::MarketColumns<'b>>) -> Result<Bars<'b>, ExecError> {
    match market {
        Some(market) => bars.with_market(market),
        None => Ok(bars),
    }
}

fn stock_bars<'b>(stock: &Stock<'b>) -> Result<Bars<'b>, ExecError> {
    let bars = Bars::new(stock.open, stock.high, stock.low, stock.close, stock.volume, stock.value)?;
    let bars = match stock.day_numbers {
        Some(day_numbers) => bars.with_days(day_numbers)?,
        None => bars,
    };
    with_market(bars, stock.market)
}

fn prepared<'p, 'b>(program: &'p Program, plan: &'p Plan, bars: Bars<'b>, frames: &[FrameInput<'b>], params: &[(ParamId, f64)]) -> Result<Evaluation<'p, 'b>, ExecError> {
    let mut evaluation = Evaluation::new(&program.graph, &program.params, plan, bars);
    for frame in frames {
        evaluation.add_frame(frame.period, with_market(Bars::new(frame.open, frame.high, frame.low, frame.close, frame.volume, frame.value)?, frame.market)?, frame.visible)?;
    }
    for &(id, value) in params {
        evaluation.set_param(id, value)?;
    }
    Ok(evaluation)
}

struct Extracted {
    rules: Rules,
    entry: ExprId,
    rank: Option<ExprId>,
    exits: Vec<(ExprId, Option<String>)>,
    filter: Option<ExprId>,
    add_when: Option<ExprId>,
    sizing: Option<ExprId>,
    hold: Option<ExprId>,
}

fn extract_rules(program: &Program, plan: &Plan, params: &[(ParamId, f64)]) -> Result<Extracted, StrategyError> {
    let empty: [f64; 0] = [];
    let bars = Bars::new(&empty, &empty, &empty, &empty, &empty, &empty)?;
    let mut scalars = prepared(program, plan, bars, &[], params)?;
    scalars.run_scalars()?;
    let number = |id: ExprId| match scalars.column(id) {
        Some(Column::Number(v)) => *v,
        Some(Column::Bool(b)) => f64::from(u8::from(*b)),
        _ => f64::NAN,
    };
    let mut rules = Rules {
        name: String::new(),
        period: Period::Day,
        start: None,
        end: None,
        capital: 1e8,
        max_positions: 10,
        size: Size::Equal,
        stop_loss: None,
        take_profit: Vec::new(),
        trailing_stop: None,
        time_stop: None,
        buy_at: FillAt::Open,
        costs: Costs { commission: 0.015 / 100.0, slippage: 0.1 / 100.0, tax: None },
        universe: None,
        add: None,
        rebalance: None,
        fills: Fills::DEFAULT,
        benchmark: None,
        holdout: None,
    };
    let mut filter = None;
    let (mut add_when, mut sizing, mut hold) = (None, None, None);
    let mut entry = None;
    let mut rank = None;
    let mut exits = Vec::new();
    let percent = |what: &'static str, value: f64| if value.is_finite() && value > 0.0 && value <= 100.0 { Ok(value / 100.0) } else { Err(StrategyError::BadValue { what, value }) };
    for at in &program.actions {
        match &at.action {
            Action::Strategy { name, period, start, end, capital, benchmark } => {
                rules.benchmark = *benchmark;
                rules.name = name.clone();
                rules.period = *period;
                rules.start = start.as_deref().and_then(Date::parse);
                rules.end = end.as_deref().and_then(Date::parse);
                rules.capital = number(*capital);
            }
            Action::Buy { when, rank: order, max_positions, size, at } => {
                rules.buy_at = *at;
                entry = Some(*when);
                rank = *order;
                let positions = number(*max_positions);
                if !(positions.fract() == 0.0 && positions >= 1.0) {
                    return Err(StrategyError::BadValue { what: "`max_positions`", value: positions });
                }
                rules.max_positions = positions as usize;
                rules.size = match size {
                    Sizing::Equal => Size::Equal,
                    Sizing::Fraction(f) => {
                        let f = number(*f);
                        if !(f > 0.0 && f <= 1.0) {
                            return Err(StrategyError::BadValue { what: "`size`", value: f });
                        }
                        Size::Fraction(f)
                    }
                    Sizing::Risk { pct, per_share } => {
                        sizing = Some(*per_share);
                        Size::Risk(percent("`size_risk`의 `risk_pct`", number(*pct))?)
                    }
                    Sizing::Volatility { target, volatility } => {
                        sizing = Some(*volatility);
                        Size::Volatility(percent("`size_volatility`의 `target`", number(*target)).or_else(|_| {
                            let t = number(*target);
                            if t.is_finite() && t > 0.0 { Ok(t / 100.0) } else { Err(StrategyError::BadValue { what: "`size_volatility`의 `target`", value: t }) }
                        })?)
                    }
                };
            }
            Action::Sell { when, label } => exits.push((*when, label.clone())),
            Action::StopLoss { pct } => rules.stop_loss = Some(percent("`stop_loss`", number(*pct))?),
            Action::TakeProfit { pct, portion } => {
                let level = percent("`take_profit`", number(*pct))?;
                let portion = number(*portion);
                if !(portion > 0.0 && portion <= 1.0) {
                    return Err(StrategyError::BadValue { what: "`take_profit`의 `portion`", value: portion });
                }
                rules.take_profit.push(TakeLevel { pct: level, portion });
                rules.take_profit.sort_by(|a, b| a.pct.total_cmp(&b.pct));
            }
            Action::TrailingStop { pct } => rules.trailing_stop = Some(percent("`trailing_stop`", number(*pct))?),
            Action::TimeStop { bars, at } => {
                let bars = number(*bars);
                let low = match at {
                    FillAt::Open => 1.0,
                    FillAt::Close => 0.0,
                };
                if !(bars.fract() == 0.0 && bars >= low) {
                    return Err(StrategyError::BadValue { what: "`time_stop`", value: bars });
                }
                rules.time_stop = Some(TimeStop { bars: bars as usize, at: *at });
            }
            Action::Costs { commission, slippage, tax } => {
                rules.costs = Costs { commission: number(*commission) / 100.0, slippage: number(*slippage) / 100.0, tax: tax.map(|t| number(t) / 100.0) };
            }
            Action::Plot { .. } => {}
            Action::AddPosition { when, size, max_adds } => {
                let (size, adds) = (number(*size), number(*max_adds));
                if !(size > 0.0 && size.is_finite() && adds.fract() == 0.0 && adds >= 1.0) {
                    return Err(StrategyError::BadValue { what: "`add_position`", value: size });
                }
                add_when = Some(*when);
                rules.add = Some(AddRule { size, max_adds: adds as usize });
            }
            Action::Fills { volume_share, price_limits, halted, tick } => {
                rules.fills = Fills { volume_share: percent("`fills`의 `volume_share`", number(*volume_share))?, price_limits: number(*price_limits) != 0.0, halted: number(*halted) != 0.0, tick: number(*tick) != 0.0 };
            }
            Action::Rebalance { every, hold: keep } => {
                rules.rebalance = Some(*every);
                hold = Some(*keep);
            }
            Action::Universe { markets, exclude, filter: condition } => {
                rules.universe = Some(Universe { markets: markets.clone(), exclude: exclude.clone() });
                filter = *condition;
            }
            Action::Holdout(holdout) => {
                rules.holdout = Some(match holdout {
                    ScriptHoldout::Percent(pct) => {
                        let value = number(*pct);
                        if !(value.is_finite() && value > 0.0 && value < 100.0) {
                            return Err(StrategyError::BadValue { what: "`holdout`", value });
                        }
                        Holdout::Percent(value / 100.0)
                    }
                    ScriptHoldout::From(text) => Holdout::From(Date::parse(text).ok_or(StrategyError::BadValue { what: "`holdout`", value: f64::NAN })?),
                });
            }
        }
    }
    if rules.buy_at == FillAt::Close && rules.time_stop.is_some_and(|stop| stop.at == FillAt::Close && stop.bars == 0) {
        return Err(StrategyError::BadValue { what: "`time_stop`", value: 0.0 });
    }
    if !(rules.capital.is_finite() && rules.capital > 0.0) {
        return Err(StrategyError::BadValue { what: "`capital`", value: rules.capital });
    }
    let entry = entry.ok_or(StrategyError::NoBuy)?;
    Ok(Extracted { rules, entry, rank, exits, filter, add_when, sizing, hold })
}

impl Strategy {
    pub fn new(program: Program) -> Result<Strategy, StrategyError> {
        Strategy::with_params(program, &[])
    }

    pub fn with_params(program: Program, params: &[(ParamId, f64)]) -> Result<Strategy, StrategyError> {
        let plan = Plan::new(&program);
        let extracted = extract_rules(&program, &plan, params)?;
        let cross = plan.cross_nodes(&program);
        Ok(Strategy {
            program,
            plan,
            params: params.to_vec(),
            rules: extracted.rules,
            entry: extracted.entry,
            rank: extracted.rank,
            exits: extracted.exits,
            filter: extracted.filter,
            cross,
            add_when: extracted.add_when,
            sizing: extracted.sizing,
            hold: extracted.hold,
        })
    }

    pub fn rules_with_params(&self, params: &[(ParamId, f64)]) -> Result<Rules, StrategyError> {
        Ok(extract_rules(&self.program, &self.plan, params)?.rules)
    }

    pub fn canonical(&self) -> String {
        let graph = &self.program.graph;
        let values = self.param_values();
        let text = |id: ExprId| {
            let mut described = graph.describe(id);
            for (i, value) in values.iter().enumerate().rev() {
                described = described.replace(&format!("param#{i}"), &format!("{value:?}"));
            }
            described
        };
        let exits: Vec<(String, Option<&String>)> = self.exits.iter().map(|(id, label)| (text(*id), label.as_ref())).collect();
        format!("{:?}|{}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}", self.rules, text(self.entry), self.rank.map(text), exits, self.filter.map(text), self.add_when.map(text), self.sizing.map(text), self.hold.map(text))
    }

    pub fn param_values(&self) -> Vec<f64> {
        self.program.params.iter().map(|p| self.params.iter().rev().find(|(id, _)| *id == p.id).map_or(p.default, |(_, v)| *v)).collect()
    }

    pub fn rules(&self) -> &Rules {
        &self.rules
    }

    pub fn program(&self) -> &Program {
        &self.program
    }

    pub fn periods(&self) -> Vec<Period> {
        self.program.graph.periods()
    }

    pub fn has_cross(&self) -> bool {
        !self.cross.is_empty()
    }

    pub fn cross_nodes(&self) -> &[CrossNode] {
        &self.cross
    }

    pub fn cross_n(&self) -> Vec<Option<usize>> {
        let empty: [f64; 0] = [];
        let Ok(bars) = Bars::new(&empty, &empty, &empty, &empty, &empty, &empty) else { return Vec::new() };
        let Ok(mut scalars) = prepared(&self.program, &self.plan, bars, &[], &self.params) else { return Vec::new() };
        if scalars.run_scalars().is_err() {
            return Vec::new();
        }
        self.cross
            .iter()
            .map(|node| match node.kind {
                CrossKind::Top { n } => match scalars.column(n) {
                    Some(Column::Number(v)) if v.is_finite() && *v >= 1.0 => Some(*v as usize),
                    _ => None,
                },
                CrossKind::Pct => None,
            })
            .collect()
    }

    pub fn signals(&self, stock: &Stock) -> Result<Signals, StrategyError> {
        self.signals_in(stock, &[], &[])
    }

    pub fn signals_in(&self, stock: &Stock, frames: &[FrameInput], provided: &[Column]) -> Result<Signals, StrategyError> {
        let bars = stock_bars(stock)?;
        let mut evaluation = prepared(&self.program, &self.plan, bars, frames, &self.params)?;
        for (node, column) in self.cross.iter().zip(provided) {
            evaluation.provide(node.id, column.clone());
        }
        evaluation.run()?;
        Ok(self.extract(&mut evaluation, stock.close.len(), true))
    }

    pub fn cross_values(&self, stock: &Stock, frames: &[FrameInput]) -> Result<CrossValues, StrategyError> {
        let bars = stock_bars(stock)?;
        let mut evaluation = prepared(&self.program, &self.plan, bars, frames, &self.params)?;
        evaluation.run_before_cross()?;
        let len = stock.close.len();
        let values = self
            .cross
            .iter()
            .map(|node| match evaluation.column(node.x) {
                Some(Column::Series(v)) => v.clone(),
                Some(Column::Number(v)) => vec![*v; len],
                _ => vec![f64::NAN; len],
            })
            .collect();
        let eligible = self.filter.map(|id| match evaluation.column(id) {
            Some(Column::Condition(v)) => v.clone(),
            Some(Column::Bool(b)) => vec![*b; len],
            _ => vec![false; len],
        });
        Ok(CrossValues { values, eligible })
    }

    pub fn sweep_signals(&self, stock: &Stock, frames: &[FrameInput], cells: &[Vec<(ParamId, f64)>]) -> Vec<Result<Signals, StrategyError>> {
        let bars = match stock_bars(stock) {
            Ok(bars) => bars,
            Err(e) => return cells.iter().map(|_| Err(StrategyError::Exec(e.clone()))).collect(),
        };
        let mut evaluation = match prepared(&self.program, &self.plan, bars, frames, &[]) {
            Ok(evaluation) => evaluation,
            Err(e) => return cells.iter().map(|_| Err(StrategyError::Exec(e.clone()))).collect(),
        };
        let base = self.param_values();
        cells
            .iter()
            .map(|cell| {
                for (index, value) in base.iter().enumerate() {
                    let id = ParamId(index as u16);
                    let wanted = cell.iter().rev().find(|(p, _)| *p == id).map_or(*value, |(_, v)| *v);
                    evaluation.set_param(id, wanted)?;
                }
                evaluation.run()?;
                Ok(self.extract(&mut evaluation, stock.close.len(), false))
            })
            .collect()
    }

    fn extract(&self, evaluation: &mut Evaluation, len: usize, consume: bool) -> Signals {
        let allowed: Option<Vec<bool>> = self.filter.and_then(|id| match evaluation.column(id) {
            Some(Column::Condition(v)) => Some(v.clone()),
            Some(Column::Bool(b)) => Some(vec![*b; len]),
            _ => None,
        });
        let condition = |id: ExprId| match evaluation.column(id) {
            Some(Column::Condition(v)) => v.clone(),
            Some(Column::Bool(b)) => vec![*b; len],
            _ => vec![false; len],
        };
        let add = self.add_when.map(condition);
        let hold = self.hold.map(condition);
        let mut remaining: HashMap<ExprId, usize> = HashMap::new();
        for id in std::iter::once(self.entry).chain(self.exits.iter().map(|(id, _)| *id)) {
            *remaining.entry(id).or_default() += 1;
        }
        let mut truth = |id: ExprId| {
            let left = remaining.get_mut(&id).map_or(0, |count| {
                *count -= 1;
                *count
            });
            match evaluation.column(id) {
                Some(Column::Bool(b)) => vec![*b; len],
                Some(Column::Condition(v)) if left > 0 || !consume => v.clone(),
                Some(Column::Condition(_)) => match evaluation.take_column(id) {
                    Some(Column::Condition(v)) => v,
                    _ => vec![false; len],
                },
                _ => vec![false; len],
            }
        };
        let mut entry = truth(self.entry);
        if let Some(allowed) = &allowed {
            entry.iter_mut().zip(allowed).for_each(|(e, a)| *e &= *a);
        }
        let exits = self.exits.iter().map(|(id, label)| Exit { when: truth(*id), label: label.clone() }).collect();
        let series = |id: ExprId| match evaluation.column(id) {
            Some(Column::Series(v)) => v.clone(),
            Some(Column::Number(n)) => vec![*n; len],
            _ => vec![f64::NAN; len],
        };
        let rank = self.rank.map(series);
        let sizing = self.sizing.map(series);
        Signals { entry, rank, exits, add, sizing, hold }
    }
}
