//! 설정(backend.md §11). `VALLY_ENV_FILE`이 가리키는 파일을 읽고, 프로세스 환경변수가 그 값을 덮는다.

use std::collections::BTreeMap;
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::KstTime;

use crate::api::KiwoomEnvironment;
use crate::kiwoom::wire::parse_kst_datetime;

pub use kiwoom_core::secret::Secret;
pub use crate::kis::auth::KisCredentials;
pub use crate::kis::token_file::KIS_TOKEN_FILE_NAME;
pub use crate::kiwoom::auth::KiwoomCredentials;

pub const KIS_BASE_URL: &str = "https://openapi.koreainvestment.com:9443";
pub const KIS_WS_URL: &str = "ws://ops.koreainvestment.com:21000";
pub const KIS_MASTER_BASE_URL: &str = "https://new.real.download.dws.co.kr";
const KIS_BASE_HOST: &str = "openapi.koreainvestment.com";
const KIS_BASE_PORT: u16 = 9443;
const KIS_WS_HOST: &str = "ops.koreainvestment.com";
const KIS_WS_PORT: u16 = 21000;

pub const KIWOOM_BASE_URL: &str = "https://api.kiwoom.com";
pub const KIWOOM_WS_URL: &str = "wss://api.kiwoom.com:10000/api/dostk/websocket";
pub const KIWOOM_MOCK_BASE_URL: &str = "https://mockapi.kiwoom.com";
pub const KIWOOM_MOCK_WS_URL: &str = "wss://mockapi.kiwoom.com:10000/api/dostk/websocket";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TailnetHosts(Vec<String>);

impl TailnetHosts {
    pub fn parse(value: &str) -> Result<Self, ConfigError> {
        if value.trim().is_empty() {
            return Ok(TailnetHosts::default());
        }
        let mut names: Vec<String> = Vec::new();
        for entry in value.split(',') {
            let name = entry.trim().to_ascii_lowercase();
            if !is_tailnet_authority(&name) {
                return Err(ConfigError(format!("VALLY_TAILNET_HOSTS는 server.<tailnet>.ts.net 또는 443이 아닌 포트가 붙은 server.<tailnet>.ts.net:<포트> 형식의 MagicDNS 전체 이름을 쉼표로 구분해 적습니다. 443 포트, 스킴, 경로, 와일드카드, IP, 빈 항목은 안 됩니다: {entry:?}")));
            }
            if !names.contains(&name) {
                names.push(name);
            }
        }
        Ok(TailnetHosts(names))
    }

    pub fn contains(&self, host: &str) -> bool {
        self.0.iter().any(|name| name.eq_ignore_ascii_case(host))
    }
}

fn is_tailnet_authority(entry: &str) -> bool {
    match entry.split_once(':') {
        Some((name, port)) => is_magic_dns_name(name) && is_explicit_tailnet_port(port),
        None => is_magic_dns_name(entry),
    }
}

fn is_explicit_tailnet_port(port: &str) -> bool {
    !port.is_empty() && !port.starts_with('0') && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|number| number != 443)
}

fn is_magic_dns_name(name: &str) -> bool {
    let Some(machine_and_tailnet) = name.strip_suffix(".ts.net") else { return false };
    let mut labels = machine_and_tailnet.split('.');
    let valid_label = |label: &str| !label.is_empty() && !label.starts_with('-') && !label.ends_with('-') && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    labels.clone().count() >= 2 && labels.all(valid_label)
}

/// 받는 주소. 루프백만 받는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BindAddr(SocketAddr);

impl BindAddr {
    pub fn parse(s: &str) -> Result<Self, ConfigError> {
        let addr: SocketAddr = s
            .parse()
            .map_err(|_| ConfigError(format!("VALLY_BIND가 주소 형식이 아닙니다: {s}")))?;
        let loopback = match addr.ip() {
            IpAddr::V4(ip) => ip.is_loopback(),
            IpAddr::V6(ip) => ip.is_loopback(),
        };
        if loopback {
            Ok(BindAddr(addr))
        } else {
            Err(ConfigError(format!("VALLY_BIND는 루프백 주소(127.0.0.0/8, ::1)만 됩니다: {s}")))
        }
    }

    pub fn socket_addr(self) -> SocketAddr {
        self.0
    }
}


pub const REGISTERED_IP_FILE_NAME: &str = "kiwoom-ip.json";

pub const ANTHROPIC_KEY: &str = "ANTHROPIC_API_KEY";

