use std::collections::HashMap;
use std::net::SocketAddr;
use std::num::NonZeroUsize;
use std::time::Duration;

use api::settings::Settings as AccountSettings;
use feed_hub::node::{HealthRoute, NodeSettings};

pub const ENV_FILE_VARIABLE: &str = "TIKK_SERVER_ENV_FILE";
pub const SERVER_PREFIX: &str = "TIKK_SERVER_";
pub const EDGE_PREFIX: &str = "TIKK_SERVER_EDGE_";
pub const DEFAULT_EDGE_BIND: &str = "127.0.0.1:8780";
pub const DEFAULT_FEED_THREADS: NonZeroUsize = NonZeroUsize::new(2).unwrap();
pub const DEFAULT_BLOCKING_THREADS: NonZeroUsize = NonZeroUsize::new(64).unwrap();
pub const DEFAULT_STOP_GRACE: Duration = Duration::from_secs(10);
pub const DEFAULT_STATUS_INTERVAL: Duration = Duration::from_secs(10);
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(60);

const OWN_SETTINGS: [&str; 9] = [
    "TIKK_SERVER_ENV_FILE",
    "TIKK_SERVER_LOG",
    "TIKK_SERVER_FEED",
    "TIKK_SERVER_EDGE",
    "TIKK_SERVER_FEED_THREADS",
    "TIKK_SERVER_BLOCKING_THREADS",
    "TIKK_SERVER_STOP_GRACE_SECS",
    "TIKK_SERVER_STATUS_INTERVAL_SECS",
    "TIKK_SERVER_READY_TIMEOUT_SECS",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    On,
    Off,
}

impl Switch {
    pub fn is_on(self) -> bool {
        self == Switch::On
    }
}

#[derive(Debug, Clone)]
pub struct ServerSettings {
    pub feed: Switch,
    pub edge: Switch,
    pub edge_bind: SocketAddr,
    pub edge_values: HashMap<String, String>,
    pub feed_threads: NonZeroUsize,
    pub blocking_threads: NonZeroUsize,
    pub stop_grace: Duration,
    pub status_interval: Duration,
    pub ready_timeout: Duration,
}

fn switch(values: &HashMap<String, String>, name: &str, default: Switch) -> Result<Switch, String> {
    match values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty()) {
        None => Ok(default),
        Some("on") => Ok(Switch::On),
        Some("off") => Ok(Switch::Off),
        Some(_) => Err(format!("{name}은 on이나 off여야 합니다")),
    }
}

fn seconds(values: &HashMap<String, String>, name: &str, default: Duration) -> Result<Duration, String> {
    match values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty()) {
        None => Ok(default),
        Some(text) => text.parse().map(Duration::from_secs).map_err(|_| format!("{name}는 0 이상 정수여야 합니다")),
    }
}

fn positive(values: &HashMap<String, String>, name: &str, default: NonZeroUsize) -> Result<NonZeroUsize, String> {
    match values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty()) {
        None => Ok(default),
        Some(text) => text.parse().map_err(|_| format!("{name}는 1 이상 정수여야 합니다")),
    }
}

impl ServerSettings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<ServerSettings, String> {
        if let Some(name) = values.keys().filter(|name| name.starts_with(SERVER_PREFIX)).find(|name| !OWN_SETTINGS.contains(&name.as_str()) && !name.starts_with(EDGE_PREFIX)) {
            return Err(format!("모르는 설정입니다: {name}"));
        }
        let edge_bind = values.get("TIKK_SERVER_EDGE_BIND").map(|value| value.trim()).filter(|value| !value.is_empty()).unwrap_or(DEFAULT_EDGE_BIND);
        Ok(ServerSettings {
            feed: switch(values, "TIKK_SERVER_FEED", Switch::On)?,
            edge: switch(values, "TIKK_SERVER_EDGE", Switch::Off)?,
            edge_bind: edge_bind.parse().map_err(|_| "TIKK_SERVER_EDGE_BIND를 읽을 수 없습니다".to_owned())?,
            edge_values: values.iter().filter(|(name, _)| name.starts_with(EDGE_PREFIX)).map(|(name, value)| (name.clone(), value.clone())).collect(),
            feed_threads: positive(values, "TIKK_SERVER_FEED_THREADS", DEFAULT_FEED_THREADS)?,
            blocking_threads: positive(values, "TIKK_SERVER_BLOCKING_THREADS", DEFAULT_BLOCKING_THREADS)?,
            stop_grace: seconds(values, "TIKK_SERVER_STOP_GRACE_SECS", DEFAULT_STOP_GRACE)?,
            status_interval: seconds(values, "TIKK_SERVER_STATUS_INTERVAL_SECS", DEFAULT_STATUS_INTERVAL)?,
            ready_timeout: seconds(values, "TIKK_SERVER_READY_TIMEOUT_SECS", DEFAULT_READY_TIMEOUT)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Binds {
    pub account: SocketAddr,
    pub feed: Option<SocketAddr>,
    pub feed_health: Option<SocketAddr>,
    pub edge: Option<SocketAddr>,
}

pub struct Assembly {
    pub server: ServerSettings,
    account_values: HashMap<String, String>,
    feed_values: HashMap<String, String>,
}

impl Assembly {
    pub fn from_env() -> Result<Assembly, String> {
        let load = |prefix: &str| service_env::load_values(ENV_FILE_VARIABLE, prefix);
        Assembly::from_values(&load(SERVER_PREFIX)?, load("TIKK_API_")?, load(feed_hub::node::ENV_PREFIX)?)
    }

    pub fn from_values(server: &HashMap<String, String>, account_values: HashMap<String, String>, feed_values: HashMap<String, String>) -> Result<Assembly, String> {
        let assembly = Assembly { server: ServerSettings::from_values(server)?, account_values, feed_values };
        assembly.account_settings()?;
        if assembly.server.feed.is_on() {
            assembly.feed_settings()?;
        }
        assembly.binds().check_distinct()?;
        Ok(assembly)
    }

    pub fn account_settings(&self) -> Result<AccountSettings, String> {
        AccountSettings::from_values(&self.account_values).map_err(|error| error.to_string())
    }

    pub fn feed_settings(&self) -> Result<NodeSettings, String> {
        NodeSettings::from_values(&self.feed_values).map_err(|error| error.to_string())
    }

    pub fn binds(&self) -> Binds {
        let account = self.account_settings().map(|settings| settings.bind).unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], 0)));
        let feed = self.server.feed.is_on().then(|| self.feed_settings().ok()).flatten();
        Binds {
            account,
            feed: feed.as_ref().map(|settings| settings.bind),
            feed_health: feed.and_then(|settings| match settings.health {
                HealthRoute::Separate(bind) => Some(bind),
                HealthRoute::SharedWithFeed | HealthRoute::Off => None,
            }),
            edge: self.server.edge.is_on().then_some(self.server.edge_bind),
        }
    }
}

impl Binds {
    pub fn check_distinct(&self) -> Result<(), String> {
        let named = [("api", Some(self.account)), ("feed", self.feed), ("feed 상태", self.feed_health), ("edge", self.edge)];
        for (index, (first_name, first)) in named.iter().enumerate() {
            let Some(first) = first.filter(|first| first.port() != 0) else { continue };
            if let Some((second_name, _)) = named[index + 1..].iter().find(|(_, second)| second.is_some_and(|second| second.port() == first.port() && (second.ip() == first.ip() || second.ip().is_unspecified() || first.ip().is_unspecified()))) {
                return Err(format!("{first_name}와 {second_name}가 같은 주소({first})에 묶으려 합니다"));
            }
        }
        Ok(())
    }
}
