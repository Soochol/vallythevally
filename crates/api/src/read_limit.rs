use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use contract::ticket::AccountId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReadSubject {
    Account(AccountId),
    Anonymous(IpAddr),
    Visitor(IpAddr),
}

pub const OPERATOR_READS_PER_SEC: i64 = 20;
pub const OPERATOR_READ_BURST: i64 = 120;
pub const ACCOUNT_RETRY_SPREAD_SECS: u64 = 2;
pub const REJECTION_WARN_EVERY_MS: i64 = 60_000;
pub const SHARED_READS_PER_SEC: i64 = 30;
pub const SHARED_READ_BURST: i64 = 150;
pub const VISITOR_OPERATOR_READS_PER_SEC: i64 = 10;
pub const VISITOR_OPERATOR_READ_BURST: i64 = 150;
pub const VISITOR_SHARED_READS_PER_SEC: i64 = 15;
pub const VISITOR_SHARED_READ_BURST: i64 = 150;
pub const PATTERN_SEARCHES_PER_MIN: i64 = 8;
pub const PATTERN_SEARCH_BURST: i64 = 4;
pub const PATTERN_SEARCH_PATH: &str = "/api/patterns/similar";
pub const BACKTEST_RUNS_PER_MINUTE: i64 = 30;
pub const BACKTEST_RUN_BURST: i64 = 12;
pub const BACKTEST_SWEEPS_PER_MINUTE: i64 = 4;
pub const BACKTEST_SWEEP_BURST: i64 = 2;
const BACKTEST_RUN_PATHS: [&str; 5] = ["/api/backtest/run", "/api/backtest/verdict", "/api/backtest/candidates", "/api/backtest/timing", "/api/backtest/trace"];
pub const SCREENER_HISTORY_PATH: &str = "/api/screener/history";
pub const OPS_READS_PER_SEC: i64 = 2;
pub const OPS_READ_BURST: i64 = 10;
pub const PRUNE_ABOVE_BUCKETS: usize = 10_000;
const TOKEN: i64 = 60_000;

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
        if BACKTEST_RUN_PATHS.contains(&path) || path == SCREENER_HISTORY_PATH {
            return ReadClass::Backtest;
        }
        if path == "/api/backtest/sweep" {
            return ReadClass::BacktestSweep;
        }
        if shared_reads::reaches_operator_key(path) { ReadClass::Operator } else { ReadClass::Shared }
    }

    pub const fn is_fetched_by_open_windows(self) -> bool {
        matches!(self, ReadClass::Operator | ReadClass::Shared)
    }

    pub const fn label(self) -> &'static str {
        match self {
            ReadClass::Operator => "source",
            ReadClass::Shared => "shared",
            ReadClass::PatternSearch => "pattern_search",
            ReadClass::Backtest => "backtest",
            ReadClass::BacktestSweep => "backtest_sweep",
            ReadClass::Ops => "ops",
        }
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
    fn refilled(self, (per_min, burst): (i64, i64), now_ms: i64) -> Bucket {
        let elapsed = (now_ms - self.at_ms).max(0);
        Bucket { ticks: self.ticks.saturating_add(elapsed.saturating_mul(per_min)).min(burst * TOKEN), at_ms: now_ms.max(self.at_ms) }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceBudget {
    pub per_second: u32,
    pub burst: u32,
}

impl Default for SourceBudget {
    fn default() -> SourceBudget {
        SourceBudget { per_second: OPERATOR_READS_PER_SEC as u32, burst: OPERATOR_READ_BURST as u32 }
    }
}

#[derive(Debug, Default)]
pub struct ReadLimits {
    buckets: Mutex<HashMap<(ReadSubject, ReadClass), Bucket>>,
    rejected: [AtomicU64; ReadClass::Ops as usize + 1],
    source: SourceBudget,
    retry_turn: AtomicU64,
    warned_at_ms: Mutex<HashMap<(ReadSubject, ReadClass), i64>>,
}

impl ReadLimits {
    pub fn with_source_budget(source: SourceBudget) -> ReadLimits {
        ReadLimits { source, ..ReadLimits::default() }
    }

    fn budget(&self, subject: ReadSubject, class: ReadClass) -> (i64, i64) {
        match (subject, class) {
            (ReadSubject::Visitor(_), ReadClass::Operator) => (VISITOR_OPERATOR_READS_PER_SEC * 60, VISITOR_OPERATOR_READ_BURST),
            (ReadSubject::Visitor(_), ReadClass::Shared) => (VISITOR_SHARED_READS_PER_SEC * 60, VISITOR_SHARED_READ_BURST),
            (_, ReadClass::Operator) => (i64::from(self.source.per_second) * 60, i64::from(self.source.burst)),
            _ => class.budget(),
        }
    }

    pub fn refund(&self, subject: ReadSubject, class: ReadClass) {
        let (_, burst) = self.budget(subject, class);
        if let Some(bucket) = self.buckets.lock().expect("읽기 한도 잠금").get_mut(&(subject, class)) {
            bucket.ticks = bucket.ticks.saturating_add(TOKEN).min(burst * TOKEN);
        }
    }

    pub fn next_retry_spread_ms(&self) -> i64 {
        (self.retry_turn.fetch_add(1, Ordering::Relaxed) % (ACCOUNT_RETRY_SPREAD_SECS + 1)) as i64 * 1000
    }

    pub fn claim_rejection_warning(&self, subject: ReadSubject, class: ReadClass, now_ms: i64) -> bool {
        let mut warned = self.warned_at_ms.lock().expect("읽기 한도 경고 잠금");
        if warned.len() > PRUNE_ABOVE_BUCKETS {
            warned.retain(|_, at_ms| now_ms - *at_ms < REJECTION_WARN_EVERY_MS);
        }
        if warned.get(&(subject, class)).is_some_and(|at_ms| now_ms - *at_ms < REJECTION_WARN_EVERY_MS) {
            return false;
        }
        warned.insert((subject, class), now_ms);
        true
    }

    pub fn admit(&self, subject: ReadSubject, class: ReadClass, now_ms: i64) -> Result<(), i64> {
        let (per_min, burst) = self.budget(subject, class);
        let mut buckets = self.buckets.lock().expect("읽기 한도 잠금");
        if buckets.len() > PRUNE_ABOVE_BUCKETS {
            buckets.retain(|(subject, class), bucket| bucket.refilled(self.budget(*subject, *class), now_ms).ticks < self.budget(*subject, *class).1 * TOKEN);
        }
        let bucket = buckets.get(&(subject, class)).map_or(Bucket { ticks: burst * TOKEN, at_ms: now_ms }, |bucket| bucket.refilled((per_min, burst), now_ms));
        if bucket.ticks >= TOKEN {
            buckets.insert((subject, class), Bucket { ticks: bucket.ticks - TOKEN, ..bucket });
            return Ok(());
        }
        buckets.insert((subject, class), bucket);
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

    fn account(byte: u8) -> ReadSubject {
        ReadSubject::Account(AccountId::from_bytes([byte; 16]))
    }

    fn anonymous(last_octet: u8) -> ReadSubject {
        ReadSubject::Anonymous(IpAddr::V4(std::net::Ipv4Addr::new(198, 51, 100, last_octet)))
    }

    #[test]
    fn a_visitor_has_its_own_smaller_refill_for_source_and_shared_reads_per_address() {
        let limits = ReadLimits::default();
        let here = ReadSubject::Visitor(IpAddr::V4(std::net::Ipv4Addr::new(198, 51, 100, 1)));
        let there = ReadSubject::Visitor(IpAddr::V4(std::net::Ipv4Addr::new(198, 51, 100, 2)));
        for (class, burst, per_second) in [(ReadClass::Operator, VISITOR_OPERATOR_READ_BURST, 10), (ReadClass::Shared, VISITOR_SHARED_READ_BURST, 15)] {
            for _ in 0..burst {
                assert!(limits.admit(here, class, 0).is_ok());
            }
            assert!(limits.admit(here, class, 0).is_err(), "{class:?}");
            assert!(limits.admit(there, class, 0).is_ok(), "{class:?} 다른 주소의 몫은 그대로다");
            assert_eq!((0..100).filter(|_| limits.admit(here, class, 1_000).is_ok()).count(), per_second, "{class:?}");
        }
    }

    #[test]
    fn a_server_closed_to_visitors_keeps_the_anonymous_limits_of_an_account() {
        let limits = ReadLimits::default();
        let stranger = anonymous(1);
        for (class, burst) in [(ReadClass::Operator, OPERATOR_READ_BURST), (ReadClass::Shared, SHARED_READ_BURST)] {
            for _ in 0..burst {
                assert!(limits.admit(stranger, class, 0).is_ok());
            }
            assert!(limits.admit(stranger, class, 0).is_err(), "{class:?}");
        }
    }

    #[test]
    fn operator_paths_are_the_routes_that_can_reach_the_operator_key() {
        for path in ["/api/bars", "/api/bars/jump", "/api/quotes", "/api/kiwoom-themes", "/api/kiwoom-themes/101", "/api/news", "/api/news/article", "/api/symbols/005930/trades", "/api/symbols/005930/order-book", "/api/symbols/005930/day-summary", "/api/symbols/005930/krx-close", "/api/symbols/005930/fundamentals", "/api/symbols/005930/trades/older", "/api/symbols/005930/program-trades", "/api/symbols/005930/program-series", "/api/symbols/005930/investor-net-shares", "/api/symbols/005930/investor-days", "/api/symbols/005930/foreign-holdings"] {
            assert_eq!(ReadClass::of(path), ReadClass::Operator, "{path}");
        }
        for path in ["/api/symbols", "/api/symbols/005930", "/api/symbols/005930/quote-depth", "/api/symbols/005930/after-hours", "/api/barsx", "/api/newsx", "/api/market-overview/index", "/api/heatmap/board", "/api/symbols/005930/trades/x"] {
            assert_eq!(ReadClass::of(path), ReadClass::Shared, "{path}");
        }
    }

    #[test]
    fn only_the_similar_pattern_search_is_a_pattern_search() {
        assert_eq!(ReadClass::of("/api/patterns/similar"), ReadClass::PatternSearch);
        assert_eq!(ReadClass::of("/api/patterns/similar/x"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/run"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/condition-code"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/funnel"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/lines"), ReadClass::Shared);
        assert_eq!(ReadClass::of("/api/screener/history"), ReadClass::Backtest);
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
        let wait_ms = (1000 + OPERATOR_READS_PER_SEC - 1) / OPERATOR_READS_PER_SEC;
        assert_eq!(limits.admit(a, ReadClass::Operator, 0), Err(wait_ms));
        assert!(limits.admit(a, ReadClass::Operator, wait_ms).is_ok());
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
        for path in ["/api/backtest/run", "/api/backtest/verdict", "/api/backtest/candidates", "/api/backtest/timing", "/api/backtest/trace", "/api/screener/history"] {
            assert_eq!(ReadClass::of(path), ReadClass::Backtest, "{path}");
        }
        assert_eq!(ReadClass::of("/api/backtest/sweep"), ReadClass::BacktestSweep);
        for path in ["/api/backtest/vi", "/api/backtest/from-screen", "/api/backtest/runx", "/api/screener/history/x"] {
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
    fn a_configured_source_budget_replaces_only_the_source_bucket() {
        let limits = ReadLimits::with_source_budget(SourceBudget { per_second: 1, burst: 2 });
        let a = account(1);
        assert!(limits.admit(a, ReadClass::Operator, 0).is_ok());
        assert!(limits.admit(a, ReadClass::Operator, 0).is_ok());
        assert_eq!(limits.admit(a, ReadClass::Operator, 0), Err(1000));
        for _ in 0..SHARED_READ_BURST {
            assert!(limits.admit(a, ReadClass::Shared, 0).is_ok());
        }
        assert!(limits.admit(a, ReadClass::Shared, 0).is_err());
    }

    #[test]
    fn a_refunded_read_returns_its_token_but_never_more_than_the_burst() {
        let limits = ReadLimits::with_source_budget(SourceBudget { per_second: 1, burst: 1 });
        let a = account(1);
        limits.refund(a, ReadClass::Operator);
        assert!(limits.admit(a, ReadClass::Operator, 0).is_ok());
        limits.refund(a, ReadClass::Operator);
        limits.refund(a, ReadClass::Operator);
        assert!(limits.admit(a, ReadClass::Operator, 0).is_ok());
        assert!(limits.admit(a, ReadClass::Operator, 0).is_err());
    }

    #[test]
    fn a_rejection_is_warned_once_a_minute_for_each_account_and_class() {
        let limits = ReadLimits::default();
        let a = account(1);
        assert!(limits.claim_rejection_warning(a, ReadClass::Operator, 0));
        assert!(!limits.claim_rejection_warning(a, ReadClass::Operator, REJECTION_WARN_EVERY_MS - 1));
        assert!(limits.claim_rejection_warning(a, ReadClass::Shared, 1));
        assert!(limits.claim_rejection_warning(account(2), ReadClass::Operator, 1));
        assert!(limits.claim_rejection_warning(a, ReadClass::Operator, REJECTION_WARN_EVERY_MS));
    }

    #[test]
    fn retries_are_spread_over_a_few_seconds_in_turn() {
        let limits = ReadLimits::default();
        let spreads: Vec<i64> = (0..6).map(|_| limits.next_retry_spread_ms()).collect();
        assert_eq!(spreads, [0, 1000, 2000, 0, 1000, 2000]);
    }

    #[test]
    fn idle_full_buckets_are_dropped_once_the_table_grows_past_its_bound() {
        let limits = ReadLimits::default();
        for index in 0..=PRUNE_ABOVE_BUCKETS {
            let mut bytes = [0u8; 16];
            bytes[..8].copy_from_slice(&(index as u64).to_le_bytes());
            limits.admit(ReadSubject::Account(AccountId::from_bytes(bytes)), ReadClass::Shared, 0).unwrap();
        }
        assert_eq!(limits.tracked(), PRUNE_ABOVE_BUCKETS + 1);
        limits.admit(account(9), ReadClass::Shared, 60_000).unwrap();
        assert_eq!(limits.tracked(), 1);
    }

    #[test]
    fn anonymous_subjects_enforce_independent_per_ip_buckets() {
        let limits = ReadLimits::with_source_budget(SourceBudget { per_second: 1, burst: 2 });
        let first_ip = anonymous(1);
        let second_ip = anonymous(2);
        assert!(limits.admit(first_ip, ReadClass::Operator, 0).is_ok());
        assert!(limits.admit(first_ip, ReadClass::Operator, 0).is_ok());
        assert_eq!(limits.admit(first_ip, ReadClass::Operator, 0), Err(1000));
        assert!(limits.admit(second_ip, ReadClass::Operator, 0).is_ok());
        assert!(limits.admit(account(1), ReadClass::Operator, 0).is_ok());
        assert!(limits.admit(first_ip, ReadClass::Shared, 0).is_ok());
        limits.refund(first_ip, ReadClass::Operator);
        assert!(limits.admit(first_ip, ReadClass::Operator, 0).is_ok());
        assert!(limits.claim_rejection_warning(first_ip, ReadClass::Operator, 0));
        assert!(!limits.claim_rejection_warning(first_ip, ReadClass::Operator, REJECTION_WARN_EVERY_MS - 1));
        assert!(limits.claim_rejection_warning(second_ip, ReadClass::Operator, 1));
    }
}
