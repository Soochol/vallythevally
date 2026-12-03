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

    pub fn retention(self) -> MinuteRetention {
        match self {
            MinutePeriod::M1 => MinuteRetention { days: 2, bars: 762 },
            MinutePeriod::M3 => MinuteRetention { days: 6, bars: 768 },
            MinutePeriod::M5 => MinuteRetention { days: 10, bars: 770 },
            MinutePeriod::M10 => MinuteRetention { days: 20, bars: 780 },
            MinutePeriod::M15 => MinuteRetention { days: 29, bars: 783 },
            MinutePeriod::M30 => MinuteRetention { days: 56, bars: 784 },
            MinutePeriod::M60 => MinuteRetention { days: 111, bars: 777 },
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
}
