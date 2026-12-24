use std::sync::Arc;

use serde::{Deserialize, Serialize};

mod assignment;
pub mod child;
pub mod flow;
mod global_indices;
pub mod hub;
mod job;
pub(crate) mod lane;
pub mod live_price;
pub mod live_tap;
pub mod micro;
pub mod minute;
pub mod move_reasons;
mod overview;
mod probe;
pub mod quotes;
pub mod rankings;
pub(crate) mod real_frame;
mod runner;
mod themes;
pub mod snapshot;
mod symbols;
mod trade_lane;
pub mod trade_minute;
mod usage;
mod vi;
pub mod whales;
mod wire;

pub use assignment::{AssignedJob, Assignment, AssignmentError, AssignmentPath, AssignmentStore, KeyOptions, Reload, SharedJobsCheck, SharedJobsOff, SharedJobsState};
pub use job::{JobCall, JobError, JobFuture, JobWindow, KiwoomLink, Market, SharedJob, Slice};
pub use hub::HubTapSetting;
pub use live_tap::{LiveTapConfig, LiveTapFeed, LiveTapWorker, TapParseStats, spawn_live_tap};
pub use overview::{
    ConnectorFactory, FuturesSamplesJob, IntradaySamplesJob, NightFuturesCollector, NightMinuteAggregator, active_night_session_start_day, night_session_end_at, run_night_session,
};
pub use runner::{JobLoop, LoopStats};
pub use usage::{LimitEvidence, UsageLog, UsageMinute, UsagePoller, judge_limit, usage_path};
pub use wire::{JobStat, TrMinute};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobName {
    Probe,
    KiwoomThemes,
    IntradayThemes,
    ViEvents,
    Overview,
    IntradaySamples,
    FuturesSamples,
    MarketFlowDays,
    NetLeaders,
    Featured,
    GlobalIndices,
    Snapshot,
    Rankings,
    Symbols,
    MoveReasons,
}

impl JobName {
    pub fn job(self) -> Arc<dyn SharedJob> {
        match self {
            JobName::Probe => Arc::new(probe::ProbeJob),
            JobName::KiwoomThemes => Arc::new(themes::KiwoomThemesJob::default()),
            JobName::IntradayThemes => Arc::new(themes::IntradayThemesJob),
            JobName::ViEvents => Arc::new(vi::ViEventsJob),
            JobName::Overview => Arc::new(overview::OverviewJob::default()),
            JobName::IntradaySamples => Arc::new(overview::IntradaySamplesJob::default()),
            JobName::FuturesSamples => Arc::new(overview::FuturesSamplesJob::default()),
            JobName::MarketFlowDays => Arc::new(overview::FlowDaysJob::default()),
            JobName::NetLeaders => Arc::new(overview::NetLeadersJob::default()),
            JobName::Featured => Arc::new(overview::FeaturedJob),
            JobName::GlobalIndices => Arc::new(global_indices::GlobalIndicesJob::default()),
            JobName::Snapshot => Arc::new(snapshot::SnapshotJob::default()),
            JobName::Rankings => Arc::new(rankings::RankingsJob::default()),
            JobName::Symbols => Arc::new(symbols::SymbolsJob::default()),
            JobName::MoveReasons => Arc::new(move_reasons::MoveReasonsJob::default()),
        }
    }
}
