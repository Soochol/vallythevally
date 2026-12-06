use std::time::Duration;

use domain::{KstDate, KstTime, TimeOfDay, Weekday};

use crate::calendar::{Calendar, Day, Verdict};

pub const NIGHT_START: TimeOfDay = TimeOfDay::hms(20, 5, 0).unwrap();
pub const NIGHT_END: TimeOfDay = TimeOfDay::hms(7, 40, 0).unwrap();
pub const MORNING_CHECK_AT: TimeOfDay = TimeOfDay::hms(8, 5, 0).unwrap();
pub const WEEKDAY_MAINT_START: TimeOfDay = TimeOfDay::hms(7, 45, 0).unwrap();
pub const WEEKDAY_MAINT_END: TimeOfDay = TimeOfDay::hms(8, 0, 0).unwrap();
pub const SUNDAY_MAINT_START: TimeOfDay = TimeOfDay::hms(4, 55, 0).unwrap();
pub const SUNDAY_MAINT_END: TimeOfDay = TimeOfDay::hms(5, 20, 0).unwrap();

const RETRY_BACKOFF_SECS: [u64; 3] = [30, 120, 600];
const MAX_BACKTRACK_DAYS: i64 = 3_660;

fn kst_date_to_day(date: KstDate) -> Option<Day> {
    let year = u16::try_from(date.year()).ok()?;
    Day::from_ymd(year, date.month(), date.day())
}

pub fn is_observation_day(calendar: &Calendar, date: KstDate) -> bool {
    match kst_date_to_day(date) {
        Some(day) => matches!(calendar.judge(day).verdict, Verdict::Observed { .. } | Verdict::Unknown),
        None => !matches!(date.weekday(), Weekday::Sat | Weekday::Sun),
    }
}

pub fn in_maintenance_window(now: KstTime) -> bool {
    let tod = now.kst_time_of_day();
    if now.kst_date().weekday() == Weekday::Sun {
        tod >= SUNDAY_MAINT_START && tod < SUNDAY_MAINT_END
    } else {
        tod >= WEEKDAY_MAINT_START && tod < WEEKDAY_MAINT_END
    }
}

pub fn maintenance_ends_at(now: KstTime) -> Option<KstTime> {
    if !in_maintenance_window(now) {
        return None;
    }
    let end = if now.kst_date().weekday() == Weekday::Sun { SUNDAY_MAINT_END } else { WEEKDAY_MAINT_END };
    Some(KstTime::from_kst_civil(now.kst_date(), end))
}

pub fn in_working_window(calendar: &Calendar, now: KstTime) -> bool {
    if in_maintenance_window(now) {
        return false;
    }
    if !is_observation_day(calendar, now.kst_date()) {
        return true;
    }
    let tod = now.kst_time_of_day();
    tod < NIGHT_END || tod >= NIGHT_START
}

pub fn is_morning_check_window(calendar: &Calendar, now: KstTime) -> bool {
    let tod = now.kst_time_of_day();
    is_observation_day(calendar, now.kst_date()) && !in_maintenance_window(now) && tod >= MORNING_CHECK_AT && tod < NIGHT_START
}

pub fn latest_closed_observation_day(calendar: &Calendar, now: KstTime) -> KstDate {
    let today = now.kst_date();
    if is_observation_day(calendar, today) && now.kst_time_of_day() >= NIGHT_START {
        today
    } else {
        previous_observation_day(calendar, today)
    }
}

pub fn previous_observation_day(calendar: &Calendar, date: KstDate) -> KstDate {
    let mut cursor = date;
    for _ in 0..MAX_BACKTRACK_DAYS {
        cursor = cursor.add_days(-1);
        if is_observation_day(calendar, cursor) {
            return cursor;
        }
    }
    date.add_days(-1)
}

pub fn observation_days_between(calendar: &Calendar, after_exclusive: KstDate, through_inclusive: KstDate) -> Vec<KstDate> {
    if through_inclusive <= after_exclusive {
        return Vec::new();
    }
    let mut days = Vec::new();
    let mut cursor = after_exclusive.add_days(1);
    while cursor <= through_inclusive {
        if is_observation_day(calendar, cursor) {
            days.push(cursor);
        }
        cursor = cursor.add_days(1);
    }
    days
}

pub fn observation_days_back(calendar: &Calendar, from_inclusive: KstDate, trading_days: usize) -> KstDate {
    if trading_days <= 1 {
        return from_inclusive;
    }
    let mut cursor = from_inclusive;
    for _ in 1..trading_days {
        cursor = previous_observation_day(calendar, cursor);
    }
    cursor
}

