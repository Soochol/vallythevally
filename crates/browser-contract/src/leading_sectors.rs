use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode, UnixSeconds};
use crate::stock_stories::StockStoryArticle;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectorStar {
    pub met: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectorStars {
    pub recent: LeadingSectorStar,
    pub settled: LeadingSectorStar,
    pub direct: LeadingSectorStar,
    pub money: LeadingSectorStar,
    pub new_market: LeadingSectorStar,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectorArticle {
    pub press: String,
    pub url: String,
    pub date: KstDate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectorMember {
    pub symbol: SymbolCode,
    pub name: String,
    pub price: f64,
    pub change_rate: f64,
    pub high_rate: f64,
    #[ts(type = "number")]
    pub traded_million_won: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSector {
    pub name: String,
    pub summary: String,
    pub article: LeadingSectorArticle,
    pub stars: LeadingSectorStars,
    pub members: Vec<LeadingSectorMember>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectorsDay {
    pub date: KstDate,
    pub as_of: UnixSeconds,
    pub sectors: Vec<LeadingSector>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub enum IntradaySectorArticle {
    Web { url: String },
    News { article: StockStoryArticle },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct IntradaySectorReason {
    pub summary: String,
    pub press: String,
    pub date: KstDate,
    pub article: IntradaySectorArticle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct IntradaySector {
    pub name: String,
    pub since: UnixSeconds,
    pub reason: Option<IntradaySectorReason>,
    pub members: Vec<LeadingSectorMember>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct IntradaySectorsDay {
    pub date: KstDate,
    pub as_of: UnixSeconds,
    pub sectors: Vec<IntradaySector>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LeadingSectors {
    pub today: KstDate,
    pub is_today: bool,
    pub is_shown_day: bool,
    pub latest: Option<LeadingSectorsDay>,
    pub intraday: Option<IntradaySectorsDay>,
}
