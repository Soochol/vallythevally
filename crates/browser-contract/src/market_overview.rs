use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{ApiErrorBody, Broker, IndexFutures, KiwoomTheme, KstDate, Market, SymbolCode, UnixSeconds};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum MarketOverviewPeriod {
    #[serde(rename = "5")]
    #[ts(rename = "5")]
    Days5,
    #[serde(rename = "10")]
    #[ts(rename = "10")]
    Days10,
    #[serde(rename = "20")]
    #[ts(rename = "20")]
    Days20,
    #[serde(rename = "60")]
    #[ts(rename = "60")]
    Days60,
    #[serde(rename = "120")]
    #[ts(rename = "120")]
    Days120,
    #[serde(rename = "1y")]
    #[ts(rename = "1y")]
    Year1,
    #[serde(rename = "3y")]
    #[ts(rename = "3y")]
    Year3,
    #[serde(rename = "5y")]
    #[ts(rename = "5y")]
    Year5,
}

impl MarketOverviewPeriod {
    pub const fn days(self) -> usize {
        match self {
            MarketOverviewPeriod::Days5 => 5,
            MarketOverviewPeriod::Days10 => 10,
            MarketOverviewPeriod::Days20 => 20,
            MarketOverviewPeriod::Days60 => 60,
            MarketOverviewPeriod::Days120 => 120,
            MarketOverviewPeriod::Year1 => 250,
            MarketOverviewPeriod::Year3 => 750,
            MarketOverviewPeriod::Year5 => 1_250,
        }
    }

    pub const LONGEST_LIVE: MarketOverviewPeriod = MarketOverviewPeriod::Days60;

