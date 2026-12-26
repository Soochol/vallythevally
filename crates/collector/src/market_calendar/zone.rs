use browser_contract::UnixSeconds;
use browser_contract::market_overview::MarketCalendarTiming;
use domain::{KstDate, KstTime, TimeOfDay, Weekday};
use market_time::kst;

const KST_UTC_OFFSET_HOURS: i64 = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Zone {
    Kst,
    Utc,
    NewYork,
    Frankfurt,
}

impl Zone {
    fn utc_offset_hours(self, day: KstDate) -> i64 {
        match self {
            Zone::Kst => KST_UTC_OFFSET_HOURS,
            Zone::Utc => 0,
            Zone::NewYork if new_york_summer(day) => -4,
            Zone::NewYork => -5,
            Zone::Frankfurt if frankfurt_summer(day) => 2,
            Zone::Frankfurt => 1,
        }
    }

    pub fn time(self, day: KstDate, hour: u32, minute: u32) -> KstTime {
        kst(day, hour, minute, 0).plus_secs((KST_UTC_OFFSET_HOURS - self.utc_offset_hours(day)) * 3600)
    }

    pub fn local(self, at: KstTime) -> (KstDate, TimeOfDay) {
        let civil = |day: KstDate| at.plus_secs((self.utc_offset_hours(day) - KST_UTC_OFFSET_HOURS) * 3600);
        let local = civil(civil(at.kst_date()).kst_date());
        (local.kst_date(), local.kst_time_of_day())
    }
}

pub fn at(time: KstTime) -> MarketCalendarTiming {
    MarketCalendarTiming::At { at: UnixSeconds(time.unix()) }
}

pub fn nth_weekday(year: i32, month: u8, weekday: Weekday, nth: i64) -> KstDate {
    let first = KstDate::new(year, month, 1).expect("달의 첫날");
    let ahead = (weekday.days_from_monday() - first.weekday().days_from_monday()).rem_euclid(7);
    first.add_days(ahead + (nth - 1) * 7)
}

fn last_sunday_of_31_day_month(year: i32, month: u8) -> KstDate {
    let last = KstDate::new(year, month, 31).expect("31일이 있는 달");
    last.add_days(-((last.weekday().days_from_monday() + 1) % 7))
}

fn new_york_summer(day: KstDate) -> bool {
    day >= nth_weekday(day.year(), 3, Weekday::Sun, 2) && day < nth_weekday(day.year(), 11, Weekday::Sun, 1)
}

fn frankfurt_summer(day: KstDate) -> bool {
    day >= last_sunday_of_31_day_month(day.year(), 3) && day < last_sunday_of_31_day_month(day.year(), 10)
}

pub fn is_weekend(day: KstDate) -> bool {
    matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[test]
    fn foreign_times_follow_each_summer_time_change() {
        for (zone, day, hour, minute, expected) in [
            (Zone::NewYork, d(2027, 1, 13), 8, 30, kst(d(2027, 1, 13), 22, 30, 0)),
            (Zone::NewYork, d(2027, 3, 12), 8, 30, kst(d(2027, 3, 12), 22, 30, 0)),
            (Zone::NewYork, d(2027, 3, 17), 14, 0, kst(d(2027, 3, 18), 3, 0, 0)),
            (Zone::NewYork, d(2027, 11, 8), 8, 30, kst(d(2027, 11, 8), 22, 30, 0)),
            (Zone::Frankfurt, d(2027, 3, 18), 14, 15, kst(d(2027, 3, 18), 22, 15, 0)),
            (Zone::Frankfurt, d(2027, 4, 29), 14, 15, kst(d(2027, 4, 29), 21, 15, 0)),
            (Zone::Frankfurt, d(2027, 11, 1), 14, 15, kst(d(2027, 11, 1), 22, 15, 0)),
        ] {
            assert_eq!(zone.time(day, hour, minute), expected);
        }
    }

    #[test]
    fn new_york_local_time_follows_summer_time_and_crosses_the_date_line() {
        for (at, day, hour, minute) in [
            (kst(d(2027, 1, 13), 22, 30, 0), d(2027, 1, 13), 8, 30),
            (kst(d(2027, 3, 13), 6, 0, 0), d(2027, 3, 12), 16, 0),
            (kst(d(2027, 3, 15), 22, 30, 0), d(2027, 3, 15), 9, 30),
            (kst(d(2027, 11, 8), 22, 30, 0), d(2027, 11, 8), 8, 30),
        ] {
            assert_eq!(Zone::NewYork.local(at), (day, TimeOfDay::hms(hour, minute, 0).unwrap()));
        }
    }

    #[test]
    fn finds_nth_weekdays() {
        assert_eq!(nth_weekday(2027, 1, Weekday::Thu, 2), d(2027, 1, 14));
        assert_eq!(nth_weekday(2027, 1, Weekday::Fri, 3), d(2027, 1, 15));
    }
}
