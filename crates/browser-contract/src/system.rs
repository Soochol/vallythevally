use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Broker, UnixSeconds};
use crate::rankings::{RankingKind, RankingKindChoices};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum DaemonJudgment {
    Checking,
    Down,
    Unresponsive,
    Healthy,
    VersionMismatch,
}

impl DaemonJudgment {
    pub fn warrants_notice(self) -> bool {
        matches!(self, DaemonJudgment::Down | DaemonJudgment::Unresponsive)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KeySource {
    Env,
    File,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomLinkState {
    NoKey,
    Disconnected,
    Connecting,
    Connected,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomConnectStep {
    CheckingKey,
    Token,
    IssueInterval,
    Symbols,
    Realtime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomAtStart {
    Connects,
    KeptDisconnected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomLinkProblem {
    AuthBlocked8050,
    KeyNeedsCheck,
    IssueIntervalWait,
    AuthUncertain,
    Network,
    TokenFileUnusable,
    PathStopped,
    KeyFileUnusable,
    UpstreamNotAnswering,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomEnvironment {
    #[default]
    Real,
    Mock,
}

impl KiwoomEnvironment {
    pub fn as_str(self) -> &'static str {
        match self {
            KiwoomEnvironment::Real => "real",
            KiwoomEnvironment::Mock => "mock",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomLinkStatus {
    pub environment: KiwoomEnvironment,
    pub key_source: KeySource,
    pub app_key_tail: Option<String>,
    pub credential_id: Option<String>,
    pub state: KiwoomLinkState,
    pub problem: Option<KiwoomLinkProblem>,
    pub message: String,
    pub retry_at: Option<UnixSeconds>,
    pub needs_acknowledgement: bool,
    pub step: Option<KiwoomConnectStep>,
    pub token_expires_at: Option<UnixSeconds>,
    pub realtime_registered: Option<u32>,
    pub symbol_count: Option<u32>,
    pub registered_ip: Option<RegisteredIp>,
    pub at_start: Option<KiwoomAtStart>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum OverviewFeature {
    Index,
    Sectors,
    Flow,
    IntradayFlow,
    Turnover,
    Streaks,
    StockInvestors,
    ForeignHoldings,
    StockProgramDaily,
}

impl OverviewFeature {
    pub const ALL: [OverviewFeature; 9] = [
        OverviewFeature::Index,
        OverviewFeature::Sectors,
        OverviewFeature::Flow,
        OverviewFeature::IntradayFlow,
        OverviewFeature::Turnover,
        OverviewFeature::Streaks,
        OverviewFeature::StockInvestors,
        OverviewFeature::ForeignHoldings,
        OverviewFeature::StockProgramDaily,
    ];

    pub fn label(self) -> &'static str {
        match self {
            OverviewFeature::Index => "시장 개요 지수·등락 종목 수",
            OverviewFeature::Sectors => "시장 개요 업종 지도",
            OverviewFeature::Flow => "시장 개요 기간 수급",
            OverviewFeature::IntradayFlow => "시장 개요 오늘 누적선",
            OverviewFeature::Turnover => "시장 개요 거래대금 추이",
            OverviewFeature::Streaks => "시장 개요 연속 매매",
            OverviewFeature::StockInvestors => "종목 투자자 일별 순매수",
            OverviewFeature::ForeignHoldings => "종목 외국인 보유",
            OverviewFeature::StockProgramDaily => "종목 일별 프로그램매매",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MarketFeature {
    Directory,
    Fundamentals,
    Quotes,
    DayBars,
    WeekBars,
    MonthBars,
    YearBars,
    MinuteBars,
    IndexBars,
    OrderBook,
    Trades,
    ProgramTrades,
    RegularCalendarBars,
}

impl MarketFeature {
    pub const ALL: [MarketFeature; 13] = [
        MarketFeature::Directory,
        MarketFeature::Fundamentals,
        MarketFeature::Quotes,
        MarketFeature::DayBars,
        MarketFeature::WeekBars,
        MarketFeature::MonthBars,
        MarketFeature::YearBars,
        MarketFeature::MinuteBars,
        MarketFeature::IndexBars,
        MarketFeature::OrderBook,
        MarketFeature::Trades,
        MarketFeature::ProgramTrades,
        MarketFeature::RegularCalendarBars,
    ];

    pub fn label(self) -> &'static str {
        match self {
            MarketFeature::Directory => "종목 목록",
            MarketFeature::Fundamentals => "종목 기본 정보",
            MarketFeature::Quotes => "현재가",
            MarketFeature::DayBars => "일봉",
            MarketFeature::WeekBars => "주봉",
            MarketFeature::MonthBars => "월봉",
            MarketFeature::YearBars => "연봉",
            MarketFeature::MinuteBars => "분봉",
            MarketFeature::IndexBars => "지수 봉",
            MarketFeature::OrderBook => "호가",
            MarketFeature::Trades => "당일 체결",
            MarketFeature::ProgramTrades => "당일 프로그램매매",
            MarketFeature::RegularCalendarBars => "정규장 일봉 이상",
        }
    }

    pub fn for_series(key: domain::SeriesKey) -> impl Iterator<Item = MarketFeature> {
        let period = match key.period {
            domain::Period::Day => MarketFeature::DayBars,
            domain::Period::Week => MarketFeature::WeekBars,
            domain::Period::Month | domain::Period::Quarter => MarketFeature::MonthBars,
            domain::Period::Year => MarketFeature::YearBars,
            domain::Period::M1 | domain::Period::M3 | domain::Period::M5 | domain::Period::M10 | domain::Period::M15 | domain::Period::M30 | domain::Period::M60 | domain::Period::M120 | domain::Period::M240 => MarketFeature::MinuteBars,
        };
        matches!(key.feed, domain::Feed::Index(_)).then_some(MarketFeature::IndexBars).into_iter().chain([period])
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FeedBrokerStatus {
    pub broker: Broker,
    pub ranking_kinds: Vec<RankingKind>,
    pub ranking_choices: Vec<RankingKindChoices>,
    pub overview_features: Vec<OverviewFeature>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MarketSourceStatus {
    pub broker: Broker,
    pub key_id: Option<String>,
    pub alias: Option<String>,
    pub state: KiwoomLinkState,
    pub problem: Option<KiwoomLinkProblem>,
    pub step: Option<KiwoomConnectStep>,
    pub retry_at: Option<UnixSeconds>,
    pub features: Vec<MarketFeature>,
    pub feed_broker: Option<FeedBrokerStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomUsage {
    pub last_minute_started_at: Option<UnixSeconds>,
    pub total_rate_limited: u32,
    pub trs: Vec<KiwoomUsageTr>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomUsageTr {
    pub api_id: String,
    pub limit: u32,
    pub last_minute: KiwoomUsageMinute,
    pub total_sent: u32,
    pub total_rate_limited: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomUsageMinute {
    pub sent: u32,
    pub max_per_second: u32,
    pub max_wait_ms: u32,
    pub rate_limited: u32,
    pub resent: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RegisteredIp {
    pub ip: String,
    pub at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PublicIpCheck {
    pub ip: String,
    pub checked_at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RegisteredIpInput {
    pub ip: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKeyInput {
    pub app_key: String,
    pub app_secret: String,
    #[serde(default)]
    #[ts(optional)]
    pub account_no: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub hts_id: Option<String>,
}

impl std::fmt::Debug for KiwoomKeyInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("KiwoomKeyInput([가림])")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomKeyBlock {
    TokenRejected,
    IpNotRegistered,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKey {
    pub key_id: String,
    pub alias: String,
    pub broker: Broker,
    pub source: KeySource,
    pub app_key_tail: Option<String>,
    pub market: bool,
    pub disabled: bool,
    pub blocked: Option<KiwoomKeyBlock>,
    pub reconnect_at: Option<UnixSeconds>,
    pub link: KiwoomLinkStatus,
    pub kis_account: Option<KisAccountListing>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KisAccountListing {
    pub account_tail: Option<String>,
    pub account_masked: Option<String>,
    pub hts_id_set: bool,
    pub source: KeySource,
}

#[derive(Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KisAccountInput {
    pub account_no: String,
    #[serde(default)]
    #[ts(optional)]
    pub hts_id: Option<String>,
}

impl std::fmt::Debug for KisAccountInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("KisAccountInput([가림])")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKeyList {
    pub limit: u32,
    pub keys: Vec<KiwoomKey>,
    pub ip_halt: Option<UnixSeconds>,
    pub key_file_problem: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKeyAdd {
    pub alias: String,
    pub app_key: String,
    pub app_secret: String,
    #[serde(default)]
    #[ts(optional)]
    pub broker: Option<Broker>,
    #[serde(default)]
    #[ts(optional)]
    pub account_no: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub hts_id: Option<String>,
}

impl std::fmt::Debug for KiwoomKeyAdd {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("KiwoomKeyAdd([가림])")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKeyAlias {
    pub alias: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomKeyDisabledInput {
    pub disabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomConnectInput {
    pub acknowledged: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KiwoomTargetKind {
    Kiwoom,
    Loopback,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KiwoomTarget {
    pub kind: KiwoomTargetKind,
    pub host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SystemSettings {
    pub environment: KiwoomEnvironment,
    pub bind: String,
    pub log_filter: String,
    pub static_dir: String,
    pub db_path: String,
    pub screener_db_path: String,
    pub financial_db_path: String,
    pub hoga_data_dir: Option<String>,
    pub shared_data_dir: Option<String>,
    pub screener_update_on_start: bool,
    pub token_path: String,
    pub key_path: String,
    pub lock_path: String,
    pub kiwoom_target: KiwoomTarget,
    pub server_version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ServerModeKind {
    Local,
    Public,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradingHoursOverride {
    pub date: String,
    pub open_minute: u16,
    pub close_minute: u16,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum VisitorAccess {
    #[default]
    Closed,
    Charts,
    Realtime,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ServerMode {
    pub mode: ServerModeKind,
    #[serde(default)]
    pub market_closed_today: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub closed_days: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub open_overrides: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub trading_hours: Option<Vec<TradingHoursOverride>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub visitor_access: Option<VisitorAccess>,
}
