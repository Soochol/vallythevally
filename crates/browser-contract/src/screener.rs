use std::collections::BTreeMap;
use std::ops::Range;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, Market, Revision, SymbolCode, UnixSeconds};
use crate::error::ApiErrorBody;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum ScreenPeriod {
    #[serde(rename = "1m")]
    M1,
    #[serde(rename = "3m")]
    M3,
    #[serde(rename = "5m")]
    M5,
    #[serde(rename = "10m")]
    M10,
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "30m")]
    M30,
    #[serde(rename = "60m")]
    M60,
    #[serde(rename = "D")]
    Day,
    #[serde(rename = "W")]
    Week,
    #[serde(rename = "M")]
    Month,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MinuteBarMode {
    #[default]
    Confirmed,
    Current,
}

impl MinuteBarMode {
    fn is_default(&self) -> bool {
        matches!(self, MinuteBarMode::Confirmed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MinuteSession {
    PreOpen,
    Open,
    ClosingAuction,
    Closed,
    Holiday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MinutePeriodBasis {
    pub period: ScreenPeriod,
    pub bar_start: UnixSeconds,
    pub confirmed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerMinuteBasis {
    pub session: MinuteSession,
    pub periods: Vec<MinutePeriodBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub quote_watermark: Option<UnixSeconds>,
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BarField {
    Open,
    High,
    Low,
    Close,
    Volume,
    TradedValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PriceField {
    Open,
    High,
    Low,
    Close,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SurgeField {
    Volume,
    TradedValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Extreme {
    High,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MaOrder {
    Bullish,
    Bearish,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Direction {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Side {
    Above,
    Below,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BollingerBand {
    Upper,
    Lower,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Bound(pub Option<f64>);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum RsiTest {
    Range { min: Bound, max: Bound },
    Breakout { value: f64, direction: Direction },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum MacdTest {
    SignalCross { direction: Direction },
    ZeroBreakout { direction: Direction },
    VsSignal { side: Side },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum StochasticTest {
    Cross { direction: Direction },
    Range { min: Bound, max: Bound },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum BollingerTest {
    Outside { side: Side },
    Cross { band: BollingerBand, direction: Direction },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum IchimokuTest {
    Cloud { side: Side },
    Cross { direction: Direction },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum QuoteWallSide {
    Ask,
    Bid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum QuoteWallBasis {
    Same,
    Previous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum QuoteWallTest {
    FreshReach,
    Reach,
    Break,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum QuoteTotalsMode {
    BuyDominant,
    SellDominant,
    ToBuy,
    ToSell,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum QuoteRatioTest {
    Range { min: Bound, max: Bound },
    Breakout { value: f64, direction: Direction },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ExcludeKind {
    Etf,
    Preferred,
    Reit,
    Spac,
    Managed,
    InvestmentCautionAlert,
    InvestmentWarning,
    InvestmentDanger,
    InvestmentCaution,
    ShortTermOverheated,
    TradingHalted,
    Etn,
    Infrastructure,
    MutualFund,
}

impl ExcludeKind {
    pub fn is_status(self) -> bool {
        match self {
            ExcludeKind::Managed
            | ExcludeKind::InvestmentCautionAlert
            | ExcludeKind::InvestmentWarning
            | ExcludeKind::InvestmentDanger
            | ExcludeKind::InvestmentCaution
            | ExcludeKind::ShortTermOverheated
            | ExcludeKind::TradingHalted => true,
            ExcludeKind::Etf
            | ExcludeKind::Preferred
            | ExcludeKind::Reit
            | ExcludeKind::Spac
            | ExcludeKind::Etn
            | ExcludeKind::Infrastructure
            | ExcludeKind::MutualFund => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IndicatorOutputKind {
    Variable,
    Mark,
    Plot,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IndicatorOutput {
    pub from: IndicatorOutputKind,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct ConditionCode {
    pub source: String,
    pub output: IndicatorOutput,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IndicatorCompare {
    CrossUp,
    CrossDown,
    Above,
    Below,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum IndicatorOperand {
    Value { value: f64 },
    Output { output: IndicatorOutput },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum IndicatorTest {
    Holds,
    Compare { op: IndicatorCompare, against: IndicatorOperand },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum PriceCompareBar {
    Same,
    Previous,
    Ago { bars: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum PriceCompareTest {
    Above,
    AtLeast,
    Below,
    AtMost,
    Equal,
    AboveBy { pct: f64 },
    BelowBy { pct: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(try_from = "u64", into = "u64")]
#[ts(export, type = "number")]
pub struct RecentBars(u64);

impl TryFrom<u64> for RecentBars {
    type Error = &'static str;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if (1..=u64::from(u32::MAX) + 1).contains(&value) {
            Ok(Self(value))
        } else {
            Err("최근 기간은 1 이상 4294967296 이하의 정수여야 합니다")
        }
    }
}

impl From<RecentBars> for u64 {
    fn from(value: RecentBars) -> u64 { value.0 }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ScreenRankBy {
    TradedValue,
    Volume,
    Gain,
    Loss,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub enum Condition {
    Rank { by: ScreenRankBy, within: u32 },
    NewHigh { period: ScreenPeriod, recent_bars: RecentBars, field: BarField, n: u32 },
    NewLow { period: ScreenPeriod, recent_bars: RecentBars, field: BarField, n: u32 },
    ValueRange { period: ScreenPeriod, recent_bars: RecentBars, field: BarField, min: Bound, max: Bound },
    Change { period: ScreenPeriod, recent_bars: RecentBars, back: u32, min_pct: Bound, max_pct: Bound },
    PriceCompare { period: ScreenPeriod, recent_bars: RecentBars, left: PriceField, bar: PriceCompareBar, right: PriceField, test: PriceCompareTest },
    NearExtreme { period: ScreenPeriod, recent_bars: RecentBars, extreme: Extreme, n: u32, within_pct: f64 },
    Surge { period: ScreenPeriod, recent_bars: RecentBars, field: SurgeField, n: u32, times: f64 },
    VolumePercent { period: ScreenPeriod, recent_bars: RecentBars, min_pct: f64 },
    VolumePivotBreakout {
        period: ScreenPeriod,
        recent_bars: RecentBars,
        n: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        streak: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        within: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        close_vs_pivot_min_pct: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        close_vs_pivot_max_pct: Option<f64>,
    },
    MaPosition { period: ScreenPeriod, recent_bars: RecentBars, field: PriceField, method: indicators::MaMethod, length: u16, side: Side },
    MaAlignment { period: ScreenPeriod, recent_bars: RecentBars, method: indicators::MaMethod, lengths: Vec<u16>, order: MaOrder },
    MaCross { period: ScreenPeriod, recent_bars: RecentBars, method: indicators::MaMethod, fast: Option<u16>, slow: u16, direction: Direction },
    Rsi { period: ScreenPeriod, recent_bars: RecentBars, length: u16, test: RsiTest },
    Macd { period: ScreenPeriod, recent_bars: RecentBars, fast: u16, slow: u16, signal: u16, test: MacdTest },
    Stochastic { period: ScreenPeriod, recent_bars: RecentBars, k: u16, d: u16, smooth: u16, test: StochasticTest },
    Bollinger { period: ScreenPeriod, recent_bars: RecentBars, length: u16, k: f64, test: BollingerTest },
    Ichimoku { period: ScreenPeriod, recent_bars: RecentBars, conversion: u16, base: u16, span_b: u16, displacement: u16, test: IchimokuTest },
    MarketCap { min: Bound, max: Bound },
    ProgramNetBuy { days: u32, min_million_won: Bound, max_million_won: Bound },
    WhaleNetBuy { days: u32, min_million_won: Bound, max_million_won: Bound },
    ViTriggered { days: u32, min_count: u32 },
    QuoteWall {
        period: ScreenPeriod,
        recent_bars: RecentBars,
        side: QuoteWallSide,
        basis: QuoteWallBasis,
        test: QuoteWallTest,
        #[serde(default)]
        #[ts(type = "number | null")]
        min_wall_won: Option<u64>,
    },
    QuoteTotals {
        period: ScreenPeriod,
        recent_bars: RecentBars,
        mode: QuoteTotalsMode,
        #[serde(default)]
        min_ratio: Option<f64>,
        #[serde(default)]
        #[ts(type = "number | null")]
        min_total_won: Option<u64>,
    },
    QuoteRatio {
        period: ScreenPeriod,
        recent_bars: RecentBars,
        test: QuoteRatioTest,
        #[serde(default)]
        #[ts(type = "number | null")]
        min_total_won: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        streak: Option<u32>,
    },
    CustomIndicator {
        period: ScreenPeriod,
        recent_bars: RecentBars,
        indicator_id: String,
        output: IndicatorOutput,
        test: IndicatorTest,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        #[ts(as = "Option<BTreeMap<String, f64>>", optional)]
        params: BTreeMap<String, f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        copied_from: Option<Box<Condition>>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Screen {
    pub id: String,
    pub name: String,
    pub markets: Vec<Market>,
    pub exclude: Vec<ExcludeKind>,
    pub conditions: Vec<Condition>,
    #[serde(default, skip_serializing_if = "MinuteBarMode::is_default")]
    #[ts(as = "Option<MinuteBarMode>", optional)]
    pub minute_bars: MinuteBarMode,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<u32>>", optional)]
    pub or_with_previous: Vec<u32>,
}

impl Screen {
    pub fn clauses(&self) -> Vec<Range<usize>> {
        let mut clauses: Vec<Range<usize>> = Vec::new();
        for at in 0..self.conditions.len() {
            let joined = self.or_with_previous.iter().any(|&joined| joined as usize == at);
            match clauses.last_mut() {
                Some(clause) if joined => clause.end = at + 1,
                _ => clauses.push(at..at + 1),
            }
        }
        clauses
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Screens {
    pub screens: Vec<Screen>,
    pub revision: Revision,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LiveToken(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum LiveCadence {
    Snapshot,
    MicroLive,
    MinuteConfirmed,
    MinuteCurrent,
    LocalCollect,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLiveRequest {
    pub screen: Screen,
    #[serde(default)]
    pub known: Option<LiveToken>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLive {
    pub token: LiveToken,
    pub cadence: LiveCadence,
    pub next_check_at: Option<UnixSeconds>,
    pub result: Option<ScreenerResult>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerResult {
    pub as_of: KstDate,
    pub collection_started_at: UnixSeconds,
    pub collection_completed_at: UnixSeconds,
    pub missing_summary: u32,
    pub universe: u32,
    pub excluded: ScreenerExcluded,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minute_basis: Option<ScreenerMinuteBasis>,
    pub rows: Vec<ScreenerRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerExcluded {
    pub listed_too_short: u32,
    pub history_short: u32,
    pub unconfirmed: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    #[ts(as = "Option<u32>", optional)]
    pub minute_uncovered: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerRow {
    pub symbol: SymbolCode,
    pub name: String,
    pub close: f64,
    pub change_rate: Option<f64>,
    pub matched_date: KstDate,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub matched_at: Option<UnixSeconds>,
    pub latest_bar_date: KstDate,
    pub provisional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub traded_million_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub program_net_million_won: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub whale_net_million_won: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub vi_count: Option<u32>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(as = "Option<BTreeMap<ScreenRankBy, u32>>", optional)]
    pub ranks: BTreeMap<ScreenRankBy, u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ScreenerSignal>>", optional)]
    pub signals: Vec<ScreenerSignal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<u32>>", optional)]
    pub matched_conditions: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerSignal {
    pub name: String,
    pub period: ScreenPeriod,
    pub date: KstDate,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub at: Option<UnixSeconds>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScreenerUpdateRequest {
    pub full: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum UpdatePhase {
    Symbols,
    Recent,
    Refetch,
    Backfill,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum UpdateOrigin {
    #[default]
    Manual,
    Startup,
    AutoRefetch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScreenerUpdate {
    pub phase: UpdatePhase,
    pub done: u32,
    pub total: u32,
    pub error: Option<ApiErrorBody>,
    pub full: bool,
    #[serde(default)]
    pub origin: UpdateOrigin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FullHistory {
    pub done: u32,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RefetchMismatch {
    pub symbol: SymbolCode,
    pub name: String,
    pub observed_day: KstDate,
    pub base_price: f64,
    pub stored_close: f64,
    pub attempts: u32,
    pub last_checked_at: UnixSeconds,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RefetchStatus {
    pub pending_count: u32,
    pub pending_sample: Vec<SymbolCode>,
    pub full_refetch_pending: bool,
    pub auto_retry_at: Option<UnixSeconds>,
    pub persistent_mismatches: Vec<RefetchMismatch>,
    pub persistent_mismatch_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ScreenerWriterState {
    Ready,
    Stale,
    Updating,
    Failed,
    NotRunning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerWriterStatus {
    #[ts(inline)]
    pub state: ScreenerWriterState,
    pub at: Option<UnixSeconds>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerStatus {
    pub last_day: Option<KstDate>,
    pub need_day: Option<KstDate>,
    pub today_available: bool,
    pub full_history: FullHistory,
    pub unconfirmed: u32,
    pub update: Option<ScreenerUpdate>,
    #[serde(default)]
    pub refetch: RefetchStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, inline)]
    pub writer: Option<ScreenerWriterStatus>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ScreenerHistorySort {
    #[default]
    DayDesc,
    DayAsc,
    ChangeRateDesc,
    ChangeRateAsc,
    CloseDesc,
    CloseAsc,
    TradedDesc,
    TradedAsc,
    NameAsc,
    NameDesc,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryRequest {
    pub screen: Screen,
    pub from: KstDate,
    pub to: KstDate,
    #[serde(default)]
    #[ts(as = "Option<ScreenerHistorySort>", optional)]
    pub sort: ScreenerHistorySort,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryRow {
    pub symbol: SymbolCode,
    pub name: String,
    pub day: KstDate,
    pub close: f64,
    pub change_rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub traded_million_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ScreenerSignal>>", optional)]
    pub signals: Vec<ScreenerSignal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<u32>>", optional)]
    pub matched_conditions: Vec<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum ScreenerHistoryRefusalTarget {
    Exclude { exclude: ExcludeKind },
    Condition { index: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryRefusal {
    pub target: ScreenerHistoryRefusalTarget,
    pub reason: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryExcluded {
    #[serde(default)]
    pub refused: Vec<ScreenerHistoryRefusal>,
    #[serde(default)]
    pub no_data: u32,
    #[serde(default)]
    pub listed_too_short: u32,
    #[serde(default)]
    pub history_short: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryResult {
    pub from: KstDate,
    pub to: KstDate,
    pub total: u32,
    pub symbols: u32,
    pub rows: Vec<ScreenerHistoryRow>,
    pub truncated: bool,
    pub excluded: ScreenerHistoryExcluded,
    #[serde(default)]
    pub skipped_excludes: Vec<ExcludeKind>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ScreenerHistoryDay>>", optional)]
    pub days: Vec<ScreenerHistoryDay>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryDay {
    pub day: KstDate,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerHistoryRefused {
    pub error: ApiErrorBody,
    pub refused: Vec<ScreenerHistoryRefusal>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerFunnelRange {
    pub from: KstDate,
    pub to: KstDate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerFunnelRequest {
    pub screen: Screen,
    #[serde(default)]
    pub past: Option<ScreenerFunnelRange>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerNearRow {
    pub symbol: SymbolCode,
    pub name: String,
    pub close: f64,
    pub change_rate: Option<f64>,
    pub latest_bar_date: KstDate,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub traded_million_won: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerFunnelStep {
    pub first: u32,
    pub last: u32,
    pub count: Option<u32>,
    pub without: Option<u32>,
    pub near: Vec<ScreenerNearRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerFunnel {
    pub steps: Vec<ScreenerFunnelStep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLineRow {
    pub symbol: SymbolCode,
    pub day: KstDate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLineLevel {
    pub field: BarField,
    pub n: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLinesRequest {
    pub rows: Vec<ScreenerLineRow>,
    #[serde(default)]
    pub level: Option<ScreenerLineLevel>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLine {
    pub symbol: SymbolCode,
    pub day: KstDate,
    pub last_day: KstDate,
    pub closes: Vec<f64>,
    #[ts(type = "Array<number>")]
    pub traded_million_won: Vec<u64>,
    pub level: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScreenerLines {
    pub lines: Vec<ScreenerLine>,
}
