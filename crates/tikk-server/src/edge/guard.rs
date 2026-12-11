use super::headers::VaultVariant;
use super::settings::Site;

const DESKTOP_PREFIX: &str = "/app";
const DESKTOP_AGENT: &str = "TikkDesktop/";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    NotFound,
    Account,
    AppPage,
    VaultConfig,
    VaultAsset(VaultVariant),
    VaultDocument(VaultVariant),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision<'a> {
    pub target: Target,
    pub path: &'a str,
    pub desktop_scope: bool,
}

fn under(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix).is_some_and(|rest| rest.starts_with('/'))
}

fn is_or_under(path: &str, prefix: &str) -> bool {
    path == prefix || under(path, prefix)
}

fn plain(path: &str) -> bool {
    let lowered = path.to_ascii_lowercase();
    path.starts_with('/') && !path.contains(['\\', '\0']) && !["%2e", "%2f", "%5c", "%00"].iter().any(|escape| lowered.contains(escape)) && !path.split('/').any(|segment| segment == "." || segment == "..")
}

fn desktop_agent(user_agent: Option<&str>) -> bool {
    user_agent.is_some_and(|agent| {
        agent.split_ascii_whitespace().any(|token| {
            token.strip_prefix(DESKTOP_AGENT).is_some_and(|version| !version.is_empty() && version.chars().all(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '.' | '_' | '-')))
        })
    })
}

fn app_target(path: &str) -> Target {
    if is_or_under(path, "/internal") || matches!(path, "/vault.html" | "/vault-csp.caddy" | "/vault-app-direct") {
        Target::NotFound
    } else if is_or_under(path, "/v1") || is_or_under(path, "/api") {
        Target::Account
    } else {
        Target::AppPage
    }
}

fn vault_target(path: &str, variant: VaultVariant) -> Target {
    match path {
        "/vault-config.json" => Target::VaultConfig,
        "/vault.html" => Target::VaultDocument(variant),
        _ if under(path, "/assets") => Target::VaultAsset(variant),
        _ => Target::NotFound,
    }
}

pub fn decide<'a>(site: Site, path: &'a str, user_agent: Option<&str>) -> Decision<'a> {
    let refused = |desktop_scope| Decision { target: Target::NotFound, path, desktop_scope };
    if !plain(path) {
        return refused(false);
    }
    match site {
        Site::App => Decision { target: app_target(path), path, desktop_scope: false },
        Site::Vault => match path.strip_prefix(DESKTOP_PREFIX).filter(|rest| rest.starts_with('/')) {
            Some(rest) if desktop_agent(user_agent) => Decision { target: vault_target(rest, VaultVariant::App), path: rest, desktop_scope: true },
            Some(_) => refused(true),
            None => Decision { target: vault_target(path, VaultVariant::Web), path, desktop_scope: false },
        },
    }
}
