use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, SymbolCode, UnixSeconds};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MoveReasonDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MoveReasonThemeSource {
    Recommended,
    Kiwoom,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonPeer {
    pub code: String,
    pub name: String,
    pub change_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum MoveReasonDetail {
    News {
        reason: String,
        press: String,
        article_time: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        article_date: Option<KstDate>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        theme_name: Option<String>,
    },
    Theme {
        source: MoveReasonThemeSource,
        theme_name: String,
        member_count: u32,
        same_direction_count: u32,
        average_change_pct: f64,
        peers: Vec<MoveReasonPeer>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonItem {
    pub since: UnixSeconds,
    pub detail: MoveReasonDetail,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasons {
    pub symbol: SymbolCode,
    pub direction: Option<MoveReasonDirection>,
    pub items: Vec<MoveReasonItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonHistoryItem {
    pub since: UnixSeconds,
    pub held_secs: u32,
    pub detail: MoveReasonDetail,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonHistoryMove {
    pub direction: MoveReasonDirection,
    pub peak_change_pct: f64,
    pub reasons: Vec<MoveReasonHistoryItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonHistoryDay {
    pub date: KstDate,
    pub moves: Vec<MoveReasonHistoryMove>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonHistory {
    pub symbol: SymbolCode,
    pub days: Vec<MoveReasonHistoryDay>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum MoveReasonPrimary {
    News {
        reason: String,
        press: String,
        article_time: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        article_date: Option<KstDate>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        theme_name: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(optional, as = "Option<bool>")]
        disclosure: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        article_title: Option<String>,
    },
    Theme {
        source: MoveReasonThemeSource,
        theme_name: String,
        same_direction_count: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonListEntry {
    pub symbol: SymbolCode,
    pub name: String,
    pub direction: MoveReasonDirection,
    pub change_pct: f64,
    pub change_pct_at: UnixSeconds,
    pub since: UnixSeconds,
    #[serde(default)]
    #[ts(type = "number")]
    pub traded_million_won: u64,
    pub primary: MoveReasonPrimary,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveReasonList {
    pub direction: MoveReasonDirection,
    pub items: Vec<MoveReasonListEntry>,
}
