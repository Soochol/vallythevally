use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Broker, KstDate, Period, SymbolCode, UnixSeconds, Venue};
use crate::quotes::{ViDirection, ViMarket};

/// 봉 하나. 가격은 자연 단위(주식 원, 지수 포인트), 거래량은 정수.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Bar {
    pub t: UnixSeconds,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    #[ts(type = "number")]
    pub v: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub a: Option<u64>,
}

impl From<&domain::ConfirmedBar> for Bar {
    fn from(b: &domain::ConfirmedBar) -> Self {
        Bar::new(b.bucket, &b.ohlcv)
    }
}

impl Bar {
    pub fn new(bucket: domain::Bucket, o: &domain::Ohlcv) -> Self {
        Bar {
            t: UnixSeconds(bucket.start().unix()),
            o: o.open().to_f64(),
            h: o.high().to_f64(),
            l: o.low().to_f64(),
            c: o.close().to_f64(),
            v: o.volume().0,
            a: o.traded().map(|won| won.0),
        }
    }
}

/// `GET /api/bars?symbol=005930&venue=krx&period=D&limit=500[&before=…]`.
/// `venue`는 주식에서 생략하면 `combined`이고, 지수에 주면 `bad_request`다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BarsPage {
    pub symbol: SymbolCode,
    /// 지수면 null.
    pub venue: Option<Venue>,
    pub period: Period,
    /// 확정 봉, t 오름차순.
    pub bars: Vec<Bar>,
    /// 최신 페이지일 때만. 진행 중 구간의 봉. #2·#3에서는 키움 조회가 준 값이다.
    pub current: Option<Bar>,
    /// 더 과거를 받을 커서. null이면 끝이다.
    pub next_before: Option<UnixSeconds>,
    /// 이 스냅숏이 반영한 마지막 seq. #2·#3에서는 언제나 null.
    #[ts(type = "number | null")]
    pub seq: Option<u64>,
    #[serde(flatten)]
    #[ts(flatten)]
    pub provenance: BarsProvenance,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BarsProvenance {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<contract::source::MarketOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub closed_through: Option<KstDate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub as_of: Option<UnixSeconds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub coverage_from: Option<UnixSeconds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue_basis: Option<Venue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct JumpBarsPage {
    pub symbol: SymbolCode,
    pub venue: Option<Venue>,
    pub period: Period,
    pub date: KstDate,
    pub bars: Vec<Bar>,
    pub next_before: Option<UnixSeconds>,
    pub unadjusted_days: Vec<KstDate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ExpectedSessionKind {
    Opening,
    Closing,
    NxtAfter,
    Vi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ExpectedViKind {
    Static,
    Dynamic,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedViMeta {
    pub direction: Option<ViDirection>,
    pub static_or_dynamic: Option<ExpectedViKind>,
    pub trigger_price: Option<f64>,
    pub base: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedPoint {
    pub t: UnixSeconds,
    pub price: f64,
    #[ts(type = "number")]
    pub qty: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedSessionOutcome {
    pub price: f64,
    #[ts(type = "number")]
    pub qty: u64,
    pub t: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedSession {
    pub id: String,
    pub symbol: SymbolCode,
    pub market: ViMarket,
    pub kind: ExpectedSessionKind,
    pub vi: Option<ExpectedViMeta>,
    pub started_at: UnixSeconds,
    pub ended_at: Option<UnixSeconds>,
    pub outcome: Option<ExpectedSessionOutcome>,
    pub points: Vec<ExpectedPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedHistoryDay {
    pub symbol: SymbolCode,
    pub day: KstDate,
    pub as_of: UnixSeconds,
    pub sessions: Vec<ExpectedSession>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum RangeCoverage {
    WholeRange,
    KiwoomStartsLater { first_day: KstDate },
    NoReadableDates,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DayHistory<T> {
    pub symbol: SymbolCode,
    pub from: KstDate,
    pub to: KstDate,
    pub coverage: RangeCoverage,
    pub days: Vec<T>,
    pub source: Broker,
    pub skipped_days: Vec<SkippedDay>,
    pub undated_rows: Vec<UndatedRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub estimated_days: Option<Vec<KstDate>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UndatedRow {
    pub dt: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkippedDay {
    pub day: KstDate,
    pub field: String,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ForeignHoldingDay {
    pub day: KstDate,
    #[ts(type = "number")]
    pub shares: u64,
    pub weight_pct: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorNetSharesDay {
    pub day: KstDate,
    #[ts(type = "number")]
    pub individual: i64,
    #[ts(type = "number")]
    pub foreign: i64,
    #[ts(type = "number")]
    pub institution: i64,
    #[ts(type = "number")]
    pub financial_investment: i64,
    #[ts(type = "number")]
    pub insurance: i64,
    #[ts(type = "number")]
    pub investment_trust: i64,
    #[ts(type = "number")]
    pub other_financial: i64,
    #[ts(type = "number")]
    pub bank: i64,
    #[ts(type = "number")]
    pub pension_fund: i64,
    #[ts(type = "number")]
    pub private_fund: i64,
    #[ts(type = "number")]
    pub government: i64,
    #[ts(type = "number")]
    pub other_corporation: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorUnit {
    Amount,
    Shares,
}

impl InvestorUnit {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "amount" => Some(Self::Amount),
            "shares" => Some(Self::Shares),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDay {
    pub day: KstDate,
    #[ts(type = "number")]
    pub close_won: u64,
    pub change_rate_bp: i32,
    #[ts(type = "number")]
    pub volume: u64,
    #[ts(type = "number")]
    pub turnover_million_won: u64,
    #[ts(type = "number")]
    pub individual: i64,
    #[ts(type = "number")]
    pub foreign: i64,
    #[ts(type = "number")]
    pub institution: i64,
    #[ts(type = "number")]
    pub financial_investment: i64,
    #[ts(type = "number")]
    pub insurance: i64,
    #[ts(type = "number")]
    pub investment_trust: i64,
    #[ts(type = "number")]
    pub other_financial: i64,
    #[ts(type = "number")]
    pub bank: i64,
    #[ts(type = "number")]
    pub pension_fund: i64,
    #[ts(type = "number")]
    pub private_fund: i64,
    #[ts(type = "number")]
    pub government: i64,
    #[ts(type = "number")]
    pub other_corporation: i64,
    #[ts(type = "number")]
    pub domestic_foreign: i64,
}

impl InvestorDay {
    pub fn into_net_shares(self) -> InvestorNetSharesDay {
        InvestorNetSharesDay {
            day: self.day,
            individual: self.individual,
            foreign: self.foreign,
            institution: self.institution,
            financial_investment: self.financial_investment,
            insurance: self.insurance,
            investment_trust: self.investment_trust,
            other_financial: self.other_financial,
            bank: self.bank,
            pension_fund: self.pension_fund,
            private_fund: self.private_fund,
            government: self.government,
            other_corporation: self.other_corporation,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDayHistory {
    #[serde(flatten)]
    pub history: DayHistory<InvestorDay>,
    pub unit: InvestorUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockProgramDailyDay {
    pub day: KstDate,
    pub close_won: u64,
    pub volume: u64,
    pub sell_amount_million_won: u64,
    pub buy_amount_million_won: u64,
    pub net_buy_amount_million_won: i64,
    pub sell_qty: u64,
    pub buy_qty: u64,
    pub net_buy_qty: i64,
}
