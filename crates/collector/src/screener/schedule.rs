use std::time::Duration;

use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use server::shared_data::{Loaded, SnapshotBody};

pub const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(5);
pub const MORNING_CHECK_AT: TimeOfDay = match TimeOfDay::hms(7, 50, 0) {
    Some(t) => t,
    None => unreachable!(),
};
pub const CLOSING_RETRY_BACKOFF_SECS: i64 = 10 * 60;
pub const LATE_TARGET_DEADLINE_AT: TimeOfDay = match TimeOfDay::hms(21, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleAction {
    None,
    RunNormal { closing_day: Option<KstDate> },
    CheckBehind,
    IngestMicroAndExport,
}

#[derive(Default)]
pub struct ScheduleState {
    pub paused: bool,
    last_closing_day: Option<KstDate>,
    closing_retry_not_before: Option<KstTime>,
    last_morning_day: Option<KstDate>,
    last_micro_stamp: Option<u64>,
}

impl ScheduleState {
    pub fn seed_micro_stamp(&mut self, stamp: u64) {
        self.last_micro_stamp = Some(stamp);
    }

    pub fn record_closing_done(&mut self, day: KstDate) {
        self.last_closing_day = Some(day);
    }

    pub fn record_closing_failed(&mut self, now: KstTime) {
        self.last_closing_day = None;
        self.closing_retry_not_before = Some(now.plus_secs(CLOSING_RETRY_BACKOFF_SECS));
    }

    pub fn decide(
        &mut self,
        now: KstTime,
        stored_last_day: Option<KstDate>,
        snapshot: Option<&Loaded<SnapshotBody>>,
        micro_stamp: u64,
    ) -> ScheduleAction {
        if self.paused {
            return ScheduleAction::None;
        }
        let today = now.kst_date();
        if let Some(loaded) = snapshot
            && loaded.body.closing
            && let Some(obs_day) = KstDate::parse_yyyymmdd(&loaded.header.observation_date)
            && stored_last_day.is_none_or(|last| last < obs_day)
            && self.last_closing_day != Some(obs_day)
            && self.closing_retry_not_before.is_none_or(|not_before| now >= not_before)
        {
            self.last_closing_day = Some(obs_day);
            return ScheduleAction::RunNormal { closing_day: Some(obs_day) };
        }
        if now.kst_time_of_day() >= MORNING_CHECK_AT
            && !matches!(today.weekday(), Weekday::Sat | Weekday::Sun)
            && self.last_morning_day != Some(today)
        {
            self.last_morning_day = Some(today);
            return ScheduleAction::CheckBehind;
        }
        if micro_stamp != 0 && self.last_micro_stamp != Some(micro_stamp) {
            self.last_micro_stamp = Some(micro_stamp);
            return ScheduleAction::IngestMicroAndExport;
        }
        ScheduleAction::None
    }
}

pub fn next_check_at(now: KstTime) -> KstTime {
    let mut day = now.kst_date();
    let candidate = KstTime::from_kst_civil(day, MORNING_CHECK_AT);
    if now < candidate && !matches!(day.weekday(), Weekday::Sat | Weekday::Sun) {
        return candidate;
    }
    loop {
        day = day.add_days(1);
        if !matches!(day.weekday(), Weekday::Sat | Weekday::Sun) {
            return KstTime::from_kst_civil(day, MORNING_CHECK_AT);
        }
    }
}

#[cfg(test)]
mod tests {
    use domain::{KstDate, KstTime, TimeOfDay};
    use server::shared_data::{DataKind, Header, Loaded, SnapshotBody};

    use super::{CLOSING_RETRY_BACKOFF_SECS, ScheduleAction, ScheduleState, next_check_at};

    fn kst(y: i32, m: u8, d: u8, hh: u32, mm: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(hh, mm, 0).unwrap())
    }

    fn snapshot(day: KstDate, closing: bool) -> Loaded<SnapshotBody> {
        Loaded {
            header: Header::new(DataKind::SnapshotKrx, day, 1_793_977_200, 1_793_977_200, vec![]),
            body: SnapshotBody { closing, requested: 1, missing: 0, stocks: vec![], indices: vec![] },
        }
    }

    #[test]
    fn closing_snapshot_triggers_normal_update_immediately_once() {
        let d = KstDate::new(2026, 11, 6).unwrap();
        let prev = KstDate::new(2026, 11, 5).unwrap();
        let now = kst(2026, 11, 6, 15, 35);
        let mut sched = ScheduleState::default();
        let snap = snapshot(d, true);

        assert_eq!(sched.decide(now, Some(prev), Some(&snap), 0), ScheduleAction::RunNormal { closing_day: Some(d) });
        assert_eq!(sched.decide(now, Some(d), Some(&snap), 0), ScheduleAction::CheckBehind);
        assert_eq!(sched.decide(now, Some(d), Some(&snap), 0), ScheduleAction::None);
    }

    #[test]
    fn a_failed_closing_update_is_retried_after_the_backoff_not_left_until_the_next_morning() {
        let d = KstDate::new(2026, 11, 6).unwrap();
        let prev = KstDate::new(2026, 11, 5).unwrap();
        let failed_at = kst(2026, 11, 6, 15, 40);
        let mut sched = ScheduleState::default();
        let snap = snapshot(d, true);

        assert_eq!(sched.decide(failed_at, Some(prev), Some(&snap), 0), ScheduleAction::RunNormal { closing_day: Some(d) });
        sched.record_closing_failed(failed_at);
        assert_eq!(sched.decide(failed_at.plus_secs(5), Some(prev), Some(&snap), 0), ScheduleAction::CheckBehind);
        assert_eq!(sched.decide(failed_at.plus_secs(10), Some(prev), Some(&snap), 0), ScheduleAction::None);
        assert_eq!(sched.decide(failed_at.plus_secs(CLOSING_RETRY_BACKOFF_SECS), Some(prev), Some(&snap), 0), ScheduleAction::RunNormal { closing_day: Some(d) });
    }

    #[test]
    fn paused_schedule_never_triggers_work_and_next_check_skips_weekend() {
        let d = KstDate::new(2026, 11, 6).unwrap();
        let now = kst(2026, 11, 6, 16, 0);
        let mut sched = ScheduleState { paused: true, ..ScheduleState::default() };
        let snap = snapshot(d, true);
        assert_eq!(sched.decide(now, None, Some(&snap), 42), ScheduleAction::None);
        assert_eq!(next_check_at(now), kst(2026, 11, 9, 7, 50));
    }
}
