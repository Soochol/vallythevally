use std::fmt;
use std::io;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use contract::heatmap_catalog::{HeatmapCatalog, MAX_CATALOG_BODY_BYTES};
use reqwest::header::{AUTHORIZATION, ETAG, HeaderMap, HeaderValue, IF_NONE_MATCH};
use reqwest::{StatusCode, Url};

use crate::args::{ArgSpec, Arguments};

use super::store::RECOMMENDED_THEMES_FILE;

pub const DEFAULT_API_URL: &str = "http://127.0.0.1:8790";
pub const CATALOG_PATH: &str = "/internal/v1/heatmap/catalog";
pub const CATALOG_TOKEN_ENV: &str = "TIKK_API_CATALOG_TOKEN";
pub const RECOMMENDED_THEMES_ETAG_FILE: &str = ".recommended-themes.etag";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

const SYNC_ARG_SPEC: ArgSpec = ArgSpec {
    value_options: &["shared", "url"],
    flag_options: &[],
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncOutcome {
    Updated {
        version: i64,
        theme_count: usize,
        etag: Option<String>,
    },
    NotModified {
        etag: String,
    },
}

#[derive(Debug)]
pub enum SyncError {
    Config(String),
    HttpStatus(u16),
    Transport(String),
    ResponseTooLarge { limit: usize },
    InvalidCatalog(String),
    Io(io::Error),
}

impl fmt::Display for SyncError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SyncError::Config(message) => write!(formatter, "설정 오류: {message}"),
            SyncError::HttpStatus(status) => write!(formatter, "HTTP 응답 오류: {status}"),
            SyncError::Transport(message) => write!(formatter, "전송 실패: {message}"),
            SyncError::ResponseTooLarge { limit } => write!(formatter, "응답 크기가 상한({limit}바이트)을 넘었습니다"),
            SyncError::InvalidCatalog(message) => write!(formatter, "카탈로그 JSON이 올바르지 않습니다: {message}"),
            SyncError::Io(error) => write!(formatter, "파일 입출력 오류: {error}"),
        }
    }
}

impl std::error::Error for SyncError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            SyncError::Io(error) => Some(error),
            _ => None,
        }
    }
}

pub struct CatalogSyncer {
    http: reqwest::Client,
    base_url: String,
}

impl CatalogSyncer {
    pub fn new(base_url: &str, token: &str) -> Result<Self, SyncError> {
        let base_url = validate_base_url(base_url)?;
        let auth_header = build_auth_header(token)?;
        let mut default_headers = HeaderMap::new();
        default_headers.insert(AUTHORIZATION, auth_header);
        let http = reqwest::Client::builder()
            .tls_backend_rustls()
            .default_headers(default_headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|error| SyncError::Config(format!("HTTP 클라이언트를 만들지 못했습니다: {}", error.without_url())))?;
        Ok(Self { http, base_url })
    }

    pub async fn sync_once(&self, shared_dir: &Path) -> Result<SyncOutcome, SyncError> {
        let target_path = shared_dir.join(RECOMMENDED_THEMES_FILE);
        let etag_path = shared_dir.join(RECOMMENDED_THEMES_ETAG_FILE);
        let cached_etag = {
            let target = target_path.clone();
            let etag = etag_path.clone();
            tokio::task::spawn_blocking(move || read_cached_etag(&target, &etag))
                .await
                .map_err(|error| SyncError::Io(io::Error::other(error)))?
        };

        let url = format!("{}{CATALOG_PATH}", self.base_url);
        let mut request = self.http.get(&url);
        if let Some(etag) = cached_etag.as_deref() {
            request = request.header(IF_NONE_MATCH, etag);
        }

        let mut response = request
            .send()
            .await
            .map_err(|error| SyncError::Transport(error.without_url().to_string()))?;

        let response_etag = response
            .headers()
            .get(ETAG)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_etag_text);

