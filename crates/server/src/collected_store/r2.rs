use std::fmt::{self, Write as _};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use domain::KstTime;
use hmac::{Hmac, KeyInit, Mac};
use reqwest::header::{AUTHORIZATION, IF_NONE_MATCH};
use reqwest::{Method, StatusCode, Url};
use signing_sha2::{Digest, Sha256};

const REGION: &str = "auto";
const SERVICE: &str = "s3";
const ATTEMPTS: u32 = 3;
const DEFAULT_RETRY_PAUSE: Duration = Duration::from_secs(2);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SECONDS_PER_DAY: u64 = 24 * 60 * 60;
const KST_OFFSET_SECONDS: u64 = 9 * 60 * 60;
pub const OBJECT_PREFIX: &str = "store/v1";
const KEYS: [&str; 4] = ["endpoint", "bucket", "access_key_id", "secret_access_key"];

pub struct R2Bucket {
    client: reqwest::Client,
    endpoint: Url,
    host: String,
    bucket: String,
    credentials: Credentials,
    retry_pause: Duration,
}

struct Credentials {
    access_key_id: String,
    secret_access_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectDigest {
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum R2Error {
    Rejected(String),
    Unavailable(String),
}

impl fmt::Display for R2Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            R2Error::Rejected(detail) | R2Error::Unavailable(detail) => formatter.write_str(detail),
        }
    }
}

impl std::error::Error for R2Error {}

enum Attempt<T> {
    Done(T),
    Retry(String),
    Fail(String),
}

