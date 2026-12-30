use std::collections::{HashMap, HashSet};

use contract::gateway::{Fill, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, OpenOrder, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};

pub const PROBE_WINDOW_MS: i64 = 5_000;
pub const PLACED_AFTER_SEND_MS: i64 = 60_000;
pub const ABSENT_RECHECK_MS: i64 = 2_000;
pub const PROBE_RETRY_MS: i64 = 3_000;
pub const MAX_PROBE_FAILURES: u8 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Found(OrderNo),
    Absent,
    Ambiguous,
}

fn price_agrees(sent: OrderPrice, seen: OrderPrice) -> bool {
    match sent {
        OrderPrice::Limit { .. } | OrderPrice::AfterHoursClose { .. } => sent == seen,
        OrderPrice::StopLimit { limit, .. } => sent == seen || seen == OrderPrice::Limit { price: limit },
        OrderPrice::Market | OrderPrice::BestLimit => true,
    }
}

fn fill_price_agrees(sent: OrderPrice, side: OrderSide, price: u32) -> bool {
    match (sent.limit_price(), side) {
        (Some(limit), OrderSide::Buy) => price <= limit,
        (Some(limit), OrderSide::Sell) => price >= limit,
        (None, _) => true,
    }
}

fn venue_agrees(sent: OrderVenue, price: OrderPrice, seen: OrderVenue) -> bool {
    let sent = match price {
        OrderPrice::AfterHoursClose { .. } | OrderPrice::StopLimit { .. } => OrderVenue::Krx,
        _ => sent,
    };
    sent == OrderVenue::Sor || sent == seen
}

pub fn judge(command: &OrderCommand, sent_at_ms: i64, known: &HashSet<OrderNo>, open: &[OpenOrder], fills: &[Fill]) -> Verdict {
    let OrderCommand::Place { symbol, side, venue, price, quantity, funding, .. } = command else { return Verdict::Ambiguous };
    let since = sent_at_ms.saturating_sub(PROBE_WINDOW_MS);
    let until = sent_at_ms.saturating_add(PLACED_AFTER_SEND_MS);
    let mut candidates: HashSet<OrderNo> = HashSet::new();
    for order in open {
        if order.credit && !funding.is_credit() {
            continue;
        }
        if order.symbol == *symbol && order.side == *side && order.quantity == *quantity && price_agrees(*price, order.price) && order.placed_at_ms >= since && order.placed_at_ms <= until && !known.contains(&order.order_no) {
            candidates.insert(order.order_no.clone());
        }
    }
    let mut filled: HashMap<&OrderNo, u64> = HashMap::new();
    for fill in fills {
        if fill.symbol == *symbol && fill.side == *side && fill.filled_at_ms >= since && venue_agrees(*venue, *price, fill.venue) && fill_price_agrees(*price, *side, fill.price) && !known.contains(&fill.order_no) {
            *filled.entry(&fill.order_no).or_default() += fill.quantity;
        }
    }
    candidates.extend(filled.into_iter().filter(|(_, total)| *total == u64::from(*quantity)).map(|(order_no, _)| order_no.clone()));
    let mut found = candidates.into_iter();
    match (found.next(), found.next()) {
        (None, _) => Verdict::Absent,
        (Some(order_no), None) => Verdict::Found(order_no),
        (Some(_), Some(_)) => Verdict::Ambiguous,
    }
}

pub fn not_placed_outcome() -> GatewayOutcome {
    GatewayOutcome::Err { error: GatewayError { code: GatewayErrorCode::BrokerUnavailable, retry_at_ms: None, manual_action_required: false } }
}

