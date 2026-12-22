use std::sync::Arc;

use axum::response::IntoResponse;

use crate::book_replay::BookReplay;
use crate::clock::Clock;
use crate::fresh_walls::FreshWallService;
use crate::http::{ApiFailure, AppState, SourceReads};
use crate::intraday_feed::ProgramTradeCache;
use crate::investor_days::InvestorDayCache;
use crate::market_source::OverviewSource;
use crate::market_source::route::Picked;
use crate::micro_events::MicroEventService;
use crate::micro_series::DailyProgramCache;
use crate::move_reasons::MoveReasonCache;
use crate::premarket::PreMarketService;
use crate::screener::Screener;
use crate::shared_data::{CollectorPaths, SharedData};
use crate::symbols::Directory;

use crate::collected::Collected;

pub const SHARED_SOURCE_PAGES: usize = 3;
pub const SHARED_HISTORY_DAYS: i64 = 366;
pub const SHARED_COLLECTED_DAYS: i64 = 10;
pub const SHARED_WATCH_SYMBOLS: usize = 40;
pub const MAX_MICRO_SERIES_POINTS: i64 = 20_000;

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

    pub fn earliest_history(self, today: domain::KstDate) -> Option<domain::KstDate> {
        match self {
            SourceBudget::Owner => None,
            SourceBudget::Shared => Some(today.add_days(-SHARED_HISTORY_DAYS)),
        }
    }

    pub fn caches_empty_program_days(self) -> bool {
        self == SourceBudget::Shared
    }

    pub fn collected_days(self, wanted: i64) -> i64 {
        match self {
            SourceBudget::Owner => wanted,
            SourceBudget::Shared => wanted.min(SHARED_COLLECTED_DAYS),
        }
    }

    pub fn watch_symbols(self, wanted: usize) -> usize {
        match self {
            SourceBudget::Owner => wanted,
            SourceBudget::Shared => wanted.min(SHARED_WATCH_SYMBOLS),
        }
    }

    pub fn micro_series_points(self) -> i64 {
        match self {
            SourceBudget::Owner | SourceBudget::Shared => MAX_MICRO_SERIES_POINTS,
        }
    }
}

#[derive(Clone, Copy)]
pub struct CollectedServices<'a> {
    pub collected: &'a Arc<Collected>,
    pub book_replay: &'a Arc<BookReplay>,
    pub shared_data: &'a Arc<SharedData>,
    pub fresh_walls: &'a Arc<FreshWallService>,
    pub micro_events: &'a Arc<MicroEventService>,
    pub move_reasons: &'a Arc<MoveReasonCache>,
    pub premarket: &'a Arc<PreMarketService>,
    pub program_trades: &'a ProgramTradeCache,
    pub daily_program: &'a DailyProgramCache,
    pub investor_days: &'a InvestorDayCache,
}

pub trait CollectedHost: Send + Sync + Sized + 'static {
    type Failure: IntoResponse + Send + 'static;

    fn fail(&self, failure: ApiFailure) -> Self::Failure;
    fn clock(&self) -> &Clock;
    fn collector_paths(&self) -> CollectorPaths;
    fn services(&self) -> CollectedServices<'_>;
    fn listing(&self) -> Option<Arc<Directory>>;
    fn source_reads(&self) -> SourceReads<'_>;
    fn source_budget(&self) -> SourceBudget;
    fn overview_source(&self) -> Option<Picked<dyn OverviewSource>>;
    fn screener(&self) -> Option<&Screener>;
    fn live_expected_history(&self) -> Option<&crate::market::hub::HubHandle> {
        None
    }

    fn answer<T>(&self, work: impl Future<Output = Result<T, ApiFailure>> + Send) -> impl Future<Output = Result<T, Self::Failure>> + Send {
        async move { work.await.map_err(|failure| self.fail(failure)) }
    }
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

    fn services(&self) -> CollectedServices<'_> {
        CollectedServices {
            collected: &self.collected,
            book_replay: &self.book_replay,
            shared_data: &self.shared_data,
            fresh_walls: &self.fresh_walls,
            micro_events: &self.micro_events,
            move_reasons: &self.move_reasons,
            premarket: &self.premarket,
            program_trades: &self.program_trades,
            daily_program: &self.daily_program,
            investor_days: &self.investor_days,
        }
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

    fn overview_source(&self) -> Option<Picked<dyn OverviewSource>> {
        Some(crate::market_overview::overview_source(self))
    }

    fn screener(&self) -> Option<&Screener> {
        Some(&self.screener)
    }

    fn live_expected_history(&self) -> Option<&crate::market::hub::HubHandle> {
        Some(&self.hub)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shared_budget_caps_pages_and_history_while_the_owner_keeps_them() {
        let today = domain::KstDate::new(2026, 11, 9).unwrap();
        assert_eq!((SourceBudget::Owner.pages(30), SourceBudget::Shared.pages(30), SourceBudget::Shared.pages(2)), (30, SHARED_SOURCE_PAGES, 2));
        assert_eq!(SourceBudget::Owner.earliest_history(today), None);
        assert_eq!(SourceBudget::Shared.earliest_history(today), Some(today.add_days(-SHARED_HISTORY_DAYS)));
        assert_eq!((SourceBudget::Owner.collected_days(31), SourceBudget::Shared.collected_days(31), SourceBudget::Shared.collected_days(3)), (31, SHARED_COLLECTED_DAYS, 3));
        assert_eq!((SourceBudget::Owner.watch_symbols(200), SourceBudget::Shared.watch_symbols(200)), (200, SHARED_WATCH_SYMBOLS));
        assert_eq!((SourceBudget::Owner.micro_series_points(), SourceBudget::Shared.micro_series_points()), (MAX_MICRO_SERIES_POINTS, MAX_MICRO_SERIES_POINTS));
        assert!(SourceBudget::Owner.takes_custom_pages() && SourceBudget::Owner.walks_past_days() && !SourceBudget::Owner.caches_empty_program_days());
        assert!(!SourceBudget::Shared.takes_custom_pages() && !SourceBudget::Shared.walks_past_days() && SourceBudget::Shared.caches_empty_program_days());
    }
}