const KNOWN_KEYS: &[&str] = &[
    "VALLY_LLM_MODEL",
    "VALLY_LLM_BASE_URL",
    "VALLY_LLM_FALLBACKS",
    "VALLY_LLM_DAY_CALLS",
    "VALLY_LLM_MONTH_CALLS",
    "VALLY_LLM_DAY_TOKENS",
    "VALLY_LLM_MONTH_TOKENS",
    "VALLY_LLM_MAX_OUTPUT",
    "VALLY_LLM_MIN_INTERVAL_SECS",
    "VALLY_ENV_FILE",
    "VALLY_KIWOOM_ENV",
    "VALLY_KIWOOM_MOCK_APP_KEY",
    "VALLY_KIWOOM_MOCK_APP_SECRET",
    "VALLY_KIWOOM_APP_KEY",
    "VALLY_KIWOOM_APP_SECRET",
    "VALLY_KIWOOM_BASE_URL",
    "VALLY_KIWOOM_WS_URL",
    "VALLY_KIS_APP_KEY",
    "VALLY_KIS_APP_SECRET",
    "VALLY_KIS_BASE_URL",
    "VALLY_KIS_WS_URL",
    "VALLY_KIS_TOKEN_PATH",
    "VALLY_KIS_ACCOUNT_NO",
    "VALLY_KIS_HTS_ID",
    "VALLY_CLOCK_START",
    "VALLY_DB_PATH",
    "VALLY_SCREENER_DB_PATH",
    "VALLY_SCREENER_COPY_PATH",
    "VALLY_SCREENER_MODE",
    "VALLY_SCREENER_UPDATE_ON_START",
    "VALLY_SCREENER_SNAPSHOT_STALE_SECS",
    "VALLY_LOCK_PATH",
    "VALLY_TOKEN_PATH",
    "VALLY_KIWOOM_KEY_PATH",
    "VALLY_BIND",
    "VALLY_TAILNET_HOSTS",
    "VALLY_TELEGRAM_BOT_TOKEN",
    "VALLY_TELEGRAM_CHAT_ID",
    "VALLY_STATIC_DIR",
    "VALLY_LOG",
    "VALLY_NAVER_BASE_URL",
    "VALLY_KRX_API_KEY",
    "VALLY_KRX_BASE_URL",
    "VALLY_KIS_MASTER_BASE_URL",
    "VALLY_ETF_COLLECT",
    "VALLY_ETF_CALL_SPACING_MILLIS",
    "VALLY_ETF_PDF_DIR",
    "VALLY_ETF_SHARES_DIR",
    "VALLY_ETF_SHARES_BACKFILL_DAYS",
    "VALLY_SYMBOL_READY_WAIT_MILLIS",
    "VALLY_PUBLIC_IP_URL",
    "VALLY_FINANCIAL_DB_PATH",
    "VALLY_MARKET_SAMPLES_DIR",
    "VALLY_KIWOOM_THEMES_COLLECT",
    "VALLY_KIWOOM_THEMES_DIR",
    "VALLY_WHALES_DIR",
    "VALLY_COLLECTOR_SOCKET",
    "VALLY_COLLECTOR_TELEGRAM",
    "VALLY_SHARED_DATA_DIR",
    "VALLY_SHARED_DATA_POLL_MILLIS",
    "VALLY_HOGA_DATA_DIR",
    "VALLY_HOGA_ARCHIVE_DIR",
    "VALLY_WATCHDOG_TIMEOUT_SECS",
    "VALLY_WATCHDOG_INTERVAL_SECS",
    "VALLY_WATCHDOG_DUMP_DIR",
    DUCKDB_THREADS_ENV,
    "VALLY_HTTP_SLOW_MS",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScreenerMode {
    #[default]
    Writer,
    Copy,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub kiwoom_environment: KiwoomEnvironment,
    pub kiwoom_credentials: Option<KiwoomCredentials>,
    pub kiwoom_base_url: String,
    pub kiwoom_ws_url: String,
    pub kis_credentials: Option<KisCredentials>,
    pub kis_account: crate::kiwoom::keys::KisAccountSettings,
    pub kis_base_url: String,
    pub kis_ws_url: String,
    pub kis_token_path: Option<PathBuf>,
    /// 시험용. 서버 시계가 이 KST 시각에서 시작해 실제 시간만큼 흐른다. 실제 키움 주소와 함께 주면 시작하지 않는다.
    pub clock_start: Option<KstTime>,
    pub lock_path: PathBuf,
    pub token_path: PathBuf,
    pub kiwoom_key_path: PathBuf,
    pub bind: BindAddr,
    pub tailnet_hosts: TailnetHosts,
    pub static_dir: PathBuf,
    /// 사용자 자료 SQLite 파일(§7.1). 상대 경로면 서버 작업 디렉터리 기준.
    pub db_path: PathBuf,
    pub screener_db_path: PathBuf,
    pub screener_copy_path: Option<PathBuf>,
    pub screener_mode: ScreenerMode,
    pub screener_update_on_start: bool,
    pub screener_snapshot_stale_limit: Duration,
    pub log_filter: String,
    pub naver_base_url: String,
    pub krx_api_key: Option<Secret<String>>,
    pub krx_base_url: String,
    pub kis_master_base_url: String,
    pub etf_collect: bool,
    pub etf_call_spacing: Duration,
    pub etf_pdf_dir: PathBuf,
    pub etf_shares_dir: PathBuf,
    pub etf_shares_backfill_days: u32,
    pub symbol_ready_wait: Duration,
    pub public_ip_url: String,
    pub financial_db_path: PathBuf,
    pub market_samples_dir: PathBuf,
    pub kiwoom_themes_collect: bool,
    pub kiwoom_themes_dir: PathBuf,
    pub whales_dir: PathBuf,
    pub collector_socket: Option<PathBuf>,
    pub collector_telegram: Option<PathBuf>,
    pub shared_data: Option<crate::shared_data::SharedDataSettings>,
    pub hoga_data_dir: Option<PathBuf>,
    pub hoga_archive_dir: Option<PathBuf>,
    pub assist: crate::script_assist::AssistSettings,
    pub watchdog: Option<crate::watchdog::WatchdogConfig>,
    pub duckdb_threads: usize,
    pub http_log: crate::http_log::HttpLogConfig,
}

fn hoga_data_dir(vars: &BTreeMap<String, String>) -> Result<Option<PathBuf>, ConfigError> {
    absolute_dir_var(vars, "VALLY_HOGA_DATA_DIR")
}

fn hoga_archive_dir(vars: &BTreeMap<String, String>) -> Result<Option<PathBuf>, ConfigError> {
    absolute_dir_var(vars, "VALLY_HOGA_ARCHIVE_DIR")
}

fn absolute_dir_var(vars: &BTreeMap<String, String>, key: &str) -> Result<Option<PathBuf>, ConfigError> {
    let Some(dir) = vars.get(key).filter(|v| !v.is_empty()) else { return Ok(None) };
    let dir = PathBuf::from(dir);
    if !dir.is_absolute() {
        return Err(ConfigError(format!("{key}은 절대 경로입니다: {}", dir.display())));
    }
    Ok(Some(dir))
}

fn shared_data_settings(vars: &BTreeMap<String, String>) -> Result<Option<crate::shared_data::SharedDataSettings>, ConfigError> {
    let Some(dir) = vars.get("VALLY_SHARED_DATA_DIR").filter(|v| !v.is_empty()) else { return Ok(None) };
    let dir = PathBuf::from(dir);
    if !dir.is_absolute() {
        return Err(ConfigError(format!("VALLY_SHARED_DATA_DIR은 절대 경로입니다: {}", dir.display())));
    }
    let poll = match vars.get("VALLY_SHARED_DATA_POLL_MILLIS").filter(|v| !v.is_empty()) {
        None => crate::shared_data::DEFAULT_POLL,
        Some(s) => match s.parse::<u64>() {
            Ok(millis) if millis > 0 => Duration::from_millis(millis),
            _ => return Err(ConfigError(format!("VALLY_SHARED_DATA_POLL_MILLIS는 1 이상의 정수입니다: {s}"))),
        },
    };
    Ok(Some(crate::shared_data::SharedDataSettings { dir, poll }))
}

const DEFAULT_ETF_SHARES_BACKFILL_DAYS: u32 = 60;
const MAX_ETF_SHARES_BACKFILL_DAYS: u32 = 250;

fn etf_shares_backfill_days(vars: &BTreeMap<String, String>) -> Result<u32, ConfigError> {
    match vars.get("VALLY_ETF_SHARES_BACKFILL_DAYS").filter(|v| !v.is_empty()) {
        None => Ok(DEFAULT_ETF_SHARES_BACKFILL_DAYS),
        Some(s) => match s.parse::<u32>() {
            Ok(days) if (1..=MAX_ETF_SHARES_BACKFILL_DAYS).contains(&days) => Ok(days),
            _ => Err(ConfigError(format!("VALLY_ETF_SHARES_BACKFILL_DAYS는 1~{MAX_ETF_SHARES_BACKFILL_DAYS} 정수입니다: {s}"))),
        },
    }
}

const OFFICIAL_NAVER_BASE_URL: &str = "https://stock.naver.com";
const OFFICIAL_KRX_BASE_URL: &str = "https://data-dbg.krx.co.kr";

fn loopback_positive_millis(
    vars: &BTreeMap<String, String>,
    key: &str,
    default: Duration,
    loopback_ready: bool,
    requirement: &str,
) -> Result<Duration, ConfigError> {
    match vars.get(key).filter(|v| !v.is_empty()) {
        None => Ok(default),
        Some(s) => {
            if !loopback_ready {
                return Err(ConfigError(format!("{key}는 {requirement}와만 쓸 수 있습니다")));
            }
            match s.parse::<u64>() {
                Ok(millis) if millis > 0 => Ok(Duration::from_millis(millis)),
                _ => Err(ConfigError(format!("{key}는 1 이상의 정수입니다: {s}"))),
            }
        }
    }
}

fn screener_snapshot_stale_limit(vars: &BTreeMap<String, String>) -> Result<Duration, ConfigError> {
    match vars.get("VALLY_SCREENER_SNAPSHOT_STALE_SECS").filter(|v| !v.is_empty()) {
        None => Ok(crate::shared_data::DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT),
        Some(s) => match s.parse::<u64>() {
            Ok(secs) if secs > 0 => Ok(Duration::from_secs(secs)),
            _ => Err(ConfigError(format!("VALLY_SCREENER_SNAPSHOT_STALE_SECS는 1 이상의 정수입니다: {s}"))),
        },
    }
}

pub const DUCKDB_THREADS_ENV: &str = "VALLY_DUCKDB_THREADS";
pub const DEFAULT_DUCKDB_THREADS: usize = 4;
pub const MAX_DUCKDB_THREADS: usize = 64;

pub fn parse_duckdb_threads(raw: &str) -> Option<usize> {
    raw.trim().parse::<usize>().ok().filter(|&n| (1..=MAX_DUCKDB_THREADS).contains(&n))
}

pub fn default_duckdb_threads() -> usize {
    std::env::var(DUCKDB_THREADS_ENV)
        .ok()
        .as_deref()
        .and_then(parse_duckdb_threads)
        .unwrap_or(DEFAULT_DUCKDB_THREADS)
}

pub fn normalize_duckdb_threads(threads: usize) -> usize {
    threads.clamp(1, MAX_DUCKDB_THREADS)
}

fn duckdb_threads(vars: &BTreeMap<String, String>) -> Result<usize, ConfigError> {
    match vars.get(DUCKDB_THREADS_ENV).filter(|v| !v.is_empty()) {
        None => Ok(DEFAULT_DUCKDB_THREADS),
        Some(raw) => parse_duckdb_threads(raw).ok_or_else(|| {
            ConfigError(format!("{DUCKDB_THREADS_ENV}는 1~{MAX_DUCKDB_THREADS} 정수입니다: {raw}"))
        }),
    }
}

fn watchdog_config(vars: &BTreeMap<String, String>, db_path: &Path) -> Result<Option<crate::watchdog::WatchdogConfig>, ConfigError> {
    let interval = match vars.get("VALLY_WATCHDOG_INTERVAL_SECS").filter(|v| !v.is_empty()) {
        None => crate::watchdog::DEFAULT_INTERVAL,
        Some(s) => match s.parse::<u64>() {
            Ok(secs) if (1..=crate::watchdog::MAX_INTERVAL_SECS).contains(&secs) => Duration::from_secs(secs),
            _ => return Err(ConfigError(format!("VALLY_WATCHDOG_INTERVAL_SECS는 1~{} 정수입니다: {s}", crate::watchdog::MAX_INTERVAL_SECS))),
        },
    };
    let timeout = match vars.get("VALLY_WATCHDOG_TIMEOUT_SECS").filter(|v| !v.is_empty()).map(String::as_str) {
        None => Some(crate::watchdog::DEFAULT_TIMEOUT),
        Some("0") | Some("off") => None,
        Some(s) => match s.parse::<u64>() {
            Ok(secs) if (1..=crate::watchdog::MAX_TIMEOUT_SECS).contains(&secs) => Some(Duration::from_secs(secs)),
            _ => return Err(ConfigError(format!("VALLY_WATCHDOG_TIMEOUT_SECS는 1~{} 정수이거나 0, off입니다: {s}", crate::watchdog::MAX_TIMEOUT_SECS))),
        },
    };
    let dump_dir = vars
        .get("VALLY_WATCHDOG_DUMP_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| db_path.with_file_name(crate::watchdog::DEFAULT_DUMP_DIR_NAME));
    timeout
        .map(|timeout| crate::watchdog::WatchdogConfig::new(interval, timeout, dump_dir).map_err(|err| ConfigError(err.to_string())))
        .transpose()
}

fn http_log_config(vars: &BTreeMap<String, String>) -> Result<crate::http_log::HttpLogConfig, ConfigError> {
    match vars.get("VALLY_HTTP_SLOW_MS").filter(|v| !v.is_empty()) {
        None => Ok(crate::http_log::HttpLogConfig::default()),
        Some(s) => s
            .parse::<u64>()
            .ok()
            .and_then(|ms| crate::http_log::HttpLogConfig::from_millis(ms).ok())
            .ok_or_else(|| {
                ConfigError(format!(
                    "VALLY_HTTP_SLOW_MS는 {}~{} 정수입니다: {s}",
                    crate::http_log::MIN_SLOW_THRESHOLD_MS,
                    crate::http_log::MAX_SLOW_THRESHOLD_MS
                ))
            }),
    }
}

const RETIRED_FINANCIAL_KEYS: &[&str] = &["OPENDART_API_KEY", "VALLY_FINANCIAL_AUTOMATIC", "VALLY_DART_BASE_URL", "VALLY_KIND_BASE_URL"];
const RETIRED_ACCOUNT_KEYS: &[&str] = &[
    "VALLY_ACCOUNT_SERVER_URL",
    "VALLY_API_URL",
    "VALLY_ACCOUNT_STATE_PATH",
    "VALLY_COLLECTOR_ADMINS",
    "VALLY_PUBLIC_BIND",
    "VALLY_PUBLIC_ORIGIN",
    "VALLY_PUBLIC_ACCOUNT_DB_PATH",
    "VALLY_PUBLIC_GOOGLE_CLIENT_ID",
    "VALLY_PUBLIC_GOOGLE_CLIENT_SECRET",
    "VALLY_PUBLIC_GOOGLE_AUTHORIZE_URL",
    "VALLY_PUBLIC_GOOGLE_TOKEN_URL",
    "VALLY_PUBLIC_NAVER_CLIENT_ID",
    "VALLY_PUBLIC_NAVER_CLIENT_SECRET",
    "VALLY_PUBLIC_NAVER_AUTHORIZE_URL",
    "VALLY_PUBLIC_NAVER_TOKEN_URL",
    "VALLY_PUBLIC_NAVER_PROFILE_URL",
    "VALLY_PUBLIC_ACCOUNT_LIMIT",
    "VALLY_PUBLIC_PENDING_LOGIN_LIMIT",
    "VALLY_PUBLIC_BLOCKED_ACCOUNTS",
    "VALLY_PUBLIC_ACCOUNT_RATE",
    "VALLY_PUBLIC_ACCOUNT_BURST",
    "VALLY_PUBLIC_LIGHT_COST",
    "VALLY_PUBLIC_TOTAL_RATE",
    "VALLY_PUBLIC_TOTAL_BURST",
    "VALLY_PUBLIC_ANON_RATE",
    "VALLY_PUBLIC_ANON_BURST",
    "VALLY_PUBLIC_LOGIN_PER_MINUTE",
    "VALLY_PUBLIC_LOGIN_PER_IP_PER_MINUTE",
    "VALLY_PUBLIC_CLIENT_IP_HEADER",
    "VALLY_PUBLIC_MAX_IN_FLIGHT",
    "VALLY_PUBLIC_ACCOUNT_IN_FLIGHT",
    "VALLY_PUBLIC_ANON_IN_FLIGHT",
    "VALLY_PUBLIC_REQUEST_TIMEOUT_SECS",
    "VALLY_PUBLIC_SCREENER_ACCOUNT_PER_MINUTE",
    "VALLY_PUBLIC_PATTERN_SIMILAR_ACCOUNT_PER_MINUTE",
    "VALLY_PUBLIC_SCREENER_LIVE_JUDGES_PER_MINUTE",
    "VALLY_PUBLIC_SCREENER_LIVE_SCREENS_PER_ACCOUNT",
    "VALLY_PUBLIC_SCREENER_STATUS_CACHE_SECS",
    "VALLY_PUBLIC_KIWOOM_ACCOUNT_IN_FLIGHT",
    "VALLY_PUBLIC_MARKET_CONCURRENCY",
    "VALLY_PUBLIC_RANKINGS_CONCURRENCY",
    "VALLY_PUBLIC_BOARD_CONCURRENCY",
    "VALLY_PUBLIC_FLOW_CONCURRENCY",
    "VALLY_PUBLIC_FLOW_TR_PER_MINUTE",
    "VALLY_PUBLIC_FLOW_ACCOUNT_TR_PER_MINUTE",
    "VALLY_PUBLIC_FLOW_FETCH_CONCURRENCY",
    "VALLY_PUBLIC_BOARD_TR_PER_WINDOW",
    "VALLY_PUBLIC_KIWOOM_SENDS_PER_WINDOW",
    "VALLY_PUBLIC_MARKET_CACHE_SECS",
    "VALLY_PUBLIC_RANKING_MAX_PAGES",
    "VALLY_PUBLIC_SCREENER_CONCURRENCY",
    "VALLY_PUBLIC_SCREENER_TOTAL_PER_MINUTE",
];

fn retired_keys_warning(vars: &BTreeMap<String, String>, keys: &[&str], detail: &str) -> Option<String> {
    let present: Vec<&str> = keys.iter().copied().filter(|key| vars.get(*key).is_some_and(|value| !value.is_empty())).collect();
    (!present.is_empty()).then(|| format!("{}는 서버가 더 쓰지 않아 무시합니다. {detail}. 설정에서 지우세요", present.join(", ")))
}

/// 설정을 읽으며 모은 경고. 로그를 켜기 전에 읽으므로 호출자가 나중에 남긴다.
pub type ConfigWarnings = Vec<String>;

impl Config {
    pub fn collector_paths(&self) -> crate::shared_data::CollectorPaths {
        crate::shared_data::CollectorPaths::new(
            self.hoga_data_dir.clone(),
            self.shared_data.as_ref().map(|settings| settings.dir.clone()),
        )
        .with_archive(self.hoga_archive_dir.clone())
    }

    pub fn from_env() -> Result<(Config, ConfigWarnings), ConfigError> {
        let process: BTreeMap<String, String> = std::env::vars().filter(|(k, _)| k.starts_with("VALLY_") || k == "OPENDART_API_KEY" || k == ANTHROPIC_KEY).collect();
        let file = match process.get("VALLY_ENV_FILE") {
            Some(path) => read_env_file(Path::new(path))?,
            None => BTreeMap::new(),
        };
        Config::from_vars(file, process, default_lock_path, default_token_path, default_kiwoom_key_path)
    }

    pub fn from_values(vars: BTreeMap<String, String>) -> Result<(Config, ConfigWarnings), ConfigError> {
        let missing = |key: &'static str| move || Err(ConfigError(format!("{key}를 적어야 합니다")));
        Config::from_vars(BTreeMap::new(), vars, missing("VALLY_LOCK_PATH"), missing("VALLY_TOKEN_PATH"), missing("VALLY_KIWOOM_KEY_PATH"))
    }

    /// 파일 값 위에 프로세스 값을 덮어 설정을 만든다.
    pub(crate) fn from_vars(
        file: BTreeMap<String, String>,
        process: BTreeMap<String, String>,
        default_lock: impl FnOnce() -> Result<PathBuf, ConfigError>,
        default_token: impl FnOnce() -> Result<PathBuf, ConfigError>,
        default_key: impl FnOnce() -> Result<PathBuf, ConfigError>,
    ) -> Result<(Config, ConfigWarnings), ConfigError> {
        let mut vars = file;
        vars.extend(process);
        let warnings = vars
            .keys()
            .filter(|k| k.starts_with("VALLY_") && !KNOWN_KEYS.contains(&k.as_str()) && !RETIRED_FINANCIAL_KEYS.contains(&k.as_str()) && !RETIRED_ACCOUNT_KEYS.contains(&k.as_str()))
            .map(|k| format!("모르는 설정 키 {k}가 있습니다. 오타인지 확인하세요"))
            .chain(retired_keys_warning(&vars, RETIRED_ACCOUNT_KEYS, "계정 서버·공개 리스너가 퇴역했습니다"))
            .chain(retired_keys_warning(&vars, RETIRED_FINANCIAL_KEYS, "재무 자료 받기는 collector financials가 합니다"))
            .collect();
        let present = |k: &str| vars.get(k).filter(|v| !v.is_empty()).cloned();
        let url = |k: &str| vars.get(k).filter(|v| !v.is_empty()).map(|s| s.trim_end_matches('/').to_owned());
        let kiwoom_environment = match vars.get("VALLY_KIWOOM_ENV").map(String::as_str) {
            None | Some("real") => KiwoomEnvironment::Real,
            Some("mock") => KiwoomEnvironment::Mock,
            Some(_) => return Err(ConfigError("VALLY_KIWOOM_ENV는 real이나 mock입니다".into())),
        };
        let mock = kiwoom_environment == KiwoomEnvironment::Mock;
        let (official_base_url, official_ws_url) = if mock { (KIWOOM_MOCK_BASE_URL, KIWOOM_MOCK_WS_URL) } else { (KIWOOM_BASE_URL, KIWOOM_WS_URL) };
        let (kiwoom_base_url, kiwoom_ws_url) = match (url("VALLY_KIWOOM_BASE_URL"), url("VALLY_KIWOOM_WS_URL")) {
            (Some(base), Some(ws)) => (base, ws),
            (None, None) => (official_base_url.to_owned(), official_ws_url.to_owned()),
            _ => {
                return Err(ConfigError(format!(
                    "VALLY_KIWOOM_BASE_URL과 VALLY_KIWOOM_WS_URL은 둘 다 적거나 둘 다 비워 둡니다. 둘 다 비우면 투자구분 {}의 공식 키움({official_base_url}, {official_ws_url})을 씁니다",
                    kiwoom_environment.as_str()
                )));
            }
        };
        let kiwoom_credentials = if mock {
            if let Some(key) = ["VALLY_KIWOOM_APP_KEY", "VALLY_KIWOOM_APP_SECRET"].into_iter().find(|key| present(key).is_some()) {
                return Err(ConfigError(format!("VALLY_KIWOOM_ENV=mock이면 실전 키 변수 {key}를 쓰지 않습니다. 모의 키는 VALLY_KIWOOM_MOCK_APP_KEY와 VALLY_KIWOOM_MOCK_APP_SECRET에 적습니다")));
            }
            credentials_from(present("VALLY_KIWOOM_MOCK_APP_KEY"), present("VALLY_KIWOOM_MOCK_APP_SECRET"), "VALLY_KIWOOM_MOCK_APP_KEY", "VALLY_KIWOOM_MOCK_APP_SECRET")?
        } else {
            credentials_from(present("VALLY_KIWOOM_APP_KEY"), present("VALLY_KIWOOM_APP_SECRET"), "VALLY_KIWOOM_APP_KEY", "VALLY_KIWOOM_APP_SECRET")?
        };
        let clock_start = match vars.get("VALLY_CLOCK_START") {
            None => None,
            Some(s) => Some(parse_kst_datetime(s).ok_or_else(|| ConfigError(format!("VALLY_CLOCK_START는 KST YYYYMMDDHHMMSS입니다: {s}")))?),
        };
        let rest_endpoint = Endpoint::of("VALLY_KIWOOM_BASE_URL", &kiwoom_base_url, kiwoom_environment)?;
        if rest_endpoint != Endpoint::of("VALLY_KIWOOM_WS_URL", &kiwoom_ws_url, kiwoom_environment)? {
            return Err(ConfigError("VALLY_KIWOOM_BASE_URL과 VALLY_KIWOOM_WS_URL은 둘 다 실제 키움이거나 둘 다 루프백 주소여야 합니다".into()));
        }
        if clock_start.is_some() && rest_endpoint == Endpoint::Official {
            return Err(ConfigError("VALLY_CLOCK_START는 루프백 키움 주소(VALLY_KIWOOM_BASE_URL, VALLY_KIWOOM_WS_URL)와만 쓸 수 있습니다".into()));
        }
        let kis_urls = (url("VALLY_KIS_BASE_URL"), url("VALLY_KIS_WS_URL"));
        let kis_urls_given = kis_urls.0.is_some() || kis_urls.1.is_some();
        let (kis_base_url, kis_ws_url) = match kis_urls {
            (Some(base), Some(ws)) => (base, ws),
            (None, None) => (KIS_BASE_URL.to_owned(), KIS_WS_URL.to_owned()),
            _ => {
                return Err(ConfigError(format!("VALLY_KIS_BASE_URL과 VALLY_KIS_WS_URL은 둘 다 적거나 둘 다 비워 둡니다. 둘 다 비우면 공식 한투({KIS_BASE_URL}, {KIS_WS_URL})를 씁니다")));
            }
        };
        if mock && let Some(key) = ["VALLY_KIS_APP_KEY", "VALLY_KIS_APP_SECRET"].into_iter().find(|key| present(key).is_some()) {
            return Err(ConfigError(format!("VALLY_KIWOOM_ENV=mock이면 한투 키 변수 {key}를 쓰지 않습니다. 한투 키는 실전 서버만 씁니다")));
        }
        let kis_credentials = match (present("VALLY_KIS_APP_KEY"), present("VALLY_KIS_APP_SECRET")) {
            (Some(app_key), Some(app_secret)) => Some(KisCredentials { app_key: Secret::new(app_key), app_secret: Secret::new(app_secret) }),
            (None, None) => None,
            _ => return Err(ConfigError("VALLY_KIS_APP_KEY와 VALLY_KIS_APP_SECRET은 둘 다 적거나 둘 다 비워 둡니다".into())),
        };
        let kis_account = crate::kiwoom::keys::KisAccountSettings::read(present("VALLY_KIS_ACCOUNT_NO").as_deref(), present("VALLY_KIS_HTS_ID").as_deref()).map_err(|reason| ConfigError(format!("VALLY_KIS_ACCOUNT_NO·VALLY_KIS_HTS_ID: {reason}")))?;
        if kis_credentials.is_none() && let Some(key) = [("VALLY_KIS_ACCOUNT_NO", kis_account.number.is_some()), ("VALLY_KIS_HTS_ID", kis_account.hts_id.is_some())].into_iter().find_map(|(key, given)| given.then_some(key)) {
            return Err(ConfigError(format!("{key}는 한투 환경 키(VALLY_KIS_APP_KEY, VALLY_KIS_APP_SECRET)와 함께 씁니다")));
        }
        let kis_base_endpoint = KisEndpoint::of("VALLY_KIS_BASE_URL", &kis_base_url, KIS_BASE_HOST, KIS_BASE_PORT, "https")?;
        if kis_base_endpoint != KisEndpoint::of("VALLY_KIS_WS_URL", &kis_ws_url, KIS_WS_HOST, KIS_WS_PORT, "ws")? {
            return Err(ConfigError("VALLY_KIS_BASE_URL과 VALLY_KIS_WS_URL은 둘 다 실제 한투이거나 둘 다 루프백 주소여야 합니다".into()));
        }
        if clock_start.is_some() && (kis_credentials.is_some() || kis_urls_given) && kis_base_endpoint == KisEndpoint::Official {
            return Err(ConfigError("VALLY_CLOCK_START는 루프백 한투 주소(VALLY_KIS_BASE_URL, VALLY_KIS_WS_URL)와만 쓸 수 있습니다".into()));
        }
        let naver_base_url = public_or_loopback("VALLY_NAVER_BASE_URL", url("VALLY_NAVER_BASE_URL"), OFFICIAL_NAVER_BASE_URL)?;
        let krx_api_key = present("VALLY_KRX_API_KEY").map(Secret::new);
        let krx_base_url = public_or_loopback("VALLY_KRX_BASE_URL", url("VALLY_KRX_BASE_URL"), OFFICIAL_KRX_BASE_URL)?;
        let etf_call_spacing = loopback_positive_millis(
            &vars,
            "VALLY_ETF_CALL_SPACING_MILLIS",
            crate::etf::PDF_CALL_SPACING,
            naver_base_url != OFFICIAL_NAVER_BASE_URL && krx_base_url != OFFICIAL_KRX_BASE_URL,
            "루프백 네이버·KRX 주소(VALLY_NAVER_BASE_URL, VALLY_KRX_BASE_URL)",
        )?;
        let symbol_ready_wait = loopback_positive_millis(
            &vars,
            "VALLY_SYMBOL_READY_WAIT_MILLIS",
            crate::symbols::READY_WAIT,
            rest_endpoint == Endpoint::Loopback,
            "루프백 키움 주소(VALLY_KIWOOM_BASE_URL, VALLY_KIWOOM_WS_URL)",
        )?;
        let etf_shares_backfill_days = etf_shares_backfill_days(&vars)?;
        let assist = assist_settings(&vars, clock_start.is_some())?;
        let kis_master_base_url = public_or_loopback("VALLY_KIS_MASTER_BASE_URL", url("VALLY_KIS_MASTER_BASE_URL"), KIS_MASTER_BASE_URL)?;
        let public_ip_url = public_or_loopback("VALLY_PUBLIC_IP_URL", url("VALLY_PUBLIC_IP_URL"), "https://api.ipify.org")?;
        let collector_socket = present("VALLY_COLLECTOR_SOCKET").map(PathBuf::from);
        let state_default = |default: Result<PathBuf, ConfigError>| -> Result<PathBuf, ConfigError> { default.map(|path| if mock { under_mock(path) } else { path }) };
        let (default_db, default_screener_db, default_bind) = if mock { ("data/mock/vally.db", "data/mock/screener.duckdb", "127.0.0.1:8081") } else { ("data/vally.db", "data/screener.duckdb", "127.0.0.1:8080") };
        let db_path = PathBuf::from(vars.get("VALLY_DB_PATH").map_or(default_db, String::as_str));
        let bind = BindAddr::parse(vars.get("VALLY_BIND").map_or(default_bind, String::as_str))?;
        let shared_data = shared_data_settings(&vars)?;
        let hoga_data_dir = hoga_data_dir(&vars)?;
        let hoga_archive_dir = hoga_archive_dir(&vars)?;
        let watchdog = watchdog_config(&vars, &db_path)?;
        let http_log = http_log_config(&vars)?;
        let etf_shares_dir = vars
            .get("VALLY_ETF_SHARES_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                krx_api_key
                    .is_none()
                    .then(|| shared_data.as_ref().map(|shared| shared.dir.join("etf-shares")))
                    .flatten()
            })
            .unwrap_or_else(|| db_path.with_file_name("etf-shares"));
        let config = Config {
            kiwoom_environment,
            kiwoom_credentials,
            kiwoom_base_url,
            kiwoom_ws_url,
            kis_credentials,
            kis_account,
            kis_base_url,
            kis_ws_url,
            kis_token_path: None,
            clock_start,
            lock_path: match vars.get("VALLY_LOCK_PATH") {
                Some(p) => PathBuf::from(p),
                None => state_default(default_lock())?,
            },
            token_path: match vars.get("VALLY_TOKEN_PATH") {
                Some(p) => PathBuf::from(p),
                None => state_default(default_token())?,
            },
            kiwoom_key_path: match vars.get("VALLY_KIWOOM_KEY_PATH") {
                Some(p) => PathBuf::from(p),
                None => state_default(default_key())?,
            },
            bind,
            shared_data,
            hoga_data_dir,
            hoga_archive_dir,
            tailnet_hosts: TailnetHosts::parse(vars.get("VALLY_TAILNET_HOSTS").map_or("", String::as_str))?,
            static_dir: PathBuf::from(vars.get("VALLY_STATIC_DIR").map_or("web/dist", String::as_str)),
            screener_db_path: PathBuf::from(vars.get("VALLY_SCREENER_DB_PATH").map_or(default_screener_db, String::as_str)),
            screener_copy_path: vars.get("VALLY_SCREENER_COPY_PATH").filter(|value| !value.is_empty()).map(PathBuf::from),
            screener_mode: match vars.get("VALLY_SCREENER_MODE").filter(|value| !value.is_empty()).map(String::as_str) {
                None | Some("writer") => ScreenerMode::Writer,
                Some("copy") => ScreenerMode::Copy,
                Some(other) => return Err(ConfigError(format!("VALLY_SCREENER_MODE는 writer나 copy입니다: {other}"))),
            },
            screener_update_on_start: match vars.get("VALLY_SCREENER_UPDATE_ON_START").map(String::as_str) {
                None => !mock,
                Some("on") => true,
                Some("off") => false,
                Some(other) => return Err(ConfigError(format!("VALLY_SCREENER_UPDATE_ON_START는 on이나 off입니다: {other}"))),
            },
            screener_snapshot_stale_limit: screener_snapshot_stale_limit(&vars)?,
            collector_socket,
            collector_telegram: present("VALLY_COLLECTOR_TELEGRAM").map(PathBuf::from),
            naver_base_url,
            krx_base_url,
            etf_shares_dir,
            krx_api_key,
            etf_shares_backfill_days,
            kis_master_base_url,
            etf_collect: match vars.get("VALLY_ETF_COLLECT").filter(|v| !v.is_empty()).map(String::as_str) {
                None | Some("on") => true,
                Some("off") => false,
                Some(other) => return Err(ConfigError(format!("VALLY_ETF_COLLECT는 on이나 off입니다: {other}"))),
            },
            etf_call_spacing,
            etf_pdf_dir: vars.get("VALLY_ETF_PDF_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("etf-pdf")),
            symbol_ready_wait,
            public_ip_url,
            financial_db_path: vars.get("VALLY_FINANCIAL_DB_PATH").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("financials.db")),
            market_samples_dir: vars.get("VALLY_MARKET_SAMPLES_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("market-samples")),
            kiwoom_themes_collect: match vars.get("VALLY_KIWOOM_THEMES_COLLECT").filter(|v| !v.is_empty()).map(String::as_str) {
                None | Some("on") => true,
                Some("off") => false,
                Some(other) => return Err(ConfigError(format!("VALLY_KIWOOM_THEMES_COLLECT는 on이나 off입니다: {other}"))),
            },
            kiwoom_themes_dir: vars.get("VALLY_KIWOOM_THEMES_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("kiwoom-themes")),
            whales_dir: vars.get("VALLY_WHALES_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("whales")),
            db_path,
            log_filter: vars.get("VALLY_LOG").cloned().unwrap_or_else(|| "info".to_owned()),
            assist,
            watchdog,
            duckdb_threads: duckdb_threads(&vars)?,
            http_log,
        };
        let mut config = config;
        config.kis_token_path = match vars.get("VALLY_KIS_TOKEN_PATH") {
            Some(path) => Some(PathBuf::from(path)),
            None if config.kis_credentials.is_some() => Some(config.token_path.with_file_name(KIS_TOKEN_FILE_NAME)),
            None => None,
        };
        let registered_ip_path = config.kiwoom_key_path.with_file_name(REGISTERED_IP_FILE_NAME);
        let other_files = [
            ("VALLY_KIWOOM_KEY_PATH", &config.kiwoom_key_path),
            ("VALLY_TOKEN_PATH", &config.token_path),
            ("VALLY_LOCK_PATH", &config.lock_path),
            ("VALLY_DB_PATH", &config.db_path),
            ("VALLY_SCREENER_DB_PATH", &config.screener_db_path),
            ("VALLY_FINANCIAL_DB_PATH", &config.financial_db_path),
        ];
        if let Some((key, _)) = other_files.iter().find(|(_, path)| Some(*path) == config.screener_copy_path.as_ref()) {
            return Err(ConfigError(format!("{key}가 스크리너 사본 파일(VALLY_SCREENER_COPY_PATH)과 같은 파일입니다")));
        }
        if let Some((key, _)) = other_files.iter().find(|(_, path)| Some(*path) == config.kis_token_path.as_ref()) {
            return Err(ConfigError(format!("{key}가 한투 토큰 파일(VALLY_KIS_TOKEN_PATH)과 같은 파일입니다")));
        }
        if let Some((key, _)) = other_files.iter().find(|(_, path)| **path == registered_ip_path) {
            return Err(ConfigError(format!("{key}가 포털에 등록한 IP 기록 파일({REGISTERED_IP_FILE_NAME}, 키 파일과 같은 폴더)과 같은 파일입니다")));
        }
        Ok((config, warnings))
    }
}

fn credentials_from(app_key: Option<String>, app_secret: Option<String>, key_name: &str, secret_name: &str) -> Result<Option<KiwoomCredentials>, ConfigError> {
    match (app_key, app_secret) {
        (Some(app_key), Some(app_secret)) => Ok(Some(KiwoomCredentials { app_key: Secret::new(app_key), app_secret: Secret::new(app_secret) })),
        (None, None) => Ok(None),
        _ => Err(ConfigError(format!("{key_name}와 {secret_name}은 둘 다 적거나 둘 다 비워 둡니다"))),
    }
}

fn under_mock(path: PathBuf) -> PathBuf {
    match (path.parent(), path.file_name()) {
        (Some(dir), Some(name)) => dir.join("mock").join(name),
        _ => path,
    }
}

fn assist_settings(vars: &BTreeMap<String, String>, fake_clock: bool) -> Result<crate::script_assist::AssistSettings, ConfigError> {
    use crate::script_assist::{AssistSettings, DEFAULT_ATTEMPT_TIMEOUT_SECS, DEFAULT_LIMITS, DEFAULT_MAX_OUTPUT, DEFAULT_MIN_INTERVAL_SECS, DEFAULT_MODEL, DEFAULT_REQUEST_DEADLINE_SECS, OFFICIAL_BASE_URL};
    let given = |key: &str| vars.get(key).map(|v| v.trim()).filter(|v| !v.is_empty());
    let count = |key: &str, default: u32, lowest: u32| -> Result<u32, ConfigError> {
        match given(key) {
            None => Ok(default),
            Some(text) => text.replace('_', "").parse::<u32>().ok().filter(|v| *v >= lowest).ok_or_else(|| ConfigError(format!("{key}는 {lowest} 이상의 정수입니다: {text}"))),
        }
    };
    let base_url = public_or_loopback("VALLY_LLM_BASE_URL", given("VALLY_LLM_BASE_URL").map(|v| v.trim_end_matches('/').to_owned()), OFFICIAL_BASE_URL)?;
    let key = given(ANTHROPIC_KEY).map(|v| Secret::new(v.to_owned()));
    if fake_clock && key.is_some() && base_url == OFFICIAL_BASE_URL {
        return Err(ConfigError("VALLY_CLOCK_START는 실제 AI 서버와 함께 쓸 수 없습니다. ANTHROPIC_API_KEY를 비우거나 VALLY_LLM_BASE_URL에 루프백 가짜 서버를 적습니다".into()));
    }
    let model = given("VALLY_LLM_MODEL").unwrap_or(DEFAULT_MODEL).to_owned();
    if !model.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_') {
        return Err(ConfigError(format!("VALLY_LLM_MODEL은 모델 ID입니다: {model}")));
    }
    let fallbacks = match given("VALLY_LLM_FALLBACKS") {
        None => crate::script_assist::pricing::supports_fallbacks(&model),
        Some("default") => true,
        Some("off") => false,
        Some(other) => return Err(ConfigError(format!("VALLY_LLM_FALLBACKS는 default나 off입니다: {other}"))),
    };
    let limits = crate::script_assist::usage::AssistLimits {
        day_calls: count("VALLY_LLM_DAY_CALLS", DEFAULT_LIMITS.day_calls, 0)?,
        month_calls: count("VALLY_LLM_MONTH_CALLS", DEFAULT_LIMITS.month_calls, 0)?,
        day_tokens: count("VALLY_LLM_DAY_TOKENS", DEFAULT_LIMITS.day_tokens, 0)?,
        month_tokens: count("VALLY_LLM_MONTH_TOKENS", DEFAULT_LIMITS.month_tokens, 0)?,
    };
    let max_output = count("VALLY_LLM_MAX_OUTPUT", DEFAULT_MAX_OUTPUT, 1)?;
    let min_interval_secs = i64::from(count("VALLY_LLM_MIN_INTERVAL_SECS", u32::try_from(DEFAULT_MIN_INTERVAL_SECS).unwrap_or(5), 0)?);
    let attempt_timeout_secs = u64::from(count("VALLY_LLM_ATTEMPT_TIMEOUT_SECS", u32::try_from(DEFAULT_ATTEMPT_TIMEOUT_SECS).unwrap_or(40), 5)?);
    let request_deadline_secs = u64::from(count("VALLY_LLM_REQUEST_DEADLINE_SECS", u32::try_from(DEFAULT_REQUEST_DEADLINE_SECS).unwrap_or(90), 5)?);
    let settings = AssistSettings { key, model, base_url, fallbacks, limits, max_output, min_interval_secs, attempt_timeout_secs, request_deadline_secs };
    settings.validate().map_err(|reason| ConfigError(format!("AI 설정이 올바르지 않습니다: {reason}")))?;
    Ok(settings)
}

pub fn kis_master_base_url_from_env() -> String {
    resolve_kis_master_base_url(std::env::var("VALLY_KIS_MASTER_BASE_URL").ok())
}

fn resolve_kis_master_base_url(raw: Option<String>) -> String {
    let trimmed = raw.filter(|v| !v.is_empty()).map(|s| s.trim_end_matches('/').to_owned());
    match public_or_loopback("VALLY_KIS_MASTER_BASE_URL", trimmed, KIS_MASTER_BASE_URL) {
        Ok(url) => url,
        Err(error) => {
            tracing::warn!(%error, "VALLY_KIS_MASTER_BASE_URL이 올바르지 않아 기본 주소를 씁니다");
            KIS_MASTER_BASE_URL.to_owned()
        }
    }
}

fn public_or_loopback(key: &str, value: Option<String>, official: &str) -> Result<String, ConfigError> {
    let value = value.unwrap_or_else(|| official.into());
    if value == official { return Ok(value); }
    let parsed = reqwest::Url::parse(&value).map_err(|_| ConfigError(format!("{key} 주소가 올바르지 않습니다")))?;
    let loopback = parsed.host_str().is_some_and(|h| h == "localhost" || h.trim_matches(['[', ']']).parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()));
    if loopback && parsed.scheme() == "http" && parsed.username().is_empty() && parsed.password().is_none() && parsed.query().is_none() && parsed.fragment().is_none() {
        Ok(value)
    } else { Err(ConfigError(format!("{key}는 공식 HTTPS 주소나 가짜 응답용 HTTP 루프백만 됩니다"))) }
}

#[derive(Debug, PartialEq, Eq)]
enum Endpoint {
    Official,
    Loopback,
}

impl Endpoint {
    fn of(key: &str, url: &str, environment: KiwoomEnvironment) -> Result<Endpoint, ConfigError> {
        let official_host = match environment {
            KiwoomEnvironment::Real => "api.kiwoom.com",
            KiwoomEnvironment::Mock => "mockapi.kiwoom.com",
        };
        let invalid = || ConfigError(format!("VALLY_KIWOOM_ENV={}이면 {key}는 {official_host}이거나 루프백 주소여야 합니다: {url}", environment.as_str()));
        let parsed = reqwest::Url::parse(url).map_err(|_| invalid())?;
        let host = parsed.host_str().ok_or_else(invalid)?.trim_end_matches('.');
        if host == official_host {
            return Ok(Endpoint::Official);
        }
        let loopback = host == "localhost" || host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if loopback { Ok(Endpoint::Loopback) } else { Err(invalid()) }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum KisEndpoint {
    Official,
    Loopback,
}

impl KisEndpoint {
    fn of(key: &str, url: &str, official_host: &str, official_port: u16, official_scheme: &str) -> Result<KisEndpoint, ConfigError> {
        let invalid = || ConfigError(format!("{key}는 공식 한투({official_scheme}://{official_host}:{official_port})이거나 루프백 주소여야 합니다"));
        let parsed = reqwest::Url::parse(url).map_err(|_| invalid())?;
        let host = parsed.host_str().ok_or_else(invalid)?.trim_end_matches('.');
        let plain_scheme = if official_scheme == "https" { "http" } else { "ws" };
        let clean = parsed.username().is_empty() && parsed.password().is_none() && parsed.query().is_none() && parsed.fragment().is_none();
        if host == official_host && parsed.scheme() == official_scheme && parsed.port() == Some(official_port) && parsed.path() == "/" && clean {
            return Ok(KisEndpoint::Official);
        }
        let loopback = host == "localhost" || host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if loopback && parsed.scheme() == plain_scheme && clean { Ok(KisEndpoint::Loopback) } else { Err(invalid()) }
    }
}

/// `$XDG_RUNTIME_DIR/vallythevally/server.lock`, 없으면 `/tmp/vallythevally-<uid>/server.lock`(§4.1).
fn default_lock_path() -> Result<PathBuf, ConfigError> {
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir).join("vallythevally").join("server.lock"));
    }
    use std::os::unix::fs::MetadataExt;
    let uid = std::fs::metadata("/proc/self")
        .map_err(|e| ConfigError(format!("사용자 번호를 알 수 없어 잠금 파일 경로를 정할 수 없습니다: {e}")))?
        .uid();
    Ok(PathBuf::from(format!("/tmp/vallythevally-{uid}/server.lock")))
}

fn default_token_path() -> Result<PathBuf, ConfigError> {
    state_file_path_from(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"), "token.json", "VALLY_TOKEN_PATH")
}

fn default_kiwoom_key_path() -> Result<PathBuf, ConfigError> {
    state_file_path_from(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"), "kiwoom-key.json", "VALLY_KIWOOM_KEY_PATH")
}

fn state_file_path_from(state_home: Option<std::ffi::OsString>, home: Option<std::ffi::OsString>, file_name: &str, override_key: &str) -> Result<PathBuf, ConfigError> {
    let nonempty = |v: Option<std::ffi::OsString>| v.filter(|d| !d.is_empty()).map(PathBuf::from);
    let state = match (nonempty(state_home), nonempty(home)) {
        (Some(state), _) => state,
        (None, Some(home)) => home.join(".local/state"),
        (None, None) => return Err(ConfigError(format!("XDG_STATE_HOME도 HOME도 없어 {file_name} 경로를 정할 수 없습니다. {override_key}를 주세요"))),
    };
    Ok(state.join("vallythevally").join(file_name))
}

fn read_env_file(path: &Path) -> Result<BTreeMap<String, String>, ConfigError> {
    if !path.is_absolute() {
        return Err(ConfigError(format!("VALLY_ENV_FILE은 절대 경로여야 합니다: {}", path.display())));
    }
    let text = std::fs::read_to_string(path)
        .map_err(|e| ConfigError(format!("설정 파일을 읽을 수 없습니다({}): {e}", path.display())))?;
    parse_env(&text)
}

/// `KEY=VALUE` 줄만 읽는다. 빈 줄과 `#` 줄은 건너뛴다. 값을 감싼 따옴표 한 쌍은 벗긴다.
fn parse_env(text: &str) -> Result<BTreeMap<String, String>, ConfigError> {
    let mut out = BTreeMap::new();
    for (i, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((k, v)) = line.split_once('=') else {
            return Err(ConfigError(format!("설정 파일 {}번째 줄에 '='가 없습니다", i + 1)));
        };
        let v = v.trim();
        let v = [('"', '"'), ('\'', '\'')]
            .iter()
            .find_map(|&(a, b)| v.strip_prefix(a).and_then(|s| s.strip_suffix(b)))
            .unwrap_or_else(|| v.split_once(" #").map_or(v, |(before, _)| before.trim_end()));
        out.insert(k.trim().to_owned(), v.to_owned());
    }
    Ok(out)
}

#[cfg(test)]
mod broker_tests;
#[cfg(test)]
mod tests;
