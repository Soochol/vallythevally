use super::{Mono, Witness};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvidenceOutcome {
    Served,
    Fault,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvidenceStrength {
    Strong,
    Weak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Evidence {
    pub witness: Witness,
    pub outcome: EvidenceOutcome,
    pub strength: EvidenceStrength,
    pub at: Mono,
}

impl Evidence {
    pub const fn served(witness: Witness, at: Mono) -> Evidence {
        Evidence { witness, outcome: EvidenceOutcome::Served, strength: EvidenceStrength::Strong, at }
    }

    pub const fn weak_fault(witness: Witness, at: Mono) -> Evidence {
        Evidence { witness, outcome: EvidenceOutcome::Fault, strength: EvidenceStrength::Weak, at }
    }

    pub const fn strong_fault(witness: Witness, at: Mono) -> Evidence {
        Evidence { witness, outcome: EvidenceOutcome::Fault, strength: EvidenceStrength::Strong, at }
    }
}
