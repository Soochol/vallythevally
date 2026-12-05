use domain::{KstDate, KstTime};

pub const AUTO_REFETCH_MAX_SYMBOLS: usize = 20;
pub const AUTO_REFETCH_COOLDOWN_SECS: i64 = 60;
pub const AUTO_REFETCH_BACKOFF_SECS: [i64; 3] = [60, 180, 600];
pub const AUTO_REFETCH_MAX_DAILY_RETRIES: u32 = 3;
pub const AUTO_REFETCH_CANCEL_HOLD_SECS: i64 = 120;

#[derive(Debug, Default)]
pub struct AutoRefetchPolicy {
    last_attempt_at: Option<KstTime>,
    consecutive_failures: u32,
    failure_day: Option<KstDate>,
    cancelled_until: Option<KstTime>,
}

impl AutoRefetchPolicy {
    pub fn roll_day(&mut self, now: KstTime) {
        if self.failure_day.is_some_and(|day| day != now.kst_date()) {
            self.consecutive_failures = 0;
            self.failure_day = None;
        }
    }

    pub fn record_manual_start(&mut self) {
        self.cancelled_until = None;
        self.consecutive_failures = 0;
        self.failure_day = None;
        self.last_attempt_at = None;
    }

    pub fn record_attempt(&mut self, now: KstTime) {
        self.last_attempt_at = Some(now);
    }

    pub fn record_success(&mut self) {
        self.consecutive_failures = 0;
        self.failure_day = None;
        self.cancelled_until = None;
    }

    pub fn record_failure(&mut self, now: KstTime) {
        if self.failure_day != Some(now.kst_date()) {
            self.consecutive_failures = 0;
            self.failure_day = Some(now.kst_date());
        }
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.last_attempt_at = Some(now);
    }

    pub fn record_cancel(&mut self, now: KstTime) {
        self.cancelled_until = Some(KstTime::from_unix(now.unix() + AUTO_REFETCH_CANCEL_HOLD_SECS));
    }

    pub fn daily_cap_reached(&self) -> bool {
        self.consecutive_failures >= AUTO_REFETCH_MAX_DAILY_RETRIES
    }

    pub fn cancel_hold_until(&self, now: KstTime) -> Option<KstTime> {
        self.cancelled_until.filter(|until| *until > now)
    }

    pub fn cooldown_until(&self, now: KstTime) -> Option<KstTime> {
        let wait_secs = match self.consecutive_failures {
            0 => AUTO_REFETCH_COOLDOWN_SECS,
            1 => AUTO_REFETCH_BACKOFF_SECS[0],
            2 => AUTO_REFETCH_BACKOFF_SECS[1],
            _ => AUTO_REFETCH_BACKOFF_SECS[2],
        };
        let until = KstTime::from_unix(self.last_attempt_at?.unix() + wait_secs);
        (until > now).then_some(until)
    }
}

#[cfg(test)]
mod tests {
    use domain::{KstDate, KstTime, TimeOfDay};

    use super::*;

    fn at(day: u8, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(2026, 11, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
    }

    #[test]
    fn the_third_failure_of_a_day_blocks_and_the_daily_cap_is_exactly_three() {
        let mut policy = AutoRefetchPolicy::default();
        for attempt in 1..AUTO_REFETCH_MAX_DAILY_RETRIES {
            policy.record_failure(at(6, 10, attempt, 0));
            assert!(!policy.daily_cap_reached());
        }
        policy.record_failure(at(6, 10, 3, 0));
        assert!(policy.daily_cap_reached());
    }

    #[test]
    fn a_new_day_clears_the_failure_count() {
        let mut policy = AutoRefetchPolicy::default();
        for attempt in 0..AUTO_REFETCH_MAX_DAILY_RETRIES {
            policy.record_failure(at(6, 10, attempt, 0));
        }
        policy.roll_day(at(6, 15, 0, 0));
        assert!(policy.daily_cap_reached());
        policy.roll_day(at(7, 9, 0, 0));
        assert!(!policy.daily_cap_reached());
    }

    #[test]
    fn a_cancel_holds_for_one_hundred_twenty_seconds() {
        let mut policy = AutoRefetchPolicy::default();
        let cancelled = at(6, 10, 0, 0);
        policy.record_cancel(cancelled);
        assert_eq!(policy.cancel_hold_until(at(6, 10, 1, 59)), Some(at(6, 10, 2, 0)));
        assert_eq!(policy.cancel_hold_until(at(6, 10, 2, 0)), None);
    }

    #[test]
    fn a_success_lifts_the_cancel_hold_and_the_failure_count() {
        let mut policy = AutoRefetchPolicy::default();
        policy.record_failure(at(6, 10, 0, 0));
        policy.record_cancel(at(6, 10, 0, 0));
        policy.record_success();
        assert_eq!(policy.cancel_hold_until(at(6, 10, 0, 1)), None);
        assert_eq!(policy.cooldown_until(at(6, 10, 0, 1)), Some(at(6, 10, 1, 0)));
    }

    #[test]
    fn the_wait_after_an_attempt_grows_with_consecutive_failures() {
        let mut policy = AutoRefetchPolicy::default();
        let start = at(6, 10, 0, 0);
        assert_eq!(policy.cooldown_until(start), None);
        policy.record_attempt(start);
        assert_eq!(policy.cooldown_until(at(6, 10, 0, 59)), Some(at(6, 10, 1, 0)));
        assert_eq!(policy.cooldown_until(at(6, 10, 1, 0)), None);
        for (failures, wait) in [(1, 60), (2, 180)] {
            let mut policy = AutoRefetchPolicy::default();
            for n in 0..failures {
                policy.record_failure(start);
                assert_eq!(policy.consecutive_failures, n + 1);
            }
            assert_eq!(policy.cooldown_until(start), Some(KstTime::from_unix(start.unix() + wait)));
        }
        let mut policy = AutoRefetchPolicy { consecutive_failures: 3, ..Default::default() };
        policy.record_attempt(start);
        assert_eq!(policy.cooldown_until(start), Some(KstTime::from_unix(start.unix() + 600)));
    }

    #[test]
    fn a_manual_start_clears_failures_cancel_hold_and_cooldown() {
        let mut policy = AutoRefetchPolicy::default();
        let now = at(6, 10, 0, 0);
        for _ in 0..AUTO_REFETCH_MAX_DAILY_RETRIES {
            policy.record_failure(now);
        }
        policy.record_cancel(now);
        policy.record_manual_start();
        assert!(!policy.daily_cap_reached());
        assert_eq!(policy.cancel_hold_until(now), None);
        assert_eq!(policy.cooldown_until(now), None);
    }
}
