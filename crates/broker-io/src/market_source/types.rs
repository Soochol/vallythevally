use std::num::NonZeroU64;

use domain::{KstDate, KstTime, StockCode, Venue, Volume};

use browser_contract::{self as api, ExcludeKind};
pub use kiwoom_core::market::bars::{PeriodBar, RegularCloseRow as RegularClose};
pub use kiwoom_core::market::quotes::{DaySummaryRow as DaySummary, StockFundamentals};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Priority {
    Order,
    /// 브라우저가 기다리는 요청: 봉 페이지, 서버를 켤 때의 종목 목록.
    Screen,
    ScreenBulk,
    /// 끊긴 구간 복구 같은 것(#4). #2에는 부르는 곳이 없다.
    Recovery,
    /// 07:45 종목 목록 갱신 같은 것. 앞의 둘이 비었을 때만 나간다.
    Background,
}

impl Priority {
    pub const fn continuation(self) -> Priority {
        match self {
            Priority::Screen => Priority::ScreenBulk,
            other => other,
        }
    }
}

/// 같은 요청 합치기의 범위. 범위가 다르면 내용이 같아도 합치지 않고 따로 보낸다.
/// `BarService`는 07:45 비우기마다 범위를 바꿔, 비우기 전 조회의 응답이 새 캐시에 들어가지 않게 한다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum MergeScope {
    #[default]
    Shared,
    Bars(u64),
    Summary(u64),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Cursor(String);

impl Cursor {
    pub fn new(s: impl Into<String>) -> Self {
        Cursor(s.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChartPage {
    /// 오름차순.
    pub bars: Vec<PeriodBar>,
    pub next: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TapePage<T> {
    pub rows: Vec<T>,
    pub skipped: u32,
    pub next: Option<Cursor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuoteRow {
    pub code: StockCode,
    pub venue: Venue,
    pub price_centi: u64,
    pub base_centi: u64,
    pub open_centi: Option<u64>,
    pub high_centi: Option<u64>,
    pub low_centi: Option<u64>,
    pub volume: Volume,
    /// 당일 누적 거래대금, 백만원. 없거나 읽지 못하면 None.
    pub traded_million_won: Option<u64>,
    pub at: KstTime,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OrderBookSnapshot {
    pub asks: Vec<api::OrderBookLevel>,
    pub bids: Vec<api::OrderBookLevel>,
    pub total_ask_quantity: u64,
    pub total_bid_quantity: u64,
    pub after_hours_ask_quantity: Option<u64>,
    pub after_hours_bid_quantity: Option<u64>,
    pub book_time: Option<String>,
    pub expected: Option<api::FeedExpected>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenerListing {
    pub code: StockCode,
    pub name: String,
    pub listed_on: Option<KstDate>,
    pub excludable_as: Vec<ExcludeKind>,
    pub market: api::Market,
    pub listed_shares: Option<NonZeroU64>,
}

#[cfg(test)]
mod tests {
    use super::Priority;

    #[test]
    fn continuation_downgrades_only_screen_to_screen_bulk() {
        assert_eq!(Priority::Order.continuation(), Priority::Order);
        assert_eq!(Priority::Screen.continuation(), Priority::ScreenBulk);
        assert_eq!(Priority::ScreenBulk.continuation(), Priority::ScreenBulk);
        assert_eq!(Priority::Recovery.continuation(), Priority::Recovery);
        assert_eq!(Priority::Background.continuation(), Priority::Background);
    }
}
