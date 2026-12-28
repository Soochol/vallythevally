use std::ops::Range;

use crate::api::Screen;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Shortfall {
    NoData,
    HistoryShort,
    ListedTooShort,
    MinuteUncovered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Verdict {
    Failed,
    Unjudged(Shortfall),
    Matched,
}

impl Verdict {
    pub(super) fn of(holds: bool) -> Verdict {
        if holds { Verdict::Matched } else { Verdict::Failed }
    }

    pub(super) fn or(self, other: Verdict) -> Verdict {
        self.max(other)
    }

    pub(super) fn and(self, other: Verdict) -> Verdict {
        match (self, other) {
            (Verdict::Failed, _) | (_, Verdict::Failed) => Verdict::Failed,
            (Verdict::Unjudged(a), Verdict::Unjudged(b)) => Verdict::Unjudged(a.max(b)),
            (Verdict::Unjudged(why), Verdict::Matched) | (Verdict::Matched, Verdict::Unjudged(why)) => Verdict::Unjudged(why),
            (Verdict::Matched, Verdict::Matched) => Verdict::Matched,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Placed<T> {
    pub(super) at: usize,
    pub(super) rule: T,
}

#[derive(Debug, Clone)]
pub(super) struct Clauses {
    conditions: usize,
    groups: Vec<Range<usize>>,
}

impl Clauses {
    pub(super) fn of(screen: &Screen) -> Clauses {
        let groups = screen.clauses().into_iter().filter(|clause| clause.len() > 1).collect();
        Clauses { conditions: screen.conditions.len(), groups }
    }

    pub(super) fn groups(&self) -> &[Range<usize>] {
        &self.groups
    }

    pub(super) fn stands_alone(&self, at: usize) -> bool {
        !self.groups.iter().any(|group| group.contains(&at))
    }

    pub(super) fn matched_conditions(&self, matched_in_groups: impl Iterator<Item = usize>) -> Vec<u32> {
        if self.groups.is_empty() {
            return Vec::new();
        }
        let mut matched: Vec<u32> = (0..self.conditions).filter(|&at| self.stands_alone(at)).chain(matched_in_groups).map(|at| at as u32).collect();
        matched.sort_unstable();
        matched
    }
}