pub fn next_wake_time(calendar: &Calendar, now: KstTime, morning_checked_today: bool) -> KstTime {
    if let Some(end) = maintenance_ends_at(now) {
        if in_working_window(calendar, end) {
            return end;
        }
        let next_tod = if morning_checked_today { NIGHT_START } else { MORNING_CHECK_AT };
        return KstTime::from_kst_civil(now.kst_date(), next_tod);
    }
    if in_working_window(calendar, now) {
        return now;
    }
    let today = now.kst_date();
    let tod = now.kst_time_of_day();
    if !morning_checked_today {
        if tod < MORNING_CHECK_AT {
            return KstTime::from_kst_civil(today, MORNING_CHECK_AT);
        }
        return now;
    }
    KstTime::from_kst_civil(today, NIGHT_START)
}

pub fn retry_delay_for_attempt(attempt: u32) -> Duration {
    let index = usize::try_from(attempt).unwrap_or(usize::MAX).min(RETRY_BACKOFF_SECS.len() - 1);
    Duration::from_secs(RETRY_BACKOFF_SECS[index])
}

#[cfg(test)]
mod tests {
    use server::clock::kst;
    use server::config::Secret;

    use super::*;
    use crate::calendar::{CachedHolidays, CachedHolidaysOnly, Holiday, cache_path};

    async fn test_calendar(holidays: &[(u32, &str)]) -> Calendar {
        let dir = tempfile::tempdir().unwrap();
        let cal_dir = dir.path().join(crate::calendar::CALENDAR_DIR);
        std::fs::create_dir_all(&cal_dir).unwrap();
        let entries: Vec<Holiday> = holidays
            .iter()
            .map(|(yyyymmdd, name)| Holiday { date: Day::from_yyyymmdd(*yyyymmdd).unwrap(), name: (*name).to_owned() })
            .collect();
        let now_ms = Day::from_ymd(2026, 11, 10).unwrap().unix_ms_at_kst(10, 0);
        for year in [2025_u16, 2026_u16] {
            let year_entries: Vec<Holiday> = entries.iter().filter(|h| h.date.year() == year).cloned().collect();
            let cached = CachedHolidays { version: 1, year, fetched_at_unix_ms: now_ms, holidays: year_entries };
            std::fs::write(cache_path(&cal_dir, year), serde_json::to_vec(&cached).unwrap()).unwrap();
        }
        Calendar::load(dir.path(), &CachedHolidaysOnly, &Secret::new(String::new()), now_ms).await
    }

    fn d(y: i32, m: u8, day: u8) -> KstDate {
        KstDate::new(y, m, day).unwrap()
    }

    #[test]
    fn maintenance_window_boundaries_mon_through_sat_and_sunday() {
        let mon = d(2026, 11, 9);
        let sat = d(2026, 11, 14);
        let sun = d(2026, 11, 15);

        for day in [mon, sat] {
            assert!(!in_maintenance_window(kst(day, 7, 44, 59)));
            assert!(in_maintenance_window(kst(day, 7, 45, 0)));
            assert!(in_maintenance_window(kst(day, 7, 59, 59)));
            assert!(!in_maintenance_window(kst(day, 8, 0, 0)));
            assert_eq!(maintenance_ends_at(kst(day, 7, 45, 0)), Some(kst(day, 8, 0, 0)));
            assert_eq!(maintenance_ends_at(kst(day, 8, 0, 0)), None);
        }

        assert!(!in_maintenance_window(kst(sun, 4, 54, 59)));
        assert!(in_maintenance_window(kst(sun, 4, 55, 0)));
        assert!(in_maintenance_window(kst(sun, 5, 19, 59)));
        assert!(!in_maintenance_window(kst(sun, 5, 20, 0)));
        assert_eq!(maintenance_ends_at(kst(sun, 5, 0, 0)), Some(kst(sun, 5, 20, 0)));
        assert!(!in_maintenance_window(kst(sun, 7, 50, 0)));
    }

