use std::collections::HashMap;
use std::path::Path;

use url::{Host, Url};
use zeroize::Zeroizing;

pub fn read_private_file(path: &Path) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(path).map_err(|error| format!("{}을 읽지 못했다: {error}", path.display()))?.permissions().mode();
    if mode & 0o077 != 0 {
        return Err(format!("{}의 권한이 다른 사용자에게 열려 있다(600으로 줄여야 한다)", path.display()));
    }
    std::fs::read(path).map(Zeroizing::new).map_err(|error| format!("{}을 읽지 못했다: {error}", path.display()))
}

pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .map(|(name, value)| {
            let value = value.trim();
            let unquoted = value
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|rest| rest.strip_suffix('\'')))
                .unwrap_or(value);
            (name.trim().to_owned(), unquoted.to_owned())
        })
        .collect()
}

pub fn load_values(env_file_variable: &str, prefix: &str) -> Result<HashMap<String, String>, String> {
    let mut values = HashMap::new();
    if let Some(path) = std::env::var_os(env_file_variable) {
        let bytes = read_private_file(Path::new(&path))?;
        values.extend(parse_env_file(std::str::from_utf8(&bytes).map_err(|_| "env 파일이 UTF-8이 아니다".to_owned())?));
    }
    values.extend(std::env::vars().filter(|(name, _)| name.starts_with(prefix)));
    Ok(values)
}

pub fn parse_origin(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    let local = match url.host() {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Domain(name)) => name == "localhost",
        _ => false,
    };
    let allowed = url.scheme() == "https" || (url.scheme() == "http" && local);
    let origin = url.origin().ascii_serialization();
    (allowed && origin == value).then_some(origin)
}

pub fn same_secret(given: &[u8], expected: &[u8]) -> bool {
    given.len() == expected.len() && given.iter().zip(expected).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

pub fn bearer_matches(authorization: Option<&str>, expected: &str) -> bool {
    same_secret(authorization.and_then(|value| value.strip_prefix("Bearer ")).unwrap_or("").as_bytes(), expected.as_bytes())
}

pub async fn shutdown_signal() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}
