use futures::future::BoxFuture;

use super::{Priority, SourceError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexFutures {
    Kospi200,
    Kosdaq150,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FuturesNet {
    pub individual_million_won: i64,
    pub foreign_million_won: i64,
    pub institution_million_won: i64,
    pub individual_contracts: Option<i64>,
    pub foreign_contracts: Option<i64>,
    pub institution_contracts: Option<i64>,
}

pub trait FuturesFlowSource: Send + Sync + 'static {
    fn is_open(&self) -> bool;
    fn intraday_futures(&self, futures: IndexFutures, priority: Priority) -> BoxFuture<'_, Result<Option<FuturesNet>, SourceError>>;
}