        match response.status() {
            StatusCode::NOT_MODIFIED => {
                let Some(sent_etag) = cached_etag else {
                    return Err(SyncError::HttpStatus(StatusCode::NOT_MODIFIED.as_u16()));
                };
                let final_etag = response_etag.unwrap_or_else(|| sent_etag.clone());
                if final_etag != sent_etag {
                    let etag_bytes = final_etag.as_bytes().to_vec();
                    tokio::task::spawn_blocking(move || crate::fs_util::write_atomically(&etag_path, &etag_bytes))
                        .await
                        .map_err(|error| SyncError::Io(io::Error::other(error)))?
                        .map_err(SyncError::Io)?;
                }
                Ok(SyncOutcome::NotModified { etag: final_etag })
            }
            StatusCode::OK => {
                if response.content_length().is_some_and(|len| len > MAX_CATALOG_BODY_BYTES as u64) {
                    return Err(SyncError::ResponseTooLarge { limit: MAX_CATALOG_BODY_BYTES });
                }
                let initial_capacity = response
                    .content_length()
                    .and_then(|len| usize::try_from(len).ok())
                    .map_or(0, |len| len.min(MAX_CATALOG_BODY_BYTES));
                let mut body = Vec::with_capacity(initial_capacity);
                while let Some(chunk) = response
                    .chunk()
                    .await
                    .map_err(|error| SyncError::Transport(error.without_url().to_string()))?
                {
                    if body.len().saturating_add(chunk.len()) > MAX_CATALOG_BODY_BYTES {
                        return Err(SyncError::ResponseTooLarge { limit: MAX_CATALOG_BODY_BYTES });
                    }
                    body.extend_from_slice(&chunk);
                }

                let catalog: HeatmapCatalog = serde_json::from_slice(&body)
                    .map_err(|error| SyncError::InvalidCatalog(error.to_string()))?;
                let etag_for_disk = response_etag.clone();
                tokio::task::spawn_blocking(move || -> io::Result<()> {
                    crate::fs_util::write_atomically(&target_path, &body)?;
                    match etag_for_disk.as_deref() {
                        Some(etag) => crate::fs_util::write_atomically(&etag_path, etag.as_bytes())?,
                        None => crate::fs_util::remove_path_if_exists(&etag_path)?,
                    }
                    Ok(())
                })
                .await
                .map_err(|error| SyncError::Io(io::Error::other(error)))?
                .map_err(SyncError::Io)?;

                Ok(SyncOutcome::Updated {
                    version: catalog.version,
                    theme_count: catalog.themes.len(),
                    etag: response_etag,
                })
            }
            other => Err(SyncError::HttpStatus(other.as_u16())),
        }
    }
}

fn validate_base_url(raw: &str) -> Result<String, SyncError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return Err(SyncError::Config("API 주소가 비어 있거나 올바르지 않습니다".to_owned()));
    }
    let parsed = Url::parse(trimmed).map_err(|_| SyncError::Config("API 주소 형식이 올바르지 않습니다".to_owned()))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(SyncError::Config("API 주소에 사용자 정보를 넣을 수 없습니다".to_owned()));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(SyncError::Config("API 주소에 쿼리나 프래그먼트를 넣을 수 없습니다".to_owned()));
    }
    if !matches!(parsed.path(), "" | "/") {
        return Err(SyncError::Config("API 주소에 경로를 넣을 수 없습니다".to_owned()));
    }
    let Some(host) = parsed.host_str().filter(|host| !host.is_empty()) else {
        return Err(SyncError::Config("API 주소에 호스트가 없습니다".to_owned()));
    };
    let scheme_ok = match parsed.scheme() {
        "https" => true,
        "http" => is_loopback_host(host),
        _ => false,
    };
    if !scheme_ok {
        return Err(SyncError::Config("API 주소는 https 또는 루프백 http만 허용합니다".to_owned()));
    }
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

fn is_loopback_host(host: &str) -> bool {
    host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn build_auth_header(raw: &str) -> Result<HeaderValue, SyncError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|ch| !ch.is_ascii() || ch.is_whitespace() || ch.is_control())
    {
        return Err(SyncError::Config(format!("{CATALOG_TOKEN_ENV} 값이 비어 있거나 올바르지 않습니다")));
    }
    let mut header = HeaderValue::from_str(&format!("Bearer {trimmed}"))
        .map_err(|_| SyncError::Config(format!("{CATALOG_TOKEN_ENV} 값이 HTTP 헤더에 맞지 않습니다")))?;
    header.set_sensitive(true);
    Ok(header)
}

fn read_cached_etag(target_path: &Path, etag_path: &Path) -> Option<String> {
    if !target_path.is_file() {
        return None;
    }
    let raw = std::fs::read_to_string(etag_path).ok()?;
    parse_etag_text(&raw)
}

