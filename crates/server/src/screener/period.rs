use crate::api::ScreenPeriod;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CalendarPeriod {
    Day,
    Week,
    Month,
}

impl CalendarPeriod {
    pub(crate) const ALL: [CalendarPeriod; 3] = [CalendarPeriod::Day, CalendarPeriod::Week, CalendarPeriod::Month];

    pub(crate) fn of(period: ScreenPeriod) -> Option<CalendarPeriod> {
        match period {
            ScreenPeriod::Day => Some(CalendarPeriod::Day),
            ScreenPeriod::Week => Some(CalendarPeriod::Week),
            ScreenPeriod::Month => Some(CalendarPeriod::Month),
            ScreenPeriod::M1
            | ScreenPeriod::M3
            | ScreenPeriod::M5
            | ScreenPeriod::M10
            | ScreenPeriod::M15
            | ScreenPeriod::M30
            | ScreenPeriod::M60 => None,
        }
    }

    pub(crate) fn screen_period(self) -> ScreenPeriod {
        match self {
            CalendarPeriod::Day => ScreenPeriod::Day,
            CalendarPeriod::Week => ScreenPeriod::Week,
            CalendarPeriod::Month => ScreenPeriod::Month,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MinutePeriod {
    M1,
    M3,
    M5,
    M10,
    M15,
    M30,
    M60,
}

impl MinutePeriod {
    pub const ALL: [MinutePeriod; 7] = [
        MinutePeriod::M1,
        MinutePeriod::M3,
        MinutePeriod::M5,
        MinutePeriod::M10,
        MinutePeriod::M15,
        MinutePeriod::M30,
        MinutePeriod::M60,
    ];

    pub fn of(period: ScreenPeriod) -> Option<MinutePeriod> {
        match period {
            ScreenPeriod::M1 => Some(MinutePeriod::M1),
            ScreenPeriod::M3 => Some(MinutePeriod::M3),
            ScreenPeriod::M5 => Some(MinutePeriod::M5),
            ScreenPeriod::M10 => Some(MinutePeriod::M10),
            ScreenPeriod::M15 => Some(MinutePeriod::M15),
            ScreenPeriod::M30 => Some(MinutePeriod::M30),
            ScreenPeriod::M60 => Some(MinutePeriod::M60),
            ScreenPeriod::Day | ScreenPeriod::Week | ScreenPeriod::Month => None,
        }
    }

    pub fn screen_period(self) -> ScreenPeriod {
        match self {
            MinutePeriod::M1 => ScreenPeriod::M1,
            MinutePeriod::M3 => ScreenPeriod::M3,
            MinutePeriod::M5 => ScreenPeriod::M5,
            MinutePeriod::M10 => ScreenPeriod::M10,
            MinutePeriod::M15 => ScreenPeriod::M15,
            MinutePeriod::M30 => ScreenPeriod::M30,
            MinutePeriod::M60 => ScreenPeriod::M60,
        }
    }

    pub fn step(self) -> u16 {
        match self {
            MinutePeriod::M1 => 1,
            MinutePeriod::M3 => 3,
            MinutePeriod::M5 => 5,
            MinutePeriod::M10 => 10,
            MinutePeriod::M15 => 15,
            MinutePeriod::M30 => 30,
            MinutePeriod::M60 => 60,
        }
    }

    pub fn index(self) -> usize {
        match self {
            MinutePeriod::M1 => 0,
            MinutePeriod::M3 => 1,
            MinutePeriod::M5 => 2,
            MinutePeriod::M10 => 3,
            MinutePeriod::M15 => 4,
            MinutePeriod::M30 => 5,
            MinutePeriod::M60 => 6,
        }
    }

    pub const fn retention(self) -> MinuteRetention {
        let days = match self {
            MinutePeriod::M1 => 2,
            MinutePeriod::M3 => 6,
            MinutePeriod::M5 => 10,
            MinutePeriod::M10 => 20,
            MinutePeriod::M15 => 29,
            MinutePeriod::M30 => 56,
            MinutePeriod::M60 => 111,
        };
        MinuteRetention { days, bars: days * self.regular_bars_per_day() }
    }

    pub const fn regular_bars_per_day(self) -> u32 {
        match self {
            MinutePeriod::M1 => 381,
            MinutePeriod::M3 => 128,
            MinutePeriod::M5 => 77,
            MinutePeriod::M10 => 39,
            MinutePeriod::M15 => 27,
            MinutePeriod::M30 => 14,
            MinutePeriod::M60 => 7,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinuteRetention {
    pub days: u32,
    pub bars: u32,
}

pub(crate) fn is_minute(period: ScreenPeriod) -> bool {
    MinutePeriod::of(period).is_some()
}

pub(crate) fn minute_retention(period: ScreenPeriod) -> Option<MinuteRetention> {
    MinutePeriod::of(period).map(MinutePeriod::retention)
}

pub(crate) fn period_name(period: ScreenPeriod) -> &'static str {
    match period {
        ScreenPeriod::M1 => "1분봉",
        ScreenPeriod::M3 => "3분봉",
        ScreenPeriod::M5 => "5분봉",
        ScreenPeriod::M10 => "10분봉",
        ScreenPeriod::M15 => "15분봉",
        ScreenPeriod::M30 => "30분봉",
        ScreenPeriod::M60 => "60분봉",
        ScreenPeriod::Day => "일봉",
        ScreenPeriod::Week => "주봉",
        ScreenPeriod::Month => "월봉",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minute_periods_have_retention_and_calendar_periods_do_not() {
        for (idx, period) in MinutePeriod::ALL.into_iter().enumerate() {
            let screen = period.screen_period();
            assert!(is_minute(screen));
            assert_eq!(period.index(), idx);
            assert_eq!(MinutePeriod::of(screen), Some(period));
            assert_eq!(minute_retention(screen), Some(period.retention()));
            assert!(CalendarPeriod::of(screen).is_none());
        }
        for period in CalendarPeriod::ALL {
            let screen = period.screen_period();
            assert!(!is_minute(screen));
            assert!(minute_retention(screen).is_none());
            assert_eq!(CalendarPeriod::of(screen), Some(period));
            assert!(MinutePeriod::of(screen).is_none());
        }
    }

    #[test]
    fn regular_bars_per_day_matches_retention_ratio_and_krx_regular_buckets() {
        use std::collections::BTreeSet;

        for period in MinutePeriod::ALL {
            let retention = period.retention();
            assert_eq!(retention.bars % retention.days, 0, "{period:?}");
            assert_eq!(period.regular_bars_per_day(), retention.bars / retention.days, "{period:?}");

            let step = period.step();
            let buckets: BTreeSet<u16> = (0..1440_u16)
                .filter(|&minute| crate::shared_data::minute_closed::is_krx_regular_minute(minute))
                .map(|minute| minute - (minute % step))
                .collect();
            assert_eq!(period.regular_bars_per_day(), buckets.len() as u32, "{period:?}");
        }
    }
}
