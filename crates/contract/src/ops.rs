use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum Role {
    Operator,
    CatalogEditor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsSurface {
    Status,
    Collector,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", content = "value", rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsCell<T> {
    Known(T),
    Unknown,
}

impl<T> From<Option<T>> for OpsCell<T> {
    fn from(value: Option<T>) -> Self {
        value.map_or(OpsCell::Unknown, OpsCell::Known)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsStatus {
    pub accounts: OpsAccounts,
    pub reads: OpsReads,
    pub shared_data: OpsCell<Vec<OpsBoard>>,
    pub screener_copy: OpsCell<OpsScreenerCopy>,
    pub upstream: OpsCell<OpsUpstream>,
    pub assist: OpsAssist,
    pub hub: OpsCell<OpsHubStatus>,
    #[ts(type = "number")]
    pub generated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsAccounts {
    pub count: OpsCell<u32>,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsReads {
    pub rejections: Vec<OpsRejections>,
    pub query_lanes: OpsCell<OpsQueryLanes>,
    pub backtest: OpsCell<OpsBacktestQueue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsReadClass {
    Source,
    Shared,
    PatternSearch,
    Backtest,
    BacktestSweep,
    ClientIp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsRejections {
    pub class: OpsReadClass,
    #[ts(type = "number")]
    pub count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsQueryLanes {
    pub open: u32,
    pub cooling: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsBacktestQueue {
    pub running: u32,
    pub waiting: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsBoardKind {
    Symbols,
    SnapshotKrx,
    SnapshotCombined,
    SnapshotNxt,
    Rankings,
    SourceThemes,
    IntradayThemes,
    ViEvents,
    MarketOverview,
    LivePrice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsBoard {
    pub kind: OpsBoardKind,
    #[ts(type = "number | null")]
    pub as_of: Option<i64>,
    #[ts(type = "number | null")]
    pub trading_secs_since: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsScreenerCopy {
    pub enabled: bool,
    #[ts(type = "number | null")]
    pub generation: Option<u64>,
    #[ts(type = "number | null")]
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsSourcePhase {
    Up,
    Suspect,
    Outage,
    Probing,
    Recovering,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsUpstream {
    pub phase: OpsSourcePhase,
    #[ts(type = "number")]
    pub observed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsAssist {
    pub enabled: bool,
    pub today: OpsCell<OpsAssistUsage>,
    pub month: OpsCell<OpsAssistUsage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsAssistUsage {
    #[ts(type = "number")]
    pub calls: i64,
    #[ts(type = "number")]
    pub cost_micros: i64,
    #[ts(type = "number")]
    pub held_micros: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsHubStatus {
    pub connections: u32,
    #[ts(type = "number")]
    pub batches: u64,
    #[ts(type = "number")]
    pub frames_sent: u64,
    #[ts(type = "number")]
    pub frames_dropped: u64,
    pub tap: OpsTapStatus,
    pub whale_source: bool,
    #[serde(default)]
    pub received_to_queued: OpsFeedLatency,
    #[serde(default)]
    pub queued_to_written: OpsFeedLatency,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsFeedLatency {
    #[ts(type = "number")]
    pub within_10_ms: u64,
    #[ts(type = "number")]
    pub within_50_ms: u64,
    #[ts(type = "number")]
    pub within_200_ms: u64,
    #[ts(type = "number")]
    pub within_1000_ms: u64,
    #[ts(type = "number")]
    pub slower: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsTapStatus {
    pub plan_loaded: bool,
    pub collected_symbols: u32,
    pub interrupted_streams: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsHubHealth {
    pub hub: u32,
    pub stats: OpsHubStatus,
}
