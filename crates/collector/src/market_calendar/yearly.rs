use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use domain::KstDate;
use serde::de::DeserializeOwned;

use super::zone::{Zone, at};

const YEARLY_TABLE: &str = include_str!("yearly.tsv");

pub fn yearly_events() -> Vec<MarketCalendarEvent> {
    YEARLY_TABLE.lines().map(|line| parse_line(line).unwrap_or_else(|| panic!("연간 일정표 줄이 올바르지 않습니다: {line}"))).collect()
}

fn parse_line(line: &str) -> Option<MarketCalendarEvent> {
    let [day, timing, region, kind, importance, name, source] = line.split('\t').collect::<Vec<_>>().try_into().ok()?;
    let day = KstDate::parse_yyyymmdd(&day.replace('-', ""))?;
    Some(MarketCalendarEvent {
        day: ContractDate(day),
        timing: match timing {
            "all-day" => MarketCalendarTiming::AllDay,
            "undecided" => MarketCalendarTiming::Undecided,
            clock => {
                let (hour, minute) = clock.split_once(':')?;
                at(Zone::Kst.time(day, hour.parse().ok()?, minute.parse().ok()?))
            }
        },
        region: word::<MarketCalendarRegion>(region)?,
        kind: word::<MarketCalendarKind>(kind)?,
        importance: word::<MarketCalendarImportance>(importance)?,
        name: name.to_owned(),
        expected: false,
        source: source.to_owned(),
        market_cap_million_won: None,
    })
}

fn word<T: DeserializeOwned>(text: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(text.to_owned())).ok()
}

pub fn us_market_closures(events: &[MarketCalendarEvent]) -> Vec<KstDate> {
    events
        .iter()
        .filter(|event| event.region == MarketCalendarRegion::Us && event.kind == MarketCalendarKind::Closure && event.timing == MarketCalendarTiming::AllDay)
        .map(|event| event.day.0)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use market_time::kst;

    fn on(events: &[MarketCalendarEvent], y: i32, m: u8, d: u8) -> Vec<(String, MarketCalendarTiming)> {
        events.iter().filter(|event| event.day.0 == KstDate::new(y, m, d).unwrap()).map(|event| (event.name.clone(), event.timing)).collect()
    }

    #[test]
    fn every_line_parses_and_official_dates_are_in_korean_time() {
        let events = yearly_events();
        let day = |d| KstDate::new(2027, 1, d).unwrap();
        assert_eq!(on(&events, 2027, 1, 14), [("금통위 기준금리".to_owned(), MarketCalendarTiming::Undecided), ("12월 생산자물가".to_owned(), at(kst(day(14), 22, 30, 0)))].into_iter().rev().collect::<Vec<_>>());
        assert!(on(&events, 2027, 1, 13).contains(&("12월 소비자물가".to_owned(), at(kst(day(13), 22, 30, 0)))));
        assert!(on(&events, 2027, 6, 10).contains(&("5월 소비자물가".to_owned(), at(kst(KstDate::new(2027, 6, 10).unwrap(), 21, 30, 0)))));
        assert!(us_market_closures(&events).contains(&KstDate::new(2027, 6, 18).unwrap()));
    }
}
