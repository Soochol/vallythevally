use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use domain::{KstDate, Weekday};

use super::zone::{Zone, at, is_weekend, nth_weekday};
use crate::calendar::{Calendar, Day, Verdict};

const KRX: &str = "한국거래소";

pub struct KoreanMarket {
    calendar: Calendar,
}

impl KoreanMarket {
    pub fn new(calendar: Calendar) -> KoreanMarket {
        KoreanMarket { calendar }
    }

    fn is_closed(&self, day: KstDate) -> bool {
        calendar_day(day).is_none_or(|day| self.calendar.judge(day).verdict == Verdict::Closed)
    }

    fn closure_name(&self, day: KstDate) -> String {
        let holiday = calendar_day(day).and_then(|day| self.calendar.holiday_name(day));
        match holiday {
            Some("1월1일") => "휴장 (신정)".to_owned(),
            Some("기독탄신일") => "휴장 (성탄절)".to_owned(),
            Some(name) => match name.strip_prefix("대체공휴일(").and_then(|rest| rest.strip_suffix(')')) {
                Some(original) => format!("휴장 ({original} 대체휴일)"),
                None => format!("휴장 ({name})"),
            },
            None if day.month() == 12 => "휴장 (연말)".to_owned(),
            None => "휴장".to_owned(),
        }
    }
}

fn calendar_day(day: KstDate) -> Option<Day> {
    Day::from_ymd(u16::try_from(day.year()).ok()?, day.month(), day.day())
}

fn first_open(mut day: KstDate, step: i64, closed: impl Fn(KstDate) -> bool) -> KstDate {
    while closed(day) {
        day = day.add_days(step);
    }
    day
}

fn is_quarterly(month: u8) -> bool {
    month.is_multiple_of(3)
}

fn previous_month(month: u8) -> u8 {
    if month == 1 { 12 } else { month - 1 }
}

fn expected(day: KstDate, timing: MarketCalendarTiming, region: MarketCalendarRegion, kind: MarketCalendarKind, importance: MarketCalendarImportance, name: String, source: &str) -> MarketCalendarEvent {
    MarketCalendarEvent { day: ContractDate(day), timing, region, kind, importance, name, expected: true, source: source.to_owned(), market_cap_million_won: None }
}

pub fn rule_events(first: KstDate, last: KstDate, korea: &KoreanMarket, us_closures: &[KstDate]) -> Vec<MarketCalendarEvent> {
    let us_closed = |day: KstDate| is_weekend(day) || us_closures.contains(&day);
    let mut events = Vec::new();
    let (mut year, mut month) = (first.year(), first.month());
    while (year, month) <= (last.year(), last.month()) {
        push_month(&mut events, year, month, korea, &us_closed);
        (year, month) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    }
    let mut day = first;
    while day <= last {
        if !is_weekend(day) && korea.is_closed(day) {
            events.push(MarketCalendarEvent {
                expected: false,
                ..expected(day, MarketCalendarTiming::AllDay, MarketCalendarRegion::Korea, MarketCalendarKind::Closure, MarketCalendarImportance::Normal, korea.closure_name(day), KRX)
            });
        }
        if day.weekday() == Weekday::Thu {
            let release = first_open(day, -1, us_closed);
            events.push(expected(release, at(Zone::NewYork.time(release, 8, 30)), MarketCalendarRegion::Us, MarketCalendarKind::Indicator, MarketCalendarImportance::Low, "신규 실업수당".to_owned(), "미국 노동부"));
        }
        day = day.add_days(1);
    }
    events.retain(|event| (first..=last).contains(&event.day.0));
    events
}

