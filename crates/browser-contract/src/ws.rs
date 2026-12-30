use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::chart::Bar;
use crate::common::{Period, SymbolCode, UnixSeconds, Venue};
use crate::orders::TradingFillNotice;
use crate::quotes::{BrokerDaySource, FeedExpected, FreshWallChange, MicroEvent, OfiSnapshot, Quote, ViState};
use crate::replay::{BookReplayCoverage, ReplayVenueScope};
use crate::system::{DaemonJudgment, KiwoomLinkStatus, MarketSourceStatus};

/// `/api/ws` 브라우저 → 서버. `sub`는 브라우저가 정하는 연결 안에서 유일한 문자열이다.
/// `venue` 규칙은 `GET /api/bars`와 같다(주식에서 빼면 combined, 지수에 주면 bad_request). 구독 하나의 `venue`는 체결(`trades`)과 호가(`book`)에만 쓰고, 나머지 종류는 통합이다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum ClientMessage {
    Subscribe {
        sub: String,
        symbol: SymbolCode,
        venue: Option<Venue>,
        period: Period,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(as = "Option<bool>", optional)]
        regular_hours: bool,
    },
    SubscribeFeed { sub: String, symbol: SymbolCode, kind: FeedKind, venue: Option<Venue> },
    Unsubscribe { sub: String },
    /// 지금 보이는 관심종목 목록 전체, 위에서부터. 받을 때마다 통째로 바꾼다. 빈 배열은 목록을 닫았다는 뜻이다.
    /// `venue`는 이 연결의 관심종목 시세 거래소 하나다. 없거나 null이면 통합이다. 같은 목록으로 거래소만 바꿔 다시 보내면
    /// 다음 시세부터 새 거래소 기준이고, 실시간 등록 집합은 바뀌지 않는다.
    Watch { symbols: Vec<SymbolCode>, venue: Option<Venue> },
    SubscribeWhales,
    UnsubscribeWhales,
}

