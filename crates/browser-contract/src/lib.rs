//! 브라우저 계약(backend.md §8). 이 모듈의 타입만 JSON으로 나가고 들어온다.
//! ts-rs가 `web/src/api/generated/`에 TypeScript 정의를 쓴다(`cargo test`).

pub mod chart;
pub mod chart_day_levels;
pub mod common;
pub mod documents;
pub mod error;
pub mod financials;
pub mod index_members;
pub mod journal;
pub mod leading_sectors;
pub mod market_briefs;
pub mod market_overview;
pub mod market_query;
pub mod memo;
pub mod move_reasons;
pub mod news;
pub mod orders;
pub mod quotes;
pub mod rankings;
pub mod replay;
pub mod screener;
pub mod stock_stories;
pub mod symbol_logos;
pub mod system;
pub mod ws;

#[cfg(test)]
mod tests;

pub use chart::*;
pub use chart_day_levels::*;
pub use common::*;
pub use documents::*;
pub use error::*;
pub use financials::*;
pub use index_members::*;
pub use journal::*;
pub use leading_sectors::*;
pub use market_briefs::*;
pub use market_query::*;
pub use move_reasons::*;
pub use news::*;
pub use orders::*;
pub use quotes::*;
pub use rankings::*;
pub use replay::*;
pub use screener::*;
pub use stock_stories::*;
pub use symbol_logos::*;
pub use system::*;
pub use ws::*;
