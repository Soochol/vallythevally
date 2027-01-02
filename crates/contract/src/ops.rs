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
    pub story_use: OpsCell<Vec<OpsStoryUse>>,
    pub hub: OpsCell<OpsHubStatus>,
    pub connections: OpsCell<OpsConnectionUse>,
    pub visitors: OpsCell<OpsConnectionUse>,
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
    #[ts(as = "OpsCell<u32>")]
    pub daily_budget_micros: OpsCell<i64>,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsStoryUse {
    pub date: String,
    pub task: String,
    pub model: String,
    #[ts(type = "number")]
    pub calls: i64,
    #[ts(type = "number")]
    pub input_tokens: i64,
    #[ts(type = "number")]
    pub output_tokens: i64,
    #[ts(type = "number")]
    pub cost_micros: i64,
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
    #[serde(default)]
    pub connections: Option<u32>,
    #[serde(default)]
    pub max_connections: Option<u32>,
    #[serde(default)]
    pub rejected_connections: Option<u64>,
    #[serde(default)]
    pub visitor_connections: Option<u32>,
    #[serde(default)]
    pub max_visitor_connections: Option<u32>,
    #[serde(default)]
    pub rejected_visitor_connections: Option<u64>,
    #[serde(default)]
    pub max_visitor_symbols: Option<u32>,
    #[serde(default)]
    pub max_visitor_connections_per_address: Option<u32>,
    #[serde(default)]
    pub max_connections_per_account: Option<u32>,
    pub stats: OpsHubStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsConnectionUse {
    pub connections: u32,
    pub limit: u32,
    #[ts(type = "number")]
    pub rejected: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum OpsTrafficRange {
    Today,
    Week,
    Month,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsTraffic {
    pub range: OpsTrafficRange,
    #[ts(type = "number")]
    pub from: i64,
    pub step_secs: u32,
    pub connections: Vec<Option<u32>>,
    pub visitor_connections: Vec<Option<u32>>,
    #[ts(type = "Array<number | null>")]
    pub refused_connections: Vec<Option<u64>>,
    #[ts(type = "Array<number | null>")]
    pub refused_reads: Vec<Option<u64>>,
    pub unknown_minutes: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsFeedLag {
    pub range: OpsTrafficRange,
    #[ts(type = "number")]
    pub from: i64,
    pub step_secs: u32,
    pub median_secs: Vec<Option<u32>>,
    pub max_secs: Vec<Option<u32>>,
    pub gateway_ms: Vec<Option<u32>>,
    pub internet_ms: Vec<Option<u32>>,
    pub gateway_lost: Vec<Option<u32>>,
    pub internet_lost: Vec<Option<u32>>,
}

pub const MAX_REALTIME_CONNECTIONS: u32 = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsRealtimeLimits {
    pub max_connections: u32,
    pub max_visitor_connections: u32,
}

impl OpsRealtimeLimits {
    pub const fn is_allowed(self) -> bool {
        0 < self.max_visitor_connections && self.max_visitor_connections < self.max_connections && self.max_connections <= MAX_REALTIME_CONNECTIONS
    }
}

pub const USAGE_CEILINGS: OpsUsageCeilings = OpsUsageCeilings {
    visitor_symbols: 100,
    visitor_connections_per_address: 100,
    connections_per_account: 50,
    assist_day_calls: 1_000,
    assist_month_calls: 10_000,
    mail_daily: 10_000,
};

const fn within(value: u32, ceiling: u32) -> bool {
    1 <= value && value <= ceiling
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsUsageCeilings {
    pub visitor_symbols: u32,
    pub visitor_connections_per_address: u32,
    pub connections_per_account: u32,
    pub assist_day_calls: u32,
    pub assist_month_calls: u32,
    pub mail_daily: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsFeedLimits {
    pub visitor_symbols: u32,
    pub visitor_connections_per_address: u32,
    pub connections_per_account: u32,
}

impl OpsFeedLimits {
    pub const fn is_allowed(self) -> bool {
        within(self.visitor_symbols, USAGE_CEILINGS.visitor_symbols)
            && within(self.visitor_connections_per_address, USAGE_CEILINGS.visitor_connections_per_address)
            && within(self.connections_per_account, USAGE_CEILINGS.connections_per_account)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsAssistCalls {
    pub day_calls: u32,
    pub month_calls: u32,
}

impl OpsAssistCalls {
    pub const fn is_allowed(self) -> bool {
        within(self.day_calls, USAGE_CEILINGS.assist_day_calls) && within(self.month_calls, USAGE_CEILINGS.assist_month_calls) && self.day_calls <= self.month_calls
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsMailLimit {
    pub daily_limit: u32,
}

impl OpsMailLimit {
    pub const fn is_allowed(self) -> bool {
        within(self.daily_limit, USAGE_CEILINGS.mail_daily)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsMailControl {
    pub server_configured: bool,
    pub daily_limit: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum VisitorAccess {
    #[default]
    Closed,
    Charts,
    Realtime,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum SignupGate {
    #[default]
    Open,
    Paused,
}

impl VisitorAccess {
    pub const fn as_str(self) -> &'static str {
        match self {
            VisitorAccess::Closed => "closed",
            VisitorAccess::Charts => "charts",
            VisitorAccess::Realtime => "realtime",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        [VisitorAccess::Closed, VisitorAccess::Charts, VisitorAccess::Realtime].into_iter().find(|access| access.as_str() == text)
    }
}

impl SignupGate {
    pub const fn as_str(self) -> &'static str {
        match self {
            SignupGate::Open => "open",
            SignupGate::Paused => "paused",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        [SignupGate::Open, SignupGate::Paused].into_iter().find(|gate| gate.as_str() == text)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsSignup {
    pub gate: SignupGate,
    pub max_accounts: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsVisitorAccessChange {
    pub visitor_access: VisitorAccess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsServiceSettings {
    pub visitor_access: VisitorAccess,
    pub signup: OpsSignup,
    pub realtime_limits: Option<OpsRealtimeLimits>,
    pub realtime_connections_ceiling: u32,
    pub feed_limits: Option<OpsFeedLimits>,
    pub assist: OpsAssistControl,
    pub assist_calls: OpsAssistCalls,
    pub mail: OpsMailControl,
    pub usage_ceilings: OpsUsageCeilings,
}

pub const MAX_ASSIST_DAILY_BUDGET_MICROS: i64 = 100_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsAssistSettings {
    pub enabled: bool,
    #[ts(type = "number")]
    pub daily_budget_micros: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct OpsAssistChange {
    pub enabled: Option<bool>,
    #[ts(type = "number | null")]
    pub daily_budget_micros: Option<i64>,
}

impl OpsAssistChange {
    pub fn is_allowed(self) -> bool {
        self.daily_budget_micros.is_none_or(|budget| (1..=MAX_ASSIST_DAILY_BUDGET_MICROS).contains(&budget))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct OpsAssistControl {
    pub enabled: bool,
    #[ts(type = "number")]
    pub daily_budget_micros: i64,
    pub key_configured: bool,
    #[ts(type = "number")]
    pub daily_budget_ceiling_micros: i64,
}
