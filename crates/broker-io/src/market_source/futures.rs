use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;

use super::{Priority, SourceError};
use crate::kis::futures_master::FuturesContract;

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

#[derive(Debug, Clone, PartialEq)]
pub struct FuturesPriceQuote {
    pub contract_code: String,
    pub contract_month: String,
    pub price: f64,
    pub base_price: f64,
    pub basis: Option<f64>,
    pub open_interest: Option<i64>,
    pub volume: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FuturesMinuteBar {
    pub at: KstTime,
    pub price: f64,
    pub volume: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FuturesMinuteBackfill {
    pub base_price: Option<f64>,
    pub bars: Vec<FuturesMinuteBar>,
}

pub trait FuturesPriceSource: Send + Sync + 'static {
    fn is_open(&self) -> bool;
    fn current_price(&self, contract: &FuturesContract, priority: Priority) -> BoxFuture<'_, Result<FuturesPriceQuote, SourceError>>;
    fn minute_bars(&self, contract: &FuturesContract, date: KstDate, up_to: TimeOfDay, priority: Priority) -> BoxFuture<'_, Result<FuturesMinuteBackfill, SourceError>>;
}
