//! 설정(backend.md §11). `VALLY_ENV_FILE`이 가리키는 파일을 읽고, 프로세스 환경변수가 그 값을 덮는다.

use std::collections::BTreeMap;
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::KstTime;

use crate::account::{AccountServerUrl, ProviderSubject};
use crate::api::KiwoomEnvironment;
use crate::kiwoom::wire::parse_kst_datetime;

pub use kiwoom_core::secret::Secret;

#[derive(Debug, Clone)]
pub struct KiwoomCredentials {
    pub app_key: Secret<String>,
    pub app_secret: Secret<String>,
}

#[derive(Debug, Clone)]
pub struct KisCredentials {
    pub app_key: Secret<String>,
    pub app_secret: Secret<String>,
}

pub const KIS_BASE_URL: &str = "https://openapi.koreainvestment.com:9443";
pub const KIS_WS_URL: &str = "ws://ops.koreainvestment.com:21000";
pub const KIS_MASTER_BASE_URL: &str = "https://new.real.download.dws.co.kr";
const KIS_BASE_HOST: &str = "openapi.koreainvestment.com";
const KIS_BASE_PORT: u16 = 9443;
const KIS_WS_HOST: &str = "ops.koreainvestment.com";
const KIS_WS_PORT: u16 = 21000;
pub const KIS_TOKEN_FILE_NAME: &str = "kis-token.json";

pub const KIWOOM_BASE_URL: &str = "https://api.kiwoom.com";
pub const KIWOOM_WS_URL: &str = "wss://api.kiwoom.com:10000/api/dostk/websocket";
pub const KIWOOM_MOCK_BASE_URL: &str = "https://mockapi.kiwoom.com";
pub const KIWOOM_MOCK_WS_URL: &str = "wss://mockapi.kiwoom.com:10000/api/dostk/websocket";
pub const DEFAULT_API_URL: &str = "https://tikk.trading";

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
    "VALLY_ETF_PDF_DIR",
    "VALLY_ETF_SHARES_DIR",
    "VALLY_ETF_SHARES_BACKFILL_DAYS",
    "VALLY_PUBLIC_IP_URL",
    "VALLY_FINANCIAL_DB_PATH",
    "VALLY_MARKET_SAMPLES_DIR",
    "VALLY_KIWOOM_THEMES_DIR",
    "VALLY_WHALES_DIR",
    "VALLY_ACCOUNT_SERVER_URL",
    "VALLY_API_URL",
    "VALLY_ACCOUNT_STATE_PATH",
    "VALLY_COLLECTOR_SOCKET",
    "VALLY_COLLECTOR_ADMINS",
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
    pub kis_account: crate::trading::KisAccountSettings,
    pub kis_base_url: String,
    pub kis_ws_url: String,
    pub kis_token_path: Option<PathBuf>,
    /// 시험용. 서버 시계가 이 KST 시각에서 시작해 실제 시간만큼 흐른다. 실제 키움 주소와 함께 주면 시작하지 않는다.
    pub clock_start: Option<KstTime>,
    pub engine_token_host: bool,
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
    pub etf_pdf_dir: PathBuf,
    pub etf_shares_dir: PathBuf,
    pub etf_shares_backfill_days: u32,
    pub public_ip_url: String,
    pub financial_db_path: PathBuf,
    pub market_samples_dir: PathBuf,
    pub kiwoom_themes_dir: PathBuf,
    pub whales_dir: PathBuf,
    pub account_server_url: Option<AccountServerUrl>,
    pub order_audit_url: Option<AccountServerUrl>,
    pub account_state_path: Option<PathBuf>,
    pub collector_socket: Option<PathBuf>,
    pub collector_admins: Vec<ProviderSubject>,
    pub collector_telegram: Option<PathBuf>,
    pub public: Option<crate::public::settings::PublicSettings>,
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

pub(crate) const DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT: Duration = Duration::from_secs(120);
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

