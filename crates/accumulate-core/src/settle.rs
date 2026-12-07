use contract::accumulate::AccumulateRuleId;
use contract::gateway::IdempotencyKey;
use domain::KstDate;
use serde::{Deserialize, Serialize};

use crate::evaluate::settled_carry;
use crate::types::{Basis, Won};

pub fn deterministic_idempotency_key(rule_id: &AccumulateRuleId, trading_day: KstDate) -> IdempotencyKey {
    let key = format!("acc-{}-{}", rule_id.as_str(), trading_day.yyyymmdd());
    IdempotencyKey::parse(&key).expect("규칙 ID(8..=40)와 관측일(8)의 조합은 멱등 키 범위(16..=64) 안이다")
}

pub fn same_order_no(a: &str, b: &str) -> bool {
    let a = a.trim().trim_start_matches('0');
    let b = b.trim().trim_start_matches('0');
    !a.is_empty() && a == b
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillEntry {
    pub order_no: String,
    pub is_buy: bool,
    pub quantity: u64,
    pub price_won: Won,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillSummary {
    pub filled_quantity: u64,
    pub filled_amount_won: Won,
}

pub fn aggregate_fills(order_no: &str, fills: &[FillEntry]) -> FillSummary {
    let mut filled_quantity = 0u64;
    let mut filled_amount = 0u64;
    for entry in fills {
        if entry.is_buy && same_order_no(&entry.order_no, order_no) {
            filled_quantity = filled_quantity.saturating_add(entry.quantity);
            filled_amount = filled_amount.saturating_add(entry.quantity.saturating_mul(entry.price_won.get()));
        }
    }
    FillSummary { filled_quantity, filled_amount_won: Won::new(filled_amount) }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRun {
    pub ordered_quantity: u64,
    pub prev_filled_quantity: u64,
    pub prev_filled_amount_won: Won,
    pub basis: Basis,
    pub carry_enabled: bool,
    pub budget_won: Won,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum SettlementDecision {
    Filled { filled_quantity: u64, filled_amount_won: Won, carry_after: Won },
    Unfilled { carry_after: Won },
    Progress { filled_quantity: u64, filled_amount_won: Won },
    NoChange,
}

pub fn settle_pending(pending: &PendingRun, fills: FillSummary, finalize_eod: bool) -> SettlementDecision {
    if fills.filled_quantity > 0 && (fills.filled_quantity >= pending.ordered_quantity || finalize_eod) {
        let carry_after = settled_carry(pending.basis, pending.carry_enabled, pending.budget_won, fills.filled_amount_won);
        return SettlementDecision::Filled { filled_quantity: fills.filled_quantity, filled_amount_won: fills.filled_amount_won, carry_after };
    }
    if finalize_eod {
        let carry_after = settled_carry(pending.basis, pending.carry_enabled, pending.budget_won, Won::ZERO);
        return SettlementDecision::Unfilled { carry_after };
    }
    if fills.filled_quantity > pending.prev_filled_quantity || fills.filled_amount_won != pending.prev_filled_amount_won {
        return SettlementDecision::Progress { filled_quantity: fills.filled_quantity, filled_amount_won: fills.filled_amount_won };
    }
    SettlementDecision::NoChange
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_key_matches_contract_format() {
        let id = AccumulateRuleId::parse("rule-0001").unwrap();
        let day = KstDate::new(2027, 1, 18).unwrap();
        assert_eq!(deterministic_idempotency_key(&id, day).as_str(), "acc-rule-0001-20270118");

        let max_id = AccumulateRuleId::parse("a".repeat(40).as_str()).unwrap();
        assert_eq!(deterministic_idempotency_key(&max_id, day).as_str().len(), 53);
    }

    #[test]
    fn aggregate_fills_matches_leading_zeros_and_ignores_sells() {
        let fills = [
            FillEntry { order_no: "0000777".into(), is_buy: true, quantity: 2, price_won: Won(50_000) },
            FillEntry { order_no: "777".into(), is_buy: true, quantity: 1, price_won: Won(51_000) },
            FillEntry { order_no: "777".into(), is_buy: false, quantity: 5, price_won: Won(52_000) },
            FillEntry { order_no: "0000888".into(), is_buy: true, quantity: 3, price_won: Won(50_000) },
        ];
        let summary = aggregate_fills("00777", &fills);
        assert_eq!(summary, FillSummary { filled_quantity: 3, filled_amount_won: Won(151_000) });
        assert!(!same_order_no("0000", "0"));
    }

    #[test]
    fn settle_pending_handles_partial_full_and_eod_unfilled() {
        let pending = PendingRun {
            ordered_quantity: 3,
            prev_filled_quantity: 0,
            prev_filled_amount_won: Won::ZERO,
            basis: Basis::Amount { won: Won(150_000) },
            carry_enabled: true,
            budget_won: Won(160_000),
        };
        assert_eq!(settle_pending(&pending, FillSummary::default(), false), SettlementDecision::NoChange);
        assert_eq!(
            settle_pending(&pending, FillSummary { filled_quantity: 1, filled_amount_won: Won(50_000) }, false),
            SettlementDecision::Progress { filled_quantity: 1, filled_amount_won: Won(50_000) }
        );
        assert_eq!(
            settle_pending(&pending, FillSummary { filled_quantity: 2, filled_amount_won: Won(100_000) }, true),
            SettlementDecision::Filled { filled_quantity: 2, filled_amount_won: Won(100_000), carry_after: Won(60_000) }
        );
        assert_eq!(
            settle_pending(&pending, FillSummary { filled_quantity: 3, filled_amount_won: Won(148_000) }, false),
            SettlementDecision::Filled { filled_quantity: 3, filled_amount_won: Won(148_000), carry_after: Won(12_000) }
        );
        assert_eq!(settle_pending(&pending, FillSummary::default(), true), SettlementDecision::Unfilled { carry_after: Won(160_000) });
    }
}