impl R2Bucket {
    pub fn load(path: &Path) -> io::Result<Option<R2Bucket>> {
        let metadata = match fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        require_private(path, &metadata, credentials_directory().as_deref())?;
        let [endpoint, bucket, access_key_id, secret_access_key] = read_values(path)?;
        let invalid = |what: &str| io::Error::new(io::ErrorKind::InvalidData, format!("{}의 {what}", path.display()));
        if !endpoint.starts_with("https://") && !endpoint.starts_with("http://127.0.0.1:") {
            return Err(invalid("endpoint는 https 주소여야 합니다"));
        }
        let endpoint = Url::parse(&endpoint).map_err(|_| invalid("endpoint를 해석할 수 없습니다"))?;
        if endpoint.path() != "/" || endpoint.query().is_some() || !endpoint.username().is_empty() || endpoint.password().is_some() {
            return Err(invalid("endpoint에는 호스트와 포트만 적습니다"));
        }
        let host = match (endpoint.host_str(), endpoint.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            (None, _) => return Err(invalid("endpoint에 호스트가 없습니다")),
        };
        if !bucket.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'.') {
            return Err(invalid("bucket 이름에는 소문자, 숫자, '-', '.'만 씁니다"));
        }
        let client = reqwest::Client::builder()
            .tls_backend_rustls()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| io::Error::other(error.without_url()))?;
        let credentials = Credentials { access_key_id, secret_access_key };
        Ok(Some(R2Bucket { client, endpoint, host, bucket, credentials, retry_pause: DEFAULT_RETRY_PAUSE }))
    }

    pub fn with_retry_pause(self, retry_pause: Duration) -> R2Bucket {
        R2Bucket { retry_pause, ..self }
    }

    pub fn destination(&self) -> String {
        sha256_hex(format!("{}{}", self.endpoint, self.bucket).as_bytes())
    }

    pub fn object_key(date: u32, relative: &str) -> String {
        format!("{OBJECT_PREFIX}/{date}/{relative}")
    }

    pub async fn download(&self, key: &str) -> Result<Option<Vec<u8>>, R2Error> {
        self.with_retries("GET", key, async || {
            let response = match self.request(Method::GET, key, "", EMPTY_SHA256, None).send().await {
                Ok(response) => response,
                Err(error) => return Attempt::Retry(error.without_url().to_string()),
            };
            match response.status() {
                StatusCode::NOT_FOUND => Attempt::Done(None),
                status if status.is_success() => match response.bytes().await {
                    Ok(bytes) => Attempt::Done(Some(bytes.to_vec())),
                    Err(error) => Attempt::Retry(error.without_url().to_string()),
                },
                _ => refusal(response).await,
            }
        })
        .await
    }

    pub async fn folders_under(&self, prefix: &str) -> Result<Vec<String>, R2Error> {
        let mut folders = Vec::new();
        let mut continuation: Option<String> = None;
        loop {
            let mut query = String::new();
            if let Some(token) = &continuation {
                query = format!("continuation-token={}&", encode(token, false));
            }
            write!(query, "delimiter=%2F&list-type=2&prefix={}", encode(prefix, false)).expect("문자열에는 항상 쓸 수 있다");
            let page = self
                .with_retries("LIST", prefix, async || {
                    let response = match self.request(Method::GET, "", &query, EMPTY_SHA256, None).send().await {
                        Ok(response) => response,
                        Err(error) => return Attempt::Retry(error.without_url().to_string()),
                    };
                    if !response.status().is_success() {
                        return refusal(response).await;
                    }
                    match response.text().await {
                        Ok(text) => Attempt::Done(text),
                        Err(error) => Attempt::Retry(error.without_url().to_string()),
                    }
                })
                .await?;
            folders.extend(elements(&page, "CommonPrefixes").filter_map(|common| elements(common, "Prefix").next()).map(unescape));
            if elements(&page, "IsTruncated").next() != Some("true") {
                return Ok(folders);
            }
            let next = elements(&page, "NextContinuationToken").next().map(unescape);
            if next.is_none() || next == continuation {
                return Err(R2Error::Rejected(format!("LIST {prefix}: 다음 쪽을 알 수 없는 목록입니다")));
            }
            continuation = next;
        }
    }

    pub async fn put_if_absent(&self, key: &str, body: Vec<u8>, sha256: &str) -> Result<(), R2Error> {
        self.with_retries("PUT", key, async || {
            let response = match self.request(Method::PUT, key, "", sha256, Some("*")).body(body.clone()).send().await {
                Ok(response) => response,
                Err(error) => return Attempt::Retry(error.without_url().to_string()),
            };
            match response.status() {
                status if status.is_success() => Attempt::Done(()),
                StatusCode::PRECONDITION_FAILED | StatusCode::CONFLICT => Attempt::Done(()),
                _ => refusal(response).await,
            }
        })
        .await
    }

    pub async fn digest_of(&self, key: &str) -> Result<Option<ObjectDigest>, R2Error> {
        self.with_retries("GET", key, async || {
            let mut response = match self.request(Method::GET, key, "", EMPTY_SHA256, None).send().await {
                Ok(response) => response,
                Err(error) => return Attempt::Retry(error.without_url().to_string()),
            };
            match response.status() {
                StatusCode::NOT_FOUND => return Attempt::Done(None),
                status if status.is_success() => {}
                _ => return refusal(response).await,
            }
            let mut hasher = Sha256::new();
            let mut bytes = 0u64;
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        bytes += chunk.len() as u64;
                        hasher.update(&chunk);
                    }
                    Ok(None) => break,
                    Err(error) => return Attempt::Retry(error.without_url().to_string()),
                }
            }
            Attempt::Done(Some(ObjectDigest { bytes, sha256: hex(&hasher.finalize()) }))
        })
        .await
    }

    async fn with_retries<T>(&self, method: &str, key: &str, attempt: impl AsyncFn() -> Attempt<T>) -> Result<T, R2Error> {
        let described = |detail: String| format!("{method} {key}: {detail}");
        let mut tried = 1;
        loop {
            match attempt().await {
                Attempt::Done(value) => return Ok(value),
                Attempt::Fail(detail) => return Err(R2Error::Rejected(described(detail))),
                Attempt::Retry(detail) if tried == ATTEMPTS => return Err(R2Error::Unavailable(described(detail))),
                Attempt::Retry(_) => tokio::time::sleep(self.retry_pause * tried).await,
            }
            tried += 1;
        }
    }

    fn request(&self, method: Method, key: &str, query: &str, payload_sha256: &str, if_none_match: Option<&str>) -> reqwest::RequestBuilder {
        let path = match key {
            "" => format!("/{}", self.bucket),
            key => format!("/{}/{}", self.bucket, encode(key, true)),
        };
        let timestamp = amz_timestamp(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs()));
        let mut headers = vec![("host", self.host.as_str()), ("x-amz-content-sha256", payload_sha256), ("x-amz-date", timestamp.as_str())];
        if let Some(value) = if_none_match {
            headers.insert(1, (IF_NONE_MATCH.as_str(), value));
        }
        let target = Target { method: method.as_str(), path: &path, query };
        let authorization = authorization(&self.credentials, REGION, &target, &headers, payload_sha256, &timestamp);
        let mut url = self.endpoint.clone();
        url.set_path(&path);
        url.set_query((!query.is_empty()).then_some(query));
        let request = self.client.request(method, url).header(AUTHORIZATION, authorization);
        headers.into_iter().filter(|(name, _)| *name != "host").fold(request, |request, (name, value)| request.header(name, value))
    }
}

