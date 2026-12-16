use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::SymbolCode;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolLogo {
    pub symbol: SymbolCode,
    pub svg: String,
}
