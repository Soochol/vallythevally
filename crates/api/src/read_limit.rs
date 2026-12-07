use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use contract::ticket::AccountId;

pub const OPERATOR_READS_PER_SEC: i64 = 6;
pub const OPERATOR_READ_BURST: i64 = 60;
pub const SHARED_READS_PER_SEC: i64 = 30;
pub const SHARED_READ_BURST: i64 = 150;
pub const PATTERN_SEARCHES_PER_MIN: i64 = 8;
pub const PATTERN_SEARCH_BURST: i64 = 4;
pub const PATTERN_SEARCH_PATH: &str = "/api/patterns/similar";
pub const BACKTEST_RUNS_PER_MINUTE: i64 = 20;
pub const BACKTEST_RUN_BURST: i64 = 8;
pub const BACKTEST_SWEEPS_PER_MINUTE: i64 = 4;
pub const BACKTEST_SWEEP_BURST: i64 = 2;
const BACKTEST_RUN_PATHS: [&str; 4] = ["/api/backtest/run", "/api/backtest/verdict", "/api/backtest/candidates", "/api/backtest/trace"];
pub const OPS_READS_PER_SEC: i64 = 2;
pub const OPS_READ_BURST: i64 = 10;
pub const PRUNE_ABOVE_BUCKETS: usize = 10_000;
const TOKEN: i64 = 60_000;
pub const OPERATOR_SYMBOL_READS: [&str; 10] = ["day-summary", "fundamentals", "order-book", "trades", "trades/older", "program-trades", "program-series", "investor-net-shares", "investor-days", "foreign-holdings"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReadClass {
    Operator,
    Shared,
    PatternSearch,
    Backtest,
    BacktestSweep,
    Ops,
}

impl ReadClass {
    pub fn of(path: &str) -> ReadClass {
        if path == PATTERN_SEARCH_PATH {
            return ReadClass::PatternSearch;
        }
        if BACKTEST_RUN_PATHS.contains(&path) {
            return ReadClass::Backtest;
        }
        if path == "/api/backtest/sweep" {
            return ReadClass::BacktestSweep;
        }
        let operator_symbol_read = path.strip_prefix("/api/symbols/").and_then(|rest| rest.split_once('/')).is_some_and(|(_, tail)| OPERATOR_SYMBOL_READS.contains(&tail));
        let operator_list = ["/api/bars", "/api/quotes", "/api/kiwoom-themes"].iter().any(|prefix| path == *prefix || path.strip_prefix(prefix).is_some_and(|rest| rest.starts_with('/')));
        if operator_symbol_read || operator_list { ReadClass::Operator } else { ReadClass::Shared }
    }

    const fn budget(self) -> (i64, i64) {
        match self {
            ReadClass::Operator => (OPERATOR_READS_PER_SEC * 60, OPERATOR_READ_BURST),
            ReadClass::Shared => (SHARED_READS_PER_SEC * 60, SHARED_READ_BURST),
            ReadClass::PatternSearch => (PATTERN_SEARCHES_PER_MIN, PATTERN_SEARCH_BURST),
            ReadClass::Backtest => (BACKTEST_RUNS_PER_MINUTE, BACKTEST_RUN_BURST),
            ReadClass::BacktestSweep => (BACKTEST_SWEEPS_PER_MINUTE, BACKTEST_SWEEP_BURST),
            ReadClass::Ops => (OPS_READS_PER_SEC * 60, OPS_READ_BURST),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    ticks: i64,
    at_ms: i64,
}

impl Bucket {
    fn refilled(self, class: ReadClass, now_ms: i64) -> Bucket {
        let (per_min, burst) = class.budget();
        let elapsed = (now_ms - self.at_ms).max(0);
        Bucket { ticks: (self.ticks + elapsed.saturating_mul(per_min)).min(burst * TOKEN), at_ms: now_ms.max(self.at_ms) }
    }
}

#[derive(Debug, Default)]
pub struct ReadLimits {
    buckets: Mutex<HashMap<(AccountId, ReadClass), Bucket>>,
    rejected: [AtomicU64; ReadClass::Ops as usize + 1],
}

impl ReadLimits {
    pub fn admit(&self, account: AccountId, class: ReadClass, now_ms: i64) -> Result<(), i64> {
        let (per_min, burst) = class.budget();
        let mut buckets = self.buckets.lock().expect("읽기 한도 잠금");
        if buckets.len() > PRUNE_ABOVE_BUCKETS {
            buckets.retain(|(_, class), bucket| bucket.refilled(*class, now_ms).ticks < class.budget().1 * TOKEN);
        }
        let bucket = buckets.get(&(account, class)).map_or(Bucket { ticks: burst * TOKEN, at_ms: now_ms }, |bucket| bucket.refilled(class, now_ms));
        if bucket.ticks >= TOKEN {
            buckets.insert((account, class), Bucket { ticks: bucket.ticks - TOKEN, ..bucket });
            return Ok(());
        }
        buckets.insert((account, class), bucket);
        self.rejected[class as usize].fetch_add(1, Ordering::Relaxed);
        let wait_ms = (TOKEN - bucket.ticks + per_min - 1) / per_min;
        Err(now_ms + wait_ms)
    }

    pub fn rejected(&self, class: ReadClass) -> u64 {
        self.rejected[class as usize].load(Ordering::Relaxed)
    }

    pub fn tracked(&self) -> usize {
        self.buckets.lock().expect("읽기 한도 잠금").len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(byte: u8) -> AccountId {
        AccountId::from_bytes([byte; 16])
    }

    #[test]
    fn operator_paths_are_the_routes_that_can_reach_the_operator_key() {
        for path in ["/api/bars", "/api/bars/jump", "/api/quotes", "/api/kiwoom-themes", "/api/kiwoom-themes/101", "/api/symbols/005930/trades", "/api/symbols/005930/order-book", "/api/symbols/005930/day-summary", "/api/symbols/005930/fundamentals", "/api/symbols/005930/trades/older", "/api/symbols/005930/program-trades", "/api/symbols/005930/program-series", "/api/symbols/005930/investor-net-shares", "/api/symbols/005930/investor-days", "/api/symbols/005930/foreign-holdings"] {
            assert_eq!(ReadClass::of(path), ReadClass::Operator, "{path}");
        }
        for path in ["/api/symbols", "/api/symbols/005930", "/api/symbols/005930/quote-depth", "/api/barsx", "/api/market-overview/index", "/api/heatmap/board", "/api/symbols/005930/trades/x"] {
            assert_eq!(ReadClass::of(path), ReadClass::Shared, "{path}");
        }
    }

    #[test]
    fn only_the_similar_pattern_search_is_a_pattern_search() {
        assert_eq!(ReadClass::of("/api/patterns/similar"), ReadClass::PatternSearch);
        assert_eq!(ReadClass::of("/api/patterns/similar/x"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/run"), ReadClass::Shared);
    }

    #[test]
    fn pattern_searches_are_a_small_burst_then_a_slow_refill_per_account() {
        let limits = ReadLimits::default();
        let a = account(1);
        for _ in 0..PATTERN_SEARCH_BURST {
            assert!(limits.admit(a, ReadClass::PatternSearch, 0).is_ok());
        }
        let wait_ms = 60_000 / PATTERN_SEARCHES_PER_MIN;
        assert_eq!(limits.admit(a, ReadClass::PatternSearch, 0), Err(wait_ms));
        assert_eq!(limits.admit(a, ReadClass::PatternSearch, wait_ms - 1), Err(wait_ms));
        assert!(limits.admit(a, ReadClass::PatternSearch, wait_ms).is_ok());
        assert!(limits.admit(a, ReadClass::PatternSearch, wait_ms).is_err());
        assert!(limits.admit(account(2), ReadClass::PatternSearch, 0).is_ok());
        assert!(limits.admit(a, ReadClass::Shared, 0).is_ok(), "다른 읽기 묶음은 영향받지 않는다");
        let minute_of_searches = (0..PATTERN_SEARCHES_PER_MIN + 10).filter(|step| limits.admit(account(3), ReadClass::PatternSearch, step * 100).is_ok()).count() as i64;
        assert!(minute_of_searches <= PATTERN_SEARCH_BURST + 1);
    }

    #[test]
    fn a_bucket_refills_at_its_rate_up_to_its_burst_and_reports_the_next_slot() {
        let limits = ReadLimits::default();
        let a = account(1);
        for _ in 0..OPERATOR_READ_BURST {
            assert!(limits.admit(a, ReadClass::Operator, 0).is_ok());
        }
        assert_eq!(limits.admit(a, ReadClass::Operator, 0), Err(1000 / OPERATOR_READS_PER_SEC + 1));
        assert!(limits.admit(a, ReadClass::Operator, 1000 / OPERATOR_READS_PER_SEC + 1).is_ok());
        assert!(limits.admit(a, ReadClass::Shared, 0).is_ok());
        assert!(limits.admit(account(2), ReadClass::Operator, 0).is_ok());
        let later = 3_600_000;
        for _ in 0..OPERATOR_READ_BURST {
            assert!(limits.admit(a, ReadClass::Operator, later).is_ok());
        }
        assert!(limits.admit(a, ReadClass::Operator, later).is_err());
        assert!(limits.admit(a, ReadClass::Operator, later - 10_000).is_err(), "시계가 뒤로 가도 채우지 않는다");
    }

    #[test]
    fn backtest_paths_have_their_own_slow_buckets_and_the_rest_of_the_backtest_tree_stays_shared() {
        for path in ["/api/backtest/run", "/api/backtest/verdict", "/api/backtest/candidates", "/api/backtest/trace"] {
            assert_eq!(ReadClass::of(path), ReadClass::Backtest, "{path}");
        }
        assert_eq!(ReadClass::of("/api/backtest/sweep"), ReadClass::BacktestSweep);
        for path in ["/api/backtest/vi", "/api/backtest/from-screen", "/api/backtest/runx"] {
            assert_eq!(ReadClass::of(path), ReadClass::Shared, "{path}");
        }
    }

    #[test]
    fn a_sweep_bucket_allows_its_burst_then_refills_one_slot_per_fraction_of_a_minute() {
        let limits = ReadLimits::default();
        let a = account(1);
        for _ in 0..BACKTEST_SWEEP_BURST {
            assert!(limits.admit(a, ReadClass::BacktestSweep, 0).is_ok());
        }
        let wait = 60_000 / BACKTEST_SWEEPS_PER_MINUTE;
        assert_eq!(limits.admit(a, ReadClass::BacktestSweep, 0), Err(wait));
        assert_eq!(limits.admit(a, ReadClass::BacktestSweep, wait - 1), Err(wait));
        assert!(limits.admit(a, ReadClass::BacktestSweep, wait).is_ok());
        for _ in 0..BACKTEST_RUN_BURST {
            assert!(limits.admit(a, ReadClass::Backtest, 0).is_ok());
        }
        assert!(limits.admit(a, ReadClass::Backtest, 0).is_err());
        assert!(limits.admit(a, ReadClass::Shared, 0).is_ok(), "백테스트 한도는 공유 읽기를 막지 않는다");
    }

    #[test]
    fn idle_full_buckets_are_dropped_once_the_table_grows_past_its_bound() {
        let limits = ReadLimits::default();
        for index in 0..=PRUNE_ABOVE_BUCKETS {
            let mut bytes = [0u8; 16];
            bytes[..8].copy_from_slice(&(index as u64).to_le_bytes());
            limits.admit(AccountId::from_bytes(bytes), ReadClass::Shared, 0).unwrap();
        }
        assert_eq!(limits.tracked(), PRUNE_ABOVE_BUCKETS + 1);
        limits.admit(account(9), ReadClass::Shared, 60_000).unwrap();
        assert_eq!(limits.tracked(), 1);
    }
}