struct Target<'a> {
    method: &'a str,
    path: &'a str,
    query: &'a str,
}

fn elements<'a>(xml: &'a str, name: &str) -> impl Iterator<Item = &'a str> {
    let (open, close) = (format!("<{name}>"), format!("</{name}>"));
    let mut rest = xml;
    std::iter::from_fn(move || {
        let (_, after) = rest.split_once(open.as_str())?;
        let (inside, after) = after.split_once(close.as_str())?;
        rest = after;
        Some(inside)
    })
}

fn unescape(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

async fn refusal<T>(response: reqwest::Response) -> Attempt<T> {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let code = body.split_once("<Code>").and_then(|(_, rest)| rest.split_once("</Code>")).map_or("", |(code, _)| code);
    let detail = format!("HTTP {} {code}", status.as_u16());
    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::REQUEST_TIMEOUT {
        Attempt::Retry(detail)
    } else {
        Attempt::Fail(detail)
    }
}

pub(super) fn credentials_directory() -> Option<PathBuf> {
    std::env::var_os("CREDENTIALS_DIRECTORY").map(PathBuf::from).filter(|folder| folder.is_absolute())
}

#[cfg(unix)]
fn require_private(path: &Path, metadata: &fs::Metadata, credentials: Option<&Path>) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mode = metadata.permissions().mode() & 0o777;
    let delivered_by_systemd = credentials.is_some_and(|folder| path.parent() == Some(folder));
    let forbidden = if delivered_by_systemd { 0o037 } else { 0o077 };
    if mode & forbidden != 0 {
        return Err(io::Error::other(format!("{}의 권한이 {mode:o}라 쓰지 않습니다. chmod 600", path.display())));
    }
    Ok(())
}

#[cfg(not(unix))]
fn require_private(_path: &Path, _metadata: &fs::Metadata, _credentials: Option<&Path>) -> io::Result<()> {
    Ok(())
}

fn read_values(path: &Path) -> io::Result<[String; 4]> {
    let invalid = |detail: String| io::Error::new(io::ErrorKind::InvalidData, format!("{}{detail}", path.display()));
    let mut values: [Option<String>; 4] = Default::default();
    for (index, line) in fs::read_to_string(path)?.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let entry = line
            .split_once('=')
            .map(|(key, value)| (key.trim(), value.trim()))
            .and_then(|(key, value)| Some((KEYS.iter().position(|known| *known == key)?, value)))
            .filter(|(slot, value)| values[*slot].is_none() && !value.is_empty());
        let Some((slot, value)) = entry else {
            return Err(invalid(format!("의 {}번째 줄을 읽을 수 없습니다. {}를 key=value로 한 번씩 적습니다", index + 1, KEYS.join(", "))));
        };
        values[slot] = Some(value.to_string());
    }
    match values {
        [Some(endpoint), Some(bucket), Some(id), Some(secret)] => Ok([endpoint, bucket, id, secret]),
        missing => {
            let names: Vec<&str> = KEYS.iter().zip(missing).filter(|(_, value)| value.is_none()).map(|(key, _)| *key).collect();
            Err(invalid(format!("에 {}가 없습니다", names.join(", "))))
        }
    }
}

fn authorization(
    credentials: &Credentials,
    region: &str,
    target: &Target<'_>,
    headers: &[(&str, &str)],
    payload_sha256: &str,
    timestamp: &str,
) -> String {
    let canonical_headers: String = headers.iter().map(|(name, value)| format!("{name}:{value}\n")).collect();
    let signed_headers = headers.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(";");
    let Target { method, path, query } = target;
    let canonical_request = format!("{method}\n{path}\n{query}\n{canonical_headers}\n{signed_headers}\n{payload_sha256}");
    let day = &timestamp[..8];
    let scope = format!("{day}/{region}/{SERVICE}/aws4_request");
    let string_to_sign = format!("AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{}", sha256_hex(canonical_request.as_bytes()));
    let secret = format!("AWS4{}", credentials.secret_access_key);
    let signing_key = [day, region, SERVICE, "aws4_request"]
        .iter()
        .fold(secret.into_bytes(), |key, part| hmac_sha256(&key, part.as_bytes()));
    let signature = hex(&hmac_sha256(&signing_key, string_to_sign.as_bytes()));
    format!("AWS4-HMAC-SHA256 Credential={}/{scope},SignedHeaders={signed_headers},Signature={signature}", credentials.access_key_id)
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC은 모든 길이의 키를 받는다");
    mac.update(message);
    mac.finalize().into_bytes().to_vec()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut text, byte| {
        write!(text, "{byte:02x}").expect("문자열에는 항상 쓸 수 있다");
        text
    })
}

