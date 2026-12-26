use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarTiming};
use domain::{KstDate, KstTime, TimeOfDay};
use serde::{Deserialize, Serialize};

const UNDECIDED_SORTS_AT_MINUTE: i64 = 9 * 60 + 30;
const THROUGH_SORTS_AT_MINUTE: i64 = 10 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketCalendarFeedId {
    YearlyTable,
    Rules,
    Bea,
    Census,
    Fed,
    Ecb,
    Offerings,
    EarningsKorea,
    EarningsUs,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCalendarFeed {
    pub id: MarketCalendarFeedId,
    pub received_at: i64,
    pub events: Vec<MarketCalendarEvent>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCalendarBody {
    pub feeds: Vec<MarketCalendarFeed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub us_earnings_asked_at: Option<i64>,
}

impl MarketCalendarBody {
    pub fn events(&self) -> Vec<MarketCalendarEvent> {
        let mut events: Vec<MarketCalendarEvent> = self.feeds.iter().flat_map(|feed| feed.events.iter().cloned()).collect();
        events.sort_by(|a, b| {
            (a.day.0, sort_minute(a), std::cmp::Reverse(a.importance), &a.name).cmp(&(b.day.0, sort_minute(b), std::cmp::Reverse(b.importance), &b.name))
        });
        events
    }
}

fn sort_minute(event: &MarketCalendarEvent) -> i64 {
    match event.timing {
        MarketCalendarTiming::AllDay => -1,
        MarketCalendarTiming::At { at } => minutes_from_day_start(event.day.0, at.0),
        MarketCalendarTiming::Undecided => UNDECIDED_SORTS_AT_MINUTE,
        MarketCalendarTiming::Through { .. } => THROUGH_SORTS_AT_MINUTE,
    }
}

fn minutes_from_day_start(day: KstDate, at: i64) -> i64 {
    (at - KstTime::from_kst_civil(day, TimeOfDay::MIDNIGHT).unix()) / 60
}
