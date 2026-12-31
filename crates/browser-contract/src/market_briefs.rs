use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode};
use crate::stock_stories::StockStoryArticle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketBriefUnit {
    Index,
    Yield,
    Won,
    Dollar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketBriefMarket {
    Kospi,
    Kosdaq,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefSentence {
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefNews {
    pub text: String,
    pub theme: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefSource {
    pub id: String,
    pub label: String,
    pub date: KstDate,
    pub time: String,
    pub press: String,
    pub article: StockStoryArticle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefEvent {
    pub day: KstDate,
    pub time: String,
    pub name: String,
    pub region: String,
    pub major: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefStock {
    pub code: SymbolCode,
    pub name: String,
    pub percent: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefGauge {
    pub name: String,
    pub unit: MarketBriefUnit,
    pub value: f64,
    pub change: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefUsStock {
    pub name: String,
    pub percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefUsSector {
    pub name: String,
    pub percent: f64,
    pub stocks: Vec<MarketBriefUsStock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMover {
    pub name: String,
    pub percent: Option<f64>,
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefLinked {
    pub title: String,
    pub news: String,
    pub also: String,
    pub stocks: Vec<MarketBriefStock>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMorning {
    pub session: KstDate,
    pub overnight: bool,
    pub us: MarketBriefSentence,
    pub gauges: Vec<MarketBriefGauge>,
    pub sectors: Vec<MarketBriefUsSector>,
    pub standouts: Vec<MarketBriefUsSector>,
    pub movers: Vec<MarketBriefMover>,
    pub news: Vec<MarketBriefNews>,
    pub linked: Vec<MarketBriefLinked>,
    pub schedule: Vec<MarketBriefEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMarketDay {
    pub level: f64,
    pub percent: f64,
    pub rising: u32,
    pub falling: u32,
    pub upper_limit: u32,
    pub path: Vec<(u16, f64)>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefInvestorPoint {
    pub minute: u16,
    pub foreign_eok: f64,
    pub institution_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMoment {
    pub time: String,
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefReason {
    pub theme: String,
    pub percent: f64,
    pub rising: u32,
    pub falling: u32,
    pub total: u32,
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefCooledStock {
    pub code: SymbolCode,
    pub name: String,
    pub high: f64,
    pub close: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefClosingBell {
    pub kospi: MarketBriefMarketDay,
    pub kosdaq: MarketBriefMarketDay,
    pub flow: MarketBriefSentence,
    pub investors: Vec<MarketBriefInvestorPoint>,
    pub events: Vec<MarketBriefMoment>,
    pub reasons: Vec<MarketBriefReason>,
    pub cooled: MarketBriefSentence,
    pub cooled_stocks: Vec<MarketBriefCooledStock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefStreak {
    pub theme: String,
    pub days: i32,
    pub percent: f64,
    pub daily: Vec<Option<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefTurned {
    pub theme: String,
    pub before: f64,
    pub now: f64,
    pub daily: Vec<Option<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefEveningStock {
    pub code: SymbolCode,
    pub name: String,
    pub close: f64,
    pub evening: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefTotals {
    pub market: MarketBriefMarket,
    pub individual_eok: f64,
    pub foreign_eok: f64,
    pub institution_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefBuying {
    pub name: String,
    pub days: u32,
    pub net_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefEvening {
    pub streak: MarketBriefSentence,
    pub streaks: Vec<MarketBriefStreak>,
    pub turned: Vec<MarketBriefTurned>,
    pub evening: MarketBriefSentence,
    pub evening_stocks: Vec<MarketBriefEveningStock>,
    pub flows: MarketBriefSentence,
    pub totals: Vec<MarketBriefTotals>,
    pub foreign_buying: Vec<MarketBriefBuying>,
    pub institution_buying: Vec<MarketBriefBuying>,
    pub filings: Vec<MarketBriefNews>,
    pub news: Vec<MarketBriefNews>,
    pub next: MarketBriefSentence,
    pub schedule: Vec<MarketBriefEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "slot")]
#[ts(export)]
pub enum MarketBriefBoard {
    #[serde(rename = "06")]
    Morning(MarketBriefMorning),
    #[serde(rename = "16")]
    ClosingBell(MarketBriefClosingBell),
    #[serde(rename = "20")]
    Evening(MarketBriefEvening),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBrief {
    pub date: KstDate,
    pub headline: String,
    pub lines: Vec<MarketBriefSentence>,
    pub board: MarketBriefBoard,
    pub sources: Vec<MarketBriefSource>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefs {
    pub date: Option<KstDate>,
    pub previous: Option<KstDate>,
    pub next: Option<KstDate>,
    pub briefs: Vec<MarketBrief>,
}
