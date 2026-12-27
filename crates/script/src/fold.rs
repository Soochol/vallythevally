use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
use crate::exec::{arith_checked, compare};
use crate::graph::{ExprId, Feed, Frame, Graph, GraphFull, Node, Ty};
use crate::kernels as k;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Fold {
    states: Vec<bool>,
    shape: Shape,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Shape {
    Toggle,
    Latch(Latch),
    Machine(Machine),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Latch {
    gate: Option<usize>,
    free: Option<usize>,
    tests: Vec<Test<usize>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Test<T> {
    Defined,
    Undefined,
    Against(CompareOp, T),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Machine {
    inputs: usize,
    ops: Vec<Op>,
    next: Vec<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Op {
    State(u32),
    Input(u32),
    Number(u64),
    Neg(u32),
    Arith(BinaryOp, u32, u32),
    Compare(CompareOp, u32, u32),
    Same(bool, u32, u32),
    And(u32, u32),
    Or(u32, u32),
    Not(u32),
    Select(u32, u32, u32),
    Defined(u32),
    Abs(u32),
    Log(u32),
    Sqrt(u32),
    Min(u32, u32),
    Max(u32, u32),
    Round(u32, u32),
}

impl<T> Test<T> {
    #[inline]
    fn holds(&self, held: f64, operand: impl FnOnce() -> f64) -> bool {
        match self {
            Test::Defined => !held.is_nan(),
            Test::Undefined => held.is_nan(),
            Test::Against(op, _) => compare(*op, held, operand()),
        }
    }
}

pub(crate) trait Truth: Copy {
    fn holds(self) -> bool;
}

impl Truth for bool {
    fn holds(self) -> bool {
        self
    }
}

impl Truth for f64 {
    fn holds(self) -> bool {
        self != 0.0
    }
}

pub(crate) enum Folded {
    Numbers(Vec<f64>),
    Flags(Vec<bool>),
}

fn flag(holds: bool) -> f64 {
    f64::from(u8::from(holds))
}

impl Fold {
    pub fn width(&self) -> usize {
        self.states.len()
    }

    pub(crate) fn ops(&self) -> usize {
        match &self.shape {
            Shape::Machine(machine) => machine.ops.len(),
            Shape::Toggle | Shape::Latch(_) => 1,
        }
    }

    pub(crate) fn inputs_read(&self, known: impl Fn(usize) -> Option<bool>) -> Vec<usize> {
        match &self.shape {
            Shape::Toggle => vec![0, 1, 2],
            Shape::Latch(latch) if latch.gate.and_then(&known) == Some(false) => vec![0],
            Shape::Latch(latch) => {
                let tested = latch.tests.iter().filter_map(|test| match test {
                    Test::Against(_, at) => Some(*at),
                    Test::Defined | Test::Undefined => None,
                });
                [0, 1].into_iter().chain(latch.gate).chain(latch.free).chain(tested).collect()
            }
            Shape::Machine(machine) => (0..self.width()).chain(machine.inputs_read(known)).collect(),
        }
    }

    pub(crate) fn run<'c, F: Truth + 'c>(&self, len: usize, numbers: impl Fn(usize) -> Cow<'c, [f64]>, flags: impl Fn(usize) -> Cow<'c, [F]>) -> Folded {
        if len == 0 {
            return if self.states == [true] { Folded::Flags(Vec::new()) } else { Folded::Numbers(Vec::new()) };
        }
        match &self.shape {
            Shape::Toggle => {
                let (first, held_true, held_false) = (flags(0), flags(1), flags(2));
                let mut held = first[0].holds();
                let toggled = held_true[..len].iter().zip(&held_false[..len]).map(|(&if_held, &if_not)| {
                    held = if held { if_held.holds() } else { if_not.holds() };
                    held
                });
                Folded::Flags(toggled.collect())
            }
            Shape::Latch(latch) => {
                let (first, value) = (numbers(0), numbers(1));
                let open = Opened { gate: latch.gate.map(&flags), free: latch.free.map(&flags) };
                Folded::Numbers(match latch.bounds() {
                    Some(bounds) => bounds.run(first[0], &value[..len], open, numbers),
                    None => latch.run(first[0], &value[..len], open, numbers),
                })
            }
            Shape::Machine(machine) => {
                let width = self.width();
                let lanes: Vec<Cow<[f64]>> = (0..machine.inputs).map(&numbers).collect();
                let mut state: Vec<f64> = lanes[..width].iter().map(|lane| lane[0]).collect();
                let mut registers = vec![0.0; machine.ops.len()];
                let mut out = Vec::with_capacity(len * width);
                (0..len).for_each(|t| {
                    machine.step(&|input| lanes[input][t], &mut state, &mut registers);
                    out.extend_from_slice(&state);
                });
                if self.states == [true] { Folded::Flags(out.into_iter().map(|held| held != 0.0).collect()) } else { Folded::Numbers(out) }
            }
        }
    }

    #[inline]
    pub(crate) fn step(&self, read: &impl Fn(usize) -> f64, state: &mut [f64], registers: &mut [f64]) {
        match &self.shape {
            Shape::Toggle => state[0] = read(if state[0] != 0.0 { 1 } else { 2 }),
            Shape::Latch(latch) => {
                let held = state[0];
                if latch.gate.is_none_or(|at| read(at) != 0.0)
                    && (latch.free.is_some_and(|at| read(at) != 0.0)
                        || latch.tests.iter().any(|test| {
                            test.holds(held, || match *test {
                                Test::Against(_, at) => read(at),
                                Test::Defined | Test::Undefined => f64::NAN,
                            })
                        }))
                {
                    state[0] = read(1);
                }
            }
            Shape::Machine(machine) => machine.step(read, state, registers),
        }
    }
}

struct Opened<'c, F: Truth> {
    gate: Option<Cow<'c, [F]>>,
    free: Option<Cow<'c, [F]>>,
}

impl<F: Truth> Opened<'_, F> {
    #[inline]
    fn gate(&self, t: usize) -> bool {
        self.gate.as_ref().is_none_or(|gate| gate[t].holds())
    }

    #[inline]
    fn free(&self, t: usize) -> bool {
        self.free.as_ref().is_some_and(|free| free[t].holds())
    }
}

struct Bounded {
    undefined: bool,
    below: Option<usize>,
    above: Option<usize>,
}

impl Latch {
    fn bounds(&self) -> Option<Bounded> {
        let mut bounded = Bounded { undefined: false, below: None, above: None };
        for &test in &self.tests {
            match test {
                Test::Undefined if !bounded.undefined => bounded.undefined = true,
                Test::Against(CompareOp::Lt, at) if bounded.below.is_none() => bounded.below = Some(at),
                Test::Against(CompareOp::Gt, at) if bounded.above.is_none() => bounded.above = Some(at),
                _ => return None,
            }
        }
        Some(bounded)
    }

    fn run<'c, F: Truth>(&self, first: f64, value: &[f64], open: Opened<F>, numbers: impl Fn(usize) -> Cow<'c, [f64]>) -> Vec<f64> {
        let operands: Vec<Cow<[f64]>> = self
            .tests
            .iter()
            .map(|&test| match test {
                Test::Against(_, at) => numbers(at),
                Test::Defined | Test::Undefined => Cow::Borrowed(&[] as &[f64]),
            })
            .collect();
        let mut held = first;
        let latched = value.iter().enumerate().map(|(t, &next)| {
            let hit = self.tests.iter().zip(&operands).fold(open.free(t), |any, (test, operand)| any | test.holds(held, || operand[t]));
            held = if open.gate(t) & hit { next } else { held };
            held
        });
        latched.collect()
    }
}

impl Bounded {
    fn run<'c, F: Truth>(&self, first: f64, value: &[f64], open: Opened<F>, numbers: impl Fn(usize) -> Cow<'c, [f64]>) -> Vec<f64> {
        let bound = |at: Option<usize>| at.map_or_else(|| Cow::Owned(vec![f64::NAN; value.len()]), &numbers);
        let (below, above) = (bound(self.below), bound(self.above));
        let mut held = first;
        let latched = value.iter().zip(&below[..value.len()]).zip(&above[..value.len()]).enumerate().map(|(t, ((&next, &below), &above))| {
            let hit = open.free(t) | (self.undefined & held.is_nan()) | (held < below) | (held > above);
            held = if open.gate(t) & hit { next } else { held };
            held
        });
        latched.collect()
    }
}

impl Machine {
    fn inputs_read(&self, known: impl Fn(usize) -> Option<bool>) -> Vec<usize> {
        let mut settled: Vec<Option<bool>> = Vec::with_capacity(self.ops.len());
        for op in &self.ops {
            let of = |at: u32| settled[at as usize];
            settled.push(match *op {
                Op::Input(at) => known(at as usize),
                Op::Number(bits) => Some(f64::from_bits(bits) != 0.0),
                Op::Not(a) => of(a).map(|holds| !holds),
                Op::And(a, b) => both(of(a), of(b)),
                Op::Or(a, b) => either(of(a), of(b)),
                _ => None,
            });
        }
        let mut read = Vec::new();
        let mut live = vec![false; self.ops.len()];
        self.next.iter().for_each(|&at| live[at as usize] = true);
        for (at, op) in self.ops.iter().enumerate().rev() {
            if !live[at] {
                continue;
            }
            let mut reach = |at: u32| live[at as usize] = true;
            match *op {
                Op::State(_) | Op::Number(_) => {}
                Op::Input(at) => read.push(at as usize),
                Op::Select(test, then, otherwise) => match settled[test as usize] {
                    Some(holds) => reach(if holds { then } else { otherwise }),
                    None => [test, then, otherwise].into_iter().for_each(reach),
                },
                Op::Neg(a) | Op::Not(a) | Op::Defined(a) | Op::Abs(a) | Op::Log(a) | Op::Sqrt(a) => reach(a),
                Op::Arith(_, a, b) | Op::Compare(_, a, b) | Op::Same(_, a, b) | Op::And(a, b) | Op::Or(a, b) | Op::Min(a, b) | Op::Max(a, b) | Op::Round(a, b) => [a, b].into_iter().for_each(reach),
            }
        }
        read
    }

    fn step(&self, read: &impl Fn(usize) -> f64, state: &mut [f64], registers: &mut [f64]) {
        for (at, op) in self.ops.iter().enumerate() {
            let get = |r: u32| registers[r as usize];
            registers[at] = match *op {
                Op::State(i) => state[i as usize],
                Op::Input(i) => read(i as usize),
                Op::Number(bits) => f64::from_bits(bits),
                Op::Neg(a) => -get(a),
                Op::Arith(op, a, b) => arith_checked(op, get(a), get(b)),
                Op::Compare(op, a, b) => flag(compare(op, get(a), get(b))),
                Op::Same(equal, a, b) => flag(((get(a) != 0.0) == (get(b) != 0.0)) == equal),
                Op::And(a, b) => flag(get(a) != 0.0 && get(b) != 0.0),
                Op::Or(a, b) => flag(get(a) != 0.0 || get(b) != 0.0),
                Op::Not(a) => flag(get(a) == 0.0),
                Op::Select(test, then, otherwise) => get(if get(test) != 0.0 { then } else { otherwise }),
                Op::Defined(a) => flag(!get(a).is_nan()),
                Op::Abs(a) => get(a).abs(),
                Op::Log(a) => k::log(get(a)),
                Op::Sqrt(a) => k::sqrt(get(a)),
                Op::Min(a, b) => k::nan_min(get(a), get(b)),
                Op::Max(a, b) => k::nan_max(get(a), get(b)),
                Op::Round(a, b) => k::round(get(a), get(b)),
            };
        }
        for (held, &next) in state.iter_mut().zip(&self.next) {
            *held = registers[next as usize];
        }
    }
}

pub(crate) fn is_pointwise(builtin: Builtin) -> bool {
    matches!(builtin, Builtin::Defined | Builtin::Abs | Builtin::Min | Builtin::Max | Builtin::Log | Builtin::Sqrt | Builtin::Round)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Carried {
    pub held: ExprId,
    pub init: ExprId,
    pub end: ExprId,
}

pub(crate) struct Lowering<'g> {
    graph: &'g mut Graph,
    feed: Option<Feed>,
    states: Vec<Carried>,
    columns: Vec<Option<ExprId>>,
    done: HashMap<ExprId, ExprId>,
    gated: HashMap<ExprId, Vec<(ExprId, ExprId)>>,
    visits: usize,
}

struct Guard {
    gate: Vec<ExprId>,
    free: Vec<ExprId>,
    tests: Vec<Test<ExprId>>,
}

impl Guard {
    fn free(test: ExprId) -> Guard {
        Guard { gate: Vec::new(), free: vec![test], tests: Vec::new() }
    }

    fn test(test: Test<ExprId>) -> Guard {
        Guard { gate: Vec::new(), free: Vec::new(), tests: vec![test] }
    }
}

enum Assigns {
    Never,
    Always,
    When(Guard),
}

const LATCH_VISITS: usize = 256;

impl<'g> Lowering<'g> {
    pub(crate) fn new(graph: &'g mut Graph, feed: Option<Feed>, mut states: Vec<Carried>) -> Result<Self, GraphFull> {
        for state in &mut states {
            if let Node::Each(scalar, _) = *graph.node(state.init) {
                state.init = scalar;
            }
        }
        let columns = vec![None; states.len()];
        let mut lowering = Lowering { graph, feed, states, columns, done: HashMap::new(), gated: HashMap::new(), visits: 0 };
        lowering.resolve()?;
        Ok(lowering)
    }

    pub(crate) fn column(&self, state: usize) -> ExprId {
        self.columns[state].expect("`new`가 모든 상태의 열을 만든다")
    }

    pub(crate) fn value(&mut self, id: ExprId) -> Result<ExprId, GraphFull> {
        let mut done = std::mem::take(&mut self.done);
        let lowered = self.rewrite(id, &mut done);
        self.done = done;
        self.broadcast(lowered?)
    }

    fn resolve(&mut self) -> Result<(), GraphFull> {
        let slots: HashMap<ExprId, usize> = self.states.iter().enumerate().map(|(i, state)| (state.held, i)).collect();
        let direct: Vec<Vec<usize>> = self.states.iter().map(|state| self.holding(state.end, &HashMap::new()).iter().filter_map(|id| slots.get(id).copied()).collect()).collect();
        let reach: Vec<HashSet<usize>> = (0..direct.len())
            .map(|from| {
                let mut seen = HashSet::new();
                let mut stack = direct[from].clone();
                while let Some(at) = stack.pop() {
                    if seen.insert(at) {
                        stack.extend(&direct[at]);
                    }
                }
                seen
            })
            .collect();
        let mut order: Vec<usize> = (0..self.states.len()).collect();
        order.sort_by_key(|&i| (reach[i].len() + usize::from(!reach[i].contains(&i)), i));
        for i in order {
            if self.columns[i].is_some() {
                continue;
            }
            let component: Vec<usize> = (0..self.states.len()).filter(|&j| j == i || (reach[i].contains(&j) && reach[j].contains(&i))).collect();
            for &member in &component {
                for &dependency in &direct[member] {
                    if !component.contains(&dependency) {
                        self.prior(dependency)?;
                    }
                }
            }
            if component.len() == 1 && !reach[i].contains(&i) {
                let mut local = self.done.clone();
                let column = self.body(self.states[i].end, &mut local)?;
                let column = self.broadcast(column)?;
                self.settle(i, column);
            } else {
                self.fold(&component)?;
            }
        }
        for i in 0..self.states.len() {
            self.prior(i)?;
        }
        Ok(())
    }

    fn settle(&mut self, state: usize, column: ExprId) {
        self.columns[state] = Some(column);
        let Carried { held, end, .. } = self.states[state];
        if !matches!(self.graph.node(end), Node::Held(..)) && self.graph.holds(end) {
            self.done.insert(end, column);
        }
        if let Node::Select { test, then, otherwise } = *self.graph.node(end)
            && otherwise == held
            && then != held
            && self.graph.holds(then)
        {
            self.gated.entry(test).or_default().push((then, column));
        }
    }

    fn body(&mut self, end: ExprId, memo: &mut HashMap<ExprId, ExprId>) -> Result<ExprId, GraphFull> {
        let Node::Select { test, then, otherwise } = *self.graph.node(end) else { return self.rewrite(end, memo) };
        let Some(known) = self.gated.get(&test) else { return self.rewrite(end, memo) };
        let mut inside = memo.clone();
        inside.extend(known.iter().copied());
        let then = self.rewrite(then, &mut inside)?;
        let (test, otherwise) = (self.rewrite(test, memo)?, self.rewrite(otherwise, memo)?);
        let node = Node::Select { test, then, otherwise };
        let lowered = match self.simplified(&node) {
            Some(known) => known,
            None => self.graph.add(node, self.graph.ty(end))?,
        };
        memo.insert(end, lowered);
        Ok(lowered)
    }

    fn prior(&mut self, state: usize) -> Result<(), GraphFull> {
        let Carried { held, init, .. } = self.states[state];
        if self.done.contains_key(&held) {
            return Ok(());
        }
        let x = self.column(state);
        let prior = self.graph.add_sized(Node::Prior { start: init, x }, self.graph.ty(held), 1, 1)?;
        self.done.insert(held, prior);
        Ok(())
    }

    fn holding(&self, root: ExprId, known: &HashMap<ExprId, ExprId>) -> Vec<ExprId> {
        let mut seen = HashSet::new();
        let mut stack = vec![root];
        while let Some(at) = stack.pop() {
            if self.graph.holds(at) && !known.contains_key(&at) && seen.insert(at) {
                stack.extend(Graph::each_child(self.graph.node(at)));
            }
        }
        let mut found: Vec<ExprId> = seen.into_iter().collect();
        found.sort();
        found
    }

    fn rewrite(&mut self, root: ExprId, memo: &mut HashMap<ExprId, ExprId>) -> Result<ExprId, GraphFull> {
        for id in self.holding(root, memo) {
            let node = self.graph.node(id).clone();
            let lowered = if matches!(node, Node::Held(..)) {
                self.done[&id]
            } else {
                let node = Graph::with_children(node, |child| memo.get(&child).copied().unwrap_or(child));
                match self.simplified(&node) {
                    Some(known) => known,
                    None => self.graph.add(node, self.graph.ty(id))?,
                }
            };
            memo.insert(id, lowered);
        }
        Ok(memo.get(&root).copied().unwrap_or(root))
    }

    fn known(&self, id: ExprId) -> Option<bool> {
        match self.graph.node(id) {
            Node::Each(x, _) => match self.graph.node(*x) {
                Node::Bool(value) => Some(*value),
                _ => None,
            },
            _ => None,
        }
    }

    fn simplified(&self, node: &Node) -> Option<ExprId> {
        let chosen = match *node {
            Node::And(a, b) => match (self.known(a), self.known(b)) {
                (Some(true), _) | (_, Some(false)) => Some(b),
                (Some(false), _) | (_, Some(true)) => Some(a),
                _ => None,
            },
            Node::Or(a, b) => match (self.known(a), self.known(b)) {
                (Some(true), _) | (_, Some(false)) => Some(a),
                (Some(false), _) | (_, Some(true)) => Some(b),
                _ => None,
            },
            Node::Select { test, then, otherwise } => Some(if self.known(test)? { then } else { otherwise }),
            _ => None,
        };
        chosen.filter(|&id| self.graph.ty(id).is_series())
    }

    fn broadcast(&mut self, id: ExprId) -> Result<ExprId, GraphFull> {
        let ty = self.graph.ty(id);
        if ty.is_series() {
            return Ok(id);
        }
        let series = if ty.is_boolean() { Ty::Condition } else { Ty::Series };
        self.graph.add_sized(Node::Each(id, self.feed), series, self.graph.tree_size(id), 1)
    }

    fn fold(&mut self, component: &[usize]) -> Result<(), GraphFull> {
        if let [state] = *component
            && self.fold_alone(state)?
        {
            return Ok(());
        }
        self.fold_together(component)
    }

    fn fold_alone(&mut self, state: usize) -> Result<bool, GraphFull> {
        let Carried { held, init, end } = self.states[state];
        let mut local = self.done.clone();
        local.insert(held, held);
        let body = self.body(end, &mut local)?;
        if self.graph.ty(held).is_boolean() {
            let mut inputs = vec![init];
            for assumed in [true, false] {
                let constant = self.graph.add_sized(Node::Bool(assumed), Ty::Bool, 1, 1)?;
                let constant = self.broadcast(constant)?;
                let mut local = self.done.clone();
                local.insert(held, constant);
                let branch = self.rewrite(body, &mut local)?;
                inputs.push(self.broadcast(branch)?);
            }
            self.emit(state, Fold { states: vec![true], shape: Shape::Toggle }, inputs)?;
            return Ok(true);
        }
        let mut value = None;
        self.visits = LATCH_VISITS;
        let Some(Assigns::When(guard)) = self.assigns(body, held, &mut value)? else { return Ok(false) };
        let Some(value) = value else { return Ok(false) };
        let mut inputs = vec![init, value];
        let gate = self.joined(&guard.gate, true)?.map(|id| {
            inputs.push(id);
            inputs.len() - 1
        });
        let free = self.joined(&guard.free, false)?.map(|id| {
            inputs.push(id);
            inputs.len() - 1
        });
        let tests = guard
            .tests
            .into_iter()
            .map(|test| match test {
                Test::Against(op, operand) => {
                    inputs.push(operand);
                    Test::Against(op, inputs.len() - 1)
                }
                Test::Defined => Test::Defined,
                Test::Undefined => Test::Undefined,
            })
            .collect();
        self.emit(state, Fold { states: vec![false], shape: Shape::Latch(Latch { gate, free, tests }) }, inputs)?;
        Ok(true)
    }

    fn joined(&mut self, parts: &[ExprId], all: bool) -> Result<Option<ExprId>, GraphFull> {
        let mut parts = parts.iter().copied();
        let Some(mut joined) = parts.next() else { return Ok(None) };
        for part in parts {
            let series = self.graph.ty(joined).is_series() || self.graph.ty(part).is_series();
            let node = if all { Node::And(joined, part) } else { Node::Or(joined, part) };
            joined = self.graph.add(node, Ty::boolean_of(series))?;
        }
        Ok(Some(joined))
    }

    fn assigns(&mut self, id: ExprId, held: ExprId, value: &mut Option<ExprId>) -> Result<Option<Assigns>, GraphFull> {
        if id == held {
            return Ok(Some(Assigns::Never));
        }
        if !self.graph.holds(id) {
            return Ok((*value.get_or_insert(id) == id).then_some(Assigns::Always));
        }
        let Node::Select { test, then, otherwise } = *self.graph.node(id) else { return Ok(None) };
        if !self.visit() {
            return Ok(None);
        }
        let (Some(yes), Some(no)) = (self.assigns(then, held, value)?, self.assigns(otherwise, held, value)?) else { return Ok(None) };
        if !self.graph.holds(test) {
            return Ok(match (yes, no) {
                (Assigns::Never, Assigns::Never) => Some(Assigns::Never),
                (Assigns::Always, Assigns::Always) => Some(Assigns::Always),
                (Assigns::Always, Assigns::Never) => Some(Assigns::When(Guard::free(test))),
                (Assigns::When(mut guard), Assigns::Never) => {
                    guard.gate.push(test);
                    Some(Assigns::When(guard))
                }
                (Assigns::Never, other) => {
                    let negated = self.graph.add(Node::Not(test), self.graph.ty(test))?;
                    Some(match other {
                        Assigns::When(mut guard) => {
                            guard.gate.push(negated);
                            Assigns::When(guard)
                        }
                        _ => Assigns::When(Guard::free(negated)),
                    })
                }
                (Assigns::Always, Assigns::When(mut guard)) if guard.gate.is_empty() => {
                    guard.free.push(test);
                    Some(Assigns::When(guard))
                }
                _ => None,
            });
        }
        let Some(mut guard) = self.condition(test, held) else { return Ok(None) };
        Ok(match (yes, no) {
            (Assigns::Never, Assigns::Never) => Some(Assigns::Never),
            (Assigns::Always, Assigns::Never) => Some(Assigns::When(guard)),
            (Assigns::Always, Assigns::When(other)) if guard.gate.is_empty() && other.gate.is_empty() => {
                guard.free.extend(other.free);
                guard.tests.extend(other.tests);
                Some(Assigns::When(guard))
            }
            _ => None,
        })
    }

    fn visit(&mut self) -> bool {
        let open = self.visits > 0;
        self.visits = self.visits.saturating_sub(1);
        open
    }

    fn condition(&mut self, id: ExprId, held: ExprId) -> Option<Guard> {
        if !self.graph.holds(id) {
            return Some(Guard::free(id));
        }
        if !self.visit() {
            return None;
        }
        let defined = |id: ExprId| matches!(self.graph.node(id), Node::Call(Builtin::Defined, args) if args[0] == held);
        match *self.graph.node(id) {
            Node::Or(a, b) => {
                let (mut a, b) = (self.condition(a, held)?, self.condition(b, held)?);
                if !a.gate.is_empty() || !b.gate.is_empty() {
                    return None;
                }
                a.free.extend(b.free);
                a.tests.extend(b.tests);
                Some(a)
            }
            Node::And(a, b) => {
                let (free, dependent) = if self.graph.holds(a) { (b, a) } else { (a, b) };
                if self.graph.holds(free) {
                    return None;
                }
                let mut guard = self.condition(dependent, held)?;
                guard.gate.push(free);
                Some(guard)
            }
            Node::Not(x) if defined(x) => Some(Guard::test(Test::Undefined)),
            Node::Call(..) if defined(id) => Some(Guard::test(Test::Defined)),
            Node::Compare(op, a, b) if a == held && !self.graph.holds(b) => Some(Guard::test(Test::Against(op, b))),
            Node::Compare(op, a, b) if b == held && !self.graph.holds(a) => Some(Guard::test(Test::Against(mirrored(op), a))),
            _ => None,
        }
    }

    fn fold_together(&mut self, component: &[usize]) -> Result<(), GraphFull> {
        let mut builder = Builder { ops: Vec::new(), inputs: component.iter().map(|&i| self.states[i].init).collect(), registers: HashMap::new() };
        for (local, &state) in component.iter().enumerate() {
            let held = self.states[state].held;
            let register = builder.push(Op::State(local as u32));
            builder.registers.insert(held, register);
        }
        let mut body: Vec<ExprId> = component.iter().flat_map(|&i| self.holding(self.states[i].end, &self.done)).collect();
        body.sort();
        body.dedup();
        for id in body {
            if builder.registers.contains_key(&id) {
                continue;
            }
            let node = self.graph.node(id).clone();
            let children: Vec<u32> = Graph::each_child(&node).map(|child| self.operand(&mut builder, child)).collect();
            let at = |i: usize| children[i];
            let op = match node {
                Node::Neg(_) => Op::Neg(at(0)),
                Node::Arith(op, ..) => Op::Arith(op, at(0), at(1)),
                Node::Compare(op, a, _) if self.graph.ty(a).is_boolean() => Op::Same(op == CompareOp::Eq, at(0), at(1)),
                Node::Compare(op, ..) => Op::Compare(op, at(0), at(1)),
                Node::And(..) => Op::And(at(0), at(1)),
                Node::Or(..) => Op::Or(at(0), at(1)),
                Node::Not(_) => Op::Not(at(0)),
                Node::Select { .. } => Op::Select(at(0), at(1), at(2)),
                Node::Call(Builtin::Defined, _) => Op::Defined(at(0)),
                Node::Call(Builtin::Abs, _) => Op::Abs(at(0)),
                Node::Call(Builtin::Log, _) => Op::Log(at(0)),
                Node::Call(Builtin::Sqrt, _) => Op::Sqrt(at(0)),
                Node::Call(Builtin::Min, _) => Op::Min(at(0), at(1)),
                Node::Call(Builtin::Max, _) => Op::Max(at(0), at(1)),
                Node::Call(Builtin::Round, _) => Op::Round(at(0), at(1)),
                _ => unreachable!("검사기는 봉마다 계산하는 함수에만 앞 봉 값을 넘긴다"),
            };
            let register = builder.push(op);
            builder.registers.insert(id, register);
        }
        let next = component.iter().map(|&i| self.operand(&mut builder, self.states[i].end)).collect();
        let states = component.iter().map(|&i| self.graph.ty(self.states[i].held).is_boolean()).collect();
        let fold = Fold { states, shape: Shape::Machine(Machine { inputs: builder.inputs.len(), ops: builder.ops, next }) };
        if let [state] = *component {
            return self.emit(state, fold, builder.inputs);
        }
        let weight = fold.ops();
        let inputs = self.pinned(builder.inputs)?;
        let fold = self.graph.add_sized(Node::Fold(Arc::new(fold), inputs.into_boxed_slice()), Ty::Series, 1, weight)?;
        for (local, &state) in component.iter().enumerate() {
            let Carried { held, init, end } = self.states[state];
            let size = self.graph.tree_size(init).saturating_add(self.graph.tree_size(end));
            let column = self.graph.add_sized(Node::Slot(fold, local as u16), self.graph.ty(held), size, 1)?;
            self.graph.remember(column, init, end, held);
            self.settle(state, column);
        }
        Ok(())
    }

    fn operand(&self, builder: &mut Builder, id: ExprId) -> u32 {
        if let Some(&register) = builder.registers.get(&id) {
            return register;
        }
        let source = self.done.get(&id).copied().unwrap_or(id);
        let register = match self.graph.node(source) {
            Node::Number(bits) => builder.push(Op::Number(*bits)),
            Node::Bool(value) => builder.push(Op::Number(flag(*value).to_bits())),
            _ => {
                let at = builder.inputs.len();
                builder.inputs.push(source);
                builder.push(Op::Input(at as u32))
            }
        };
        builder.registers.insert(id, register);
        register
    }

    fn pinned(&mut self, mut inputs: Vec<ExprId>) -> Result<Vec<ExprId>, GraphFull> {
        if let Some(feed) = self.feed
            && inputs.iter().all(|&id| self.graph.frame(id) == Frame::Free)
        {
            inputs.push(self.graph.add(Node::SeriesIn(SeriesField::Close, feed), Ty::Series)?);
        }
        Ok(inputs)
    }

    fn emit(&mut self, state: usize, fold: Fold, inputs: Vec<ExprId>) -> Result<(), GraphFull> {
        let Carried { held, init, end } = self.states[state];
        let size = self.graph.tree_size(init).saturating_add(self.graph.tree_size(end));
        let weight = fold.ops();
        let inputs = self.pinned(inputs)?;
        let column = self.graph.add_sized(Node::Fold(Arc::new(fold), inputs.into_boxed_slice()), self.graph.ty(held), size, weight)?;
        self.graph.remember(column, init, end, held);
        self.settle(state, column);
        Ok(())
    }
}

struct Builder {
    ops: Vec<Op>,
    inputs: Vec<ExprId>,
    registers: HashMap<ExprId, u32>,
}

impl Builder {
    fn push(&mut self, op: Op) -> u32 {
        self.ops.push(op);
        (self.ops.len() - 1) as u32
    }
}

pub(crate) fn both(a: Option<bool>, b: Option<bool>) -> Option<bool> {
    match (a, b) {
        (Some(false), _) | (_, Some(false)) => Some(false),
        (Some(true), Some(true)) => Some(true),
        _ => None,
    }
}

pub(crate) fn either(a: Option<bool>, b: Option<bool>) -> Option<bool> {
    both(a.map(|a| !a), b.map(|b| !b)).map(|neither| !neither)
}

fn mirrored(op: CompareOp) -> CompareOp {
    match op {
        CompareOp::Lt => CompareOp::Gt,
        CompareOp::Le => CompareOp::Ge,
        CompareOp::Gt => CompareOp::Lt,
        CompareOp::Ge => CompareOp::Le,
        CompareOp::Eq => CompareOp::Eq,
        CompareOp::Ne => CompareOp::Ne,
    }
}
