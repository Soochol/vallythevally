use std::collections::HashMap;
use std::fmt;

use script::exec::{Bars, Column, Evaluation, ExecError};
use script::graph::{ExprId, ParamId};
use script::plan::Plan;
use script::program::{Action, Period, Program, Sizing};

use crate::input::{Date, Stock};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Size {
    Equal,
    Fraction(f64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Costs {
    pub commission: f64,
    pub slippage: f64,
    pub tax: f64,
}

impl Costs {
    pub const NONE: Costs = Costs { commission: 0.0, slippage: 0.0, tax: 0.0 };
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
    pub take_profit: Option<f64>,
    pub trailing_stop: Option<f64>,
    pub time_stop: Option<usize>,
    pub costs: Costs,
}

impl Rules {
    pub fn periods_per_year(&self) -> f64 {
        match self.period {
            Period::Day => 252.0,
            Period::Week => 52.0,
            Period::Month => 12.0,
            Period::Quarter => 4.0,
            Period::Year => 1.0,
        }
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
            StrategyError::BadValue { what, value } => write!(f, "{what} 값 {value}을 쓸 수 없습니다."),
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
}

pub struct Strategy {
    program: Program,
    plan: Plan,
    params: Vec<(ParamId, f64)>,
    rules: Rules,
    entry: ExprId,
    rank: Option<ExprId>,
    exits: Vec<(ExprId, Option<String>)>,
}

fn evaluation<'p, 'b>(program: &'p Program, plan: &'p Plan, bars: Bars<'b>, params: &[(ParamId, f64)]) -> Result<Evaluation<'p, 'b>, ExecError> {
    let mut evaluation = Evaluation::new(program, plan, bars);
    for &(id, value) in params {
        evaluation.set_param(id, value)?;
    }
    evaluation.run()?;
    Ok(evaluation)
}

impl Strategy {
    pub fn new(program: Program) -> Result<Strategy, StrategyError> {
        Strategy::with_params(program, &[])
    }

    pub fn with_params(program: Program, params: &[(ParamId, f64)]) -> Result<Strategy, StrategyError> {
        let plan = Plan::new(&program);
        let empty: [f64; 0] = [];
        let bars = Bars::new(&empty, &empty, &empty, &empty, &empty, &empty)?;
        let scalars = evaluation(&program, &plan, bars, params)?;
        let number = |id: ExprId| match scalars.column(id) {
            Some(Column::Number(v)) => *v,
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
            take_profit: None,
            trailing_stop: None,
            time_stop: None,
            costs: Costs { commission: 0.015 / 100.0, slippage: 0.1 / 100.0, tax: 0.0 },
        };
        let mut entry = None;
        let mut rank = None;
        let mut exits = Vec::new();
        let percent = |what: &'static str, value: f64| if value.is_finite() && value > 0.0 && value <= 100.0 { Ok(value / 100.0) } else { Err(StrategyError::BadValue { what, value }) };
        for at in &program.actions {
            match &at.action {
                Action::Strategy { name, period, start, end, capital } => {
                    rules.name = name.clone();
                    rules.period = *period;
                    rules.start = start.as_deref().and_then(Date::parse);
                    rules.end = end.as_deref().and_then(Date::parse);
                    rules.capital = number(*capital);
                }
                Action::Buy { when, rank: order, max_positions, size } => {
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
                    };
                }
                Action::Sell { when, label } => exits.push((*when, label.clone())),
                Action::StopLoss { pct } => rules.stop_loss = Some(percent("`stop_loss`", number(*pct))?),
                Action::TakeProfit { pct } => {
                    let level = percent("`take_profit`", number(*pct))?;
                    rules.take_profit = Some(rules.take_profit.map_or(level, |t: f64| t.min(level)));
                }
                Action::TrailingStop { pct } => rules.trailing_stop = Some(percent("`trailing_stop`", number(*pct))?),
                Action::TimeStop { bars } => {
                    let bars = number(*bars);
                    if !(bars.fract() == 0.0 && bars >= 1.0) {
                        return Err(StrategyError::BadValue { what: "`time_stop`", value: bars });
                    }
                    rules.time_stop = Some(bars as usize);
                }
                Action::Costs { commission, slippage, tax } => {
                    rules.costs = Costs { commission: number(*commission) / 100.0, slippage: number(*slippage) / 100.0, tax: number(*tax) / 100.0 };
                }
                Action::Plot { .. } => {}
            }
        }
        if !(rules.capital.is_finite() && rules.capital > 0.0) {
            return Err(StrategyError::BadValue { what: "`capital`", value: rules.capital });
        }
        let entry = entry.ok_or(StrategyError::NoBuy)?;
        drop(scalars);
        Ok(Strategy { program, plan, params: params.to_vec(), rules, entry, rank, exits })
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
        format!("{:?}|{}|{:?}|{:?}", self.rules, text(self.entry), self.rank.map(text), exits)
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

    pub fn signals(&self, stock: &Stock) -> Result<Signals, StrategyError> {
        let bars = Bars::new(stock.open, stock.high, stock.low, stock.close, stock.volume, stock.value)?;
        let mut evaluation = evaluation(&self.program, &self.plan, bars, &self.params)?;
        Ok(self.extract(&mut evaluation, stock.close.len(), true))
    }

    pub fn sweep_signals(&self, stock: &Stock, cells: &[Vec<(ParamId, f64)>]) -> Vec<Result<Signals, StrategyError>> {
        let bars = match Bars::new(stock.open, stock.high, stock.low, stock.close, stock.volume, stock.value) {
            Ok(bars) => bars,
            Err(e) => return cells.iter().map(|_| Err(StrategyError::Exec(e.clone()))).collect(),
        };
        let mut evaluation = Evaluation::new(&self.program, &self.plan, bars);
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
        let entry = truth(self.entry);
        let exits = self.exits.iter().map(|(id, label)| Exit { when: truth(*id), label: label.clone() }).collect();
        let rank = self.rank.map(|id| match evaluation.column(id) {
            Some(Column::Series(v)) => v.clone(),
            Some(Column::Number(n)) => vec![*n; len],
            _ => vec![f64::NAN; len],
        });
        Signals { entry, rank, exits }
    }
}
