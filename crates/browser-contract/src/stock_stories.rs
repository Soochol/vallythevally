use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum StockStorySourceKind {
    Fact,
    Article,
    Filing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryArticle {
    pub date: KstDate,
    pub seq: String,
    pub press_code: String,
    pub category_code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStorySource {
    pub id: String,
    pub kind: StockStorySourceKind,
    pub label: String,
    pub date: Option<KstDate>,
    pub press: Option<String>,
    pub article: Option<StockStoryArticle>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryPoint {
    pub title: String,
    pub text: String,
    pub status: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum StockStoryDirection {
    Up,
    Down,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryEvent {
    pub date: KstDate,
    pub text: String,
    pub direction: StockStoryDirection,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryWatch {
    pub when: String,
    pub title: String,
    pub text: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryScene {
    pub from: KstDate,
    pub name: String,
    pub title: String,
    pub happened: String,
    pub thought: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryQuarter {
    pub year: i32,
    pub quarter: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryQuestion {
    pub title: String,
    pub when: String,
    #[serde(default)]
    pub due: Option<KstDate>,
    #[serde(default)]
    pub answered_by: Option<StockStoryQuarter>,
    pub known: String,
    pub unknown: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStory {
    pub code: SymbolCode,
    pub name: String,
    pub date: KstDate,
    #[serde(rename = "type")]
    pub story_type: String,
    pub title: String,
    pub lead: String,
    #[serde(default)]
    pub why: Option<String>,
    #[serde(default)]
    pub year_scenes: Vec<StockStoryScene>,
    #[serde(default)]
    pub five_year_scenes: Vec<StockStoryScene>,
    #[serde(default)]
    pub questions: Vec<StockStoryQuestion>,
    #[serde(default)]
    pub up: Vec<StockStoryPoint>,
    #[serde(default)]
    pub down: Vec<StockStoryPoint>,
    #[serde(default)]
    pub events: Vec<StockStoryEvent>,
    #[serde(default)]
    pub watch: Vec<StockStoryWatch>,
    #[serde(default)]
    pub breaks: Vec<String>,
    pub sources: Vec<StockStorySource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryEdition {
    pub date: KstDate,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum StockFactWeight {
    Rewrite,
    Listed,
    Routine,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockFact {
    pub receipt_no: String,
    pub date: KstDate,
    pub line: String,
    pub weight: StockFactWeight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum StockBusinessBasis {
    Segment,
    Product,
    Region,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockBusinessPart {
    pub name: String,
    pub about: String,
    pub share: f64,
    pub amount: Option<f64>,
    pub before: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockBusiness {
    pub line: String,
    pub receipt_no: String,
    pub year: i32,
    pub quarter: u8,
    pub basis: Option<StockBusinessBasis>,
    pub parts: Vec<StockBusinessPart>,
    pub overlaps: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryAnswer {
    pub business: Option<StockBusiness>,
    pub story: Option<StockStory>,
    pub editions: Vec<StockStoryEdition>,
    pub facts: Vec<StockFact>,
}
