use std::collections::HashMap;
use std::path::PathBuf;

use axum::http::HeaderName;

pub const APP_HOST: &str = "TIKK_SERVER_EDGE_APP_HOST";
pub const APP_ALIASES: &str = "TIKK_SERVER_EDGE_APP_ALIASES";
pub const VAULT_HOST: &str = "TIKK_SERVER_EDGE_VAULT_HOST";
pub const FEED_HOST: &str = "TIKK_SERVER_EDGE_FEED_HOST";
pub const WEB_DIR: &str = "TIKK_SERVER_EDGE_WEB_DIR";
pub const VAULT_CONFIG_DIR: &str = "TIKK_SERVER_EDGE_VAULT_CONFIG_DIR";
pub const CLIENT_IP_HEADER: &str = "TIKK_SERVER_EDGE_CLIENT_IP_HEADER";
const BIND: &str = "TIKK_SERVER_EDGE_BIND";
const OWN_NAMES: [&str; 8] = [BIND, APP_HOST, APP_ALIASES, VAULT_HOST, FEED_HOST, WEB_DIR, VAULT_CONFIG_DIR, CLIENT_IP_HEADER];
const DEFAULT_APP_ALIASES: &str = "127.0.0.1";
const DEFAULT_CLIENT_IP_HEADER: &str = "x-tikk-client-ip";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Site {
    App,
    Vault,
}

#[derive(Debug, Clone)]
pub struct EdgeSettings {
    pub app_host: String,
    pub app_aliases: Vec<String>,
    pub vault_host: String,
    pub feed_host: String,
    pub web_dir: PathBuf,
    pub vault_config_dir: PathBuf,
    pub client_ip_header: HeaderName,
}

fn text<'a>(values: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty())
}

fn required<'a>(values: &'a HashMap<String, String>, name: &str) -> Result<&'a str, String> {
    text(values, name).ok_or_else(|| format!("{name}가 필요합니다"))
}

fn host_name(name: &str, value: &str) -> Result<String, String> {
    let plain = !value.is_empty() && !value.starts_with(['.', '-']) && value.chars().all(|letter| letter.is_ascii_alphanumeric() || letter == '.' || letter == '-');
    match plain {
        true => Ok(value.to_ascii_lowercase()),
        false => Err(format!("{name}는 포트 없는 호스트 이름이어야 합니다: {value}")),
    }
}

fn directory(values: &HashMap<String, String>, name: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(required(values, name)?);
    match path.is_absolute() {
        true => Ok(path),
        false => Err(format!("{name}는 절대 경로여야 합니다")),
    }
}

pub fn normalized_host(raw: &str) -> Option<String> {
    let without_port = match raw.rsplit_once(':') {
        Some((_, port)) if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) => return None,
        Some((host, _)) => host,
        None => raw,
    };
    let host = without_port.trim_end_matches('.');
    (!host.is_empty() && !host.contains(['[', ']'])).then(|| host.to_ascii_lowercase())
}

impl EdgeSettings {
    pub fn from_values(values: &HashMap<String, String>) -> Result<EdgeSettings, String> {
        if let Some(name) = values.keys().find(|name| !OWN_NAMES.contains(&name.as_str())) {
            return Err(format!("모르는 edge 설정입니다: {name}"));
        }
        let app_aliases = text(values, APP_ALIASES)
            .unwrap_or(DEFAULT_APP_ALIASES)
            .split(',')
            .map(|alias| host_name(APP_ALIASES, alias.trim()))
            .collect::<Result<Vec<_>, _>>()?;
        let client_ip_header = text(values, CLIENT_IP_HEADER).unwrap_or(DEFAULT_CLIENT_IP_HEADER).parse::<HeaderName>().map_err(|_| format!("{CLIENT_IP_HEADER}는 HTTP 헤더 이름이어야 합니다"))?;
        let settings = EdgeSettings {
            app_host: host_name(APP_HOST, required(values, APP_HOST)?)?,
            app_aliases,
            vault_host: host_name(VAULT_HOST, required(values, VAULT_HOST)?)?,
            feed_host: host_name(FEED_HOST, required(values, FEED_HOST)?)?,
            web_dir: directory(values, WEB_DIR)?,
            vault_config_dir: directory(values, VAULT_CONFIG_DIR)?,
            client_ip_header,
        };
        settings.check_distinct_hosts()?;
        Ok(settings)
    }

    fn check_distinct_hosts(&self) -> Result<(), String> {
        let named = [(APP_HOST, &self.app_host), (VAULT_HOST, &self.vault_host), (FEED_HOST, &self.feed_host)];
        for (index, (first_name, first)) in named.iter().enumerate() {
            if let Some((second_name, _)) = named[index + 1..].iter().find(|(_, second)| second == first) {
                return Err(format!("{first_name}와 {second_name}가 같은 호스트({first})입니다"));
            }
        }
        match self.app_aliases.iter().find(|alias| **alias == self.vault_host || **alias == self.feed_host) {
            Some(alias) => Err(format!("{APP_ALIASES}에 앱이 아닌 호스트가 있습니다: {alias}")),
            None => Ok(()),
        }
    }

    pub fn site(&self, host: &str) -> Option<Site> {
        let host = normalized_host(host)?;
        if host == self.app_host || self.app_aliases.contains(&host) {
            Some(Site::App)
        } else if host == self.vault_host {
            Some(Site::Vault)
        } else {
            None
        }
    }

    pub fn app_origin(&self) -> String {
        format!("https://{}", self.app_host)
    }

    pub fn vault_origin(&self) -> String {
        format!("https://{}", self.vault_host)
    }

    pub fn feed_origin(&self) -> String {
        format!("wss://{}", self.feed_host)
    }
}
