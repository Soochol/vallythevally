use crate::config::*;
use crate::secrets::Secret;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;

pub struct Settings {
    pub bind: SocketAddr,
    pub database_path: PathBuf,
    pub config: AccountConfig,
    pub pending_login_limit: u32,
    pub max_accounts: u32,
    pub blocked: BlockedIdentities,
}

pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| {
            let value = value.trim();
            let unquoted = value
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|rest| rest.strip_suffix('\'')))
                .unwrap_or(value);
            (key.trim().to_owned(), unquoted.to_owned())
        })
        .collect()
}

impl Settings {
    pub fn account_options(&self) -> AccountOptions {
        AccountOptions { pending_login_limit: self.pending_login_limit, max_accounts: self.max_accounts, blocked: self.blocked.clone() }
    }

    pub fn from_values(values: &HashMap<String, String>) -> Result<Self, ConfigError> {
        let get = |name: &str| values.get(name).filter(|value| !value.is_empty());
        let required = |name: &str| {
            get(name).cloned().ok_or_else(|| ConfigError(format!("{name}가 필요합니다")))
        };
        let endpoint = |name: &str, default: &str| IdpUrl::parse(get(name).map_or(default, String::as_str));
        let public_url = PublicUrl::parse(&required("VALLY_ACCOUNT_PUBLIC_URL")?)?;
        let bind = get("VALLY_ACCOUNT_BIND")
            .map_or("127.0.0.1:8090", String::as_str)
            .parse()
            .map_err(|_| ConfigError("VALLY_ACCOUNT_BIND를 읽을 수 없습니다".into()))?;
        let database_path = get("VALLY_ACCOUNT_DB_PATH").map_or("data/account.db", String::as_str).into();
        let optional_pair = |id_name: &str, secret_name: &str| match (get(id_name), get(secret_name)) {
            (Some(id), Some(secret)) => Ok(Some((id.clone(), Secret::new(secret.clone())))),
            (None, None) => Ok(None),
            (Some(_), None) => Err(ConfigError(format!("{secret_name}가 필요합니다"))),
            (None, Some(_)) => Err(ConfigError(format!("{id_name}가 필요합니다"))),
        };
        let google = match optional_pair("VALLY_ACCOUNT_GOOGLE_CLIENT_ID", "VALLY_ACCOUNT_GOOGLE_CLIENT_SECRET")? {
            Some((client_id, client_secret)) => Some(GoogleConfig {
                client_id,
                client_secret,
                authorize_url: endpoint("VALLY_ACCOUNT_GOOGLE_AUTHORIZE_URL", GOOGLE_AUTHORIZE_URL)?,
                token_url: endpoint("VALLY_ACCOUNT_GOOGLE_TOKEN_URL", GOOGLE_TOKEN_URL)?,
            }),
            None => None,
        };
        let naver = match optional_pair("VALLY_ACCOUNT_NAVER_CLIENT_ID", "VALLY_ACCOUNT_NAVER_CLIENT_SECRET")? {
            Some((client_id, client_secret)) => Some(NaverConfig {
                client_id,
                client_secret,
                authorize_url: endpoint("VALLY_ACCOUNT_NAVER_AUTHORIZE_URL", NAVER_AUTHORIZE_URL)?,
                token_url: endpoint("VALLY_ACCOUNT_NAVER_TOKEN_URL", NAVER_TOKEN_URL)?,
                profile_url: endpoint("VALLY_ACCOUNT_NAVER_PROFILE_URL", NAVER_PROFILE_URL)?,
            }),
            None => None,
        };
        if google.is_none() && naver.is_none() {
            return Err(ConfigError(
                "로그인 공급자를 하나 이상 설정해야 합니다(VALLY_ACCOUNT_GOOGLE_CLIENT_ID 또는 VALLY_ACCOUNT_NAVER_CLIENT_ID가 필요합니다)".into(),
            ));
        }
        let pending_login_limit = get("VALLY_ACCOUNT_PENDING_LOGIN_LIMIT").map_or(Ok(DEFAULT_PENDING_LOGIN_LIMIT), |value| {
            value.parse().map_err(|_| ConfigError("VALLY_ACCOUNT_PENDING_LOGIN_LIMIT를 읽을 수 없습니다".into()))
        })?;
        let max_accounts = get("VALLY_ACCOUNT_MAX_ACCOUNTS").map_or(Ok(DEFAULT_MAX_ACCOUNTS), |value| {
            value.parse().map_err(|_| ConfigError("VALLY_ACCOUNT_MAX_ACCOUNTS를 읽을 수 없습니다".into()))
        })?;
        let blocked = get("VALLY_ACCOUNT_BLOCKED_IDENTITIES").map_or(Ok(BlockedIdentities::default()), |value| BlockedIdentities::parse_list(value))?;
        Ok(Self { bind, database_path, config: AccountConfig { public_url, google, naver }, pending_login_limit, max_accounts, blocked })
    }
}
