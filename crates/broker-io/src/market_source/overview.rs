use domain::{KstDate, KstTime, StockCode, TimeOfDay};
use futures::future::BoxFuture;

use super::{Priority, SourceError, SourceFailure};
pub use browser_contract::OverviewFeature;
use browser_contract::market_overview::{MarketViKind, NetLeaderInvestor};
use browser_contract::{self as api, ApiErrorCode, ApiErrorReason, InvestorDay, InvestorUnit, Market};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OverviewFeatures(u16);

impl OverviewFeatures {
    pub const NONE: OverviewFeatures = OverviewFeatures(0);

    const fn bit(feature: OverviewFeature) -> u16 {
        1u16 << feature as u16
    }

    pub fn of(features: impl IntoIterator<Item = OverviewFeature>) -> OverviewFeatures {
        OverviewFeatures(features.into_iter().fold(0, |bits, feature| bits | Self::bit(feature)))
    }

    pub fn contains(self, feature: OverviewFeature) -> bool {
        self.0 & Self::bit(feature) != 0
    }

    pub fn iter(self) -> impl Iterator<Item = OverviewFeature> {
        OverviewFeature::ALL.into_iter().filter(move |f| self.contains(*f))
    }
}

pub fn unsupported(feature: OverviewFeature) -> SourceError {
    SourceError::Failed(SourceFailure::new(ApiErrorCode::BadRequest, ApiErrorReason::UnsupportedBySource, format!("지금 쓰는 시세 공급원은 {}{} 받을 수 없습니다", feature.label(), josa::particle(feature.label(), "을", "를"))))
}

pub fn unsupported_board(label: &str) -> SourceError {
    SourceError::Failed(SourceFailure::new(ApiErrorCode::BadRequest, ApiErrorReason::UnsupportedBySource, format!("지금 쓰는 시세 공급원은 {label}{} 받을 수 없습니다", josa::particle(label, "을", "를"))))
}

pub fn protocol(message: impl Into<String>) -> SourceError {
    let message = message.into();
    tracing::error!(reason = %message, "시세 공급원 응답이 약속과 다릅니다");
    SourceError::Failed(SourceFailure::new(ApiErrorCode::KiwoomUnavailable, ApiErrorReason::Protocol, message))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayRange {
    from: KstDate,
    to: KstDate,
}

impl DayRange {
    pub fn new(from: KstDate, to: KstDate) -> Option<Self> {
        (from <= to).then_some(DayRange { from, to })
    }

    pub fn from(self) -> KstDate {
        self.from
    }

    pub fn to(self) -> KstDate {
        self.to
    }

    pub fn contains(self, day: KstDate) -> bool {
        (self.from..=self.to).contains(&day)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct IndexLevel {
    pub code: String,
    pub name: String,
    pub level: f64,
    pub change_rate: f64,
    pub trade_value_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexBreadth {
    pub rising: Option<u32>,
    pub flat: Option<u32>,
    pub falling: Option<u32>,
    pub upper_limit: Option<u32>,
    pub lower_limit: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VolatilityLevel {
    pub level: f64,
    pub change_rate: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketIndexSnapshot {
    pub whole: IndexLevel,
    pub breadth: IndexBreadth,
    pub volatility: Option<VolatilityLevel>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvestorNetEok {
    pub individual: i64,
    pub foreign: i64,
    pub institution: i64,
    pub institution_detail: Option<api::market_overview::MarketInstitutionDetailEok>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectorFlow {
    pub code: String,
    pub name: String,
    pub whole_market: bool,
    pub net: InvestorNetEok,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TradingDay {
    pub date: KstDate,
    pub trade_value_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProgramDay {
    pub date: KstDate,
    pub arbitrage_eok: f64,
    pub non_arbitrage_eok: f64,
    pub total_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProgramSplit {
    pub arbitrage_eok: f64,
    pub non_arbitrage_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IntradayProgram {
    pub total_eok: f64,
    pub split: Option<ProgramSplit>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreakSide {
    Buying,
    Selling,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StreakColumn {
    pub days: i64,
    pub net_eok: f64,
    pub net_shares: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StreakRow {
    pub code: StockCode,
    pub name: String,
    pub foreign: StreakColumn,
    pub institution: StreakColumn,
    pub period_change_rate: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NetLeader {
    pub code: StockCode,
    pub name: String,
    pub net_eok: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetLeaderSide {
    Buying,
    Selling,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FeaturedNote {
    LimitStreak { days: u32 },
    NewExtreme { days: u32 },
    VolumeSurge { surge_rate: f64 },
    Vi { vi_kind: MarketViKind, at: TimeOfDay, count: u32 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct FeaturedStock {
    pub code: StockCode,
    pub name: String,
    pub price: Option<i64>,
    pub change_rate: Option<f64>,
    pub note: FeaturedNote,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FeaturedKind {
    LimitUp,
    LimitDown,
    NewHigh,
    NewLow,
    VolumeSurge,
    Vi,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FeaturedList {
    pub stocks: Vec<FeaturedStock>,
    pub truncated: bool,
}

pub trait OverviewSource: Send + Sync + 'static {
    fn broker(&self) -> api::Broker;

    fn features(&self) -> OverviewFeatures;

    fn is_open(&self) -> bool;

    fn index(&self, market: Market, priority: Priority) -> BoxFuture<'_, Result<MarketIndexSnapshot, SourceError>>;
    fn sector_levels(&self, market: Market, priority: Priority) -> BoxFuture<'_, Result<Vec<IndexLevel>, SourceError>>;
    fn sector_flows(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<SectorFlow>, SourceError>>;
    fn trading_days(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<TradingDay>, SourceError>>;
    fn investor_day(&self, market: Market, day: KstDate, priority: Priority) -> BoxFuture<'_, Result<Option<InvestorNetEok>, SourceError>>;
    fn program_days(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<ProgramDay>, SourceError>>;
    fn intraday_investors(&self, market: Market, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<Option<InvestorNetEok>, SourceError>>;
    fn intraday_program(&self, market: Market, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<Option<IntradayProgram>, SourceError>>;
    fn streaks(&self, side: StreakSide, market: Market, priority: Priority) -> BoxFuture<'_, Result<Vec<StreakRow>, SourceError>>;

    fn net_leaders(&self, _investor: api::RankingInvestor, _market: Market, _side: NetLeaderSide, _priority: Priority) -> BoxFuture<'_, Result<Vec<NetLeader>, SourceError>> {
        Box::pin(async { Err(unsupported_board("투자자별 순매수 상위 종목")) })
    }

    fn net_leaders_between(&self, _investor: NetLeaderInvestor, _market: Market, _side: NetLeaderSide, _range: DayRange, _priority: Priority) -> BoxFuture<'_, Result<Vec<NetLeader>, SourceError>> {
        Box::pin(async { Err(unsupported_board("기간별 순매수 상위 종목")) })
    }

    fn featured_list(&self, _kind: FeaturedKind, _priority: Priority) -> BoxFuture<'_, Result<FeaturedList, SourceError>> {
        Box::pin(async { Err(unsupported_board("특징 종목 목록")) })
    }

    fn stock_investor_days(&self, code: StockCode, unit: InvestorUnit, range: DayRange, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<InvestorDay>, SourceError>>;
    fn foreign_holdings(&self, code: StockCode, range: DayRange, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<api::ForeignHoldingDay>, SourceError>>;
    fn stock_program_daily(&self, code: StockCode, range: DayRange, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<api::StockProgramDailyDay>, SourceError>>;
}
