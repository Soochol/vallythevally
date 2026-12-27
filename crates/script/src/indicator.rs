use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use crate::ast::BinaryOp;
use crate::builtins::{Builtin, SeriesField};
use crate::diagnostic::Span;
use crate::graph::{Origin, ExprId, Feed, Graph, Node, Ticker, Ty};
use crate::plan::reachable;
use crate::program::{Param, Period};

#[derive(Debug, Clone)]
pub struct Indicator {
    pub graph: Graph,
    pub params: Vec<Param>,
    pub plots: Vec<Plot>,
    pub marks: Vec<Mark>,
    pub fills: Vec<Fill>,
    pub paints: Vec<Paint>,
    pub numbers: Vec<Number>,
    pub alerts: Vec<Alert>,
    pub steps: Vec<Step>,
    pub variables: Vec<Variable>,
    pub(crate) source: Arc<str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variable {
    pub name: String,
    pub value: ExprId,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    pub line: u32,
    pub name: Option<String>,
    pub value: ExprId,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Plot {
    pub value: ExprId,
    pub label: String,
    pub shift: i32,
    pub own_scale: bool,
    pub color: Option<ExprId>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub when: ExprId,
    pub label: String,
    pub at: MarkAt,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fill {
    pub upper: ExprId,
    pub lower: ExprId,
    pub label: String,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub when: ExprId,
    pub label: String,
    pub span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarkAt {
    Above,
    Below,
}

impl MarkAt {
    pub const ALL: [MarkAt; 2] = [MarkAt::Above, MarkAt::Below];

    pub fn wire(self) -> &'static str {
        match self {
            MarkAt::Above => "above",
            MarkAt::Below => "below",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaintKind {
    Background,
    BarColor,
}

impl PaintKind {
    pub fn wire(self) -> &'static str {
        match self {
            PaintKind::Background => "background",
            PaintKind::BarColor => "bar_color",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Paint {
    pub when: ExprId,
    pub label: String,
    pub kind: PaintKind,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Number {
    pub when: ExprId,
    pub value: ExprId,
    pub label: String,
    pub at: MarkAt,
    pub span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scale {
    Price,
    Volume,
    Other,
}

impl Scale {
    pub fn wire(self) -> &'static str {
        match self {
            Scale::Price => "price",
            Scale::Volume => "volume",
            Scale::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Candle,
    Sign,
    Plain,
}

impl Tone {
    pub fn wire(self) -> &'static str {
        match self {
            Tone::Candle => "candle",
            Tone::Sign => "sign",
            Tone::Plain => "none",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum View {
    Line,
    Bar,
}

impl View {
    pub fn wire(self) -> &'static str {
        match self {
            View::Line => "line",
            View::Bar => "bar",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Price,
    Own,
}

impl Place {
    pub fn wire(self) -> &'static str {
        match self {
            Place::Price => "price",
            Place::Own => "own",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Look {
    pub scale: Scale,
    pub tone: Tone,
    pub view: View,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub looks: Vec<Look>,
    pub series: Vec<SeriesField>,
    pub place: Place,
    pub cloud: Option<[usize; 2]>,
    pub frames: Vec<Period>,
    pub fills: Vec<Scale>,
}

impl Indicator {
    pub fn outputs(&self) -> Vec<ExprId> {
        let plots = self.plots.iter().map(|p| p.value);
        let colors = self.plots.iter().filter_map(|p| p.color);
        let marks = self.marks.iter().map(|m| m.when);
        let fills = self.fills.iter().flat_map(|f| [f.upper, f.lower]);
        let paints = self.paints.iter().map(|p| p.when);
        let numbers = self.numbers.iter().flat_map(|n| [n.value, n.when]);
        let alerts = self.alerts.iter().map(|a| a.when);
        plots.chain(colors).chain(marks).chain(fills).chain(paints).chain(numbers).chain(alerts).collect()
    }

    fn drawn_or_named(&self) -> Vec<ExprId> {
        reachable(&self.graph, self.outputs().into_iter().chain(self.steps.iter().map(|s| s.value)))
    }

    pub fn symbols(&self) -> Vec<Ticker> {
        symbols_read(&self.graph, &self.drawn_or_named())
    }

    fn is_signed(&self, id: ExprId) -> bool {
        match self.graph.node(id) {
            Node::Series(field) => is_signed_flow(*field) || is_signed_level(*field),
            Node::Arith(BinaryOp::Div, amount, _) => self.is_signed(*amount),
            Node::Call(Builtin::Cum | Builtin::CumDay, args) => self.is_signed(args[0]),
            Node::Call(Builtin::Since, args) => self.is_signed(args[1]),
            _ => false,
        }
    }

    fn is_signed_bar(&self, id: ExprId) -> bool {
        match self.graph.node(id) {
            Node::Series(field) => is_signed_flow(*field),
            Node::Arith(BinaryOp::Div, amount, _) => self.is_signed_bar(*amount),
            _ => false,
        }
    }

    pub fn layout(&self) -> Layout {
        let units = units(&self.graph);
        let scale_of = |id: ExprId| (units[id.index()] != Unit::Constant).then(|| units[id.index()].scale());
        let measured: Vec<Option<Scale>> = self.plots.iter().map(|p| scale_of(p.value)).collect();
        let bounds: Vec<[Option<Scale>; 2]> = self.fills.iter().map(|f| [scale_of(f.upper), scale_of(f.lower)]).collect();
        let shared = common(measured.iter().chain(bounds.iter().flatten()).flatten().copied()).unwrap_or(Scale::Other);
        let fills: Vec<Scale> = bounds.iter().map(|pair| common(pair.iter().flatten().copied()).unwrap_or(shared)).collect();
        let looks: Vec<Look> = self
            .plots
            .iter()
            .zip(&measured)
            .map(|(plot, scale)| {
                let tone = match self.graph.node(plot.value) {
                    Node::Series(SeriesField::Volume | SeriesField::Value | SeriesField::TradeSpeed | SeriesField::TradeAmount | SeriesField::BuyRatio) => Tone::Candle,
                    _ if self.is_signed(plot.value) => Tone::Sign,
                    _ => Tone::Plain,
                };
                let view = if tone == Tone::Candle || self.is_signed_bar(plot.value) || self.graph.ty(plot.value).is_boolean() { View::Bar } else { View::Line };
                Look { scale: scale.unwrap_or(shared), tone, view }
            })
            .collect();
        let place = if looks.iter().map(|l| l.scale).chain(fills.iter().copied()).all(|s| s == Scale::Price) { Place::Price } else { Place::Own };
        let first = |wanted: Builtin| self.plots.iter().position(|p| matches!(self.graph.node(p.value), Node::Call(builtin, _) if *builtin == wanted));
        let cloud = first(Builtin::IchimokuSpanA).zip(first(Builtin::IchimokuSpanB)).map(|(a, b)| [a, b]);
        let used = self.drawn_or_named();
        let frames = Period::ALL.into_iter().chain(Period::MINUTES).filter(|&wanted| used.iter().any(|&id| matches!(self.graph.node(id), Node::SeriesIn(_, Feed::Period(period)) if *period == wanted))).collect();
        let series: BTreeSet<SeriesField> = used
            .into_iter()
            .filter_map(|id| match self.graph.node(id) {
                Node::Series(field) => Some(*field),
                _ => None,
            })
            .collect();
        Layout { looks, series: series.into_iter().collect(), place, cloud, frames, fills }
    }
}

pub(crate) fn symbols_read(graph: &Graph, used: &[ExprId]) -> Vec<Ticker> {
    let mut symbols = Vec::new();
    for &id in used {
        if let Node::SeriesIn(_, Feed::Symbol(ticker)) = graph.node(id)
            && !symbols.contains(ticker)
        {
            symbols.push(*ticker);
        }
    }
    symbols
}

fn common(mut scales: impl Iterator<Item = Scale>) -> Option<Scale> {
    let first = scales.next()?;
    Some(if scales.all(|s| s == first) { first } else { Scale::Other })
}

fn is_signed_level(field: SeriesField) -> bool {
    matches!(field, SeriesField::ProgramDay | SeriesField::ProgramQtyDay | SeriesField::ForeignBrokerDay)
}

fn is_signed_flow(field: SeriesField) -> bool {
    matches!(
        field,
        SeriesField::ProgramNet
            | SeriesField::WhaleNet
            | SeriesField::ProgramQty
            | SeriesField::ForeignNet
            | SeriesField::InstitutionNet
            | SeriesField::ForeignBrokerNet
            | SeriesField::Revenue
            | SeriesField::OperatingIncome
            | SeriesField::InvestingCashFlow
            | SeriesField::Dps
    )
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Unit {
    Constant,
    Measured { price: i32, volume: i32, level: f64 },
    Unitless,
}

const PRICE: Unit = Unit::Measured { price: 1, volume: 0, level: 1.0 };
const VOLUME: Unit = Unit::Measured { price: 0, volume: 1, level: 1.0 };
const AMOUNT: Unit = Unit::Measured { price: 1, volume: 1, level: 1.0 };
const LEVEL_EPSILON: f64 = 1e-9;

fn measured(price: i32, volume: i32, level: f64) -> Unit {
    if price == 0 && volume == 0 { Unit::Unitless } else { Unit::Measured { price, volume, level } }
}

impl Unit {
    fn scale(self) -> Scale {
        match self {
            Unit::Measured { price, volume, level } if level > LEVEL_EPSILON => match (price, volume) {
                (1, 0) => Scale::Price,
                (0 | 1, 1) => Scale::Volume,
                _ => Scale::Other,
            },
            _ => Scale::Other,
        }
    }

    fn plus(self, other: Unit, sign: f64) -> Unit {
        match (self, other) {
            (Unit::Constant, Unit::Constant) => Unit::Constant,
            (a @ Unit::Measured { .. }, Unit::Constant) => a,
            (Unit::Constant, Unit::Measured { price, volume, level }) => Unit::Measured { price, volume, level: sign * level },
            (Unit::Measured { price, volume, level }, Unit::Measured { price: p, volume: v, level: l }) if price == p && volume == v => Unit::Measured { price, volume, level: level + sign * l },
            _ => Unit::Unitless,
        }
    }

    fn times(self, other: Unit, factor: f64) -> Unit {
        match (self, other) {
            (Unit::Constant, Unit::Constant) => Unit::Constant,
            (Unit::Measured { price, volume, level }, Unit::Constant) | (Unit::Constant, Unit::Measured { price, volume, level }) => Unit::Measured { price, volume, level: level * factor },
            (Unit::Measured { price, volume, level }, Unit::Measured { price: p, volume: v, level: l }) => measured(price.saturating_add(p), volume.saturating_add(v), level * l),
            _ => Unit::Unitless,
        }
    }

    fn over(self, other: Unit, divisor: f64) -> Unit {
        match (self, other) {
            (Unit::Constant, Unit::Constant) => Unit::Constant,
            (Unit::Measured { price, volume, level }, Unit::Constant) => Unit::Measured { price, volume, level: level / divisor },
            (Unit::Measured { price, volume, level }, Unit::Measured { price: p, volume: v, level: l }) => measured(price.saturating_sub(p), volume.saturating_sub(v), level / l),
            _ => Unit::Unitless,
        }
    }

    fn either(self, other: Unit) -> Unit {
        match (self, other) {
            (Unit::Constant, Unit::Constant) => Unit::Constant,
            (a @ Unit::Measured { .. }, Unit::Constant) => a,
            (Unit::Constant, b @ Unit::Measured { .. }) => b,
            (Unit::Measured { price, volume, level }, Unit::Measured { price: p, volume: v, level: l }) if price == p && volume == v => Unit::Measured { price, volume, level: level.min(l) },
            _ => Unit::Unitless,
        }
    }

    fn root(self) -> Unit {
        match self {
            Unit::Measured { price, volume, level } if price % 2 == 0 && volume % 2 == 0 => measured(price / 2, volume / 2, level.max(0.0).sqrt()),
            Unit::Constant => Unit::Constant,
            _ => Unit::Unitless,
        }
    }

    fn spread(self) -> Unit {
        match self {
            Unit::Measured { price, volume, .. } => Unit::Measured { price, volume, level: 0.0 },
            other => other,
        }
    }
}

impl Unit {
    fn level(self) -> Option<f64> {
        match self {
            Unit::Measured { level, .. } => Some(level),
            Unit::Constant | Unit::Unitless => None,
        }
    }

    fn leveled(self, level: f64) -> Unit {
        match self {
            Unit::Measured { price, volume, .. } => Unit::Measured { price, volume, level },
            other => other,
        }
    }

    fn same_dimension(self, other: Unit) -> bool {
        matches!((self, other), (Unit::Measured { price, volume, .. }, Unit::Measured { price: p, volume: v, .. }) if price == p && volume == v)
    }
}

fn units(graph: &Graph) -> Vec<Unit> {
    let origins: Vec<Origin> = graph.origins().collect();
    if origins.is_empty() {
        return units_holding(graph, &HashMap::new());
    }
    let ends = |held: &HashMap<ExprId, Unit>| {
        let units = units_holding(graph, held);
        origins.iter().map(|origin| (units[origin.init.index()], units[origin.end.index()])).collect::<Vec<_>>()
    };
    let shapes: Vec<Unit> = ends(&HashMap::new()).into_iter().map(|(init, end)| init.either(end)).collect();
    let at = |level: f64| origins.iter().zip(&shapes).map(|(origin, shape)| (origin.held, shape.leveled(level))).collect::<HashMap<_, _>>();
    let (low, high) = (ends(&at(0.0)), ends(&at(1.0)));
    let held: HashMap<ExprId, Unit> = origins
        .iter()
        .zip(&shapes)
        .zip(low.into_iter().zip(high))
        .map(|((origin, &shape), ((_, low), (_, high)))| {
            let settled = match (low.level(), high.level()) {
                (Some(base), Some(top)) if shape.same_dimension(low) && shape.same_dimension(high) => {
                    let kept = top - base;
                    if kept < 1.0 - LEVEL_EPSILON {
                        shape.leveled(base / (1.0 - kept))
                    } else if base.abs() <= LEVEL_EPSILON {
                        shape.leveled(1.0)
                    } else {
                        Unit::Unitless
                    }
                }
                _ => Unit::Unitless,
            };
            (origin.held, settled)
        })
        .collect();
    units_holding(graph, &held)
}

fn units_holding(graph: &Graph, held: &HashMap<ExprId, Unit>) -> Vec<Unit> {
    let mut units: Vec<Unit> = Vec::with_capacity(graph.len());
    for index in 0..graph.len() {
        let id = graph.id_at(index);
        if matches!(graph.ty(id), Ty::Number | Ty::Bool) {
            units.push(Unit::Constant);
            continue;
        }
        let of = |child: ExprId| units[child.index()];
        let constant = |child: ExprId| graph.constant(child).unwrap_or(1.0);
        if let Some(state) = graph.origin(id).and_then(|origin| held.get(&origin.held)) {
            units.push(*state);
            continue;
        }
        let unit = match graph.node(id) {
            Node::Held(..) => held.get(&id).copied().unwrap_or(Unit::Constant),
            Node::Each(a, _) => of(*a),
            Node::Prior { start, x } => of(*start).either(of(*x)),
            Node::Series(SeriesField::Open | SeriesField::High | SeriesField::Low | SeriesField::Close) | Node::SeriesIn(SeriesField::Open | SeriesField::High | SeriesField::Low | SeriesField::Close, Feed::Period(_)) => PRICE,
            Node::Series(SeriesField::Volume | SeriesField::AskTotal | SeriesField::BidTotal) | Node::SeriesIn(SeriesField::Volume, Feed::Period(_)) => VOLUME,
            Node::Series(SeriesField::Value | SeriesField::TradeAmount | SeriesField::AskTotalWon | SeriesField::BidTotalWon) | Node::SeriesIn(SeriesField::Value, Feed::Period(_)) => AMOUNT,
            Node::Read(Feed::Period(_), a) => of(*a),
            Node::Neg(a) => Unit::Constant.plus(of(*a), -1.0),
            Node::Arith(op, a, b) => match op {
                BinaryOp::Add => of(*a).plus(of(*b), 1.0),
                BinaryOp::Sub => of(*a).plus(of(*b), -1.0),
                BinaryOp::Mul => of(*a).times(of(*b), if of(*a) == Unit::Constant { constant(*a) } else { constant(*b) }),
                BinaryOp::Div | BinaryOp::FloorDiv => of(*a).over(of(*b), constant(*b)),
                BinaryOp::Mod | BinaryOp::Pow => Unit::Unitless,
            },
            Node::Select { then, otherwise, .. } => of(*then).either(of(*otherwise)),
            Node::Call(builtin, args) => match builtin {
                Builtin::Sma | Builtin::Ema | Builtin::Wma | Builtin::Highest | Builtin::Lowest | Builtin::Shift | Builtin::Abs | Builtin::Round | Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower => of(args[0]),
                Builtin::Sum | Builtin::Cum | Builtin::CumDay | Builtin::Since => match of(args[usize::from(*builtin == Builtin::Since)]) {
                    Unit::Measured { volume: 0, .. } => Unit::Unitless,
                    other => other,
                },
                Builtin::Stdev | Builtin::Change | Builtin::Momentum | Builtin::Macd | Builtin::MacdSignal | Builtin::MacdHist => of(args[0]).spread(),
                Builtin::Sqrt => of(args[0]).root(),
                Builtin::TrueRange | Builtin::Atr => PRICE.spread(),
                Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanA | Builtin::IchimokuSpanB => PRICE,
                Builtin::VwapN | Builtin::KeltnerUpper | Builtin::KeltnerMid | Builtin::KeltnerLower | Builtin::DonchianUpper | Builtin::DonchianMid | Builtin::DonchianLower | Builtin::Poc | Builtin::VaHigh | Builtin::VaLow | Builtin::Supertrend | Builtin::Psar => PRICE,
                Builtin::Body | Builtin::UpperWick | Builtin::LowerWick => PRICE.spread(),
                Builtin::Obv => VOLUME.spread(),
                Builtin::Min | Builtin::Max => of(args[0]).either(of(args[1])),
                _ => Unit::Unitless,
            },
            _ => Unit::Unitless,
        };
        units.push(unit);
    }
    units
}
