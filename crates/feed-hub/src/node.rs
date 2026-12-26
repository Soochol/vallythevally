use std::collections::HashMap;
use std::net::SocketAddr;
use std::num::NonZeroUsize;
use std::path::PathBuf;

use contract::ingest::HubId;
use contract::ticket::TicketPublicKey;

use crate::quota::{DEFAULT_ACCOUNT_SYMBOLS, DEFAULT_VISITOR_SYMBOLS};
use crate::server::{DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT, DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS};

pub const DEFAULT_BIND: &str = "127.0.0.1:8792";
pub const ENV_PREFIX: &str = "TIKK_FEED_";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeError(pub String);

impl std::fmt::Display for NodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NodeError {}

pub struct NodeSettings {
    pub tap_dir: PathBuf,
    pub bind: SocketAddr,
    pub hub: HubId,
    pub ticket_key: TicketPublicKey,
    pub max_connections: NonZeroUsize,
    pub max_connections_per_account: NonZeroUsize,
    pub max_visitor_connections_per_address: NonZeroUsize,
    pub max_visitor_connections: Option<NonZeroUsize>,
    pub shared_dir: Option<PathBuf>,
    pub account_symbols: usize,
    pub visitor_symbols: usize,
    pub collector_plan_dir: PathBuf,
}

fn fail<T>(message: impl Into<String>) -> Result<T, NodeError> {
    Err(NodeError(message.into()))
}

fn positive(value: Option<&str>, name: &str, default: NonZeroUsize) -> Result<NonZeroUsize, NodeError> {
    match value {
        None => Ok(default),
        Some(text) => text.parse::<NonZeroUsize>().map_err(|_| NodeError(format!("{name}는 1 이상 정수여야 합니다"))),
    }
}

pub const REMOVED_SETTINGS: [&str; 2] = ["TIKK_FEED_KEYS", "TIKK_FEED_SOURCE"];

impl NodeSettings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<NodeSettings, NodeError> {
        if let Some(name) = REMOVED_SETTINGS.iter().find(|name| values.contains_key(**name)) {
            return fail(format!("relay-3에서 없앤 설정입니다: {name}. 배포 절차서(docs/multiuser-deploy.md)대로 지우세요"));
        }
        let get = |name: &str| values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let required = |name: &str| get(name).ok_or_else(|| NodeError(format!("{name}가 필요합니다")));
        let max_connections = positive(get("TIKK_FEED_MAX_CONNECTIONS"), "TIKK_FEED_MAX_CONNECTIONS", DEFAULT_MAX_CONNECTIONS)?;
        let max_connections_per_account = positive(get("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT"), "TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT", DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT)?;
        let max_visitor_connections_per_address = positive(get("TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS"), "TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS", DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS)?;
        let max_visitor_connections = get("TIKK_FEED_MAX_VISITOR_CONNECTIONS")
            .map(|text| positive(Some(text), "TIKK_FEED_MAX_VISITOR_CONNECTIONS", max_connections))
            .transpose()?;
        if max_visitor_connections.is_some_and(|visitors| visitors >= max_connections) {
            return fail("TIKK_FEED_MAX_VISITOR_CONNECTIONS는 TIKK_FEED_MAX_CONNECTIONS보다 작아야 합니다");
        }
        let absolute_dir = |name: &str| match get(name) {
            None => Ok(None),
            Some(text) => {
                let path = PathBuf::from(text);
                if path.is_absolute() { Ok(Some(path)) } else { fail(format!("{name}는 절대 경로여야 합니다")) }
            }
        };
        let required_dir = |name: &str| absolute_dir(name)?.ok_or_else(|| NodeError(format!("{name}가 필요합니다")));
        let shared_dir = absolute_dir("TIKK_FEED_SHARED_DIR")?;
        let collector_plan_dir = required_dir("TIKK_FEED_COLLECTOR_PLAN_DIR")?;
        let tap_dir = required_dir("TIKK_FEED_TAP_DIR")?;
        let account_symbols = positive(get("TIKK_FEED_ACCOUNT_SYMBOLS"), "TIKK_FEED_ACCOUNT_SYMBOLS", NonZeroUsize::new(DEFAULT_ACCOUNT_SYMBOLS).expect("기본 종목 수는 0이 아니다"))?.get();
        let visitor_symbols = positive(get("TIKK_FEED_VISITOR_SYMBOLS"), "TIKK_FEED_VISITOR_SYMBOLS", NonZeroUsize::new(DEFAULT_VISITOR_SYMBOLS).expect("기본 종목 수는 0이 아니다"))?.get();
        Ok(NodeSettings {
            bind: get("TIKK_FEED_BIND").unwrap_or(DEFAULT_BIND).parse().map_err(|_| NodeError("TIKK_FEED_BIND를 읽을 수 없습니다".into()))?,
            hub: HubId(required("TIKK_FEED_HUB")?.parse().map_err(|_| NodeError("TIKK_FEED_HUB는 0 이상 정수여야 합니다".into()))?),
            ticket_key: TicketPublicKey::from_base64url(required("TIKK_FEED_TICKET_PUBLIC_KEY")?).map_err(|_| NodeError("TIKK_FEED_TICKET_PUBLIC_KEY는 32바이트 base64url이어야 합니다".into()))?,
            tap_dir,
            max_connections,
            max_connections_per_account,
            max_visitor_connections_per_address,
            max_visitor_connections,
            shared_dir,
            account_symbols,
            visitor_symbols,
            collector_plan_dir,
        })
    }
}

pub use service_env::parse_env_file;
