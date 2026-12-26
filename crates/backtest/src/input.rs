use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Date {
    ymd: u32,
    minute: u16,
}

impl Date {
    pub fn from_ymd(year: u32, month: u32, day: u32) -> Option<Date> {
        let leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
        let days = match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 if leap => 29,
            2 => 28,
            _ => return None,
        };
        ((1..=9999).contains(&year) && (1..=days).contains(&day)).then_some(Date { ymd: year * 10_000 + month * 100 + day, minute: 0 })
    }

    pub fn from_unix_kst(seconds: i64) -> Option<Date> {
        let local = seconds.checked_add(9 * 3600)?;
        let days = local.div_euclid(86_400);
        let minute = (local.rem_euclid(86_400) / 60) as u16;
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        Date::from_ymd(u32::try_from(year).ok()?, month as u32, day as u32)?.at_minute(minute)
    }

    pub fn at_minute(self, minute_of_day: u16) -> Option<Date> {
        (minute_of_day < 24 * 60).then_some(Date { minute: minute_of_day, ..self })
    }

    pub fn minute_of_day(self) -> u16 {
        self.minute
    }

    pub fn day_only(self) -> Date {
        Date { minute: 0, ..self }
    }

    pub fn parse(text: &str) -> Option<Date> {
        let mut parts = text.split('-').map(|p| p.parse::<u32>().ok());
        let (Some(Some(y)), Some(Some(m)), Some(Some(d)), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else { return None };
        Date::from_ymd(y, m, d)
    }

    pub fn year(self) -> u32 {
        self.ymd / 10_000
    }

    pub fn month(self) -> u32 {
        self.ymd / 100 % 100
    }

    pub fn day(self) -> u32 {
        self.ymd % 100
    }

    pub fn ordinal(self) -> i64 {
        let (y, m, d) = (i64::from(self.year()), i64::from(self.month()), i64::from(self.day()));
        let y = if m <= 2 { y - 1 } else { y };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let mp = (m + 9) % 12;
        let doy = (153 * mp + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe - 719_468
    }
}

impl fmt::Display for Date {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04}-{:02}-{:02}", self.year(), self.month(), self.day())?;
        if self.minute > 0 {
            write!(f, " {:02}:{:02}", self.minute / 60, self.minute % 60)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Stock<'a> {
    pub code: &'a str,
    pub days: &'a [u32],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub value: &'a [f64],
    pub market: Option<script::exec::MarketColumns<'a>>,
    pub blocked: Option<&'a [bool]>,
    pub day_numbers: Option<&'a [u32]>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum InputError {
    CalendarNotAscending { index: usize },
    LengthMismatch { code: String },
    DaysNotAscending { code: String, index: usize },
    DayOutsideCalendar { code: String, day: u32 },
    BadPrice { code: String, index: usize },
}

impl fmt::Display for InputError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            InputError::CalendarNotAscending { index } => write!(f, "기준 달력이 오름차순이 아닙니다: {index}번째"),
            InputError::LengthMismatch { code } => write!(f, "{code}: 봉 열의 길이가 서로 다릅니다."),
            InputError::DaysNotAscending { code, index } => write!(f, "{code}: 봉 날짜가 오름차순이 아닙니다: {index}번째"),
            InputError::DayOutsideCalendar { code, day } => write!(f, "{code}: 봉 날짜 번호 {day}{} 기준 달력 밖입니다.", josa::particle(&day.to_string(), "이", "가")),
            InputError::BadPrice { code, index } => write!(f, "{code}: {index}번째 봉의 가격이 양수가 아닙니다."),
        }
    }
}

impl std::error::Error for InputError {}

pub trait PriceBars {
    fn code(&self) -> &str;
    fn days(&self) -> &[u32];
    fn open(&self, i: usize) -> f64;
    fn high(&self, i: usize) -> f64;
    fn low(&self, i: usize) -> f64;
    fn close(&self, i: usize) -> f64;
    fn volume(&self, i: usize) -> f64;
    fn sale_taxed(&self) -> bool {
        true
    }
    fn board(&self) -> crate::tick::Board {
        crate::tick::Board::Kospi
    }
    fn blocked(&self, _i: usize) -> bool {
        false
    }
}

impl PriceBars for Stock<'_> {
    fn code(&self) -> &str {
        self.code
    }

    fn days(&self) -> &[u32] {
        self.days
    }

    fn open(&self, i: usize) -> f64 {
        self.open[i]
    }

    fn high(&self, i: usize) -> f64 {
        self.high[i]
    }

    fn low(&self, i: usize) -> f64 {
        self.low[i]
    }

    fn close(&self, i: usize) -> f64 {
        self.close[i]
    }

    fn volume(&self, i: usize) -> f64 {
        self.volume[i]
    }

    fn blocked(&self, i: usize) -> bool {
        self.blocked.is_some_and(|b| b.get(i).copied().unwrap_or(false))
    }
}

impl Stock<'_> {
    pub fn validate(&self, calendar_len: usize) -> Result<(), InputError> {
        let code = self.code.to_string();
        let n = self.days.len();
        if [self.open, self.high, self.low, self.close, self.volume, self.value].iter().any(|c| c.len() != n) {
            return Err(InputError::LengthMismatch { code });
        }
        for i in 0..n {
            if i > 0 && self.days[i] <= self.days[i - 1] {
                return Err(InputError::DaysNotAscending { code, index: i });
            }
            if self.days[i] as usize >= calendar_len {
                return Err(InputError::DayOutsideCalendar { code, day: self.days[i] });
            }
            if [self.open[i], self.high[i], self.low[i], self.close[i]].iter().any(|p| !(p.is_finite() && *p > 0.0)) {
                return Err(InputError::BadPrice { code, index: i });
            }
        }
        Ok(())
    }
}

pub(crate) fn validate_calendar(calendar: &[Date]) -> Result<(), InputError> {
    match calendar.windows(2).position(|w| w[1] <= w[0]) {
        Some(index) => Err(InputError::CalendarNotAscending { index: index + 1 }),
        None => Ok(()),
    }
}
