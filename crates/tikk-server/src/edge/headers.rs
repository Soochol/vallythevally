const PUBLIC_POLICY: &str = include_str!("../../../server/src/public/csp.txt");

pub const BROKER_CONNECT_SOURCES: &str = "https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org";
pub const APP_LOOPBACK_CONNECT_SOURCES: &str = "http://127.0.0.1:* ws://127.0.0.1:*";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultVariant {
    Web,
    App,
}

fn connect_sources(variant: VaultVariant) -> String {
    match variant {
        VaultVariant::Web => BROKER_CONNECT_SOURCES.to_owned(),
        VaultVariant::App => format!("{BROKER_CONNECT_SOURCES} {APP_LOOPBACK_CONNECT_SOURCES}"),
    }
}

pub fn vault_document_policy(app_origin: &str, variant: VaultVariant) -> String {
    let connect = format!("'self' {app_origin} {}", connect_sources(variant));
    format!("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src {connect}; frame-ancestors {app_origin}; base-uri 'none'; form-action 'none'")
}

pub fn vault_worker_policy(app_origin: &str, variant: VaultVariant) -> String {
    format!("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src {app_origin} {}", connect_sources(variant))
}

pub fn app_policy(feed_origin: &str, vault_origin: &str) -> String {
    let directives = PUBLIC_POLICY
        .trim()
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty() && !part.starts_with("frame-src"))
        .map(|part| if part.starts_with("connect-src") { format!("{part} {feed_origin}") } else { part.to_owned() })
        .chain([format!("frame-src {vault_origin}")])
        .collect::<Vec<_>>();
    directives.join("; ")
}

pub const GOLDEN_APP_ORIGIN: &str = "https://tikk.trading";
pub const GOLDEN_FEED_ORIGIN: &str = "wss://rt.tikk.trading";
pub const GOLDEN_VAULT_ORIGIN: &str = "https://vault.tikk.trading";

pub fn golden_lines() -> Vec<(&'static str, String)> {
    vec![
        ("vaultDocumentWeb", vault_document_policy(GOLDEN_APP_ORIGIN, VaultVariant::Web)),
        ("vaultDocumentApp", vault_document_policy(GOLDEN_APP_ORIGIN, VaultVariant::App)),
        ("vaultWorkerWeb", vault_worker_policy(GOLDEN_APP_ORIGIN, VaultVariant::Web)),
        ("vaultWorkerApp", vault_worker_policy(GOLDEN_APP_ORIGIN, VaultVariant::App)),
        ("app", app_policy(GOLDEN_FEED_ORIGIN, GOLDEN_VAULT_ORIGIN)),
    ]
}

pub fn golden_text() -> String {
    golden_lines().into_iter().map(|(name, policy)| format!("{name}\t{policy}\n")).collect()
}
