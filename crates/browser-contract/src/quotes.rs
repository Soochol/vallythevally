use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode, UnixSeconds, Venue};
use crate::replay::BookReplayCoverage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ViMarket {
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ViDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ViState {
    pub symbol: SymbolCode,
    pub market: ViMarket,
    pub active: bool,
    pub direction: Option<ViDirection>,
    pub trigger_price: Option<f64>,
    pub base: Option<f64>,
    pub triggered_at: Option<UnixSeconds>,
    pub released_at: Option<UnixSeconds>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MicroSide {
    Ask,
    Bid,
}

impl From<domain::MicroSide> for MicroSide {
    fn from(side: domain::MicroSide) -> Self {
        match side {
            domain::MicroSide::Ask => MicroSide::Ask,
            domain::MicroSide::Bid => MicroSide::Bid,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MicroEventKind {
    SpoofCancel,
    IcebergAbsorb,
}

impl From<domain::MicroEventKind> for MicroEventKind {
    fn from(kind: domain::MicroEventKind) -> Self {
        match kind {
            domain::MicroEventKind::SpoofCancel => MicroEventKind::SpoofCancel,
            domain::MicroEventKind::IcebergAbsorb => MicroEventKind::IcebergAbsorb,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MicroEvent {
    #[ts(type = "number")]
    pub recv_ms: i64,
    pub kind: MicroEventKind,
    pub side: MicroSide,
    #[ts(type = "number")]
    pub price_won: u64,
    #[ts(type = "number")]
    pub cancelled_or_absorbed_qty: u64,
    #[ts(type = "number")]
    pub displayed_qty: u64,
    #[ts(type = "number")]
    pub executed_qty: u64,
    pub ratio_bps: u32,
}

impl From<domain::MicroEvent> for MicroEvent {
    fn from(event: domain::MicroEvent) -> Self {
        Self {
            recv_ms: event.recv_ms,
            kind: event.kind.into(),
            side: event.side.into(),
            price_won: event.price_won,
            cancelled_or_absorbed_qty: event.cancelled_or_absorbed_qty,
            displayed_qty: event.displayed_qty,
            executed_qty: event.executed_qty,
            ratio_bps: event.ratio_bps,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OfiSnapshot {
    #[ts(type = "number")]
    pub recv_ms: i64,
    pub buy_pressure_pct: u8,
    #[ts(type = "number")]
    pub ofi_qty: i64,
    pub tape_speed_ratio_bps: u32,
}

impl From<domain::OfiSnapshot> for OfiSnapshot {
    fn from(ofi: domain::OfiSnapshot) -> Self {
        Self {
            recv_ms: ofi.recv_ms,
            buy_pressure_pct: ofi.buy_pressure_pct,
            ofi_qty: ofi.ofi_qty,
            tape_speed_ratio_bps: ofi.tape_speed_ratio_bps,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FreshWall {
    pub id: u32,
    pub side: MicroSide,
    #[ts(type = "number")]
    pub low_won: u64,
    #[ts(type = "number")]
    pub high_won: u64,
    #[ts(type = "number")]
    pub born_ms: i64,
    #[ts(type = "number")]
    pub added_from_ms: i64,
    #[ts(type = "number")]
    pub added_to_ms: i64,
    #[ts(type = "number")]
    pub qty: u64,
    #[ts(type = "number")]
    pub peak_qty: u64,
    #[ts(type = "number")]
    pub level_median_qty: u64,
}

impl From<domain::FreshWall> for FreshWall {
    fn from(wall: domain::FreshWall) -> Self {
        Self {
            id: wall.id,
            side: wall.side.into(),
            low_won: wall.low_won,
            high_won: wall.high_won,
            born_ms: wall.born_ms,
            added_from_ms: wall.added_from_ms,
            added_to_ms: wall.added_to_ms,
            qty: wall.qty,
            peak_qty: wall.peak_qty,
            level_median_qty: wall.level_median_qty,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FreshWallChangeKind {
    Appeared,
    Changed,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FreshWallChange {
    #[ts(type = "number")]
    pub recv_ms: i64,
    pub kind: FreshWallChangeKind,
    pub wall: FreshWall,
}

impl FreshWallChange {
    pub fn from_domain(recv_ms: i64, change: domain::FreshWallChange) -> Self {
        let (recv_ms, kind, wall) = match change {
            domain::FreshWallChange::Appeared(wall) => (recv_ms, FreshWallChangeKind::Appeared, wall),
            domain::FreshWallChange::Changed(wall) => (recv_ms, FreshWallChangeKind::Changed, wall),
            domain::FreshWallChange::Ended { wall, ended_ms } => (ended_ms, FreshWallChangeKind::Ended, wall),
        };
        Self { recv_ms, kind, wall: wall.into() }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FreshWallPoint {
    #[ts(type = "number")]
    pub recv_ms: i64,
    #[ts(type = "number")]
    pub qty: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FreshWallSpan {
    pub wall: FreshWall,
    #[ts(type = "number | null")]
    pub ended_ms: Option<i64>,
    pub points: Vec<FreshWallPoint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FreshWallsPage {
    pub symbol: SymbolCode,
    pub date: String,
    pub source: BrokerDaySource,
    #[ts(type = "number")]
    pub window_ms: i64,
    pub walls: Vec<FreshWallSpan>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedExpected {
    pub price: f64,
    #[ts(type = "number")]
    pub qty: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BrokerDaySource {
    Store,
    Flow,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MicroEventsPage {
    pub symbol: SymbolCode,
    pub date: String,
    pub source: BrokerDaySource,
    pub events: Vec<MicroEvent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum QuoteSource {
    Realtime,
    Polled,
    Expected,
}

/// `GET /api/quotes?symbols=005930,IDX:001&venue=krx` → `Quote[]`.
/// 주식은 `venue`(`combined` 기본, `krx`, `nxt`)의 시세(ka10095), 지수는 지수 일봉의 최신 페이지에서 만든다.
/// 값을 얻지 못한 종목(없는 코드, 빈 행)은 응답에서 빠진다. 순서는 요청 순서다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Quote {
    pub symbol: SymbolCode,
    pub price: f64,
    /// 현재가 − 기준가. 부호 있음.
    pub change: f64,
    /// %, 부호 있음.
    pub change_rate: f64,
    /// 당일 누적.
    #[ts(type = "number")]
    pub volume: u64,
    pub t: UnixSeconds,
    pub source: QuoteSource,
    /// 이 값을 만든 거래소. 요청이 NXT인데 그 종목이 NXT에서 거래되지 않으면 요청과 달리 통합이다. 지수면 null.
    pub venue: Option<Venue>,
    /// 당일 누적 거래대금, 백만원(ka10095 `trde_prica`). REST 주식 시세에만 있고 지수와 실시간 프레임에는 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub traded_million_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub open: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub high: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub low: Option<f64>,
}

/// `GET /api/symbols/:code/day-summary?venue=krx` → 주식 한 종목의 당일 요약(ka10095 한 행). 지수는 400 `bad_request`.
/// `venue`는 `combined`(기본), `krx`, `nxt`다. 요청이 NXT인데 그 종목이 NXT에서 거래되지 않으면 통합으로 묻고 `venue`에 통합이 온다.
/// 장 전처럼 키움이 0이나 빈 값을 준 항목과 행이 없는 종목의 모든 항목은 null이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolDaySummary {
    pub symbol: SymbolCode,
    pub venue: Venue,
    pub price: Option<f64>,
    /// 전일 종가(ka10095 기준가), 원.
    pub previous_close: Option<f64>,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    /// 당일 누적.
    #[ts(type = "number | null")]
    pub volume: Option<u64>,
    /// 당일 누적 거래대금, 원.
    #[ts(type = "number | null")]
    pub trade_value_won: Option<u64>,
    pub t: Option<UnixSeconds>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolKrxClose {
    pub symbol: SymbolCode,
    pub date: Option<KstDate>,
    pub price: Option<f64>,
}

impl SymbolKrxClose {
    pub fn empty(code: domain::StockCode) -> Self {
        SymbolKrxClose { symbol: SymbolCode(domain::Symbol::Stock(code).as_wire()), date: None, price: None }
    }
}

/// `GET /api/symbols/:code/fundamentals` → 주식의 기본 정보(ka10001, 통합 시세). 지수는 400 `bad_request`.
/// 키움이 값을 주지 않은 항목은 null이다. ETF·우선주는 PER·PBR·ROE·EPS·BPS가, 적자 종목은 PER가 null이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Fundamentals {
    pub symbol: SymbolCode,
    /// 원.
    #[ts(type = "number | null")]
    pub market_cap: Option<u64>,
    /// 주.
    #[ts(type = "number | null")]
    pub listed_shares: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub floating_shares: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub floating_rate: Option<f64>,
    /// 배.
    pub per: Option<f64>,
    /// 배.
    pub pbr: Option<f64>,
    /// %. 적자면 음수.
    pub roe: Option<f64>,
    /// 원. 적자면 음수.
    #[ts(type = "number | null")]
    pub eps: Option<i64>,
    /// 원.
    #[ts(type = "number | null")]
    pub bps: Option<i64>,
    /// %. 외국인 보유 한도 대비 보유 비율.
    pub foreign_exhaustion_rate: Option<f64>,
    pub credit_rate: Option<f64>,
    /// 최근 250관측일 최고가(원).
    #[ts(type = "number | null")]
    pub high52w: Option<u64>,
    /// 최근 250관측일 최저가(원).
    #[ts(type = "number | null")]
    pub low52w: Option<u64>,
    /// 오늘의 상한가(원).
    #[ts(type = "number | null")]
    pub upper_limit: Option<u64>,
    /// 오늘의 하한가(원).
    #[ts(type = "number | null")]
    pub lower_limit: Option<u64>,
}

/// 호가 한 단. 가격은 원, 잔량은 주.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderBookLevel {
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub quantity: u64,
}

/// `GET /api/symbols/:code/order-book?venue=` → ka10004의 10호가. `venue`는 `combined`(기본)·`krx`·`nxt`다. NXT에서 거래되지 않는 종목은 어느 값이든 통합 호가다. 지수는 400 `bad_request`.
/// 매도·매수 모두 1호가부터 순서대로이고, 키움이 가격을 주지 않은 단은 빠진다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OrderBook {
    pub symbol: SymbolCode,
    pub asks: Vec<OrderBookLevel>,
    pub bids: Vec<OrderBookLevel>,
    #[ts(type = "number")]
    pub total_ask_quantity: u64,
    #[ts(type = "number")]
    pub total_bid_quantity: u64,
    #[ts(type = "number | null")]
    pub after_hours_ask_quantity: Option<u64>,
    #[ts(type = "number | null")]
    pub after_hours_bid_quantity: Option<u64>,
    /// 호가 기준 시각 `HH:MM:SS`(KST). 키움은 날짜를 주지 않는다. 없으면 null.
    pub book_time: Option<String>,
    #[serde(default)]
    pub expected: Option<FeedExpected>,
}

/// 체결 한 건. 수량의 부호가 방향이다(+ 매수 체결, - 매도 체결). `unsided`면 단일가처럼 방향이 없는 체결이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradePrint {
    /// 체결 시각 `HH:MM:SS`(KST).
    pub time: String,
    #[ts(type = "number")]
    pub price: u64,
    #[ts(type = "number")]
    pub quantity: i64,
    /// 그 체결이 난 거래소. 키움이 행에 적지 않았으면 null.
    pub exchange: Option<Venue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub strength: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub unsided: bool,
}

/// `GET /api/symbols/:code/trades?venue=&limit=` → 당일 체결(ka10003), 최근부터. 지수는 400 `bad_request`.
/// `venue`는 combined·krx·nxt이고 기본은 combined다. 요청이 nxt인데 그 종목이 NXT에서 거래되지 않으면 combined로 묻고
/// 응답의 `venue`가 그 사실을 알린다. `limit`는 기본 200, 최대 500이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradeTape {
    pub symbol: SymbolCode,
    /// 실제로 물은 거래소.
    pub venue: Venue,
    pub trades: Vec<TradePrint>,
    /// 읽지 못해 뺀 행 수.
    pub skipped_rows: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_until_sec: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TradeTapeOlderSource {
    Collected,
    Api,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradeTapeOlder {
    pub symbol: SymbolCode,
    pub venue: Venue,
    pub coverage: BookReplayCoverage,
    pub trades: Vec<TradePrint>,
    pub next_until_sec: Option<u32>,
    #[ts(type = "[number, number][]")]
    pub gaps: Vec<[i64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<TradeTapeOlderSource>,
}

/// 프로그램매매 한 시점(통합). 수량은 주, 금액은 원. 매수·매도는 당일 누적이고 순매수는 부호가 방향이다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProgramTradePoint {
    /// `HH:MM:SS`(KST).
    pub time: String,
    #[ts(type = "number | null")]
    pub price: Option<u64>,
    #[ts(type = "number")]
    pub buy_quantity: u64,
    #[ts(type = "number")]
    pub sell_quantity: u64,
    #[ts(type = "number")]
    pub net_quantity: i64,
    #[ts(type = "number")]
    pub buy_amount: i64,
    #[ts(type = "number")]
    pub sell_amount: i64,
    #[ts(type = "number")]
    pub net_amount: i64,
}

/// `GET /api/symbols/:code/program-trades` → 당일 프로그램매매 시간대(ka90008, 통합), 키움이 주는 순서대로.
/// 지수는 400 `bad_request`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProgramTradeTimeline {
    pub symbol: SymbolCode,
    pub points: Vec<ProgramTradePoint>,
    /// 읽지 못해 뺀 행 수.
    pub skipped_rows: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub truncated: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexFutures {
    Kospi200,
    Kosdaq150,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomTheme {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub stock_count: u64,
    pub change_rate: f64,
    pub period_return: f64,
    #[ts(type = "number")]
    pub rising: u64,
    #[ts(type = "number")]
    pub falling: u64,
    pub leaders: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomThemeList {
    pub period_days: u8,
    pub fetched_at: UnixSeconds,
    pub themes: Vec<KiwoomTheme>,
    pub pages: u32,
    pub complete: bool,
    pub skipped: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomLimitMove {
    Upper,
    Lower,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomThemeMember {
    pub symbol: SymbolCode,
    pub name: String,
    #[ts(type = "number")]
    pub price: u64,
    pub change_rate: f64,
    #[ts(type = "number")]
    pub volume: u64,
    pub period_return: Option<f64>,
    pub limit: Option<KiwoomLimitMove>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomThemeMembers {
    pub code: String,
    pub period_days: u8,
    pub fetched_at: UnixSeconds,
    pub change_rate: Option<f64>,
    pub period_return: Option<f64>,
    pub members: Vec<KiwoomThemeMember>,
    pub pages: u32,
    pub complete: bool,
    pub skipped: u32,
}
