use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::PathBuf;

use contract::Broker;
use contract::ingest::HubId;
use contract::secret::SecretText;
use contract::ticket::TicketPublicKey;
use feed_ingest::{KeyName, KeyRole, KeySpec};
use serde::Deserialize;

use crate::quota::DEFAULT_ACCOUNT_SYMBOLS;
use crate::server::DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT;

pub const DEFAULT_BIND: &str = "127.0.0.1:8792";
pub const MAX_KEY_CAPACITY: usize = 1000;
pub const ENV_PREFIX: &str = "TIKK_FEED_";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeError(pub String);

impl std::fmt::Display for NodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NodeError {}

pub struct NodeKey {
    pub spec: KeySpec,
    pub app_key: SecretText,
    pub app_secret: SecretText,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedSource {
    Keys,
    Tap,
}

pub struct NodeSettings {
    pub source: FeedSource,
    pub tap_dir: Option<PathBuf>,
    pub bind: SocketAddr,
    pub hub: HubId,
    pub ticket_key: TicketPublicKey,
    pub keys: Vec<NodeKey>,
    pub max_connections_per_account: usize,
    pub shared_dir: Option<PathBuf>,
    pub account_symbols: usize,
    pub collector_plan_dir: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct KeyEntry {
    name: String,
    broker: String,
    role: String,
    capacity: usize,
    app_key: String,
    app_secret: String,
}

fn fail<T>(message: impl Into<String>) -> Result<T, NodeError> {
    Err(NodeError(message.into()))
}

fn parse_keys(text: &str) -> Result<Vec<NodeKey>, NodeError> {
    let entries: Vec<KeyEntry> = serde_json::from_str(text).map_err(|_| NodeError("TIKK_FEED_KEYS는 키 목록 JSON이어야 합니다(name, broker, role, capacity, appKey, appSecret)".into()))?;
    let mut names = HashSet::new();
    let mut keys = Vec::with_capacity(entries.len());
    for entry in entries {
        let valid_name = !entry.name.is_empty() && entry.name.len() <= 40 && entry.name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        if !valid_name {
            return fail("키 이름은 40자 이하의 영문·숫자·-·_입니다");
        }
        if !names.insert(entry.name.clone()) {
            return fail(format!("키 이름 {}이 두 번 나옵니다", entry.name));
        }
        let broker = match entry.broker.as_str() {
            "kiwoom" => Broker::Kiwoom,
            "kis" => return fail(format!("키 {}: 한투 실시간 키는 아직 받지 않습니다(키움만)", entry.name)),
            _ => return fail(format!("키 {}: broker는 kiwoom입니다", entry.name)),
        };
        let role = match entry.role.as_str() {
            "live" => KeyRole::Live,
            "spare" => KeyRole::Spare,
            _ => return fail(format!("키 {}: role은 live 또는 spare입니다", entry.name)),
        };
        if entry.capacity == 0 || entry.capacity > MAX_KEY_CAPACITY {
            return fail(format!("키 {}: capacity는 1~{MAX_KEY_CAPACITY}입니다", entry.name));
        }
        if entry.app_key.trim().is_empty() || entry.app_secret.trim().is_empty() {
            return fail(format!("키 {}: appKey와 appSecret이 필요합니다", entry.name));
        }
        keys.push(NodeKey { spec: KeySpec { name: KeyName(entry.name), broker, role, capacity: entry.capacity }, app_key: SecretText::new(entry.app_key), app_secret: SecretText::new(entry.app_secret) });
    }
    if !keys.iter().any(|key| key.spec.role == KeyRole::Live) {
        return fail("live 키가 하나 이상 있어야 합니다");
    }
    Ok(keys)
}

impl NodeSettings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<NodeSettings, NodeError> {
        let get = |name: &str| values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let required = |name: &str| get(name).ok_or_else(|| NodeError(format!("{name}가 필요합니다")));
        let max_connections_per_account = match get("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT") {
            None => DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT,
            Some(text) => text.parse::<usize>().ok().filter(|limit| *limit > 0).ok_or_else(|| NodeError("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT는 1 이상 정수여야 합니다".into()))?,
        };
        let absolute_dir = |name: &str| match get(name) {
            None => Ok(None),
            Some(text) => {
                let path = PathBuf::from(text);
                if path.is_absolute() { Ok(Some(path)) } else { fail(format!("{name}는 절대 경로여야 합니다")) }
            }
        };
        let shared_dir = absolute_dir("TIKK_FEED_SHARED_DIR")?;
        let collector_plan_dir = absolute_dir("TIKK_FEED_COLLECTOR_PLAN_DIR")?;
        let source = match get("TIKK_FEED_SOURCE") {
            None | Some("keys") => FeedSource::Keys,
            Some("tap") => FeedSource::Tap,
            Some(_) => return fail("TIKK_FEED_SOURCE는 tap 또는 keys입니다"),
        };
        let tap_dir = absolute_dir("TIKK_FEED_TAP_DIR")?;
        if source == FeedSource::Tap {
            if tap_dir.is_none() {
                return fail("TIKK_FEED_SOURCE=tap에는 TIKK_FEED_TAP_DIR가 필요합니다");
            }
            if collector_plan_dir.is_none() {
                return fail("TIKK_FEED_SOURCE=tap에는 TIKK_FEED_COLLECTOR_PLAN_DIR가 필요합니다");
            }
        }
        let keys = match source {
            FeedSource::Keys => parse_keys(required("TIKK_FEED_KEYS")?)?,
            FeedSource::Tap => Vec::new(),
        };
        let account_symbols = match get("TIKK_FEED_ACCOUNT_SYMBOLS") {
            None => DEFAULT_ACCOUNT_SYMBOLS,
            Some(text) => text.parse::<usize>().ok().filter(|limit| *limit > 0).ok_or_else(|| NodeError("TIKK_FEED_ACCOUNT_SYMBOLS는 1 이상 정수여야 합니다".into()))?,
        };
        Ok(NodeSettings {
            bind: get("TIKK_FEED_BIND").unwrap_or(DEFAULT_BIND).parse().map_err(|_| NodeError("TIKK_FEED_BIND를 읽을 수 없습니다".into()))?,
            hub: HubId(required("TIKK_FEED_HUB")?.parse().map_err(|_| NodeError("TIKK_FEED_HUB는 0 이상 정수여야 합니다".into()))?),
            ticket_key: TicketPublicKey::from_base64url(required("TIKK_FEED_TICKET_PUBLIC_KEY")?).map_err(|_| NodeError("TIKK_FEED_TICKET_PUBLIC_KEY는 32바이트 base64url이어야 합니다".into()))?,
            keys,
            source,
            tap_dir,
            max_connections_per_account,
            shared_dir,
            account_symbols,
            collector_plan_dir,
        })
    }
}

pub use service_env::parse_env_file;
