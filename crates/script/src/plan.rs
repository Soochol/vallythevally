use crate::graph::{ExprId, Node, ParamId};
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

    fn union(self, other: ParamSet) -> ParamSet {
        ParamSet(self.0 | other.0)
    }
}

#[derive(Debug, Clone)]
pub struct Plan {
    order: Vec<ExprId>,
    depends: Vec<ParamSet>,
    reachable: Vec<bool>,
}

impl Plan {
    pub fn new(program: &Program) -> Plan {
        let graph = &program.graph;
        let mut reachable = vec![false; graph.len()];
        let mut stack: Vec<ExprId> = program.actions.iter().flat_map(|a| a.action.exprs()).collect();
        while let Some(id) = stack.pop() {
            if std::mem::replace(&mut reachable[id.index()], true) {
                continue;
            }
            stack.extend(graph.children(graph.node(id)));
        }
        let mut depends = vec![ParamSet::default(); graph.len()];
        let mut order = Vec::new();
        for (index, &needed) in reachable.iter().enumerate() {
            if !needed {
                continue;
            }
            let id = graph.id_at(index);
            let node = graph.node(id);
            let own = match node {
                Node::Param(param) => ParamSet::default().with(*param),
                _ => ParamSet::default(),
            };
            depends[index] = graph.children(node).iter().fold(own, |acc, child| acc.union(depends[child.index()]));
            order.push(id);
        }
        Plan { order, depends, reachable }
    }

    pub fn order(&self) -> &[ExprId] {
        &self.order
    }

    pub fn depends_on(&self, id: ExprId) -> ParamSet {
        self.depends[id.index()]
    }

    pub fn is_needed(&self, id: ExprId) -> bool {
        self.reachable.get(id.index()).copied().unwrap_or(false)
    }

    pub fn dependents(&self, param: ParamId) -> impl Iterator<Item = ExprId> + '_ {
        self.order.iter().copied().filter(move |id| self.depends[id.index()].contains(param))
    }
}
