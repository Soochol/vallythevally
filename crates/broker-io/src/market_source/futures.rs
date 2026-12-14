use futures::future::BoxFuture;

use super::{Priority, SourceError};

pub use browser_contract::IndexFutures;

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
