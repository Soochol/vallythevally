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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PeriodFamily {
    Calendar,
    Minute(u16),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MinuteRetention {
    pub(crate) days: u32,
    pub(crate) bars: u32,
}

pub(crate) fn period_family(period: ScreenPeriod) -> PeriodFamily {
    match period {
        ScreenPeriod::Day | ScreenPeriod::Week | ScreenPeriod::Month => PeriodFamily::Calendar,
        ScreenPeriod::M1 => PeriodFamily::Minute(1),
        ScreenPeriod::M3 => PeriodFamily::Minute(3),
        ScreenPeriod::M5 => PeriodFamily::Minute(5),
        ScreenPeriod::M10 => PeriodFamily::Minute(10),
        ScreenPeriod::M15 => PeriodFamily::Minute(15),
        ScreenPeriod::M30 => PeriodFamily::Minute(30),
        ScreenPeriod::M60 => PeriodFamily::Minute(60),
    }
}

pub(crate) fn is_minute(period: ScreenPeriod) -> bool {
    matches!(period_family(period), PeriodFamily::Minute(_))
}

pub(crate) fn minute_retention(period: ScreenPeriod) -> Option<MinuteRetention> {
    match period {
        ScreenPeriod::M1 => Some(MinuteRetention { days: 2, bars: 762 }),
        ScreenPeriod::M3 => Some(MinuteRetention { days: 6, bars: 768 }),
        ScreenPeriod::M5 => Some(MinuteRetention { days: 10, bars: 770 }),
        ScreenPeriod::M10 => Some(MinuteRetention { days: 20, bars: 780 }),
        ScreenPeriod::M15 => Some(MinuteRetention { days: 29, bars: 783 }),
        ScreenPeriod::M30 => Some(MinuteRetention { days: 56, bars: 784 }),
        ScreenPeriod::M60 => Some(MinuteRetention { days: 111, bars: 777 }),
        ScreenPeriod::Day | ScreenPeriod::Week | ScreenPeriod::Month => None,
    }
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
        for period in [ScreenPeriod::M1, ScreenPeriod::M3, ScreenPeriod::M5, ScreenPeriod::M10, ScreenPeriod::M15, ScreenPeriod::M30, ScreenPeriod::M60] {
            assert!(is_minute(period));
            assert!(minute_retention(period).is_some());
            assert!(CalendarPeriod::of(period).is_none());
        }
        for period in CalendarPeriod::ALL {
            let screen = period.screen_period();
            assert!(!is_minute(screen));
            assert!(minute_retention(screen).is_none());
            assert_eq!(CalendarPeriod::of(screen), Some(period));
        }
    }
}
