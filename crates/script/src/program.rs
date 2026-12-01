use crate::diagnostic::Span;
use crate::graph::{ExprId, Graph, ParamId};

#[derive(Debug, Clone)]
pub struct Program {
    pub graph: Graph,
    pub params: Vec<Param>,
    pub actions: Vec<ActionAt>,
    pub strategy_span: Option<Span>,
    pub period_span: Option<Span>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Param {
    pub id: ParamId,
    pub name: Option<String>,
    pub default: f64,
    pub low: f64,
    pub high: f64,
    pub step: Option<f64>,
    pub label: Option<String>,
    pub span: Span,
    pub default_span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Period {
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

impl Period {
    pub const ALL: [Period; 5] = [Period::Day, Period::Week, Period::Month, Period::Quarter, Period::Year];

    pub fn code(self) -> &'static str {
        match self {
            Period::Day => "1D",
            Period::Week => "1W",
            Period::Month => "1M",
            Period::Quarter => "1Q",
            Period::Year => "1Y",
        }
    }
}

pub const MINUTE_PERIODS: [&str; 5] = ["1m", "5m", "15m", "30m", "60m"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Sizing {
    Equal,
    Fraction(ExprId),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Strategy { name: String, period: Period, start: Option<String>, end: Option<String>, capital: ExprId },
    Buy { when: ExprId, rank: Option<ExprId>, max_positions: ExprId, size: Sizing },
    Sell { when: ExprId, label: Option<String> },
    StopLoss { pct: ExprId },
    TakeProfit { pct: ExprId },
    TrailingStop { pct: ExprId },
    TimeStop { bars: ExprId },
    Costs { commission: ExprId, slippage: ExprId, tax: ExprId },
    Plot { value: ExprId, label: String },
    Universe { markets: Vec<String>, exclude: Vec<String>, filter: Option<ExprId> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ActionAt {
    pub action: Action,
    pub span: Span,
}

impl Action {
    pub fn exprs(&self) -> Vec<ExprId> {
        match self {
            Action::Strategy { capital, .. } => vec![*capital],
            Action::Buy { when, rank, max_positions, size } => {
                let mut ids = vec![*when, *max_positions];
                ids.extend(rank);
                if let Sizing::Fraction(f) = size {
                    ids.push(*f);
                }
                ids
            }
            Action::Sell { when, .. } => vec![*when],
            Action::StopLoss { pct } | Action::TakeProfit { pct } | Action::TrailingStop { pct } => vec![*pct],
            Action::TimeStop { bars } => vec![*bars],
            Action::Costs { commission, slippage, tax } => vec![*commission, *slippage, *tax],
            Action::Plot { value, .. } => vec![*value],
            Action::Universe { filter, .. } => filter.iter().copied().collect(),
        }
    }
}

impl Program {
    pub fn universe(&self) -> Option<(&[String], &[String], Option<ExprId>)> {
        self.actions.iter().find_map(|a| match &a.action {
            Action::Universe { markets, exclude, filter } => Some((markets.as_slice(), exclude.as_slice(), *filter)),
            _ => None,
        })
    }

    pub fn buy(&self) -> Option<&Action> {
        self.actions.iter().map(|a| &a.action).find(|a| matches!(a, Action::Buy { .. }))
    }
}
