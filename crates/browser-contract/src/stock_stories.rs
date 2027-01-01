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
pub struct StockStory {
    pub code: SymbolCode,
    pub name: String,
    pub date: KstDate,
    #[serde(rename = "type")]
    pub story_type: String,
    pub title: String,
    pub lead: String,
    pub up: Vec<StockStoryPoint>,
    pub down: Vec<StockStoryPoint>,
    pub events: Vec<StockStoryEvent>,
    pub watch: Vec<StockStoryWatch>,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StockStoryAnswer {
    pub story: Option<StockStory>,
    pub editions: Vec<StockStoryEdition>,
}
