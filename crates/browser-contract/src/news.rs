use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::KstDate;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum NewsScope {
    #[default]
    Symbol,
    Related,
    All,
}

impl NewsScope {
    pub fn is_default(self) -> bool {
        self == NewsScope::Symbol
    }

    pub fn normalized(self) -> Option<Self> {
        (!self.is_default()).then_some(self)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NewsItem {
    pub id: String,
    pub date: KstDate,
    pub time: String,
    pub seq: String,
    pub press_code: String,
    pub category_code: String,
    pub press_name: String,
    pub title: String,
    pub symbols: Vec<String>,
    pub symbol_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NewsPage {
    pub items: Vec<NewsItem>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NewsArticle {
    pub id: String,
    pub press_name: Option<String>,
    pub title: Option<String>,
    pub body_html: String,
}
