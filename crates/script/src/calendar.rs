use crate::program::Period;

const KST_OFFSET_SECONDS: i64 = 9 * 3600;
const DAY_SECONDS: i64 = 86_400;
const EPOCH_DAYS: i64 = 719_468;

fn kst_seconds(t: f64) -> i64 {
    t.floor() as i64 + KST_OFFSET_SECONDS
}

pub(crate) fn kst_day(t: f64) -> i64 {
    kst_seconds(t).div_euclid(DAY_SECONDS)
}

pub fn day_number(t: f64) -> u32 {
    (kst_day(t) + EPOCH_DAYS) as u32
}

pub(crate) fn numbered_day(number: u32) -> i64 {
    i64::from(number) - EPOCH_DAYS
}

fn civil(day: i64) -> (i64, i64, i64) {
    let shifted = day + EPOCH_DAYS;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let from_march = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * from_march + 2) / 5 + 1;
    let month = if from_march < 10 { from_march + 3 } else { from_march - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

fn first_of_month(year: i64, month: i64) -> i64 {
    let (year, month) = (year + (month - 1).div_euclid(12), (month - 1).rem_euclid(12) + 1);
    let shifted = if month <= 2 { year - 1 } else { year };
    let era = shifted.div_euclid(400);
    let year_of_era = shifted.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - EPOCH_DAYS
}

pub(crate) fn kst_clock(t: f64) -> f64 {
    let second = kst_seconds(t).rem_euclid(DAY_SECONDS);
    let (year, month, day) = civil(kst_day(t));
    ((((year * 100 + month) * 100 + day) * 100 + second / 3600) * 100 + second % 3600 / 60) as f64
}

fn monday(day: i64) -> i64 {
    day - (day + 3).rem_euclid(7)
}

pub(crate) fn next_start(period: Period, day: i64) -> i64 {
    let (year, month, _) = civil(day);
    match period {
        Period::Week => monday(day) + 7,
        Period::Month => first_of_month(year, month + 1),
        Period::Quarter => first_of_month(year, (month - 1) / 3 * 3 + 4),
        Period::Year => first_of_month(year + 1, 1),
        Period::Day | Period::Minute1 | Period::Minute3 | Period::Minute5 | Period::Minute10 | Period::Minute15 | Period::Minute30 | Period::Minute60 => day + 1,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChartBase {
    Minute(u32),
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

impl ChartBase {
    pub fn from_code(code: &str) -> Option<ChartBase> {
        if let Some(minutes) = code.strip_suffix('m').and_then(|minutes| minutes.parse::<u32>().ok()).filter(|&n| n > 0) {
            return Some(ChartBase::Minute(minutes));
        }
        Some(match code {
            "D" | "1D" => ChartBase::Day,
            "W" | "1W" => ChartBase::Week,
            "M" | "1M" => ChartBase::Month,
            "Q" | "1Q" => ChartBase::Quarter,
            "Y" | "1Y" => ChartBase::Year,
            _ => return None,
        })
    }

    pub(crate) fn korean(self) -> &'static str {
        match self {
            ChartBase::Minute(_) => "분봉",
            ChartBase::Day => "일봉",
            ChartBase::Week => "주봉",
            ChartBase::Month => "월봉",
            ChartBase::Quarter => "분기봉",
            ChartBase::Year => "년봉",
        }
    }

    fn period(self) -> Option<Period> {
        match self {
            ChartBase::Minute(_) => None,
            ChartBase::Day => Some(Period::Day),
            ChartBase::Week => Some(Period::Week),
            ChartBase::Month => Some(Period::Month),
            ChartBase::Quarter => Some(Period::Quarter),
            ChartBase::Year => Some(Period::Year),
        }
    }

    pub(crate) fn last_day(self, day: i64) -> i64 {
        match self.period() {
            None | Some(Period::Day) => day,
            Some(Period::Week) => monday(day) + 4,
            Some(period) => next_start(period, day) - 1,
        }
    }

    pub(crate) fn shorter_than(self, higher: Period) -> bool {
        let rank = |period: Period| Period::ALL.iter().position(|p| *p == period);
        self.period().is_none_or(|own| rank(own) < rank(higher))
    }
}
