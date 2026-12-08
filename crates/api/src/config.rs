use crate::secrets::Secret;
use contract::ticket::{AccountId, CellId};
use std::collections::HashSet;
use std::fmt;
use url::{Host, Url};

#[derive(Debug)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

fn is_loopback_ip(url: &Url) -> bool {
    matches!(url.host(), Some(Host::Ipv4(address)) if address.is_loopback())
}

fn has_userinfo(url: &Url) -> bool {
    !url.username().is_empty() || url.password().is_some()
}

#[derive(Clone, Debug)]
pub struct PublicUrl(Url);

impl PublicUrl {
    pub fn parse(value: &str) -> Result<Self, ConfigError> {
        let url = Url::parse(value).map_err(|_| ConfigError("공개 주소를 읽을 수 없습니다".into()))?;
        let allowed = url.scheme() == "https" || (url.scheme() == "http" && is_loopback_ip(&url));
        if !allowed || url.host().is_none() {
            return Err(ConfigError("공개 주소는 https이거나 루프백 IP의 http여야 합니다".into()));
        }
        if url.path() != "/" || url.query().is_some() || url.fragment().is_some() || has_userinfo(&url) {
            return Err(ConfigError("공개 주소는 경로와 질의 없이 출처만 적습니다".into()));
        }
        Ok(Self(url))
    }

    pub fn is_secure(&self) -> bool {
        self.0.scheme() == "https"
    }

    pub fn origin(&self) -> &str {
        self.0.as_str().trim_end_matches('/')
    }

    pub fn callback_url(&self, provider: &str) -> String {
        format!("{}/v1/auth/{provider}/callback", self.origin())
    }
}

#[derive(Clone, Debug)]
pub struct IdpUrl(Url);

impl IdpUrl {
    pub fn parse(value: &str) -> Result<Self, ConfigError> {
        let url = Url::parse(value).map_err(|_| ConfigError("IdP 주소를 읽을 수 없습니다".into()))?;
        if has_userinfo(&url) {
            return Err(ConfigError("IdP 주소에 사용자 정보를 넣지 않습니다".into()));
        }
        if !(url.scheme() == "https" || (url.scheme() == "http" && is_loopback_ip(&url))) {
            return Err(ConfigError(format!("IdP 주소는 https이거나 루프백 IP의 http여야 합니다: {url}")));
        }
        Ok(Self(url))
    }

    pub fn url(&self) -> &Url {
        &self.0
    }
}

#[derive(Clone, Debug)]
pub struct GoogleConfig {
    pub client_id: String,
    pub client_secret: Secret,
    pub authorize_url: IdpUrl,
    pub token_url: IdpUrl,
}

#[derive(Clone, Debug)]
pub struct NaverConfig {
    pub client_id: String,
    pub client_secret: Secret,
    pub authorize_url: IdpUrl,
    pub token_url: IdpUrl,
    pub profile_url: IdpUrl,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CellPlan {
    cells: u16,
    capacity: u32,
}

impl CellPlan {
    pub fn new(cells: u16, capacity: u32) -> Result<Self, ConfigError> {
        if cells == 0 || capacity == 0 {
            return Err(ConfigError("게이트웨이 셀 수와 셀 크기는 1 이상이어야 합니다".into()));
        }
        Ok(Self { cells, capacity })
    }

    pub const fn cells(self) -> u16 {
        self.cells
    }

    pub const fn capacity(self) -> u32 {
        self.capacity
    }

    pub fn ids(self) -> impl Iterator<Item = CellId> {
        (0..self.cells).map(CellId)
    }
}

pub const DEFAULT_CELL_CAPACITY: u32 = 250;
pub const DEFAULT_PENDING_LOGIN_LIMIT: u32 = 10_000;
pub const DEFAULT_MAX_ACCOUNTS: u32 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum GatewayTickets {
    #[default]
    On,
    Off,
}

#[derive(Clone, Debug)]
pub struct ApiConfig {
    pub public_url: PublicUrl,
    pub google: Option<GoogleConfig>,
    pub naver: Option<NaverConfig>,
    pub cells: CellPlan,
    pub max_accounts: u32,
    pub pending_login_limit: u32,
    pub vault_origin: Option<String>,
    pub internal_token: Option<Secret>,
    pub catalog_editors: HashSet<AccountId>,
    pub operator: OperatorConfig,
    pub catalog_token: Option<Secret>,
    pub accumulate: crate::settings::ScheduledRuns,
    pub gateway_tickets: GatewayTickets,
}

#[derive(Clone, Debug, Default)]
pub struct OperatorConfig {
    pub accounts: HashSet<AccountId>,
    pub feed_health_url: Option<Url>,
    pub collector_socket: Option<std::path::PathBuf>,
    pub catalog_workspace: Option<AccountId>,
}

pub fn parse_feed_health_url(value: &str) -> Result<Url, ConfigError> {
    let refused = || ConfigError("TIKK_API_FEED_INTERNAL_URL은 경로 없는 루프백 http 주소여야 합니다(예: http://127.0.0.1:8792)".into());
    let url = Url::parse(value).map_err(|_| refused())?;
    let bare = url.path() == "/" && url.query().is_none() && url.fragment().is_none() && url.username().is_empty() && url.password().is_none();
    if url.scheme() != "http" || !is_loopback_ip(&url) || !bare {
        return Err(refused());
    }
    url.join("internal/v1/health").map_err(|_| refused())
}

pub const INTERNAL_TOKEN_MIN_CHARS: usize = 32;

pub fn parse_internal_token(value: &str) -> Result<Secret, ConfigError> {
    if value.len() < INTERNAL_TOKEN_MIN_CHARS || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(ConfigError(format!("내부 토큰은 공백 없는 {INTERNAL_TOKEN_MIN_CHARS}자 이상이어야 합니다")));
    }
    Ok(Secret::new(value))
}

pub fn parse_account_list(name: &str, value: &str) -> Result<HashSet<AccountId>, ConfigError> {
    if value.trim().is_empty() {
        return Ok(HashSet::new());
    }
    let mut accounts = HashSet::new();
    for entry in value.split(',') {
        let trimmed = entry.trim();
        let account = AccountId::from_base64url(trimmed).map_err(|_| ConfigError(format!("{name}의 계정 ID 형식이 맞지 않습니다: {trimmed}")))?;
        accounts.insert(account);
    }
    Ok(accounts)
}

pub fn parse_vault_origin(value: &str) -> Result<String, ConfigError> {
    service_env::parse_origin(value).ok_or_else(|| ConfigError("금고 출처는 경로 없는 https 출처여야 합니다(예: https://vault.tikk.trading)".into()))
}

pub const GOOGLE_AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const NAVER_AUTHORIZE_URL: &str = "https://nid.naver.com/oauth2.0/authorize";
pub const NAVER_TOKEN_URL: &str = "https://nid.naver.com/oauth2.0/token";
pub const NAVER_PROFILE_URL: &str = "https://openapi.naver.com/v1/nid/me";
