use crate::builtins::Builtin;
use crate::graph::{ExprId, Graph, Node, ParamId};
use crate::program::Program;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ParamSet(u32);

impl ParamSet {
    pub fn contains(self, id: ParamId) -> bool {
        self.0 & (1 << id.0) != 0
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    pub fn ids(self) -> impl Iterator<Item = ParamId> {
        (0..32u16).filter(move |i| self.0 & (1 << i) != 0).map(ParamId)
    }

    fn with(self, id: ParamId) -> ParamSet {
        ParamSet(self.0 | (1 << id.0))
    }

    pub fn union(self, other: ParamSet) -> ParamSet {
        ParamSet(self.0 | other.0)
    }
}

#[derive(Debug, Clone)]
pub struct Plan {
    order: Vec<ExprId>,
    depends: Vec<ParamSet>,
    after_cross: Vec<bool>,
}

pub(crate) fn reachable(graph: &Graph, roots: impl IntoIterator<Item = ExprId>) -> Vec<ExprId> {
    let mut needed = vec![false; graph.len()];
    let mut stack: Vec<ExprId> = roots.into_iter().collect();
    while let Some(id) = stack.pop() {
        if std::mem::replace(&mut needed[id.index()], true) {
            continue;
        }
        stack.extend(Graph::each_child(graph.node(id)));
    }
    (0..graph.len()).map(|index| graph.id_at(index)).filter(|id| needed[id.index()]).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrossKind {
    Top { n: ExprId },
    Pct,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CrossNode {
    pub id: ExprId,
    pub x: ExprId,
    pub kind: CrossKind,
}

impl Plan {
    pub fn new(program: &Program) -> Plan {
        Plan::rooted(&program.graph, program.actions.iter().flat_map(|a| a.action.exprs()))
    }

    pub fn rooted(graph: &Graph, roots: impl IntoIterator<Item = ExprId>) -> Plan {
        let mut depends = vec![ParamSet::default(); graph.len()];
        let mut after_cross = vec![false; graph.len()];
        let order = reachable(graph, roots);
        for &id in &order {
            let index = id.index();
            let node = graph.node(id);
            let own = match node {
                Node::Param(param) => ParamSet::default().with(*param),
                _ => ParamSet::default(),
            };
            depends[index] = Graph::each_child(node).fold(own, |acc, child| acc.union(depends[child.index()]));
            after_cross[index] = matches!(node, Node::Call(builtin, _) if builtin.is_cross_sectional()) || Graph::each_child(node).any(|child| after_cross[child.index()]);
        }
        Plan { order, depends, after_cross }
    }

    pub fn after_cross(&self, id: ExprId) -> bool {
        self.after_cross.get(id.index()).copied().unwrap_or(false)
    }

    pub fn has_cross(&self) -> bool {
        self.order.iter().any(|id| self.after_cross(*id))
    }

    pub fn cross_nodes(&self, program: &Program) -> Vec<CrossNode> {
        self.order
            .iter()
            .filter_map(|&id| match program.graph.node(id) {
                Node::Call(Builtin::RankTop, args) => Some(CrossNode { id, x: args[0], kind: CrossKind::Top { n: args[1] } }),
                Node::Call(Builtin::RankPct, args) => Some(CrossNode { id, x: args[0], kind: CrossKind::Pct }),
                _ => None,
            })
            .collect()
    }

    pub fn order(&self) -> &[ExprId] {
        &self.order
    }

    pub(crate) fn includes(&self, id: ExprId) -> bool {
        self.order.binary_search(&id).is_ok()
    }

    pub fn depends_on(&self, id: ExprId) -> ParamSet {
        self.depends[id.index()]
    }

    pub fn dependents(&self, param: ParamId) -> impl Iterator<Item = ExprId> + '_ {
        self.order.iter().copied().filter(move |id| self.depends[id.index()].contains(param))
    }
}
