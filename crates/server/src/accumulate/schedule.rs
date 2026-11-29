use domain::{KstDate, KstTime};

use super::types::{AtMinute, Cycle, MonthDay};

const MAX_HOLIDAY_SPAN_DAYS: i64 = 31;
const MAX_NEXT_RUN_SEARCH_DAYS: i64 = 90;

pub fn next_trading_day(date: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> Option<KstDate> {
    (0..=MAX_HOLIDAY_SPAN_DAYS).map(|offset| date.add_days(offset)).find(|candidate| is_trading_day(*candidate))
}

pub fn matches_calendar_day(cycle: Cycle, date: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> bool {
    match cycle {
        Cycle::Daily => is_trading_day(date),
        Cycle::Weekly(weekdays) => weekdays.contains(date.weekday()),
        Cycle::Monthly(MonthDay::Day(day)) => date.day() == day.get(),
        Cycle::Monthly(MonthDay::Last) => date == date.last_of_month(),
    }
}

pub fn due_on(cycle: Cycle, day: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> bool {
    if !is_trading_day(day) {
        return false;
    }
    if matches!(cycle, Cycle::Daily) {
        return true;
    }
    for back in 0..=MAX_HOLIDAY_SPAN_DAYS {
        let candidate = day.add_days(-back);
        if back > 0 && is_trading_day(candidate) {
            break;
        }
        if matches_calendar_day(cycle, candidate, &is_trading_day) {
            return true;
        }
    }
    false
}

pub fn next_run_date(cycle: Cycle, from_day: KstDate, ran_on_from_day: bool, is_trading_day: impl Fn(KstDate) -> bool) -> Option<KstDate> {
    let start = if ran_on_from_day { from_day.add_days(1) } else { from_day };
    (0..MAX_NEXT_RUN_SEARCH_DAYS).map(|offset| start.add_days(offset)).find(|candidate| due_on(cycle, *candidate, &is_trading_day))
}

pub fn scheduled_time(date: KstDate, at_minute: AtMinute) -> KstTime {
    KstTime::from_kst_civil(date, at_minute.time_of_day())
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use domain::Weekday;

    use super::*;
    use crate::accumulate::types::{DayOfMonth, Weekdays};

    fn d(y: i32, m: u8, day: u8) -> KstDate {
        KstDate::new(y, m, day).unwrap()
    }

    fn calendar_with(holidays: &[KstDate]) -> impl Fn(KstDate) -> bool + use<> {
        let closed: HashSet<KstDate> = holidays.iter().copied().collect();
        move |date| !matches!(date.weekday(), Weekday::Sat | Weekday::Sun) && !closed.contains(&date)
    }

    #[test]
    fn daily_runs_only_on_trading_days() {
        let cal = calendar_with(&[d(2026, 12, 25)]);
        assert!(due_on(Cycle::Daily, d(2026, 12, 24), &cal));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 25), &cal));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 26), &cal));
        assert!(!due_on(Cycle::Daily, d(2026, 12, 27), &cal));
        assert!(due_on(Cycle::Daily, d(2026, 12, 28), &cal));
        assert_eq!(next_run_date(Cycle::Daily, d(2026, 12, 24), true, &cal), Some(d(2026, 12, 28)));
    }

    #[test]
    fn weekly_shifts_holiday_to_next_trading_day() {
        let cal = calendar_with(&[d(2026, 12, 25)]);
        let fridays = Cycle::Weekly(Weekdays::from_weekdays(&[Weekday::Fri]).unwrap());
        assert!(!due_on(fridays, d(2026, 12, 25), &cal));
        assert!(due_on(fridays, d(2026, 12, 28), &cal));
        assert!(!due_on(fridays, d(2026, 12, 29), &cal));
        assert_eq!(next_run_date(fridays, d(2026, 12, 25), false, &cal), Some(d(2026, 12, 28)));
    }

    #[test]
    fn monthly_28th_and_weekend_rollover() {
        let cal = calendar_with(&[]);
        let day28 = Cycle::Monthly(MonthDay::Day(DayOfMonth::new(28).unwrap()));
        assert!(!due_on(day28, d(2026, 11, 28), &cal));
        assert!(!due_on(day28, d(2026, 11, 29), &cal));
        assert!(due_on(day28, d(2026, 11, 30), &cal));
        assert_eq!(next_run_date(day28, d(2026, 11, 28), false, &cal), Some(d(2026, 11, 30)));
        assert_eq!(next_run_date(day28, d(2026, 11, 30), true, &cal), Some(d(2026, 12, 28)));
    }

    #[test]
    fn monthly_last_handles_february_non_leap_and_leap_years() {
        let cal = calendar_with(&[]);
        let last = Cycle::Monthly(MonthDay::Last);

        assert!(due_on(last, d(2027, 2, 1), &cal));
        assert!(!due_on(last, d(2027, 2, 28), &cal));
        assert!(due_on(last, d(2027, 3, 1), &cal));
        assert_eq!(next_run_date(last, d(2027, 2, 1), false, &cal), Some(d(2027, 2, 1)));
        assert_eq!(next_run_date(last, d(2027, 2, 1), true, &cal), Some(d(2027, 3, 1)));

        assert!(!due_on(last, d(2028, 2, 28), &cal));
        assert!(due_on(last, d(2028, 2, 29), &cal));
        assert_eq!(next_run_date(last, d(2028, 2, 1), false, &cal), Some(d(2028, 2, 29)));
    }

    #[test]
    fn year_end_and_new_year_holidays_shift_into_january() {
        let cal = calendar_with(&[d(2026, 12, 31), d(2027, 1, 1)]);
        let last = Cycle::Monthly(MonthDay::Last);
        let first = Cycle::Monthly(MonthDay::Day(DayOfMonth::new(1).unwrap()));

        assert!(!due_on(last, d(2026, 12, 30), &cal));
        assert!(!due_on(last, d(2026, 12, 31), &cal));
        assert!(due_on(last, d(2027, 1, 4), &cal));
        assert_eq!(next_run_date(last, d(2026, 12, 30), false, &cal), Some(d(2027, 1, 4)));

        assert!(!due_on(first, d(2027, 1, 1), &cal));
        assert!(due_on(first, d(2027, 1, 4), &cal));
        assert_eq!(next_run_date(first, d(2026, 12, 31), false, &cal), Some(d(2027, 1, 4)));
    }

    #[test]
    fn long_holiday_streak_shifts_to_first_open_day() {
        let cal = calendar_with(&[
            d(2026, 9, 24),
            d(2026, 9, 25),
            d(2026, 9, 28),
            d(2026, 9, 29),
            d(2026, 9, 30),
            d(2026, 10, 1),
            d(2026, 10, 2),
        ]);
        let day25 = Cycle::Monthly(MonthDay::Day(DayOfMonth::new(25).unwrap()));
        assert!(!due_on(day25, d(2026, 9, 25), &cal));
        assert!(due_on(day25, d(2026, 10, 5), &cal));
        assert!(!due_on(day25, d(2026, 10, 6), &cal));
    }
}
