use crate::config::*;
use crate::secrets::Secret;
use crate::store::GroupCommit;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use std::collections::HashMap;
use std::net::SocketAddr;

pub enum StoreSetting {
    Sqlite { path: std::path::PathBuf, group_commit: GroupCommit },
    Memory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScheduledRuns {
    On,
    Off,
}

pub struct Settings {
    pub bind: SocketAddr,
    pub store: StoreSetting,
    pub ticket_seed: [u8; 32],
    pub config: ApiConfig,
    pub shared_reads: Option<shared_reads::ReadsConfig>,
    pub operator_kiwoom: Option<OperatorKiwoomKey>,
    pub gateway_internal_url: Option<String>,
    pub scheduled_runs: ScheduledRuns,
    pub account_server: Option<crate::connector::AccountServerUrl>,
    pub assist: crate::script_assist::config::AssistConfig,
    pub guard: crate::admission::GuardSettings,
}

pub struct OperatorKiwoomKey {
    pub app_key: Secret,
    pub app_secret: Secret,
}

pub const DEFAULT_SHARED_POLL_MILLIS: u32 = 1000;
pub const DEFAULT_SNAPSHOT_STALE_SECS: u32 = 120;
pub const DEFAULT_QUERY_PER_SECOND: u32 = crate::read_limit::OPERATOR_READS_PER_SEC as u32;
pub const DEFAULT_QUERY_BURST: u32 = crate::read_limit::OPERATOR_READ_BURST as u32;

fn absolute(name: &str, value: &str) -> Result<std::path::PathBuf, ConfigError> {
    let path = std::path::PathBuf::from(value);
    if path.is_absolute() { Ok(path) } else { Err(ConfigError(format!("{name}는 절대 경로여야 합니다"))) }
}

pub use service_env::parse_env_file;

pub const MAX_DB_GROUP_WAIT_MILLIS: u64 = 20;

fn group_commit(values: &HashMap<String, String>) -> Result<GroupCommit, ConfigError> {
    let get = |name: &str| values.get(name).filter(|value| !value.is_empty()).map(String::as_str);
    let wait = match get("TIKK_API_DB_GROUP_WAIT_MS") {
        None => None,
        Some(value) => Some(
            value
                .parse()
                .ok()
                .filter(|millis| *millis <= MAX_DB_GROUP_WAIT_MILLIS)
                .ok_or_else(|| ConfigError(format!("TIKK_API_DB_GROUP_WAIT_MS는 0에서 {MAX_DB_GROUP_WAIT_MILLIS}까지의 정수여야 합니다")))?,
        ),
    };
    match get("TIKK_API_DB_GROUP_COMMIT") {
        None | Some("on") => Ok(GroupCommit::On { wait: std::time::Duration::from_millis(wait.unwrap_or(0)) }),
        Some("off") if wait.is_none() => Ok(GroupCommit::Off),
        Some("off") => Err(ConfigError("TIKK_API_DB_GROUP_WAIT_MS는 TIKK_API_DB_GROUP_COMMIT=off와 함께 쓰지 않습니다".into())),
        Some(_) => Err(ConfigError("TIKK_API_DB_GROUP_COMMIT는 on 또는 off여야 합니다".into())),
    }
}

impl Settings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<Self, ConfigError> {
        let get = |name: &str| values.get(name).filter(|value| !value.is_empty());
        let required = |name: &str| get(name).cloned().ok_or_else(|| ConfigError(format!("{name}가 필요합니다")));
        let number = |name: &str, default: u32| get(name).map_or(Ok(default), |value| value.parse().map_err(|_| ConfigError(format!("{name}를 읽을 수 없습니다"))));
        let endpoint = |name: &str, default: &str| IdpUrl::parse(get(name).map_or(default, String::as_str));
        let public_url = PublicUrl::parse(&required("TIKK_API_PUBLIC_ORIGIN")?)?;
        let bind = get("TIKK_API_BIND")
            .map_or("127.0.0.1:8790", String::as_str)
            .parse()
            .map_err(|_| ConfigError("TIKK_API_BIND를 읽을 수 없습니다".into()))?;
        if values.contains_key("TIKK_API_DATABASE_URL") {
            return Err(ConfigError("TIKK_API_DATABASE_URL은 Postgres 제거로 폐지됐습니다. env 파일에서 지우고 TIKK_API_DB_PATH만 두세요".into()));
        }
        let store = match (get("TIKK_API_DB_PATH"), get("TIKK_API_DEV_MEMORY_STORE").map(String::as_str)) {
            (Some(path), None) => StoreSetting::Sqlite { path: absolute("TIKK_API_DB_PATH", path)?, group_commit: group_commit(values)? },
            (None, Some("1")) => StoreSetting::Memory,
            _ => return Err(ConfigError("TIKK_API_DB_PATH를 주거나, 개발용으로 TIKK_API_DEV_MEMORY_STORE=1만 줍니다".into())),
        };
        if !matches!(store, StoreSetting::Sqlite { .. })
            && let Some(dependent) = ["TIKK_API_DB_GROUP_COMMIT", "TIKK_API_DB_GROUP_WAIT_MS"].into_iter().find(|name| get(name).is_some())
        {
            return Err(ConfigError(format!("{dependent}는 TIKK_API_DB_PATH와 함께 줍니다")));
        }
        let ticket_seed: [u8; 32] = URL_SAFE_NO_PAD
            .decode(required("TIKK_API_TICKET_SEED")?)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or_else(|| ConfigError("TIKK_API_TICKET_SEED는 32바이트 base64url이어야 합니다".into()))?;
        let optional_pair = |id_name: &str, secret_name: &str| match (get(id_name), get(secret_name)) {
            (Some(id), Some(secret)) => Ok(Some((id.clone(), Secret::new(secret.clone())))),
            (None, None) => Ok(None),
            (Some(_), None) => Err(ConfigError(format!("{secret_name}가 필요합니다"))),
            (None, Some(_)) => Err(ConfigError(format!("{id_name}가 필요합니다"))),
        };
        let google = match optional_pair("TIKK_API_GOOGLE_CLIENT_ID", "TIKK_API_GOOGLE_CLIENT_SECRET")? {
            Some((client_id, client_secret)) => Some(GoogleConfig {
                client_id,
                client_secret,
                authorize_url: endpoint("TIKK_API_GOOGLE_AUTHORIZE_URL", GOOGLE_AUTHORIZE_URL)?,
                token_url: endpoint("TIKK_API_GOOGLE_TOKEN_URL", GOOGLE_TOKEN_URL)?,
            }),
            None => None,
        };
        let naver = match optional_pair("TIKK_API_NAVER_CLIENT_ID", "TIKK_API_NAVER_CLIENT_SECRET")? {
            Some((client_id, client_secret)) => Some(NaverConfig {
                client_id,
                client_secret,
                authorize_url: endpoint("TIKK_API_NAVER_AUTHORIZE_URL", NAVER_AUTHORIZE_URL)?,
                token_url: endpoint("TIKK_API_NAVER_TOKEN_URL", NAVER_TOKEN_URL)?,
                profile_url: endpoint("TIKK_API_NAVER_PROFILE_URL", NAVER_PROFILE_URL)?,
            }),
            None => None,
        };
        if google.is_none() && naver.is_none() {
            return Err(ConfigError("로그인 공급자를 하나 이상 설정해야 합니다(TIKK_API_GOOGLE_CLIENT_ID 또는 TIKK_API_NAVER_CLIENT_ID)".into()));
        }
        let cell_count = u16::try_from(number("TIKK_API_GW_CELLS", 1)?).map_err(|_| ConfigError("TIKK_API_GW_CELLS가 너무 큽니다".into()))?;
        let cells = CellPlan::new(cell_count, number("TIKK_API_GW_CELL_CAPACITY", DEFAULT_CELL_CAPACITY)?)?;
        let internal_token = get("TIKK_API_INTERNAL_TOKEN").map(|value| crate::config::parse_internal_token(value)).transpose()?;
        let catalog_token = get("TIKK_API_CATALOG_TOKEN").map(|value| crate::config::parse_internal_token(value)).transpose()?;
        if let (Some(internal), Some(catalog)) = (internal_token.as_ref(), catalog_token.as_ref())
            && internal.expose() == catalog.expose()
        {
            return Err(ConfigError("TIKK_API_CATALOG_TOKEN은 TIKK_API_INTERNAL_TOKEN과 다른 값이어야 합니다".into()));
        }
        let account_list = |name: &str| get(name).map_or_else(|| Ok(std::collections::HashSet::new()), |value| crate::config::parse_account_list(name, value));
        let catalog_editors = account_list("TIKK_API_CATALOG_EDITORS")?;
        let operators = account_list("TIKK_API_OPERATORS")?;
        let catalog_workspace = get("TIKK_API_CATALOG_WORKSPACE")
            .map(|value| contract::ticket::AccountId::from_base64url(value.trim()).map_err(|_| ConfigError("TIKK_API_CATALOG_WORKSPACE는 계정 ID 하나여야 합니다".into())))
            .transpose()?;
        if catalog_workspace.is_some_and(|account| !operators.contains(&account) && !catalog_editors.contains(&account)) {
            return Err(ConfigError("TIKK_API_CATALOG_WORKSPACE의 계정은 TIKK_API_OPERATORS나 TIKK_API_CATALOG_EDITORS에 있어야 합니다".into()));
        }
        let operator = OperatorConfig {
            accounts: operators,
            catalog_workspace,
            feed_health_url: get("TIKK_API_FEED_INTERNAL_URL").map(|value| crate::config::parse_feed_health_url(value)).transpose()?,
            collector_socket: get("TIKK_API_COLLECTOR_SOCKET").map(|value| absolute("TIKK_API_COLLECTOR_SOCKET", value)).transpose()?,
        };
        let scheduled_runs = match get("TIKK_API_ACCUMULATE").map(String::as_str) {
            None | Some("off") => ScheduledRuns::Off,
            Some("on") => ScheduledRuns::On,
            Some(_) => return Err(ConfigError("TIKK_API_ACCUMULATE는 on 또는 off여야 합니다".into())),
        };
        let gateway_tickets = match get("TIKK_API_GATEWAY").map(String::as_str) {
            None | Some("off") => GatewayTickets::Off,
            Some("on") => GatewayTickets::On,
            Some(_) => return Err(ConfigError("TIKK_API_GATEWAY는 on 또는 off여야 합니다".into())),
        };
        let config = ApiConfig {
            public_url,
            google,
            naver,
            cells,
            max_accounts: number("TIKK_API_MAX_ACCOUNTS", DEFAULT_MAX_ACCOUNTS)?,
            pending_login_limit: number("TIKK_API_PENDING_LOGIN_LIMIT", DEFAULT_PENDING_LOGIN_LIMIT)?,
            internal_token,
            vault_origin: get("TIKK_API_VAULT_ORIGIN").map(|value| crate::config::parse_vault_origin(value)).transpose()?,
            catalog_editors,
            operator,
            catalog_token,
            accumulate: scheduled_runs,
            gateway_tickets,
        };
        let shared_reads = match get("TIKK_API_SHARED_DIR") {
            None => {
                for dependent in ["TIKK_API_KIWOOM_APP_KEY", "TIKK_API_KIWOOM_APP_SECRET", "TIKK_API_FINANCIAL_DB", "TIKK_API_SCREENER_DB", "TIKK_API_SCREENER_SNAPSHOT_STALE_SECS", "TIKK_API_SHARED_POLL_MILLIS", "TIKK_API_ETF_PDF_DIR", "TIKK_API_ETF_SHARES_DIR", "TIKK_API_HOGA_DIR", "TIKK_API_HOGA_ARCHIVE_DIR", "TIKK_API_QUERY_SOCKET", "TIKK_API_QUERY_PER_SECOND", "TIKK_API_QUERY_BURST"] {
                    if get(dependent).is_some() {
                        return Err(ConfigError(format!("{dependent}는 TIKK_API_SHARED_DIR와 함께 줍니다")));
                    }
                }
                None
            }
            Some(dir) => {
                let poll = number("TIKK_API_SHARED_POLL_MILLIS", DEFAULT_SHARED_POLL_MILLIS)?;
                if poll == 0 {
                    return Err(ConfigError("TIKK_API_SHARED_POLL_MILLIS는 1 이상이어야 합니다".into()));
                }
                Some(shared_reads::ReadsConfig {
                    shared_dir: absolute("TIKK_API_SHARED_DIR", dir)?,
                    poll: std::time::Duration::from_millis(u64::from(poll)),
                    financial_db: get("TIKK_API_FINANCIAL_DB").map(|path| absolute("TIKK_API_FINANCIAL_DB", path)).transpose()?,
                    screener_db: get("TIKK_API_SCREENER_DB").map(|path| absolute("TIKK_API_SCREENER_DB", path)).transpose()?,
                    snapshot_stale_limit: match number("TIKK_API_SCREENER_SNAPSHOT_STALE_SECS", DEFAULT_SNAPSHOT_STALE_SECS)? {
                        0 => return Err(ConfigError("TIKK_API_SCREENER_SNAPSHOT_STALE_SECS는 1 이상이어야 합니다".into())),
                        secs => std::time::Duration::from_secs(u64::from(secs)),
                    },
                    etf: match (get("TIKK_API_ETF_PDF_DIR"), get("TIKK_API_ETF_SHARES_DIR")) {
                        (None, None) => None,
                        (Some(pdf), Some(shares)) => {
                            if get("TIKK_API_SCREENER_DB").is_none() {
                                return Err(ConfigError("ETF 읽기는 TIKK_API_SCREENER_DB가 있어야 합니다".into()));
                            }
                            Some(shared_reads::EtfFolders { pdf_dir: absolute("TIKK_API_ETF_PDF_DIR", pdf)?, shares_dir: absolute("TIKK_API_ETF_SHARES_DIR", shares)? })
                        }
                        _ => return Err(ConfigError("TIKK_API_ETF_PDF_DIR와 TIKK_API_ETF_SHARES_DIR는 함께 줍니다".into())),
                    },
                    hoga_dir: get("TIKK_API_HOGA_DIR").map(|path| absolute("TIKK_API_HOGA_DIR", path)).transpose()?,
                    archive_dir: get("TIKK_API_HOGA_ARCHIVE_DIR").map(|path| absolute("TIKK_API_HOGA_ARCHIVE_DIR", path)).transpose()?,
                    query: match get("TIKK_API_QUERY_SOCKET") {
                        None => {
                            for dependent in ["TIKK_API_QUERY_PER_SECOND", "TIKK_API_QUERY_BURST"] {
                                if get(dependent).is_some() {
                                    return Err(ConfigError(format!("{dependent}는 TIKK_API_QUERY_SOCKET와 함께 줍니다")));
                                }
                            }
                            None
                        }
                        Some(socket) => {
                            if let Some(operator) = ["TIKK_API_KIWOOM_APP_KEY", "TIKK_API_KIWOOM_APP_SECRET"].into_iter().find(|name| get(name).is_some()) {
                                return Err(ConfigError(format!("TIKK_API_QUERY_SOCKET과 운영자 키({operator})는 함께 쓰지 않습니다. 시세는 조회 풀이 맡습니다")));
                            }
                            let per_second = number("TIKK_API_QUERY_PER_SECOND", DEFAULT_QUERY_PER_SECOND)?;
                            let burst = number("TIKK_API_QUERY_BURST", DEFAULT_QUERY_BURST)?;
                            if per_second == 0 || burst == 0 {
                                return Err(ConfigError("TIKK_API_QUERY_PER_SECOND와 TIKK_API_QUERY_BURST는 1 이상이어야 합니다".into()));
                            }
                            Some(shared_reads::QuerySettings { socket: absolute("TIKK_API_QUERY_SOCKET", socket)?, per_second, burst })
                        }
                    },
                    latest_reuse: std::time::Duration::ZERO,
                })
            }
        };
        let operator_kiwoom = optional_pair("TIKK_API_KIWOOM_APP_KEY", "TIKK_API_KIWOOM_APP_SECRET")?.map(|(app_key, app_secret)| OperatorKiwoomKey { app_key: Secret::new(app_key), app_secret });
        let gateway_internal_url = get("TIKK_API_GATEWAY_INTERNAL_URL").cloned();
        if gateway_internal_url.is_some() && (config.internal_token.is_none() || shared_reads.is_none()) {
            return Err(ConfigError("TIKK_API_GATEWAY_INTERNAL_URL은 TIKK_API_INTERNAL_TOKEN·TIKK_API_SHARED_DIR와 함께 줍니다".into()));
        }
        if gateway_internal_url.as_deref().is_some_and(|url| !(url.starts_with("http://") || url.starts_with("https://"))) {
            return Err(ConfigError("TIKK_API_GATEWAY_INTERNAL_URL은 http(s) 주소여야 합니다".into()));
        }
        let account_server = get("TIKK_API_ACCOUNT_SERVER_URL").map(|value| crate::connector::AccountServerUrl::parse(value).map_err(|why| ConfigError(format!("TIKK_API_ACCOUNT_SERVER_URL: {why}")))).transpose()?;
        let assist = crate::script_assist::config::AssistConfig::from_values(values)?;
        let guard = crate::admission::GuardSettings::from_values(values, bind)?;
        if !guard.legal_ready && config.max_accounts >= crate::admission::signup::ACCOUNTS_NEEDING_LEGAL_NOTICE {
            return Err(ConfigError(format!(
                "TIKK_API_LEGAL_READY=1로 바꾸기 전에는 TIKK_API_MAX_ACCOUNTS를 {} 이상으로 둘 수 없습니다",
                crate::admission::signup::ACCOUNTS_NEEDING_LEGAL_NOTICE
            )));
        }
        Ok(Self { bind, store, ticket_seed, config, shared_reads, operator_kiwoom, gateway_internal_url, scheduled_runs, account_server, assist, guard })
    }

    pub async fn check_stored_signup(&self, store: &crate::store::Store) -> Result<(), ConfigError> {
        if self.guard.legal_ready {
            return Ok(());
        }
        let stored = store.signup_settings().await.map_err(|error| ConfigError(format!("가입 설정을 읽지 못했습니다: {error}")))?;
        if stored.max_accounts.is_some_and(|cap| cap >= crate::admission::signup::ACCOUNTS_NEEDING_LEGAL_NOTICE) {
            return Err(ConfigError(format!(
                "TIKK_API_LEGAL_READY=1로 바꾸기 전에는 저장된 가입 상한이 {} 이상인 상태로 시작할 수 없습니다",
                crate::admission::signup::ACCOUNTS_NEEDING_LEGAL_NOTICE
            )));
        }
        Ok(())
    }
}
