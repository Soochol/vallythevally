use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::SymbolCode;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexMembers {
    pub kospi200: Vec<SymbolCode>,
    pub kosdaq150: Vec<SymbolCode>,
    pub krx300: Vec<SymbolCode>,
}