    pub const fn reads_ledger(self) -> bool {
        self.days() > Self::LONGEST_LIVE.days()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewPhase {
    Closed,
    PreMarket,
    Regular,
    AfterMarket,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewBasis {
    NxtPreMarket,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewContext {
    pub market: Market,
    pub phase: MarketOverviewPhase,
    pub received_at: Option<UnixSeconds>,
    pub source: Broker,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewPart<T> {
    Ok { value: T },
    Failed { error: ApiErrorBody },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewBreadth {
    pub rising: Option<u32>,
    pub flat: Option<u32>,
    pub falling: Option<u32>,
    pub upper_limit: Option<u32>,
    pub lower_limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewVolatility {
    pub level: f64,
    pub change_rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewIndex {
    pub code: String,
    pub name: String,
    pub level: f64,
    pub change_rate: f64,
    pub breadth: MarketOverviewBreadth,
    pub trade_value_eok: f64,
    pub volatility: Option<MarketOverviewVolatility>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub basis: Option<MarketOverviewBasis>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewInvestorFlow {
    pub individual_eok: i64,
    pub foreign_eok: i64,
    pub institution_eok: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewIndexCard {
    pub context: MarketOverviewContext,
    pub index: MarketOverviewPart<MarketOverviewIndex>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub investors: Option<MarketOverviewPart<Option<MarketOverviewInvestorFlow>>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewSector {
    pub code: String,
    pub name: String,
    pub level: f64,
    pub change_rate: f64,
    pub trade_value_eok: f64,
    #[serde(default)]
    pub part_of: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewSectorFlow {
    pub code: String,
    pub name: String,
    pub whole_market: bool,
    pub individual_eok: i64,
    pub foreign_eok: i64,
    pub institution_eok: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewSectorsCard {
    pub context: MarketOverviewContext,
    pub sectors: MarketOverviewPart<Vec<MarketOverviewSector>>,
    pub flows: MarketOverviewPart<Vec<MarketOverviewSectorFlow>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewInvestorDay {
    pub date: KstDate,
    pub individual_eok: i64,
    pub foreign_eok: i64,
    pub institution_eok: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub institution_detail_eok: Option<MarketInstitutionDetailEok>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewProgramDay {
    pub date: KstDate,
    pub arbitrage_eok: f64,
    pub non_arbitrage_eok: f64,
    pub total_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFuturesDay {
    pub date: KstDate,
    pub individual_eok: f64,
    pub foreign_eok: f64,
    pub institution_eok: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub individual_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub foreign_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub institution_contracts: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFuturesFlow {
    pub index: IndexFutures,
    pub days: Vec<MarketOverviewFuturesDay>,
    pub coverage_days: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFlowCard {
    pub context: MarketOverviewContext,
    pub period: MarketOverviewPeriod,
    pub investors: MarketOverviewPart<Vec<MarketOverviewInvestorDay>>,
    pub program: MarketOverviewPart<Vec<MarketOverviewProgramDay>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures: Option<MarketOverviewPart<MarketOverviewFuturesFlow>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewIntradayPoint {
    pub at: UnixSeconds,
    pub individual_eok: Option<i64>,
    pub foreign_eok: Option<i64>,
    pub institution_eok: Option<i64>,
    pub program_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_individual_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_foreign_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_institution_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub futures_individual_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub futures_foreign_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub futures_institution_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub institution_detail_eok: Option<MarketInstitutionDetailEok>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub program_arbitrage_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub program_non_arbitrage_eok: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_price: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketInstitutionDetailEok {
    #[ts(type = "number")]
    pub financial_investment: i64,
    #[ts(type = "number")]
    pub investment_trust: i64,
    #[ts(type = "number")]
    pub pension_fund: i64,
    #[ts(type = "number")]
    pub private_fund: i64,
    #[ts(type = "number")]
    pub insurance: i64,
    #[ts(type = "number")]
    pub bank: i64,
    #[ts(type = "number")]
    pub other_financial: i64,
    #[ts(type = "number")]
    pub state: i64,
    #[ts(type = "number")]
    pub other_corporation: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFuturesQuote {
    pub contract_code: String,
    pub contract_month: String,
    pub price: f64,
    pub base_price: f64,
    pub change: f64,
    pub change_rate: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub basis: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub open_interest: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub volume: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFuturesNightPoint {
    pub at: UnixSeconds,
    pub price: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFuturesNight {
    pub session_day: KstDate,
    pub quote: MarketOverviewFuturesQuote,
    pub points: Vec<MarketOverviewFuturesNightPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewIntradayFlow {
    pub context: MarketOverviewContext,
    pub day: KstDate,
    pub points: Vec<MarketOverviewIntradayPoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot_day: Option<KstDate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_quote: Option<MarketOverviewFuturesQuote>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub futures_night: Option<MarketOverviewFuturesNight>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewTurnoverDay {
    pub date: KstDate,
    pub trade_value_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewCreditDay {
    pub date: KstDate,
    #[ts(type = "number")]
    pub balance_eok: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewCreditCard {
    pub market: Market,
    pub period: MarketOverviewPeriod,
    pub days: Vec<MarketOverviewCreditDay>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewTurnoverCard {
    pub context: MarketOverviewContext,
    pub period: MarketOverviewPeriod,
    pub days: MarketOverviewPart<Vec<MarketOverviewTurnoverDay>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub basis: Option<MarketOverviewBasis>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewStreak {
    pub code: SymbolCode,
    pub name: String,
    pub days: i64,
    pub net_eok: f64,
    pub net_shares: i64,
    pub period_change_rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewStreakBoard {
    pub foreign: Vec<MarketOverviewStreak>,
    pub institution: Vec<MarketOverviewStreak>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewStreaksCard {
    pub context: MarketOverviewContext,
    pub buying: MarketOverviewPart<MarketOverviewStreakBoard>,
    pub selling: MarketOverviewPart<MarketOverviewStreakBoard>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewScope {
    All,
    Kospi,
    Kosdaq,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewHistogramBucket {
    pub label: String,
    pub count: u32,
    pub share_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewVenueShare {
    pub krx_trade_value_eok: f64,
    pub nxt_trade_value_eok: f64,
    pub krx_ratio_pct: f64,
    pub nxt_ratio_pct: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot_day: Option<KstDate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewMaHistoryPoint {
    pub date: KstDate,
    pub above_20_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewMaThrust {
    pub as_of: Option<KstDate>,
    pub total_stocks: u32,
    pub above_5_pct: f64,
    pub above_20_pct: f64,
    pub above_60_pct: f64,
    pub above_200_pct: f64,
    pub history_20d: Vec<MarketOverviewMaHistoryPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewDerivedCard {
    pub scope: MarketOverviewScope,
    pub phase: MarketOverviewPhase,
    pub received_at: Option<UnixSeconds>,
    pub histogram: MarketOverviewPart<Vec<MarketOverviewHistogramBucket>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub histogram_basis: Option<MarketOverviewBasis>,
    pub venue_share: MarketOverviewPart<MarketOverviewVenueShare>,
    pub ma_thrust: MarketOverviewPart<MarketOverviewMaThrust>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewThemesCard {
    pub phase: MarketOverviewPhase,
    pub received_at: Option<UnixSeconds>,
    pub source: Broker,
    pub themes: MarketOverviewPart<Vec<KiwoomTheme>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewRrgQuadrant {
    Leading,
    Weakening,
    Lagging,
    Improving,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewRrgPoint {
    pub date: KstDate,
    pub rs_ratio: f64,
    pub rs_momentum: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewRrgSeries {
    pub code: String,
    pub name: String,
    pub quadrant: MarketOverviewRrgQuadrant,
    pub change_rate: f64,
    pub member_count: u32,
    pub points: Vec<MarketOverviewRrgPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewRrg {
    pub as_of: Option<KstDate>,
    pub themes: Vec<MarketOverviewRrgSeries>,
    pub sectors: Vec<MarketOverviewRrgSeries>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewOrderbookStock {
    pub code: SymbolCode,
    pub name: String,
    pub change_rate: Option<f64>,
    pub bid_ask_ratio: f64,
    #[ts(type = "number")]
    pub net_remaining: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewFlowLeader {
    pub code: SymbolCode,
    pub name: String,
    pub change_rate: Option<f64>,
    pub net_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewBrokerBook {
    #[ts(type = "number")]
    pub total_bid_remaining: i64,
    #[ts(type = "number")]
    pub total_ask_remaining: i64,
    pub buy_pressure_pct: f64,
    pub top_buy_pressure: Vec<MarketOverviewOrderbookStock>,
    pub top_sell_pressure: Vec<MarketOverviewOrderbookStock>,
    pub foreign_leaders: Vec<MarketOverviewFlowLeader>,
    pub program_leaders: Vec<MarketOverviewFlowLeader>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub snapshot_day: Option<KstDate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketOverviewDisclosureCategory {
    Contract,
    Shareholder,
    Earnings,
    Capital,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewDisclosureCounts {
    pub contract: u32,
    pub shareholder: u32,
    pub earnings: u32,
    pub capital: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewDisclosureItem {
    pub code: SymbolCode,
    pub name: String,
    pub market: Option<Market>,
    pub category: MarketOverviewDisclosureCategory,
    pub report_name: String,
    pub receipt_no: String,
    pub receipt_date: String,
    pub filer: String,
    pub remarks: String,
    pub change_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewDisclosureRadar {
    pub total_matched: u32,
    pub counts: MarketOverviewDisclosureCounts,
    pub items: Vec<MarketOverviewDisclosureItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketOverviewProCard {
    pub scope: MarketOverviewScope,
    pub phase: MarketOverviewPhase,
    pub received_at: Option<UnixSeconds>,
    pub rrg: MarketOverviewPart<MarketOverviewRrg>,
    pub broker_book: MarketOverviewPart<MarketOverviewBrokerBook>,
    pub disclosures: MarketOverviewPart<MarketOverviewDisclosureRadar>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketNetLeaderRow {
    pub code: SymbolCode,
    pub name: String,
    pub net_eok: f64,
    pub change_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketNetLeaderSides {
    pub net_buy: Vec<MarketNetLeaderRow>,
    pub net_sell: Vec<MarketNetLeaderRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NetLeaderInvestor {
    Foreign,
    Institution,
    FinancialInvestment,
    InvestmentTrust,
    PrivateFund,
    PensionFund,
    Insurance,
    Bank,
    OtherFinancial,
    State,
}

impl NetLeaderInvestor {
    pub const ALL: [NetLeaderInvestor; 10] = [
        NetLeaderInvestor::Foreign,
        NetLeaderInvestor::Institution,
        NetLeaderInvestor::FinancialInvestment,
        NetLeaderInvestor::InvestmentTrust,
        NetLeaderInvestor::PrivateFund,
        NetLeaderInvestor::PensionFund,
        NetLeaderInvestor::Insurance,
        NetLeaderInvestor::Bank,
        NetLeaderInvestor::OtherFinancial,
        NetLeaderInvestor::State,
    ];
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum NetLeaderPeriod {
    #[default]
    #[serde(rename = "1")]
    #[ts(rename = "1")]
    Days1,
    #[serde(rename = "3")]
    #[ts(rename = "3")]
    Days3,
    #[serde(rename = "5")]
    #[ts(rename = "5")]
    Days5,
    #[serde(rename = "10")]
    #[ts(rename = "10")]
    Days10,
    #[serde(rename = "20")]
    #[ts(rename = "20")]
    Days20,
}

impl NetLeaderPeriod {
    pub const ALL: [NetLeaderPeriod; 5] = [NetLeaderPeriod::Days1, NetLeaderPeriod::Days3, NetLeaderPeriod::Days5, NetLeaderPeriod::Days10, NetLeaderPeriod::Days20];

    pub const fn days(self) -> usize {
        match self {
            NetLeaderPeriod::Days1 => 1,
            NetLeaderPeriod::Days3 => 3,
            NetLeaderPeriod::Days5 => 5,
            NetLeaderPeriod::Days10 => 10,
            NetLeaderPeriod::Days20 => 20,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketNetLeaders {
    pub investor: NetLeaderInvestor,
    #[serde(default)]
    pub period: NetLeaderPeriod,
    pub received_at: UnixSeconds,
    pub source: Broker,
    pub kospi: MarketNetLeaderSides,
    pub kosdaq: MarketNetLeaderSides,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketBreadthSample {
    pub minute: u16,
    pub counts: [u32; 9],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketIndexMover {
    pub code: SymbolCode,
    pub name: String,
    pub change_rate: f64,
    pub index_points_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketIndexMovers {
    pub change_rate: f64,
    pub rising: Vec<MarketIndexMover>,
    pub falling: Vec<MarketIndexMover>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketLargeStock {
    pub code: SymbolCode,
    pub name: String,
    pub market: Market,
    #[ts(type = "number")]
    pub price: u64,
    pub change_rate: f64,
    #[ts(type = "number")]
    pub market_cap_won: u64,
    pub market_share_pct: f64,
    #[ts(type = "number")]
    pub traded_million_won: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketBreadthToday {
    pub date: KstDate,
    pub counts: [u32; 9],
    pub half_percent_counts: Vec<u32>,
    pub samples: Vec<MarketBreadthSample>,
    pub kospi: Option<MarketIndexMovers>,
    pub kosdaq: Option<MarketIndexMovers>,
    #[serde(default)]
    pub largest: Vec<MarketLargeStock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketBreadthDay {
    pub date: KstDate,
    pub p10: f64,
    pub p25: f64,
    pub median: f64,
    pub p75: f64,
    pub p90: f64,
    pub rising_pct: f64,
    pub kospi_rate: Option<f64>,
    pub kosdaq_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketBreadthCard {
    pub phase: MarketOverviewPhase,
    pub received_at: Option<UnixSeconds>,
    pub today: Option<MarketBreadthToday>,
    pub days: Vec<MarketBreadthDay>,
    pub above20_pct: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFearGreedReading {
    pub score: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFearGreedExtremes {
    pub score: f64,
    pub highs: f64,
    pub lows: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFearGreedReadings {
    pub trend_pct: MarketFearGreedReading,
    pub new_extremes: MarketFearGreedExtremes,
    pub rising_money_pct: MarketFearGreedReading,
    pub volatility_pct: MarketFearGreedReading,
    pub leverage_times: MarketFearGreedReading,
    pub over_treasury_pct: MarketFearGreedReading,
    pub credit_growth_pct: MarketFearGreedReading,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFearGreedDay {
    pub date: KstDate,
    pub score: f64,
    pub kospi: f64,
    pub readings: MarketFearGreedReadings,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFearGreedCard {
    pub days: Vec<MarketFearGreedDay>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketViKind {
    Static,
    Dynamic,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum MarketFeaturedNote {
    LimitStreak { days: u32 },
    NewExtreme { days: u32 },
    VolumeSurge { surge_rate: f64 },
    Vi { vi_kind: MarketViKind, at: Option<UnixSeconds>, count: u32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFeaturedStock {
    pub code: SymbolCode,
    pub name: String,
    #[ts(type = "number | null")]
    pub price: Option<i64>,
    pub change_rate: Option<f64>,
    pub note: MarketFeaturedNote,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFeaturedList {
    pub total: u32,
    pub truncated: bool,
    pub stocks: Vec<MarketFeaturedStock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketFeatured {
    pub received_at: Option<UnixSeconds>,
    pub source: Broker,
    pub limit_up: MarketOverviewPart<MarketFeaturedList>,
    pub limit_down: MarketOverviewPart<MarketFeaturedList>,
    pub new_high: MarketOverviewPart<MarketFeaturedList>,
    pub new_low: MarketOverviewPart<MarketFeaturedList>,
    pub volume_surge: MarketOverviewPart<MarketFeaturedList>,
    pub vi: MarketOverviewPart<MarketFeaturedList>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum GlobalIndexId {
    UsdKrw,
    Nasdaq,
    Sp500,
    Dow,
    Sox,
    Russell2000,
    Vix,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GlobalIndexQuote {
    pub id: GlobalIndexId,
    pub price: f64,
    pub change: f64,
    pub change_rate: f64,
    pub as_of: UnixSeconds,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GlobalIndicesSnapshot {
    pub updated_at: Option<UnixSeconds>,
    pub items: Vec<GlobalIndexQuote>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum UsIndexFuturesId {
    Nasdaq100,
    Sp500,
    Dow,
    Russell2000,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsIndexFuturesQuote {
    pub id: UsIndexFuturesId,
    pub price: f64,
    pub change: f64,
    pub change_rate: f64,
    pub as_of: UnixSeconds,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UsIndexFuturesSnapshot {
    pub updated_at: Option<UnixSeconds>,
    pub items: Vec<UsIndexFuturesQuote>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MarketCalendarRegion {
    Korea,
    Us,
    Europe,
    Japan,
    China,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MarketCalendarKind {
    Rate,
    Indicator,
    Offering,
    Closure,
    Earnings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MarketCalendarImportance {
    Low,
    Normal,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum MarketCalendarTiming {
    At { at: UnixSeconds },
    AllDay,
    Through { last_day: KstDate },
    Undecided,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketCalendarEvent {
    pub day: KstDate,
    pub timing: MarketCalendarTiming,
    pub region: MarketCalendarRegion,
    pub kind: MarketCalendarKind,
    pub importance: MarketCalendarImportance,
    pub name: String,
    pub expected: bool,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub market_cap_million_won: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketCalendarSnapshot {
    pub updated_at: Option<UnixSeconds>,
    pub events: Vec<MarketCalendarEvent>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn intraday_flow_and_futures_quote_json_shape() {
        let quote = MarketOverviewFuturesQuote {
            contract_code: "101V6000".into(),
            contract_month: "202606".into(),
            price: 365.45,
            base_price: 362.10,
            change: 3.35,
            change_rate: 0.93,
            basis: Some(0.42),
            open_interest: Some(312_450),
            volume: Some(128_900),
        };
        let quote_json = json!({
            "contractCode": "101V6000",
            "contractMonth": "202606",
            "price": 365.45,
            "basePrice": 362.10,
            "change": 3.35,
            "changeRate": 0.93,
            "basis": 0.42,
            "openInterest": 312_450,
            "volume": 128_900
        });
        assert_eq!(serde_json::to_value(&quote).unwrap(), quote_json);
        assert_eq!(serde_json::from_value::<MarketOverviewFuturesQuote>(quote_json).unwrap(), quote);

        let minimal_quote = MarketOverviewFuturesQuote {
            basis: None,
            open_interest: None,
            volume: None,
            ..quote.clone()
        };
        let minimal_json = serde_json::to_value(&minimal_quote).unwrap();
        assert!(minimal_json.get("basis").is_none());
        assert!(minimal_json.get("openInterest").is_none());
        assert!(minimal_json.get("volume").is_none());
        assert_eq!(serde_json::from_value::<MarketOverviewFuturesQuote>(minimal_json).unwrap(), minimal_quote);

        let night = MarketOverviewFuturesNight {
            session_day: KstDate(domain::KstDate::new(2026, 11, 9).unwrap()),
            quote: MarketOverviewFuturesQuote {
                contract_code: "101V6000".into(),
                contract_month: "202606".into(),
                price: 366.20,
                base_price: 365.00,
                change: 1.20,
                change_rate: 0.33,
                basis: None,
                open_interest: Some(313_000),
                volume: Some(12_500),
            },
            points: vec![MarketOverviewFuturesNightPoint { at: UnixSeconds(1_794_214_800), price: 366.20 }],
        };
        let flow = MarketOverviewIntradayFlow {
            context: MarketOverviewContext {
                market: Market::Kospi,
                phase: MarketOverviewPhase::Regular,
                received_at: Some(UnixSeconds(1_794_182_400)),
                source: Broker::Kiwoom,
            },
            day: KstDate(domain::KstDate::new(2026, 11, 9).unwrap()),
            points: vec![MarketOverviewIntradayPoint {
                at: UnixSeconds(1_794_182_400),
                individual_eok: Some(-10),
                foreign_eok: Some(20),
                institution_eok: Some(-10),
                program_eok: Some(5.5),
                futures_individual_eok: None,
                futures_foreign_eok: None,
                futures_institution_eok: None,
                futures_individual_contracts: None,
                futures_foreign_contracts: None,
                futures_institution_contracts: None,
                institution_detail_eok: None,
                program_arbitrage_eok: None,
                program_non_arbitrage_eok: None,
                futures_price: Some(365.45),
            }],
            snapshot_day: None,
            futures_quote: Some(quote),
            futures_night: Some(night),
        };
        let encoded = serde_json::to_value(&flow).unwrap();
        assert_eq!(encoded["points"][0]["futuresPrice"], json!(365.45));
        assert_eq!(encoded["futuresQuote"]["contractCode"], json!("101V6000"));
        assert_eq!(encoded["futuresNight"]["sessionDay"], json!("2026-11-09"));
        assert_eq!(encoded["futuresNight"]["quote"]["price"], json!(366.20));
        assert_eq!(encoded["futuresNight"]["points"][0], json!({"at": 1_794_214_800, "price": 366.20}));
        assert_eq!(serde_json::from_value::<MarketOverviewIntradayFlow>(encoded).unwrap(), flow);

        let legacy_flow: MarketOverviewIntradayFlow = serde_json::from_value(json!({
            "context": {"market": "kospi", "phase": "regular", "receivedAt": 1_794_182_400, "source": "kiwoom"},
            "day": "2026-11-09",
            "points": [{"at": 1_794_182_400, "individualEok": -10, "foreignEok": 20, "institutionEok": -10, "programEok": 5.5}]
        }))
        .unwrap();
        assert!(legacy_flow.futures_quote.is_none());
        assert!(legacy_flow.futures_night.is_none());
        assert!(legacy_flow.points[0].futures_price.is_none());
        let legacy_encoded = serde_json::to_value(&legacy_flow).unwrap();
        assert!(legacy_encoded.get("futuresQuote").is_none());
        assert!(legacy_encoded.get("futuresNight").is_none());
        assert!(legacy_encoded["points"][0].get("futuresPrice").is_none());
    }
}
