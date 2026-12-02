use std::sync::Arc;

use axum::response::IntoResponse;

use crate::book_replay::BookReplay;
use crate::clock::Clock;
use crate::fresh_walls::FreshWallService;
use crate::http::{ApiFailure, AppState, SourceReads};
use crate::intraday_feed::ProgramTradeCache;
use crate::market_source::OverviewSource;
use crate::market_source::route::Picked;
use crate::micro_events::MicroEventService;
use crate::micro_series::DailyProgramCache;
use crate::premarket::PreMarketService;
use crate::screener::Screener;
use crate::shared_data::{CollectorPaths, SharedData};
use crate::symbols::Directory;

use super::Collected;

pub const SHARED_SOURCE_PAGES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceBudget {
    Owner,
    Shared,
}

impl SourceBudget {
    pub fn pages(self, wanted: usize) -> usize {
        match self {
            SourceBudget::Owner => wanted,
            SourceBudget::Shared => wanted.min(SHARED_SOURCE_PAGES),
        }
    }

    pub fn takes_custom_pages(self) -> bool {
        self == SourceBudget::Owner
    }

    pub fn walks_past_days(self) -> bool {
        self == SourceBudget::Owner
    }
}

pub trait CollectedHost: Send + Sync + 'static {
    type Failure: IntoResponse + Send + 'static;

    fn fail(&self, failure: ApiFailure) -> Self::Failure;
    fn clock(&self) -> &Clock;
    fn collector_paths(&self) -> CollectorPaths;
    fn collected(&self) -> &Arc<Collected>;
    fn book_replay(&self) -> &Arc<BookReplay>;
    fn shared_data(&self) -> &Arc<SharedData>;
    fn fresh_walls(&self) -> &Arc<FreshWallService>;
    fn micro_events(&self) -> &Arc<MicroEventService>;
    fn premarket(&self) -> &Arc<PreMarketService>;
    fn listing(&self) -> Option<Arc<Directory>>;
    fn source_reads(&self) -> SourceReads<'_>;
    fn source_budget(&self) -> SourceBudget;
    fn program_trades(&self) -> &ProgramTradeCache;
    fn daily_program(&self) -> &DailyProgramCache;
    fn overview_source(&self) -> Picked<dyn OverviewSource>;
    fn screener(&self) -> Option<&Screener>;
}

impl CollectedHost for AppState {
    type Failure = ApiFailure;

    fn fail(&self, failure: ApiFailure) -> ApiFailure {
        failure
    }

    fn clock(&self) -> &Clock {
        &self.clock
    }

    fn collector_paths(&self) -> CollectorPaths {
        self.collector_paths.snapshot()
    }

    fn collected(&self) -> &Arc<Collected> {
        &self.collected
    }

    fn book_replay(&self) -> &Arc<BookReplay> {
        &self.book_replay
    }

    fn shared_data(&self) -> &Arc<SharedData> {
        &self.shared_data
    }

    fn fresh_walls(&self) -> &Arc<FreshWallService> {
        &self.fresh_walls
    }

    fn micro_events(&self) -> &Arc<MicroEventService> {
        &self.micro_events
    }

    fn premarket(&self) -> &Arc<PreMarketService> {
        &self.premarket
    }

    fn listing(&self) -> Option<Arc<Directory>> {
        self.symbols.updates().borrow().clone()
    }

    fn source_reads(&self) -> SourceReads<'_> {
        SourceReads::of(self)
    }

    fn source_budget(&self) -> SourceBudget {
        SourceBudget::Owner
    }

    fn program_trades(&self) -> &ProgramTradeCache {
        &self.program_trades
    }

    fn daily_program(&self) -> &DailyProgramCache {
        &self.daily_program
    }

    fn overview_source(&self) -> Picked<dyn OverviewSource> {
        crate::market_overview::overview_source(self)
    }

    fn screener(&self) -> Option<&Screener> {
        Some(&self.screener)
    }
}
