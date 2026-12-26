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

impl Param {
    pub fn key(&self) -> String {
        self.name.clone().unwrap_or_else(|| format!("#{}", self.id.0))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Period {
    Minute1,
    Minute3,
    Minute5,
    Minute10,
    Minute15,
    Minute30,
    Minute60,
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

impl Period {
    pub const ALL: [Period; 5] = [Period::Day, Period::Week, Period::Month, Period::Quarter, Period::Year];
    pub const MINUTES: [Period; 7] = [Period::Minute1, Period::Minute3, Period::Minute5, Period::Minute10, Period::Minute15, Period::Minute30, Period::Minute60];

    pub fn code(self) -> &'static str {
        match self {
            Period::Minute1 => "1m",
            Period::Minute3 => "3m",
            Period::Minute5 => "5m",
            Period::Minute10 => "10m",
            Period::Minute15 => "15m",
            Period::Minute30 => "30m",
            Period::Minute60 => "60m",
            Period::Day => "1D",
            Period::Week => "1W",
            Period::Month => "1M",
            Period::Quarter => "1Q",
            Period::Year => "1Y",
        }
    }

    pub fn minutes(self) -> Option<u32> {
        Some(match self {
            Period::Minute1 => 1,
            Period::Minute3 => 3,
            Period::Minute5 => 5,
            Period::Minute10 => 10,
            Period::Minute15 => 15,
            Period::Minute30 => 30,
            Period::Minute60 => 60,
            _ => return None,
        })
    }

    pub fn is_minute(self) -> bool {
        self.minutes().is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Sizing {
    Equal,
    Fraction(ExprId),
    Risk { pct: ExprId, per_share: ExprId },
    Volatility { target: ExprId, volatility: ExprId },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Every {
    Weekly,
    Monthly,
    Quarterly,
}

impl Every {
    pub const ALL: [Every; 3] = [Every::Weekly, Every::Monthly, Every::Quarterly];

    pub fn code(self) -> &'static str {
        match self {
            Every::Weekly => "weekly",
            Every::Monthly => "monthly",
            Every::Quarterly => "quarterly",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FillAt {
    Open,
    Close,
}

impl FillAt {
    pub const ALL: [FillAt; 2] = [FillAt::Open, FillAt::Close];

    pub fn code(self) -> &'static str {
        match self {
            FillAt::Open => "open",
            FillAt::Close => "close",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Benchmark {
    Kospi,
    Kosdaq,
}

impl Benchmark {
    pub const ALL: [Benchmark; 2] = [Benchmark::Kospi, Benchmark::Kosdaq];

    pub fn code(self) -> &'static str {
        match self {
            Benchmark::Kospi => "kospi",
            Benchmark::Kosdaq => "kosdaq",
        }
    }

    pub fn korean(self) -> &'static str {
        match self {
            Benchmark::Kospi => "코스피",
            Benchmark::Kosdaq => "코스닥",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Holdout {
    Percent(ExprId),
    From(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Strategy { name: String, period: Period, start: Option<String>, end: Option<String>, capital: ExprId, benchmark: Option<Benchmark> },
    Buy { when: ExprId, rank: Option<ExprId>, max_positions: ExprId, size: Sizing, at: FillAt },
    Sell { when: ExprId, label: Option<String> },
    StopLoss { pct: ExprId },
    TakeProfit { pct: ExprId, portion: ExprId },
    TrailingStop { pct: ExprId },
    TimeStop { bars: ExprId, at: FillAt },
    Costs { commission: ExprId, slippage: ExprId, tax: Option<ExprId> },
    Plot { value: ExprId, label: String },
    Universe { markets: Vec<String>, exclude: Vec<String>, filter: Option<ExprId> },
    AddPosition { when: ExprId, size: ExprId, max_adds: ExprId },
    Rebalance { every: Every, hold: ExprId },
    Fills { volume_share: ExprId, price_limits: ExprId, halted: ExprId, tick: ExprId },
    Holdout(Holdout),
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
            Action::Buy { when, rank, max_positions, size, .. } => {
                let mut ids = vec![*when, *max_positions];
                ids.extend(rank);
                match size {
                    Sizing::Equal => {}
                    Sizing::Fraction(f) => ids.push(*f),
                    Sizing::Risk { pct, per_share } => ids.extend([*pct, *per_share]),
                    Sizing::Volatility { target, volatility } => ids.extend([*target, *volatility]),
                }
                ids
            }
            Action::Sell { when, .. } => vec![*when],
            Action::StopLoss { pct } | Action::TrailingStop { pct } => vec![*pct],
            Action::TakeProfit { pct, portion } => vec![*pct, *portion],
            Action::TimeStop { bars, .. } => vec![*bars],
            Action::Costs { commission, slippage, tax } => [*commission, *slippage].into_iter().chain(*tax).collect(),
            Action::Plot { value, .. } => vec![*value],
            Action::Universe { filter, .. } => filter.iter().copied().collect(),
            Action::AddPosition { when, size, max_adds } => vec![*when, *size, *max_adds],
            Action::Rebalance { hold, .. } => vec![*hold],
            Action::Fills { volume_share, price_limits, halted, tick } => vec![*volume_share, *price_limits, *halted, *tick],
            Action::Holdout(Holdout::Percent(pct)) => vec![*pct],
            Action::Holdout(Holdout::From(_)) => Vec::new(),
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

    pub fn series_used(&self) -> std::collections::BTreeSet<crate::builtins::SeriesField> {
        (0..self.graph.len())
            .filter_map(|i| match self.graph.node(self.graph.id_at(i)) {
                crate::graph::Node::Series(field) | crate::graph::Node::SeriesIn(field, _) => Some(*field),
                _ => None,
            })
            .collect()
    }

    pub fn buy(&self) -> Option<&Action> {
        self.actions.iter().map(|a| &a.action).find(|a| matches!(a, Action::Buy { .. }))
    }
}