fn push_month(events: &mut Vec<MarketCalendarEvent>, year: i32, month: u8, korea: &KoreanMarket, us_closed: &impl Fn(KstDate) -> bool) {
    use MarketCalendarImportance::{High, Low, Normal};
    use MarketCalendarKind::{Closure, Indicator, Rate};
    use MarketCalendarRegion::{China, Korea, Us};

    let date = |day| KstDate::new(year, month, day).expect("모든 달에 있는 날짜");
    let quarterly = is_quarterly(month);
    let expiry_name = if quarterly { "선물·옵션 동시 만기" } else { "옵션 만기" };

    let korean_expiry = first_open(nth_weekday(year, month, Weekday::Thu, 2), -1, |day| korea.is_closed(day));
    events.push(expected(korean_expiry, at(Zone::Kst.time(korean_expiry, 15, 20)), Korea, Closure, if quarterly { High } else { Normal }, expiry_name.to_owned(), KRX));

    let us_expiry = first_open(nth_weekday(year, month, Weekday::Fri, 3), -1, us_closed);
    let us_close = Zone::NewYork.time(us_expiry, 16, 0);
    events.push(expected(us_close.kst_date(), at(us_close), Us, Closure, if quarterly { Normal } else { Low }, expiry_name.to_owned(), "미국 옵션청산공사"));

    events.push(expected(date(1), MarketCalendarTiming::Undecided, Korea, Indicator, Normal, format!("{}월 수출입", previous_month(month)), "산업통상부"));
    for (day, span) in [(11, "1~10일 수출입"), (21, "1~20일 수출입")] {
        let release = first_open(date(day), 1, |day| korea.is_closed(day));
        events.push(expected(release, MarketCalendarTiming::Undecided, Korea, Indicator, Normal, span.to_owned(), "관세청"));
    }

    let prime_rate = first_open(date(20), 1, is_weekend);
    events.push(expected(prime_rate, at(Zone::Kst.time(prime_rate, 10, 0)), China, Rate, Normal, "대출우대금리".to_owned(), "중국 인민은행"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::{CachedHolidaysOnly, cache_path, CALENDAR_DIR};
    use market_time::kst;
    use server::config::Secret;

    fn d(m: u8, day: u8) -> KstDate {
        KstDate::new(2027, m, day).unwrap()
    }

    async fn korea() -> KoreanMarket {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(CALENDAR_DIR);
        std::fs::create_dir_all(&folder).unwrap();
        let now = kst(d(1, 4), 9, 0, 0).unix() * 1000;
        for (year, holidays) in [(2026, serde_json::json!([{"date": 20261225, "name": "기독탄신일"}])), (2027, serde_json::json!([{"date": 20270101, "name": "1월1일"}, {"date": 20270209, "name": "대체공휴일(설날)"}, {"date": 20270513, "name": "부처님오신날"}]))] {
            std::fs::write(cache_path(&folder, year), serde_json::json!({"version": 1, "year": year, "fetched_at_unix_ms": now, "holidays": holidays}).to_string()).unwrap();
        }
        KoreanMarket::new(Calendar::load(dir.path(), &CachedHolidaysOnly, &Secret::new(String::new()), now).await)
    }

    fn find(events: &[MarketCalendarEvent], region: MarketCalendarRegion, name: &str) -> Vec<(KstDate, MarketCalendarTiming)> {
        events.iter().filter(|event| event.region == region && event.name == name).map(|event| (event.day.0, event.timing)).collect()
    }

    #[tokio::test]
    async fn expiries_and_releases_move_off_closed_days() {
        let events = rule_events(d(5, 1), d(6, 30), &korea().await, &[d(5, 31), d(6, 18)]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "옵션 만기"), [(d(5, 12), at(kst(d(5, 12), 15, 20, 0)))]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "선물·옵션 동시 만기"), [(d(6, 10), at(kst(d(6, 10), 15, 20, 0)))]);
        assert_eq!(find(&events, MarketCalendarRegion::Us, "선물·옵션 동시 만기"), [(d(6, 18), at(kst(d(6, 18), 5, 0, 0)))]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "휴장 (부처님오신날)"), [(d(5, 13), MarketCalendarTiming::AllDay)]);
        assert!(events.iter().filter(|event| !event.name.starts_with("휴장")).all(|event| event.expected));
    }

    #[tokio::test]
    async fn closures_are_named_for_people_and_weekends_shift_forward() {
        let events = rule_events(d(1, 1), d(2, 28), &korea().await, &[d(1, 1), d(1, 18)]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "휴장 (신정)"), [(d(1, 1), MarketCalendarTiming::AllDay)]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "휴장 (설날 대체휴일)").len(), 1);
        assert_eq!(find(&events, MarketCalendarRegion::China, "대출우대금리").iter().map(|(day, _)| *day).collect::<Vec<_>>(), [d(1, 20), d(2, 22)]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "1~20일 수출입").iter().map(|(day, _)| *day).collect::<Vec<_>>(), [d(1, 21), d(2, 22)]);
        assert_eq!(find(&events, MarketCalendarRegion::Korea, "12월 수출입"), [(d(1, 1), MarketCalendarTiming::Undecided)]);
    }
}
