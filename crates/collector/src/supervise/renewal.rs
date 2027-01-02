use std::time::Duration;

use tokio::time::Instant;

const FIRST_SPACING: Duration = Duration::from_secs(20);
const SPACING_DOUBLINGS: u32 = 3;
const HEALTHY_FOR: Duration = Duration::from_secs(60);
const REPORT_VALID_FOR: Duration = Duration::from_secs(2);
const RENEWAL_LIMIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy)]
struct LateReport {
    at: Instant,
    behind_secs: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default)]
struct KeyRenewal {
    report: Option<LateReport>,
    renewed_at: Option<Instant>,
    renewals: u32,
}

impl KeyRenewal {
    fn rested(&self, now: Instant) -> bool {
        let spacing = FIRST_SPACING * (1 << self.renewals.saturating_sub(1).min(SPACING_DOUBLINGS));
        self.renewals == 0 || self.renewed_at.is_none_or(|at| now - at >= spacing)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Renewal {
    pub(super) index: usize,
    pub(super) behind_secs: u32,
}

#[derive(Debug)]
pub(super) struct RenewalQueue {
    keys: Vec<KeyRenewal>,
    renewing: Option<(usize, Instant)>,
}

impl RenewalQueue {
    pub(super) fn new(keys: usize) -> RenewalQueue {
        RenewalQueue { keys: vec![KeyRenewal::default(); keys], renewing: None }
    }

    pub(super) fn report_late(&mut self, index: usize, behind_secs: u32, now: Instant) {
        let key = &mut self.keys[index];
        if key.report.is_none_or(|report| now - report.at >= HEALTHY_FOR) {
            key.renewals = 0;
        }
        key.report = Some(LateReport { at: now, behind_secs: Some(behind_secs) });
    }

    pub(super) fn forget_report(&mut self, index: usize) {
        if let Some(report) = &mut self.keys[index].report {
            report.behind_secs = None;
        }
    }

    pub(super) fn finished(&mut self, index: usize) {
        if self.renewing.is_some_and(|(renewing, _)| renewing == index) {
            self.renewing = None;
        }
    }

    pub(super) fn start_most_late(&mut self, now: Instant) -> Option<Renewal> {
        if self.renewing.is_some_and(|(_, since)| now - since < RENEWAL_LIMIT) {
            return None;
        }
        let (index, behind_secs) = self
            .keys
            .iter()
            .enumerate()
            .filter(|(_, key)| key.rested(now))
            .filter_map(|(index, key)| key.report.map(|report| (index, report)))
            .filter(|(_, report)| now - report.at < REPORT_VALID_FOR)
            .filter_map(|(index, report)| report.behind_secs.map(|behind_secs| (index, behind_secs)))
            .max_by_key(|(_, behind_secs)| *behind_secs)?;
        let key = &mut self.keys[index];
        key.renewed_at = Some(now);
        key.renewals += 1;
        self.renewing = Some((index, now));
        Some(Renewal { index, behind_secs })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secs(seconds: u64) -> Duration {
        Duration::from_secs(seconds)
    }

    #[test]
    fn late_keys_are_renewed_one_at_a_time_from_the_most_late() {
        let now = Instant::now();
        let mut queue = RenewalQueue::new(3);
        queue.report_late(0, 7, now);
        assert_eq!(queue.start_most_late(now), Some(Renewal { index: 0, behind_secs: 7 }));
        queue.report_late(1, 8, now + secs(1));
        queue.report_late(2, 30, now + secs(1));
        assert_eq!(queue.start_most_late(now + secs(1)), None);
        queue.finished(1);
        assert_eq!(queue.start_most_late(now + secs(2)), None);
        queue.finished(0);
        assert_eq!(queue.start_most_late(now + secs(2)), Some(Renewal { index: 2, behind_secs: 30 }));
    }

    #[test]
    fn a_key_that_never_comes_back_does_not_hold_the_others_for_more_than_ten_seconds() {
        let now = Instant::now();
        let mut queue = RenewalQueue::new(2);
        queue.report_late(0, 7, now);
        queue.start_most_late(now).unwrap();
        queue.report_late(1, 9, now + secs(9));
        assert_eq!(queue.start_most_late(now + secs(9)), None);
        assert_eq!(queue.start_most_late(now + secs(10)), Some(Renewal { index: 1, behind_secs: 9 }));
    }

    #[test]
    fn a_report_about_a_link_that_is_gone_is_not_acted_on_but_still_counts_for_the_spacing() {
        let now = Instant::now();
        let mut queue = RenewalQueue::new(1);
        queue.report_late(0, 7, now);
        queue.start_most_late(now).unwrap();
        queue.forget_report(0);
        queue.finished(0);
        queue.report_late(0, 7, now + secs(30));
        queue.start_most_late(now + secs(30)).unwrap();
        queue.forget_report(0);
        queue.finished(0);
        assert_eq!(queue.start_most_late(now + secs(31)), None);
        queue.report_late(0, 7, now + secs(60));
        assert_eq!(queue.start_most_late(now + secs(60)), None);
    }

    #[test]
    fn an_old_report_is_not_acted_on() {
        let now = Instant::now();
        let mut queue = RenewalQueue::new(1);
        queue.report_late(0, 7, now);
        assert_eq!(queue.start_most_late(now + secs(2)), None);
    }

    #[test]
    fn a_key_that_stays_late_waits_20_40_80_and_then_160_seconds() {
        let start = Instant::now();
        let mut queue = RenewalQueue::new(1);
        let mut renewed = Vec::new();
        for second in 0..620 {
            let now = start + secs(second);
            queue.report_late(0, 9, now);
            if queue.start_most_late(now).is_some() {
                renewed.push(second);
                queue.finished(0);
            }
        }
        assert_eq!(renewed, [0, 20, 60, 140, 300, 460]);
    }

    #[test]
    fn a_key_on_time_for_a_minute_starts_the_spacing_over() {
        let start = Instant::now();
        let mut queue = RenewalQueue::new(1);
        for second in [0, 20, 60, 120, 140] {
            let now = start + secs(second);
            queue.report_late(0, 9, now);
            let renewed = queue.start_most_late(now).is_some();
            assert!(renewed, "{second}초");
            queue.finished(0);
        }
    }
}
