use std::cell::Cell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::Arc;

use josa::particle;

use crate::Indicator;
use crate::ast::CompareOp;
use crate::builtins::Builtin;
use crate::calendar::ChartBase;
use crate::diagnostic::{Diagnostics, Pos, Span};
use crate::exec::{Bars, Column, ExecError, Evaluation, MarketColumns};
use crate::fold;
use crate::graph::{ExprId, Feed, Graph, Node, ParamId, Ty};
use crate::lexer::{self, TokenKind};
use crate::limits;
use crate::plan::{Plan, reachable};
use crate::program::Param;
use crate::stream::{self, IndicatorRun, RunError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputKind {
    Variable,
    Mark,
    Plot,
}

impl OutputKind {
    pub const ALL: [OutputKind; 3] = [OutputKind::Variable, OutputKind::Mark, OutputKind::Plot];

    pub fn wire(self) -> &'static str {
        match self {
            OutputKind::Variable => "variable",
            OutputKind::Mark => "mark",
            OutputKind::Plot => "plot",
        }
    }

    fn korean(self) -> &'static str {
        match self {
            OutputKind::Variable => "변수",
            OutputKind::Mark => "표시",
            OutputKind::Plot => "선",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub from: OutputKind,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub from: OutputKind,
    pub name: String,
    pub boolean: bool,
    pub line: u32,
    pub calc: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comparison {
    CrossUp,
    CrossDown,
    Above,
    Below,
}

impl Comparison {
    pub const ALL: [Comparison; 4] = [Comparison::CrossUp, Comparison::CrossDown, Comparison::Above, Comparison::Below];

    pub fn wire(self) -> &'static str {
        match self {
            Comparison::CrossUp => "cross_up",
            Comparison::CrossDown => "cross_down",
            Comparison::Above => "above",
            Comparison::Below => "below",
        }
    }

    fn node(self, a: ExprId, b: ExprId) -> Node {
        match self {
            Comparison::CrossUp => Node::Call(Builtin::CrossUp, vec![a, b]),
            Comparison::CrossDown => Node::Call(Builtin::CrossDown, vec![a, b]),
            Comparison::Above => Node::Compare(CompareOp::Gt, a, b),
            Comparison::Below => Node::Compare(CompareOp::Lt, a, b),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Operand {
    Value(f64),
    Output(Output),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Test {
    Holds,
    Compare { op: Comparison, against: Operand },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rule {
    pub output: Output,
    pub test: Test,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverlongAt {
    Recent,
    Param { key: String },
    Code { span: Span },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Overlong {
    pub at: OverlongAt,
    pub max: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum JudgeError {
    Unscreenable(String),
    UnknownOutput(Output),
    UnknownParam(String),
    ParamOutOfRange { key: String, value: f64, low: f64, high: f64 },
    NeedsComparison(String),
    NotNumber(String),
    BadValue,
    TooLarge,
    Exec { key: Option<String>, error: ExecError },
}

impl fmt::Display for JudgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            JudgeError::Unscreenable(reason) => f.write_str(reason),
            JudgeError::UnknownOutput(output) => write!(f, "지표 코드에 `{}` {}{} 없습니다.", output.name, output.from.korean(), particle(output.from.korean(), "이", "가")),
            JudgeError::UnknownParam(key) => write!(f, "지표 코드에 `{key}` 숫자 설정이 없습니다."),
            JudgeError::ParamOutOfRange { key, value, low, high } => write!(f, "`{key}`의 값 {value}{} {low}부터 {high}까지여야 합니다.", particle(&value.to_string(), "은", "는")),
            JudgeError::NeedsComparison(name) => write!(f, "`{name}`{} 숫자라 견줄 값을 정해야 합니다.", particle(name, "은", "는")),
            JudgeError::NotNumber(name) => write!(f, "`{name}`{} 참거짓 값이라 크기를 견줄 수 없습니다.", particle(name, "은", "는")),
            JudgeError::BadValue => f.write_str("견줄 값은 유한한 수여야 합니다."),
            JudgeError::TooLarge => f.write_str("지표 코드가 너무 커서 조건을 더할 수 없습니다."),
            JudgeError::Exec { error, .. } => error.fmt(f),
        }
    }
}

impl std::error::Error for JudgeError {}

impl JudgeError {
    pub fn param_key(&self) -> Option<&str> {
        match self {
            JudgeError::UnknownParam(key) | JudgeError::ParamOutOfRange { key, .. } => Some(key),
            JudgeError::Exec { key, .. } => key.as_deref(),
            _ => None,
        }
    }
}

fn evaluated<'a>(graph: &'a Graph, params: &'a [Param], plan: &'a Plan, chosen: &[(ParamId, f64)]) -> Result<Evaluation<'a, 'static>, ExecError> {
    let empty = Bars::new(&[], &[], &[], &[], &[], &[])?.with_market(MarketColumns { kospi: &[], kosdaq: &[], market_cap: &[], program_net: &[], whale_net: &[], vi_count: &[] })?;
    let mut evaluation = Evaluation::new(graph, params, plan, empty);
    for &(id, value) in chosen {
        evaluation.set_param(id, value)?;
    }
    evaluation.run()?;
    Ok(evaluation)
}

impl Indicator {
    fn value_of(&self, output: &Output) -> Option<ExprId> {
        let found = match output.from {
            OutputKind::Variable => self.variables.iter().find(|v| v.name == output.name).map(|v| v.value),
            OutputKind::Mark => self.marks.iter().find(|m| m.label == output.name).map(|m| m.when),
            OutputKind::Plot => self.plots.iter().find(|p| p.label == output.name).map(|p| p.value),
        };
        found.filter(|&id| self.graph.ty(id).is_series())
    }

    pub fn choices(&self) -> Vec<Choice> {
        let variables = self.variables.iter().map(|v| (OutputKind::Variable, &v.name, v.value, v.line));
        let marks = self.marks.iter().map(|m| (OutputKind::Mark, &m.label, m.when, m.span.start.line));
        let plots = self.plots.iter().map(|p| (OutputKind::Plot, &p.label, p.value, p.span.start.line));
        let all: Vec<_> = variables.chain(marks).chain(plots).filter(|&(_, _, id, _)| self.graph.ty(id).is_series()).collect();
        let prints = fingerprints(&self.graph, &self.params, all.iter().map(|&(_, _, id, _)| id));
        all.into_iter().map(|(from, name, id, line)| Choice { from, name: name.clone(), boolean: self.graph.ty(id).is_boolean(), line, calc: format!("{:016x}", prints[id.index()]) }).collect()
    }

    pub fn unscreenable(&self) -> Option<String> {
        let mut materials = BTreeSet::new();
        let mut other_period = false;
        let mut other_symbol = false;
        for index in 0..self.graph.len() {
            match self.graph.node(self.graph.id_at(index)) {
                Node::Series(field) if field.is_market() && !field.is_collected() => {
                    materials.insert(field.name());
                }
                Node::SeriesIn(_, Feed::Symbol(_)) | Node::Read(Feed::Symbol(_), _) => other_symbol = true,
                Node::SeriesIn(_, Feed::Period(_) | Feed::Forming(_)) | Node::Read(Feed::Period(_) | Feed::Forming(_), _) => other_period = true,
                _ => {}
            }
        }
        if let Some(last) = materials.last() {
            return Some(format!("{}{} 쓰는 지표로는 종목을 찾을 수 없습니다. 가격·거래량·거래대금·프로그램·고래·VI만 쓰는 지표를 고르세요.", quoted_names(&materials), particle(last, "을", "를")));
        }
        if other_symbol {
            return Some("`symbol`을 쓰는 지표로는 종목을 찾을 수 없습니다. 찾는 종목의 가격·거래량·거래대금·프로그램·고래·VI만 쓰는 지표를 고르세요.".to_string());
        }
        other_period.then(|| "`tf`를 쓰는 지표로는 종목을 찾을 수 없습니다. 봉 주기는 조건에서 고르세요.".to_string())
    }

    pub fn day_only(&self) -> Option<String> {
        let collected: BTreeSet<&str> = (0..self.graph.len())
            .filter_map(|index| match self.graph.node(self.graph.id_at(index)) {
                Node::Series(field) if field.is_collected() => Some(field.name()),
                _ => None,
            })
            .collect();
        let last = collected.last()?;
        Some(format!("{}{} 쓰는 지표로는 일봉에서만 종목을 찾을 수 있습니다. 봉 주기를 일봉으로 고르세요.", quoted_names(&collected), particle(last, "을", "를")))
    }
}

fn quoted_names(names: &BTreeSet<&str>) -> String {
    names.iter().map(|name| format!("`{name}`")).collect::<Vec<_>>().join("·")
}

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

fn hashed(seed: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(seed, |hash, &byte| (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME))
}

fn fingerprints(graph: &Graph, params: &[Param], roots: impl IntoIterator<Item = ExprId>) -> Vec<u64> {
    let mut prints = vec![0u64; graph.len()];
    for id in reachable(graph, roots) {
        let node = graph.node(id);
        let head = match node {
            Node::Number(bits) => format!("n{bits}"),
            Node::Bool(b) => format!("b{b}"),
            Node::Series(field) => format!("s{}", field.name()),
            Node::Param(param) => {
                let declared = &params[usize::from(param.0)];
                format!("p{},{},{},{}", param.0, declared.default.to_bits(), declared.low.to_bits(), declared.high.to_bits())
            }
            Node::Neg(_) => "neg".to_string(),
            Node::Arith(op, ..) => format!("a{op:?}"),
            Node::Compare(op, ..) => format!("c{op:?}"),
            Node::And(..) => "and".to_string(),
            Node::Or(..) => "or".to_string(),
            Node::Not(_) => "not".to_string(),
            Node::Select { .. } => "if".to_string(),
            Node::Call(builtin, _) => format!("f{}", builtin.name()),
            Node::SeriesIn(field, feed) => format!("i{},{}{}", field.name(), feed.code(), if matches!(feed, Feed::Forming(_)) { ",current" } else { "" }),
            Node::Read(feed, _) => format!("t{}{}", feed.code(), if matches!(feed, Feed::Forming(_)) { ",current" } else { "" }),
            Node::Held(slot, _) => format!("h{slot}"),
            Node::Each(..) => "each".to_string(),
            Node::Prior { .. } => "prior".to_string(),
            Node::Fold(fold, _) => format!("fold{fold:?}"),
            Node::Slot(_, at) => format!("slot{at}"),
        };
        prints[id.index()] = graph.children(node).iter().fold(hashed(FNV_OFFSET, head.as_bytes()), |hash, child| hashed(hash, &prints[child.index()].to_le_bytes()));
    }
    prints
}

fn lengths_of(builtin: Builtin) -> (&'static [&'static [usize]], i64) {
    match builtin {
        Builtin::Sma | Builtin::Ema | Builtin::Wma | Builtin::Sum | Builtin::Stdev | Builtin::Highest | Builtin::Lowest | Builtin::BbUpper | Builtin::BbMid | Builtin::BbLower | Builtin::Count | Builtin::Zscore => (&[&[1]], -1),
        Builtin::Rsi | Builtin::Roc | Builtin::PctChange | Builtin::Momentum | Builtin::Change | Builtin::Shift | Builtin::Rising | Builtin::Falling => (&[&[1]], 0),
        Builtin::Correlation => (&[&[2]], -1),
        Builtin::Beta => (&[&[2]], 0),
        Builtin::Macd => (&[&[1, 2]], -1),
        Builtin::MacdSignal | Builtin::MacdHist => (&[&[1, 2], &[3]], -2),
        Builtin::StochK => (&[&[0], &[2]], -2),
        Builtin::StochD => (&[&[0], &[1], &[2]], -3),
        Builtin::Atr | Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanB | Builtin::VwapN | Builtin::Cci | Builtin::WilliamsR | Builtin::KeltnerUpper | Builtin::KeltnerMid | Builtin::KeltnerLower | Builtin::DonchianUpper | Builtin::DonchianMid | Builtin::DonchianLower | Builtin::Poc | Builtin::VaHigh | Builtin::VaLow | Builtin::Supertrend | Builtin::SupertrendUp => (&[&[0]], -1),
        Builtin::IchimokuSpanA => (&[&[0, 1]], -1),
        Builtin::Mfi | Builtin::DiPlus | Builtin::DiMinus => (&[&[0]], 0),
        Builtin::Adx => (&[&[0], &[0]], -1),
        Builtin::CrossUp | Builtin::CrossDown | Builtin::GapUp | Builtin::GapDown | Builtin::Psar => (&[], 1),
        Builtin::TrueRange | Builtin::Cum | Builtin::CumDay | Builtin::Since | Builtin::BarsSince | Builtin::Defined | Builtin::Abs | Builtin::Min | Builtin::Max | Builtin::Log | Builtin::Sqrt | Builtin::Round | Builtin::RankTop | Builtin::RankPct | Builtin::Obv | Builtin::Body | Builtin::UpperWick | Builtin::LowerWick => (&[], 0),
    }
}

struct Reach {
    needed: u64,
    critical: BTreeSet<u64>,
}

fn lookback(graph: &Graph, order: &[ExprId], scalars: &Evaluation, root: ExprId) -> Reach {
    let number = |id: ExprId| match scalars.column(id) {
        Some(Column::Number(value)) => *value as u64,
        _ => 0,
    };
    let taken = |node: &Node| match node {
        Node::Select { test, then, otherwise } if !graph.ty(*test).is_series() => Some(if scalars.column(*test) == Some(&Column::Bool(true)) { *then } else { *otherwise }),
        _ => None,
    };
    let windows = |builtin: Builtin, args: &[ExprId]| lengths_of(builtin).0.iter().map(|term| term.iter().map(|&i| number(args[i])).max().unwrap_or(0)).collect::<Vec<_>>();
    let mut settled: Vec<Option<bool>> = vec![None; graph.len()];
    for &id in order {
        settled[id.index()] = match (graph.node(id), scalars.column(id)) {
            (_, Some(Column::Bool(holds))) => Some(*holds),
            (Node::And(a, b), _) => fold::both(settled[a.index()], settled[b.index()]),
            (Node::Or(a, b), _) => fold::either(settled[a.index()], settled[b.index()]),
            _ => None,
        };
    }
    let read = |node: &Node| match node {
        Node::Fold(fold, inputs) => fold.inputs_read(|at| settled[inputs[at].index()]).into_iter().map(|at| inputs[at]).collect(),
        _ => graph.children(node),
    };
    let mut need = vec![1u64; graph.len()];
    for &id in order {
        if !graph.ty(id).is_series() {
            continue;
        }
        let node = graph.node(id);
        let inputs = |need: &[u64]| read(node).iter().map(|child| need[child.index()]).max().unwrap_or(1);
        need[id.index()] = match (taken(node), node) {
            (Some(chosen), _) => need[chosen.index()],
            (None, Node::Call(builtin, args)) => {
                let window = windows(*builtin, args).into_iter().fold(0u64, u64::saturating_add);
                inputs(&need).saturating_add(window).saturating_add_signed(lengths_of(*builtin).1).max(1)
            }
            (None, Node::Prior { start, x }) => need[start.index()].max(need[x.index()].saturating_add(1)),
            _ => inputs(&need),
        };
    }
    let mut critical = BTreeSet::new();
    let mut seen = vec![false; graph.len()];
    let mut path = vec![root];
    while let Some(id) = path.pop() {
        if !graph.ty(id).is_series() || std::mem::replace(&mut seen[id.index()], true) {
            continue;
        }
        let node = graph.node(id);
        if let Some(chosen) = taken(node) {
            path.push(chosen);
            continue;
        }
        if let Node::Call(builtin, args) = node {
            critical.extend(windows(*builtin, args));
        }
        let children = read(node);
        let longest = children.iter().map(|child| need[child.index()]).max();
        path.extend(children.into_iter().filter(|child| Some(need[child.index()]) == longest));
    }
    Reach { needed: need[root.index()], critical }
}

#[derive(Debug, Clone)]
pub struct Judge {
    indicator: Arc<Indicator>,
    rule: Rule,
    values: BTreeMap<String, f64>,
    chosen: Vec<(ParamId, f64)>,
    plan: Plan,
    root: ExprId,
    needed: u64,
    critical: BTreeSet<u64>,
}

#[derive(Debug, Clone)]
enum Knob {
    Param { key: String },
    Code { span: Span },
}

#[derive(Debug, Clone)]
struct Length {
    value: u64,
    floor: u64,
    knob: Knob,
}

fn required(needed: u64, recent: u64) -> u64 {
    needed.saturating_add(recent.saturating_sub(1))
}

fn largest(low: u64, high: u64, fits: impl Fn(u64) -> bool) -> Option<u64> {
    let (mut low, mut high, mut best) = (low, high, None);
    while low <= high {
        let middle = low + (high - low) / 2;
        if fits(middle) {
            best = Some(middle);
            low = middle + 1;
        } else if middle == 0 {
            break;
        } else {
            high = middle - 1;
        }
    }
    best
}

fn saturated(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn written(source: &str) -> &str {
    source.strip_prefix('\u{feff}').unwrap_or(source)
}

fn offset(source: &str, at: Pos) -> usize {
    let line_start: usize = source.split_inclusive('\n').take(at.line.saturating_sub(1) as usize).map(str::len).sum();
    source[line_start..].char_indices().nth(at.col.saturating_sub(1) as usize).map_or(source.len(), |(i, _)| line_start + i)
}

impl Judge {
    pub fn new(indicator: &Indicator, rule: &Rule, params: &BTreeMap<String, f64>) -> Result<Judge, JudgeError> {
        if let Some(reason) = indicator.unscreenable() {
            return Err(JudgeError::Unscreenable(reason));
        }
        let mut chosen = Vec::new();
        for (key, &value) in params {
            let matching: Vec<&Param> = indicator.params.iter().filter(|p| p.key() == *key).collect();
            if matching.is_empty() {
                return Err(JudgeError::UnknownParam(key.clone()));
            }
            for param in matching {
                if !(param.low..=param.high).contains(&value) {
                    return Err(JudgeError::ParamOutOfRange { key: key.clone(), value, low: param.low, high: param.high });
                }
                chosen.push((param.id, value));
            }
        }
        let mut judged = indicator.clone();
        let graph = &mut judged.graph;
        let find = |output: &Output| indicator.value_of(output).ok_or_else(|| JudgeError::UnknownOutput(output.clone()));
        let left = find(&rule.output)?;
        let root = match &rule.test {
            Test::Holds => {
                if !graph.ty(left).is_boolean() {
                    return Err(JudgeError::NeedsComparison(rule.output.name.clone()));
                }
                left
            }
            Test::Compare { op, against } => {
                if graph.ty(left).is_boolean() {
                    return Err(JudgeError::NotNumber(rule.output.name.clone()));
                }
                let right = match against {
                    Operand::Value(value) if value.is_finite() => graph.number(*value).map_err(|_| JudgeError::TooLarge)?,
                    Operand::Value(_) => return Err(JudgeError::BadValue),
                    Operand::Output(output) => {
                        let right = find(output)?;
                        if graph.ty(right).is_boolean() {
                            return Err(JudgeError::NotNumber(output.name.clone()));
                        }
                        right
                    }
                };
                graph.add(op.node(left, right), Ty::Condition).map_err(|_| JudgeError::TooLarge)?
            }
        };
        let graph = &judged.graph;
        let params_declared = &judged.params;
        let plan = Plan::rooted(graph, [root]);
        let refused = |error: ExecError| {
            let fails_alone = |key: &&String| {
                let alone: Vec<(ParamId, f64)> = chosen.iter().copied().filter(|(id, _)| params_declared[usize::from(id.0)].key() == **key).collect();
                evaluated(graph, params_declared, &plan, &alone).is_err()
            };
            let key = evaluated(graph, params_declared, &plan, &[]).ok().and_then(|_| params.keys().find(fails_alone).cloned());
            JudgeError::Exec { key, error }
        };
        let Reach { needed, critical } = lookback(graph, plan.order(), &evaluated(graph, params_declared, &plan, &chosen).map_err(refused)?, root);
        Ok(Judge { indicator: Arc::new(judged), rule: rule.clone(), values: params.clone(), chosen, plan, root, needed, critical })
    }

    pub fn start(&self) -> JudgeRun {
        let params: Vec<f64> = self
            .indicator
            .params
            .iter()
            .map(|declared| self.chosen.iter().find(|(id, _)| *id == declared.id).map_or(declared.default, |&(_, value)| value))
            .collect();
        let run = IndicatorRun::computing(vec![self.root], self.indicator.clone(), &params, ChartBase::Day, Vec::new(), std::iter::empty()).expect("만들 때 같은 식을 확인했다");
        JudgeRun { run }
    }

    pub fn column(&self, bars: Bars<'_>) -> Vec<bool> {
        let len = bars.len();
        let mut evaluation = Evaluation::new(&self.indicator.graph, &self.indicator.params, &self.plan, bars);
        for &(id, value) in &self.chosen {
            evaluation.set_param(id, value).expect("만들 때 범위를 확인했다");
        }
        evaluation.run().expect("만들 때 같은 식을 확인했다");
        match evaluation.take_column(self.root) {
            Some(Column::Condition(values)) => values,
            Some(Column::Bool(value)) => vec![value; len],
            _ => unreachable!("조건의 값은 참거짓이다"),
        }
    }

    pub fn last_match(&self, bars: Bars<'_>, recent: u64) -> Option<usize> {
        let column = self.column(bars);
        let first = column.len().saturating_sub(usize::try_from(recent).unwrap_or(usize::MAX));
        column.iter().rposition(|&holds| holds).filter(|&at| at >= first)
    }

    pub fn needed_bars(&self) -> u64 {
        self.needed
    }

    pub fn bars_to_require(&self) -> Option<u64> {
        let graph = &self.indicator.graph;
        let false_without_values = |id: ExprId| match graph.node(id) {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::Neg(_) | Node::Arith(..) | Node::Compare(..) | Node::And(..) | Node::Call(Builtin::BarsSince, _) => true,
            Node::Call(Builtin::Defined, _) => false,
            Node::Call(_, args) => args.iter().all(|&arg| !graph.ty(arg).is_boolean()),
            _ => false,
        };
        let implied = self.needed <= 1 || self.judged_on_market_days() || reachable(graph, [self.root]).into_iter().all(false_without_values);
        (!implied).then_some(self.needed)
    }

    pub fn reads_collected(&self) -> bool {
        reachable(&self.indicator.graph, [self.root]).into_iter().any(|id| matches!(self.indicator.graph.node(id), Node::Series(field) if field.is_collected()))
    }

    pub fn judged_on_market_days(&self) -> bool {
        let graph = &self.indicator.graph;
        self.reads_collected()
            && reachable(graph, [self.root]).into_iter().all(|id| match graph.node(id) {
                Node::Series(field) => field.is_collected(),
                Node::Call(builtin, _) => !builtin.reads_bars(),
                _ => true,
            })
    }

    fn lengths(&self) -> Vec<Length> {
        let mut lengths = Vec::new();
        for param in &self.indicator.params {
            let key = param.key();
            let value = self.values.get(&key).copied().unwrap_or(param.default);
            if value.fract() == 0.0 && (2.0..=limits::LENGTH_MAX).contains(&value) {
                lengths.push(Length { value: value as u64, floor: param.low.ceil().max(0.0) as u64, knob: Knob::Param { key } });
            }
        }
        let mut ignored = Diagnostics::default();
        let tokens = lexer::lex(&self.indicator.source, &mut ignored).map(|lexed| lexed.tokens).unwrap_or_default();
        for token in tokens {
            let TokenKind::Number { value, .. } = token.kind else { continue };
            let declared = self.indicator.params.iter().any(|p| p.span.start <= token.span.start && token.span.end <= p.span.end);
            if !declared && value.fract() == 0.0 && (2.0..=limits::LENGTH_MAX).contains(&value) {
                lengths.push(Length { value: value as u64, floor: 1, knob: Knob::Code { span: token.span } });
            }
        }
        let wide = lengths.len().saturating_mul(self.indicator.source.len()) > limits::OVERLONG_SEARCH_BYTES / 2;
        lengths.sort_by_key(|length| Reverse((wide && self.critical.contains(&length.value), length.value)));
        lengths
    }

    fn needed_with(&self, left: &Cell<Option<usize>>, changes: &[(&Length, u64)]) -> Option<u64> {
        left.set(left.get().and_then(|left| left.checked_sub(self.indicator.source.len())));
        left.get()?;
        let text = written(&self.indicator.source);
        let mut values = self.values.clone();
        let mut edits = Vec::new();
        for &(length, value) in changes {
            match &length.knob {
                Knob::Param { key } => {
                    values.insert(key.clone(), value as f64);
                }
                Knob::Code { span } => edits.push((offset(text, span.start), offset(text, span.end), value)),
            }
        }
        edits.sort_unstable();
        let mut source = text.to_string();
        for (start, end, value) in edits.into_iter().rev() {
            source.replace_range(start..end, &value.to_string());
        }
        let indicator = crate::compile_indicator(&source).ok()?;
        Judge::new(&indicator, &self.rule, &values).ok().map(|judge| judge.needed)
    }

    pub fn overlong(&self, recent: u64, retained: u32) -> Option<Overlong> {
        let retained = u64::from(retained);
        let recent = recent.max(1);
        if required(self.needed, recent) <= retained {
            return None;
        }
        let recent_max = (self.needed <= retained).then(|| retained - self.needed + 1);
        let left = Cell::new(Some(limits::OVERLONG_SEARCH_BYTES));
        let shorter = self.shorter_length(recent, retained, &left).filter(|_| left.get().is_some());
        Some(shorter.unwrap_or_else(|| Overlong { at: OverlongAt::Recent, max: saturated(recent_max.unwrap_or(0)) }))
    }

    fn shorter_length(&self, recent: u64, retained: u64, left: &Cell<Option<usize>>) -> Option<Overlong> {
        let lengths = self.lengths();
        let mut decisive = lengths.iter().filter(|length| self.needed_with(left, &[(length, length.floor.max(1))]).is_some_and(|needed| needed < self.needed)).peekable();
        let top = decisive.peek().copied()?;
        if self.needed <= retained && recent >= top.value {
            return None;
        }
        let at = |length: &Length| match &length.knob {
            Knob::Param { key } => OverlongAt::Param { key: key.clone() },
            Knob::Code { span } => OverlongAt::Code { span: *span },
        };
        for length in decisive {
            for recent in [Some(recent), (recent > 1).then_some(1)].into_iter().flatten() {
                let fits = |value: u64| self.needed_with(left, &[(length, value)]).is_some_and(|needed| required(needed, recent) <= retained);
                if let Some(max) = largest(length.floor, length.value - 1, fits) {
                    return Some(Overlong { at: at(length), max: saturated(max) });
                }
            }
        }
        let fits = |cap: u64| {
            let changes: Vec<(&Length, u64)> = lengths.iter().filter(|length| length.value > cap).map(|length| (length, cap.max(length.floor))).collect();
            self.needed_with(left, &changes).is_some_and(|needed| needed <= retained)
        };
        largest(1, top.value - 1, fits).map(|max| Overlong { at: at(top), max: saturated(max) })
    }
}

#[derive(Debug)]
pub struct JudgeRun {
    run: IndicatorRun,
}

impl JudgeRun {
    pub fn push(&mut self, bar: stream::Bar) -> bool {
        holds(self.run.push_confirmed(bar))
    }

    pub fn preview(&mut self, bar: stream::Bar) -> bool {
        holds(self.run.preview(bar))
    }
}

fn holds(row: Result<Vec<f64>, RunError>) -> bool {
    row.expect("시각이 오름차순이고 값이 유한한 봉")[0] != 0.0
}