fn encode(text: &str, keep_slashes: bool) -> String {
    text.bytes().fold(String::with_capacity(text.len()), |mut path, byte| {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') || (keep_slashes && byte == b'/') {
            path.push(char::from(byte));
        } else {
            write!(path, "%{byte:02X}").expect("문자열에는 항상 쓸 수 있다");
        }
        path
    })
}

fn amz_timestamp(unix_seconds: u64) -> String {
    let utc_as_kst = unix_seconds as i64 - KST_OFFSET_SECONDS as i64;
    let day = KstTime::from_unix(utc_as_kst).kst_date().yyyymmdd();
    let of_day = unix_seconds % SECONDS_PER_DAY;
    format!("{day}T{:02}{:02}{:02}Z", of_day / 3600, of_day / 60 % 60, of_day % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn only_a_file_systemd_delivered_may_be_readable_by_its_group() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let config = folder.path().join("warm-r2-read");
        fs::write(&config, "").unwrap();
        let checked = |mode: u32, credentials: Option<&Path>| {
            fs::set_permissions(&config, fs::Permissions::from_mode(mode)).unwrap();
            require_private(&config, &fs::metadata(&config).unwrap(), credentials).is_ok()
        };
        let elsewhere = tempfile::tempdir().unwrap();

        assert!(checked(0o440, Some(folder.path())));
        assert!(!checked(0o444, Some(folder.path())));
        assert!(!checked(0o460, Some(folder.path())));
        assert!(!checked(0o440, Some(elsewhere.path())));
        assert!(!checked(0o440, None));
        assert!(checked(0o400, None));
    }

    fn aws_example_credentials() -> Credentials {
        Credentials { access_key_id: "AKIAIOSFODNN7EXAMPLE".into(), secret_access_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into() }
    }

    #[test]
    fn signs_the_published_aws_get_object_example() {
        let headers = [
            ("host", "examplebucket.s3.amazonaws.com"),
            ("range", "bytes=0-9"),
            ("x-amz-content-sha256", EMPTY_SHA256),
            ("x-amz-date", "20130524T000000Z"),
        ];

        let target = Target { method: "GET", path: "/test.txt", query: "" };

        let signed = authorization(&aws_example_credentials(), "us-east-1", &target, &headers, EMPTY_SHA256, "20130524T000000Z");

        assert!(signed.ends_with("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"), "{signed}");
    }

    #[test]
    fn signs_the_published_aws_put_object_example() {
        let payload = sha256_hex(b"Welcome to Amazon S3.");
        let headers = [
            ("date", "Fri, 24 May 2013 00:00:00 GMT"),
            ("host", "examplebucket.s3.amazonaws.com"),
            ("x-amz-content-sha256", payload.as_str()),
            ("x-amz-date", "20130524T000000Z"),
            ("x-amz-storage-class", "REDUCED_REDUNDANCY"),
        ];

        let path = format!("/{}", encode("test$file.text", true));
        let target = Target { method: "PUT", path: &path, query: "" };

        let signed = authorization(&aws_example_credentials(), "us-east-1", &target, &headers, &payload, "20130524T000000Z");

        assert!(signed.ends_with("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"), "{signed}");
    }

    #[test]
    fn signs_the_published_aws_list_objects_example() {
        let headers = [("host", "examplebucket.s3.amazonaws.com"), ("x-amz-content-sha256", EMPTY_SHA256), ("x-amz-date", "20130524T000000Z")];
        let target = Target { method: "GET", path: "/", query: "max-keys=2&prefix=J" };

        let signed = authorization(&aws_example_credentials(), "us-east-1", &target, &headers, EMPTY_SHA256, "20130524T000000Z");

        assert!(signed.ends_with("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"), "{signed}");
    }

    #[test]
    fn formats_the_request_time_in_utc() {
        assert_eq!(amz_timestamp(0), "19700101T000000Z");
        assert_eq!(amz_timestamp(1_369_353_600), "20130524T000000Z");
        assert_eq!(amz_timestamp(1_709_251_199), "20240229T235959Z");
    }
}
