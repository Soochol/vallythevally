//! 순수 도메인 타입. IO와 시계가 없다. 현재 시각은 언제나 인자로 받는다(backend.md §1).

mod aggregate;
mod bar;
mod fresh_wall;
mod listing;
mod micro;
mod period;
mod price;
mod symbol;
mod time;
mod trade;

pub use aggregate::{Aggregator, Applied, CurrentBar, IgnoreReason, SeedBoundary, aggregate};
pub use bar::{BarSession, BarSource, ConfirmedBar, Ohlcv, OhlcvError, REGULAR_CLOSE_MINUTE, REGULAR_OPEN, REGULAR_OPEN_MINUTE, REGULAR_TRADE_END, SeriesKey, TradedGrowth};
pub use fresh_wall::{FRESH_WALL_DEFAULT_WINDOW_MS, FreshWall, FreshWallChange, FreshWallConfig, FreshWallTracker};
pub use listing::{AuditStatus, Listing, ListingRow, classify};
pub use micro::{BookSideLevel, MicroConfig, MicroEvent, MicroEventDetector, MicroEventKind, MicroSide, OfiSnapshot};
pub use period::{Bucket, CLOSE_GRACE_SECS, Period, PeriodError, SESSION_CLOSE, SESSION_OPEN};
pub use price::{Price, Volume, Won};
pub use symbol::{Feed, IndexCode, Market, StockCode, Symbol, SymbolError, SymbolInfo, SymbolKind, Venue};
pub use time::{KstDate, KstTime, TimeOfDay, Weekday};
pub use trade::{TRADING_OPEN, Trade, TradeTimeError, resolve_trade_time};
