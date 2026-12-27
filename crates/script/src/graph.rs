use std::collections::{HashMap, HashSet};
use std::collections::hash_map::Entry;
use std::sync::Arc;

use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
use crate::fold::Fold;
use crate::program::Period;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ExprId(u32);

impl ExprId {
    pub fn index(self) -> usize {
        self.0 as usize
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ParamId(pub u16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Ty {
    Number,
    Bool,
    Series,
    Condition,
}

impl Ty {
    pub fn is_series(self) -> bool {
        matches!(self, Ty::Series | Ty::Condition)
    }

    pub fn is_numeric(self) -> bool {
        matches!(self, Ty::Number | Ty::Series)
    }

    pub fn is_boolean(self) -> bool {
        matches!(self, Ty::Bool | Ty::Condition)
    }

    pub fn korean(self) -> &'static str {
        match self {
            Ty::Number => "숫자",
            Ty::Bool => "참거짓",
            Ty::Series => "숫자 계열",
            Ty::Condition => "참거짓 계열",
        }
    }

    pub(crate) fn numeric_of(series: bool) -> Ty {
        if series { Ty::Series } else { Ty::Number }
    }

    pub(crate) fn boolean_of(series: bool) -> Ty {
        if series { Ty::Condition } else { Ty::Bool }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Ticker([u8; 6]);

impl Ticker {
    pub fn parse(code: &str) -> Option<Ticker> {
        let bytes: [u8; 6] = code.as_bytes().try_into().ok()?;
        bytes.iter().all(|b| b.is_ascii_digit() || b.is_ascii_uppercase()).then_some(Ticker(bytes))
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0).expect("종목 코드는 아스키 글자만 담는다")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Feed {
    Period(Period),
    Symbol(Ticker),
}

impl Feed {
    pub fn code(&self) -> &str {
        match self {
            Feed::Period(period) => period.code(),
            Feed::Symbol(ticker) => ticker.as_str(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Node {
    Number(u64),
    Bool(bool),
    Series(SeriesField),
    Param(ParamId),
    Neg(ExprId),
    Arith(BinaryOp, ExprId, ExprId),
    Compare(CompareOp, ExprId, ExprId),
    And(ExprId, ExprId),
    Or(ExprId, ExprId),
    Not(ExprId),
    Select { test: ExprId, then: ExprId, otherwise: ExprId },
    Call(Builtin, Vec<ExprId>),
    SeriesIn(SeriesField, Feed),
    Read(Feed, ExprId),
    Held(u32, Option<Feed>),
    Each(ExprId, Option<Feed>),
    Prior { start: ExprId, x: ExprId },
    Fold(Arc<Fold>, Box<[ExprId]>),
    Slot(ExprId, u16),
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Origin {
    pub init: ExprId,
    pub end: ExprId,
    pub held: ExprId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Frame {
    Free,
    Base,
    Read(Feed),
}

impl Frame {
    fn join(self, other: Frame) -> Option<Frame> {
        match (self, other) {
            (Frame::Free, x) | (x, Frame::Free) => Some(x),
            (a, b) if a == b => Some(a),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub default: f64,
    pub low: f64,
    pub high: f64,
}

#[derive(Debug, Clone, Default)]
pub struct Graph {
    nodes: Vec<Node>,
    types: Vec<Ty>,
    sizes: Vec<u64>,
    consts: Vec<Option<[f64; 3]>>,
    frames: Vec<Frame>,
    index: HashMap<Node, ExprId>,
    series_count: usize,
    carried: Option<Box<Carried>>,
}

#[derive(Debug, Clone, Default)]
struct Carried {
    names: Vec<String>,
    holds: HashSet<ExprId>,
    origins: HashMap<ExprId, Origin>,
}

#[derive(Debug)]
pub(crate) enum GraphFull {
    Nodes,
    Series,
}

impl Graph {
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn id_at(&self, index: usize) -> ExprId {
        assert!(index < self.nodes.len());
        ExprId(index as u32)
    }

    pub fn node(&self, id: ExprId) -> &Node {
        &self.nodes[id.index()]
    }

    fn call(&self, builtin: Builtin, args: &[ExprId]) -> Option<ExprId> {
        self.index.get(&Node::Call(builtin, args.to_vec())).copied()
    }

    pub(crate) fn computed_with(&self, id: ExprId) -> Vec<(Builtin, ExprId)> {
        match self.node(id) {
            Node::Call(builtin, args) => builtin.computed_together().iter().filter_map(|&other| Some((other, self.call(other, args)?))).filter(|&(_, other)| other != id).collect(),
            _ => Vec::new(),
        }
    }

    pub fn ty(&self, id: ExprId) -> Ty {
        self.types[id.index()]
    }

    pub fn tree_size(&self, id: ExprId) -> u64 {
        self.sizes[id.index()]
    }

    pub fn series_count(&self) -> usize {
        self.series_count
    }

    pub fn frame(&self, id: ExprId) -> Frame {
        self.frames[id.index()]
    }

    pub fn frame_of(&self, node: &Node, ty: Ty) -> Option<Frame> {
        match node {
            Node::Number(_) | Node::Bool(_) | Node::Param(_) => Some(Frame::Free),
            Node::Series(_) | Node::Read(..) => Some(Frame::Base),
            Node::SeriesIn(_, feed) => Some(Frame::Read(*feed)),
            Node::Held(_, feed) | Node::Each(_, feed) => Some(feed.map_or(Frame::Base, Frame::Read)),
            other => match Self::each_child(other).try_fold(Frame::Free, |acc, child| acc.join(self.frames[child.index()]))? {
                Frame::Free if ty.is_series() => Some(Frame::Base),
                joined => Some(joined),
            },
        }
    }

    pub(crate) fn holds(&self, id: ExprId) -> bool {
        self.carried.as_ref().is_some_and(|carried| carried.holds.contains(&id))
    }

    pub(crate) fn held_name(&self, id: ExprId) -> Option<&str> {
        match self.node(id) {
            Node::Held(slot, _) => self.carried.as_ref().map(|carried| carried.names[*slot as usize].as_str()),
            _ => None,
        }
    }

    pub(crate) fn origin(&self, id: ExprId) -> Option<Origin> {
        self.carried.as_ref()?.origins.get(&id).copied()
    }

    pub(crate) fn origins(&self) -> impl Iterator<Item = Origin> + '_ {
        self.carried.iter().flat_map(|carried| carried.origins.values().copied())
    }

    pub(crate) fn remember(&mut self, column: ExprId, init: ExprId, end: ExprId, held: ExprId) {
        self.carried.get_or_insert_default().origins.entry(column).or_insert(Origin { init, end, held });
    }

    pub(crate) fn held(&mut self, name: &str, ty: Ty, feed: Option<Feed>) -> Result<ExprId, GraphFull> {
        let names = &mut self.carried.get_or_insert_default().names;
        let slot = names.len() as u32;
        names.push(name.to_string());
        self.insert(Node::Held(slot, feed), ty, None, None, 1)
    }

    pub fn periods(&self) -> Vec<Period> {
        let mut periods: Vec<Period> = self.nodes.iter().filter_map(|n| if let Node::SeriesIn(_, Feed::Period(p)) = n { Some(*p) } else { None }).collect();
        periods.sort_by_key(|p| Period::ALL.iter().position(|q| q == p));
        periods.dedup();
        periods
    }

    pub fn constant(&self, id: ExprId) -> Option<f64> {
        self.consts[id.index()].map(|c| c[0])
    }

    pub fn depends_on_param(&self, id: ExprId) -> bool {
        self.reaches(id, |node| matches!(node, Node::Param(_)))
    }

    pub fn depends_on_cross(&self, id: ExprId) -> bool {
        self.reaches(id, |node| matches!(node, Node::Call(builtin, _) if builtin.is_cross_sectional()))
    }

    fn reaches(&self, id: ExprId, hit: impl Fn(&Node) -> bool) -> bool {
        let mut stack = vec![id];
        let mut seen = std::collections::HashSet::new();
        while let Some(at) = stack.pop() {
            if !seen.insert(at) {
                continue;
            }
            let node = self.node(at);
            if hit(node) {
                return true;
            }
            stack.extend(Self::each_child(node));
        }
        false
    }

    pub(crate) fn constant_bounds(&self, id: ExprId) -> Option<[f64; 3]> {
        self.consts[id.index()]
    }

    pub(crate) fn number(&mut self, value: f64) -> Result<ExprId, GraphFull> {
        let value = if value == 0.0 { 0.0 } else { value };
        self.insert(Node::Number(value.to_bits()), Ty::Number, Some([value; 3]), None, 1)
    }

    pub(crate) fn param(&mut self, id: ParamId, bounds: Bounds) -> Result<ExprId, GraphFull> {
        self.insert(Node::Param(id), Ty::Number, Some([bounds.default, bounds.low, bounds.high]), None, 1)
    }

    pub(crate) fn add(&mut self, node: Node, ty: Ty) -> Result<ExprId, GraphFull> {
        let consts = self.fold(&node);
        self.insert(node, ty, consts, None, 1)
    }

    pub(crate) fn add_sized(&mut self, node: Node, ty: Ty, size: u64, weight: usize) -> Result<ExprId, GraphFull> {
        let consts = self.fold(&node);
        self.insert(node, ty, consts, Some(size), weight)
    }

    fn fold(&self, node: &Node) -> Option<[f64; 3]> {
        let get = |id: &ExprId| self.consts[id.index()];
        let truth = |v: f64| if v != 0.0 { 1.0 } else { 0.0 };
        match node {
            Node::Bool(b) => Some([f64::from(u8::from(*b)); 3]),
            Node::Neg(a) => get(a).map(|a| a.map(|v| -v)),
            Node::Not(a) => get(a).map(|a| a.map(|v| 1.0 - truth(v))),
            Node::And(a, b) => {
                let (a, b) = (get(a)?, get(b)?);
                Some([0, 1, 2].map(|i| truth(a[i]) * truth(b[i])))
            }
            Node::Or(a, b) => {
                let (a, b) = (get(a)?, get(b)?);
                Some([0, 1, 2].map(|i| truth(a[i]).max(truth(b[i]))))
            }
            Node::Compare(op, a, b) => {
                let (a, b) = (get(a)?, get(b)?);
                Some([0, 1, 2].map(|i| {
                    let (x, y) = (a[i], b[i]);
                    let holds = match op {
                        CompareOp::Lt => x < y,
                        CompareOp::Le => x <= y,
                        CompareOp::Gt => x > y,
                        CompareOp::Ge => x >= y,
                        CompareOp::Eq => x == y,
                        CompareOp::Ne => x != y,
                    };
                    f64::from(u8::from(holds))
                }))
            }
            Node::Select { test, then, otherwise } => {
                let (t, a, b) = (get(test)?, get(then)?, get(otherwise)?);
                Some([0, 1, 2].map(|i| if t[i] != 0.0 { a[i] } else { b[i] }))
            }
            Node::Arith(op, a, b) => {
                let (a, b) = (get(a)?, get(b)?);
                Some([0, 1, 2].map(|i| arith(*op, a[i], b[i])))
            }
            Node::Call(builtin, args) => {
                let values = args.iter().map(get).collect::<Option<Vec<_>>>()?;
                let at = |i: usize| -> Option<f64> {
                    let arg = |k: usize| values.get(k).map(|v| v[i]);
                    match builtin {
                        Builtin::Abs => arg(0).map(f64::abs),
                        Builtin::Log => arg(0).map(f64::ln),
                        Builtin::Sqrt => arg(0).map(f64::sqrt),
                        Builtin::Min => Some(arg(0)?.min(arg(1)?)),
                        Builtin::Max => Some(arg(0)?.max(arg(1)?)),
                        Builtin::Round => {
                            let scale = 10f64.powi(arg(1)? as i32);
                            Some((arg(0)? * scale).round() / scale)
                        }
                        _ => None,
                    }
                };
                Some([at(0)?, at(1)?, at(2)?])
            }
            _ => None,
        }
    }

    fn insert(&mut self, node: Node, ty: Ty, consts: Option<[f64; 3]>, size: Option<u64>, weight: usize) -> Result<ExprId, GraphFull> {
        let frame = self.frame_of(&node, ty).unwrap_or(Frame::Base);
        let holds = self.carried.is_some() && (matches!(node, Node::Held(..)) || Self::each_child(&node).any(|child| self.holds(child)));
        let weight = if ty.is_series() && !holds { weight } else { 0 };
        let slot = match self.index.entry(node) {
            Entry::Occupied(held) => return Ok(*held.get()),
            Entry::Vacant(slot) => slot,
        };
        if self.nodes.len() >= crate::limits::GRAPH_NODES {
            return Err(GraphFull::Nodes);
        }
        if weight > 0 && self.series_count + weight > crate::limits::SERIES_EXPRS {
            return Err(GraphFull::Series);
        }
        let size = size.unwrap_or_else(|| Self::each_child(slot.key()).map(|c| self.sizes[c.index()]).fold(1u64, u64::saturating_add));
        let id = ExprId(self.nodes.len() as u32);
        self.nodes.push(slot.key().clone());
        slot.insert(id);
        self.types.push(ty);
        self.sizes.push(size);
        self.consts.push(consts);
        self.frames.push(frame);
        if holds {
            self.carried.get_or_insert_default().holds.insert(id);
        }
        self.series_count += weight;
        Ok(id)
    }

    pub(crate) fn each_child<'n>(node: &'n Node) -> impl Iterator<Item = ExprId> + 'n {
        let (pair, rest): ([Option<ExprId>; 3], &'n [ExprId]) = match node {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::SeriesIn(..) | Node::Held(..) => ([None; 3], &[]),
            Node::Neg(a) | Node::Not(a) | Node::Read(_, a) | Node::Each(a, _) | Node::Slot(a, _) => ([Some(*a), None, None], &[]),
            Node::Prior { start, x } => ([Some(*start), Some(*x), None], &[]),
            Node::Arith(_, a, b) | Node::Compare(_, a, b) | Node::And(a, b) | Node::Or(a, b) => ([Some(*a), Some(*b), None], &[]),
            Node::Select { test, then, otherwise } => ([Some(*test), Some(*then), Some(*otherwise)], &[]),
            Node::Call(_, args) => ([None; 3], args),
            Node::Fold(_, args) => ([None; 3], args),
        };
        pair.into_iter().flatten().chain(rest.iter().copied())
    }

    pub fn children(&self, node: &Node) -> Vec<ExprId> {
        match node {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::SeriesIn(..) | Node::Held(..) => Vec::new(),
            Node::Neg(a) | Node::Not(a) | Node::Read(_, a) | Node::Each(a, _) | Node::Slot(a, _) => vec![*a],
            Node::Arith(_, a, b) | Node::Compare(_, a, b) | Node::And(a, b) | Node::Or(a, b) | Node::Prior { start: a, x: b } => vec![*a, *b],
            Node::Select { test, then, otherwise } => vec![*test, *then, *otherwise],
            Node::Call(_, args) => args.clone(),
            Node::Fold(_, args) => args.to_vec(),
        }
    }

    pub(crate) fn with_children(mut node: Node, map: impl Fn(ExprId) -> ExprId) -> Node {
        match &mut node {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::SeriesIn(..) | Node::Held(..) => {}
            Node::Neg(a) | Node::Not(a) | Node::Read(_, a) | Node::Each(a, _) | Node::Slot(a, _) => *a = map(*a),
            Node::Arith(_, a, b) | Node::Compare(_, a, b) | Node::And(a, b) | Node::Or(a, b) | Node::Prior { start: a, x: b } => (*a, *b) = (map(*a), map(*b)),
            Node::Select { test, then, otherwise } => (*test, *then, *otherwise) = (map(*test), map(*then), map(*otherwise)),
            Node::Call(_, args) => args.iter_mut().for_each(|a| *a = map(*a)),
            Node::Fold(_, args) => args.iter_mut().for_each(|a| *a = map(*a)),
        }
        node
    }

    pub fn describe(&self, id: ExprId) -> String {
        let mut out = String::new();
        self.write(id, &mut out);
        out
    }

    fn write(&self, id: ExprId, out: &mut String) {
        match self.node(id) {
            Node::Number(bits) => out.push_str(&number_text(f64::from_bits(*bits))),
            Node::Bool(b) => out.push_str(if *b { "True" } else { "False" }),
            Node::Series(field) => out.push_str(field.name()),
            Node::SeriesIn(field, feed) => out.push_str(&format!("{}@{}", field.name(), feed.code())),
            Node::Read(feed, inner) => {
                let function = match feed {
                    Feed::Period(_) => "tf",
                    Feed::Symbol(_) => "symbol",
                };
                out.push_str(&format!("{function}(\"{}\", ", feed.code()));
                self.write(*inner, out);
                out.push(')');
            }
            Node::Param(p) => out.push_str(&format!("param#{}", p.0)),
            Node::Held(slot, _) => out.push_str(&format!("held#{slot}")),
            Node::Each(a, _) => self.write(*a, out),
            Node::Prior { start, x } => self.write_call("prior", &[*start, *x], out),
            Node::Fold(_, args) => self.write_call("fold", args, out),
            Node::Slot(fold, at) => {
                self.write(*fold, out);
                out.push_str(&format!("#{at}"));
            }
            Node::Neg(a) => {
                out.push_str("(-");
                self.write(*a, out);
                out.push(')');
            }
            Node::Not(a) => {
                out.push_str("(not ");
                self.write(*a, out);
                out.push(')');
            }
            Node::Arith(op, a, b) => self.write_binary(op.symbol(), *a, *b, out),
            Node::Compare(op, a, b) => self.write_binary(op.symbol(), *a, *b, out),
            Node::And(a, b) => self.write_binary("and", *a, *b, out),
            Node::Or(a, b) => self.write_binary("or", *a, *b, out),
            Node::Select { test, then, otherwise } => {
                out.push('(');
                self.write(*then, out);
                out.push_str(" if ");
                self.write(*test, out);
                out.push_str(" else ");
                self.write(*otherwise, out);
                out.push(')');
            }
            Node::Call(builtin, args) => self.write_call(builtin.name(), args, out),
        }
    }

    fn write_call(&self, name: &str, args: &[ExprId], out: &mut String) {
        out.push_str(name);
        out.push('(');
        for (i, arg) in args.iter().enumerate() {
            if i > 0 {
                out.push_str(", ");
            }
            self.write(*arg, out);
        }
        out.push(')');
    }

    fn write_binary(&self, symbol: &str, a: ExprId, b: ExprId, out: &mut String) {
        out.push('(');
        self.write(a, out);
        out.push(' ');
        out.push_str(symbol);
        out.push(' ');
        self.write(b, out);
        out.push(')');
    }
}

pub(crate) fn arith(op: BinaryOp, a: f64, b: f64) -> f64 {
    match op {
        BinaryOp::Add => a + b,
        BinaryOp::Sub => a - b,
        BinaryOp::Mul => a * b,
        BinaryOp::Div => a / b,
        BinaryOp::FloorDiv => (a / b).floor(),
        BinaryOp::Mod => a - b * (a / b).floor(),
        BinaryOp::Pow => a.powf(b),
    }
}

pub(crate) fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 { format!("{}", value as i64) } else { format!("{value}") }
}