pub fn resolved_outcome(order_no: Option<&OrderNo>) -> GatewayOutcome {
    match order_no {
        Some(order_no) => GatewayOutcome::Ok { reply: GatewayReply::OrderAccepted { order_no: order_no.clone(), duplicate: false } },
        None => not_placed_outcome(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contract::gateway::{AfterHoursSession, OrderFunding};
    use contract::SymbolCode;
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef};

    fn place(venue: OrderVenue, price: OrderPrice, quantity: u32) -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue, price, quantity, funding: OrderFunding::Cash }
    }

    fn open(order_no: &str, price: OrderPrice, quantity: u32, placed_at_ms: i64) -> OpenOrder {
        OpenOrder { order_no: OrderNo::parse(order_no).unwrap(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, price, quantity, remaining_quantity: quantity, placed_at_ms, credit: false, route: None }
    }

    fn fill(order_no: &str, quantity: u64, price: u32, venue: OrderVenue, filled_at_ms: i64) -> Fill {
        Fill { order_no: OrderNo::parse(order_no).unwrap(), symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, quantity, price, filled_at_ms, venue, cost: None }
    }

    const SENT: i64 = 100_000;
    const LIMIT: OrderPrice = OrderPrice::Limit { price: 70_000 };

    #[test]
    fn a_limit_order_matches_only_an_open_order_with_the_same_price_quantity_and_a_time_near_the_send() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + 200)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[open("1", OrderPrice::Limit { price: 70_100 }, 3, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 4, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT - PROBE_WINDOW_MS - 1)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT - PROBE_WINDOW_MS)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
    }

    #[test]
    fn an_open_order_placed_long_after_the_send_is_not_a_candidate() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + PLACED_AFTER_SEND_MS)], &[]), Verdict::Found(OrderNo::parse("1").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT + PLACED_AFTER_SEND_MS + 1)], &[]), Verdict::Absent);
    }

    #[test]
    fn orders_the_ledger_already_accepted_are_never_candidates() {
        let command = place(OrderVenue::Krx, LIMIT, 1);
        let known: HashSet<OrderNo> = [OrderNo::parse("1").unwrap()].into_iter().collect();
        assert_eq!(judge(&command, SENT, &known, &[open("1", LIMIT, 1, SENT)], &[fill("1", 1, 70_000, OrderVenue::Krx, SENT)]), Verdict::Absent);
    }

    #[test]
    fn fills_count_when_their_quantities_add_up_and_the_price_is_no_worse_than_the_limit() {
        let command = place(OrderVenue::Krx, LIMIT, 3);
        let none = HashSet::new();
        let parts = [fill("7", 1, 69_900, OrderVenue::Krx, SENT + 10), fill("7", 2, 70_000, OrderVenue::Krx, SENT + 20)];
        assert_eq!(judge(&command, SENT, &none, &[], &parts), Verdict::Found(OrderNo::parse("7").unwrap()));
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 2, 70_000, OrderVenue::Krx, SENT)]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 3, 70_100, OrderVenue::Krx, SENT)]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 3, 70_000, OrderVenue::Nxt, SENT)]), Verdict::Absent);
        let smart = place(OrderVenue::Sor, LIMIT, 3);
        assert_eq!(judge(&smart, SENT, &none, &[], &[fill("7", 3, 70_000, OrderVenue::Nxt, SENT)]), Verdict::Found(OrderNo::parse("7").unwrap()));
    }

    #[test]
    fn an_after_hours_close_order_fills_on_krx_whatever_venue_was_sent() {
        let none = HashSet::new();
        for session in [AfterHoursSession::Pre, AfterHoursSession::Post] {
            let price = OrderPrice::AfterHoursClose { session };
            for venue in [OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor] {
                let command = place(venue, price, 3);
                assert_eq!(judge(&command, SENT, &none, &[], &[fill("7", 3, 70_000, OrderVenue::Krx, SENT)]), Verdict::Found(OrderNo::parse("7").unwrap()), "{venue:?}");
                assert_eq!(judge(&command, SENT, &none, &[open("8", price, 3, SENT)], &[]), Verdict::Found(OrderNo::parse("8").unwrap()), "{venue:?}");
            }
            let nxt_fill = [fill("7", 3, 70_000, OrderVenue::Nxt, SENT)];
            assert_eq!(judge(&place(OrderVenue::Nxt, price, 3), SENT, &none, &[], &nxt_fill), Verdict::Absent);
        }
    }

    #[test]
    fn a_stop_limit_matches_the_same_stop_still_waiting_or_the_limit_order_it_fired_into() {
        let none = HashSet::new();
        let stop = OrderPrice::StopLimit { trigger: 69_000, limit: 70_000 };
        let command = place(OrderVenue::Sor, stop, 3);
        let found = Verdict::Found(OrderNo::parse("1").unwrap());
        assert_eq!(judge(&command, SENT, &none, &[open("1", stop, 3, SENT)], &[]), found);
        assert_eq!(judge(&command, SENT, &none, &[open("1", LIMIT, 3, SENT)], &[]), found);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("1", 3, 69_900, OrderVenue::Krx, SENT)]), found);
        assert_eq!(judge(&command, SENT, &none, &[open("1", OrderPrice::StopLimit { trigger: 69_100, limit: 70_000 }, 3, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[open("1", OrderPrice::Limit { price: 69_000 }, 3, SENT)], &[]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("1", 3, 70_100, OrderVenue::Krx, SENT)]), Verdict::Absent);
        assert_eq!(judge(&command, SENT, &none, &[], &[fill("1", 3, 69_900, OrderVenue::Nxt, SENT)]), Verdict::Absent);
        assert_eq!(judge(&place(OrderVenue::Krx, LIMIT, 3), SENT, &none, &[open("1", stop, 3, SENT)], &[]), Verdict::Absent);
    }

    #[test]
    fn one_order_seen_as_open_and_filled_counts_once_and_two_different_ones_are_ambiguous() {
        let command = place(OrderVenue::Krx, OrderPrice::Market, 2);
        let none = HashSet::new();
        let same = judge(&command, SENT, &none, &[open("5", OrderPrice::Market, 2, SENT)], &[fill("5", 2, 70_000, OrderVenue::Krx, SENT)]);
        assert_eq!(same, Verdict::Found(OrderNo::parse("5").unwrap()));
        let two = judge(&command, SENT, &none, &[open("5", OrderPrice::Market, 2, SENT), open("6", OrderPrice::Limit { price: 1 }, 2, SENT)], &[]);
        assert_eq!(two, Verdict::Ambiguous);
    }

    #[test]
    fn a_credit_open_order_does_not_match_a_cash_place_but_unknown_credit_flag_still_matches_credit() {
        let none = HashSet::new();
        let cash = place(OrderVenue::Krx, LIMIT, 3);
        let credit_open = OpenOrder { credit: true, ..open("10", LIMIT, 3, SENT) };
        assert_eq!(judge(&cash, SENT, &none, std::slice::from_ref(&credit_open), &[]), Verdict::Absent);
        let credit_cmd = OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kis, broker_account: BrokerAccountNo::parse("1234567801").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: LIMIT, quantity: 3, funding: OrderFunding::Credit };
        assert_eq!(judge(&credit_cmd, SENT, &none, &[credit_open], &[]), Verdict::Found(OrderNo::parse("10").unwrap()));
        assert_eq!(judge(&credit_cmd, SENT, &none, &[open("11", LIMIT, 3, SENT)], &[]), Verdict::Found(OrderNo::parse("11").unwrap()));
    }
}