    #[tokio::test]
    async fn working_and_morning_check_windows_follow_observation_days_and_holidays() {
        let cal = test_calendar(&[(20261111, "임시공휴일")]).await;
        let tue = d(2026, 11, 10);
        let holiday_wed = d(2026, 11, 11);
        let sat = d(2026, 11, 14);
        let sun = d(2026, 11, 15);

        assert!(is_observation_day(&cal, tue));
        assert!(!is_observation_day(&cal, holiday_wed));
        assert!(!is_observation_day(&cal, sat));
        assert!(!is_observation_day(&cal, sun));

        assert!(in_working_window(&cal, kst(tue, 7, 39, 59)));
        assert!(!in_working_window(&cal, kst(tue, 7, 40, 0)));
        assert!(!in_working_window(&cal, kst(tue, 8, 5, 0)));
        assert!(!in_working_window(&cal, kst(tue, 14, 0, 0)));
        assert!(!in_working_window(&cal, kst(tue, 20, 4, 59)));
        assert!(in_working_window(&cal, kst(tue, 20, 5, 0)));

        assert!(!is_morning_check_window(&cal, kst(tue, 8, 4, 59)));
        assert!(is_morning_check_window(&cal, kst(tue, 8, 5, 0)));
        assert!(is_morning_check_window(&cal, kst(tue, 14, 0, 0)));
        assert!(!is_morning_check_window(&cal, kst(tue, 20, 5, 0)));
        assert!(!is_morning_check_window(&cal, kst(holiday_wed, 10, 0, 0)));
        assert!(!is_morning_check_window(&cal, kst(sat, 10, 0, 0)));

        assert!(in_working_window(&cal, kst(holiday_wed, 7, 44, 0)));
        assert!(!in_working_window(&cal, kst(holiday_wed, 7, 45, 0)));
        assert!(in_working_window(&cal, kst(holiday_wed, 8, 0, 0)));
        assert!(in_working_window(&cal, kst(holiday_wed, 14, 0, 0)));

        assert!(in_working_window(&cal, kst(sat, 14, 0, 0)));
        assert!(!in_working_window(&cal, kst(sat, 7, 50, 0)));
        assert!(in_working_window(&cal, kst(sun, 4, 54, 0)));
        assert!(!in_working_window(&cal, kst(sun, 5, 0, 0)));
        assert!(in_working_window(&cal, kst(sun, 5, 20, 0)));
        assert!(in_working_window(&cal, kst(sun, 14, 0, 0)));
    }

    #[tokio::test]
    async fn observation_day_navigation_skips_weekends_and_holidays() {
        let cal = test_calendar(&[(20261111, "임시공휴일")]).await;

        assert_eq!(latest_closed_observation_day(&cal, kst(d(2026, 11, 10), 20, 5, 0)), d(2026, 11, 10));
        assert_eq!(latest_closed_observation_day(&cal, kst(d(2026, 11, 10), 20, 4, 59)), d(2026, 11, 9));
        assert_eq!(latest_closed_observation_day(&cal, kst(d(2026, 11, 11), 21, 0, 0)), d(2026, 11, 10));
        assert_eq!(latest_closed_observation_day(&cal, kst(d(2026, 11, 15), 12, 0, 0)), d(2026, 11, 13));

        assert_eq!(
            observation_days_between(&cal, d(2026, 11, 9), d(2026, 11, 16)),
            vec![d(2026, 11, 10), d(2026, 11, 12), d(2026, 11, 13), d(2026, 11, 16)]
        );
        assert!(observation_days_between(&cal, d(2026, 11, 10), d(2026, 11, 10)).is_empty());

        assert_eq!(observation_days_back(&cal, d(2026, 11, 13), 1), d(2026, 11, 13));
        assert_eq!(observation_days_back(&cal, d(2026, 11, 13), 2), d(2026, 11, 12));
        assert_eq!(observation_days_back(&cal, d(2026, 11, 13), 3), d(2026, 11, 10));
        assert_eq!(observation_days_back(&cal, d(2026, 11, 13), 4), d(2026, 11, 9));
    }

    #[tokio::test]
    async fn next_wake_time_and_retry_delays() {
        let cal = test_calendar(&[]).await;
        let mon = d(2026, 11, 9);
        let sat = d(2026, 11, 14);
        let sun = d(2026, 11, 15);

        assert_eq!(next_wake_time(&cal, kst(mon, 7, 42, 0), false), kst(mon, 8, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 7, 50, 0), false), kst(mon, 8, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 7, 50, 0), true), kst(mon, 20, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 8, 5, 0), false), kst(mon, 8, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 8, 5, 0), true), kst(mon, 20, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 14, 0, 0), true), kst(mon, 20, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(mon, 20, 5, 0), true), kst(mon, 20, 5, 0));
        assert_eq!(next_wake_time(&cal, kst(sat, 7, 50, 0), false), kst(sat, 8, 0, 0));
        assert_eq!(next_wake_time(&cal, kst(sun, 5, 0, 0), false), kst(sun, 5, 20, 0));

        assert_eq!(retry_delay_for_attempt(0), Duration::from_secs(30));
        assert_eq!(retry_delay_for_attempt(1), Duration::from_secs(120));
        assert_eq!(retry_delay_for_attempt(2), Duration::from_secs(600));
        assert_eq!(retry_delay_for_attempt(9), Duration::from_secs(600));
    }
}
