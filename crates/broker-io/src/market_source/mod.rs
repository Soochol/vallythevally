mod directory;
mod error;
mod feature;
#[path = "futures.rs"]
mod index_futures;
mod generation;
pub mod health;
pub mod link;
mod overview;
pub mod rankings;
pub mod stream;
pub mod vi;
mod types;

use domain::{KstDate, SeriesKey, StockCode, Venue};
use futures::future::BoxFuture;

pub use directory::{Directory, MAX_LIST_PAGES, SearchFilter, directory_of, normalize};
pub use error::{SourceError, SourceFailure};
pub use feature::{MarketFeature, MarketFeatures};
pub use index_futures::{
    FuturesFlowSource, FuturesMinuteBackfill, FuturesMinuteBar, FuturesNet, FuturesPriceQuote, FuturesPriceSource, IndexFutures,
};
pub use generation::{GenerationScoped, GenerationTicket, SourceGeneration};
pub use overview::*;
pub use types::{
    ChartPage, Cursor, DaySummary, MergeScope, OrderBookSnapshot, PeriodBar, Priority, QuoteRow, RegularClose, ScreenerListing, StockFundamentals, TapePage,
};

use browser_contract as api;

pub trait MarketSource: Send + Sync + 'static {
    fn features(&self) -> MarketFeatures;

    fn outage(&self) -> Option<SourceError>;
    fn list_outage(&self) -> Option<SourceError>;
    fn until_outage(&self) -> BoxFuture<'_, SourceError>;
    fn until_list_outage(&self) -> BoxFuture<'_, SourceError>;

    fn directory(&self, priority: Priority) -> BoxFuture<'_, Result<Directory, SourceError>>;
    fn fundamentals(&self, code: StockCode, priority: Priority) -> BoxFuture<'_, Result<Option<StockFundamentals>, SourceError>>;
    fn quotes(&self, rows: Vec<(StockCode, Venue)>, priority: Priority) -> BoxFuture<'_, Result<Vec<QuoteRow>, SourceError>>;
    fn day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>>;
    fn regular_close(&self, _code: StockCode, _base: KstDate, _priority: Priority) -> BoxFuture<'_, Result<Option<RegularClose>, SourceError>> {
        Box::pin(async { Ok(None) })
    }
    fn chart_page(&self, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> BoxFuture<'_, Result<ChartPage, SourceError>>;
    fn order_book(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<OrderBookSnapshot, SourceError>>;
    fn trades_page(&self, code: StockCode, venue: Venue, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::TradePrint>, SourceError>>;
    fn trades_cursor_at(&self, _until_sec: u32) -> Option<Cursor> {
        None
    }
    fn program_trades_page(&self, code: StockCode, today: KstDate, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::ProgramTradePoint>, SourceError>>;
    fn supports_past_program_trades(&self) -> bool {
        false
    }
}
