use std::collections::HashMap;

use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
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
    SeriesIn(SeriesField, Period),
    Tf(Period, ExprId),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Frame {
    Free,
    Base,
    Higher(Period),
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
            Node::Series(_) | Node::Tf(..) => Some(Frame::Base),
            Node::SeriesIn(_, period) => Some(Frame::Higher(*period)),
            other => match self.each_child(other).try_fold(Frame::Free, |acc, child| acc.join(self.frames[child.index()]))? {
                Frame::Free if ty.is_series() => Some(Frame::Base),
                joined => Some(joined),
            },
        }
    }

    pub fn periods(&self) -> Vec<Period> {
        let mut periods: Vec<Period> = self.nodes.iter().filter_map(|n| if let Node::SeriesIn(_, p) = n { Some(*p) } else { None }).collect();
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
            stack.extend(self.each_child(node));
        }
        false
    }

    pub(crate) fn constant_bounds(&self, id: ExprId) -> Option<[f64; 3]> {
        self.consts[id.index()]
    }

    pub(crate) fn number(&mut self, value: f64) -> Result<ExprId, GraphFull> {
        let value = if value == 0.0 { 0.0 } else { value };
        self.insert(Node::Number(value.to_bits()), Ty::Number, Some([value; 3]))
    }

    pub(crate) fn param(&mut self, id: ParamId, bounds: Bounds) -> Result<ExprId, GraphFull> {
        self.insert(Node::Param(id), Ty::Number, Some([bounds.default, bounds.low, bounds.high]))
    }

    pub(crate) fn add(&mut self, node: Node, ty: Ty) -> Result<ExprId, GraphFull> {
        let consts = self.fold(&node);
        self.insert(node, ty, consts)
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

    fn insert(&mut self, node: Node, ty: Ty, consts: Option<[f64; 3]>) -> Result<ExprId, GraphFull> {
        if let Some(&id) = self.index.get(&node) {
            return Ok(id);
        }
        if self.nodes.len() >= crate::limits::GRAPH_NODES {
            return Err(GraphFull::Nodes);
        }
        if ty.is_series() && self.series_count >= crate::limits::SERIES_EXPRS {
            return Err(GraphFull::Series);
        }
        let size = self.each_child(&node).map(|c| self.sizes[c.index()]).fold(1u64, u64::saturating_add);
        let frame = self.frame_of(&node, ty).unwrap_or(Frame::Base);
        let id = ExprId(self.nodes.len() as u32);
        self.index.insert(node.clone(), id);
        self.nodes.push(node);
        self.types.push(ty);
        self.sizes.push(size);
        self.consts.push(consts);
        self.frames.push(frame);
        if ty.is_series() {
            self.series_count += 1;
        }
        Ok(id)
    }

    fn each_child<'n>(&self, node: &'n Node) -> impl Iterator<Item = ExprId> + 'n {
        let (pair, rest): ([Option<ExprId>; 3], &'n [ExprId]) = match node {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::SeriesIn(..) => ([None; 3], &[]),
            Node::Neg(a) | Node::Not(a) | Node::Tf(_, a) => ([Some(*a), None, None], &[]),
            Node::Arith(_, a, b) | Node::Compare(_, a, b) | Node::And(a, b) | Node::Or(a, b) => ([Some(*a), Some(*b), None], &[]),
            Node::Select { test, then, otherwise } => ([Some(*test), Some(*then), Some(*otherwise)], &[]),
            Node::Call(_, args) => ([None; 3], args.as_slice()),
        };
        pair.into_iter().flatten().chain(rest.iter().copied())
    }

    pub fn children(&self, node: &Node) -> Vec<ExprId> {
        match node {
            Node::Number(_) | Node::Bool(_) | Node::Series(_) | Node::Param(_) | Node::SeriesIn(..) => Vec::new(),
            Node::Neg(a) | Node::Not(a) | Node::Tf(_, a) => vec![*a],
            Node::Arith(_, a, b) | Node::Compare(_, a, b) | Node::And(a, b) | Node::Or(a, b) => vec![*a, *b],
            Node::Select { test, then, otherwise } => vec![*test, *then, *otherwise],
            Node::Call(_, args) => args.clone(),
        }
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
            Node::SeriesIn(field, period) => out.push_str(&format!("{}@{}", field.name(), period.code())),
            Node::Tf(period, inner) => {
                out.push_str(&format!("tf(\"{}\", ", period.code()));
                self.write(*inner, out);
                out.push(')');
            }
            Node::Param(p) => out.push_str(&format!("param#{}", p.0)),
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
            Node::Call(builtin, args) => {
                out.push_str(builtin.name());
                out.push('(');
                for (i, arg) in args.iter().enumerate() {
                    if i > 0 {
                        out.push_str(", ");
                    }
                    self.write(*arg, out);
                }
                out.push(')');
            }
        }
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
