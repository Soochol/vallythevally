use std::collections::HashMap;
use std::hash::Hash;
use std::sync::Mutex;

pub(crate) const PRUNE_ABOVE_BUCKETS: usize = 10_000;
const MAX_RATES: usize = 2;

#[derive(Debug, Clone, Copy)]
pub(crate) struct Rate {
    per_window: i64,
    window_ms: i64,
    burst: i64,
}

impl Rate {
    pub(crate) const fn per_second(count: i64, burst: i64) -> Rate {
        Rate { per_window: count, window_ms: 1_000, burst }
    }

    pub(crate) const fn per_minute(count: i64) -> Rate {
        Rate { per_window: count, window_ms: 60_000, burst: count }
    }

    pub(crate) const fn per_hour(count: i64) -> Rate {
        Rate { per_window: count, window_ms: 3_600_000, burst: count }
    }

    const fn full(self) -> i64 {
        self.burst * self.window_ms
    }
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    ticks: [i64; MAX_RATES],
    at_ms: i64,
}

impl Bucket {
    fn full(rates: &[Rate], now_ms: i64) -> Bucket {
        let mut ticks = [0; MAX_RATES];
        for (tick, rate) in ticks.iter_mut().zip(rates) {
            *tick = rate.full();
        }
        Bucket { ticks, at_ms: now_ms }
    }

    fn refilled(self, rates: &[Rate], now_ms: i64) -> Bucket {
        let elapsed = (now_ms - self.at_ms).max(0);
        let mut ticks = self.ticks;
        for (tick, rate) in ticks.iter_mut().zip(rates) {
            *tick = tick.saturating_add(elapsed.saturating_mul(rate.per_window)).min(rate.full());
        }
        Bucket { ticks, at_ms: now_ms.max(self.at_ms) }
    }

    fn wait_ms(&self, rates: &[Rate]) -> i64 {
        self.ticks.iter().zip(rates).map(|(tick, rate)| ((rate.window_ms - tick).max(0) + rate.per_window - 1) / rate.per_window).max().unwrap_or(0)
    }

    fn is_full(&self, rates: &[Rate]) -> bool {
        self.ticks.iter().zip(rates).all(|(tick, rate)| *tick >= rate.full())
    }
}

#[derive(Debug)]
struct Table<K> {
    buckets: HashMap<K, Bucket>,
    prune_above: usize,
}

#[derive(Debug)]
pub(crate) struct Limiter<K> {
    rates: &'static [Rate],
    table: Mutex<Table<K>>,
}

impl<K: Eq + Hash> Limiter<K> {
    pub(crate) fn new(rates: &'static [Rate]) -> Limiter<K> {
        assert!(rates.len() <= MAX_RATES, "한 한도에는 속도를 둘까지 건다");
        Limiter { rates, table: Mutex::new(Table { buckets: HashMap::new(), prune_above: PRUNE_ABOVE_BUCKETS }) }
    }

    pub(crate) fn admit(&self, key: K, now_ms: i64) -> Result<(), i64> {
        let mut table = self.table.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if table.buckets.len() > table.prune_above {
            table.buckets.retain(|_, bucket| !bucket.refilled(self.rates, now_ms).is_full(self.rates));
            table.prune_above = PRUNE_ABOVE_BUCKETS.max(table.buckets.len() * 2);
        }
        let mut bucket = table.buckets.get(&key).map_or_else(|| Bucket::full(self.rates, now_ms), |bucket| bucket.refilled(self.rates, now_ms));
        let wait_ms = bucket.wait_ms(self.rates);
        if wait_ms == 0 {
            for (tick, rate) in bucket.ticks.iter_mut().zip(self.rates) {
                *tick -= rate.window_ms;
            }
        }
        table.buckets.insert(key, bucket);
        if wait_ms == 0 { Ok(()) } else { Err(wait_ms) }
    }

    #[cfg(test)]
    pub(crate) fn tracked(&self) -> usize {
        self.table.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).buckets.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    static PER_SECOND: [Rate; 1] = [Rate::per_second(10, 50)];
    static MINUTE_AND_HOUR: [Rate; 2] = [Rate::per_minute(10), Rate::per_hour(60)];

    #[test]
    fn a_burst_is_spent_then_refills_at_the_rate_per_key() {
        let limiter = Limiter::new(&PER_SECOND);
        for _ in 0..50 {
            assert_eq!(limiter.admit(1, 0), Ok(()));
        }
        assert_eq!(limiter.admit(1, 0), Err(100));
        assert_eq!(limiter.admit(2, 0), Ok(()));
        assert_eq!(limiter.admit(1, 99), Err(1));
        assert_eq!(limiter.admit(1, 100), Ok(()));
        assert_eq!(limiter.admit(1, 50), Err(100), "시계가 뒤로 가도 채우지 않는다");
    }

    #[test]
    fn the_hour_rate_holds_after_the_minute_rate_has_refilled() {
        let limiter = Limiter::new(&MINUTE_AND_HOUR);
        let admitted = (0..20).flat_map(|minute| (0..10).map(move |_| minute * 60_000)).filter(|now| limiter.admit(1, *now).is_ok()).count();
        assert_eq!(admitted, 60 + 19);
        assert!(limiter.admit(1, 19 * 60_000).is_err_and(|wait| wait <= 60_000));
    }

    #[test]
    fn a_refused_call_spends_nothing() {
        let limiter = Limiter::new(&MINUTE_AND_HOUR);
        for _ in 0..10 {
            limiter.admit(1, 0).unwrap();
        }
        for _ in 0..100 {
            assert_eq!(limiter.admit(1, 0), Err(6_000));
        }
        assert_eq!(limiter.admit(1, 6_000), Ok(()));
    }

    #[test]
    fn full_buckets_are_dropped_once_the_table_grows_past_its_bound() {
        let limiter = Limiter::new(&PER_SECOND);
        for key in 0..=PRUNE_ABOVE_BUCKETS {
            limiter.admit(key, 0).unwrap();
        }
        assert_eq!(limiter.tracked(), PRUNE_ABOVE_BUCKETS + 1);
        limiter.admit(usize::MAX, 60_000).unwrap();
        assert_eq!(limiter.tracked(), 1);
    }
}