/// `/api/ws` 서버 → 브라우저. `seq`는 (종목, 거래소, 봉 주기) 흐름마다 하나씩 늘어나는 번호다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum ServerMessage {
    Hello {
        #[ts(type = "1")]
        protocol: u8,
        server_time: UnixSeconds,
        status: ConnectionStatus,
    },
    Status { status: ConnectionStatus },
    /// 구독 응답. 실시간 한도로 거절되었다가 자리가 나면 같은 sub로 다시 온다.
    Subscribed {
        sub: String,
        #[ts(type = "number")]
        seq: u64,
        current: Option<Bar>,
    },
    SubError { sub: String, code: SubErrorCode },
    FeedSubscribed { sub: String, kind: FeedKind },
    FeedTrades {
        sub: String,
        #[ts(type = "number")]
        seq: u64,
        trades: Vec<FeedTrade>,
    },
    FeedBook { sub: String, book: FeedBook },
    FeedAfterHours { sub: String, totals: FeedAfterHoursTotals },
    FeedProgram { sub: String, row: FeedProgramRow },
    FeedBrokers { sub: String, brokers: FeedBrokers },
    FeedMicro { sub: String, event: MicroEvent },
    FeedFreshWall { sub: String, change: FreshWallChange },
    FeedOfi { sub: String, ofi: OfiSnapshot },
    FeedLink { sub: String, live: bool, at: UnixSeconds },
    /// 현재 봉 갱신. 구독 하나당 초당 최대 10회. 중간 값은 건너뛸 수 있다.
    Bar {
        sub: String,
        #[ts(type = "number")]
        seq: u64,
        bar: Bar,
    },
    /// 봉 확정. 연결이 살아 있는 동안 끝난 봉마다 순서대로 온다. 다음 체결이 없어도 봉이 끝나는 시각에 온다.
    /// `incomplete`가 없으면 완전한 봉이다. `incomplete`로 보낸 봉은 나중에 조회한 값으로,
    /// 같으면 `incomplete` 없는 `confirmed`를 다시 보내고 다르면 `reload{reason: "replaced"}`를 보낸다.
    /// 조회가 끝까지 실패하면 아무것도 더 보내지 않는다.
    Confirmed {
        sub: String,
        #[ts(type = "number")]
        seq: u64,
        bar: Bar,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(as = "Option<bool>", optional)]
        incomplete: bool,
    },
    /// 확정 봉이 서버 쪽에서 바뀌었다. 브라우저는 칸을 통째로 다시 만든다. `from`은 `daily_reset`이면 null이다.
    Reload {
        sub: String,
        #[ts(type = "number")]
        seq: u64,
        reason: ReloadReason,
        from: Option<UnixSeconds>,
    },
    /// 관심종목 현재가(`source: realtime`). `bar`와 같은 100ms 묶음으로 바뀐 종목만 온다. 종목마다 가장 새 값 하나다.
    /// `venue`는 그 시점에 이 연결이 `watch`로 요청한 거래소다. 한 메시지의 `quotes`는 모두 이 요청에서 만든 값이다.
    /// `watch`가 거래소를 바꾸면 그 전 요청으로 만든 값은 더 보내지 않지만 이미 나간 메시지는 `venue`로 가려낸다.
    Quotes { venue: Venue, quotes: Vec<Quote> },
    /// 이 연결의 관심종목 가운데 실시간 한도로 받지 못하는 종목, 목록 순서. 바뀔 때만 온다. 브라우저는 통째로 바꾼다.
    WatchLimited { symbols: Vec<SymbolCode> },
    KiwoomLink { status: KiwoomLinkStatus },
    MarketSource { status: MarketSourceStatus },
    CollectorDaemon { judgment: DaemonJudgment, at: UnixSeconds },
    TradingAccountChanged {
        account_ref: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        fill: Option<TradingFillNotice>,
    },
    ViSnapshot { states: Vec<ViState> },
    ViUpdate { state: ViState },
    WhaleSnapshot {
        events: Vec<WhaleEvent>,
        summaries: Vec<WhaleStockSummary>,
        watched_count: u32,
    },
    WhaleTick {
        event: WhaleEvent,
        summary: WhaleStockSummary,
        watched_count: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum WhaleSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleEvent {
    #[ts(type = "number")]
    pub id: u64,
    pub at: UnixSeconds,
    pub symbol: SymbolCode,
    pub side: WhaleSide,
    pub price: f64,
    #[ts(type = "number")]
    pub quantity: u64,
    #[ts(type = "number")]
    pub amount_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleTier {
    pub min_won: u32,
    pub buy_count: u32,
    pub sell_count: u32,
    #[ts(type = "number")]
    pub buy_won: i64,
    #[ts(type = "number")]
    pub sell_won: i64,
    pub last_at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WhaleStockSummary {
    pub symbol: SymbolCode,
    pub buy_count: u32,
    pub sell_count: u32,
    #[ts(type = "number")]
    pub buy_won: i64,
    #[ts(type = "number")]
    pub sell_won: i64,
    #[ts(type = "number")]
    pub net_won: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub max_buy_won: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub max_sell_won: i64,
    pub last_price: f64,
    pub last_at: UnixSeconds,
    #[serde(default)]
    pub tiers: Vec<WhaleTier>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FeedKind {
    Trades,
    Book,
    Program,
    Brokers,
    Micro,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedTrade {
    pub t: UnixSeconds,
    pub price: f64,
    #[ts(type = "number")]
    pub qty: i64,
    pub venue: Option<Venue>,
    pub strength: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub same_time_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub unsided: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBookLevel {
    pub price: f64,
    #[ts(type = "number")]
    pub qty: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBookRange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_ask: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub min_bid: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBook {
    pub t: UnixSeconds,
    pub asks: Vec<Option<FeedBookLevel>>,
    pub bids: Vec<Option<FeedBookLevel>>,
    #[ts(type = "number")]
    pub total_ask_qty: u64,
    #[ts(type = "number")]
    pub total_bid_qty: u64,
    pub expected: Option<FeedExpected>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub extracted_range: Option<FeedBookRange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedAfterHoursTotals {
    pub t: UnixSeconds,
    #[ts(type = "number")]
    pub ask_qty: u64,
    #[ts(type = "number")]
    pub bid_qty: u64,
}

pub use contract::gateway::AfterHoursSession;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AfterHoursClose {
    pub symbol: SymbolCode,
    pub date: String,
    pub session: AfterHoursSession,
    pub totals: Option<FeedAfterHoursTotals>,
}

/// 실시간 프로그램매매 한 줄. 수량은 주, 금액은 백만 원.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedProgramRow {
    pub t: UnixSeconds,
    pub price: Option<f64>,
    #[ts(type = "number")]
    pub sell_qty: u64,
    #[ts(type = "number")]
    pub sell_amount: u64,
    #[ts(type = "number")]
    pub buy_qty: u64,
    #[ts(type = "number")]
    pub buy_amount: u64,
    #[ts(type = "number")]
    pub net_qty: i64,
    #[ts(type = "number")]
    pub net_qty_change: i64,
    #[ts(type = "number")]
    pub net_amount: i64,
    #[ts(type = "number")]
    pub net_amount_change: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBroker {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub qty: u64,
    #[ts(type = "number")]
    pub qty_change: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBrokers {
    pub t: UnixSeconds,
    pub sells: Vec<FeedBroker>,
    pub buys: Vec<FeedBroker>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub foreign_est_net_qty: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[ts(type = "number")]
    pub foreign_est_net_change: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BrokerDay {
    pub symbol: SymbolCode,
    pub date: String,
    pub source: BrokerDaySource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub coverage: Option<BookReplayCoverage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_scope: Option<ReplayVenueScope>,
    pub snapshots: Vec<FeedBrokers>,
    #[ts(type = "[number, number][]")]
    pub gaps: Vec<[i64; 2]>,
    pub live: bool,
    pub cursor: String,
    pub reset: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BrokerDays {
    pub symbol: SymbolCode,
    pub days: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub archive_days: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SubErrorCode {
    BadRequest,
    UnknownSymbol,
    RealtimeLimit,
    KiwoomUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReloadReason {
    /// 실시간 연결이 끊겼던 구간을 조회로 메웠다.
    GapFilled,
    /// 실시간으로 만든 봉이 키움 값으로 교체되었다.
    Replaced,
    /// 매일 07:45에 시세 캐시를 모두 비우고 다시 받았다.
    DailyReset,
}

/// 키움 실시간 연결. `reconnecting`이면 `since`부터 현재 봉이 멈춰 있을 수 있다. `halted`는 운영자가 고쳐야 한다. `notConnected`는 사용자가 키움에 연결하지 않았거나 연결을 끊은 상태다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RealtimeState {
    Live,
    Reconnecting,
    Halted,
    NotConnected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConnectionStatus {
    pub realtime: RealtimeState,
    pub since: UnixSeconds,
    /// 끊긴 구간을 조회로 메우는 중.
    pub backfilling: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub market_closed_today: Option<bool>,
}
