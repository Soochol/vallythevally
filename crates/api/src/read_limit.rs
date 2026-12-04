use std::collections::HashMap;
use std::sync::Mutex;

use contract::ticket::AccountId;

pub const OPERATOR_READS_PER_SEC: i64 = 6;
pub const OPERATOR_READ_BURST: i64 = 60;
pub const SHARED_READS_PER_SEC: i64 = 30;
pub const SHARED_READ_BURST: i64 = 150;
pub const PRUNE_ABOVE_BUCKETS: usize = 10_000;
const MILLI: i64 = 1000;
pub const OPERATOR_SYMBOL_READS: [&str; 10] = ["day-summary", "fundamentals", "order-book", "trades", "trades/older", "program-trades", "program-series", "investor-net-shares", "investor-days", "foreign-holdings"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReadClass {
    Operator,
    Shared,
}

impl ReadClass {
    pub fn of(path: &str) -> ReadClass {
        let operator_symbol_read = path.strip_prefix("/api/symbols/").and_then(|rest| rest.split_once('/')).is_some_and(|(_, tail)| OPERATOR_SYMBOL_READS.contains(&tail));
        let operator_list = ["/api/bars", "/api/quotes", "/api/kiwoom-themes"].iter().any(|prefix| path == *prefix || path.strip_prefix(prefix).is_some_and(|rest| rest.starts_with('/')));
        if operator_symbol_read || operator_list { ReadClass::Operator } else { ReadClass::Shared }
    }

    const fn budget(self) -> (i64, i64) {
        match self {
            ReadClass::Operator => (OPERATOR_READS_PER_SEC, OPERATOR_READ_BURST),
            ReadClass::Shared => (SHARED_READS_PER_SEC, SHARED_READ_BURST),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    milli_tokens: i64,
    at_ms: i64,
}

impl Bucket {
    fn refilled(self, class: ReadClass, now_ms: i64) -> Bucket {
        let (per_sec, burst) = class.budget();
        let elapsed = (now_ms - self.at_ms).max(0);
        Bucket { milli_tokens: (self.milli_tokens + elapsed.saturating_mul(per_sec)).min(burst * MILLI), at_ms: now_ms.max(self.at_ms) }
    }
}

#[derive(Debug, Default)]
pub struct ReadLimits {
    buckets: Mutex<HashMap<(AccountId, ReadClass), Bucket>>,
}

impl ReadLimits {
    pub fn admit(&self, account: AccountId, class: ReadClass, now_ms: i64) -> Result<(), i64> {
        let (per_sec, burst) = class.budget();
        let mut buckets = self.buckets.lock().expect("읽기 한도 잠금");
        if buckets.len() > PRUNE_ABOVE_BUCKETS {
            buckets.retain(|(_, class), bucket| bucket.refilled(*class, now_ms).milli_tokens < class.budget().1 * MILLI);
        }
        let bucket = buckets.get(&(account, class)).map_or(Bucket { milli_tokens: burst * MILLI, at_ms: now_ms }, |bucket| bucket.refilled(class, now_ms));
        if bucket.milli_tokens >= MILLI {
            buckets.insert((account, class), Bucket { milli_tokens: bucket.milli_tokens - MILLI, ..bucket });
            return Ok(());
        }
        buckets.insert((account, class), bucket);
        let wait_ms = (MILLI - bucket.milli_tokens + per_sec - 1) / per_sec;
        Err(now_ms + wait_ms)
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
