use domain::{KstDate, KstTime, TimeOfDay, Weekday};

use super::dto::MarketOverviewPhase;

pub use crate::clock::observation_day;

const fn at(hour: u32, minute: u32) -> TimeOfDay {
    match TimeOfDay::hms(hour, minute, 0) {
        Some(time) => time,
        None => panic!("올바른 시각"),
    }
}

const TRADING_STARTS: TimeOfDay = at(8, 0);
pub(super) const FUTURES_OPENS: TimeOfDay = at(8, 45);
const REGULAR_OPENS: TimeOfDay = at(9, 0);
const REGULAR_CLOSES: TimeOfDay = at(15, 30);
pub(super) const FUTURES_TRADING_ENDS: TimeOfDay = at(15, 45);
pub(super) const FUTURES_TALLY_CLOSES: TimeOfDay = at(16, 10);
pub(super) const FUTURES_NIGHT_OPENS: TimeOfDay = at(18, 0);
pub(super) const FUTURES_NIGHT_CLOSES: TimeOfDay = at(6, 0);
pub(super) const FLOW_RESET_AT: TimeOfDay = at(6, 0);
const TRADING_ENDS: TimeOfDay = at(20, 0);

pub const SAMPLE_INTERVAL_SECS: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct IntradayFlowWindow {
    pub(super) day: KstDate,
    pub(super) allow_fallback: bool,
}

pub(super) fn intraday_flow_window(now: KstTime, is_trading_day: bool) -> IntradayFlowWindow {
    if is_trading_day && now.kst_time_of_day() >= FLOW_RESET_AT {
        IntradayFlowWindow { day: now.kst_date(), allow_fallback: false }
    } else {
        IntradayFlowWindow { day: observation_day(now), allow_fallback: true }
    }
}

pub fn phase_at(now: KstTime, is_trading_day: bool) -> MarketOverviewPhase {
    let time = now.kst_time_of_day();
    if !is_trading_day || time < TRADING_STARTS || time >= TRADING_ENDS {
        MarketOverviewPhase::Closed
    } else if time < REGULAR_OPENS {
        MarketOverviewPhase::PreMarket
    } else if time < REGULAR_CLOSES {
        MarketOverviewPhase::Regular
    } else {
        MarketOverviewPhase::AfterMarket
    }
}

pub fn phase(now: KstTime) -> MarketOverviewPhase {
    phase_at(now, !matches!(now.kst_date().weekday(), Weekday::Sat | Weekday::Sun))
}

pub fn is_sampling_minute(mark: KstTime) -> bool {
    let time = mark.kst_time_of_day();
    !matches!(mark.kst_date().weekday(), Weekday::Sat | Weekday::Sun) && (TRADING_STARTS..=TRADING_ENDS).contains(&time)
}

pub fn is_futures_sampling_minute(mark: KstTime) -> bool {
    let time = mark.kst_time_of_day();
    !matches!(mark.kst_date().weekday(), Weekday::Sat | Weekday::Sun) && (FUTURES_OPENS..=FUTURES_TALLY_CLOSES).contains(&time)
}

pub fn is_futures_price_sampling_minute(mark: KstTime) -> bool {
    let time = mark.kst_time_of_day();
    !matches!(mark.kst_date().weekday(), Weekday::Sat | Weekday::Sun) && (FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&time)
}

pub fn is_futures_night_minute(mark: KstTime) -> bool {
    let time = mark.kst_time_of_day();
    time >= FUTURES_NIGHT_OPENS || time <= FUTURES_NIGHT_CLOSES
}

pub fn futures_night_start_day(at: KstTime) -> Option<KstDate> {
    let time = at.kst_time_of_day();
    if time >= FUTURES_NIGHT_OPENS {
        Some(at.kst_date())
    } else if time <= FUTURES_NIGHT_CLOSES {
        Some(at.kst_date().add_days(-1))
    } else {
        None
    }
}

pub fn is_futures_night_open_for_start_day(start_day: KstDate, is_trading_day: impl Fn(KstDate) -> bool) -> bool {
    is_trading_day(start_day) && is_trading_day(start_day.add_days(1))
}

pub fn futures_price_open_at(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, FUTURES_OPENS)
}

pub fn is_futures_close_confirm_window(mark: KstTime) -> bool {
    let obs = observation_day(mark);
    !matches!(obs.weekday(), Weekday::Sat | Weekday::Sun)
        && mark >= futures_close_confirm_at(obs)
}

pub fn futures_close_confirm_at(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, FUTURES_TALLY_CLOSES)
}

pub fn futures_closing_sample_from(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, FUTURES_TRADING_ENDS)
}

pub(crate) fn premarket_open_at(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TRADING_STARTS)
}

pub(crate) fn regular_open_at(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, REGULAR_OPENS)
}

pub(crate) fn board_matches_day(observation_date: &str, expected_day: &str, allow_previous_day: bool) -> bool {
    allow_previous_day || observation_date == expected_day
}

