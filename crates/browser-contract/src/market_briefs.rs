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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefSentence {
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum MarketBriefOriginal {
    Article(StockStoryArticle),
    Page { link: String },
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
    pub article: MarketBriefOriginal,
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
    pub evening: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefChart {
    pub opened: u16,
    pub path: Vec<(u16, f64)>,
    pub settled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefGauge {
    pub name: String,
    pub unit: MarketBriefUnit,
    pub value: f64,
    pub change: f64,
    pub chart: Option<MarketBriefChart>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMove {
    pub name: String,
    pub percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefIssue {
    pub title: String,
    pub text: String,
    pub themes: Vec<MarketBriefMove>,
    pub stocks: Vec<MarketBriefStock>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefNote {
    pub title: String,
    pub text: String,
    pub stocks: Vec<MarketBriefStock>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefNoteGroup {
    pub name: String,
    pub notes: Vec<MarketBriefNote>,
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
pub struct MarketBriefLine {
    pub name: String,
    pub percent: f64,
    pub path: Vec<(u16, f64)>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefTurn {
    pub time: String,
    pub name: String,
    pub percent: f64,
    pub low: bool,
    pub foreign_eok: Option<f64>,
    pub institution_eok: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefSupply {
    pub name: String,
    pub path: Vec<(u16, f64)>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefFlow {
    pub opened: u16,
    pub lines: Vec<MarketBriefLine>,
    pub beats: Vec<MarketBriefMoment>,
    pub turns: Vec<MarketBriefTurn>,
    pub supply: Vec<MarketBriefSupply>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketBriefFigureKind {
    Level,
    Change,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefFigure {
    pub name: String,
    pub kind: MarketBriefFigureKind,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefStep {
    pub when: String,
    pub title: String,
    pub text: String,
    pub figures: Vec<MarketBriefFigure>,
    pub abroad: Vec<MarketBriefSentence>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefLinked {
    pub title: String,
    pub text: String,
    pub us: Vec<MarketBriefFigure>,
    pub stocks: Vec<MarketBriefStock>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefMorning {
    pub session: KstDate,
    pub overnight: bool,
    pub priced: KstDate,
    pub gauges: Vec<MarketBriefGauge>,
    pub story: Vec<MarketBriefStep>,
    pub linked: Vec<MarketBriefLinked>,
    pub company: Vec<MarketBriefNote>,
    pub rest: Vec<MarketBriefNote>,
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
    pub individual_eok: f64,
    pub foreign_eok: f64,
    pub institution_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefSurge {
    pub code: SymbolCode,
    pub name: String,
    pub high: f64,
    pub percent: f64,
    pub text: Option<String>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefThemeDay {
    pub name: String,
    pub percent: f64,
    pub rising: u32,
    pub total: u32,
    pub text: Option<String>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefThemes {
    pub risen: Vec<MarketBriefThemeDay>,
    pub fallen: Vec<MarketBriefThemeDay>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefNetTrade {
    pub code: SymbolCode,
    pub name: String,
    pub net_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefLeaders {
    pub market: String,
    pub investor: String,
    pub bought: Vec<MarketBriefNetTrade>,
    pub sold: Vec<MarketBriefNetTrade>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefClosingBell {
    pub kospi: MarketBriefMarketDay,
    pub kosdaq: MarketBriefMarketDay,
    pub flow: MarketBriefFlow,
    pub issues: Vec<MarketBriefIssue>,
    pub themes: MarketBriefThemes,
    pub leaders: Vec<MarketBriefLeaders>,
    pub company: Vec<MarketBriefNote>,
    pub surges: Vec<MarketBriefSurge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefStreak {
    pub theme: String,
    pub days: u32,
    pub percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefTurned {
    pub theme: String,
    pub before: f64,
    pub now: f64,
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
pub struct MarketBriefBuying {
    pub name: String,
    pub days: u32,
    pub net_eok: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MarketBriefEvening {
    pub lead: Vec<MarketBriefStock>,
    pub issues: Vec<MarketBriefIssue>,
    pub rest: Vec<MarketBriefNoteGroup>,
    pub streaks: Vec<MarketBriefStreak>,
    pub turned: Vec<MarketBriefTurned>,
    pub foreign_buying: Vec<MarketBriefBuying>,
    pub institution_buying: Vec<MarketBriefBuying>,
    pub evening_stocks: Vec<MarketBriefEveningStock>,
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
    pub summary: MarketBriefSentence,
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
