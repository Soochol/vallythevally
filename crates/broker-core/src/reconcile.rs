use contract::audit::{OrderIntentKind, OrderResolvedBy};
use contract::gateway::{GatewayErrorCode, OrderCommand, OrderNo};
use domain::KstTime;

use crate::judge::{ABSENT_RECHECK_MS, MAX_PROBE_FAILURES, PROBE_RETRY_MS, Verdict};
use crate::ledger::Unresolved;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeDecision {
    Resolve { order_no: Option<OrderNo>, by: OrderResolvedBy },
    Recheck { at_ms: i64 },
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureDecision {
    Retry { at_ms: i64 },
    Manual,
}

pub const fn should_hold_unknown(command: &OrderCommand) -> bool {
    OrderIntentKind::of(command).is_place()
}

pub fn day_changed(sent_at_ms: i64, now_ms: i64) -> bool {
    KstTime::from_unix(sent_at_ms.div_euclid(1000)).kst_date() != KstTime::from_unix(now_ms.div_euclid(1000)).kst_date()
}

pub fn apply_verdict<C>(held: &mut Unresolved<C>, verdict: Verdict, now_ms: i64) -> ProbeDecision {
    match verdict {
        Verdict::Found(order_no) => {
            let by = if held.noticed.as_ref() == Some(&order_no) { OrderResolvedBy::FillNotice } else { OrderResolvedBy::Probe };
            ProbeDecision::Resolve { order_no: Some(order_no), by }
        }
        Verdict::Absent if held.absent >= 1 => ProbeDecision::Resolve { order_no: None, by: OrderResolvedBy::Probe },
        Verdict::Absent => {
            held.absent += 1;
            held.failures = 0;
            let at_ms = now_ms + ABSENT_RECHECK_MS;
            held.due_ms = at_ms;
            ProbeDecision::Recheck { at_ms }
        }
        Verdict::Ambiguous => ProbeDecision::Manual,
    }
}

pub fn record_probe_failure<C>(held: &mut Unresolved<C>, code: GatewayErrorCode, now_ms: i64) -> FailureDecision {
    let never_asked = matches!(code, GatewayErrorCode::NotConnected | GatewayErrorCode::RateLimited);
    if !never_asked {
        held.failures += 1;
    }
    let at_ms = now_ms + PROBE_RETRY_MS;
    held.due_ms = at_ms;
    if held.failures >= MAX_PROBE_FAILURES { FailureDecision::Manual } else { FailureDecision::Retry { at_ms } }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contract::Broker;
    use contract::SymbolCode;
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderPrice, OrderSide, OrderVenue};

    fn target() -> BrokerAccountRef {
        BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }
    }

    fn place() -> OrderCommand {
        OrderCommand::Place { target: target(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash }
    }

    fn cancel() -> OrderCommand {
        OrderCommand::Cancel { target: target(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("7").unwrap(), quantity: None }
    }

    fn amend() -> OrderCommand {
        OrderCommand::Amend { target: target(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse("7").unwrap(), price: OrderPrice::Limit { price: 71_000 }, quantity: 1 }
    }

    fn held() -> Unresolved<()> {
        Unresolved::new((), IdempotencyKey::parse("order-reconcile-00001").unwrap(), place(), 1_000, 1_000)
    }

    #[test]
    fn only_place_commands_are_held_when_unknown() {
        assert!(should_hold_unknown(&place()));
        assert!(!should_hold_unknown(&amend()));
        assert!(!should_hold_unknown(&cancel()));
    }

    #[test]
    fn day_changed_detects_kst_midnight_rollover() {
        let before = domain::KstTime::from_kst_civil(domain::KstDate::parse_yyyymmdd("20261206").unwrap(), domain::TimeOfDay::hms(23, 59, 59).unwrap()).unix() * 1_000;
        let same = before + 500;
        let next = before + 1_000;
        assert!(!day_changed(before, same));
        assert!(day_changed(before, next));
    }

    #[test]
    fn verdict_policy_handles_found_absent_twice_and_ambiguous() {
        let mut entry = held();
        let order_no = OrderNo::parse("42").unwrap();
        entry.noticed = Some(order_no.clone());
        assert_eq!(apply_verdict(&mut entry, Verdict::Found(order_no.clone()), 5_000), ProbeDecision::Resolve { order_no: Some(order_no), by: OrderResolvedBy::FillNotice });

        let mut entry = held();
        assert_eq!(apply_verdict(&mut entry, Verdict::Absent, 5_000), ProbeDecision::Recheck { at_ms: 5_000 + ABSENT_RECHECK_MS });
        assert_eq!(entry.absent, 1);
        assert_eq!(apply_verdict(&mut entry, Verdict::Absent, 8_000), ProbeDecision::Resolve { order_no: None, by: OrderResolvedBy::Probe });

        let mut entry = held();
        assert_eq!(apply_verdict(&mut entry, Verdict::Ambiguous, 5_000), ProbeDecision::Manual);
    }

    #[test]
    fn probe_failure_ignores_not_connected_and_hands_to_manual_at_limit() {
        let mut entry = held();
        for i in 0..5 {
            assert_eq!(record_probe_failure(&mut entry, GatewayErrorCode::NotConnected, 1_000 + i), FailureDecision::Retry { at_ms: 1_000 + i + PROBE_RETRY_MS });
            assert_eq!(entry.failures, 0);
        }
        assert_eq!(record_probe_failure(&mut entry, GatewayErrorCode::Unknown, 2_000), FailureDecision::Retry { at_ms: 2_000 + PROBE_RETRY_MS });
        assert_eq!(record_probe_failure(&mut entry, GatewayErrorCode::Unknown, 5_000), FailureDecision::Retry { at_ms: 5_000 + PROBE_RETRY_MS });
        assert_eq!(record_probe_failure(&mut entry, GatewayErrorCode::Unknown, 8_000), FailureDecision::Manual);
    }
}