pub fn minute_floor(now: KstTime) -> KstTime {
    KstTime::from_unix(now.unix().div_euclid(SAMPLE_INTERVAL_SECS) * SAMPLE_INTERVAL_SECS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at_time(day: u8, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(2026, 11, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
    }

    #[test]
    fn phases_follow_the_trading_windows_and_weekends() {
        assert_eq!(phase(at_time(9, 7, 59, 59)), MarketOverviewPhase::Closed);
        assert_eq!(phase(at_time(9, 8, 0, 0)), MarketOverviewPhase::PreMarket);
        assert_eq!(phase(at_time(9, 9, 0, 0)), MarketOverviewPhase::Regular);
        assert_eq!(phase(at_time(9, 15, 29, 59)), MarketOverviewPhase::Regular);
        assert_eq!(phase(at_time(9, 15, 30, 0)), MarketOverviewPhase::AfterMarket);
        assert_eq!(phase(at_time(9, 20, 0, 0)), MarketOverviewPhase::Closed);
        assert_eq!(phase(at_time(14, 10, 0, 0)), MarketOverviewPhase::Closed);
    }

    #[test]
    fn phase_at_respects_trading_day_flag_for_holidays_and_weekend_overrides() {
        assert_eq!(phase_at(at_time(9, 10, 0, 0), false), MarketOverviewPhase::Closed);
        assert_eq!(phase_at(at_time(9, 8, 30, 0), false), MarketOverviewPhase::Closed);
        assert_eq!(phase_at(at_time(9, 17, 0, 0), false), MarketOverviewPhase::Closed);
        assert_eq!(phase_at(at_time(14, 10, 0, 0), true), MarketOverviewPhase::Regular);
        assert_eq!(phase_at(at_time(14, 8, 30, 0), true), MarketOverviewPhase::PreMarket);
        assert_eq!(phase_at(at_time(14, 17, 0, 0), true), MarketOverviewPhase::AfterMarket);
        assert_eq!(phase_at(at_time(14, 20, 0, 0), true), MarketOverviewPhase::Closed);
    }

    #[test]
    fn sampling_covers_the_extended_trading_minutes_only() {
        assert!(!is_sampling_minute(at_time(9, 7, 59, 0)));
        assert!(is_sampling_minute(at_time(9, 8, 0, 0)));
        assert!(is_sampling_minute(at_time(9, 9, 0, 0)));
        assert!(is_sampling_minute(at_time(9, 15, 30, 0)));
        assert!(is_sampling_minute(at_time(9, 15, 31, 0)));
        assert!(is_sampling_minute(at_time(9, 19, 59, 0)));
        assert!(is_sampling_minute(at_time(9, 20, 0, 0)));
        assert!(!is_sampling_minute(at_time(9, 20, 1, 0)));
        assert!(!is_sampling_minute(at_time(14, 10, 0, 0)));
        assert!(!is_sampling_minute(at_time(15, 10, 0, 0)));
    }

    #[test]
    fn futures_sampling_covers_0845_to_1610_on_weekdays_only() {
        assert!(!is_futures_sampling_minute(at_time(9, 8, 44, 0)));
        assert!(is_futures_sampling_minute(at_time(9, 8, 45, 0)));
        assert!(is_futures_sampling_minute(at_time(9, 15, 45, 0)));
        assert!(is_futures_sampling_minute(at_time(9, 15, 46, 0)));
        assert!(is_futures_sampling_minute(at_time(9, 16, 10, 0)));
        assert!(!is_futures_sampling_minute(at_time(9, 16, 11, 0)));
        assert!(!is_futures_sampling_minute(at_time(14, 10, 0, 0)));
        assert!(!is_futures_sampling_minute(at_time(15, 10, 0, 0)));
        assert!(!is_futures_close_confirm_window(at_time(9, 15, 46, 0)));
        assert!(!is_futures_close_confirm_window(at_time(9, 16, 9, 0)));
        assert!(is_futures_close_confirm_window(at_time(9, 16, 10, 0)));
        assert!(is_futures_close_confirm_window(at_time(9, 16, 11, 0)));
        assert!(is_futures_close_confirm_window(at_time(9, 23, 59, 0)));
        assert!(is_futures_close_confirm_window(at_time(10, 7, 44, 0)));
        assert!(!is_futures_close_confirm_window(at_time(10, 7, 45, 0)));
        assert!(is_futures_close_confirm_window(at_time(14, 7, 44, 0)));
        assert!(!is_futures_close_confirm_window(at_time(14, 7, 45, 0)));
        assert!(!is_futures_close_confirm_window(at_time(14, 16, 10, 0)));
        assert!(!is_futures_close_confirm_window(at_time(15, 16, 10, 0)));
        assert!(!is_futures_close_confirm_window(at_time(16, 7, 44, 0)));
    }

    #[test]
    fn futures_price_sampling_covers_0845_to_1545_on_weekdays_only() {
        assert!(!is_futures_price_sampling_minute(at_time(9, 8, 44, 0)));
        assert!(is_futures_price_sampling_minute(at_time(9, 8, 45, 0)));
        assert!(is_futures_price_sampling_minute(at_time(9, 15, 45, 0)));
        assert!(!is_futures_price_sampling_minute(at_time(9, 15, 46, 0)));
        assert!(!is_futures_price_sampling_minute(at_time(14, 10, 0, 0)));
        assert!(!is_futures_price_sampling_minute(at_time(15, 10, 0, 0)));
        assert_eq!(futures_price_open_at(KstDate::new(2026, 11, 9).unwrap()), at_time(9, 8, 45, 0));
    }

    #[test]
    fn observation_days_roll_over_at_0745() {
        let day = |d| KstDate::new(2026, 11, d).unwrap();
        assert_eq!(observation_day(at_time(9, 7, 44, 59)), day(8));
        assert_eq!(observation_day(at_time(9, 7, 45, 0)), day(9));
        assert_eq!(observation_day(at_time(9, 23, 59, 0)), day(9));
    }

    #[test]
    fn intraday_flow_window_disables_fallback_from_0600_on_trading_days_only() {
        let day = |d| KstDate::new(2026, 11, d).unwrap();
        assert_eq!(intraday_flow_window(at_time(10, 5, 59, 59), true), IntradayFlowWindow { day: day(9), allow_fallback: true });
        assert_eq!(intraday_flow_window(at_time(10, 6, 0, 0), true), IntradayFlowWindow { day: day(10), allow_fallback: false });
        assert_eq!(intraday_flow_window(at_time(10, 7, 44, 59), true), IntradayFlowWindow { day: day(10), allow_fallback: false });
        assert_eq!(intraday_flow_window(at_time(10, 7, 45, 0), true), IntradayFlowWindow { day: day(10), allow_fallback: false });
        assert_eq!(intraday_flow_window(at_time(10, 8, 0, 0), true), IntradayFlowWindow { day: day(10), allow_fallback: false });
        assert_eq!(intraday_flow_window(at_time(10, 20, 0, 0), true), IntradayFlowWindow { day: day(10), allow_fallback: false });

        assert_eq!(intraday_flow_window(at_time(14, 5, 59, 0), false), IntradayFlowWindow { day: day(13), allow_fallback: true });
        assert_eq!(intraday_flow_window(at_time(14, 6, 0, 0), false), IntradayFlowWindow { day: day(13), allow_fallback: true });
        assert_eq!(intraday_flow_window(at_time(14, 10, 0, 0), false), IntradayFlowWindow { day: day(14), allow_fallback: true });
        assert_eq!(intraday_flow_window(at_time(10, 10, 0, 0), false), IntradayFlowWindow { day: day(10), allow_fallback: true });
    }

    #[test]
    fn futures_night_minute_and_start_day_follow_1800_to_0600_boundaries() {
        let day = |d| KstDate::new(2026, 11, d).unwrap();
        assert!(!is_futures_night_minute(at_time(9, 17, 59, 0)));
        assert_eq!(futures_night_start_day(at_time(9, 17, 59, 0)), None);

        assert!(is_futures_night_minute(at_time(9, 18, 0, 0)));
        assert_eq!(futures_night_start_day(at_time(9, 18, 0, 0)), Some(day(9)));

        assert!(is_futures_night_minute(at_time(9, 23, 59, 0)));
        assert_eq!(futures_night_start_day(at_time(9, 23, 59, 0)), Some(day(9)));

        assert!(is_futures_night_minute(at_time(10, 0, 0, 0)));
        assert_eq!(futures_night_start_day(at_time(10, 0, 0, 0)), Some(day(9)));

        assert!(is_futures_night_minute(at_time(10, 6, 0, 0)));
        assert_eq!(futures_night_start_day(at_time(10, 6, 0, 0)), Some(day(9)));

        assert!(!is_futures_night_minute(at_time(10, 6, 1, 0)));
        assert_eq!(futures_night_start_day(at_time(10, 6, 1, 0)), None);
    }

    #[test]
    fn futures_night_open_requires_both_start_day_and_next_day_to_be_trading_days() {
        let day = |d| KstDate::new(2026, 11, d).unwrap();
        let weekday_calendar = |date: KstDate| !matches!(date.weekday(), Weekday::Sat | Weekday::Sun);

        for d in [9, 10, 11, 12] {
            assert!(is_futures_night_open_for_start_day(day(d), weekday_calendar), "day {d}");
        }
        assert!(!is_futures_night_open_for_start_day(day(13), weekday_calendar));
        assert!(!is_futures_night_open_for_start_day(day(14), weekday_calendar));
        assert!(!is_futures_night_open_for_start_day(day(15), weekday_calendar));

        let wednesday_holiday = day(11);
        let with_holiday = |date: KstDate| weekday_calendar(date) && date != wednesday_holiday;
        assert!(is_futures_night_open_for_start_day(day(9), with_holiday));
        assert!(!is_futures_night_open_for_start_day(day(10), with_holiday));
        assert!(!is_futures_night_open_for_start_day(day(11), with_holiday));
        assert!(is_futures_night_open_for_start_day(day(12), with_holiday));
    }
}
