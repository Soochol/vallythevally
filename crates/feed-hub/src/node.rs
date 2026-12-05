use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use contract::Broker;
use contract::ingest::HubId;
use contract::secret::SecretText;
use contract::ticket::TicketPublicKey;
use feed_ingest::{KeyName, KeyRole, KeySpec};
use serde::Deserialize;

use crate::server::DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT;

pub const DEFAULT_BIND: &str = "127.0.0.1:8792";
pub const MAX_KEY_CAPACITY: usize = 1000;
pub const ENV_PREFIX: &str = "TIKK_FEED_";
const KIS_TOKEN_NAME_DIGEST_CHARS: usize = 16;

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

impl NodeKey {
    pub fn kis_token_path(&self, dir: &Path) -> PathBuf {
        let id = server::kis::token_file::credential_id(self.app_key.expose());
        let digest = id.strip_prefix("sha256:").unwrap_or(&id);
        dir.join(format!("kis-token.{}.json", &digest[..digest.len().min(KIS_TOKEN_NAME_DIGEST_CHARS)]))
    }
}

pub struct NodeSettings {
    pub bind: SocketAddr,
    pub hub: HubId,
    pub ticket_key: TicketPublicKey,
    pub keys: Vec<NodeKey>,
    pub max_connections_per_account: usize,
    pub shared_dir: Option<PathBuf>,
    pub kis_token_dir: Option<PathBuf>,
    pub secondary_notice: bool,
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
            "kis" => Broker::Kis,
            _ => return fail(format!("키 {}: broker는 kiwoom 또는 kis입니다", entry.name)),
        };
        let role = match (broker, entry.role.as_str()) {
            (Broker::Kiwoom, "live") => KeyRole::Live,
            (Broker::Kiwoom, "spare") => KeyRole::Spare,
            (Broker::Kiwoom, _) => return fail(format!("키 {}: 키움 키의 role은 live 또는 spare입니다", entry.name)),
            (Broker::Kis, "standby") => KeyRole::Standby,
            (Broker::Kis, _) => return fail(format!("키 {}: 한투 키의 role은 standby입니다", entry.name)),
        };
        if entry.capacity == 0 || entry.capacity > MAX_KEY_CAPACITY {
            return fail(format!("키 {}: capacity는 1~{MAX_KEY_CAPACITY}입니다", entry.name));
        }
        if entry.app_key.trim().is_empty() || entry.app_secret.trim().is_empty() {
            return fail(format!("키 {}: appKey와 appSecret이 필요합니다", entry.name));
        }
        if let Some(first) = keys.iter().find(|key: &&NodeKey| key.app_key.expose() == entry.app_key) {
            return fail(format!("키 {}와 키 {}가 같은 앱키입니다. 앱키마다 실시간 세션은 하나입니다", first.spec.name.0, entry.name));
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
        let shared_dir = match get("TIKK_FEED_SHARED_DIR") {
            None => None,
            Some(text) => {
                let path = PathBuf::from(text);
                if !path.is_absolute() {
                    return fail("TIKK_FEED_SHARED_DIR는 절대 경로여야 합니다");
                }
                Some(path)
            }
        };
        let keys = parse_keys(required("TIKK_FEED_KEYS")?)?;
        let kis_token_dir = match get("TIKK_FEED_KIS_TOKEN_DIR") {
            None if keys.iter().any(|key| key.spec.broker == Broker::Kis) => return fail("한투 키를 쓰려면 TIKK_FEED_KIS_TOKEN_DIR가 필요합니다"),
            None => None,
            Some(text) => {
                let path = PathBuf::from(text);
                if !path.is_absolute() {
                    return fail("TIKK_FEED_KIS_TOKEN_DIR는 절대 경로여야 합니다");
                }
                Some(path)
            }
        };
        let secondary_notice = match get("TIKK_FEED_SECONDARY_NOTICE") {
            None | Some("0") => false,
            Some("1") => true,
            Some(_) => return fail("TIKK_FEED_SECONDARY_NOTICE는 0 또는 1이어야 합니다"),
        };
        Ok(NodeSettings {
            bind: get("TIKK_FEED_BIND").unwrap_or(DEFAULT_BIND).parse().map_err(|_| NodeError("TIKK_FEED_BIND를 읽을 수 없습니다".into()))?,
            hub: HubId(required("TIKK_FEED_HUB")?.parse().map_err(|_| NodeError("TIKK_FEED_HUB는 0 이상 정수여야 합니다".into()))?),
            ticket_key: TicketPublicKey::from_base64url(required("TIKK_FEED_TICKET_PUBLIC_KEY")?).map_err(|_| NodeError("TIKK_FEED_TICKET_PUBLIC_KEY는 32바이트 base64url이어야 합니다".into()))?,
            keys,
            max_connections_per_account,
            shared_dir,
            kis_token_dir,
            secondary_notice,
        })
    }
}

pub use service_env::parse_env_file;