fn parse_etag_text(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.is_ascii() || trimmed.chars().any(char::is_control) {
        return None;
    }
    HeaderValue::from_str(trimmed).ok()?;
    Some(trimmed.to_owned())
}

pub fn run_sync_cli(raw_args: &[String]) -> ExitCode {
    let args = match Arguments::parse(raw_args, &SYNC_ARG_SPEC) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            eprintln!("사용법: collector sync-recommended-themes [--data <폴더>] [--shared <폴더>] [--url <주소>]");
            return ExitCode::from(2);
        }
    };
    let token = match std::env::var(CATALOG_TOKEN_ENV) {
        Ok(value) => value,
        Err(_) => {
            eprintln!("{CATALOG_TOKEN_ENV} 환경변수가 설정되지 않았습니다");
            return ExitCode::from(2);
        }
    };
    let shared_dir = args
        .value("shared")
        .map(PathBuf::from)
        .unwrap_or_else(|| args.data_dir().join("shared"));
    let api_url = args.value("url").unwrap_or(DEFAULT_API_URL);
    let syncer = match CatalogSyncer::new(api_url, &token) {
        Ok(syncer) => syncer,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("실행 환경을 만들지 못했습니다: {error}");
            return ExitCode::from(1);
        }
    };
    match runtime.block_on(syncer.sync_once(&shared_dir)) {
        Ok(SyncOutcome::Updated { version, theme_count, .. }) => {
            println!("추천 테마 동기화 완료: version={version}, themes={theme_count}");
            ExitCode::SUCCESS
        }
        Ok(SyncOutcome::NotModified { .. }) => {
            println!("추천 테마 변경 없음");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("추천 테마 동기화 실패: {error}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_validation_accepts_loopback_http_and_https_and_rejects_unsafe_urls() {
        for (input, expected) in [
            ("http://127.0.0.1:8790", "http://127.0.0.1:8790"),
            ("http://127.0.0.1:8790/", "http://127.0.0.1:8790"),
            ("http://localhost:8790", "http://localhost:8790"),
            ("http://[::1]:8790", "http://[::1]:8790"),
            ("https://api.example.com", "https://api.example.com"),
            ("https://api.example.com/", "https://api.example.com"),
        ] {
            let syncer = CatalogSyncer::new(input, "valid-token").unwrap();
            assert_eq!(syncer.base_url, expected, "input={input}");
        }

        for rejected in [
            "",
            "   ",
            "http://example.com",
            "http://example.com:8790",
            "ftp://127.0.0.1:8790",
            "http://user:pass@127.0.0.1:8790",
            "https://user@api.example.com",
            "http://127.0.0.1:8790?foo=bar",
            "http://127.0.0.1:8790#section",
            "http://127.0.0.1:8790/extra",
            "https://api.example.com/v1",
            "not-a-url",
        ] {
            let result = CatalogSyncer::new(rejected, "valid-token");
            assert!(matches!(result, Err(SyncError::Config(_))), "should reject {rejected}");
        }
    }

    #[test]
    fn token_validation_rejects_empty_whitespace_control_and_non_ascii_without_leaking_value() {
        assert!(CatalogSyncer::new(DEFAULT_API_URL, "secret-token-123").is_ok());

        for bad in ["", "   ", "bad token", "bad\ttoken", "bad\ntoken", "bad\x00token", "한글토큰"] {
            let error = match CatalogSyncer::new(DEFAULT_API_URL, bad) {
                Ok(_) => panic!("should reject token: {bad:?}"),
                Err(error) => error,
            };
            assert!(matches!(error, SyncError::Config(_)));
            let rendered = error.to_string();
            if !bad.trim().is_empty() {
                assert!(!rendered.contains(bad.trim()), "error leaked token: {rendered}");
            }
        }
    }

    #[test]
    fn etag_parser_ignores_empty_control_and_non_ascii_values() {
        assert_eq!(parse_etag_text("\"c12\"\n"), Some("\"c12\"".to_owned()));
        for invalid in ["", "   ", "\"c1\"\x00", "\"한글\""] {
            assert_eq!(parse_etag_text(invalid), None, "should ignore {invalid:?}");
        }
    }
}