fn screener_snapshot_stale_limit(vars: &BTreeMap<String, String>) -> Result<Duration, ConfigError> {
    match vars.get("VALLY_SCREENER_SNAPSHOT_STALE_SECS").filter(|v| !v.is_empty()) {
        None => Ok(DEFAULT_SCREENER_SNAPSHOT_STALE_LIMIT),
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

fn retired_financial_keys_in(vars: &BTreeMap<String, String>) -> Option<String> {
    let present: Vec<&str> = RETIRED_FINANCIAL_KEYS.iter().copied().filter(|key| vars.get(*key).is_some_and(|value| !value.is_empty())).collect();
    (!present.is_empty()).then(|| format!("{}는 서버가 더 쓰지 않아 무시합니다. 재무 수집은 collector financials가 합니다. 설정에서 지우세요", present.join(", ")))
}

/// 설정을 읽으며 모은 경고. 로그를 켜기 전에 읽으므로 호출자가 나중에 남긴다.
pub type ConfigWarnings = Vec<String>;

impl Config {
    pub fn from_env() -> Result<(Config, ConfigWarnings), ConfigError> {
        let process: BTreeMap<String, String> = std::env::vars().filter(|(k, _)| k.starts_with("VALLY_") || k == "OPENDART_API_KEY" || k == ANTHROPIC_KEY).collect();
        let file = match process.get("VALLY_ENV_FILE") {
            Some(path) => read_env_file(Path::new(path))?,
            None => BTreeMap::new(),
        };
        Config::from_vars(file, process, default_lock_path, default_token_path, default_kiwoom_key_path, default_account_state_path)
    }

    pub fn from_values(vars: BTreeMap<String, String>) -> Result<(Config, ConfigWarnings), ConfigError> {
        let missing = |key: &'static str| move || Err(ConfigError(format!("{key}를 적어야 합니다")));
        Config::from_vars(BTreeMap::new(), vars, missing("VALLY_LOCK_PATH"), missing("VALLY_TOKEN_PATH"), missing("VALLY_KIWOOM_KEY_PATH"), missing("VALLY_ACCOUNT_STATE_PATH"))
    }

    /// 파일 값 위에 프로세스 값을 덮어 설정을 만든다.
    pub(crate) fn from_vars(
        file: BTreeMap<String, String>,
        process: BTreeMap<String, String>,
        default_lock: impl FnOnce() -> Result<PathBuf, ConfigError>,
        default_token: impl FnOnce() -> Result<PathBuf, ConfigError>,
        default_key: impl FnOnce() -> Result<PathBuf, ConfigError>,
        default_account: impl FnOnce() -> Result<PathBuf, ConfigError>,
    ) -> Result<(Config, ConfigWarnings), ConfigError> {
        let mut vars = file;
        vars.extend(process);
        let warnings = vars
            .keys()
            .filter(|k| k.starts_with("VALLY_") && !KNOWN_KEYS.contains(&k.as_str()) && !RETIRED_FINANCIAL_KEYS.contains(&k.as_str()) && !crate::public::settings::KEYS.contains(&k.as_str()) && !crate::public::settings::REMOVED_KEYS.contains(&k.as_str()))
            .map(|k| format!("모르는 설정 키 {k}가 있습니다. 오타인지 확인하세요"))
            .chain(crate::public::settings::removed_keys_in(&vars))
            .chain(retired_financial_keys_in(&vars))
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
        let kis_account = crate::trading::KisAccountSettings::read(present("VALLY_KIS_ACCOUNT_NO").as_deref(), present("VALLY_KIS_HTS_ID").as_deref()).map_err(|reason| ConfigError(format!("VALLY_KIS_ACCOUNT_NO·VALLY_KIS_HTS_ID: {reason}")))?;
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
        let naver_base_url = public_or_loopback("VALLY_NAVER_BASE_URL", url("VALLY_NAVER_BASE_URL"), "https://stock.naver.com")?;
        let krx_api_key = present("VALLY_KRX_API_KEY").map(Secret::new);
        let krx_base_url = public_or_loopback("VALLY_KRX_BASE_URL", url("VALLY_KRX_BASE_URL"), "https://data-dbg.krx.co.kr")?;
        let etf_shares_backfill_days = etf_shares_backfill_days(&vars)?;
        let assist = assist_settings(&vars, clock_start.is_some())?;
        let kis_master_base_url = public_or_loopback("VALLY_KIS_MASTER_BASE_URL", url("VALLY_KIS_MASTER_BASE_URL"), KIS_MASTER_BASE_URL)?;
        let public_ip_url = public_or_loopback("VALLY_PUBLIC_IP_URL", url("VALLY_PUBLIC_IP_URL"), "https://api.ipify.org")?;
        let account_server_url = url("VALLY_ACCOUNT_SERVER_URL").map(|value| AccountServerUrl::parse(&value).map_err(|e| ConfigError(format!("VALLY_ACCOUNT_SERVER_URL: {e}")))).transpose()?;
        if mock && account_server_url.is_some() {
            return Err(ConfigError("VALLY_KIWOOM_ENV=mock이면 VALLY_ACCOUNT_SERVER_URL을 쓰지 않습니다. 셋업 동기화가 실전과 모의의 레이아웃·설정을 한 문서로 합칩니다".into()));
        }
        let order_audit_url = match url("VALLY_API_URL") {
            Some(value) => Some(AccountServerUrl::parse(&value).map_err(|e| ConfigError(format!("VALLY_API_URL: {e}")))?),
            None if account_server_url.is_some() && clock_start.is_none() => Some(AccountServerUrl::parse(DEFAULT_API_URL).expect("기본 API 주소는 유효한 HTTPS 출처다")),
            None => None,
        };
        let account_state_path = match (vars.get("VALLY_ACCOUNT_STATE_PATH"), &account_server_url) {
            (Some(p), _) => Some(PathBuf::from(p)),
            (None, Some(_)) => Some(default_account()?),
            (None, None) if mock => None,
            (None, None) => default_account().ok(),
        };
        let collector_admins = parse_collector_admins(vars.get("VALLY_COLLECTOR_ADMINS").map_or("", String::as_str))?;
        let collector_socket = present("VALLY_COLLECTOR_SOCKET").map(PathBuf::from);
        if !collector_admins.is_empty() && collector_socket.is_none() {
            return Err(ConfigError("VALLY_COLLECTOR_ADMINS를 적으면 VALLY_COLLECTOR_SOCKET(감독 데몬의 unix socket 경로)도 적어야 합니다".into()));
        }
        let state_default = |default: Result<PathBuf, ConfigError>| -> Result<PathBuf, ConfigError> { default.map(|path| if mock { under_mock(path) } else { path }) };
        let (default_db, default_screener_db, default_bind) = if mock { ("data/mock/vally.db", "data/mock/screener.duckdb", "127.0.0.1:8081") } else { ("data/vally.db", "data/screener.duckdb", "127.0.0.1:8080") };
        let db_path = PathBuf::from(vars.get("VALLY_DB_PATH").map_or(default_db, String::as_str));
        let bind = BindAddr::parse(vars.get("VALLY_BIND").map_or(default_bind, String::as_str))?;
        let shared_data = shared_data_settings(&vars)?;
        let hoga_data_dir = hoga_data_dir(&vars)?;
        let hoga_archive_dir = hoga_archive_dir(&vars)?;
        let watchdog = watchdog_config(&vars, &db_path)?;
        let http_log = http_log_config(&vars)?;
        let public = crate::public::settings::PublicSettings::from_vars(crate::public::settings::Inputs { vars: &vars, operator_bind: bind.socket_addr(), mock, connector_mode: account_server_url.is_some(), default_account_db: db_path.with_file_name("public-accounts.db") })?;
        if public.is_some() && shared_data.is_none() {
            return Err(ConfigError("공개 리스너(VALLY_PUBLIC_BIND, VALLY_PUBLIC_ORIGIN)를 켜면 VALLY_SHARED_DATA_DIR도 적어야 합니다. 공개 요청은 공용 자료 폴더에서만 읽고 키움을 부르지 않습니다".into()));
        }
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
            engine_token_host: match vars.get("VALLY_ENGINE_TOKEN").map(String::as_str) {
                None | Some("on") => true,
                Some("off") => false,
                Some(other) => return Err(ConfigError(format!("VALLY_ENGINE_TOKEN은 on이나 off입니다: {other}"))),
            },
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
            public,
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
            account_server_url,
            order_audit_url,
            account_state_path,
            collector_socket,
            collector_admins,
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
            etf_pdf_dir: vars.get("VALLY_ETF_PDF_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("etf-pdf")),
            public_ip_url,
            financial_db_path: vars.get("VALLY_FINANCIAL_DB_PATH").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("financials.db")),
            market_samples_dir: vars.get("VALLY_MARKET_SAMPLES_DIR").map(PathBuf::from).unwrap_or_else(|| db_path.with_file_name("market-samples")),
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
        if let Some(path) = config.kis_token_path.as_ref().filter(|path| Some(*path) == config.account_state_path.as_ref()) {
            return Err(ConfigError(format!("VALLY_KIS_TOKEN_PATH가 계정 상태 파일(VALLY_ACCOUNT_STATE_PATH)과 같은 파일입니다: {}", path.display())));
        }
        if let Some((key, _)) = other_files.iter().find(|(_, path)| Some(*path) == config.account_state_path.as_ref()) {
            return Err(ConfigError(format!("{key}가 계정 상태 파일(VALLY_ACCOUNT_STATE_PATH)과 같은 파일입니다")));
        }
        let order_switch_path = config.kiwoom_key_path.with_file_name(crate::trading::ORDER_SWITCH_FILE_NAME);
        if let Some((key, _)) = other_files.iter().find(|(_, path)| **path == order_switch_path) {
            return Err(ConfigError(format!("{key}가 주문 사용 스위치 파일({}, 키 파일과 같은 폴더)과 같은 파일입니다", crate::trading::ORDER_SWITCH_FILE_NAME)));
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

fn parse_collector_admins(value: &str) -> Result<Vec<ProviderSubject>, ConfigError> {
    if value.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut admins: Vec<ProviderSubject> = Vec::new();
    for entry in value.split(',') {
        let admin = ProviderSubject::parse(entry.trim()).map_err(|e| ConfigError(format!("VALLY_COLLECTOR_ADMINS: {e}")))?;
        if !admins.contains(&admin) {
            admins.push(admin);
        }
    }
    Ok(admins)
}

fn default_token_path() -> Result<PathBuf, ConfigError> {
    state_file_path_from(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"), "token.json", "VALLY_TOKEN_PATH")
}

fn default_kiwoom_key_path() -> Result<PathBuf, ConfigError> {
    state_file_path_from(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"), "kiwoom-key.json", "VALLY_KIWOOM_KEY_PATH")
}

fn default_account_state_path() -> Result<PathBuf, ConfigError> {
    state_file_path_from(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"), "account.json", "VALLY_ACCOUNT_STATE_PATH")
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
mod tests {
    use super::*;

    const KEY: &str = "FAKE-APPKEY-cfg-1111";
    const SECRET: &str = "FAKE-SECRET-cfg-2222";

    const REAL: [(&str, &str); 2] = [("VALLY_KIWOOM_BASE_URL", "https://api.kiwoom.com"), ("VALLY_KIWOOM_WS_URL", "wss://api.kiwoom.com:10000/api/dostk/websocket")];

    fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn lock() -> Result<PathBuf, ConfigError> {
        Ok(PathBuf::from("/nonexistent/test.lock"))
    }

    fn token() -> Result<PathBuf, ConfigError> {
        Ok(PathBuf::from("/nonexistent/token.json"))
    }

    fn key() -> Result<PathBuf, ConfigError> {
        Ok(PathBuf::from("/nonexistent/kiwoom-key.json"))
    }

    fn account() -> Result<PathBuf, ConfigError> {
        Ok(PathBuf::from("/nonexistent/account.json"))
    }

    #[test]
    fn ai_settings_default_to_the_approved_model_and_limits_and_keep_the_operator_key_out_of_debug_output() {
        let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        let assist = &config.assist;
        assert!(assist.key.is_none());
        assert_eq!((assist.model.as_str(), assist.base_url.as_str(), assist.fallbacks, assist.max_output, assist.min_interval_secs), ("claude-haiku-5-5", "https://api.anthropic.com", false, 4_000, 5));
        assert_eq!((assist.attempt_timeout_secs, assist.request_deadline_secs), (40, 90));
        assert_eq!(assist.limits, crate::script_assist::usage::AssistLimits { day_calls: 30, month_calls: 300, day_tokens: 300_000, month_tokens: 3_000_000 });
        let mut process = vars(&REAL);
        process.extend(vars(&[("ANTHROPIC_API_KEY", "FAKE-anthropic-cfg"), ("VALLY_LLM_MODEL", "claude-haiku-5-5"), ("VALLY_LLM_DAY_CALLS", "10"), ("VALLY_LLM_MONTH_TOKENS", "1_000_000"), ("VALLY_LLM_FALLBACKS", "off")]));
        let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!((config.assist.model.as_str(), config.assist.limits.day_calls, config.assist.limits.month_tokens, config.assist.fallbacks), ("claude-haiku-5-5", 10, 1_000_000, false));
        assert_eq!(config.assist.key.as_ref().map(|k| k.expose().as_str()), Some("FAKE-anthropic-cfg"));
        assert!(!format!("{config:?}").contains("FAKE-anthropic-cfg"));
        let mut sonnet = vars(&REAL);
        sonnet.extend(vars(&[("VALLY_LLM_MODEL", "claude-sonnet-5-5")]));
        let (config, _) = Config::from_vars(file.clone(), sonnet, lock, token, key, account).unwrap();
        assert!(config.assist.fallbacks, "fallback을 지원하는 모델은 기본으로 켠다");
        for (name, value) in [
            ("VALLY_LLM_BASE_URL", "https://example.com"),
            ("VALLY_LLM_DAY_CALLS", "-1"),
            ("VALLY_LLM_MAX_OUTPUT", "0"),
            ("VALLY_LLM_FALLBACKS", "maybe"),
            ("VALLY_LLM_FALLBACKS", "default"),
            ("VALLY_LLM_MODEL", "a b"),
            ("VALLY_LLM_MODEL", "claude-mystery-9"),
            ("VALLY_LLM_ATTEMPT_TIMEOUT_SECS", "4"),
            ("VALLY_LLM_REQUEST_DEADLINE_SECS", "96"),
            ("VALLY_LLM_REQUEST_DEADLINE_SECS", "30"),
        ] {
            let mut process = vars(&REAL);
            process.insert(name.into(), value.into());
            assert!(Config::from_vars(file.clone(), process, lock, token, key, account).is_err(), "{name}={value}");
        }
    }

    #[test]
    fn a_fake_clock_never_runs_against_the_real_ai_server() {
        let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1"), ("VALLY_CLOCK_START", "20261109090000"), ("ANTHROPIC_API_KEY", "FAKE-anthropic-cfg")];
        let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
        let refused = Config::from_vars(file.clone(), vars(&loopback), lock, token, key, account).unwrap_err();
        assert!(refused.0.contains("VALLY_CLOCK_START는 실제 AI 서버와 함께 쓸 수 없습니다"), "{refused}");
        let mut process = vars(&loopback);
        process.insert("VALLY_LLM_BASE_URL".into(), "http://127.0.0.1:9/".into());
        let (config, _) = Config::from_vars(file, process, lock, token, key, account).unwrap();
        assert_eq!(config.assist.base_url, "http://127.0.0.1:9");
    }

    #[test]
    fn etf_collection_defaults_to_the_real_source_beside_the_user_db_and_accepts_only_loopback_overrides() {
        let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.naver_base_url, "https://stock.naver.com");
        assert!(config.etf_collect);
        assert_eq!(config.etf_pdf_dir, PathBuf::from("isolated/etf-pdf"));
        let mut process = vars(&REAL);
        process.insert("VALLY_ETF_COLLECT".into(), "off".into());
        process.insert("VALLY_NAVER_BASE_URL".into(), "http://127.0.0.1:19/".into());
        process.insert("VALLY_ETF_PDF_DIR".into(), "elsewhere/pdf".into());
        let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert!(!config.etf_collect);
        assert_eq!((config.naver_base_url.as_str(), config.etf_pdf_dir), ("http://127.0.0.1:19", PathBuf::from("elsewhere/pdf")));
        let mut bad_collect = vars(&REAL);
        bad_collect.insert("VALLY_ETF_COLLECT".into(), "yes".into());
        assert!(Config::from_vars(file.clone(), bad_collect, lock, token, key, account).is_err());
        for endpoint in ["https://example.com", "https://stock.naver.com.evil.test", "http://stock.naver.com"] {
            let mut process = vars(&REAL);
            process.insert("VALLY_NAVER_BASE_URL".into(), endpoint.into());
            assert!(Config::from_vars(file.clone(), process, lock, token, key, account).is_err(), "{endpoint}");
        }
    }

    #[test]
    fn etf_shares_config_masks_api_key_validates_endpoint_and_bounds_backfill_days() {
        let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert!(config.krx_api_key.is_none());
        assert_eq!(config.krx_base_url, "https://data-dbg.krx.co.kr");
        assert_eq!(config.etf_shares_dir, PathBuf::from("isolated/etf-shares"));
        assert_eq!(config.etf_shares_backfill_days, 60);

        let mut process = vars(&REAL);
        process.insert("VALLY_KRX_API_KEY".into(), "krx-secret-value-123".into());
        process.insert("VALLY_KRX_BASE_URL".into(), "http://127.0.0.1:29/".into());
        process.insert("VALLY_ETF_SHARES_DIR".into(), "elsewhere/shares".into());
        process.insert("VALLY_ETF_SHARES_BACKFILL_DAYS".into(), "120".into());
        let (config, warnings) = Config::from_vars(file.clone(), process, lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.krx_api_key.as_ref().map(|s| s.expose().as_str()), Some("krx-secret-value-123"));
        assert!(!format!("{config:?}").contains("krx-secret-value-123"));
        assert_eq!(config.krx_base_url, "http://127.0.0.1:29");
        assert_eq!(config.etf_shares_dir, PathBuf::from("elsewhere/shares"));
        assert_eq!(config.etf_shares_backfill_days, 120);

        for bad_days in ["0", "251", "abc"] {
            let mut process = vars(&REAL);
            process.insert("VALLY_ETF_SHARES_BACKFILL_DAYS".into(), bad_days.into());
            assert!(Config::from_vars(file.clone(), process, lock, token, key, account).is_err(), "{bad_days}");
        }
        for endpoint in ["https://example.com", "http://data-dbg.krx.co.kr", "https://data-dbg.krx.co.kr.evil.test"] {
            let mut process = vars(&REAL);
            process.insert("VALLY_KRX_BASE_URL".into(), endpoint.into());
            assert!(Config::from_vars(file.clone(), process, lock, token, key, account).is_err(), "{endpoint}");
        }
    }

    #[test]
    fn the_kis_master_source_defaults_to_the_public_download_host_and_accepts_only_loopback_overrides() {
        let file = vars(&[("VALLY_DB_PATH", "isolated/user.db")]);
        let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(config.kis_master_base_url, KIS_MASTER_BASE_URL);
        let mut process = vars(&REAL);
        process.insert("VALLY_KIS_MASTER_BASE_URL".into(), "http://127.0.0.1:23/".into());
        let (config, _) = Config::from_vars(file.clone(), process, lock, token, key, account).unwrap();
        assert_eq!(config.kis_master_base_url, "http://127.0.0.1:23");
        for endpoint in ["https://example.com", "http://new.real.download.dws.co.kr", "https://new.real.download.dws.co.kr.evil.test"] {
            let mut process = vars(&REAL);
            process.insert("VALLY_KIS_MASTER_BASE_URL".into(), endpoint.into());
            assert!(Config::from_vars(file.clone(), process, lock, token, key, account).is_err(), "{endpoint}");
        }
    }

    #[test]
    fn shared_data_is_off_without_directory_and_needs_absolute_path() {
        let file = BTreeMap::new();
        let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(config.shared_data, None);
        let mut process = vars(&REAL);
        process.insert("VALLY_SHARED_DATA_DIR".into(), "/srv/shared".into());
        let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        let settings = config.shared_data.unwrap();
        assert_eq!((settings.dir, settings.poll), (PathBuf::from("/srv/shared"), Duration::from_millis(1000)));
        process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), "250".into());
        assert_eq!(Config::from_vars(file.clone(), process.clone(), lock, token, key, account).unwrap().0.shared_data.unwrap().poll, Duration::from_millis(250));
        for bad in ["0", "abc"] {
            process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), bad.into());
            assert!(Config::from_vars(file.clone(), process.clone(), lock, token, key, account).is_err(), "{bad}");
        }
        process.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), "250".into());
        process.insert("VALLY_SHARED_DATA_DIR".into(), "relative/shared".into());
        assert!(Config::from_vars(file, process, lock, token, key, account).is_err());
    }

    #[test]
    fn hoga_data_dir_is_off_without_directory_and_needs_absolute_path() {
        let file = BTreeMap::new();
        let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(config.hoga_data_dir, None);
        let mut process = vars(&REAL);
        process.insert("VALLY_HOGA_DATA_DIR".into(), "/srv/hoga".into());
        let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.hoga_data_dir, Some(PathBuf::from("/srv/hoga")));
        process.insert("VALLY_HOGA_DATA_DIR".into(), "relative/hoga".into());
        assert!(Config::from_vars(file, process, lock, token, key, account).is_err());
    }

    #[test]
    fn hoga_archive_dir_is_off_without_directory_and_needs_absolute_path() {
        let file = BTreeMap::new();
        let (config, _) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(config.hoga_archive_dir, None);
        let mut process = vars(&REAL);
        process.insert("VALLY_HOGA_ARCHIVE_DIR".into(), "/srv/hoga-archive".into());
        let (config, warnings) = Config::from_vars(file.clone(), process.clone(), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.hoga_archive_dir, Some(PathBuf::from("/srv/hoga-archive")));
        process.insert("VALLY_HOGA_ARCHIVE_DIR".into(), "relative/archive".into());
        assert!(Config::from_vars(file, process, lock, token, key, account).is_err());
    }

    #[test]
    fn retired_financial_keys_still_start_with_one_warning_that_names_no_value() {
        let file = vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_DB_PATH", "isolated/user.db"), ("OPENDART_API_KEY", "file-dart-secret")]);
        let mut process = vars(&REAL);
        process.insert("OPENDART_API_KEY".into(), "process-dart-secret".into());
        process.insert("VALLY_FINANCIAL_AUTOMATIC".into(), "off".into());
        process.insert("VALLY_DART_BASE_URL".into(), "https://example.com".into());
        let (config, warnings) = Config::from_vars(file, process, lock, token, key, account).unwrap();
        let [warning] = warnings.as_slice() else { panic!("{warnings:?}") };
        assert!(warning.contains("OPENDART_API_KEY") && warning.contains("VALLY_FINANCIAL_AUTOMATIC") && warning.contains("VALLY_DART_BASE_URL") && warning.contains("collector financials"));
        assert!(!warning.contains("dart-secret") && !warning.contains("example.com") && !warning.contains("unknown"));
        assert_eq!(config.financial_db_path, PathBuf::from("isolated/financials.db"));
        assert_eq!(config.market_samples_dir, PathBuf::from("isolated/market-samples"));
        assert_eq!(config.kiwoom_themes_dir, PathBuf::from("isolated/kiwoom-themes"));
        assert_eq!(config.whales_dir, PathBuf::from("isolated/whales"));
        assert!(!format!("{config:?}").contains("dart-secret"));
    }

    #[test]
    fn whales_dir_env_overrides_default_beside_db_path() {
        let file = vars(&[
            ("VALLY_KIWOOM_APP_KEY", KEY),
            ("VALLY_KIWOOM_APP_SECRET", SECRET),
            ("VALLY_DB_PATH", "isolated/user.db"),
            ("VALLY_WHALES_DIR", "custom/whales-store"),
        ]);
        let (config, warnings) = Config::from_vars(file, vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(config.whales_dir, PathBuf::from("custom/whales-store"));
    }

    #[test]
    fn a_config_without_retired_financial_keys_has_no_warning() {
        let (_, warnings) = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty());
    }

    #[test]
    fn secret_never_prints_its_value() {
        let s = Secret::new(KEY.to_owned());
        assert_eq!(format!("{s:?}"), "[가림]");
        assert_eq!(format!("{s}"), "[가림]");
        assert_eq!(s.expose(), KEY);
    }

    #[test]
    fn config_debug_hides_keys() {
        let (c, _) = Config::from_vars(
            vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]),
            vars(&REAL),
            lock,
            token,
            key,
            account,
        )
        .unwrap();
        let dbg = format!("{c:?} {c:#?}");
        assert!(!dbg.contains(KEY) && !dbg.contains(SECRET), "{dbg}");
        assert!(dbg.contains("[가림]"));
    }

    #[test]
    fn process_overrides_file_and_defaults_apply() {
        let (c, warnings) = Config::from_vars(
            vars(&[("VALLY_KIWOOM_APP_KEY", "file"), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_BIND", "127.0.0.1:9")]),
            vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5/"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")]),
            lock,
            token,
            key,
            account,
        )
        .unwrap();
        assert!(warnings.is_empty());
        assert_eq!(c.kiwoom_credentials.as_ref().unwrap().app_key.expose(), KEY);
        assert_eq!(c.kiwoom_base_url, "http://127.0.0.1:5");
        assert_eq!(c.bind.socket_addr().port(), 9);
        assert_eq!(c.static_dir, PathBuf::from("web/dist"));
        assert_eq!(c.db_path, PathBuf::from("data/vally.db"));
        assert_eq!(c.screener_db_path, PathBuf::from("data/screener.duckdb"));
        assert!(c.screener_update_on_start, "서버를 켤 때 뒤처진 스크리너 저장소를 채우는 것이 기본이다");
        assert_eq!(c.log_filter, "info");
        assert_eq!(c.lock_path, PathBuf::from("/nonexistent/test.lock"));
        assert_eq!(c.token_path, PathBuf::from("/nonexistent/token.json"));
        assert_eq!(c.kiwoom_key_path, PathBuf::from("/nonexistent/kiwoom-key.json"));

        let (c, _) = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(c.bind.socket_addr(), "127.0.0.1:8080".parse().unwrap());
    }

    #[test]
    fn kiwoom_keys_are_optional_but_never_half_given_and_unknown_keys_warn() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(pairs), BTreeMap::new(), lock, token, key, account);
        assert!(start(&[("VALLY_KIWOOM_APP_KEY", KEY)]).is_err(), "앱키만");
        assert!(start(&[("VALLY_KIWOOM_APP_SECRET", SECRET)]).is_err(), "시크릿만");
        assert!(start(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", "")]).is_err(), "빈 시크릿");
        assert!(start(&[]).unwrap().0.kiwoom_credentials.is_none(), "키 없이 켜진다");
        let (c, _) = start(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]).unwrap();
        assert_eq!(c.kiwoom_credentials.unwrap().app_secret.expose(), SECRET);
        let (_, warnings) = Config::from_vars(
            vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_BIDN", "x")]),
            vars(&REAL),
            lock,
            token,
            key,
            account,
        )
        .unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("VALLY_BIDN"));
    }

    #[test]
    fn kiwoom_urls_must_both_be_official_or_both_loopback() {
        let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        let rest = ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5");
        let ws = ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket");
        let start = |extra: &[(&str, &str)]| Config::from_vars(vars(&keys), vars(extra), lock, token, key, account);
        let (c, _) = start(&[]).expect("둘 다 비우면 실제 키움");
        assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (REAL[0].1, REAL[1].1));
        assert!(start(&[rest]).is_err(), "루프백 REST만");
        assert!(start(&[ws]).is_err(), "루프백 WS만");
        assert!(start(&REAL[..1]).is_err(), "실제 REST만");
        assert!(start(&REAL[1..]).is_err(), "실제 WS만");
        assert!(start(&[rest, ("VALLY_KIWOOM_WS_URL", "")]).is_err(), "빈 값");
        assert!(start(&[rest, REAL[1]]).is_err(), "루프백 REST + 실제 WS");
        assert!(start(&[REAL[0], ws]).is_err(), "실제 REST + 루프백 WS");
        let (c, _) = start(&[rest, ws]).expect("둘 다 루프백");
        assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (rest.1, ws.1));
        let (c, _) = start(&REAL).expect("둘 다 실제 키움");
        assert_eq!((c.kiwoom_base_url.as_str(), c.kiwoom_ws_url.as_str()), (REAL[0].1, REAL[1].1));
    }

    #[test]
    fn clock_start_requires_loopback_kiwoom_endpoints() {
        let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_CLOCK_START", "20261109100000")];
        let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
        let (c, _) = Config::from_vars(vars(&keys), vars(&loopback), lock, token, key, account).unwrap();
        assert_eq!(c.clock_start.map(|t| t.to_string()), Some("2026-11-09 10:00:00 KST".to_owned()));
        assert_eq!(c.kiwoom_ws_url, "ws://127.0.0.1:5/api/dostk/websocket");

        assert!(Config::from_vars(vars(&keys), vars(&REAL), lock, token, key, account).is_err(), "실제 키움 주소와 함께면 거부");
        let bad = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_CLOCK_START", "2026-11-09")];
        assert!(Config::from_vars(vars(&bad), vars(&loopback), lock, token, key, account).is_err());

        let (c, _) = Config::from_vars(vars(&keys[..2]), vars(&REAL), lock, token, key, account).unwrap();
        assert_eq!(c.clock_start, None);
    }

    #[test]
    fn screener_update_on_start_is_on_or_off() {
        let start = |value: &str| Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET), ("VALLY_SCREENER_UPDATE_ON_START", value)]), vars(&REAL), lock, token, key, account);
        assert!(start("on").unwrap().0.screener_update_on_start);
        assert!(!start("off").unwrap().0.screener_update_on_start);
        assert!(start("no").is_err());
    }

    #[test]
    fn the_engine_owns_tokens_unless_switched_off() {
        let base = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        let start = |extra: Option<&str>| {
            let mut pairs = base.to_vec();
            if let Some(value) = extra {
                pairs.push(("VALLY_ENGINE_TOKEN", value));
            }
            Config::from_vars(vars(&pairs), vars(&REAL), lock, token, key, account)
        };
        assert!(start(None).unwrap().0.engine_token_host);
        assert!(start(Some("on")).unwrap().0.engine_token_host);
        assert!(!start(Some("off")).unwrap().0.engine_token_host);
        assert!(start(Some("maybe")).is_err());
    }

    #[test]
    fn screener_mode_defaults_to_writer_and_accepts_copy() {
        let mode = |value: Option<&str>| {
            let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
            pairs.extend(value.map(|v| ("VALLY_SCREENER_MODE", v)));
            Config::from_vars(vars(&pairs), vars(&REAL), lock, token, key, account).map(|(config, _)| config.screener_mode)
        };
        assert_eq!(mode(None).unwrap(), ScreenerMode::Writer);
        assert_eq!(mode(Some("")).unwrap(), ScreenerMode::Writer);
        assert_eq!(mode(Some("writer")).unwrap(), ScreenerMode::Writer);
        assert_eq!(mode(Some("copy")).unwrap(), ScreenerMode::Copy);
        assert!(mode(Some("reader")).is_err());
    }

    #[test]
    fn screener_snapshot_stale_limit_defaults_to_two_minutes_and_needs_a_positive_integer() {
        let limit = |value: Option<&str>| {
            let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
            pairs.extend(value.map(|v| ("VALLY_SCREENER_SNAPSHOT_STALE_SECS", v)));
            Config::from_vars(vars(&pairs), vars(&REAL), lock, token, key, account).map(|(config, _)| config.screener_snapshot_stale_limit)
        };
        assert_eq!(limit(None).unwrap(), Duration::from_secs(120));
        assert_eq!(limit(Some("45")).unwrap(), Duration::from_secs(45));
        for bad in ["0", "-5", "abc", "1.5"] {
            assert!(limit(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn token_and_key_paths_follow_xdg_state_home_then_home() {
        let os = |s: &str| Some(std::ffi::OsString::from(s));
        let token = |state, home| state_file_path_from(state, home, "token.json", "VALLY_TOKEN_PATH");
        let key = |state, home| state_file_path_from(state, home, "kiwoom-key.json", "VALLY_KIWOOM_KEY_PATH");
        assert_eq!(token(os("/s"), os("/h")).unwrap(), PathBuf::from("/s/vallythevally/token.json"));
        assert_eq!(token(os(""), os("/h")).unwrap(), PathBuf::from("/h/.local/state/vallythevally/token.json"));
        assert_eq!(key(os("/s"), os("/h")).unwrap(), PathBuf::from("/s/vallythevally/kiwoom-key.json"));
        assert_eq!(key(os(""), os("/h")).unwrap(), PathBuf::from("/h/.local/state/vallythevally/kiwoom-key.json"));
        assert!(token(None, None).is_err() && key(None, None).is_err());
    }

    #[test]
    fn bind_is_loopback_only() {
        for ok in ["127.0.0.1:8080", "127.1.2.3:1", "[::1]:8080", "127.0.0.1:0"] {
            assert!(BindAddr::parse(ok).is_ok(), "{ok}");
        }
        for bad in ["0.0.0.0:8080", "192.168.0.2:8080", "[::]:8080", "100.64.0.1:80", "localhost:8080", "127.0.0.1"] {
            assert!(BindAddr::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn tailnet_hosts_are_empty_by_default_and_normalized_when_given() {
        let hosts = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&[&REAL[..], pairs].concat()), lock, token, key, account).map(|(config, _)| config.tailnet_hosts);
        assert_eq!(hosts(&[]).unwrap(), TailnetHosts::default());
        assert_eq!(hosts(&[("VALLY_TAILNET_HOSTS", "")]).unwrap(), TailnetHosts::default());
        assert_eq!(hosts(&[("VALLY_TAILNET_HOSTS", "  ")]).unwrap(), TailnetHosts::default());
        let given = hosts(&[("VALLY_TAILNET_HOSTS", " Server.Example-Tailnet.ts.net , phone.example-tailnet.ts.net ,server.example-tailnet.ts.net")]).unwrap();
        assert_eq!(given, TailnetHosts(vec!["server.example-tailnet.ts.net".into(), "phone.example-tailnet.ts.net".into()]));
        assert!(given.contains("SERVER.example-tailnet.ts.net") && given.contains("phone.example-tailnet.ts.net"));
        assert!(!given.contains("other.example-tailnet.ts.net") && !given.contains("server.example-tailnet.ts.net:443") && !given.contains("server.example-tailnet.ts.net."));
        assert!(!TailnetHosts::default().contains("server.example-tailnet.ts.net"));
    }

    #[test]
    fn tailnet_hosts_reject_everything_but_full_magic_dns_names() {
        for bad in [
            "server.example.com", "server.example-tailnet.ts.net:443", "https://server.example-tailnet.ts.net", "server.example-tailnet.ts.net/path", "*.example-tailnet.ts.net", "*", "100.64.0.1", "127.0.0.1", "[::1]",
            "a.ts.net,,b.example-tailnet.ts.net", "a.example-tailnet.ts.net,", ",a.example-tailnet.ts.net", "ts.net", ".ts.net", "x.ts.net", "-a.example-tailnet.ts.net", "a-.example-tailnet.ts.net", "a..example-tailnet.ts.net", "a b.example-tailnet.ts.net",
            "서버.example-tailnet.ts.net", "server.example-tailnet.ts.net.", "server.example-tailnet.ts.net.evil.example", "server_1.example-tailnet.ts.net", "a.example-tailnet.ts.net a.example-tailnet.ts.net",
        ] {
            assert!(TailnetHosts::parse(bad).is_err(), "{bad}");
        }
        for ok in ["a.b.ts.net", "server.example-tailnet.ts.net", "a1.b-2.c.ts.net"] {
            assert!(TailnetHosts::parse(ok).is_ok(), "{ok}");
        }
        let started = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)]), vars(&[&REAL[..], &[("VALLY_TAILNET_HOSTS", "*.example-tailnet.ts.net")]].concat()), lock, token, key, account);
        assert!(started.is_err_and(|e| e.0.contains("VALLY_TAILNET_HOSTS")));
    }

    #[test]
    fn tailnet_hosts_accept_explicit_non_443_ports_and_reject_invalid_ports() {
        let parsed = TailnetHosts::parse(" Server.Example-Tailnet.ts.net:8443 , server.example-tailnet.ts.net:8443 , server.example-tailnet.ts.net ").unwrap();
        assert_eq!(parsed, TailnetHosts(vec!["server.example-tailnet.ts.net:8443".into(), "server.example-tailnet.ts.net".into()]));
        assert!(parsed.contains("SERVER.EXAMPLE-TAILNET.TS.NET:8443") && parsed.contains("server.example-tailnet.ts.net"));
        assert!(!parsed.contains("server.example-tailnet.ts.net:443") && !parsed.contains("server.example-tailnet.ts.net:9443"));
        for ok in ["a.b.ts.net:1", "server.example-tailnet.ts.net:8443", "a1.b-2.c.ts.net:65535"] {
            assert!(TailnetHosts::parse(ok).is_ok(), "{ok}");
        }
        for bad in [
            "server.example-tailnet.ts.net:443",
            "server.example-tailnet.ts.net:0",
            "server.example-tailnet.ts.net:08443",
            "server.example-tailnet.ts.net:65536",
            "server.example-tailnet.ts.net:abc",
            "server.example-tailnet.ts.net:8443:8443",
            "server.example-tailnet.ts.net:",
            "server.example-tailnet.ts.net:+8443",
            "server.example-tailnet.ts.net: 8443",
            "server.example-tailnet.ts.net :8443",
            "server.example-tailnet.ts.net:8443/path",
            "https://server.example-tailnet.ts.net:8443",
            "server.example.com:8443",
            "100.64.0.1:8443",
            "server.example-tailnet.ts.net.:8443",
            ":8443",
        ] {
            assert!(TailnetHosts::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn env_file_parsing() {
        let m = parse_env("# c\n\nVALLY_A=1 # 주석\nexport VALLY_B = \"two # words\"\nVALLY_C='x=y'\nVALLY_D=a#b\n").unwrap();
        assert_eq!(m["VALLY_D"], "a#b");
        assert_eq!(m["VALLY_A"], "1");
        assert_eq!(m["VALLY_B"], "two # words");
        assert_eq!(m["VALLY_C"], "x=y");
        assert!(parse_env("NOEQUALS\n").is_err());
        assert!(read_env_file(Path::new("relative/.env")).is_err());
    }

    #[test]
    fn kiwoom_endpoints_are_classified_by_parsed_host_and_local_endpoints_require_loopback() {
        let keys = [("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        let start = |rest: &str, ws: &str, clock: bool| {
            let mut process = vars(&[("VALLY_KIWOOM_BASE_URL", rest), ("VALLY_KIWOOM_WS_URL", ws)]);
            if clock {
                process.insert("VALLY_CLOCK_START".into(), "20261109100000".into());
            }
            Config::from_vars(vars(&keys), process, lock, token, key, account)
        };
        let loopback_rest = "http://127.0.0.1:5";
        let loopback_ws = "ws://127.0.0.1:5/api/dostk/websocket";
        for real_ws in ["wss://API.KIWOOM.COM:10000/api/dostk/websocket", "wss://api.kiwoom.com:10000/api/dostk/websocket?", "wss://api.kiwoom.com./api/dostk/websocket", "wss://mockapi.kiwoom.com:10000/api/dostk/websocket"] {
            assert!(start(loopback_rest, real_ws, true).is_err(), "루프백 REST + 실제 WS: {real_ws}");
            assert!(start(loopback_rest, real_ws, false).is_err(), "루프백 REST + 실제 WS: {real_ws}");
        }
        assert!(start("https://API.kiwoom.com", loopback_ws, true).is_err(), "실제 REST + 루프백 WS");
        assert!(start("https://api.kiwoom.com", "wss://API.KIWOOM.COM:10000/api/dostk/websocket", true).is_err(), "시험 시계 + 실제 키움");
        assert!(start("https://api.kiwoom.com", "wss://API.KIWOOM.COM:10000/api/dostk/websocket", false).is_ok(), "둘 다 실제 키움");
        assert!(start("http://example.com", "ws://example.com/ws", true).is_err(), "시험 주소는 루프백만");
        assert!(start("not a url", loopback_ws, true).is_err());
        assert!(start("http://localhost:5", "ws://[::1]:5/ws", true).is_ok(), "루프백 이름과 IPv6");
    }

    #[test]
    fn the_public_ip_service_is_the_official_https_address_or_a_loopback_http_stand_in() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config.public_ip_url);
        assert_eq!(start(&[]).unwrap(), "https://api.ipify.org");
        assert_eq!(start(&[("VALLY_PUBLIC_IP_URL", "http://127.0.0.1:9/")]).unwrap(), "http://127.0.0.1:9");
        assert_eq!(start(&[("VALLY_PUBLIC_IP_URL", "http://localhost:9")]).unwrap(), "http://localhost:9");
        for refused in ["http://example.com", "https://example.com", "http://user:pw@127.0.0.1:9", "http://127.0.0.1:9/?k=v", "not a url"] {
            let error = start(&[("VALLY_PUBLIC_IP_URL", refused)]).expect_err(refused).to_string();
            assert!(error.contains("VALLY_PUBLIC_IP_URL"), "{error}");
        }
    }

    #[test]
    fn the_account_server_is_optional_and_only_https_or_a_loopback_origin() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config.account_server_url.map(|url| url.as_str().to_owned()));
        assert_eq!(start(&[]).unwrap(), None, "주소가 없으면 로컬 전용");
        assert_eq!(start(&[("VALLY_ACCOUNT_SERVER_URL", "")]).unwrap(), None);
        assert_eq!(start(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com/")]).unwrap().as_deref(), Some("https://account.example.com"));
        assert_eq!(start(&[("VALLY_ACCOUNT_SERVER_URL", "http://127.0.0.1:8090")]).unwrap().as_deref(), Some("http://127.0.0.1:8090"));
        for bad in ["http://account.example.com", "http://localhost:8090", "https://account.example.com/v1", "https://u:p@account.example.com", "account.example.com"] {
            assert!(start(&[("VALLY_ACCOUNT_SERVER_URL", bad)]).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_collector_allow_list_is_provider_colon_subject_pairs_and_a_bad_entry_stops_the_start() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config);
        let socket = ("VALLY_COLLECTOR_SOCKET", "/run/collector/supervise.sock");
        let none = start(&[]).unwrap();
        assert!(none.collector_admins.is_empty() && none.collector_socket.is_none(), "설정이 없으면 현황판은 꺼진다");
        assert!(start(&[("VALLY_COLLECTOR_ADMINS", " ")]).unwrap().collector_admins.is_empty());
        let listed = start(&[socket, ("VALLY_COLLECTOR_ADMINS", "google:1234, naver:abc:def ,google:1234")]).unwrap();
        let names: Vec<(crate::api::AccountProvider, &str)> = listed.collector_admins.iter().map(|admin| (admin.provider, admin.subject.as_str())).collect();
        assert_eq!(names, [(crate::api::AccountProvider::Google, "1234"), (crate::api::AccountProvider::Naver, "abc:def")], "같은 항목은 한 번만 센다");
        assert_eq!(listed.collector_socket, Some(PathBuf::from("/run/collector/supervise.sock")));
        for bad in ["1234", "kakao:1234", "google:", ":1234", "google:1234,", ",google:1234", "google:12 34", "Google:1234"] {
            let error = start(&[socket, ("VALLY_COLLECTOR_ADMINS", bad)]).expect_err(bad).to_string();
            assert!(error.contains("VALLY_COLLECTOR_ADMINS"), "{error}");
        }
        let error = start(&[("VALLY_COLLECTOR_ADMINS", "google:1234")]).expect_err("소켓 없이 허용 목록만").to_string();
        assert!(error.contains("VALLY_COLLECTOR_SOCKET"), "{error}");
        assert!(start(&[socket]).is_ok(), "소켓만 있고 허용 목록이 비어도 시작한다(꺼짐)");
    }

    #[test]
    fn the_order_audit_api_uses_the_build_default_when_linked_and_only_https_or_loopback() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config.order_audit_url.map(|url| url.as_str().to_owned()));
        assert_eq!(start(&[]).unwrap(), None, "계정이 연결되지 않으면 주문 기록 주소를 기본으로 넣지 않는다");
        assert_eq!(start(&[("VALLY_API_URL", "")]).unwrap(), None);
        assert_eq!(start(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com")]).unwrap().as_deref(), Some(DEFAULT_API_URL), "계정이 연결되고 주소가 없으면 빌드 기본값을 쓴다");
        assert_eq!(
            start(&[
                ("VALLY_ACCOUNT_SERVER_URL", "http://127.0.0.1:8090"),
                ("VALLY_CLOCK_START", "20261106203000"),
                ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1"),
                ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1"),
            ])
            .unwrap(),
            None,
            "시험 시계에서는 주소가 비어 있을 때 운영 기본값을 부르지 않는다"
        );
        assert_eq!(start(&[("VALLY_API_URL", "https://api.example.com/")]).unwrap().as_deref(), Some("https://api.example.com"));
        for bad in ["http://api.example.com", "https://api.example.com/v1", "api.example.com"] {
            let error = start(&[("VALLY_API_URL", bad)]).expect_err(bad).to_string();
            assert!(error.contains("VALLY_API_URL"), "{error}");
        }
    }

    #[test]
    fn local_only_mode_does_not_need_a_home_for_the_account_state_file() {
        let no_home = || Err(ConfigError("HOME이 없다".into()));
        let (c, _) = Config::from_vars(vars(&[]), vars(&[]), lock, token, key, no_home).unwrap();
        assert_eq!(c.account_state_path, None);
        let linked = vars(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com")]);
        assert!(Config::from_vars(vars(&[]), linked.clone(), lock, token, key, no_home).is_err(), "계정 서버를 쓰면 상태 파일 경로가 필요하다");
        let with_path = vars(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com"), ("VALLY_ACCOUNT_STATE_PATH", "/x/account.json")]);
        assert!(Config::from_vars(vars(&[]), with_path, lock, token, key, no_home).is_ok());
    }

    #[test]
    fn the_account_state_path_defaults_under_xdg_state_and_cannot_be_another_file() {
        let (c, _) = Config::from_vars(vars(&[]), vars(&[("VALLY_ACCOUNT_STATE_PATH", "/x/account.json")]), lock, token, key, account).unwrap();
        assert_eq!(c.account_state_path, Some(PathBuf::from("/x/account.json")));
        let (c, _) = Config::from_vars(vars(&[]), vars(&[]), lock, token, key, account).unwrap();
        assert_eq!(c.account_state_path, Some(PathBuf::from("/nonexistent/account.json")));
        assert_eq!(state_file_path_from(Some("/s".into()), Some("/h".into()), "account.json", "K").unwrap(), PathBuf::from("/s/vallythevally/account.json"));
        assert_eq!(state_file_path_from(None, Some("/h".into()), "account.json", "K").unwrap(), PathBuf::from("/h/.local/state/vallythevally/account.json"));
        assert!(Config::from_vars(vars(&[]), vars(&[("VALLY_ACCOUNT_STATE_PATH", "/nonexistent/token.json")]), lock, token, key, account).is_err());
    }

    #[test]
    fn no_other_file_can_be_the_registered_ip_file_next_to_the_key_file() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|_| ());
        let beside_key = "/state/vally/kiwoom-ip.json";
        for key_name in ["VALLY_KIWOOM_KEY_PATH", "VALLY_TOKEN_PATH", "VALLY_LOCK_PATH", "VALLY_DB_PATH", "VALLY_SCREENER_DB_PATH", "VALLY_FINANCIAL_DB_PATH"] {
            let pairs = if key_name == "VALLY_KIWOOM_KEY_PATH" { vec![(key_name, beside_key)] } else { vec![("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), (key_name, beside_key)] };
            let error = start(&pairs).expect_err(key_name).to_string();
            assert!(error.contains(key_name) && error.contains("kiwoom-ip.json"), "{error}");
        }
        assert!(start(&[("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), ("VALLY_TOKEN_PATH", "/elsewhere/kiwoom-ip.json")]).is_ok(), "다른 폴더의 같은 이름은 겹치지 않는다");
    }

    #[test]
    fn no_other_file_can_be_the_order_switch_file_next_to_the_key_file() {
        let start = |pairs: &[(&str, &str)]| Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|_| ());
        for key_name in ["VALLY_TOKEN_PATH", "VALLY_LOCK_PATH", "VALLY_DB_PATH", "VALLY_SCREENER_DB_PATH", "VALLY_FINANCIAL_DB_PATH"] {
            let error = start(&[("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), (key_name, "/state/vally/kiwoom-orders.json")]).expect_err(key_name).to_string();
            assert!(error.contains(key_name) && error.contains("kiwoom-orders.json"), "{error}");
        }
        assert!(start(&[("VALLY_KIWOOM_KEY_PATH", "/state/vally/kiwoom-key.json"), ("VALLY_TOKEN_PATH", "/elsewhere/kiwoom-orders.json")]).is_ok());
    }

    const MOCK_KEY: &str = "FAKE-MOCK-APPKEY-cfg-3333";
    const MOCK_SECRET: &str = "FAKE-MOCK-SECRET-cfg-4444";
    const MOCK_KEYS: [(&str, &str); 3] = [("VALLY_KIWOOM_ENV", "mock"), ("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY), ("VALLY_KIWOOM_MOCK_APP_SECRET", MOCK_SECRET)];
    const MOCK_HOSTS: [(&str, &str); 2] = [("VALLY_KIWOOM_BASE_URL", "https://mockapi.kiwoom.com"), ("VALLY_KIWOOM_WS_URL", "wss://mockapi.kiwoom.com:10000/api/dostk/websocket")];

    fn start(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
        Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config)
    }

    #[test]
    fn mock_env_uses_mock_hosts_and_mock_state_paths() {
        let config = start(&MOCK_KEYS).unwrap();
        assert_eq!(config.kiwoom_environment, KiwoomEnvironment::Mock);
        assert_eq!((config.kiwoom_base_url.as_str(), config.kiwoom_ws_url.as_str()), (MOCK_HOSTS[0].1, MOCK_HOSTS[1].1));
        let credentials = config.kiwoom_credentials.as_ref().unwrap();
        assert_eq!((credentials.app_key.expose().as_str(), credentials.app_secret.expose().as_str()), (MOCK_KEY, MOCK_SECRET));
        assert_eq!(config.lock_path, PathBuf::from("/nonexistent/mock/test.lock"));
        assert_eq!(config.token_path, PathBuf::from("/nonexistent/mock/token.json"));
        assert_eq!(config.kiwoom_key_path, PathBuf::from("/nonexistent/mock/kiwoom-key.json"));
        assert_eq!(config.db_path, PathBuf::from("data/mock/vally.db"));
        assert_eq!(config.screener_db_path, PathBuf::from("data/mock/screener.duckdb"));
        assert_eq!(config.financial_db_path, PathBuf::from("data/mock/financials.db"));
        assert_eq!(config.bind.socket_addr(), "127.0.0.1:8081".parse().unwrap());
        assert!(!config.screener_update_on_start);
        assert_eq!(config.account_state_path, None, "모의에서는 기본 계정 상태 파일을 쓰지 않는다");

        let mut explicit = MOCK_KEYS.to_vec();
        explicit.extend([("VALLY_BIND", "127.0.0.1:9"), ("VALLY_DB_PATH", "elsewhere/user.db"), ("VALLY_TOKEN_PATH", "/x/token.json"), ("VALLY_SCREENER_UPDATE_ON_START", "on")]);
        let config = start(&explicit).unwrap();
        assert_eq!(config.bind.socket_addr().port(), 9);
        assert_eq!((config.db_path, config.token_path), (PathBuf::from("elsewhere/user.db"), PathBuf::from("/x/token.json")), "명시한 값이 기본값보다 앞선다");
        assert_eq!(config.financial_db_path, PathBuf::from("elsewhere/financials.db"));
        assert!(config.screener_update_on_start);

        let real = start(&[]).unwrap();
        assert_eq!(real.kiwoom_environment, KiwoomEnvironment::Real);
        assert_eq!((real.kiwoom_base_url.as_str(), real.bind.socket_addr().port(), real.db_path), (KIWOOM_BASE_URL, 8080, PathBuf::from("data/vally.db")));
        assert_eq!(real.lock_path, PathBuf::from("/nonexistent/test.lock"));
        assert!(real.screener_update_on_start);
        assert!(start(&[("VALLY_KIWOOM_ENV", "real")]).is_ok());
        let keyless = start(&[("VALLY_KIWOOM_ENV", "mock")]).unwrap();
        assert!(keyless.kiwoom_credentials.is_none(), "모의도 키 없이 켜진다");
    }

    #[test]
    fn mock_env_refuses_real_keys_and_real_hosts() {
        for real_key in ["VALLY_KIWOOM_APP_KEY", "VALLY_KIWOOM_APP_SECRET"] {
            let mut pairs = MOCK_KEYS.to_vec();
            pairs.push((real_key, "FAKE-REAL-VALUE-must-not-print"));
            let error = start(&pairs).expect_err(real_key).to_string();
            assert!(error.contains(real_key) && !error.contains("FAKE-"), "{error}");
        }
        let mut file_and_process = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", KEY)]), vars(&MOCK_KEYS), lock, token, key, account);
        assert!(file_and_process.is_err(), "설정 파일의 실전 키도 거절한다");
        file_and_process = Config::from_vars(vars(&[("VALLY_KIWOOM_APP_KEY", "")]), vars(&MOCK_KEYS), lock, token, key, account);
        assert!(file_and_process.is_ok(), "빈 실전 키 변수는 없는 것과 같다");

        let mut with_real_hosts = MOCK_KEYS.to_vec();
        with_real_hosts.extend(REAL);
        let error = start(&with_real_hosts).expect_err("모의 + 실전 주소").to_string();
        assert!(error.contains("mockapi.kiwoom.com") && !error.contains(MOCK_KEY) && !error.contains(MOCK_SECRET), "{error}");
        let mut one_real = MOCK_KEYS.to_vec();
        one_real.extend([MOCK_HOSTS[0], REAL[1]]);
        assert!(start(&one_real).is_err(), "모의 REST + 실전 WS");

        for half in [&MOCK_KEYS[..2], &[MOCK_KEYS[0], MOCK_KEYS[2]][..]] {
            let error = start(half).expect_err("모의 키는 둘 다 적거나 둘 다 비운다").to_string();
            assert!(error.contains("VALLY_KIWOOM_MOCK_APP_KEY") && !error.contains("FAKE-"), "{error}");
        }
        let mut one_url = MOCK_KEYS.to_vec();
        one_url.push(MOCK_HOSTS[0]);
        assert!(start(&one_url).is_err());
    }

    #[test]
    fn real_env_refuses_mock_hosts() {
        let mut pairs = vec![("VALLY_KIWOOM_APP_KEY", KEY), ("VALLY_KIWOOM_APP_SECRET", SECRET)];
        pairs.extend(MOCK_HOSTS);
        assert!(start(&pairs).is_err(), "실전 + 모의 주소");
        pairs.push(("VALLY_KIWOOM_ENV", "real"));
        assert!(start(&pairs).is_err());
        let ignored = start(&[("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY), ("VALLY_KIWOOM_MOCK_APP_SECRET", MOCK_SECRET)]).unwrap();
        assert!(ignored.kiwoom_credentials.is_none(), "실전에서는 모의 키 변수를 무시한다");
        let half_mock = start(&[("VALLY_KIWOOM_MOCK_APP_KEY", MOCK_KEY)]);
        assert!(half_mock.is_ok(), "실전에서는 모의 키가 반쪽이어도 무시한다");
    }

    #[test]
    fn only_exact_kiwoom_hosts_are_accepted() {
        let loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
        for environment in ["real", "mock"] {
            for (rest, ws) in [("https://openapi.kiwoom.com", "wss://openapi.kiwoom.com:10000/ws"), ("https://kiwoom.com", "wss://kiwoom.com/ws"), ("https://api.kiwoom.com.evil.test", "wss://api.kiwoom.com.evil.test/ws"), ("https://sub.mockapi.kiwoom.com", "wss://sub.mockapi.kiwoom.com/ws")] {
                let error = start(&[("VALLY_KIWOOM_ENV", environment), ("VALLY_KIWOOM_BASE_URL", rest), ("VALLY_KIWOOM_WS_URL", ws)]).expect_err(rest).to_string();
                assert!(error.contains("VALLY_KIWOOM_BASE_URL"), "{error}");
            }
            let mut pairs = vec![("VALLY_KIWOOM_ENV", environment)];
            pairs.extend(loopback);
            assert!(start(&pairs).is_ok(), "루프백은 {environment}에서 된다");
            pairs.push(("VALLY_CLOCK_START", "20261109100000"));
            assert!(start(&pairs).is_ok(), "시험 시계는 루프백과 {environment}에서 뜬다");
        }
        let mut official_with_clock = MOCK_KEYS.to_vec();
        official_with_clock.extend(MOCK_HOSTS);
        assert!(start(&official_with_clock).is_ok());
        official_with_clock.push(("VALLY_CLOCK_START", "20261109100000"));
        assert!(start(&official_with_clock).is_err(), "시험 시계는 모의 공식 주소와도 뜨지 않는다");
    }

    #[test]
    fn mock_env_refuses_the_account_server() {
        let mut pairs = MOCK_KEYS.to_vec();
        pairs.push(("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com"));
        let error = start(&pairs).expect_err("모의 + 계정 서버").to_string();
        assert!(error.contains("VALLY_ACCOUNT_SERVER_URL"), "{error}");
        pairs.push(("VALLY_ACCOUNT_STATE_PATH", "/x/account.json"));
        assert!(start(&pairs).is_err());
        assert!(start(&[("VALLY_ACCOUNT_SERVER_URL", "https://account.example.com")]).is_ok(), "실전은 그대로다");
        let mut empty = MOCK_KEYS.to_vec();
        empty.push(("VALLY_ACCOUNT_SERVER_URL", ""));
        assert!(start(&empty).is_ok());
    }

    #[test]
    fn an_unknown_kiwoom_environment_stops_the_start() {
        for bad in ["", "Mock", "paper", "demo", "REAL", "mock "] {
            let error = start(&[("VALLY_KIWOOM_ENV", bad)]).expect_err(bad).to_string();
            assert!(error.contains("VALLY_KIWOOM_ENV"), "{error}");
        }
    }

    #[test]
    fn the_mock_keys_and_the_environment_are_known_settings() {
        let (_, warnings) = Config::from_vars(vars(&[]), vars(&MOCK_KEYS), lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    const KIS_APP_KEY: &str = "FAKE-KIS-APPKEY-cfg-3333";
    const KIS_APP_SECRET: &str = "FAKE-KIS-SECRET-cfg-4444";
    const KIS_KEYS: [(&str, &str); 2] = [("VALLY_KIS_APP_KEY", KIS_APP_KEY), ("VALLY_KIS_APP_SECRET", KIS_APP_SECRET)];
    const KIS_LOOPBACK: [(&str, &str); 2] = [("VALLY_KIS_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIS_WS_URL", "ws://127.0.0.1:6")];

    fn start_kis(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
        Config::from_vars(vars(&[]), vars(pairs), lock, token, key, account).map(|(config, _)| config)
    }

    #[test]
    fn kis_keys_are_both_given_or_both_empty_and_the_error_has_no_value() {
        let config = start_kis(&KIS_KEYS).unwrap();
        let credentials = config.kis_credentials.expect("한투 키");
        assert_eq!((credentials.app_key.expose().as_str(), credentials.app_secret.expose().as_str()), (KIS_APP_KEY, KIS_APP_SECRET));
        assert_eq!((config.kis_base_url.as_str(), config.kis_ws_url.as_str()), (KIS_BASE_URL, KIS_WS_URL));
        assert!(start_kis(&[]).unwrap().kis_credentials.is_none());
        assert!(start_kis(&[("VALLY_KIS_APP_KEY", ""), ("VALLY_KIS_APP_SECRET", "")]).unwrap().kis_credentials.is_none(), "빈 값은 없는 것과 같다");
        for half in [&KIS_KEYS[..1], &KIS_KEYS[1..]] {
            let error = start_kis(half).expect_err("한쪽만").to_string();
            assert!(error.contains("VALLY_KIS_APP_KEY") && !error.contains("FAKE-"), "{error}");
        }
    }

    #[test]
    fn kis_account_number_and_hts_id_come_with_the_kis_key_and_a_bad_shape_names_only_the_variable() {
        let config = start_kis(&[KIS_KEYS[0], KIS_KEYS[1], ("VALLY_KIS_ACCOUNT_NO", "50012356-01"), ("VALLY_KIS_HTS_ID", "fakehts01")]).unwrap();
        assert_eq!(config.kis_account.number.as_ref().map(|number| number.tail()), Some("56".to_owned()));
        assert_eq!(config.kis_account.hts_id.as_ref().map(|id| id.expose().to_owned()), Some("fakehts01".to_owned()));
        assert_eq!(start_kis(&KIS_KEYS).unwrap().kis_account, crate::trading::KisAccountSettings::default());
        let error = start_kis(&[KIS_KEYS[0], KIS_KEYS[1], ("VALLY_KIS_ACCOUNT_NO", "5001235601")]).expect_err("모양이 틀림").to_string();
        assert!(error.contains("VALLY_KIS_ACCOUNT_NO") && !error.contains("5001235601"), "{error}");
        let error = start_kis(&[("VALLY_KIS_ACCOUNT_NO", "50012356-01")]).expect_err("한투 키 없이").to_string();
        assert!(error.contains("VALLY_KIS_ACCOUNT_NO") && !error.contains("50012356"), "{error}");
    }

    #[test]
    fn kis_variables_are_known_settings() {
        let mut pairs = KIS_KEYS.to_vec();
        pairs.extend([("VALLY_KIS_TOKEN_PATH", "/x/kis-token.json")]);
        pairs.extend(KIS_LOOPBACK);
        let (_, warnings) = Config::from_vars(vars(&[]), vars(&pairs), lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    #[test]
    fn the_mock_process_refuses_kis_keys_without_printing_values() {
        for kis_key in ["VALLY_KIS_APP_KEY", "VALLY_KIS_APP_SECRET"] {
            let mut pairs = MOCK_KEYS.to_vec();
            pairs.push((kis_key, "FAKE-KIS-VALUE-must-not-print"));
            let error = start_kis(&pairs).expect_err(kis_key).to_string();
            assert!(error.contains(kis_key) && !error.contains("FAKE-"), "{error}");
        }
        let mut both = MOCK_KEYS.to_vec();
        both.extend(KIS_KEYS);
        let error = start_kis(&both).expect_err("모의 + 한투 키").to_string();
        assert!(error.contains("VALLY_KIS_APP_KEY") && !error.contains(KIS_APP_KEY) && !error.contains(KIS_APP_SECRET), "{error}");
        let mut empty = MOCK_KEYS.to_vec();
        empty.extend([("VALLY_KIS_APP_KEY", ""), ("VALLY_KIS_APP_SECRET", "")]);
        assert!(start_kis(&empty).is_ok(), "빈 한투 키 변수는 없는 것과 같다");
    }

    #[test]
    fn kis_urls_must_both_be_official_or_both_loopback() {
        let official = [("VALLY_KIS_BASE_URL", KIS_BASE_URL), ("VALLY_KIS_WS_URL", KIS_WS_URL)];
        assert!(start_kis(&official).is_ok());
        let config = start_kis(&KIS_LOOPBACK).unwrap();
        assert_eq!((config.kis_base_url.as_str(), config.kis_ws_url.as_str()), ("http://127.0.0.1:5", "ws://127.0.0.1:6"));
        assert!(start_kis(&KIS_LOOPBACK[..1]).is_err(), "REST 주소만");
        assert!(start_kis(&KIS_LOOPBACK[1..]).is_err(), "WS 주소만");
        assert!(start_kis(&official[..1]).is_err(), "공식 REST만");
        assert!(start_kis(&[KIS_LOOPBACK[0], ("VALLY_KIS_WS_URL", "")]).is_err(), "빈 값");
        assert!(start_kis(&[KIS_LOOPBACK[0], official[1]]).is_err(), "루프백 REST + 공식 WS");
        assert!(start_kis(&[official[0], KIS_LOOPBACK[1]]).is_err(), "공식 REST + 루프백 WS");
    }

    #[test]
    fn kis_urls_that_are_neither_official_nor_loopback_are_refused() {
        let mock_hosts = [("VALLY_KIS_BASE_URL", "https://openapivts.koreainvestment.com:29443"), ("VALLY_KIS_WS_URL", "ws://ops.koreainvestment.com:31000")];
        assert!(start_kis(&mock_hosts).is_err(), "모의투자 주소");
        for (base, ws) in [
            ("https://evil.example.com", KIS_WS_URL),
            ("http://openapi.koreainvestment.com:9443", KIS_WS_URL),
            ("https://user:pass@openapi.koreainvestment.com:9443", KIS_WS_URL),
            (KIS_BASE_URL, "ws://evil.example.com:21000"),
            (KIS_BASE_URL, "wss://ops.koreainvestment.com:21000"),
            ("https://openapi.koreainvestment.com:29443", KIS_WS_URL),
            ("https://openapi.koreainvestment.com", KIS_WS_URL),
            (KIS_BASE_URL, "ws://ops.koreainvestment.com:31000"),
            (KIS_BASE_URL, "ws://ops.koreainvestment.com:21000/extra"),
            ("https://127.0.0.1:5", "ws://127.0.0.1:6"),
            ("http://127.0.0.1:5", "wss://127.0.0.1:6"),
        ] {
            let error = start_kis(&[("VALLY_KIS_BASE_URL", base), ("VALLY_KIS_WS_URL", ws)]).expect_err(base).to_string();
            assert!(error.contains("VALLY_KIS_") && !error.contains("pass"), "{error}");
        }
    }

    #[test]
    fn the_test_clock_starts_only_with_loopback_kis_addresses() {
        let clock = ("VALLY_CLOCK_START", "20261110090000");
        let kiwoom_loopback = [("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:5"), ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:5/api/dostk/websocket")];
        let with = |extra: &[(&str, &str)]| {
            let mut pairs = kiwoom_loopback.to_vec();
            pairs.push(clock);
            pairs.extend(extra.iter().copied());
            start_kis(&pairs)
        };
        assert!(with(&[]).is_ok(), "한투를 쓰지 않으면 상관없다");
        assert!(with(&KIS_LOOPBACK).is_ok());
        let mut loopback_with_keys = KIS_KEYS.to_vec();
        loopback_with_keys.extend(KIS_LOOPBACK);
        assert!(with(&loopback_with_keys).is_ok());
        let error = with(&KIS_KEYS).expect_err("공식 한투 키와 시험 시계").to_string();
        assert!(error.contains("VALLY_CLOCK_START") && !error.contains("FAKE-"), "{error}");
        assert!(with(&[("VALLY_KIS_BASE_URL", KIS_BASE_URL), ("VALLY_KIS_WS_URL", KIS_WS_URL)]).is_err(), "공식 한투 주소와 시험 시계");
    }

    #[test]
    fn the_kis_token_file_defaults_beside_the_kiwoom_token_file_and_cannot_be_another_state_file() {
        assert_eq!(start_kis(&KIS_KEYS).unwrap().kis_token_path, Some(PathBuf::from("/nonexistent/kis-token.json")));
        assert_eq!(start_kis(&[]).unwrap().kis_token_path, None, "한투를 쓰지 않으면 경로도 없다");
        let mut explicit = KIS_KEYS.to_vec();
        explicit.push(("VALLY_KIS_TOKEN_PATH", "/x/kis.json"));
        assert_eq!(start_kis(&explicit).unwrap().kis_token_path, Some(PathBuf::from("/x/kis.json")));
        for other in ["VALLY_TOKEN_PATH", "VALLY_KIWOOM_KEY_PATH", "VALLY_LOCK_PATH", "VALLY_DB_PATH", "VALLY_ACCOUNT_STATE_PATH"] {
            let mut same = KIS_KEYS.to_vec();
            same.extend([("VALLY_KIS_TOKEN_PATH", "/x/shared.json"), (other, "/x/shared.json")]);
            let error = start_kis(&same).expect_err(other).to_string();
            assert!(error.contains("VALLY_KIS_TOKEN_PATH"), "{other}: {error}");
        }
    }

    #[test]
    fn watchdog_settings_default_override_disable_and_validate_without_unknown_key_warnings() {
        let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(
            config.watchdog,
            Some(
                crate::watchdog::WatchdogConfig::new(
                    crate::watchdog::DEFAULT_INTERVAL,
                    crate::watchdog::DEFAULT_TIMEOUT,
                    PathBuf::from("/srv/vally/watchdog-dumps"),
                )
                .unwrap()
            )
        );

        let mut custom = vars(&REAL);
        custom.extend(vars(&[
            ("VALLY_WATCHDOG_TIMEOUT_SECS", "45"),
            ("VALLY_WATCHDOG_INTERVAL_SECS", "3"),
            ("VALLY_WATCHDOG_DUMP_DIR", "/tmp/custom-dumps"),
        ]));
        let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(
            config.watchdog,
            Some(
                crate::watchdog::WatchdogConfig::new(
                    Duration::from_secs(3),
                    Duration::from_secs(45),
                    PathBuf::from("/tmp/custom-dumps"),
                )
                .unwrap()
            )
        );

        for disabled in ["0", "off"] {
            let mut off = vars(&REAL);
            off.insert("VALLY_WATCHDOG_TIMEOUT_SECS".into(), disabled.into());
            let (config, warnings) = Config::from_vars(file.clone(), off, lock, token, key, account).unwrap();
            assert!(warnings.is_empty(), "{warnings:?}");
            assert_eq!(config.watchdog, None, "{disabled}");
        }

        let over_timeout = (crate::watchdog::MAX_TIMEOUT_SECS + 1).to_string();
        let over_interval = (crate::watchdog::MAX_INTERVAL_SECS + 1).to_string();
        let u64_max = u64::MAX.to_string();
        for (name, value) in [
            ("VALLY_WATCHDOG_TIMEOUT_SECS", "-1"),
            ("VALLY_WATCHDOG_TIMEOUT_SECS", "abc"),
            ("VALLY_WATCHDOG_TIMEOUT_SECS", over_timeout.as_str()),
            ("VALLY_WATCHDOG_TIMEOUT_SECS", u64_max.as_str()),
            ("VALLY_WATCHDOG_INTERVAL_SECS", "0"),
            ("VALLY_WATCHDOG_INTERVAL_SECS", "-5"),
            ("VALLY_WATCHDOG_INTERVAL_SECS", "abc"),
            ("VALLY_WATCHDOG_INTERVAL_SECS", over_interval.as_str()),
            ("VALLY_WATCHDOG_INTERVAL_SECS", u64_max.as_str()),
        ] {
            let mut bad = vars(&REAL);
            bad.insert(name.into(), value.into());
            let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(&format!("{name}={value}"));
            assert!(err.0.contains("1~3600"), "{name}={value}: {}", err.0);
        }

        let max_timeout = crate::watchdog::MAX_TIMEOUT_SECS.to_string();
        let max_interval = crate::watchdog::MAX_INTERVAL_SECS.to_string();
        let mut at_max = vars(&REAL);
        at_max.extend(vars(&[
            ("VALLY_WATCHDOG_TIMEOUT_SECS", max_timeout.as_str()),
            ("VALLY_WATCHDOG_INTERVAL_SECS", max_interval.as_str()),
        ]));
        let (config, warnings) = Config::from_vars(file.clone(), at_max, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(
            config.watchdog,
            Some(
                crate::watchdog::WatchdogConfig::new(
                    Duration::from_secs(crate::watchdog::MAX_INTERVAL_SECS),
                    Duration::from_secs(crate::watchdog::MAX_TIMEOUT_SECS),
                    PathBuf::from("/srv/vally/watchdog-dumps"),
                )
                .unwrap()
            )
        );

        let mut off_with_bad_interval = vars(&REAL);
        off_with_bad_interval.extend(vars(&[
            ("VALLY_WATCHDOG_TIMEOUT_SECS", "off"),
            ("VALLY_WATCHDOG_INTERVAL_SECS", "0"),
        ]));
        assert!(Config::from_vars(file, off_with_bad_interval, lock, token, key, account).is_err());
    }

    #[test]
    fn duckdb_threads_defaults_overrides_and_rejects_out_of_range_values() {
        let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.duckdb_threads, DEFAULT_DUCKDB_THREADS);

        let mut custom = vars(&REAL);
        custom.insert("VALLY_DUCKDB_THREADS".into(), "2".into());
        let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.duckdb_threads, 2);

        for invalid in ["0", "-2", "65", "abc"] {
            let mut bad = vars(&REAL);
            bad.insert("VALLY_DUCKDB_THREADS".into(), invalid.into());
            let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(invalid);
            assert!(err.0.contains("VALLY_DUCKDB_THREADS"), "{invalid}: {}", err.0);
        }
    }

    #[test]
    fn http_log_settings_default_override_and_validate_without_unknown_key_warnings() {
        let file = vars(&[("VALLY_DB_PATH", "/srv/vally/vally.db")]);
        let (config, warnings) = Config::from_vars(file.clone(), vars(&REAL), lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.http_log, crate::http_log::HttpLogConfig::default());

        let mut empty = vars(&REAL);
        empty.insert("VALLY_HTTP_SLOW_MS".into(), String::new());
        let (config, warnings) = Config::from_vars(file.clone(), empty, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.http_log, crate::http_log::HttpLogConfig::default());

        let mut custom = vars(&REAL);
        custom.insert("VALLY_HTTP_SLOW_MS".into(), "250".into());
        let (config, warnings) = Config::from_vars(file.clone(), custom, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.http_log.slow_threshold(), Duration::from_millis(250));

        let max_ms = crate::http_log::MAX_SLOW_THRESHOLD_MS.to_string();
        let mut at_max = vars(&REAL);
        at_max.insert("VALLY_HTTP_SLOW_MS".into(), max_ms);
        let (config, warnings) = Config::from_vars(file.clone(), at_max, lock, token, key, account).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(config.http_log.slow_threshold(), Duration::from_millis(crate::http_log::MAX_SLOW_THRESHOLD_MS));

        let over_max = (crate::http_log::MAX_SLOW_THRESHOLD_MS + 1).to_string();
        let u64_max = u64::MAX.to_string();
        for invalid in ["0", "-1", "abc", " 100 ", over_max.as_str(), u64_max.as_str()] {
            let mut bad = vars(&REAL);
            bad.insert("VALLY_HTTP_SLOW_MS".into(), invalid.into());
            let err = Config::from_vars(file.clone(), bad, lock, token, key, account).expect_err(invalid);
            assert!(err.0.contains("VALLY_HTTP_SLOW_MS"), "{invalid}: {}", err.0);
        }
    }
}
