use std::collections::HashSet;

use contract::SymbolCode;
use domain::Symbol;

pub const TOSS_TOTAL_TOPICS: usize = 100;
pub const TOSS_PERSONAL_ORDER_TOPICS: usize = 1;
pub const TOSS_STOCK_TOPIC_BUDGET: usize = TOSS_TOTAL_TOPICS - TOSS_PERSONAL_ORDER_TOPICS;
pub const TOSS_BOOK_TOPIC_COST: usize = 2;
pub const TOSS_TRADE_TOPIC_COST: usize = 1;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TossSeatAllocation {
    pub trade: Vec<SymbolCode>,
    pub orderbook: Vec<SymbolCode>,
    pub seated: Vec<SymbolCode>,
    pub overflow: Vec<SymbolCode>,
    pub used_topics: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TossSeatDelta {
    pub allocation: TossSeatAllocation,
    pub subscribe_trade: Vec<SymbolCode>,
    pub release_trade: Vec<SymbolCode>,
    pub subscribe_orderbook: Vec<SymbolCode>,
    pub release_orderbook: Vec<SymbolCode>,
    pub subscribe_seated: Vec<SymbolCode>,
    pub release_seated: Vec<SymbolCode>,
}

impl TossSeatDelta {
    pub fn is_quiet(&self) -> bool {
        self.subscribe_trade.is_empty()
            && self.release_trade.is_empty()
            && self.subscribe_orderbook.is_empty()
            && self.release_orderbook.is_empty()
    }
}

pub fn is_kr_stock(symbol: &SymbolCode) -> bool {
    matches!(Symbol::parse(symbol.as_str()), Ok(Symbol::Stock(_)))
}

pub fn allocate_toss_seats(wanted: &[SymbolCode], held: &[SymbolCode], book_symbols: &HashSet<SymbolCode>) -> TossSeatAllocation {
    let mut seen: HashSet<&SymbolCode> = HashSet::new();
    let mut trade = Vec::new();
    let mut orderbook = Vec::new();
    let mut seated = Vec::new();
    let mut overflow = Vec::new();
    let mut used_topics = 0usize;

    for symbol in wanted {
        if !is_kr_stock(symbol) || !seen.insert(symbol) {
            continue;
        }
        let needs_book = book_symbols.contains(symbol);
        let cost = if needs_book { TOSS_BOOK_TOPIC_COST } else { TOSS_TRADE_TOPIC_COST };
        if used_topics + cost <= TOSS_STOCK_TOPIC_BUDGET {
            used_topics += cost;
            trade.push(symbol.clone());
            if needs_book {
                orderbook.push(symbol.clone());
            }
            seated.push(symbol.clone());
        } else {
            overflow.push(symbol.clone());
        }
    }

    for symbol in held {
        if !is_kr_stock(symbol) || !seen.insert(symbol) {
            continue;
        }
        if used_topics + TOSS_TRADE_TOPIC_COST <= TOSS_STOCK_TOPIC_BUDGET {
            used_topics += TOSS_TRADE_TOPIC_COST;
            trade.push(symbol.clone());
            seated.push(symbol.clone());
        }
    }

    TossSeatAllocation { trade, orderbook, seated, overflow, used_topics }
}

fn added_and_removed(previous: &[SymbolCode], next: &[SymbolCode]) -> (Vec<SymbolCode>, Vec<SymbolCode>) {
    let prev_set: HashSet<&SymbolCode> = previous.iter().collect();
    let next_set: HashSet<&SymbolCode> = next.iter().collect();
    let added = next.iter().filter(|symbol| !prev_set.contains(*symbol)).cloned().collect();
    let removed = previous.iter().filter(|symbol| !next_set.contains(*symbol)).cloned().collect();
    (added, removed)
}

#[derive(Debug, Clone, Default)]
pub struct TossSeatPool {
    current: TossSeatAllocation,
}

impl TossSeatPool {
    pub fn new() -> TossSeatPool {
        TossSeatPool::default()
    }

    pub fn current(&self) -> &TossSeatAllocation {
        &self.current
    }

    pub fn update(&mut self, wanted: &[SymbolCode], held: &[SymbolCode], book_symbols: &HashSet<SymbolCode>) -> TossSeatDelta {
        let next = allocate_toss_seats(wanted, held, book_symbols);
        let (subscribe_trade, release_trade) = added_and_removed(&self.current.trade, &next.trade);
        let (subscribe_orderbook, release_orderbook) = added_and_removed(&self.current.orderbook, &next.orderbook);
        let (subscribe_seated, release_seated) = added_and_removed(&self.current.seated, &next.seated);
        self.current = next.clone();
        TossSeatDelta {
            allocation: next,
            subscribe_trade,
            release_trade,
            subscribe_orderbook,
            release_orderbook,
            subscribe_seated,
            release_seated,
        }
    }

    pub fn clear(&mut self) -> TossSeatDelta {
        self.update(&[], &[], &HashSet::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sym(n: usize) -> SymbolCode {
        SymbolCode::parse(&format!("{n:06}")).unwrap()
    }

    fn syms(range: std::ops::Range<usize>) -> Vec<SymbolCode> {
        range.map(sym).collect()
    }

    #[test]
    fn budget_reserves_one_topic_for_personal_order() {
        assert_eq!(TOSS_STOCK_TOPIC_BUDGET + TOSS_PERSONAL_ORDER_TOPICS, TOSS_TOTAL_TOPICS);
        assert_eq!(TOSS_STOCK_TOPIC_BUDGET, 99);
    }

    #[test]
    fn ninety_nine_single_cost_symbols_fit_and_hundredth_overflows() {
        let alloc = allocate_toss_seats(&syms(0..100), &[], &HashSet::new());
        assert_eq!(alloc.used_topics, 99);
        assert_eq!(alloc.trade, syms(0..99));
        assert!(alloc.orderbook.is_empty());
        assert_eq!(alloc.seated, syms(0..99));
        assert_eq!(alloc.overflow, vec![sym(99)]);
    }

    #[test]
    fn orderbook_symbols_consume_two_topics_each() {
        let books: HashSet<SymbolCode> = [sym(0), sym(1)].into_iter().collect();
        let alloc = allocate_toss_seats(&syms(0..98), &[], &books);
        assert_eq!(alloc.used_topics, 99);
        assert_eq!(alloc.orderbook, vec![sym(0), sym(1)]);
        assert_eq!(alloc.trade, syms(0..97));
        assert_eq!(alloc.seated, syms(0..97));
        assert_eq!(alloc.overflow, vec![sym(97)]);
    }

    #[test]
    fn fifty_book_symbols_seat_forty_nine_and_leave_one_slot_for_a_watch_symbol() {
        let books: HashSet<SymbolCode> = syms(0..50).into_iter().collect();
        let mut wanted = syms(0..50);
        wanted.push(sym(500));
        wanted.push(sym(501));
        let alloc = allocate_toss_seats(&wanted, &[], &books);
        assert_eq!(alloc.used_topics, 99);
        assert_eq!(alloc.orderbook.len(), 49);
        assert_eq!(alloc.trade.len(), 50);
        assert!(alloc.trade.contains(&sym(500)));
        assert_eq!(alloc.overflow, vec![sym(49), sym(501)]);
    }

    #[test]
    fn held_symbols_stay_while_spare_budget_exists_and_drop_from_tail_without_overflowing() {
        let alloc = allocate_toss_seats(&syms(0..95), &syms(100..108), &HashSet::new());
        assert_eq!(alloc.used_topics, 99);
        assert_eq!(alloc.seated.len(), 99);
        assert_eq!(&alloc.seated[95..], &syms(100..104)[..]);
        assert!(alloc.overflow.is_empty());

        let tighter = allocate_toss_seats(&syms(0..97), &syms(100..108), &HashSet::new());
        assert_eq!(tighter.used_topics, 99);
        assert_eq!(&tighter.seated[97..], &syms(100..102)[..]);
        assert!(tighter.overflow.is_empty());
    }

    #[test]
    fn indices_and_non_stock_codes_are_ignored_and_duplicates_consume_once() {
        let idx = SymbolCode::parse("IDX:001").unwrap();
        let vi = SymbolCode::parse("VI:ALL").unwrap();
        let alpha = SymbolCode::parse("0101N0").unwrap();
        let wanted = vec![idx.clone(), sym(1), sym(1), vi, alpha.clone()];
        let held = vec![idx, sym(1), sym(2)];
        let books: HashSet<SymbolCode> = [sym(1)].into_iter().collect();
        let alloc = allocate_toss_seats(&wanted, &held, &books);
        assert_eq!(alloc.used_topics, 4);
        assert_eq!(alloc.orderbook, vec![sym(1)]);
        assert_eq!(alloc.trade, vec![sym(1), alpha, sym(2)]);
        assert!(alloc.overflow.is_empty());
    }

    #[test]
    fn pool_diffs_subscriptions_and_releases_cleanly() {
        let mut pool = TossSeatPool::new();
        let books1: HashSet<SymbolCode> = [sym(1)].into_iter().collect();
        let first = pool.update(&[sym(1), sym(2)], &[sym(3)], &books1);
        assert!(!first.is_quiet());
        assert_eq!(first.subscribe_trade, vec![sym(1), sym(2), sym(3)]);
        assert_eq!(first.subscribe_orderbook, vec![sym(1)]);
        assert!(first.release_trade.is_empty());
        assert!(first.release_orderbook.is_empty());

        let same = pool.update(&[sym(1), sym(2)], &[sym(3)], &books1);
        assert!(same.is_quiet());

        let books2: HashSet<SymbolCode> = [sym(2)].into_iter().collect();
        let second = pool.update(&[sym(2), sym(4)], &[], &books2);
        assert_eq!(second.subscribe_trade, vec![sym(4)]);
        assert_eq!(second.release_trade, vec![sym(1), sym(3)]);
        assert_eq!(second.subscribe_orderbook, vec![sym(2)]);
        assert_eq!(second.release_orderbook, vec![sym(1)]);
        assert_eq!(second.subscribe_seated, vec![sym(4)]);
        assert_eq!(second.release_seated, vec![sym(1), sym(3)]);

        let cleared = pool.clear();
        assert_eq!(cleared.release_trade, vec![sym(2), sym(4)]);
        assert_eq!(cleared.release_orderbook, vec![sym(2)]);
        assert_eq!(pool.current().used_topics, 0);
    }
}
